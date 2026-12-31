import { it, expect } from 'vitest';
import { priorities } from './financial-overview';
import { respond } from './seri-insights';
const day = '2026-12-21';
export const debt = {
  numerical: 'matched' as const,
  ageing: {
    notDue: '0',
    dueToday: '0',
    days1To30: '1.0023',
    days31To60: '2',
    over60: '0.0100',
    unknown: '0',
  },
};
export const overview = {
  companyId: 'here',
  currency: 'BDT',
  from: day,
  to: day,
  asOf: day,
  complete: true,
  configured: true,
  cashBankBalance: '998.4521',
  customerReceivables: '13.0123',
  outstandingPayables: '6.45',
  collections: { amount: '1', count: 1 },
  debtCoverage: { receivable: debt, payable: debt },
};
it('flags overdue, incomplete and unreconciled items separately', () => {
  const result = priorities({
    ...overview,
    configured: false,
    debtCoverage: {
      receivable: debt,
      payable: { numerical: 'difference', ageing: { ...debt.ageing, dueToday: '120' } },
    },
  });
  expect(result.join(' ')).toContain('Supplier control');
  expect(result.join(' ')).toContain('Customer overdue · BDT 3.0123');
  expect(result.join(' ')).toContain('Supplier due today');
  expect(result.join(' ')).toContain('partial');
});
it('verifies report scope, exact ageing, hidden bank and incomplete coverage', async () => {
  const ask = (row: unknown, cash = false) =>
    respond(
      'Financial overview',
      day,
      { id: 'here', baseCurrency: 'BDT', cash },
      () => Promise.resolve(row),
      new AbortController().signal,
    );
  expect((await ask(overview)).answer).not.toContain('998');
  expect((await ask(overview, true)).answer).toContain('998.4521');
  expect((await ask(overview)).answer).toContain('3.0123');
  expect((await ask({ ...overview, complete: false })).answer).toContain('Partial');
  for (const v of [
    { companyId: 'other' },
    { to: '2020-01-01' },
    { currency: 'MYR' },
    { customerReceivables: 'NaN' },
  ])
    await expect(ask({ ...overview, ...v })).rejects.toThrow();
});
