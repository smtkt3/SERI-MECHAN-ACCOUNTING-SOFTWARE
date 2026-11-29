import { Inject, Injectable } from '@nestjs/common';
import type {
  CompanyCurrencyDto,
  ConfigureCompanyCurrencyRequest,
  CurrencyCatalogDto,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import { CURRENCY_REPOSITORY, type CurrencyRepositoryPort } from './currency.port';

@Injectable()
export class CurrenciesService {
  constructor(
    @Inject(CURRENCY_REPOSITORY)
    private readonly repo: CurrencyRepositoryPort,
  ) {}

  async listCatalog(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly CurrencyCatalogDto[] }> {
    assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listCatalog();
    return { items };
  }

  async listCompanyCurrencies(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly CompanyCurrencyDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listCompanyCurrencies(scope);
    return { items };
  }

  async configureCompanyCurrency(
    ctx: AuthenticatedRequestContext,
    input: ConfigureCompanyCurrencyRequest,
  ): Promise<CompanyCurrencyDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.manage',
      requireMfa: true,
    });
    return this.repo.configureCompanyCurrency(scope, input);
  }
}
