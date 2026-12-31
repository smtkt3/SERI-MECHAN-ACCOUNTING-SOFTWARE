import type { LedgerManagementReport, CardRegister } from '@erp/contracts';
import { expect, it } from 'vitest';
import { balances, pendingCards } from './balances';
it.each(['MYR', 'BDT'])(
  'retains sub-cent corrections and checks the control for %s',
  (baseCurrency) => {
    const report = {
      baseCurrency,
      totals: { received: '10', paid: '10', adjustment: '-0.0001' },
      groups: [
        {
          cashKind: 'cash',
          opening: '12.5',
          debit: '0',
          credit: '10',
          adjustment: '-0.0001',
          closing: '2.4999',
        },
        {
          cashKind: 'bank',
          opening: '9',
          debit: '10',
          credit: '0',
          adjustment: '0',
          closing: '19',
        },
      ],
      cashClosing: '21.4999',
    } as LedgerManagementReport;
    expect(balances(report)).toEqual({ cash: '2.4999', bank: '19.0000' });
    expect(balances({ ...report, totals: { ...report.totals, paid: '9.9999' } })).toBeUndefined();
    expect(balances({ ...report, cashClosing: '21.5000' })).toBeUndefined();
  },
);
it('retains settled fees for disputed deposits', () => {
  const data = {
    today: '2026-12-30',
    items: [
      {
        id: '1',
        saleId: 's1',
        receipt: 'r',
        voucherId: 'v',
        bankId: 'b',
        bank: 'bank',
        branchId: null,
        reference: 'ref',
        capturedOn: '2026-12-29',
        fee: '0',
        net: '300',
        entryDate: '2026-12-29',
        payoutId: null,
        paidOn: null,
        depositReference: null,
        journalId: null,
        history: [],
        amount: '300',
        status: 'dispute',
        expectedDate: '2026-12-29',
      },
      { payoutId: 'paid', status: 'dispute', paidOn: '2026-12-30', fee: '5' },
    ],
  } as CardRegister;
  expect(pendingCards(data)).toEqual({
    gross: '300.0000',
    fees: '5.0000',
    overdue: 1,
    disputes: 2,
  });
});
