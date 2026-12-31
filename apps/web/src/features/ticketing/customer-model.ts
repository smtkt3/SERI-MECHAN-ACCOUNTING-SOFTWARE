import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import type { FlightRow } from '@erp/contracts';

export function sum(values: readonly string[]) {
  return values.reduce((total, x) => total.plus(x), decimal('0')).toFixed();
}
export const positiveBalance = (x: string) => decimal(x).isPositive() && !decimal(x).isZero();
export function between(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000);
}
export function age(due: string, today: string) {
  const n = between(due, today);
  return n < 0
    ? 'Upcoming'
    : n === 0
      ? 'Due today'
      : n <= 7
        ? '1–7 days'
        : n <= 30
          ? '8–30 days'
          : '31+ days';
}
export function byCustomer(rows: FlightRow[]) {
  const index = new Map<string, FlightRow[]>();
  for (const r of rows) {
    if (r.kind !== 'direct') continue;
    const a = index.get(r.party) ?? [];
    a.push(r);
    index.set(r.party, a);
  }
  return index;
}
function top(items: string[]) {
  const counts = new Map<string, number>();
  for (const item of items) if (item) counts.set(item, (counts.get(item) ?? 0) + 1);
  return (
    Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
    '—'
  );
}
export function customerSummary(rows: FlightRow[], today: string) {
  const tickets = rows
    .filter((r) => r.line > 0 && r.status !== 'credit')
    .sort(
      (a, b) =>
        b.issue.localeCompare(a.issue) || b.number.localeCompare(a.number) || a.line - b.line,
    );
  const active = tickets.filter((r) => !['refunded', 'no-show', 'cancelled'].includes(r.status));
  const next = active
    .filter((r) => r.status === 'floating' && r.travel >= today)
    .sort((a, b) => a.travel.localeCompare(b.travel));
  const open = rows.filter((r) => positiveBalance(r.balance));
  const overdue = open.filter((r) => r.due < today);
  const bookings = new Set(tickets.map((r) => r.sale)).size;
  const last = tickets[0]?.issue;
  const previous = active
    .filter((r) => r.travel <= today)
    .map((r) => r.travel)
    .sort()
    .at(-1);
  const dueSoon = (r: FlightRow) =>
    r.status === 'floating' && r.travel >= today && between(today, r.travel) <= 7;
  return {
    tickets,
    bookings,
    last,
    previous,
    next: next[0],
    route: top(active.map((r) => r.sector)),
    airline: top(active.map((r) => r.airline)),
    sales: sum(tickets.map((r) => r.gross)),
    outstanding: sum(open.map((r) => r.balance)),
    overdue: sum(overdue.map((r) => r.balance)),
    open,
    soon: open.some(dueSoon),
    flown: open.some((r) => r.status === 'flown'),
    today: open.some((r) => r.due === today),
    inactive: !!last && between(last, today) >= 90 && !next.length,
  };
}
export function matchesSearch(
  term: string,
  p: { name: string; phone: string; code: string },
  tickets: FlightRow[],
) {
  const q = term.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/[\s()+-]/g, '');
  const phone = (v: string) => !!digits && v.replace(/\D/g, '').includes(digits);
  return (
    p.name.toLowerCase().includes(q) ||
    p.code.toLowerCase().includes(q) ||
    phone(p.phone) ||
    tickets.some(
      (r) =>
        phone(r.phone) ||
        [r.passenger, r.ticket, r.number, r.pnr, r.groupName ?? ''].some((x) =>
          x.toLowerCase().includes(q),
        ),
    )
  );
}
