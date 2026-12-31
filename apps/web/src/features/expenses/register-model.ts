import type { ExpenseItem, ExpenseRule } from '@erp/contracts';
import { z } from 'zod';
import { available, isDue, plus, remaining, status } from './model';

export const kindNames = {
  fixed: 'Fixed recurring',
  variable: 'Variable recurring',
  once: 'One-time',
  instalment: 'Instalment',
} satisfies Record<ExpenseRule['kind'], string>;

export const filtersSchema = z.object({
  month: z.string().regex(/^(?:19|[2-9]\d)\d{2}-(?:0[1-9]|1[0-2])$/),
  type: z.enum(['all', 'fixed', 'variable', 'once', 'instalment']),
  period: z.enum(['month', 'all', 'Today', 'Next 7 days', 'Next 30 days', 'Next 90 days']),
  state: z.enum([
    'all',
    'outstanding',
    'paid',
    'unconfirmed',
    'partial',
    'pending',
    'payable',
    'overdue',
    'payments',
    'history',
  ]),
  schedules: z.boolean(),
});
export type Filters = z.infer<typeof filtersSchema>;
export function defaults(today: string): Filters {
  return { type: 'all', state: 'all', period: 'month', month: today.slice(0, 7), schedules: false };
}
export function restoreFilters(
  today: string,
  saved: unknown,
  view: string | null,
  kind: string | null,
): Filters {
  const initial = defaults(today);
  // Forecast links must open the full set counted by the dashboard, even after filtering.
  if (!view && !kind) return filtersSchema.safeParse(saved).data ?? initial;
  const type = filtersSchema.shape.type.safeParse(kind).data ?? 'all';
  const base = { ...initial, type };
  if (view === 'Schedules') return { ...base, schedules: true };
  if (view === 'Instalments')
    return { ...base, type: 'instalment', period: 'all', state: 'outstanding' };
  if (view === 'Outstanding' || view === 'Overdue')
    return { ...base, period: 'all', state: view === 'Overdue' ? 'overdue' : 'outstanding' };
  if (view === 'All cycles') return { ...base, period: 'all', state: 'history' };
  const period = filtersSchema.shape.period.safeParse(view).data;
  return period ? { ...base, period, state: 'outstanding' } : base;
}
export function periodMatches(filters: Filters, today: string) {
  const { period, month } = filters;
  if (period === 'month') return (i: ExpenseItem) => i.due.startsWith(month);
  if (period === 'all') return () => true;
  const end = plus(
    today,
    period === 'Today' ? 0 : period === 'Next 7 days' ? 7 : period === 'Next 30 days' ? 30 : 90,
  );
  return (i: ExpenseItem) => i.due >= today && i.due <= end;
}
export function stateMatches(i: ExpenseItem, state: Filters['state'], today: string) {
  if (state === 'history') return true;
  if (i.status !== 'open') return false;
  switch (state) {
    case 'all':
      return true;
    case 'outstanding':
      return isDue(i);
    case 'unconfirmed':
      return !i.confirmed && isDue(i);
    case 'overdue':
      return i.due < today && isDue(i);
    case 'payable':
      return i.accrual?.state === 'posted' && isDue(i);
    case 'pending':
      return i.accrual?.state === 'pending' || available(i).lt(remaining(i));
    case 'payments':
      return remaining(i).lt(i.amount);
    default:
      return status(i, today) === state;
  }
}
export function paymentReady(i: ExpenseItem) {
  return i.status === 'open' && i.confirmed && available(i).gt(0) && i.accrual?.state !== 'pending';
}
export function canChangeBill(i: ExpenseItem) {
  return !i.accrual && available(i).eq(i.amount);
}
export function bySchedule(items: ExpenseItem[]) {
  const grouped = new Map<string, ExpenseItem[]>();
  for (const item of items) {
    const rows = grouped.get(item.planId);
    if (rows) rows.push(item);
    else grouped.set(item.planId, [item]);
  }
  return grouped;
}
export function progressFor(rule: ExpenseRule, items: ExpenseItem[]) {
  const open = items.filter((i) => i.status === 'open' || i.status === 'paused');
  const completed = open.filter((i) => remaining(i).isZero()).length;
  // Early settlement folds later cycles into one bill before the voucher posts.
  // Count the folded cycles only when the remaining bills have actually cleared.
  const folded = items.filter((i) => i.status === 'settled').length;
  const cleared = open.length > 0 && completed === open.length;
  return {
    done: rule.paidBefore + completed + (cleared ? folded : 0),
    total: Math.max(rule.count ?? 0, rule.paidBefore + open.length + folded),
  };
}
