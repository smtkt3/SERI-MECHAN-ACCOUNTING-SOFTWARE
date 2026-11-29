import type {
  AccountDto,
  AccountListQuery,
  AccountTreeNodeDto,
  CreateAccountRequest,
  DeactivateAccountRequest,
  OffsetPaginatedResult,
  UpdateAccountRequest,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const CHART_OF_ACCOUNTS_REPOSITORY = Symbol('CHART_OF_ACCOUNTS_REPOSITORY');

export interface ChartOfAccountsRepositoryPort {
  listAccounts(
    ctx: ResolvedCompanyAccountingContext,
    query: AccountListQuery,
  ): Promise<OffsetPaginatedResult<AccountDto>>;
  getAccountTree(ctx: ResolvedCompanyAccountingContext): Promise<readonly AccountTreeNodeDto[]>;
  createAccount(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateAccountRequest,
  ): Promise<AccountDto>;
  updateAccount(
    ctx: ResolvedCompanyAccountingContext,
    accountId: string,
    input: UpdateAccountRequest,
  ): Promise<AccountDto>;
  deactivateAccount(
    ctx: ResolvedCompanyAccountingContext,
    accountId: string,
    input: DeactivateAccountRequest,
  ): Promise<AccountDto>;
}
