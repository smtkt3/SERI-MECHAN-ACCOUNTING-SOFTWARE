import { expect, it } from 'vitest';
import { earnings, businessQuery, maySeeEarnings, type LedgerRead } from './business-insights';
function fixture(changes: Record<string, unknown> = {}): LedgerRead {
  return async (dates) => {
    const ctx = { ...dates, baseCurrency: 'BDT', ledgerVersion: 'abc' };
    const groups = [
      {
        category: 'operating_revenue',
        classification: 'income',
        debit: '0',
        credit: '100.1000',
        closing: '-100.1000',
      },
      {
        category: 'direct_cost',
        classification: 'expense',
        debit: '10.0001',
        credit: '0',
        closing: '10.0001',
      },
    ];
    const items = groups.map((r) => ({
      subgroup: r.category,
      periodDebit: r.debit,
      periodCredit: r.credit,
    }));
    return {
      income: { ...ctx, groups },
      control: {
        ...ctx,
        items,
        totals: { periodDebit: '100.10', periodCredit: '100.10' },
        nextCursor: null,
        ...changes,
      },
    } as unknown as Awaited<ReturnType<LedgerRead>>;
  };
}
it('reports reconciled earnings with a dated link and exact amounts', async () => {
  const view = await earnings('Profit and expenses this month', '2028-03-31', 'BDT', fixture());
  expect(view.answer).toContain('90.0999');
  expect(view.sources[0]?.report).toContain('2028-03-31');
  expect(view.sources[1]?.report).toContain('2028-02-29');
  const day = await earnings('Profit and expenses yesterday', '2027-01-01', 'BDT', fixture());
  expect(day.sources[0]?.report).toContain('from=2026-12-31');
});
it('rejects missing grants, wrong currencies, stale and incomplete ledgers', async () => {
  expect(maySeeEarnings({ permissions: ['travel.reporting.read'] })).toBe(false);
  for (const diff of [
    { items: [] },
    { to: '2026-01-01' },
    { ledgerVersion: 'different' },
    { nextCursor: 'missing' },
    { baseCurrency: 'MYR' },
    { totals: { periodDebit: '12', periodCredit: '1' } },
  ])
    await expect(
      earnings('Profit and expenses today', '2026-12-02', 'BDT', fixture(diff)),
    ).rejects.toThrow();
});
it('keeps report context for short follow-ups', () => {
  expect(businessQuery('what about yesterday?', businessQuery('expenses'))).toBe(
    'Profit and expenses yesterday',
  );
  expect(businessQuery('how much profit last month?')).toBe('Profit and expenses last month');
  expect(businessQuery('delete expense')).toBeUndefined();
  expect(businessQuery('profit 12')).toBeUndefined();
  expect(businessQuery('লাভ আজ')).toBe('Profit and expenses today');
});
