import type { PostingAccountMappingDto, UpsertPostingMappingsRequest } from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const POSTING_CONFIGURATION_REPOSITORY = Symbol('POSTING_CONFIGURATION_REPOSITORY');

export interface PostingConfigurationRepositoryPort {
  listMappings(ctx: ResolvedCompanyAccountingContext): Promise<readonly PostingAccountMappingDto[]>;
  upsertMappings(
    ctx: ResolvedCompanyAccountingContext,
    input: UpsertPostingMappingsRequest,
  ): Promise<readonly PostingAccountMappingDto[]>;
}
