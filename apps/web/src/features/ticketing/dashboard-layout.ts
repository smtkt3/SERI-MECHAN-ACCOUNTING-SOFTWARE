import type { DebtCoverage, TicketDashboard } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';

export const sectionNames = {
  overview: 'Business overview',
  actions: 'Quick actions',
  sales: 'Sales analytics',
  rankings: 'Performance rankings',
  flights: 'Flown Statement',
  recent: 'Recent transactions',
  finance: 'Financial overview',
  balances: 'Outstanding balances',
  controls: 'Control Reconciliation',
};
export type SectionId = keyof typeof sectionNames;
export interface Section {
  id: SectionId;
  hidden: boolean;
  collapsed: boolean;
}
export const sections = Object.keys(sectionNames) as SectionId[];

export function readLayout(raw: string | null): Section[] {
  const order = new Map<SectionId, Section>();
  try {
    const layout: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(layout)) {
      const entries: unknown[] = layout;
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string')
          continue;
        const id = sections.find((key) => key === entry.id);
        if (id && !order.has(id))
          order.set(id, {
            id,
            hidden: 'hidden' in entry && entry.hidden === true,
            collapsed: 'collapsed' in entry && entry.collapsed === true,
          });
      }
    }
  } catch {
    /* Invalid browser preferences fall back to the default layout. */
  }
  for (const id of sections)
    if (!order.has(id)) order.set(id, { id, hidden: false, collapsed: false });
  const result = [...order.values()];
  return result.every((s) => s.hidden) ? readLayout(null) : result;
}

export function reorder(layout: Section[], id: SectionId, direction: -1 | 1, allowed: SectionId[]) {
  const next = [...layout];
  const index = next.findIndex((s) => s.id === id);
  const original = next[index];
  if (!original || !allowed.includes(original.id)) return layout;
  for (let i = index + direction; i >= 0 && i < next.length; i += direction) {
    const other = next[i];
    if (other && allowed.includes(other.id)) {
      next[index] = other;
      next[i] = original;
      break;
    }
  }
  return next;
}
export type Dates = Pick<TicketDashboard, 'from' | 'to' | 'asOf'>;

// Equal number of calendar days, ending the day before the selected activity.
export function precedingDates({ from, to }: Dates) {
  const start = new Date(from + 'T00:00:00Z').getTime();
  const end = new Date(to + 'T00:00:00Z').getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const previousEnd = start - 86400000;
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const previousFrom = date(previousEnd - (end - start));
  if (!/^\d{4}-/.test(previousFrom)) return null;
  return { from: previousFrom, to: date(previousEnd), asOf: date(previousEnd) };
}

export const dashboardAmount = (value: string) =>
  parseFinancialDecimal(value, {
    name: 'Report amount',
    precision: 80,
    scale: 10,
    maxIntegerDigits: 70,
    allowNegative: true,
    allowZero: true,
  });
export function overdue(coverage: DebtCoverage) {
  const age = coverage.ageing;
  return [age.days1To30, age.days31To60, age.over60].reduce(
    (sum, raw) => sum.plus(dashboardAmount(raw)),
    dashboardAmount('0'),
  );
}

export function movement(now: string, before: string) {
  const difference = dashboardAmount(now).minus(dashboardAmount(before));
  return {
    sign: difference.isZero() ? '' : difference.isPositive() ? '+' : '−',
    value: difference.abs().toFixed(),
  };
}

export function collectionStatus(sale: { collected: string | null; outstanding: string | null }) {
  if (sale.outstanding === null) return 'Unavailable';
  const remainder = dashboardAmount(sale.outstanding);
  if (remainder.isNegative()) return 'Credit';
  if (remainder.isZero()) return 'Settled';
  return sale.collected !== null && dashboardAmount(sale.collected).gt('0') ? 'Part paid' : 'Due';
}
