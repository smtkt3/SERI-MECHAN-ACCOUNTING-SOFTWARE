import { Injectable } from '@nestjs/common';
import type { PostingAccountMappingDto, UpsertPostingMappingsRequest } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import { toIsoDateString } from '../../shared/domain/accounting-policies';
import { lockCompanyAccounting } from '../../shared/infrastructure/company-accounting-lock';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { PostingConfigurationRepositoryPort } from '../application/posting-configuration.port';

@Injectable()
export class PrismaPostingConfigurationRepository implements PostingConfigurationRepositoryPort {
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
    eventCode: PostingAccountMappingDto['eventCode'];
    mappingRole: string;
    accountId: string;
    isMandatory: boolean;
    status: 'active' | 'inactive';
    effectiveFrom: Date | null;
    notes: string | null;
    version: number;
    updatedAt: Date;
    account: { code: string; name: string };
  }): PostingAccountMappingDto {
    return {
      id: r.id,
      tenantId: r.tenantId,
      companyId: r.companyId,
      eventCode: r.eventCode,
      mappingRole: r.mappingRole,
      accountId: r.accountId,
      accountCode: r.account.code,
      accountName: r.account.name,
      isMandatory: r.isMandatory,
      status: r.status,
      effectiveFrom: r.effectiveFrom ? toIsoDateString(r.effectiveFrom) : null,
      notes: r.notes,
      version: r.version,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listMappings(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly PostingAccountMappingDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.postingAccountMapping.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        include: { account: { select: { code: true, name: true } } },
        orderBy: [{ eventCode: 'asc' }, { mappingRole: 'asc' }],
      });
      return rows.map((r) => this.mapRow(r));
    });
  }

  async upsertMappings(
    ctx: ResolvedCompanyAccountingContext,
    input: UpsertPostingMappingsRequest,
  ): Promise<readonly PostingAccountMappingDto[]> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        const results: PostingAccountMappingDto[] = [];

        for (const item of input.mappings) {
          const account = await tx.account.findFirst({
            where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: item.accountId },
            select: { id: true, code: true, status: true, isPostingAccount: true },
          });
          if (!account) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'posting-account-not-found',
              code: 'POSTING_ACCOUNT_NOT_IN_COMPANY',
              message: `Account "${item.accountId}" does not belong to this legal company.`,
            });
          }
          if (
            item.status === 'active' &&
            (account.status !== 'active' || !account.isPostingAccount)
          ) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-posting-account',
              code: 'INVALID_POSTING_ACCOUNT_TARGET',
              message: `Account "${account.code}" must be an active posting account (never a group or inactive account).`,
            });
          }

          const existing = await tx.postingAccountMapping.findFirst({
            where: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              eventCode: item.eventCode,
              mappingRole: item.mappingRole,
            },
          });

          const saved = existing
            ? await tx.postingAccountMapping.update({
                where: { id: existing.id },
                data: {
                  accountId: item.accountId,
                  isMandatory: item.isMandatory,
                  status: item.status,
                  effectiveFrom:
                    item.effectiveFrom !== undefined
                      ? item.effectiveFrom
                        ? new Date(`${item.effectiveFrom}T00:00:00Z`)
                        : null
                      : existing.effectiveFrom,
                  notes: item.notes !== undefined ? item.notes : existing.notes,
                  version: { increment: 1 },
                },
                include: { account: { select: { code: true, name: true } } },
              })
            : await tx.postingAccountMapping.create({
                data: {
                  tenantId: ctx.tenantId,
                  companyId: ctx.companyId,
                  eventCode: item.eventCode,
                  mappingRole: item.mappingRole,
                  accountId: item.accountId,
                  isMandatory: item.isMandatory,
                  status: item.status,
                  effectiveFrom: item.effectiveFrom
                    ? new Date(`${item.effectiveFrom}T00:00:00Z`)
                    : null,
                  notes: item.notes ?? null,
                },
                include: { account: { select: { code: true, name: true } } },
              });

          await this.auditWriter.recordInTransaction(tx, {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            actorUserId: ctx.actorUserId,
            actorSubject: ctx.actorSubject,
            entityType: 'posting_account_mapping',
            entityId: saved.id,
            action: existing ? 'posting_config.updated' : 'posting_config.mapped',
            previousValues: existing
              ? {
                  eventCode: existing.eventCode,
                  mappingRole: existing.mappingRole,
                  accountId: existing.accountId,
                  status: existing.status,
                  isMandatory: existing.isMandatory,
                  effectiveFrom: existing.effectiveFrom
                    ? toIsoDateString(existing.effectiveFrom)
                    : null,
                  version: existing.version,
                }
              : null,
            newValues: {
              eventCode: saved.eventCode,
              mappingRole: saved.mappingRole,
              accountId: saved.accountId,
              accountCode: saved.account.code,
              status: saved.status,
              isMandatory: saved.isMandatory,
              effectiveFrom: saved.effectiveFrom ? toIsoDateString(saved.effectiveFrom) : null,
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
      rethrowAccountingDbError(err, 'Unable to save posting-account mapping configuration.');
    }
  }
}
