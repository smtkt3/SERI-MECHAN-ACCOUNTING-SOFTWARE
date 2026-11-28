import { z } from 'zod';

/**
 * Precision-preserving monetary API contracts (ADR-010, MED-06).
 * Authoritative financial amounts, prices, rates, and quantities MUST always travel
 * as canonical exact decimal strings — NEVER as IEEE-754 JavaScript numbers,
 * scientific notation, or signed negative zero ("-0", "-0.00").
 */
export const CurrencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency code must be an uppercase 3-letter ISO-4217 code');

/**
 * NUMERIC(20, 4): up to 16 integer digits + up to 4 fractional digits.
 * Explicitly rejects negative zero ("-0", "-0.0000").
 */
export const MonetaryAmountStringSchema = z
  .string()
  .regex(
    /^(?!-0(?:\.0+)?$)-?(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/,
    'Monetary amount must be a canonical exact decimal string (NUMERIC(20,4), no negative zero)',
  );

/**
 * Non-negative NUMERIC(20, 4).
 */
export const NonNegativeMonetaryAmountStringSchema = z
  .string()
  .regex(
    /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/,
    'Amount must be a non-negative exact decimal string (NUMERIC(20,4))',
  );

/**
 * Unit price / fare component: NUMERIC(20, 6) — up to 14 integer digits + up to 6 fractional digits.
 * Prevents intermediate truncation on ticket fare components and per-unit inventory costs.
 */
export const UnitPriceStringSchema = z
  .string()
  .regex(
    /^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/,
    'Unit price must be a non-negative exact decimal string (NUMERIC(20,6))',
  );

/**
 * Exchange rate (FX): NUMERIC(20, 10) — strictly positive, up to 10 integer digits + up to 10 fractional digits.
 */
export const ExchangeRateStringSchema = z
  .string()
  .regex(
    /^(?:0\.(?:\d{0,9}[1-9])|[1-9]\d{0,9}(?:\.\d{1,10})?)$/,
    'Exchange rate must be a strictly positive exact decimal string (NUMERIC(20,10))',
  );

/**
 * Tax / interest / discount fraction: NUMERIC(10, 6) — non-negative, up to 4 integer digits + up to 6 fractional digits.
 */
export const RateFractionStringSchema = z
  .string()
  .regex(
    /^(?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/,
    'Rate fraction must be a non-negative decimal string (NUMERIC(10,6))',
  );

/**
 * Quantity / weight / units: NUMERIC(18, 6) — up to 12 integer digits + up to 6 fractional digits.
 * Explicitly rejects negative zero ("-0", "-0.000000").
 */
export const QuantityStringSchema = z
  .string()
  .regex(
    /^(?!-0(?:\.0+)?$)-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/,
    'Quantity must be a canonical exact decimal string (NUMERIC(18,6), no negative zero)',
  );

export const MoneyContractSchema = z.object({
  amount: MonetaryAmountStringSchema,
  currency: CurrencyCodeSchema,
});

export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;
export type MonetaryAmountString = z.infer<typeof MonetaryAmountStringSchema>;
export type UnitPriceString = z.infer<typeof UnitPriceStringSchema>;
export type ExchangeRateString = z.infer<typeof ExchangeRateStringSchema>;
export type MoneyContract = z.infer<typeof MoneyContractSchema>;
