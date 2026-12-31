import { describe, expect, it } from 'vitest';
import { accountingDay, summaryMoney, ungroupDecimal } from './format';

describe('accounting presentation', () => {
  it('formats date-only values in calendar order without parsing them as instants', () => {
    expect(accountingDay('2026-12-03')).toBe('03 Dec 2026');
    expect(accountingDay('2024-02-29')).toBe('29 Feb 2024');
    expect(accountingDay('')).toBe('');
    expect(accountingDay('2026-02-29')).toBe('2026-02-29');
  });

  it('accepts grouped decimal input without changing precision or ambiguous separators', () => {
    expect(ungroupDecimal('9,007,199,254,740,993.9999')).toBe('9007199254740993.9999');
    expect(ungroupDecimal('-1,000.00')).toBe('-1000.00');
    for (const value of ['', '0.000025', '1,20', '1e5', '01,234', '0.']) {
      expect(ungroupDecimal(value)).toBe(value);
    }
  });

  it('renders MYR and BDT to cents without floating point rounding', () => {
    expect(summaryMoney('0.0000', 'MYR')).toBe('0.00');
    expect(summaryMoney('36.0000', 'MYR')).toBe('36.00');
    expect(summaryMoney('36000.0000', 'MYR')).toBe('36,000.00');
    expect(summaryMoney('-16000.5000', 'MYR')).toBe('-16,000.50');
    expect(summaryMoney('9007199254740993.9999', 'MYR')).toBe('9,007,199,254,740,994.00');
    expect(summaryMoney('-0.0001', 'MYR')).toBe('0.00');
    expect(summaryMoney('1234.5678', 'BDT')).toBe('1,234.57');
    expect(summaryMoney('0.1200', 'BHD')).toBe('0.1200');
  });
});
