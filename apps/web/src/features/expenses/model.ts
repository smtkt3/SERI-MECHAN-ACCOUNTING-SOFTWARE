import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import type { ExpenseItem, ExpenseRule } from '@erp/contracts';

export const templates = [
  'Office rent',
  'Electricity',
  'Water',
  'Internet',
  'Equipment rental',
  'Printer instalment',
  'Water filter',
  'Office cleaning',
  'Insurance',
  'Software subscription',
  'Marketing',
  'Transport',
  'Licence renewal',
  'Maintenance',
];
export function newRule(start: string, assigneeId: string): ExpenseRule {
  return {
    name: '',
    category: '',
    vendor: '',
    kind: 'fixed',
    amount: '',
    frequency: 'month',
    interval: 1,
    start,
    end: null,
    count: null,
    accountId: '',
    fundingId: null,
    method: 'Bank',
    assigneeId,
    reminders: [],
    allocation: [],
    notes: '',
    reference: '',
    budget: '0',
    deposit: '0',
    expiry: null,
    noticeDays: 30,
    renew: false,
    downPayment: '0',
    financeCharge: '0',
    paidBefore: 0,
    template: false,
  };
}
export function plus(d: string, n: number) {
  const value = new Date(d + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + n);
  return value.toISOString().slice(0, 10);
}
export const remaining = (i: ExpenseItem) => decimal(i.amount).minus(i.paid);
export const available = (i: ExpenseItem) => remaining(i).minus(i.reserved);
export function matchingBill(
  items: readonly ExpenseItem[],
  lines: readonly { accountId: string; amount: string; payee?: string | undefined }[],
  date: string,
) {
  const normal = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase();
  return items.find(
    (item) =>
      (item.status === 'open' || item.status === 'settled') &&
      item.confirmed &&
      !!normal(item.rule.vendor) &&
      lines.some(
        (line) =>
          item.rule.accountId === line.accountId &&
          normal(line.payee ?? '') === normal(item.rule.vendor) &&
          (decimal(line.amount).eq(available(item)) ||
            (item.due === date &&
              (decimal(line.amount).eq(item.amount) || decimal(line.amount).eq(item.paid)))),
      ),
  );
}
export function status(i: ExpenseItem, today: string) {
  if (i.status !== 'open') return i.status;
  if (remaining(i).isZero()) return 'paid';
  if (!decimal(i.paid).isZero()) return 'partial';
  if (!decimal(i.reserved).isZero()) return 'pending';
  if (i.due < today) return 'overdue';
  if (!i.confirmed) return 'estimated';
  return i.due <= plus(today, 7) ? 'soon' : 'upcoming';
}
export const sum = (
  rows: ExpenseItem[],
  value: (i: ExpenseItem) => string = (i) => remaining(i).toFixed(),
) => rows.reduce((s, i) => s.plus(value(i)), decimal('0'));
export function forecasts(items: ExpenseItem[], today: string) {
  const open = items.filter((i) => i.status === 'open' && remaining(i).gt(0));
  const horizon = (days: number) =>
    open.filter((i) => i.due >= today && i.due <= plus(today, days));
  return {
    Today: horizon(0),
    'Next 7 days': horizon(7),
    'Next 30 days': horizon(30),
    'Next 90 days': horizon(90),
    Overdue: open.filter((i) => i.due < today),
    Instalments: open.filter((i) => i.rule.kind === 'instalment'),
  };
}
export function insights(items: ExpenseItem[], today: string) {
  const alerts: string[] = [];
  const byPlan = new Map<string, ExpenseItem[]>();
  for (const i of items) {
    if (i.status !== 'open') continue;
    const list = byPlan.get(i.planId) ?? [];
    list.push(i);
    byPlan.set(i.planId, list);
  }
  for (const rows of byPlan.values()) {
    const actual = rows.filter((i) => i.confirmed && i.due <= today);
    const last = actual.at(-1);
    if (last && actual.length >= 4) {
      const avg = sum(actual.slice(-4, -1), (i) => i.amount).div(3);
      if (decimal(last.amount).gt(avg.times('1.2')))
        alerts.push(
          last.rule.name +
            ' rose ' +
            decimal(last.amount).div(avg).minus(1).times(100).toFixed(1) +
            '% above its previous three bills.',
        );
    }
    const final = rows.at(-1);
    if (
      final?.rule.kind === 'instalment' &&
      final.sequence === final.rule.count &&
      remaining(final).gt(0) &&
      final.due >= today &&
      final.due <= plus(today, 35)
    )
      alerts.push(final.rule.name + ' · Final instalment due ' + final.due);
  }
  return alerts;
}

// Compute all periods from the original calendar day. February cannot move the March anchor.
export function preview(rule: ExpenseRule) {
  const anchor = new Date(rule.start + 'T00:00:00Z');
  const empty = { dates: [] as string[], annual: 0, monthly: 0 };
  if (
    !Number.isFinite(anchor.getTime()) ||
    !Number.isInteger(rule.interval) ||
    !Number.isInteger(rule.paidBefore) ||
    rule.interval < 1 ||
    rule.interval > 365
  )
    return empty;
  const dateAt = (n: number) => {
    const step = n * rule.interval;
    if (rule.frequency === 'day' || rule.frequency === 'week')
      return plus(rule.start, step * (rule.frequency === 'week' ? 7 : 1));
    const end = new Date(
      Date.UTC(
        anchor.getUTCFullYear(),
        anchor.getUTCMonth() + step * (rule.frequency === 'year' ? 12 : 1) + 1,
        0,
      ),
    );
    end.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
    return end.toISOString().slice(0, 10);
  };
  const first = rule.kind === 'instalment' ? rule.paidBefore : 0;
  const limit = rule.kind === 'once' ? 1 : rule.kind === 'instalment' ? (rule.count ?? 0) : 400;
  const start = dateAt(first);
  const until = new Date(start + 'T00:00:00Z');
  until.setUTCFullYear(until.getUTCFullYear() + 1);
  const end = until.toISOString().slice(0, 10);
  const out = empty;
  for (let n = first; n < limit; n++) {
    const date = dateAt(n);
    if (date.length !== 10 || date >= '9800-01-01' || (rule.end && date > rule.end)) break;
    if (out.dates.length < 3) out.dates.push(date);
    if (date < end) out.annual++;
    if (date.slice(0, 7) === start.slice(0, 7)) out.monthly++;
    if (date >= end && out.dates.length === 3) break;
  }
  return out;
}
export function fundingMatches(subtype: string | null, method: ExpenseRule['method']) {
  return method === 'Cash'
    ? subtype === 'cash_in_hand' || subtype === 'petty_cash'
    : subtype === 'bank_account';
}
export const isDue = (i: ExpenseItem) => i.status === 'open' && remaining(i).gt(0);
export function periodMonth(d: string, shift: number) {
  return new Date(Date.UTC(parseInt(d.slice(0, 4), 10), parseInt(d.slice(5, 7), 10) - 1 + shift, 1))
    .toISOString()
    .slice(0, 7);
}
export function paymentStatus(i: ExpenseItem, today: string) {
  if (i.accrual?.state === 'pending') return 'Awaiting journal';
  if (i.status !== 'open' || remaining(i).isZero()) return status(i, today);
  if (available(i).isZero()) return 'Payment pending';
  if (i.due < today && decimal(i.paid).gt(0)) return 'Partial · overdue';
  if (!i.confirmed) return i.due < today ? 'Estimate · overdue' : 'Estimate';
  if (i.accrual?.state === 'posted' && decimal(i.paid).isZero())
    return i.due < today ? 'Payable · overdue' : 'Payable';
  return status(i, today);
}
