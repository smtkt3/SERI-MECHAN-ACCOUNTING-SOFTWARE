import { it, expect } from 'vitest';
import { inspectSales, investigateSales, respond } from './seri-insights';
const scope = { id: 'only', baseCurrency: 'MYR' };
function snapshot(month: string) {
  const from = month + '01',
    to = month + '04';
  const second = month === '2026-02-';
  const buckets = (second ? ['10', '10', '10', '30'] : ['10', '10', '10', '10']).map(
    (amount, i) => ({
      amount,
      tickets: i === 3 && second ? 3 : 1,
      customers: 1,
      buyingAgents: 0,
      date: month + '0' + String(i + 1),
    }),
  );
  return {
    companyId: 'only',
    currency: 'MYR',
    from,
    to,
    asOf: to,
    salesInsights: {
      monthly: {
        from,
        to,
        buckets,
        tickets: second ? 6 : 4,
        customers: 1,
        buyingAgents: 0,
        amount: second ? '60' : '40',
      },
    },
  };
}
it('separates volume from mix, detects a daily spike and links to its date', async () => {
  const result = await respond(
    'Sales investigation',
    '2026-02-04',
    scope,
    async (p) => snapshot((p.from ?? '').slice(0, 8)),
    new AbortController().signal,
  );
  expect(result.sources).toHaveLength(3);
  expect(result.sources[2]?.report).toContain('from=2026-02-04');
  expect(result.answer).toContain('prior average · MYR 20.0000');
  expect(result.answer).toContain('price and mix · MYR 0.0000');
  expect(investigateSales('why?', 'Tickets today')).toBe('Sales investigation');
  expect(investigateSales('why?', 'Cash balance')).toBeUndefined();
});
it('refuses mixed scopes, missing days and unequal periods', () => {
  const a = snapshot('2026-02-'),
    b = snapshot('2026-01-');
  expect(() => inspectSales(a, scope, a.to, { ...b, companyId: 'different' }, b.to)).toThrow();
  expect(() => inspectSales(a, scope, a.to, b, '2026-01-02')).toThrow();
  a.salesInsights.monthly.buckets.pop();
  expect(() => inspectSales(a, scope, a.to, b, b.to)).toThrow();
});
