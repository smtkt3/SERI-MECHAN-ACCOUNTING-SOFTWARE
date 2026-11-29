import { Injectable } from '@nestjs/common';
import type { ControlAccountMappingDto, UpsertControlAccountsRequest } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import { validateControlAccountClassification } from '../../shared/domain/accounting-policies';
import { lockCompanyAccounting } from '../../shared/infrastructure/company-accounting-lock';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { ControlAccountsRepositoryPort } from '../application/control-accounts.port';

@Injectable()
export class PrismaControlAccountsRepository implements ControlAccountsRepositoryPort {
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

  private mapRow(r: {
    id: string;
    tenantId: string;
    companyId: string;
    purpose: ControlAccountMappingDto['purpose'];
    scopeQualifier: string;
    accountId: string;
    status: 'active' | 'inactive';
    notes: string | null;
    version: number;
    updatedAt: Date;
    account: {
      code: string;
      name: string;
      classification: ControlAccountMappingDto['accountClassification'];
    };
  }): ControlAccountMappingDto {
    return {
      id: r.id,
      tenantId: r.tenantId,
      companyId: r.companyId,
      purpose: r.purpose,
      scopeQualifier: r.scopeQualifier,
      accountId: r.accountId,
      accountCode: r.account.code,
      accountName: r.account.name,
      accountClassification: r.account.classification,
      status: r.status,
      notes: r.notes,
      version: r.version,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listMappings(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly ControlAccountMappingDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.controlAccountMapping.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        include: { account: { select: { code: true, name: true, classification: true } } },
        orderBy: [{ purpose: 'asc' }, { scopeQualifier: 'asc' }],
      });
      return rows.map((r) => this.mapRow(r));
    });
  }

  async upsertMappings(
    ctx: ResolvedCompanyAccountingContext,
    input: UpsertControlAccountsRequest,
  ): Promise<readonly ControlAccountMappingDto[]> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        const results: ControlAccountMappingDto[] = [];

        for (const item of input.mappings) {
          const account = await tx.account.findFirst({
            where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: item.accountId },
            select: {
              id: true,
              code: true,
              name: true,
              classification: true,
              isControlAccount: true,
              isPostingAccount: true,
              status: true,
            },
          });

          if (!account) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'control-account-not-found',
              code: 'CONTROL_ACCOUNT_NOT_IN_COMPANY',
              message: `Account "${item.accountId}" does not belong to this legal company.`,
            });
          }
          if (item.status === 'active') {
            if (account.status !== 'active') {
              throw new DomainRuleViolationError({
                statusCode: 422,
                slug: 'inactive-control-account',
                code: 'INACTIVE_CONTROL_ACCOUNT',
                message: `Control account "${account.code}" must be active (current status: ${account.status}).`,
              });
            }
            if (!account.isPostingAccount) {
              throw new DomainRuleViolationError({
                statusCode: 422,
                slug: 'group-control-account-prohibited',
                code: 'CONTROL_ACCOUNT_MUST_BE_POSTING',
                message: `Control account "${account.code}" must be an eligible posting account.`,
              });
            }
            const classCheck = validateControlAccountClassification(
              item.purpose,
              account.classification,
            );
            if (!classCheck.valid) {
              throw new DomainRuleViolationError({
                statusCode: 422,
                slug: 'invalid-control-account-classification',
                code: classCheck.code ?? 'INVALID_CONTROL_ACCOUNT_CLASSIFICATION',
                message: classCheck.message ?? 'Invalid control account classification.',
              });
            }
          }

          const existing = await tx.controlAccountMapping.findFirst({
            where: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              purpose: item.purpose,
              scopeQualifier: item.scopeQualifier,
            },
          });

          // The mapping requires the flag at write time. Both changes share the audit transaction.
          if (item.status === 'active' && !account.isControlAccount) {
            await tx.account.update({
              where: { id: account.id },
              data: { isControlAccount: true, version: { increment: 1 } },
            });
          }

          const saved = existing
            ? await tx.controlAccountMapping.update({
                where: { id: existing.id },
                data: {
                  accountId: item.accountId,
                  status: item.status,
                  notes: item.notes !== undefined ? item.notes : existing.notes,
                  version: { increment: 1 },
                },
                include: { account: { select: { code: true, name: true, classification: true } } },
              })
            : await tx.controlAccountMapping.create({
                data: {
                  tenantId: ctx.tenantId,
                  companyId: ctx.companyId,
                  purpose: item.purpose,
                  scopeQualifier: item.scopeQualifier,
                  accountId: item.accountId,
                  status: item.status,
                  notes: item.notes ?? null,
                },
                include: { account: { select: { code: true, name: true, classification: true } } },
              });

          await this.auditWriter.recordInTransaction(tx, {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            actorUserId: ctx.actorUserId,
            actorSubject: ctx.actorSubject,
            entityType: 'control_account_mapping',
            entityId: saved.id,
            action: existing ? 'control_account.updated' : 'control_account.mapped',
            previousValues: existing
              ? {
                  purpose: existing.purpose,
                  scopeQualifier: existing.scopeQualifier,
                  accountId: existing.accountId,
                  status: existing.status,
                  version: existing.version,
                }
              : null,
            newValues: {
              purpose: saved.purpose,
              scopeQualifier: saved.scopeQualifier,
              accountId: saved.accountId,
              accountCode: saved.account.code,
              status: saved.status,
              version: saved.version,
            },
            reason: input.reason,
            correlationId: ctx.correlationId,
          });

          results.push(this.mapRow(saved));
        }

        return results;
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to save control-account mapping.');
    }
  }
}
