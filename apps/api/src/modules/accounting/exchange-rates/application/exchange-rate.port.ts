import type {
  ApproveExchangeRateRequest,
  CreateExchangeRateRequest,
  ExchangeRateConvertQuery,
  ExchangeRateDto,
  ExchangeRateListQuery,
  OffsetPaginatedResult,
  CreateReceiptExchangeRateRequest,
  ReceiptExchangeRateDto,
  ReceiptExchangeRateListQuery,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const EXCHANGE_RATE_REPOSITORY = Symbol('EXCHANGE_RATE_REPOSITORY');

/**
 * Future External FX Rate Provider Port (Phase 04 Section 12).
 * Prepared cleanly for future BNM / IATA ROE / bank feed adapters without connecting to paid providers.
 */
export interface ExternalFxRateQuote {
  readonly sourceCurrencyCode: string;
  readonly targetCurrencyCode: string;
  readonly rate: string;
  readonly effectiveDate: string;
  readonly rateType: 'spot' | 'closing' | 'average' | 'iata_roe' | 'bank_contract';
  readonly providerSource: string;
}

export interface ExternalFxRateProviderPort {
  readonly providerName: string;
  fetchOfficialRates(params: {
    readonly baseCurrencyCode: string;
    readonly effectiveDate: string;
  }): Promise<readonly ExternalFxRateQuote[]>;
}

export interface ExchangeRateConversionResultDto {
  readonly amount: string;
  readonly sourceCurrencyCode: string;
  readonly targetCurrencyCode: string;
  readonly effectiveDate: string;
  readonly rateType: string;
  readonly exchangeRateId: string | null;
  readonly policyVersion: number | null;
  readonly appliedRate: string;
  readonly usedInverse: boolean;
  readonly targetMinorUnitScale: number;
  readonly roundingMode: 'half_up' | 'half_even';
  readonly convertedAmount: string;
  readonly unroundedProduct: string;
}

export interface ExchangeRateRepositoryPort {
  listReceiptRates(
    ctx: ResolvedCompanyAccountingContext,
    query: ReceiptExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ReceiptExchangeRateDto>>;
  saveReceiptRate(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateReceiptExchangeRateRequest,
  ): Promise<ReceiptExchangeRateDto>;
  listRates(
    ctx: ResolvedCompanyAccountingContext,
    query: ExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ExchangeRateDto>>;
  createRate(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateExchangeRateRequest,
  ): Promise<ExchangeRateDto>;
  approveRate(
    ctx: ResolvedCompanyAccountingContext,
    rateId: string,
    input: ApproveExchangeRateRequest,
  ): Promise<ExchangeRateDto>;
  convertPreview(
    ctx: ResolvedCompanyAccountingContext,
    query: ExchangeRateConvertQuery,
  ): Promise<ExchangeRateConversionResultDto>;
}
