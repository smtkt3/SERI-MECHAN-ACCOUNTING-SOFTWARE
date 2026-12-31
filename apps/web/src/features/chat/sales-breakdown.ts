import {
  allowsSection,
  ticketSaleRegisterSchema,
  type TicketSaleRegister,
  type BranchView,
} from '@erp/contracts';
import { groupedDigits as exact } from '../../shared/format';
import type { Capabilities } from '@/entities/workspace';
import { normalizeAsk, windowOf, type Period } from '../../shared/dialogue';
import { money } from './financial-overview';
import { scopePoint, start } from './seri-insights';

export const canRank = (c: Pick<Capabilities, 'permissions' | 'sectionAccess'>) =>
  c.permissions.includes('travel.ticketing.read') && allowsSection(c.sectionAccess, '/ticketing');
export const dimensions = [
  'agents',
  'customers',
  'airlines',
  'routes',
  'staff',
  'branches',
] as const;
type Field = (typeof dimensions)[number];
interface Rank {
  field: Field;
  period: Period;
}
export function rankQuestion(text: string, prior?: string): Rank | undefined {
  const q = normalizeAsk(text);
  if (
    !/^(?:top|best|which|show|rank|who|how|compare|break|and|what|by|সেরা|terbaik|most|sales|খুব)/.test(
      q,
    ) ||
    /[\d@]|delete|salary|payroll|previous year|week|tomorrow|next|refund|lowest|worst|phone|passport|address|email|\bfor [a-z]+ (?:company|branch)/.test(
      q,
    )
  )
    return;
  const match = (
    [
      [/\bagents?\b|এজেন্ট|ejen/, 'agents'],
      [/customer|buyers?|clients?|গ্রাহক|pelanggan/, 'customers'],
      [/airline|carrier|এয়ারলাইন/, 'airlines'],
      [/route|sector|রুট|laluan/, 'routes'],
      [/staff|employee|issuer|কর্মী/, 'staff'],
      [/branch|শাখা|cawangan/, 'branches'],
    ] as const
  ).filter(([re]) => re.test(q));
  const field = match[0]?.[1],
    when = windowOf(q) ?? windowOf(normalizeAsk(prior ?? ''));
  if (
    match.length !== 1 ||
    !field ||
    when === 'ambiguous' ||
    !/\b(top|best|most|which|rank|by|breakdown|performance|compare|leading|contributed|highest|sold|sales|terbaik)\b|সেরা/.test(
      q,
    )
  )
    return;
  return { field, period: when ?? 'this month' };
}
export function range(day: string, period: Period) {
  const d = new Date(day + 'T00:00:00Z');
  if (period === 'last month') d.setUTCDate(0);
  if (period === 'yesterday') d.setUTCDate(d.getUTCDate() - 1);
  const to = d.toISOString().slice(0, 10);
  return { from: period.endsWith('month') ? start(to) : to, to };
}
interface Bucket {
  name: string;
  count: number;
  amount: ReturnType<typeof money>;
  cost: ReturnType<typeof money> | null;
}
type Read = (filter: Record<string, string>) => Promise<unknown>;
export async function registerRows(filter: Record<string, string>, currency: string, read: Read) {
  const rows: TicketSaleRegister['items'] = [];
  const seen = new Set<string>();
  let snapshot: string | undefined;
  let expected: number | undefined;
  for (let page = 1; page <= 20; page++) {
    const part = ticketSaleRegisterSchema.parse(
      await read({ ...filter, page: String(page), pageSize: '100', status: 'posted' }),
    );
    if (
      part.page !== page ||
      part.pageSize !== 100 ||
      !part.snapshot ||
      (snapshot && part.snapshot !== snapshot) ||
      (expected !== undefined && expected !== part.total) ||
      part.items.length !== Math.min(100, part.total - rows.length)
    )
      throw Error('Receipt list changed');
    if (part.total > 2000) throw Error('Narrow period');
    expected = part.total;
    snapshot = part.snapshot;
    for (const row of part.items) {
      if (
        row.status !== 'posted' ||
        row.currency !== currency ||
        seen.has(row.id) ||
        !row.tickets.length ||
        row.accountingDate < (filter.from ?? '') ||
        row.accountingDate > (filter.to ?? '')
      )
        throw Error('Invalid sale');
      if (
        !row.tickets.reduce((sum, t) => sum.plus(money(t.sell)), money('0')).eq(money(row.selling))
      )
        throw Error('Inconsistent tickets');
      seen.add(row.id);
      rows.push(row);
    }
    if (rows.length === expected) return rows;
  }
  throw Error('Incomplete register');
}
export async function breakdown(
  rank: Rank,
  day: string,
  unit: string,
  withCost: boolean,
  read: Read,
  branches?: {
    view?: BranchView;
    company: string;
    load: (id: string, day: string) => Promise<unknown>;
  },
) {
  const { field, period } = rank,
    dates = range(day, period);
  const buckets = new Map<string, Bucket>();
  function add(label: string, count: number, amount: string, cost: string | null) {
    const name = label.trim() || 'Unassigned';
    const key = name.toLowerCase();
    const row = buckets.get(key) ?? { name, count: 0, amount: money('0'), cost: money('0') };
    row.count += count;
    row.amount = row.amount.plus(money(amount));
    row.cost = withCost && row.cost && cost !== null ? row.cost.plus(money(cost)) : null;
    buckets.set(key, row);
  }
  const filter: Record<string, string> = { ...dates, status: 'posted' };
  if (field === 'agents' || field === 'customers')
    filter.partyKind = field === 'agents' ? 'agent' : 'direct';
  if (field === 'branches') {
    if (!branches?.view) throw Error('Missing branch view');
    const choices = branches.view.choices.filter((b) =>
      branches.view?.id ? b.id === branches.view.id : branches.view?.companyWide,
    );
    if (!choices.length || choices.length > 20)
      return { answer: 'Select a branch in the workspace to review its sales.', sources: [] };
    for (const b of choices) {
      const result = scopePoint(
        await branches.load(b.id, dates.to),
        { id: branches.company, baseCurrency: unit },
        dates.to,
        dates.from === dates.to,
      );
      add(b.code + ' · ' + b.name, result.tickets, result.amount, null);
    }
  } else {
    const rows = await registerRows(filter, unit, read);
    for (const r of rows) {
      if (field === 'airlines') for (const t of r.tickets) add(t.carrier, 1, t.sell, t.cost);
      else
        add(
          field === 'staff'
            ? (r.preparedBy ?? 'Unassigned')
            : field === 'routes'
              ? r.sector
              : r.customer,
          r.tickets.length,
          r.selling,
          r.cost,
        );
    }
  }
  const sorted = [...buckets.values()].sort(
    (a, b) => b.amount.cmp(a.amount) || a.name.localeCompare(b.name),
  );
  const leaders = sorted.slice(0, 5);
  const gross = (v: Bucket['amount']) => unit + ' ' + exact(v.toFixed(4));
  const title = 'Top ' + field + ' by posted ticket sales · ' + dates.from + ' – ' + dates.to;
  const out = [
    title,
    ...leaders.map(
      (r, i) =>
        String(i + 1) +
        '. ' +
        r.name +
        ' · ' +
        String(r.count) +
        ' tickets · ' +
        gross(r.amount) +
        (r.cost ? ' · Margin ' + gross(r.amount.minus(r.cost)) : ''),
    ),
  ];
  if (!leaders.length) out.push('No posted tickets for this selection.');
  else
    out.push(
      field === 'branches'
        ? 'Only the listed authorized branches are included.'
        : 'Grouped by displayed name. Gross sales before refunds.',
    );
  const peak = leaders[0]?.amount;
  return {
    answer: out.join('\n'),
    chartTitle: 'Gross sales by ' + field,
    bars: leaders.map((r) => ({
      label: r.name,
      count: r.count,
      value: r.amount.toFixed(4),
      height: peak?.gt(0) ? r.amount.times(100).div(peak).toFixed(1) + '%' : '0%',
    })),
    sources: [
      field === 'branches'
        ? {
            report:
              '/ticket-dashboard?' + new URLSearchParams({ ...dates, asOf: dates.to }).toString(),
            label: 'Ticket dashboard · selected workspace',
          }
        : {
            report: '/ticketing?' + new URLSearchParams(filter).toString(),
            label: 'Review posted receipts',
          },
    ],
  };
}
