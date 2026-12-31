import {
  IsoDateStringSchema,
  type ExchangeRateDto,
  type OffsetPaginatedResult,
  type ReceiptExchangeRateDto,
} from '@erp/contracts';
import { useCompanyQuery } from './company-session';

export const exchangeRatesPath = 'accounting/exchange-rates';
export const receiptExchangeRatesPath = exchangeRatesPath + '/receipt';
export const companyCurrenciesPath = 'accounting/currencies';
// Receipt display rates are separate from company-enabled ledger currency pairs.
export const receiptCurrencies: readonly string[] = ['MYR', 'BDT', 'USD'];

export function useApprovedSpotRate(
  source: string,
  target: string,
  asOf: string,
  enabled: boolean,
) {
  return useCompanyQuery<OffsetPaginatedResult<ExchangeRateDto>>(
    exchangeRatesPath,
    {
      sourceCurrencyCode: source,
      targetCurrencyCode: target,
      status: 'approved',
      rateType: 'spot',
      toDate: asOf,
      limit: '1',
    },
    enabled && source !== target && IsoDateStringSchema.safeParse(asOf).success,
  );
}

export function useEffectiveReceiptRate(
  source: string,
  target: string,
  asOf: string,
  enabled: boolean,
) {
  const receipt = useCompanyQuery<OffsetPaginatedResult<ReceiptExchangeRateDto>>(
    receiptExchangeRatesPath,
    { sourceCurrencyCode: source, targetCurrencyCode: target, toDate: asOf, limit: '1' },
    enabled && source !== target && IsoDateStringSchema.safeParse(asOf).success,
  );
  const receiptRate = receipt.data?.items[0];
  const useLedgerFallback = enabled && receipt.isSuccess && !receiptRate;
  const ledger = useApprovedSpotRate(source, target, asOf, useLedgerFallback);
  return {
    rate: receiptRate ?? (useLedgerFallback ? ledger.data?.items[0] : undefined),
    isFetching: receipt.isFetching || (useLedgerFallback && ledger.isFetching),
    error: receipt.error ?? (useLedgerFallback ? ledger.error : null),
  };
}

export function currencySettingsHref(
  base: string,
  source: string,
  target: string,
  entryDate: string,
) {
  return (
    base +
    '/settings/currencies?' +
    new URLSearchParams({
      from: source,
      to: target,
      date: entryDate,
    }).toString()
  );
}
