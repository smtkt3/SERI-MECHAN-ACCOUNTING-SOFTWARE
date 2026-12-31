import { z } from 'zod';
import { parseFinancialDecimal } from '@erp/financial-math';
import { groupedDigits as exact } from '../../shared/format';
import type { Read, Scope } from './seri-insights';
const amount = z
  .string()
  .regex(/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,4})?$/)
  .refine((v) => !/^-0(?:\.0+)?$/.test(v));
const ageing = z.object({
  notDue: amount,
  dueToday: amount,
  days1To30: amount,
  days31To60: amount,
  over60: amount,
  unknown: amount,
});
const coverage = z.object({
  numerical: z.enum(['matched', 'difference', 'classification_conflict', 'unavailable']),
  ageing,
});
const data = z.object({
  companyId: z.string(),
  currency: z.string(),
  from: z.string(),
  to: z.string(),
  asOf: z.string(),
  complete: z.boolean(),
  configured: z.boolean(),
  cashBankBalance: amount.nullable(),
  customerReceivables: amount,
  outstandingPayables: amount,
  collections: z.object({ amount, count: z.int().nonnegative() }),
  debtCoverage: z.object({ receivable: coverage, payable: coverage }),
});
export const money = (v: string) =>
  parseFinancialDecimal(v, {
    name: 'Ticket dashboard amount',
    precision: 34,
    scale: 4,
    maxIntegerDigits: 30,
    allowNegative: true,
    allowZero: true,
  });
export const financeQuery = (q: string) =>
  /^(?:cash coverage|financial overview|cash(?: and bank)?(?: balance)?|collections|receivables|payables|overdue|who owes us|how much (?:did we collect|do we owe|are we owed)|পাওনা|দেনা|নগদ|আদায়)(?: today| this month)?\??$/i.test(
    q.trim(),
  );
type Snapshot = z.output<typeof data>;
export function liquidity(
  row: Pick<
    Snapshot,
    | 'debtCoverage'
    | 'currency'
    | 'cashBankBalance'
    | 'configured'
    | 'complete'
    | 'outstandingPayables'
  >,
  canCash: boolean,
) {
  if (!canCash || row.cashBankBalance === null) return 'Cash coverage unavailable in this view.';
  const ap = row.debtCoverage.payable,
    age = ap.ageing;
  const total = Object.values(age).reduce((s, x) => s.plus(money(x)), money('0'));
  if (
    !row.complete ||
    !row.configured ||
    ap.numerical !== 'matched' ||
    !money(age.unknown).isZero() ||
    !total.eq(money(row.outstandingPayables)) ||
    Object.values(age).some((x) => money(x).isNegative())
  )
    return 'Coverage unavailable. Verify supplier dates and reconcile payables first.';
  const due = total.minus(money(age.notDue)),
    free = money(row.cashBankBalance).minus(due);
  const display = (v: ReturnType<typeof money>) => row.currency + ' ' + exact(v.toFixed(4));
  return (
    'Ticket bills due through today · ' +
    display(due) +
    '\n' +
    (free.isNegative() ? 'Shortfall' : 'Cash after these bills') +
    ' · ' +
    display(free.abs()) +
    '\nExcludes later bills, other expenses and expected collections.'
  );
}
export function priorities(row: Snapshot) {
  const notes: string[] = [];
  if (!row.configured || !row.complete)
    notes.push('Reporting coverage is partial. Check setup before using these figures.');
  for (const side of ['receivable', 'payable'] as const) {
    const item = row.debtCoverage[side],
      age = item.ageing;
    const label = side === 'receivable' ? 'Customer' : 'Supplier';
    if (item.numerical === 'unavailable') notes.push(label + ' control totals unavailable.');
    if (item.numerical === 'difference' || item.numerical === 'classification_conflict')
      notes.push(label + ' control needs reconciliation.');
    const past = money(age.days1To30).plus(money(age.days31To60)).plus(money(age.over60));
    if (past.gt('0'))
      notes.push(
        label +
          ' overdue · ' +
          row.currency +
          ' ' +
          exact(past.toFixed(4)) +
          (side === 'receivable' ? ' · Review collections.' : ' · Review payment dates.'),
      );
    if (money(age.dueToday).gt('0'))
      notes.push(label + ' due today · ' + row.currency + ' ' + exact(age.dueToday));
    if (!money(age.unknown).isZero()) notes.push('Check undated ' + side + ' items.');
  }
  return notes;
}
export async function financialOverview(
  q: string,
  day: string,
  scope: Scope,
  read: Read,
  signal: AbortSignal,
) {
  const monthly = /this month/i.test(q);
  const params = { from: monthly ? day.slice(0, 8) + '01' : day, to: day, asOf: day };
  const row = data.parse(await read(params, signal));
  if (
    row.companyId !== scope.id ||
    row.currency !== scope.baseCurrency ||
    row.asOf !== day ||
    row.to !== day ||
    row.from !== params.from
  )
    throw Error('Unverified financial report');
  const show = (v: string) => row.currency + ' ' + exact(money(v).toFixed(4));
  const overdue = (v: z.output<typeof coverage>) =>
    money(v.ageing.days1To30)
      .plus(money(v.ageing.days31To60))
      .plus(money(v.ageing.over60))
      .toFixed(4);
  const { receivable: ar, payable: ap } = row.debtCoverage;
  const bn = /[\u0980-\u09ff]/.test(q);
  const lines = [
    ...(/^cash coverage/i.test(q) ? [liquidity(row, scope.cash === true)] : []),
    (bn ? 'আদায়' : 'Collections') +
      ' · ' +
      params.from +
      (monthly ? ' – ' + day : '') +
      ' · ' +
      show(row.collections.amount),
    (bn ? 'স্থিতি' : 'Balances as of') + ' ' + day,
    ...(scope.cash === true && row.cashBankBalance !== null
      ? [(bn ? 'নগদ ও ব্যাংক' : 'Cash and bank') + ' · ' + show(row.cashBankBalance)]
      : []),
    (bn ? 'পাওনা' : 'Ticket receivables') + ' · ' + show(row.customerReceivables),
    (bn ? 'দেনা' : 'Ticket payables') + ' · ' + show(row.outstandingPayables),
    (bn ? 'মেয়াদোত্তীর্ণ পাওনা / দেনা' : 'Past due · receivable / payable') +
      ' · ' +
      show(overdue(ar)) +
      ' / ' +
      show(overdue(ap)),
    ...(!row.complete || !row.configured ? ['Partial coverage. Check reporting setup.'] : []),
    ...([ar, ap].some((x) => x.numerical !== 'matched')
      ? ['Control totals unverified. Check the dashboard.']
      : []),
    ...([ar, ap].some((x) => !money(x.ageing.unknown).isZero())
      ? ['Undated amounts excluded from past due.']
      : []),
  ];
  if (/cash|নগদ/i.test(q) && (!scope.cash || row.cashBankBalance === null))
    lines.unshift('Cash balance unavailable in this view.');
  return {
    alerts: priorities(row),
    answer: lines.join('\n'),
    sources: [
      {
        label: 'Ticket dashboard · ' + day,
        report: '/ticket-dashboard?' + new URLSearchParams(params).toString(),
      },
    ],
  };
}
