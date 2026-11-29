import type {
  CompanyCurrencyDto,
  ConfigureCompanyCurrencyRequest,
  CurrencyCatalogDto,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const CURRENCY_REPOSITORY = Symbol('CURRENCY_REPOSITORY');

export interface CurrencyRepositoryPort {
  listCatalog(): Promise<readonly CurrencyCatalogDto[]>;
  listCompanyCurrencies(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly CompanyCurrencyDto[]>;
  configureCompanyCurrency(
    ctx: ResolvedCompanyAccountingContext,
    input: ConfigureCompanyCurrencyRequest,
  ): Promise<CompanyCurrencyDto>;
}
