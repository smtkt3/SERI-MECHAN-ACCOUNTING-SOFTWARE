import { randomUUID } from 'node:crypto';
import { Prisma } from '@erp/database';
import {
  companyPrintingSchema,
  printedBrand,
  defaultPrinting,
  type BrandQuery,
  type CompanyPrinting,
} from '@erp/contracts';
import { Injectable } from '@nestjs/common';
import { companyPortalSettingsSchema, type UpdateCompanyPortalSettings } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type { PortalSettingsRepository } from '../application/portal-settings.service';

const publicFields = { myInvoisEnvironment: true, version: true } as const;

@Injectable()
export class PrismaPortalSettingsRepository implements PortalSettingsRepository {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly audit: SecurityAuditWriterService,
  ) {}

  get(ctx: AuthenticatedRequestContext) {
    const scope = toDatabaseTenantScope(ctx);
    const companyId = scope.companyId;
    if (!companyId || scope.scopeLevel !== 'company')
      throw new Error('Verified company scope is required.');
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const result = await tx.companyPortalSettings.findUnique({
        where: { tenantId_companyId: { tenantId: scope.tenantId, companyId } },
        select: publicFields,
      });
      return companyPortalSettingsSchema.parse(
        result ?? { myInvoisEnvironment: 'sandbox', version: 0 },
      );
    });
  }

  update(ctx: AuthenticatedRequestContext, request: UpdateCompanyPortalSettings) {
    const scope = toDatabaseTenantScope(ctx);
    const companyId = scope.companyId;
    if (!companyId || scope.scopeLevel !== 'company')
      throw new Error('Verified company scope is required.');
    const owner = { tenantId: scope.tenantId, companyId };
    const { version, myInvoisEnvironment } = request;
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const previous = await tx.companyPortalSettings.findUnique({
        where: { tenantId_companyId: owner },
        select: publicFields,
      });
      const write =
        version === 0
          ? await tx.companyPortalSettings.createMany({
              data: { ...owner, myInvoisEnvironment },
              skipDuplicates: true,
            })
          : await tx.companyPortalSettings.updateMany({
              where: { ...owner, version },
              data: { myInvoisEnvironment, version: { increment: 1 } },
            });
      if (write.count !== 1) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          slug: 'optimistic-lock-conflict',
          message:
            'Another user changed portal settings. Reload and review the current environment.',
        });
      }
      await this.audit.recordInTransaction(tx, {
        ...owner,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'portal_settings',
        targetId: companyId,
        action: 'integration.portal_settings.updated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: {
          previousEnvironment: previous?.myInvoisEnvironment ?? 'sandbox',
          myInvoisEnvironment,
          version: version + 1,
        },
      });
      return { myInvoisEnvironment, version: version + 1 };
    });
  }

  async printing(ctx: AuthenticatedRequestContext, query: BrandQuery) {
    const scope = toDatabaseTenantScope(ctx);
    if (!scope.companyId || scope.scopeLevel !== 'company')
      throw new Error('Verified company scope is required.');
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [row] = await tx.$queryRaw<{ profile: unknown; posted: boolean }[]>(Prisma.sql`
        SELECT p.profile,j.posted_at IS NOT NULL AS posted FROM integration.company_print_profiles p
        LEFT JOIN LATERAL (
          SELECT entry.posted_at FROM accounting.journal_entries entry
           WHERE entry.tenant_id=p.tenant_id AND entry.company_id=p.company_id
             AND (entry.id=${query.journalId ?? null}::uuid
              OR (entry.journal_number=${query.document === 'invoice' ? (query.journalNumber ?? null) : null})
              OR (entry.source_document_type='receipt_voucher'
                  AND entry.source_document_id=${query.document === 'voucher' ? (query.voucherId ?? null) : null}::text))
           ORDER BY entry.posted_at LIMIT 1
        ) j ON true
        WHERE p.tenant_id=${scope.tenantId}::uuid AND p.company_id=${scope.companyId}::uuid
        ORDER BY CASE WHEN j.posted_at IS NULL OR p.created_at<=j.posted_at THEN p.version ELSE -p.version END DESC LIMIT 1`);
      const profile = row ? companyPrintingSchema.parse(row.profile) : defaultPrinting;
      if (query.document === 'workspace' && profile.workspaceIdentity) {
        const [grant] = await tx.$queryRaw<{ allowed: boolean }[]>(
          Prisma.sql`SELECT platform.workspace_identity_enabled() AS allowed`,
        );
        profile.workspaceIdentity = grant?.allowed === true;
      }
      return printedBrand(profile, query, !!row?.posted);
    });
  }

  async savePrinting(ctx: AuthenticatedRequestContext, input: CompanyPrinting) {
    const scope = toDatabaseTenantScope(ctx),
      companyId = scope.companyId;
    if (!companyId || scope.scopeLevel !== 'company')
      throw new Error('Verified company scope is required.');
    const profile = { ...input, version: input.version + 1 };
    for (const mark of [input.logo, input.compactLogo, input.stamp, input.signature]) {
      if (!mark) continue;
      const bytes = Buffer.from(mark.slice('data:image/png;base64,'.length), 'base64');
      if (
        bytes.length < 45 ||
        bytes.toString('ascii', 12, 16) !== 'IHDR' ||
        bytes.readUInt32BE(16) > 640 ||
        bytes.readUInt32BE(20) > 320 ||
        bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND'
      ) {
        throw new DomainRuleViolationError({
          statusCode: 400,
          code: 'INVALID_PRINT_IMAGE',
          slug: 'invalid-print-image',
          message: 'Choose a valid logo, stamp or signature.',
        });
      }
    }
    return this.db.runInTenantTransaction(scope, async (tx) => {
      if (profile.workspaceIdentity) {
        const [grant] = await tx.$queryRaw<{ allowed: boolean }[]>(
          Prisma.sql`SELECT platform.workspace_identity_enabled() AS allowed`,
        );
        if (!grant?.allowed)
          throw new DomainRuleViolationError({
            statusCode: 403,
            code: 'WORKSPACE_IDENTITY_DISABLED',
            slug: 'workspace-identity-disabled',
            message:
              'Workspace branding is unavailable for this subscription. Turn it off to save your document design.',
          });
      }
      const changed = await tx.$executeRaw(Prisma.sql`
        INSERT INTO integration.company_print_profiles(id,tenant_id,company_id,version,profile,created_by)
        SELECT ${randomUUID()}::uuid,${scope.tenantId}::uuid,${companyId}::uuid,${profile.version},${JSON.stringify(profile)}::jsonb,${ctx.userId}::uuid
         WHERE ${input.version}=coalesce((SELECT max(version) FROM integration.company_print_profiles
           WHERE tenant_id=${scope.tenantId}::uuid AND company_id=${companyId}::uuid),0)
         ON CONFLICT DO NOTHING`);
      if (changed !== 1)
        throw new DomainRuleViolationError({
          statusCode: 409,
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          slug: 'optimistic-lock-conflict',
          message: 'Branding has changed. Reload the saved version before editing.',
        });
      return profile;
    });
  }
}
