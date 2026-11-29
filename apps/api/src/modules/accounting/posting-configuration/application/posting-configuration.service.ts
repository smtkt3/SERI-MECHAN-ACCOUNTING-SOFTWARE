import { Inject, Injectable } from '@nestjs/common';
import type { PostingAccountMappingDto, UpsertPostingMappingsRequest } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  POSTING_CONFIGURATION_REPOSITORY,
  type PostingConfigurationRepositoryPort,
} from './posting-configuration.port';

@Injectable()
export class PostingConfigurationService {
  constructor(
    @Inject(POSTING_CONFIGURATION_REPOSITORY)
    private readonly repo: PostingConfigurationRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly PostingAccountMappingDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listMappings(scope);
    return { items };
  }

  async upsert(
    ctx: AuthenticatedRequestContext,
    input: UpsertPostingMappingsRequest,
  ): Promise<{ items: readonly PostingAccountMappingDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.posting_config.manage',
      requireMfa: true,
    });
    const items = await this.repo.upsertMappings(scope, input);
    return { items };
  }
}
