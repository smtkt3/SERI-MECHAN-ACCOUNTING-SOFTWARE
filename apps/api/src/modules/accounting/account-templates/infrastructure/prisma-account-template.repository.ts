import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ApplyAccountTemplateRequest } from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type {
  AccountTemplateApplyResultDto,
  AccountTemplatePreviewDto,
  AccountTemplateRepositoryPort,
  AccountTemplateSummaryDto,
} from '../application/account-template.port';

@Injectable()
export class PrismaAccountTemplateRepository implements AccountTemplateRepositoryPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly auditWriter: FinancialConfigAuditWriter,
  ) {}

  private toScope(ctx: ResolvedCompanyAccountingContext) {
    return {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      scopeLevel: 'company' as const,
      actorId: ctx.actorUserId,
    };
  }

  async listTemplates(): Promise<readonly AccountTemplateSummaryDto[]> {
    const prisma = this.db.getPrismaClient();
    if (!prisma) {
      throw new DomainRuleViolationError({
        statusCode: 503,
        slug: 'database-unavailable',
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database is unavailable.',
      });
    }
    const templates = await prisma.accountTemplate.findMany({
      include: { _count: { select: { items: true } } },
      orderBy: [{ code: 'asc' }, { templateVersion: 'desc' }],
    });
    return templates.map((t) => ({
      id: t.id,
      code: t.code,
      templateVersion: t.templateVersion,
      name: t.name,
      description: t.description,
      jurisdictionCode: t.jurisdictionCode.trim(),
      industryCode: t.industryCode,
      isAccountantApproved: t.isAccountantApproved,
      status: t.status,
      itemCount: t._count.items,
    }));
  }

  async previewTemplate(
    ctx: ResolvedCompanyAccountingContext,
    templateId: string,
  ): Promise<AccountTemplatePreviewDto> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const template = await tx.accountTemplate.findFirst({
        where: { id: templateId },
        include: { items: { orderBy: { sortOrder: 'asc' } } },
      });
      if (!template) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'account-template-not-found',
          code: 'ACCOUNT_TEMPLATE_NOT_FOUND',
          message: 'Account template not found.',
        });
      }

      const existing = await tx.account.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        select: { code: true },
      });
      const existingCodes = new Set(existing.map((a) => a.code));

      const conflictingCodes: string[] = [];
      const items = template.items.map((item) => {
        const conflict = existingCodes.has(item.code);
        if (conflict) conflictingCodes.push(item.code);
        return {
          code: item.code,
          parentCode: item.parentCode,
          name: item.name,
          classification: item.classification,
          reportingSubcategory: item.reportingSubcategory,
          normalBalance: item.normalBalance,
          isContra: item.isContra,
          isPostingAccount: item.isPostingAccount,
          isControlAccount: item.isControlAccount,
          suggestedControlPurpose: item.suggestedControlPurpose,
          conflict,
        };
      });

      return {
        template: {
          id: template.id,
          code: template.code,
          templateVersion: template.templateVersion,
          name: template.name,
          description: template.description,
          jurisdictionCode: template.jurisdictionCode.trim(),
          industryCode: template.industryCode,
          isAccountantApproved: template.isAccountantApproved,
          status: template.status,
          itemCount: template.items.length,
        },
        totalItems: template.items.length,
        newAccountCount: template.items.length - conflictingCodes.length,
        conflictingCodes,
        canApplyWithoutConflicts: conflictingCodes.length === 0,
        items,
      };
    });
  }

  async applyTemplate(
    ctx: ResolvedCompanyAccountingContext,
    templateId: string,
    input: ApplyAccountTemplateRequest,
    idempotencyKey: string,
  ): Promise<AccountTemplateApplyResultDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        // Serialize concurrent template applications and COA writes per legal company
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`accounting_coa:${ctx.tenantId}:${ctx.companyId}`}, 0))`,
        );

        const requestHash = createHash('sha256')
          .update(
            JSON.stringify({
              templateId,
              conflictStrategy: input.conflictStrategy,
            }),
          )
          .digest('hex');

        // Idempotency check BEFORE template lookup so reusing a key with a DIFFERENT template/payload ALWAYS fails 409!
        const priorApp = await tx.accountTemplateApplication.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, idempotencyKey },
          include: { template: { select: { code: true, templateVersion: true } } },
        });
        if (priorApp) {
          const payloadMatches =
            priorApp.templateId === templateId &&
            priorApp.conflictStrategy === input.conflictStrategy &&
            (priorApp.requestHash === null || priorApp.requestHash === requestHash);

          if (!payloadMatches) {
            throw new DomainRuleViolationError({
              statusCode: 409,
              slug: 'idempotency-key-payload-mismatch',
              code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
              message:
                'This Idempotency-Key was already used with a different template or conflictStrategy payload.',
            });
          }

          return {
            applicationId: priorApp.id,
            templateId: priorApp.templateId,
            templateCode: priorApp.template.code,
            templateVersion: priorApp.template.templateVersion,
            idempotencyKey,
            replayed: true,
            createdCount: priorApp.createdCount,
            skippedCount: priorApp.skippedCount,
          };
        }

        const template = await tx.accountTemplate.findFirst({
          where: { id: templateId, status: 'active' },
          include: { items: { orderBy: { sortOrder: 'asc' } } },
        });
        if (!template) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'account-template-not-found',
            code: 'ACCOUNT_TEMPLATE_NOT_FOUND',
            message: 'Active account template not found.',
          });
        }

        const existingAccounts = await tx.account.findMany({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
          select: { id: true, code: true },
        });
        const codeToId = new Map<string, string>(existingAccounts.map((a) => [a.code, a.id]));

        const conflicts = template.items.filter((i) => codeToId.has(i.code)).map((i) => i.code);
        if (conflicts.length > 0 && input.conflictStrategy === 'reject_on_conflict') {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'template-account-conflict',
            code: 'TEMPLATE_ACCOUNT_CODE_CONFLICT',
            message: `Template application blocked by ${String(conflicts.length)} conflicting existing account code(s): ${conflicts.slice(0, 5).join(', ')}.`,
          });
        }

        // Insert topologically in sortOrder (parents always precede children) inside ONE atomic transaction
        let createdCount = 0;
        let skippedCount = 0;

        for (const item of template.items) {
          if (codeToId.has(item.code)) {
            skippedCount += 1;
            continue;
          }
          const parentId = item.parentCode ? (codeToId.get(item.parentCode) ?? null) : null;
          if (item.parentCode && !parentId) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'template-parent-missing',
              code: 'TEMPLATE_PARENT_MISSING',
              message: `Parent code "${item.parentCode}" was not resolved before child "${item.code}".`,
            });
          }

          const created = await tx.account.create({
            data: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              code: item.code,
              name: item.name,
              description: item.description,
              classification: item.classification,
              reportingSubcategory: item.reportingSubcategory,
              accountSubtype: item.accountSubtype,
              parentAccountId: parentId,
              normalBalance: item.normalBalance,
              isContra: item.isContra,
              isPostingAccount: item.isPostingAccount,
              isControlAccount: item.isControlAccount,
              reportingGroupCode: item.reportingGroupCode,
              status: 'active',
            },
            select: { id: true, code: true },
          });
          codeToId.set(created.code, created.id);
          createdCount += 1;
        }

        const appRecord = await tx.accountTemplateApplication.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            templateId: template.id,
            idempotencyKey,
            requestHash,
            conflictStrategy: input.conflictStrategy,
            createdCount,
            skippedCount,
            actorUserId: ctx.actorUserId,
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account_template_application',
          entityId: appRecord.id,
          action: 'account_template.applied',
          newValues: {
            templateCode: template.code,
            templateVersion: template.templateVersion,
            isAccountantApproved: template.isAccountantApproved,
            createdCount,
            skippedCount,
            idempotencyKey,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return {
          applicationId: appRecord.id,
          templateId: template.id,
          templateCode: template.code,
          templateVersion: template.templateVersion,
          idempotencyKey,
          replayed: false,
          createdCount,
          skippedCount,
        };
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to apply account template.');
    }
  }
}
