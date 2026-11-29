import type { ControlAccountMappingDto, UpsertControlAccountsRequest } from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const CONTROL_ACCOUNTS_REPOSITORY = Symbol('CONTROL_ACCOUNTS_REPOSITORY');

export interface ControlAccountsRepositoryPort {
  listMappings(ctx: ResolvedCompanyAccountingContext): Promise<readonly ControlAccountMappingDto[]>;
  upsertMappings(
    ctx: ResolvedCompanyAccountingContext,
    input: UpsertControlAccountsRequest,
  ): Promise<readonly ControlAccountMappingDto[]>;
}
