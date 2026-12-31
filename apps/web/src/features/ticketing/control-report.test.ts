import { describe, expect, it } from 'vitest';
import type { DebtAccountBalance, DebtCoverage } from '@erp/contracts';
import {
  accountFilter,
  ageingBands,
  controlAmount,
  controlSummary,
  isDormant,
} from './control-report';

const item: DebtAccountBalance = {
  id: 'fixture',
  name: 'Receivables',
  code: '1200',
  status: 'active',
  side: 'receivable',
  valuation: false,
  opening: '0.0000',
  debit: '0',
  credit: '0',
  closing: '0',
  ticket: '0',
  otherSupported: '0',
  difference: '0.0000',
  ticketDifference: '0',
  matched: true,
  unsupported: [],
};
const side: DebtCoverage = {
  configured: true,
  numerical: 'matched',
  book: '0',
  ticket: '0',
  difference: '0',
  catalogueOpening: 'unverified',
  sourceCoverage: 'ticket_only',
  ageing: {
    notDue: '0',
    dueToday: '0',
    days1To30: '0',
    days31To60: '0',
    over60: '0',
    unknown: '0',
  },
};
const debtCoverage = { receivable: side, payable: side };

describe('Control reconciliation presentation', () => {
  it('sums absolute gaps from all accounts without netting, rounding early or changing the rows', () => {
    const change = { ...item, difference: '-15000000000000000.0060', matched: false };
    const opposite = { ...change, difference: '15000000000000000.0060', id: 'offset' };
    const result = controlSummary({
      debtCoverage: { ...debtCoverage, receivable: { ...side, numerical: 'difference' } },
      debtAccounts: [change, opposite],
    });
    expect(controlAmount(result.gap)).toBe('30,000,000,000,000,000.01');
    expect(result).toMatchObject({ differences: 2, matched: false });
    expect(change.difference).toBe('-15000000000000000.0060');
    expect(controlAmount('0.0001')).toBe('<0.01');
  });
  it('does not turn restricted, unavailable or unclassified data into a zero', () => {
    expect(controlSummary({ debtCoverage, debtAccounts: null })).toMatchObject({
      gap: null,
      matched: false,
    });
    expect(
      controlSummary({
        debtCoverage: {
          ...debtCoverage,
          payable: { ...side, numerical: 'unavailable', book: null },
        },
        debtAccounts: [],
      }),
    ).toMatchObject({ gap: null, matched: false });
    const conflict = { ...item, side: 'conflict' as const, difference: null, matched: false };
    expect(controlSummary({ debtCoverage, debtAccounts: [conflict] })).toMatchObject({
      gap: null,
      matched: false,
      unclassified: 1,
      differences: 0,
    });
    expect(accountFilter(conflict)).toBe('unclassified');
    expect(isDormant(conflict)).toBe(false);
    expect(controlAmount(null)).toBe('Unavailable');
  });
  it('keeps incomplete coverage and offsetting source discrepancies in review', () => {
    const sourceMismatch = {
      ...item,
      matched: false,
      unsupported: [{ source: 'ledger', documentType: 'journal', balance: '12' }],
      ticketDifference: '-12',
    };
    expect(accountFilter(sourceMismatch)).toBe('differences');
    expect(controlSummary({ debtCoverage, debtAccounts: [sourceMismatch] })).toMatchObject({
      gap: '0',
      matched: false,
      differences: 1,
    });
    expect(
      controlSummary({
        debtCoverage: { ...debtCoverage, payable: { ...side, configured: false } },
        debtAccounts: [item],
      }).matched,
    ).toBe(false);
    expect(controlSummary({ debtCoverage, debtAccounts: [item] }).matched).toBe(true);
  });
  it('hides only dormant zero accounts', () => {
    expect(isDormant(item)).toBe(true);
    expect(isDormant({ ...item, debit: '6440', credit: '6440' })).toBe(false);
    expect(isDormant({ ...item, opening: '-0.0001' })).toBe(false);
    expect(isDormant({ ...item, matched: false })).toBe(false);
    expect(
      isDormant({
        ...item,
        unsupported: [{ source: 'ledger', documentType: 'journal', balance: '0' }],
      }),
    ).toBe(false);
  });
  it('keeps all six ageing groups, with zero-safe bars and signed amounts', () => {
    expect(ageingBands(side.ageing).every((band) => band.width === '0%')).toBe(true);
    const bands = ageingBands({
      ...side.ageing,
      dueToday: '20.00',
      over60: '40.00',
      unknown: '-10.00',
    });
    expect(bands.map((band) => band.value)).toEqual(['0', '20.00', '0', '0', '40.00', '-10.00']);
    expect(bands.map((band) => band.width)).toEqual([
      '0.00%',
      '50.00%',
      '0.00%',
      '0.00%',
      '100.00%',
      '25.00%',
    ]);
  });
});
