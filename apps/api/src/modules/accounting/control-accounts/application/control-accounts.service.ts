import { Inject, Injectable } from '@nestjs/common';
import type { ControlAccountMappingDto, UpsertControlAccountsRequest } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  CONTROL_ACCOUNTS_REPOSITORY,
  type ControlAccountsRepositoryPort,
} from './control-accounts.port';

@Injectable()
export class ControlAccountsService {
  constructor(
    @Inject(CONTROL_ACCOUNTS_REPOSITORY)
    private readonly repo: ControlAccountsRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly ControlAccountMappingDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listMappings(scope);
    return { items };
  }

  async upsert(
    ctx: AuthenticatedRequestContext,
    input: UpsertControlAccountsRequest,
  ): Promise<{ items: readonly ControlAccountMappingDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.control_account.manage',
      requireMfa: true,
    });
    const items = await this.repo.upsertMappings(scope, input);
    return { items };
  }
}
