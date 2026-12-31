import { financeQuery, financialOverview } from './financial-overview';
import { z } from 'zod';
import { parseFinancialDecimal } from '@erp/financial-math';
import { allowsSection } from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { groupedDigits as exact } from '../../shared/format';

export const mayAsk = (caps: Pick<Capabilities, 'permissions' | 'sectionAccess'>) =>
  caps.permissions.includes('travel.reporting.read') &&
  allowsSection(caps.sectionAccess, '/ticket-dashboard');

const count = z.int().nonnegative();
const totals = z.object({
  tickets: count,
  customers: count,
  buyingAgents: count,
  amount: z.string().regex(/^(?:0|[1-9]\d{0,29})(?:\.\d{1,4})?$/),
});
const source = z.object({
  currency: z.string(),
  companyId: z.string(),
  asOf: z.string(),
  to: z.string(),
  from: z.string(),
  salesInsights: z.object({
    monthly: totals.extend({
      to: z.string(),
      from: z.string(),
      buckets: z
        .array(totals.extend({ date: z.string() }))
        .min(1)
        .max(31),
    }),
  }),
});
export type Point = z.output<typeof totals> & { from: string; to: string };
export type Read = (dates: Record<string, string>, signal: AbortSignal) => Promise<unknown>;
export interface Scope {
  id: string;
  baseCurrency: string;
  cash?: boolean;
}
export const decimal = (s: string) =>
  parseFinancialDecimal(s, {
    name: 'Gross ticket sales',
    precision: 34,
    scale: 4,
    maxIntegerDigits: 30,
    allowNegative: false,
    allowZero: true,
  });
const shift = (day: string, months: number, offset: number) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months, offset);
  return d.toISOString().slice(0, 10);
};
export const start = (day: string) => day.slice(0, 8) + '01';
const dayOf = (day: string) => parseInt(day.slice(-2), 10);
export const prior = (day: string) => shift(day, -1, Math.min(dayOf(day), dayOf(shift(day, 0, 0))));
export function scopePoint(raw: unknown, scope: Scope, day: string, single: boolean): Point {
  const report = source.parse(raw);
  const { monthly: m } = report.salesInsights;
  if (
    report.currency !== scope.baseCurrency ||
    report.companyId !== scope.id ||
    report.asOf !== day ||
    report.to !== day ||
    report.from !== start(day) ||
    m.from !== start(day) ||
    m.to !== day ||
    m.buckets.length !== dayOf(day)
  )
    throw Error('Scope or date mismatch');
  let tickets = 0,
    sum = decimal('0');
  for (const [i, b] of m.buckets.entries()) {
    if (b.date !== shift(day, 0, i + 1) || b.customers + b.buyingAgents > b.tickets)
      throw Error('Missing or inconsistent days');
    tickets += b.tickets;
    sum = sum.plus(decimal(b.amount));
  }
  if (
    m.tickets !== tickets ||
    m.customers + m.buyingAgents > tickets ||
    !sum.equals(decimal(m.amount))
  )
    throw Error('Inconsistent sales totals');
  const last = m.buckets.at(-1);
  if (!last) throw Error('Missing day');
  const { amount, customers, buyingAgents, tickets: sold } = single ? last : m;
  return { amount, customers, buyingAgents, tickets: sold, from: single ? day : m.from, to: day };
}
export function parseAsk(text: string, today: string) {
  const q = text.normalize('NFKC').toLowerCase().trim();
  if (
    !q ||
    q.length > 160 ||
    /\d|[০-৯]|ফোন|নাম|সপ্তাহ|লাভ|নতুন|আগামী|আগের বছর|রুট|শাখা|কালকে|রিফান্ড/.test(q)
  )
    return;
  const forecast = /forecast|project(?:ed|ion)|estimate|পূর্বাভাস/.test(q);
  const insights = /trend|improve|suggest|insight|recommend|উন্নতি|পরামর্শ/.test(q);
  const vocabulary =
    /^(?:a|an|the|did|we|i|our|us|this|is|it|how|many|much|are|there|were|have|had|been|what|s|give|me|so|far|show|of|for|do|today|yesterday|month|to|date|last|previous|sell|selling|tickets?|customers?|clients?|agents?|sales?|sold|buyers?|gross|posted|total|compare|compared|better|worse|versus|vs|than|with|and|or|distinct|buying|direct|else|please|trend|can|need|should|improve|improvement|improvements|suggest|suggestions|insights?|recommend|forecast|projected|projection|estimate|pace|at|current|end|will|be)$/;
  if ((q.match(/[a-z]+/g) ?? []).some((word) => !vocabulary.test(word))) return;
  const bn = /[\u0980-\u09ff]/.test(q);
  const compare = insights || /compare|better|worse|versus|\bvs\b|তুলনা/.test(q);
  const last = /last month|previous month|গত মাস/.test(q);
  const current = /this month|month to date|এই মাস/.test(q);
  const yesterday = /yesterday|গতকাল/.test(q);
  if (yesterday && /today|আজ/.test(q)) return;
  if (!compare && !forecast && !last && !current && /\bmonth\b|মাস/.test(q)) return;
  if (
    !compare &&
    !forecast &&
    !/\b(tickets?|customers?|clients?|agents?|sales?|sold|buyers?)\b|টিকিট|গ্রাহক|কাস্টমার|বিক্রি|বিক্রয়|এজেন্ট/.test(
      q,
    )
  )
    return;
  if (
    ((last || current || compare) && /today|yesterday|আজ|গতকাল/.test(q)) ||
    (!compare && last && current)
  )
    return;
  if (forecast && (last || compare || yesterday || /today|আজ/.test(q))) return;
  return {
    bn,
    compare,
    forecast,
    day:
      compare || current
        ? today
        : last
          ? shift(today, 0, 0)
          : yesterday
            ? shift(today, 0, dayOf(today) - 1)
            : today,
    single: !forecast && !compare && !current && !last,
  };
}
export const describe = (p: Point, currency: string, bn: boolean) =>
  [
    p.from === p.to ? p.to : p.from + ' – ' + p.to,
    (bn ? 'টিকিট' : 'Tickets') + ' · ' + String(p.tickets),
    (bn ? 'সরাসরি গ্রাহক' : 'Distinct direct customers') + ' · ' + String(p.customers),
    (bn ? 'ক্রয়কারী এজেন্ট' : 'Buying agents') + ' · ' + String(p.buyingAgents),
    (bn ? 'মোট বিক্রি' : 'Gross sales') + ' · ' + currency + ' ' + exact(p.amount),
  ].join('\n');
export function compareSales(current: Point, previous: Point, currency: string, bn = false) {
  const then = decimal(previous.amount),
    now = decimal(current.amount);
  const difference = now.minus(then);
  const percent = then.isZero() ? '' : ' (' + difference.times('100').div(then).toFixed(1) + '%)';
  const change =
    (bn ? 'বিক্রির পরিবর্তন' : 'Gross sales change') +
    ' · ' +
    currency +
    ' ' +
    (difference.gt(0) ? '+' : '') +
    exact(difference.toFixed(4)) +
    percent;
  const advice = then.isZero()
    ? bn
      ? 'আগের সময়ে বিক্রি ছিল না।'
      : 'No prior sales for a percentage comparison.'
    : now.isZero()
      ? bn
        ? 'এই সময়ে বিক্রি নেই। পোস্টিং যাচাই করুন।'
        : 'No posted sales in this period. Check receipt dates and pending entries.'
      : current.tickets < previous.tickets
        ? bn
          ? 'টিকিট কমেছে। এজেন্ট ও সরাসরি বিক্রি পর্যালোচনা করুন।'
          : 'Fewer tickets sold. Compare agent and direct bookings in the sales report.'
        : previous.tickets &&
            current.tickets &&
            now.times(String(previous.tickets)).lt(then.times(String(current.tickets)))
          ? bn
            ? 'টিকিট প্রতি বিক্রি কমেছে। রুট ও ভাড়া দেখুন।'
            : 'Average sale per ticket fell. Review the route and fare mix.'
          : bn
            ? 'বিক্রি ও টিকিট তুলনা করা হয়েছে। লাভ আলাদা।'
            : 'Check costs and refunds before drawing conclusions about profit.';
  return change + '\n' + advice;
}
export function project(p: Point, currency: string, bn = false) {
  const days = dayOf(p.to);
  if (days < 7 || !p.tickets)
    return bn
      ? 'অন্তত ৭টি পূর্ণ দিন এবং বিক্রি প্রয়োজন।'
      : 'A projection needs 7 complete days and at least one posted ticket.';
  const length = dayOf(shift(p.to, 1, 0));
  const amount = decimal(p.amount).times(String(length)).div(String(days)).toFixed(2);
  return (
    (bn ? 'মাস শেষে আনুমানিক মোট বিক্রি' : 'Estimated month-end gross sales') +
    ' · ' +
    currency +
    ' ' +
    exact(amount) +
    '\n' +
    (bn
      ? 'পূর্ণ দিনের গড় অনুযায়ী অনুমান।'
      : 'Daily average × ' +
        String(length) +
        ' days. Estimate only, before refunds and seasonal changes.')
  );
}
export function dailyBars(raw: unknown) {
  const rows = source.parse(raw).salesInsights.monthly.buckets;
  const peak = rows.reduce(
    (best, b) => (decimal(b.amount).gt(best) ? decimal(b.amount) : best),
    decimal('0'),
  );
  return rows.map((b) => ({
    label: b.date,
    value: exact(b.amount),
    count: b.tickets,
    height: peak.isZero() ? '0%' : decimal(b.amount).times('100').div(peak).toFixed(2) + '%',
  }));
}
export function recentPace(raw: unknown, day: string, currency: string, bn: boolean) {
  const m = source.parse(raw).salesInsights.monthly;
  if (m.buckets.length < 7 || !m.tickets || m.to !== day) return '';
  const recent = m.buckets.slice(-7).reduce((sum, b) => sum.plus(decimal(b.amount)), decimal('0'));
  const left = dayOf(shift(day, 1, 0)) - dayOf(day);
  const estimate = decimal(m.amount)
    .plus(recent.times(String(left)).div('7'))
    .toFixed(2);
  return (
    '\n' +
    (bn ? 'শেষ ৭ দিনের গড় অনুযায়ী অনুমান' : 'If the last 7 days repeat · estimate') +
    ' · ' +
    currency +
    ' ' +
    exact(estimate)
  );
}
export function investigateSales(text: string, previous?: string) {
  const q = text.trim().toLowerCase().replace(/\?$/, '');
  const follow =
    /^(?:why|why is that|explain|what changed|tell me more|কেন|kenapa)$/.test(q) &&
    previous &&
    /tickets?|sales|customers?|compare|বিক্রি|টিকিট|গ্রাহক|jualan|tiket/i.test(previous);
  return follow ||
    /^(?:sales investigation|investigate sales|unusual (?:sales|days|transactions)|explain (?:the )?sales(?: change| trend)?|why (?:are |did |have )?(?:our )?(?:sales|tickets|bookings)(?: (?:drop|decrease|rise|fall|change|increase|down|up|lower|higher|fallen|risen|improve))?|what changed in sales|বিক্রি কেন কমেছে|kenapa jualan turun)$/.test(
      q,
    )
    ? 'Sales investigation'
    : undefined;
}
export function inspectSales(
  raw: unknown,
  scope: Scope,
  end: string,
  baseline: unknown,
  before: string,
) {
  const now = scopePoint(raw, scope, end, false),
    then = scopePoint(baseline, scope, before, false);
  if (dayOf(end) !== dayOf(before) || prior(end) !== before) throw Error('Unequal windows');
  const days = source.parse(raw).salesInsights.monthly.buckets;
  const cash = (v: ReturnType<typeof decimal>) => scope.baseCurrency + ' ' + exact(v.toFixed(4));
  const avg = (p: Point) =>
    p.tickets ? cash(decimal(p.amount).div(String(p.tickets))) : 'Unavailable';
  const lines = [
    'Sales investigation · matched month to date',
    now.from + ' – ' + now.to + ' vs ' + then.from + ' – ' + then.to,
    'Posted gross sales · ' + cash(decimal(now.amount)) + ' vs ' + cash(decimal(then.amount)),
    'Gross sales change · ' + cash(decimal(now.amount).minus(then.amount)),
    'Tickets · ' + String(now.tickets) + ' vs ' + String(then.tickets),
    'Average per ticket · ' + avg(now) + ' vs ' + avg(then),
    'Direct customers · ' + String(now.customers) + ' vs ' + String(then.customers),
  ];
  if (then.tickets && now.tickets) {
    const difference = decimal(now.amount).minus(then.amount);
    const volume = decimal(then.amount)
      .times(String(now.tickets - then.tickets))
      .div(String(then.tickets))
      .toDecimalPlaces(4);
    lines.push(
      'Effect of ticket count at prior average · ' + cash(volume),
      'Effect of price and mix · ' + cash(difference.minus(volume)),
    );
  }
  const active = days.filter((d) => d.tickets > 0 && decimal(d.amount).isPositive());
  let selected: string | undefined;
  if (active.length >= 4) {
    const peak = active.reduce((a, b) => (decimal(a.amount).gt(b.amount) ? a : b));
    const other = decimal(now.amount)
      .minus(peak.amount)
      .div(String(active.length - 1));
    if (decimal(peak.amount).gte(other.times('2'))) {
      selected = peak.date;
      lines.push(
        'Review ' +
          peak.date +
          ' · ' +
          cash(decimal(peak.amount)) +
          ' was at least twice the average of other selling days (' +
          cash(other) +
          ').',
      );
    } else lines.push('No day reached twice the average of the other selling days.');
  } else lines.push('Need four days with positive sales to check for spikes.');
  lines.push(
    'Daily totals only. Today may be incomplete. These differences do not identify causes or individual errors.',
  );
  return { answer: lines.join('\n'), selected };
}
export async function respond(
  q: string,
  today: string,
  scope: Scope,
  read: Read,
  signal: AbortSignal,
) {
  if (financeQuery(q)) return financialOverview(q, today, scope, read, signal);
  const brief = q === 'Daily briefing';
  const investigate = q === 'Sales investigation';
  const request = parseAsk(brief || investigate ? 'Compare with last month' : q, today);
  if (!request)
    return {
      answer:
        'Ask about tickets, customers or sales today, yesterday, this month or last month. Only posted ticket sales are included.',
      sources: [],
    };
  const { day, single, bn, compare } = request;
  async function get(end: string) {
    const params = { from: start(end), to: end, asOf: end };
    const raw = await read(params, signal);
    const point = scopePoint(raw, scope, end, single);
    return {
      point,
      raw,
      source: {
        label: (bn ? 'বিক্রির রিপোর্ট' : 'Sales report') + ' · ' + end,
        report: '/ticket-dashboard?' + new URLSearchParams(params).toString(),
      },
    };
  }
  if (request.forecast && dayOf(day) === 1)
    return { answer: bn ? 'এখনও পূর্ণ দিন নেই।' : 'No complete days yet this month.', sources: [] };
  const end = request.forecast
    ? shift(day, 0, dayOf(day) - 1)
    : compare
      ? shift(day, 0, dayOf(prior(day)))
      : day;
  const now = await get(end);
  const format = (point: Point) => describe(point, scope.baseCurrency, bn);
  const answer = format(now.point);
  if (request.forecast)
    return {
      bars: dailyBars(now.raw),
      answer:
        project(now.point, scope.baseCurrency, bn) +
        recentPace(now.raw, now.point.to, scope.baseCurrency, bn) +
        '\n\n' +
        answer,
      sources: [now.source],
    };
  if (!compare)
    return { answer, ...(!single ? { bars: dailyBars(now.raw) } : {}), sources: [now.source] };
  const before = await get(prior(day));
  if (investigate) {
    const { answer: detail, selected } = inspectSales(now.raw, scope, end, before.raw, prior(day));
    const link = selected
      ? {
          label: 'Review ' + selected,
          report:
            '/ticket-dashboard?' +
            new URLSearchParams({ from: selected, to: selected, asOf: selected }).toString(),
        }
      : undefined;
    return {
      answer: detail,
      bars: dailyBars(now.raw),
      sources: [now.source, before.source, ...(link ? [link] : [])],
    };
  }
  if (brief) {
    const latest = end === day ? now : await get(day);
    const daily = scopePoint(latest.raw, scope, day, true);
    const follow = compareSales(now.point, before.point, scope.baseCurrency);
    const body = [
      'Today',
      format(daily),
      'Month to date',
      format(latest.point),
      'Comparison through day ' + String(dayOf(end)) + ' vs last month',
      follow,
      'Today may still be incomplete.',
    ].join('\n');
    return {
      answer: body,
      bars: dailyBars(latest.raw),
      sources: [latest.source, ...(end !== day ? [now.source] : []), before.source],
    };
  }
  const change = compareSales(now.point, before.point, scope.baseCurrency, bn);
  const note =
    day === end
      ? bn
        ? 'আজকের হিসাব অসম্পূর্ণ হতে পারে।'
        : 'Today may still be incomplete.'
      : bn
        ? 'সমান দিনের তুলনা।'
        : 'Matched to the shorter month.';
  return {
    bars: dailyBars(now.raw),
    answer: [change, note, answer, format(before.point)].join('\n\n'),
    sources: [now.source, before.source],
  };
}
