import Decimal from 'decimal.js';

/**
 * Isolated Decimal constructor (34 significant digits — IEEE 754 decimal128 equivalent).
 * Using `Decimal.clone(...)` prevents ANY third-party or unrelated module calling
 * global `Decimal.set(...)` from silently changing financial precision or rounding.
 */
const FinancialDecimalBase = Decimal.clone({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
  minE: -9e15,
  maxE: 9e15,
});

export type FinancialDecimalValue = InstanceType<typeof FinancialDecimalBase>;

export type MonetaryRoundingMode = 'half_up' | 'half_even';

export interface DecimalPrecisionSpec {
  readonly name: string;
  readonly precision: number;
  readonly scale: number;
  readonly maxIntegerDigits: number;
  readonly allowNegative: boolean;
  readonly allowZero: boolean;
}

/**
 * Approved ERP precision profiles matching PostgreSQL `NUMERIC(p, s)` 1:1 (ADR-010 & Phase 04 Section 13).
 */
export const FINANCIAL_PRECISION_SPECS = {
  MONEY: {
    name: 'MONEY',
    precision: 20,
    scale: 4,
    maxIntegerDigits: 16,
    allowNegative: true,
    allowZero: true,
  },
  NON_NEGATIVE_MONEY: {
    name: 'NON_NEGATIVE_MONEY',
    precision: 20,
    scale: 4,
    maxIntegerDigits: 16,
    allowNegative: false,
    allowZero: true,
  },
  UNIT_PRICE: {
    name: 'UNIT_PRICE',
    precision: 20,
    scale: 6,
    maxIntegerDigits: 14,
    allowNegative: false,
    allowZero: true,
  },
  EXCHANGE_RATE: {
    name: 'EXCHANGE_RATE',
    precision: 20,
    scale: 10,
    maxIntegerDigits: 10,
    allowNegative: false,
    allowZero: false,
  },
  QUANTITY: {
    name: 'QUANTITY',
    precision: 18,
    scale: 6,
    maxIntegerDigits: 12,
    allowNegative: true,
    allowZero: true,
  },
  RATE_FRACTION: {
    name: 'RATE_FRACTION',
    precision: 10,
    scale: 6,
    maxIntegerDigits: 4,
    allowNegative: false,
    allowZero: true,
  },
} as const satisfies Record<string, DecimalPrecisionSpec>;

export type FinancialPrecisionProfile = keyof typeof FINANCIAL_PRECISION_SPECS;

export const SAME_CURRENCY_EXCHANGE_RATE = '1.0000000000';

export class FinancialMathError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FinancialMathError';
    this.code = code;
  }
}

const STRICT_DECIMAL_STRING_REGEX = /^(-?)(\d+)(?:\.(\d+))?$/;

function toDecimalRoundingMode(mode: MonetaryRoundingMode): Decimal.Rounding {
  switch (mode) {
    case 'half_up':
      return Decimal.ROUND_HALF_UP;
    case 'half_even':
      return Decimal.ROUND_HALF_EVEN;
  }
}

function getSpec(
  profileOrSpec: FinancialPrecisionProfile | DecimalPrecisionSpec,
): DecimalPrecisionSpec {
  return typeof profileOrSpec === 'string'
    ? FINANCIAL_PRECISION_SPECS[profileOrSpec]
    : profileOrSpec;
}

/**
 * Strictly parses an exact decimal string against a PostgreSQL-aligned `NUMERIC(p, s)` spec.
 * - Rejects non-string inputs (blocks JS numbers at runtime as well as compile time).
 * - Rejects scientific notation, NaN, Infinity, whitespace-only, leading/trailing spaces, plus signs.
 * - Rejects negative zero ("-0", "-0.00").
 * - Rejects integer overflow (> p - s integer digits) and excessive fractional scale (> s fractional digits)
 *   so inputs are NEVER silently rounded by PostgreSQL.
 */
export function parseFinancialDecimal(
  input: string,
  profileOrSpec: FinancialPrecisionProfile | DecimalPrecisionSpec = 'MONEY',
): FinancialDecimalValue {
  if (typeof input !== 'string') {
    throw new FinancialMathError(
      'DECIMAL_STRING_REQUIRED',
      'Authoritative financial decimals MUST be supplied as exact strings, never JavaScript numbers.',
    );
  }

  const spec = getSpec(profileOrSpec);
  const match = STRICT_DECIMAL_STRING_REGEX.exec(input);
  if (!match) {
    throw new FinancialMathError(
      'INVALID_DECIMAL_FORMAT',
      `Value "${input}" is not a canonical exact decimal string for ${spec.name} (scientific notation, whitespace, and non-numeric symbols are prohibited).`,
    );
  }

  const sign = match[1] ?? '';
  const rawIntPart = match[2] ?? '';
  const rawFracPart = match[3] ?? '';

  // Reject uncanonical leading zeros such as "0012.34"
  if (rawIntPart.length > 1 && rawIntPart.startsWith('0')) {
    throw new FinancialMathError(
      'NON_CANONICAL_LEADING_ZEROS',
      `Value "${input}" contains redundant leading zeros and is not canonical.`,
    );
  }

  const normalizedIntPart = rawIntPart.replace(/^0+(?=\d)/, '');
  const isAllZero = /^0+$/.test(rawIntPart) && (rawFracPart === '' || /^0+$/.test(rawFracPart));

  if (sign === '-' && isAllZero) {
    throw new FinancialMathError(
      'NEGATIVE_ZERO_PROHIBITED',
      `Negative zero "${input}" is prohibited in canonical financial contracts.`,
    );
  }

  if (sign === '-' && !spec.allowNegative) {
    throw new FinancialMathError(
      'NEGATIVE_VALUE_PROHIBITED',
      `${spec.name} does not permit negative values.`,
    );
  }

  if (isAllZero && !spec.allowZero) {
    throw new FinancialMathError(
      'ZERO_VALUE_PROHIBITED',
      `${spec.name} must be strictly positive (greater than zero).`,
    );
  }

  if (rawFracPart.length > spec.scale) {
    throw new FinancialMathError(
      'EXCESSIVE_DECIMAL_SCALE',
      `${spec.name} allows at most ${String(spec.scale)} fractional digits (NUMERIC(${String(spec.precision)},${String(spec.scale)})); received ${String(rawFracPart.length)}.`,
    );
  }

  if (!isAllZero && normalizedIntPart.length > spec.maxIntegerDigits) {
    throw new FinancialMathError(
      'DECIMAL_PRECISION_OVERFLOW',
      `${spec.name} allows at most ${String(spec.maxIntegerDigits)} integer digits (NUMERIC(${String(spec.precision)},${String(spec.scale)})); received ${String(normalizedIntPart.length)}.`,
    );
  }

  const value = new FinancialDecimalBase(input);
  if (!value.isFinite()) {
    throw new FinancialMathError('NON_FINITE_DECIMAL', `Decimal "${input}" is not finite.`);
  }
  return value;
}

/**
 * Formats a FinancialDecimalValue to a fixed canonical string without negative zero or scientific notation.
 */
export function formatFixedDecimal(value: FinancialDecimalValue, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 10) {
    throw new FinancialMathError(
      'INVALID_SCALE',
      `Decimal formatting scale must be an integer between 0 and 10; received ${String(scale)}.`,
    );
  }
  const normalized = value.isZero() ? new FinancialDecimalBase('0') : value;
  return normalized.toFixed(scale);
}

/**
 * Rounds a parsed decimal string or FinancialDecimalValue at an explicit accounting boundary.
 */
export function roundDecimal(
  input: string | FinancialDecimalValue,
  scale: number,
  roundingMode: MonetaryRoundingMode = 'half_up',
): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 10) {
    throw new FinancialMathError(
      'INVALID_SCALE',
      `Rounding scale must be an integer between 0 and 10; received ${String(scale)}.`,
    );
  }
  const dec =
    typeof input === 'string'
      ? parseFinancialDecimal(input, {
          name: 'ROUNDING_INPUT',
          precision: 34,
          scale: 16,
          maxIntegerDigits: 18,
          allowNegative: true,
          allowZero: true,
        })
      : input;

  const rounded = dec.toDecimalPlaces(scale, toDecimalRoundingMode(roundingMode));
  return formatFixedDecimal(rounded, scale);
}

/**
 * Validates ISO 4217 minor-unit scale (0 for JPY/KRW, 2 for MYR/USD/SGD/BDT, 3 for KWD/BHD/OMR, max 4)
 * and rounds a monetary amount strictly at the currency minor-unit boundary.
 */
export function roundToCurrencyMinorUnits(
  amount: string,
  minorUnitScale: number,
  roundingMode: MonetaryRoundingMode = 'half_up',
): string {
  if (!Number.isInteger(minorUnitScale) || minorUnitScale < 0 || minorUnitScale > 4) {
    throw new FinancialMathError(
      'INVALID_CURRENCY_MINOR_UNIT',
      `Currency minor unit scale must be an integer between 0 and 4; received ${String(minorUnitScale)}.`,
    );
  }
  const parsed = parseFinancialDecimal(amount, 'MONEY');
  return roundDecimal(parsed, minorUnitScale, roundingMode);
}

/**
 * Validates that a currency amount string does not exceed the currency's minor-unit scale
 * (useful at settlement/payment boundaries where fractional sen must be explicitly rejected).
 */
export function assertFitsCurrencyMinorUnits(amount: string, minorUnitScale: number): string {
  if (!Number.isInteger(minorUnitScale) || minorUnitScale < 0 || minorUnitScale > 4) {
    throw new FinancialMathError(
      'INVALID_CURRENCY_MINOR_UNIT',
      `Currency minor unit scale must be an integer between 0 and 4; received ${String(minorUnitScale)}.`,
    );
  }
  const parsed = parseFinancialDecimal(amount, {
    name: `CURRENCY_MINOR_${String(minorUnitScale)}`,
    precision: 20,
    scale: minorUnitScale,
    maxIntegerDigits: 16,
    allowNegative: true,
    allowZero: true,
  });
  return formatFixedDecimal(parsed, minorUnitScale);
}

/**
 * Exact decimal comparison returning -1, 0, or 1.
 */
export function compareDecimals(
  left: string,
  right: string,
  profile: FinancialPrecisionProfile = 'MONEY',
): -1 | 0 | 1 {
  const a = parseFinancialDecimal(left, profile);
  const b = parseFinancialDecimal(right, profile);
  const cmp = a.comparedTo(b);
  if (cmp < 0) return -1;
  if (cmp > 0) return 1;
  return 0;
}

export function decimalsEqual(
  left: string,
  right: string,
  profile: FinancialPrecisionProfile = 'MONEY',
): boolean {
  return compareDecimals(left, right, profile) === 0;
}

export function isDecimalZero(
  value: string,
  profile: FinancialPrecisionProfile = 'MONEY',
): boolean {
  return parseFinancialDecimal(value, profile).isZero();
}

export function isDecimalPositive(
  value: string,
  profile: FinancialPrecisionProfile = 'MONEY',
): boolean {
  const dec = parseFinancialDecimal(value, profile);
  return dec.isPositive() && !dec.isZero();
}

/**
 * Validates and normalises a strictly positive exchange rate matching PostgreSQL `NUMERIC(20, 10)`.
 */
export function parsePositiveExchangeRate(rate: string): string {
  const parsed = parseFinancialDecimal(rate, 'EXCHANGE_RATE');
  return formatFixedDecimal(parsed, FINANCIAL_PRECISION_SPECS.EXCHANGE_RATE.scale);
}

/**
 * Computes the controlled reciprocal of a strictly positive exchange rate (`1 / rate`)
 * using 34-digit intermediate precision and rounds explicitly to `scale` (default 10, `NUMERIC(20,10)`).
 * Explicitly guards against underflow to zero or integer overflow (> 10 integer digits).
 */
export function calculateReciprocalRate(
  rate: string,
  roundingMode: MonetaryRoundingMode = 'half_up',
  scale: number = FINANCIAL_PRECISION_SPECS.EXCHANGE_RATE.scale,
): string {
  if (!Number.isInteger(scale) || scale < 1 || scale > 10) {
    throw new FinancialMathError(
      'INVALID_SCALE',
      `Exchange rate reciprocal scale must be between 1 and 10; received ${String(scale)}.`,
    );
  }
  const parsed = parseFinancialDecimal(rate, 'EXCHANGE_RATE');
  const reciprocal = new FinancialDecimalBase('1')
    .dividedBy(parsed)
    .toDecimalPlaces(scale, toDecimalRoundingMode(roundingMode));

  if (reciprocal.isZero() || !reciprocal.isPositive()) {
    throw new FinancialMathError(
      'RECIPROCAL_RATE_UNDERFLOW',
      `Reciprocal of rate "${rate}" underflows to zero at scale ${String(scale)}.`,
    );
  }

  const formatted = formatFixedDecimal(reciprocal, scale);
  // Re-validate against EXCHANGE_RATE bounds to guarantee PostgreSQL NUMERIC(20,10) safety
  parseFinancialDecimal(formatted, 'EXCHANGE_RATE');
  return formatted;
}

/**
 * Converts an amount using an explicit positive exchange rate without rounding intermediate products,
 * rounding ONLY once at the target currency's minor-unit boundary.
 */
export function convertAmountWithExchangeRate(params: {
  readonly amount: string;
  readonly sourceCurrency: string;
  readonly targetCurrency: string;
  readonly exchangeRate: string;
  readonly targetMinorUnitScale: number;
  readonly roundingMode?: MonetaryRoundingMode;
}): {
  readonly convertedAmount: string;
  readonly unroundedProduct: string;
  readonly effectiveRate: string;
} {
  const roundingMode = params.roundingMode ?? 'half_up';
  const parsedAmount = parseFinancialDecimal(params.amount, 'MONEY');

  if (params.sourceCurrency.toUpperCase() === params.targetCurrency.toUpperCase()) {
    const rate = parsePositiveExchangeRate(params.exchangeRate);
    if (!decimalsEqual(rate, SAME_CURRENCY_EXCHANGE_RATE, 'EXCHANGE_RATE')) {
      throw new FinancialMathError(
        'SAME_CURRENCY_RATE_MUST_BE_ONE',
        `Same-currency conversion (${params.sourceCurrency} -> ${params.targetCurrency}) requires exchange rate 1.0000000000.`,
      );
    }
    const rounded = roundDecimal(parsedAmount, params.targetMinorUnitScale, roundingMode);
    return {
      convertedAmount: rounded,
      unroundedProduct: parsedAmount.toFixed(),
      effectiveRate: SAME_CURRENCY_EXCHANGE_RATE,
    };
  }

  const parsedRate = parseFinancialDecimal(params.exchangeRate, 'EXCHANGE_RATE');
  const product = parsedAmount.times(parsedRate);
  const rounded = roundDecimal(product, params.targetMinorUnitScale, roundingMode);

  // Verify final result fits PostgreSQL MONEY NUMERIC(20,4)
  parseFinancialDecimal(rounded, 'MONEY');

  return {
    convertedAmount: rounded,
    unroundedProduct: product.toFixed(),
    effectiveRate: formatFixedDecimal(parsedRate, 10),
  };
}
