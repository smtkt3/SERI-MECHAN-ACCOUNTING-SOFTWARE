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
}
