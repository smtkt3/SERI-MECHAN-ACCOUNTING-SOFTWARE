import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  addFinancialDecimals,
  assertFitsCurrencyMinorUnits,
  calculateChainedLineAmount,
  calculateReciprocalRate,
  compareDecimals,
  convertAmountWithExchangeRate,
  decimalsEqual,
  divideFinancialDecimals,
  FINANCIAL_PRECISION_SPECS,
  FINANCIAL_WORKING_PRECISION,
  FinancialMathError,
  isDecimalPositive,
  isDecimalZero,
  multiplyFinancialDecimals,
  parseFinancialDecimal,
  parsePositiveExchangeRate,
  roundDecimal,
  roundToCurrencyMinorUnits,
  SAME_CURRENCY_EXCHANGE_RATE,
  subtractFinancialDecimals,
} from '../src/index';

describe('@erp/financial-math — Exact Decimal & Financial Mathematics Foundation (Section 13)', () => {
  it('remains completely isolated from global Decimal.set(...) mutations', () => {
    const prevPrecision = Decimal.precision;
    const prevRounding = Decimal.rounding;
    try {
      // Simulate an unrelated dependency corrupting global Decimal configuration
      Decimal.set({ precision: 3, rounding: Decimal.ROUND_DOWN });

      const reciprocal = calculateReciprocalRate('4.4725', 'half_up', 10);
      expect(reciprocal).toBe('0.2235885970');

      const converted = convertAmountWithExchangeRate({
        amount: '12345.6789',
        sourceCurrency: 'USD',
        targetCurrency: 'MYR',
        exchangeRate: '4.4725123456',
        targetMinorUnitScale: 2,
        roundingMode: 'half_up',
      });
      expect(converted.convertedAmount).toBe('55216.20');
    } finally {
      Decimal.set({ precision: prevPrecision, rounding: prevRounding });
    }
  });

  it('strictly validates decimal strings and rejects floats, negative zero, scientific notation, overflow, and excess scale', () => {
    expect(parseFinancialDecimal('1250.5000', 'MONEY').toFixed(4)).toBe('1250.5000');
    expect(parseFinancialDecimal('0', 'MONEY').toFixed(4)).toBe('0.0000');
    expect(parseFinancialDecimal('-9999999999999999.9999', 'MONEY').toFixed(4)).toBe(
      '-9999999999999999.9999',
    );

    // Runtime rejection of JS numbers
    expect(() => parseFinancialDecimal(100.25 as unknown as string, 'MONEY')).toThrow(
      FinancialMathError,
    );

    // Negative zero rejected
    expect(() => parseFinancialDecimal('-0', 'MONEY')).toThrow(/NEGATIVE_ZERO|prohibited/i);
    expect(() => parseFinancialDecimal('-0.00', 'MONEY')).toThrow(/NEGATIVE_ZERO|prohibited/i);

    // Scientific notation & whitespace rejected
    expect(() => parseFinancialDecimal('1e5', 'MONEY')).toThrow(FinancialMathError);
    expect(() => parseFinancialDecimal(' 10.00 ', 'MONEY')).toThrow(FinancialMathError);
    expect(() => parseFinancialDecimal('+10.00', 'MONEY')).toThrow(FinancialMathError);
    expect(() => parseFinancialDecimal('0010.00', 'MONEY')).toThrow(FinancialMathError);

    // Excessive fractional scale rejected (NEVER rely on silent PostgreSQL rounding)
    expect(() => parseFinancialDecimal('10.12345', 'MONEY')).toThrow(/fractional digits/i);
    expect(() => parseFinancialDecimal('4.12345678901', 'EXCHANGE_RATE')).toThrow(
      /fractional digits/i,
    );
    expect(() => parseFinancialDecimal('0.0800001', 'RATE_FRACTION')).toThrow(/fractional digits/i);

    // Integer precision overflow rejected
    expect(() => parseFinancialDecimal('10000000000000000.00', 'MONEY')).toThrow(/integer digits/i);
    expect(() => parseFinancialDecimal('10000000000.0000000000', 'EXCHANGE_RATE')).toThrow(
      /integer digits/i,
    );
  });

  it('enforces positive exchange rates, controlled reciprocal accuracy, and underflow/overflow guards', () => {
    expect(parsePositiveExchangeRate('4.4725')).toBe('4.4725000000');
    expect(() => parsePositiveExchangeRate('0')).toThrow(FinancialMathError);
    expect(() => parsePositiveExchangeRate('0.0000000000')).toThrow(FinancialMathError);
    expect(() => parsePositiveExchangeRate('-4.4725')).toThrow(FinancialMathError);

    // Controlled reciprocal accuracy (1 / 4.4725 = 0.22358859698155394...)
    expect(calculateReciprocalRate('4.4725', 'half_up', 10)).toBe('0.2235885970');
    expect(calculateReciprocalRate('2', 'half_up', 10)).toBe('0.5000000000');

    // Reciprocal overflow guard (1 / 0.00000000001 -> invalid input; 1 / 0.0000000001 = 10_000_000_000 = 11 int digits > 10)
    expect(() => calculateReciprocalRate('0.0000000001', 'half_up', 10)).toThrow(
      FinancialMathError,
    );
    // Exact boundary: 1 / 0.000000001 = 1_000_000_000 (10 integer digits -> fits NUMERIC(20,10))
    expect(calculateReciprocalRate('0.000000001', 'half_up', 10)).toBe('1000000000.0000000000');
  });

  it('handles half_up vs half_even rounding boundaries and 0/2/3-decimal ISO 4217 currency minor units', () => {
    // Halfway tie boundary: 2.505 -> half_up = 2.51, half_even = 2.50; 2.515 -> half_up = 2.52, half_even = 2.52
    expect(roundDecimal('2.505', 2, 'half_up')).toBe('2.51');
    expect(roundDecimal('2.505', 2, 'half_even')).toBe('2.50');
    expect(roundDecimal('2.515', 2, 'half_up')).toBe('2.52');
    expect(roundDecimal('2.515', 2, 'half_even')).toBe('2.52');

    // Zero-decimal currency (JPY)
    expect(roundToCurrencyMinorUnits('1500.50', 0, 'half_up')).toBe('1501');
    expect(roundToCurrencyMinorUnits('1500.50', 0, 'half_even')).toBe('1500');
    expect(assertFitsCurrencyMinorUnits('1500', 0)).toBe('1500');
    expect(() => assertFitsCurrencyMinorUnits('1500.5', 0)).toThrow(/fractional digits/i);

    // Two-decimal currency (MYR / BDT / USD / SGD)
    expect(roundToCurrencyMinorUnits('100.125', 2, 'half_up')).toBe('100.13');
    expect(assertFitsCurrencyMinorUnits('100.13', 2)).toBe('100.13');

    // Three-decimal currency (KWD)
    expect(roundToCurrencyMinorUnits('10.1235', 3, 'half_up')).toBe('10.124');
    expect(assertFitsCurrencyMinorUnits('10.124', 3)).toBe('10.124');
  });

  it('performs exact comparisons and same-currency rate-of-one validation', () => {
    expect(compareDecimals('10.50', '10.5000')).toBe(0);
    expect(decimalsEqual('10.50', '10.5000')).toBe(true);
    expect(compareDecimals('10.50', '10.51')).toBe(-1);
    expect(compareDecimals('10.51', '10.50')).toBe(1);
    expect(isDecimalZero('0.0000')).toBe(true);
    expect(isDecimalPositive('0.0001')).toBe(true);
    expect(isDecimalPositive('0.0000')).toBe(false);

    // Same-currency conversion MUST use rate = 1
    expect(
      convertAmountWithExchangeRate({
        amount: '250.50',
        sourceCurrency: 'MYR',
        targetCurrency: 'MYR',
        exchangeRate: SAME_CURRENCY_EXCHANGE_RATE,
        targetMinorUnitScale: 2,
      }).convertedAmount,
    ).toBe('250.50');

    expect(() =>
      convertAmountWithExchangeRate({
        amount: '250.50',
        sourceCurrency: 'MYR',
        targetCurrency: 'MYR',
        exchangeRate: '1.05',
        targetMinorUnitScale: 2,
      }),
    ).toThrow(/SAME_CURRENCY_RATE_MUST_BE_ONE|requires exchange rate 1/i);

    // Verify approved specs match ADR-010 verbatim
    expect(FINANCIAL_PRECISION_SPECS.MONEY).toMatchObject({ precision: 20, scale: 4 });
    expect(FINANCIAL_PRECISION_SPECS.UNIT_PRICE).toMatchObject({ precision: 20, scale: 6 });
    expect(FINANCIAL_PRECISION_SPECS.EXCHANGE_RATE).toMatchObject({ precision: 20, scale: 10 });
    expect(FINANCIAL_PRECISION_SPECS.QUANTITY).toMatchObject({ precision: 18, scale: 6 });
    expect(FINANCIAL_PRECISION_SPECS.RATE_FRACTION).toMatchObject({ precision: 10, scale: 6 });
    expect(FINANCIAL_WORKING_PRECISION).toBe(80);
  });

  it('preserves 80-digit exact intermediate precision for maximum operands, chained calculations, and repeating decimals (Phase 04A Section 4)', () => {
    // 1. Max MONEY (20 digits) * Max EXCHANGE_RATE (20 digits) = exact 40 significant digits (34 digits would have truncated!)
    const maxProduct = multiplyFinancialDecimals(
      '9999999999999999.9999',
      '9999999999.9999999999',
      'MONEY',
      'EXCHANGE_RATE',
    );
    expect(maxProduct.toFixed()).toBe('99999999999999999998000000.00000000000001');

    // 2. Chained 4-operand exact product: QUANTITY * UNIT_PRICE * (1 + RATE_FRACTION) * EXCHANGE_RATE
    //    No premature intermediate rounding before final currency minor-unit boundary
    const chained = calculateChainedLineAmount({
      quantity: '123.456789',
      unitPrice: '9876.543211',
      rateFraction: '0.080000',
      exchangeRate: '4.4725123456',
      targetMinorUnitScale: 2,
      roundingMode: 'half_up',
    });
    expect(chained.unroundedAmount).toBe('5889728.138810055545313436257792');
    expect(chained.roundedAmount).toBe('5889728.14');

    // 3. Repeating decimal division (100 / 3 * 3) stays accurate across 80 working digits
    const oneThird = divideFinancialDecimals('100.00', '3', 'MONEY', 'EXCHANGE_RATE');
    const restored = multiplyFinancialDecimals(oneThird, '3', 'MONEY', 'EXCHANGE_RATE');
    expect(roundDecimal(restored, 2, 'half_up')).toBe('100.00');
    expect(roundDecimal(restored, 4, 'half_even')).toBe('100.0000');

    // 4. Addition & subtraction remain exact with zero float drift (0.1 + 0.2 === 0.3)
    const sum = addFinancialDecimals('0.10', '0.20', 'MONEY');
    expect(sum.toFixed(2)).toBe('0.30');
    const diff = subtractFinancialDecimals('1000000000000.0001', '0.0001', 'MONEY');
    expect(diff.toFixed(4)).toBe('1000000000000.0000');

    // 5. Division by zero and PostgreSQL MONEY overflow on final output are explicitly rejected
    expect(() => divideFinancialDecimals('100.00', '0', 'MONEY', 'MONEY')).toThrow(
      /DIVISION_BY_ZERO|prohibited/i,
    );
    expect(() =>
      convertAmountWithExchangeRate({
        amount: '9999999999999999.9999',
        sourceCurrency: 'USD',
        targetCurrency: 'MYR',
        exchangeRate: '10.0000000000',
        targetMinorUnitScale: 2,
      }),
    ).toThrow(/DECIMAL_PRECISION_OVERFLOW|integer digits/i);
  });
});
