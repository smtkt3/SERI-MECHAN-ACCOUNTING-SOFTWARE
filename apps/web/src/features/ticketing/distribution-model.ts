import type { SupplierCentreData, SupplierDistribution } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { sum, type Bill } from './supplier-model';

type Sale = SupplierDistribution['sales'][number];
export interface DistributionRow {
  origin?: string;
  sale: Sale;
  bill: Bill;
  line: Sale['lines'][number];
}
export const views = [
  'By agent',
  'Walk-in customers',
  'By staff',
  'By airline',
  'All tickets',
] as const;
export const sourcingViews = [
  'By supplier',
  'By source',
  'By airline',
  'By staff',
  'All tickets',
] as const;
export type View = (typeof views)[number] | (typeof sourcingViews)[number];
export const initialFilters = {
  from: '',
  to: '',
  branch: '',
  buyer: '',
  supplier: '',
  source: '',
  staff: '',
  airline: '',
  payment: '',
  search: '',
};
export type Filters = typeof initialFilters;
export function paymentState(s: Sale) {
  if (dec(s.due).lt(0)) return 'Credit';
  if (dec(s.due).isZero()) return 'Settled';
  return dec(s.received).gt(0) ? 'Partial' : 'Unpaid';
}
export const staffKey = (s: Sale) => s.staffId + '|' + s.staff;
export const sourceKey = (b: Bill) => b.sourceId ?? b.source;
export function indexPurchases(
  data: Pick<SupplierCentreData, 'items' | 'distribution'> & { supplier?: string },
) {
  const sales = data.distribution?.sales ?? [];
  const bills = new Map(data.items.map((b) => [b.id, b]));
  const ledger = new Map(data.distribution?.ledger.map((g) => [g.item, g.balance]));
  const rows: DistributionRow[] = [];
  const allocated = new Map<string, string>();
  const components = new Map<string, number>();
  for (const sale of sales) {
    for (const line of sale.lines) {
      const bill = bills.get(line.item);
      if (bill?.doc !== sale.doc) continue;
      rows.push({ sale, bill, line, origin: data.supplier });
      if (sale.kind !== 'unknown' && sale.buyerId)
        allocated.set(line.item, sum([allocated.get(line.item) ?? '0', line.cost]));
      components.set(line.item, (components.get(line.item) ?? 0) + 1);
    }
  }
  const checks = data.items.map((bill) => {
    const gl = ledger.get(bill.id) ?? null;
    const gap = dec(bill.cost)
      .minus(allocated.get(bill.id) ?? '0')
      .toFixed();
    const difference = gl === null ? null : dec(bill.remaining).minus(gl).toFixed();
    return {
      bill,
      gl,
      gap,
      difference,
      matched: dec(gap).isZero() && difference !== null && dec(difference).isZero(),
    };
  });
  return { rows, checks, components };
}
export function filterDistribution(rows: DistributionRow[], f: Filters, view: View) {
  const term = f.search.trim().toLowerCase();
  return rows.filter(
    ({ bill, sale: s, line: l }) =>
      (view !== 'Walk-in customers' || s.kind === 'direct') &&
      (!f.from || s.issue >= f.from) &&
      (!f.to || s.issue <= f.to) &&
      (!f.branch || f.branch === (s.branchId ?? 'none')) &&
      (!f.supplier || f.supplier === bill.supplierId) &&
      (!f.buyer || f.buyer === s.buyerId) &&
      (!f.source || f.source === sourceKey(bill)) &&
      (!f.airline || f.airline === l.airline) &&
      (!f.staff || f.staff === staffKey(s)) &&
      (!f.payment || f.payment === paymentState(s)) &&
      (!term ||
        [
          l.ticket,
          l.passenger,
          l.pnr ?? '',
          bill.supplierName ?? '',
          bill.source,
          bill.ref,
          s.buyer,
          l.services,
        ].some((v) => v.toLowerCase().includes(term))),
  );
}
export function splitRows(rows: DistributionRow[], key: (r: DistributionRow) => string) {
  const groups = new Map<string, DistributionRow[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
export function totals(rows: DistributionRow[]) {
  const cost = sum(rows.map((r) => r.line.cost));
  const sell = sum(rows.map((r) => r.line.sell));
  const count = rows.filter((r) => r.line.fare).length;
  const shared: DistributionRow[] = [];
  let received = dec('0'),
    due = dec('0'),
    credits = dec('0'),
    payouts = dec('0');
  for (const lines of splitRows(rows, (r) => r.sale.doc).values()) {
    const row = lines[0];
    if (!row) continue;
    const s = row.sale;
    const part = dec(sum(lines.map((r) => r.line.sell)));
    const full = part.eq(s.gross);
    if (full) {
      received = received.plus(s.received).minus(s.payout);
      payouts = payouts.plus(s.payout);
      credits = credits.plus(s.credit);
      due = due.plus(s.due);
    } else if (
      dec(s.credit).isZero() &&
      dec(s.payout).isZero() &&
      dec(s.received).eq(s.gross) &&
      dec(s.due).isZero()
    ) {
      received = received.plus(part);
    } else if (dec(s.received).isZero() && dec(s.due).eq(s.gross) && dec(s.credit).isZero()) {
      due = due.plus(part);
    } else if (!part.isZero()) {
      // A receipt-level settlement has no evidence tying the amount to this particular subset.
      shared.push(row);
    }
  }
  return {
    count,
    cost,
    sell,
    margin: dec(sell).minus(cost).toFixed(),
    received: received.toFixed(),
    due: due.toFixed(),
    credits: credits.toFixed(),
    payouts: payouts.toFixed(),
    shared,
  };
}
export type Totals = ReturnType<typeof totals>;
export function groupsFor(rows: DistributionRow[], view: View) {
  const groups = splitRows(rows, (r) => {
    if (view === 'By supplier') return r.bill.supplierId ?? 'unknown';
    if (view === 'By source') return (r.bill.supplierId ?? '') + '|' + sourceKey(r.bill);
    if (view === 'By staff') return staffKey(r.sale);
    if (view === 'By airline') return r.line.airline;
    if (view === 'By agent' && r.sale.kind === 'direct') return 'direct';
    return r.sale.buyerId ?? 'unknown';
  });
  return Array.from(groups, ([id, lines]) => {
    const s = lines[0]?.sale;
    const name =
      view === 'By supplier'
        ? lines[0]?.bill.supplierName
        : view === 'By source'
          ? lines[0]?.bill.source
          : view === 'By staff'
            ? s?.staff
            : view === 'By airline'
              ? id
              : id === 'direct'
                ? 'Walk-in customers'
                : s?.buyer;
    return { id, name: name ?? 'Unassigned', rows: lines, stats: totals(lines) };
  }).sort((a, b) => dec(b.stats.cost).cmp(a.stats.cost) || a.name.localeCompare(b.name));
}
const funding = (bill: Bill) =>
  sum([
    bill.paid,
    bill.adjustment ??
      sum(bill.movements.filter((m) => m.kind === 'Credit adjustment').map((m) => m.amount)),
  ]);
export function reconcile(
  index: ReturnType<typeof indexPurchases>,
  rows: DistributionRow[],
  complete: boolean,
) {
  // Always compare a payable with all of its components. Never compare one filtered
  // passenger with a whole supplier journal, or allow opposite mismatches to cancel.
  const groups = splitRows(rows, (r) => r.bill.id);
  const checks = complete ? index.checks : index.checks.filter((x) => groups.has(x.bill.id));
  const issues = checks.filter((x) => !x.matched);
  const purchased = sum(checks.map((x) => x.bill.cost));
  const gap = sum(checks.map((x) => x.gap));
  const funded = sum(checks.map(({ bill }) => funding(bill)));
  const recovery = sum(
    checks.map(
      ({ bill }) =>
        bill.recovery ??
        sum(bill.movements.filter((m) => m.kind === 'Refund').map((m) => m.amount)),
    ),
  );
  const partial = checks.some(
    ({ bill }) => (groups.get(bill.id)?.length ?? 0) !== (index.components.get(bill.id) ?? 0),
  );
  const stats = totals(rows);
  const receipts = splitRows(rows, (r) => r.sale.doc);
  const receiptChecks = Array.from(receipts.values()).flatMap((lines) => {
    const row = lines[0];
    if (!row?.bill.supplierId) return [];
    const { sale } = row;
    const positions = new Set(lines.map((r) => r.line.position));
    return [
      {
        row,
        matched:
          typeof sale.ledgerDue === 'string' &&
          dec(sale.ledgerDue)
            .plus(sale.retained ?? '0')
            .eq(sale.due),
        cards: (sale.cards ?? []).filter((x) => positions.has(x.position)),
      },
    ];
  });
  const reviewCount = issues.length + receiptChecks.filter((x) => !x.matched).length;
  // A paid receipt cannot fund another buyer's open sale. Even zero-price
  // components matter when a filter excludes one part of a payable.
  let exposure: string | null = null;
  if (!partial && !reviewCount && !stats.shared.length) {
    exposure = sum(
      Array.from(receipts.values(), (lines) => {
        const unique = new Map(lines.map((r) => [r.bill.id, r.bill]));
        const paid = sum(Array.from(unique.values(), funding));
        const shortfall = dec(paid).minus(totals(lines).received);
        return shortfall.gt(0) ? shortfall.toFixed() : '0';
      }),
    );
  }
  return {
    issues,
    receiptChecks,
    reviewCount,
    purchased,
    gap,
    assigned: dec(purchased).minus(gap).toFixed(),
    funded,
    recovery,
    partial,
    exposure,
    checks,
    stats,
  };
}
