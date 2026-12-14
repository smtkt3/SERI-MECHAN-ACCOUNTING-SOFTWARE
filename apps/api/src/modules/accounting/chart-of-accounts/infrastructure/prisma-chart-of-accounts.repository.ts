import { Injectable } from '@nestjs/common';
import type {
  AccountDto,
  AccountGroupCommand,
  AccountGroupDto,
  AccountListQuery,
  AccountTreeNodeDto,
  CreateAccountRequest,
  DeactivateAccountRequest,
  OffsetPaginatedResult,
  UpdateAccountRequest,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  toIsoDateString,
  validateSubcategoryForClassification,
} from '../../shared/domain/accounting-policies';
import { lockCompanyAccounting } from '../../shared/infrastructure/company-accounting-lock';
import {
  FinancialConfigAuditWriter,
  accountGroupError,
  mappedAccountEligibilityConflict,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { ChartOfAccountsRepositoryPort } from '../application/chart-of-accounts.port';

@Injectable()
export class PrismaChartOfAccountsRepository implements ChartOfAccountsRepositoryPort {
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

  private mapAccount(a: {
    id: string;
    tenantId: string;
    companyId: string;
    code: string;
    name: string;
    description: string | null;
    classification: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
    reportingSubcategory:
      | 'current_asset'
      | 'non_current_asset'
      | 'current_liability'
      | 'non_current_liability'
      | 'share_capital_reserves'
      | 'retained_earnings'
      | 'operating_revenue'
      | 'direct_cost'
      | 'operating_expense'
      | 'other_income'
      | 'finance_cost'
      | 'other_expense'
      | 'tax_expense';
    accountSubtype: string | null;
    parentAccountId: string | null;
    hierarchyDepth: number;
    normalBalance: 'debit' | 'credit';
    isContra: boolean;
    isPostingAccount: boolean;
    isControlAccount: boolean;
    currencyCode: string | null;
    reportingGroupCode: string | null;
    accountGroupId: string | null;
    externalAccountRef: string | null;
    status: 'draft' | 'active' | 'inactive' | 'archived';
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    hasPostedActivity: boolean;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  }): AccountDto {
    return {
      id: a.id,
      tenantId: a.tenantId,
      companyId: a.companyId,
      code: a.code,
      name: a.name,
      description: a.description,
      classification: a.classification,
      reportingSubcategory: a.reportingSubcategory,
      accountSubtype: a.accountSubtype,
      parentAccountId: a.parentAccountId,
      hierarchyDepth: a.hierarchyDepth,
      normalBalance: a.normalBalance,
      isContra: a.isContra,
      isPostingAccount: a.isPostingAccount,
      isControlAccount: a.isControlAccount,
      currencyCode: a.currencyCode ? a.currencyCode.trim() : null,
      reportingGroupCode: a.reportingGroupCode,
      accountGroupId: a.accountGroupId,
      externalAccountRef: a.externalAccountRef,
      status: a.status,
      effectiveFrom: a.effectiveFrom ? toIsoDateString(a.effectiveFrom) : null,
      effectiveTo: a.effectiveTo ? toIsoDateString(a.effectiveTo) : null,
      hasPostedActivity: a.hasPostedActivity,
      version: a.version,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
    };
  }

  async listAccounts(
    ctx: ResolvedCompanyAccountingContext,
    query: AccountListQuery,
  ): Promise<OffsetPaginatedResult<AccountDto>> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const where: Prisma.AccountWhereInput = {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        classification: query.classification,
        accountGroupId: query.subgroupId,
        ...(query.reportingSubcategory ? { reportingSubcategory: query.reportingSubcategory } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.isPostingAccount !== undefined
          ? { isPostingAccount: query.isPostingAccount }
          : {}),
        ...(query.isControlAccount !== undefined
          ? { isControlAccount: query.isControlAccount }
          : {}),
        ...(query.search
          ? {
              OR: [
                { code: { contains: query.search, mode: 'insensitive' } },
                { name: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const [total, rows] = await Promise.all([
        tx.account.count({ where }),
        tx.account.findMany({
          where,
          orderBy: [{ code: 'asc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
      ]);

      return {
        items: rows.map((r) => this.mapAccount(r)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async listGroups(ctx: ResolvedCompanyAccountingContext): Promise<readonly AccountGroupDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), (tx) =>
      tx.$queryRaw<AccountGroupDto[]>(Prisma.sql`
        SELECT g.id, g.classification::text AS classification, g.name, g.status, g.version,
          count(a.id)::int AS "accountCount"
        FROM accounting.account_groups g
        LEFT JOIN accounting.accounts a
          ON (a.tenant_id,a.company_id,a.account_group_id)=(g.tenant_id,g.company_id,g.id)
        WHERE (g.tenant_id,g.company_id)=(${ctx.tenantId}::uuid,${ctx.companyId}::uuid)
          AND g.status <> 'deleted'
        GROUP BY g.id
        ORDER BY g.classification, lower(g.name), g.id`),
    );
  }

  private resolveAssignableGroup(
    tx: Prisma.TransactionClient,
    scope: { tenantId: string; companyId: string },
    id: string,
    classification: AccountDto['classification'],
  ) {
    return tx.accountGroup.findFirst({
      where: {
        tenantId: scope.tenantId,
        companyId: scope.companyId,
        id,
        classification,
        status: 'active',
      },
      select: { id: true },
    });
  }

  async changeGroup(
    ctx: ResolvedCompanyAccountingContext,
    input: AccountGroupCommand,
  ): Promise<void> {
    const scope = { tenantId: ctx.tenantId, companyId: ctx.companyId };
    try {
      await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        const existing =
          input.action === 'create'
            ? null
            : await tx.accountGroup.findFirst({
                where: { ...scope, id: input.id, status: { not: 'deleted' } },
              });
        if (input.action !== 'create' && existing?.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: existing ? 409 : 404,
            slug: 'account-group-changed',
            code: 'ACCOUNT_GROUP_CHANGED',
            message:
              'This reporting category is unavailable or has changed. Refresh the list and try again.',
          });
        }

        if (input.action === 'create' || input.action === 'rename') {
          const classification =
            input.action === 'create' ? input.classification : existing?.classification;
          const [duplicate] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id FROM accounting.account_groups
            WHERE (tenant_id,company_id,classification)=
              (${scope.tenantId}::uuid,${scope.companyId}::uuid,${classification ?? null}::accounting.account_classification)
              AND id IS DISTINCT FROM ${existing?.id ?? null}::uuid
              AND lower(name)=lower(${input.name}::text) AND status<>'deleted'
            LIMIT 1`);
          if (duplicate) throw accountGroupError('ACCOUNT_GROUP_DUPLICATE');
        }

        if (
          input.action === 'delete' &&
          (await tx.account.findFirst({
            where: { ...scope, accountGroupId: input.id },
            select: { id: true },
          }))
        ) {
          throw accountGroupError('ACCOUNT_GROUP_IN_USE');
        }

        let movedCount: number | undefined;
        let targetId: string | undefined;
        let saved;
        if (input.action === 'create') {
          saved = await tx.accountGroup.create({
            data: {
              ...scope,
              classification: input.classification,
              name: input.name,
            },
          });
        } else {
          const changes: Prisma.AccountGroupUpdateInput = { version: { increment: 1 } };
          if (input.action === 'rename') changes.name = input.name;
          if (input.action === 'archive') changes.status = 'archived';
          if (input.action === 'restore') changes.status = 'active';
          if (input.action === 'delete') changes.status = 'deleted';
          if (input.action === 'move') {
            const target =
              existing &&
              (await this.resolveAssignableGroup(
                tx,
                scope,
                input.targetId,
                existing.classification,
              ));
            if (!target || target.id === input.id) {
              throw accountGroupError('INVALID_ACCOUNT_GROUP_TARGET');
            }
            const moved = await tx.account.updateMany({
              where: { ...scope, accountGroupId: input.id },
              data: { accountGroupId: target.id, version: { increment: 1 } },
            });
            movedCount = moved.count;
            targetId = target.id;
          }
          saved = await tx.accountGroup.update({ where: { id: input.id }, data: changes });
        }
        await this.auditWriter.recordInTransaction(tx, {
          ...scope,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account_group',
          entityId: saved.id,
          action: 'account_group.' + input.action,
          previousValues: existing && {
            name: existing.name,
            status: existing.status,
            version: existing.version,
          },
          newValues: {
            name: saved.name,
            status: saved.status,
            classification: saved.classification,
            version: saved.version,
            ...(targetId && { targetId, movedCount }),
          },
          correlationId: ctx.correlationId,
        });
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to save the reporting category.');
    }
  }

  async getAccountTree(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly AccountTreeNodeDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      // Verify recursive SQL ordering works cleanly inside unified Prisma+SQL transaction
      const orderedIds = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH RECURSIVE coa_tree AS (
          SELECT a.id, a.parent_account_id, a.code, ARRAY[a.code::text] AS path
          FROM accounting.accounts a
          WHERE a.tenant_id = ${ctx.tenantId}::uuid
            AND a.company_id = ${ctx.companyId}::uuid
            AND a.parent_account_id IS NULL
          UNION ALL
          SELECT c.id, c.parent_account_id, c.code, t.path || c.code::text
          FROM accounting.accounts c
          JOIN coa_tree t ON c.parent_account_id = t.id
          WHERE c.tenant_id = ${ctx.tenantId}::uuid
            AND c.company_id = ${ctx.companyId}::uuid
        )
        SELECT id FROM coa_tree ORDER BY path
      `);

      const allRows = await tx.account.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
      });
      const byId = new Map<string, AccountDto & { children: AccountTreeNodeDto[] }>();
      for (const row of allRows) {
        byId.set(row.id, { ...this.mapAccount(row), children: [] });
      }

      const roots: AccountTreeNodeDto[] = [];
      for (const entry of orderedIds) {
        const node = byId.get(entry.id);
        if (!node) continue;
        if (node.parentAccountId) {
          const parent = byId.get(node.parentAccountId);
          if (parent) {
            parent.children.push(node);
            continue;
          }
        }
        roots.push(node);
      }
      return roots;
    });
  }

  async createAccount(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateAccountRequest,
  ): Promise<AccountDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        if (input.accountGroupId) {
          if (
            !(await this.resolveAssignableGroup(
              tx,
              ctx,
              input.accountGroupId,
              input.classification,
            ))
          ) {
            throw accountGroupError('ACCOUNT_GROUP_NOT_ASSIGNABLE');
          }
        }
        if (input.currencyCode) {
          const cur = await tx.currency.findFirst({
            where: { code: input.currencyCode, status: 'active' },
            select: { code: true },
          });
          if (!cur) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-currency',
              code: 'INVALID_CURRENCY_CODE',
              message: `Currency "${input.currencyCode}" is not a valid active ISO 4217 currency.`,
            });
          }
        }

        let code = input.code;
        if (!code) {
          const leadingDigit = {
            asset: '1',
            liability: '2',
            equity: '3',
            income: '4',
            expense: '5',
          }[input.classification];
          const floor = leadingDigit + '0000000';
          const pattern = '^' + leadingDigit + '[0-9]{7}$';
          const [next] = await tx.$queryRaw<{ code: string }[]>(Prisma.sql`
            SELECT (COALESCE(max(CASE WHEN code ~ ${pattern} THEN code::bigint END),
              ${floor}::bigint) + 1)::text AS code
            FROM accounting.accounts
            WHERE tenant_id = ${ctx.tenantId}::uuid AND company_id = ${ctx.companyId}::uuid
              AND code >= ${floor} AND code <= ${leadingDigit + '9999999'}
          `);
          if (!next?.code.startsWith(leadingDigit)) {
            throw new DomainRuleViolationError({
              statusCode: 409,
              slug: 'account-code-range-exhausted',
              code: 'ACCOUNT_CODE_RANGE_EXHAUSTED',
              message: 'This account group has no available automatic codes.',
            });
          }
          code = next.code;
        }

        const created = await tx.account.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            accountGroupId: input.accountGroupId ?? null,
            code,
            name: input.name,
            description: input.description ?? null,
            classification: input.classification,
            reportingSubcategory: input.reportingSubcategory,
            accountSubtype: input.accountSubtype ?? null,
            parentAccountId: input.parentAccountId ?? null,
            normalBalance: input.normalBalance,
            isContra: input.isContra,
            isPostingAccount: input.isPostingAccount,
            isControlAccount: input.isControlAccount,
            currencyCode: input.currencyCode ?? null,
            reportingGroupCode: input.reportingGroupCode ?? null,
            externalAccountRef: input.externalAccountRef ?? null,
            status: input.status,
            effectiveFrom: input.effectiveFrom
              ? new Date(`${input.effectiveFrom}T00:00:00Z`)
              : null,
            effectiveTo: input.effectiveTo ? new Date(`${input.effectiveTo}T00:00:00Z`) : null,
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account',
          entityId: created.id,
          action: 'account.created',
          newValues: {
            code: created.code,
            name: created.name,
            classification: created.classification,
            normalBalance: created.normalBalance,
            isContra: created.isContra,
            isPostingAccount: created.isPostingAccount,
            isControlAccount: created.isControlAccount,
            parentAccountId: created.parentAccountId,
            accountGroupId: created.accountGroupId,
          },
          reason: 'Chart of Accounts entry created',
          correlationId: ctx.correlationId,
        });

        return this.mapAccount(created);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to create Chart of Accounts entry.');
    }
  }

  async updateAccount(
    ctx: ResolvedCompanyAccountingContext,
    accountId: string,
    input: UpdateAccountRequest,
  ): Promise<AccountDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        const existing = await tx.account.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: accountId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'account-not-found',
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Account not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Account was modified concurrently; refresh and retry.',
          });
        }

        if (
          ctx.mfaLevel === 'aal1' &&
          input.accountSubtype !== undefined &&
          existing.classification !== 'asset'
        ) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'asset-account-type-required',
            code: 'ASSET_ACCOUNT_TYPE_REQUIRED',
            message: 'Asset account type can only be edited for an asset account.',
          });
        }

        if (
          input.accountGroupId &&
          input.accountGroupId !== existing.accountGroupId &&
          !(await this.resolveAssignableGroup(
            tx,
            ctx,
            input.accountGroupId,
            existing.classification,
          ))
        ) {
          throw accountGroupError('ACCOUNT_GROUP_NOT_ASSIGNABLE');
        }

        if (input.reportingSubcategory) {
          const check = validateSubcategoryForClassification(
            existing.classification,
            input.reportingSubcategory,
          );
          if (!check.valid) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'incompatible-account-subcategory',
              code: check.code ?? 'INCOMPATIBLE_ACCOUNT_SUBCATEGORY',
              message: check.message ?? 'Invalid reporting subcategory.',
            });
          }
        }

        const nextIsPosting = input.isPostingAccount ?? existing.isPostingAccount;
        const nextIsControl = input.isControlAccount ?? existing.isControlAccount;
        const nextStatus = input.status ?? existing.status;
        const nextEffectiveTo =
          input.effectiveTo === undefined
            ? existing.effectiveTo
            : input.effectiveTo
              ? new Date(`${input.effectiveTo}T00:00:00Z`)
              : null;
        const losesPostingEligibility = nextStatus !== 'active' || !nextIsPosting;
        const activeMappings = {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          accountId,
          status: 'active' as const,
        };
        if (
          (losesPostingEligibility || !nextIsControl) &&
          (await tx.controlAccountMapping.findFirst({
            where: activeMappings,
            select: { id: true },
          }))
        ) {
          throw mappedAccountEligibilityConflict();
        }
        if (
          (losesPostingEligibility || nextEffectiveTo) &&
          (await tx.postingAccountMapping.findFirst({
            where: {
              ...activeMappings,
              ...(!losesPostingEligibility && nextEffectiveTo
                ? { effectiveFrom: { gt: nextEffectiveTo } }
                : {}),
            },
            select: { id: true },
          }))
        ) {
          throw mappedAccountEligibilityConflict();
        }

        if (nextIsControl && !nextIsPosting) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'control-account-must-post',
            code: 'CONTROL_ACCOUNT_MUST_BE_POSTING',
            message: 'Control accounts must remain eligible posting accounts.',
          });
        }

        const updated = await tx.account.update({
          where: { id: existing.id },
          data: {
            name: input.name ?? existing.name,
            description: input.description !== undefined ? input.description : existing.description,
            reportingSubcategory: input.reportingSubcategory ?? existing.reportingSubcategory,
            accountSubtype:
              input.accountSubtype !== undefined ? input.accountSubtype : existing.accountSubtype,
            parentAccountId:
              input.parentAccountId !== undefined
                ? input.parentAccountId
                : existing.parentAccountId,
            normalBalance: input.normalBalance ?? existing.normalBalance,
            isContra: input.isContra ?? existing.isContra,
            isPostingAccount: nextIsPosting,
            isControlAccount: nextIsControl,
            currencyCode:
              input.currencyCode !== undefined ? input.currencyCode : existing.currencyCode,
            accountGroupId:
              input.accountGroupId === undefined ? existing.accountGroupId : input.accountGroupId,
            reportingGroupCode:
              input.reportingGroupCode !== undefined
                ? input.reportingGroupCode
                : existing.reportingGroupCode,
            externalAccountRef:
              input.externalAccountRef !== undefined
                ? input.externalAccountRef
                : existing.externalAccountRef,
            status: nextStatus,
            effectiveFrom:
              input.effectiveFrom !== undefined
                ? input.effectiveFrom
                  ? new Date(`${input.effectiveFrom}T00:00:00Z`)
                  : null
                : existing.effectiveFrom,
            effectiveTo: nextEffectiveTo,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account',
          entityId: updated.id,
          action: 'account.updated',
          previousValues: {
            name: existing.name,
            accountSubtype: existing.accountSubtype,
            parentAccountId: existing.parentAccountId,
            accountGroupId: existing.accountGroupId,
            isPostingAccount: existing.isPostingAccount,
            isControlAccount: existing.isControlAccount,
            status: existing.status,
            version: existing.version,
          },
          newValues: {
            name: updated.name,
            accountSubtype: updated.accountSubtype,
            parentAccountId: updated.parentAccountId,
            hierarchyDepth: updated.hierarchyDepth,
            accountGroupId: updated.accountGroupId,
            isPostingAccount: updated.isPostingAccount,
            isControlAccount: updated.isControlAccount,
            status: updated.status,
            version: updated.version,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapAccount(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update Chart of Accounts entry.');
    }
  }

  async deactivateAccount(
    ctx: ResolvedCompanyAccountingContext,
    accountId: string,
    input: DeactivateAccountRequest,
  ): Promise<AccountDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_coa');
        const existing = await tx.account.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: accountId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'account-not-found',
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Account not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Account was modified concurrently; refresh and retry.',
          });
        }

        const updated = await tx.account.update({
          where: { id: existing.id },
          data: {
            status: input.targetStatus,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account',
          entityId: updated.id,
          action: 'account.deactivated',
          previousValues: { status: existing.status, version: existing.version },
          newValues: { status: updated.status, version: updated.version },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapAccount(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to deactivate Chart of Accounts entry.');
    }
  }
}
