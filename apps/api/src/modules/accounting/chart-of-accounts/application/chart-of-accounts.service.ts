import { Inject, Injectable } from '@nestjs/common';
import { MasterAssetAccountTypeSchema } from '@erp/contracts';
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
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import { validateSubcategoryForClassification } from '../../shared/domain/accounting-policies';
import {
  CHART_OF_ACCOUNTS_REPOSITORY,
  type ChartOfAccountsRepositoryPort,
} from './chart-of-accounts.port';

@Injectable()
export class ChartOfAccountsService {
  constructor(
    @Inject(CHART_OF_ACCOUNTS_REPOSITORY)
    private readonly repo: ChartOfAccountsRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
    query: AccountListQuery,
  ): Promise<OffsetPaginatedResult<AccountDto>> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.read',
      allowBranchRead: true,
    });
    return this.repo.listAccounts(scope, query);
  }

  async listGroups(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly AccountGroupDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.read',
      allowBranchRead: true,
    });
    return { items: await this.repo.listGroups(scope) };
  }

  async changeGroup(ctx: AuthenticatedRequestContext, input: AccountGroupCommand) {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.update',
      requireMfa: ctx.mfaLevel === 'unknown',
    });
    await this.repo.changeGroup(scope, input);
    return { saved: true };
  }

  async getTree(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly AccountTreeNodeDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.read',
      allowBranchRead: true,
    });
    const items = await this.repo.getAccountTree(scope);
    return { items };
  }

  async create(ctx: AuthenticatedRequestContext, input: CreateAccountRequest): Promise<AccountDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.create',
    });

    const subcatCheck = validateSubcategoryForClassification(
      input.classification,
      input.reportingSubcategory,
    );
    if (!subcatCheck.valid) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        slug: 'incompatible-account-subcategory',
        code: subcatCheck.code ?? 'INCOMPATIBLE_ACCOUNT_SUBCATEGORY',
        message: subcatCheck.message ?? 'Invalid reporting subcategory for account classification.',
      });
    }

    return this.repo.createAccount(scope, input);
  }

  async update(
    ctx: AuthenticatedRequestContext,
    accountId: string,
    input: UpdateAccountRequest,
  ): Promise<AccountDto> {
    const masterEntryFields = new Set([
      'name',
      'description',
      'accountGroupId',
      'reportingSubcategory',
      'reason',
      'version',
    ]);
    if (MasterAssetAccountTypeSchema.nullable().safeParse(input.accountSubtype).success) {
      masterEntryFields.add('accountSubtype');
    }
    const requiresMfa =
      ctx.mfaLevel === 'unknown' ||
      Object.keys(input).some((field) => !masterEntryFields.has(field));
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.update',
      requireMfa: requiresMfa,
    });
    return this.repo.updateAccount(scope, accountId, input);
  }

  async deactivate(
    ctx: AuthenticatedRequestContext,
    accountId: string,
    input: DeactivateAccountRequest,
  ): Promise<AccountDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.deactivate',
      requireMfa: true,
    });
    return this.repo.deactivateAccount(scope, accountId, input);
  }
}
