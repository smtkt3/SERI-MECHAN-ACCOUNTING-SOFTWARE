import { allowsSection, ticketRefundPageSchema, type TicketSaleRegister } from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { normalizeAsk, blocked, windowOf, type Period } from '../../shared/dialogue';
import { refundSignal } from './movement-alerts';
import { money } from './financial-overview';
import { registerRows, range } from './sales-breakdown';
import { groupedDigits as exact } from '../../shared/format';
export const canRefundReport = (c: Pick<Capabilities, 'permissions' | 'sectionAccess'>) =>
  c.permissions.includes('travel.ticketing.read') &&
  c.permissions.includes('travel.ticketing.cost') &&
  (!c.sectionAccess || c.sectionAccess.privateFields.includes('cost')) &&
  allowsSection(c.sectionAccess, '/ticketing/refund');
export function commercial(text: string) {
  const q = normalizeAsk(text);
  const period = windowOf(q) ?? 'this month';
  if (period === 'ambiguous' || q.length > 128) return;
  const refund =
    /^(?:(?:show|compare|any|what about|how many|total|review|unusual) )?(?:ticket )?refunds?(?: activity| trends?| alerts?| spikes?)?(?: today| yesterday| this month| last month)?$/.test(
      q,
    );
  if (blocked(q) && !refund) return;
  const by = /\b(?:profit(?:ability|able)?|margins?)\b/.test(q);
  const kind = refund
    ? 'Refund trends'
    : /^(?:(?:show|compare|what is|how many) )?(?:repeat (?:buyers|customers)|customer retention|returning customers)(?: today| yesterday| this month| last month)?$/.test(
          q,
        )
      ? 'Repeat buyers'
      : by && /\b(routes?|sectors?)\b/.test(q)
        ? 'Route margins'
        : by && /\bagents?\b/.test(q)
          ? 'Agent margins'
          : by && /\b(staff|employees?)\b/.test(q)
            ? 'Staff margins'
            : undefined;
  return kind ? { kind, period, title: kind + ' ' + period } : undefined;
}
type Query = NonNullable<ReturnType<typeof commercial>>;
type Row = TicketSaleRegister['items'][number];
const clean = (s: string) =>
  s
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 96);
const cash = (n: ReturnType<typeof money>, unit: string) => unit + ' ' + exact(n.toFixed(4));
export function previousRange(day: string, period: Period) {
  const dates = range(day, period);

  if (!period.endsWith('month')) return range(dates.to, 'yesterday');
  const last = range(dates.from, 'last month');
  return {
    ...last,
    to:
      period === 'this month' && dates.to.slice(-2) < last.to.slice(-2)
        ? last.from.slice(0, 8) + dates.to.slice(-2)
        : last.to,
  };
}
export function margins(
  rows: Pick<Row, 'sector' | 'preparedBy' | 'customer' | 'cost' | 'selling'>[],
  kind: string,
  unit: string,
) {
  const map = new Map<
    string,
    { name: string; gross: ReturnType<typeof money>; margin: ReturnType<typeof money> }
  >();
  for (const row of rows) {
    if (row.cost === null) throw Error('Missing purchase cost');
    const name =
      clean(
        (kind === 'Route margins'
          ? row.sector
          : kind === 'Staff margins'
            ? row.preparedBy
            : row.customer) ?? '',
      ) || 'Unassigned';
    const value = map.get(name.toLowerCase()) ?? { name, gross: money('0'), margin: money('0') };
    const sold = money(row.selling);
    value.gross = value.gross.plus(sold);
    value.margin = value.margin.plus(sold.minus(money(row.cost)));
    map.set(name.toLowerCase(), value);
  }
  return [...map.values()]
    .sort((a, b) => b.margin.cmp(a.margin) || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map(
      (v, i) =>
        String(i + 1) +
        '. ' +
        v.name +
        ' · ' +
        cash(v.margin, unit) +
        (v.gross.gt('0') ? ' (' + v.margin.times('100').div(v.gross).toFixed(2) + '%)' : ''),
    );
}
export function repeat(now: { customer: string }[], then: { customer: string }[]) {
  const names = (rows: typeof now) =>
    new Set(rows.map((r) => clean(r.customer).toLowerCase()).filter(Boolean));
  const a = names(now),
    b = names(then),
    count = [...b].filter((n) => a.has(n)).length;
  return [
    'Distinct billed names · ' + String(a.size),
    'Also billed last period · ' +
      String(count) +
      ' of ' +
      String(b.size) +
      (b.size
        ? ' (' + money(String(count)).times('100').div(String(b.size)).toFixed(1) + '%)'
        : ''),
    'Estimate by direct customer name. Shared or changed names can affect this count.',
  ];
}
type Page = (q: Record<string, string>) => Promise<unknown>;
async function refunds(
  read: Page,
  unit: string,
  current: ReturnType<typeof range>,
  previous: ReturnType<typeof range>,
) {
  const tally = () => ({ count: 0, gross: money('0'), credit: money('0'), payout: money('0') });
  const a = tally(),
    b = tally(),
    seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 1; page <= 20; page++) {
    const part = ticketRefundPageSchema.parse(await read(cursor ? { cursor } : {}));
    for (const r of part.items) {
      if (seen.has(r.id)) throw Error('Changed list');
      seen.add(r.id);
      const d = r.draft.entryDate;
      if (r.status !== 'posted') continue;
      const target =
        d >= current.from && d <= current.to
          ? a
          : d >= previous.from && d <= previous.to
            ? b
            : undefined;
      if (!target) continue;
      if (!r.journalId || !r.breakdown || r.currency !== unit)
        throw Error('Refund detail incomplete');
      if (!r.draft.pricing?.plan?.parentId) target.count++;
      target.gross = target.gross.plus(r.breakdown.gross);
      target.credit = target.credit.plus(r.breakdown.netCredit);
      target.payout = target.payout.plus(r.breakdown.paidNow ?? r.breakdown.payout);
    }
    if (!part.nextCursor) {
      const show = (t: typeof a) => [
        'Posted refunds · ' + String(t.count),
        'Gross · ' + cash(t.gross, unit),
        'Net credit · ' + cash(t.credit, unit),
        'Payout · ' + cash(t.payout, unit),
      ];
      return [
        ...show(a),
        'Previous period · ' + previous.from + ' – ' + previous.to,
        ...show(b),
        'Gross change · ' + cash(a.gross.minus(b.gross), unit),
        refundSignal(a.count, b.count),
        'By refund entry date. Payout is separate from credit against outstanding amounts.',
      ];
    }
    if (cursor === part.nextCursor || !part.items.length) throw Error('Cursor stalled');
    cursor = part.nextCursor;
  }
  throw Error('Incomplete register');
}
export async function analyse(
  query: Query,
  day: string,
  unit: string,
  showCost: boolean,
  read: Page,
  refundPage: Page,
  own: boolean,
) {
  const { kind, period } = query,
    dates = range(day, period),
    previous = previousRange(day, period);
  const isRefund = kind === 'Refund trends';
  const title = kind + ' · ' + dates.from + ' – ' + dates.to;
  const lines: string[] = [];
  if (isRefund) lines.push(...(await refunds(refundPage, unit, dates, previous)));
  else if (kind === 'Repeat buyers') {
    const [now, then] = await Promise.all(
      [dates, previous].map((d) => registerRows({ ...d, partyKind: 'direct' }, unit, read)),
    );
    if (!now || !then) throw Error('Incomplete comparison');
    lines.push('Previous period · ' + previous.from + ' – ' + previous.to, ...repeat(now, then));
  } else {
    if (!showCost)
      return { answer: 'You need access to cost and margin for this analysis.', sources: [] };
    const rows = await registerRows(
      { ...dates, ...(kind === 'Agent margins' ? { partyKind: 'agent' } : {}) },
      unit,
      read,
    );
    if (rows.some((r) => r.cost === null))
      return {
        answer: 'Some receipts have no visible cost. A complete ranking is unavailable.',
        sources: [],
      };
    lines.push(
      ...(rows.length ? margins(rows, kind, unit) : ['No posted sales in this period.']),
      'Gross margin by name, before refunds and overheads. Ranked by amount.',
    );
  }
  return {
    answer: [title, ...lines, ...(own && !isRefund ? ['Only receipts you prepared.'] : [])].join(
      '\n',
    ),
    sources: [
      isRefund
        ? { report: '/ticketing/refund', label: 'Refund register' }
        : {
            report: '/ticketing?' + new URLSearchParams({ ...dates, status: 'posted' }).toString(),
            label: 'Posted receipts',
          },
    ],
  };
}
