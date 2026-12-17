import { describe, expect, it } from 'vitest';
import {
  checkOpeningBalances,
  openingItemRow,
  type CutoverBalance,
  type CutoverItem,
} from './opening-balance-data';

describe('opening balance check', () => {
  const cutover = '2026-12-01';
  const make = (currency: string) => {
    const common = { currency, cutover_date: cutover };
    const trial: CutoverBalance[] = [
      {
        ...common,
        reference: 'tb-ar',
        account_code: '1200',
        kind: 'receivable',
        debit: '100.0001',
        credit: '0',
      },
      {
        ...common,
        reference: 'tb-bank',
        account_code: '1100',
        kind: 'bank',
        debit: '50.0200',
        credit: '0',
      },
      {
        ...common,
        reference: 'tb-deposit',
        account_code: '1400',
        kind: 'airline_deposit',
        debit: '50.0000',
        credit: '0',
      },
      {
        ...common,
        reference: 'tb-ap',
        account_code: '2200',
        kind: 'payable',
        debit: '0',
        credit: '140.0001',
      },
      {
        ...common,
        reference: 'tb-advance',
        account_code: '2100',
        kind: 'advance',
        debit: '0',
        credit: '60.0200',
      },
    ];
    const schedules: CutoverItem[] = trial.map((row) =>
      openingItemRow.parse({
        ...row,
        reference: 'support-' + row.reference,
        party_reference: 'redacted',
      }),
    );
    return { trial, schedules };
  };

  it.each(['MYR', 'BDT'])(
    'ties exact amounts to receivables, payables, advances, deposits and bank in %s',
    (currency) => {
      const { trial, schedules } = make(currency);
      expect(checkOpeningBalances(trial, schedules, cutover, currency)).toMatchObject({
        reconciled: true,
        debit: '200.0201',
        credit: '200.0201',
        difference: '0.0000',
      });
      expect(checkOpeningBalances(trial, [], cutover, currency).reconciled).toBe(false);
    },
  );

  it('rejects a duplicate, another currency, and an older schedule regardless of the totals', () => {
    const { trial, schedules } = make('BDT');
    const [first] = schedules;
    if (!first) throw new Error('The duplicate check needs a sample schedule.');
    const report = checkOpeningBalances(
      trial,
      [
        ...schedules,
        first,
        { ...first, reference: 'different-currency', currency: 'MYR' },
        { ...first, reference: 'different-date', cutover_date: '2026-11-30' },
      ],
      cutover,
      'BDT',
    );
    expect(report.issues).toHaveLength(3);
    expect(report.reconciled).toBe(false);
  });
});
