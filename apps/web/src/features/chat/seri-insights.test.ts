import { it, expect, vi } from 'vitest';
import {
  dailyBars,
  recentPace,
  compareSales,
  project,
  respond,
  parseAsk,
  mayAsk,
  scopePoint,
  prior,
} from './seri-insights';
const scope = { id: 'company-1', baseCurrency: 'MYR' };
const signal = new AbortController().signal;
export function report(date: string, amount = '23.4567', tickets = 3) {
  const first = date.slice(0, 8) + '01';
  const nums = { customers: tickets ? 1 : 0, buyingAgents: 0, amount, tickets };
  const buckets = Array.from({ length: parseInt(date.slice(-2), 10) }, (_, i) => ({
    date: date.slice(0, 8) + String(i + 1).padStart(2, '0'),
    ...(i ? { amount: '0', customers: 0, buyingAgents: 0, tickets: 0 } : nums),
  }));
  return {
    companyId: scope.id,
    currency: 'MYR',
    asOf: date,
    from: first,
    to: date,
    salesInsights: { monthly: { ...nums, from: first, to: date, buckets } },
  };
}
const date = '2026-12-01';
it('answers only from posted monthly points and separates repeat customers', async () => {
  const answer = await respond(
    'How many tickets did we sell today?',
    date,
    scope,
    async () => Promise.resolve(report(date)),
    signal,
  );
  expect(answer.answer).toContain('Tickets · 3');
  expect(answer.answer).toContain('Distinct direct customers · 1');
  expect(answer.sources[0]?.report).toContain('asOf=' + date);
  expect(scopePoint(report('2026-12-02'), scope, '2026-12-02', true).tickets).toBe(0);
  expect(parseAsk('গতকাল কত টিকিট বিক্রি হয়েছে?', date)).toMatchObject({
    bn: true,
    day: '2026-11-30',
  });
  expect(prior('2024-03-31')).toBe('2024-02-29');
});
it('rejects access without a report entitlement and does not request writes or names', async () => {
  expect(mayAsk({ permissions: [] })).toBe(false);
  const read = vi.fn();
  for (const text of [
    'delete all tickets',
    'yesterday refund',
    'ticket names',
    'list customers',
    'sales 2018',
    'net profit',
    'tickets next year',
    'sales in Tokyo',
  ]) {
    expect((await respond(text, date, scope, read, signal)).sources).toEqual([]);
  }
  expect(read).not.toHaveBeenCalled();
});
it('rejects missing dates, wrong currency, alien company and bad totals', () => {
  expect(() => scopePoint(report(date), { ...scope, id: 'other' }, date, true)).toThrow();
  expect(() => scopePoint(report(date), { ...scope, baseCurrency: 'BDT' }, date, true)).toThrow();
  const bad = report(date);
  bad.salesInsights.monthly.amount = '23.45';
  expect(() => scopePoint(bad, scope, date, true)).toThrow();
  bad.salesInsights.monthly.buckets = [];
  expect(() => scopePoint(bad, scope, date, true)).toThrow();
});
it('compares the same elapsed days across February, and handles exact decimals and zero history', async () => {
  const dates: string[] = [];
  const out = await respond(
    'Is it better than last month?',
    '2027-03-31',
    scope,
    (d) => {
      if (!d.to) throw Error('Missing to date');
      dates.push(d.to);
      return Promise.resolve(report(d.to, d.to === '2027-03-28' ? '100.0100' : '100.0000'));
    },
    signal,
  );
  expect(dates).toEqual(['2027-03-28', '2027-02-28']);
  expect(out.answer).toContain('+0.0100');
  expect(out.sources).toHaveLength(2);
  const now = scopePoint(report(date), scope, date, false);
  expect(compareSales(now, { ...now, amount: '0', tickets: 0 }, 'BDT')).toContain('No prior sales');
  expect(compareSales(now, { ...now, tickets: 4 }, 'BDT')).toContain('Fewer tickets');
  expect(compareSales(now, { ...now, amount: '45.70' }, 'MYR')).toContain(
    'Average sale per ticket fell',
  );
  expect(parseAsk('What else should we improve?', date)?.compare).toBe(true);
});
it('uses complete days for a labelled run rate and never forecasts from empty history', async () => {
  const result = await respond(
    'Sales forecast',
    '2024-02-08',
    scope,
    () => Promise.resolve(report('2024-02-07', '70.0000')),
    signal,
  );
  expect(result.answer).toContain('Estimated month-end gross sales · MYR 290.00');
  expect(result.sources[0]?.report).toContain('to=2024-02-07');
  expect(project(scopePoint(report(date), scope, date, false), 'MYR')).toContain('7 complete days');
  expect(parseAsk('last month forecast', date)).toBeUndefined();
  expect(parseAsk('এই মাসের বিক্রির পূর্বাভাস', date)?.forecast).toBe(true);
});
it('keeps daily chart values exact and excludes incomplete days from pace', () => {
  const m = report('2024-02-08', '70.0000');
  expect(dailyBars(m)[0]?.height).toBe('100.00%');
  expect(dailyBars(m)[7]?.height).toBe('0.00%');
  expect(recentPace(m, '2024-02-08', 'MYR', false)).toContain('MYR 70.00');
  expect(recentPace(m, '2024-02-09', 'MYR', false)).toBe('');
  expect(recentPace(report('2024-02-07', '70.0000'), '2024-02-07', 'MYR', false)).toContain(
    'MYR 290.00',
  );
});
it('previews the current day even when the previous month was shorter', async () => {
  const out = await respond(
    'Daily briefing',
    '2027-03-31',
    scope,
    (d) => Promise.resolve(report(d.to ?? date)),
    signal,
  );
  expect(out.answer).toContain('Today\n2027-03-31');
  expect(out.answer).toContain('through day 28');
  expect(out.sources).toHaveLength(3);
});
