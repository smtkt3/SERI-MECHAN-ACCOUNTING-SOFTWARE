import type { SupplierCentreData } from '@erp/contracts';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';

export type Bill = SupplierCentreData['items'][number];
export const payment = (kind: string) => kind === 'Payment' || kind === 'Payment correction';
export const recovery = (kind: string) => kind === 'Refund' || kind === 'Recovery';
export const positive = (v: string) => decimal(v).gt(0);
export function sum(values: string[]) {
  return values.reduce((acc, x) => acc.plus(x), decimal('0')).toFixed();
}
export function dueIn(day: string, today: string) {
  return (Date.parse(day) - Date.parse(today)) / 86400000;
}
export const windows = [
  'All open',
  'Overdue',
  'Today',
  'Tomorrow',
  'Next 7 days',
  'Next 15 days',
] as const;
export function plans(items: Bill[], today: string, filter: string) {
  return items.filter((x) => {
    if (!positive(x.remaining)) return false;
    const days = dueIn(x.due, today);
    switch (filter) {
      case 'Overdue':
        return days < 0;
      case 'Today':
        return days === 0;
      case 'Tomorrow':
        return days === 1;
      case 'Next 7 days':
        return days >= 0 && days < 7;
      case 'Next 15 days':
        return days >= 0 && days < 15;
      default:
        return true;
    }
  });
}
export function activity(items: Bill[]) {
  return items
    .flatMap((bill) => bill.movements.map((m) => ({ ...m, bill })))
    .sort((a, b) => b.day.localeCompare(a.day));
}
export function performance(items: Bill[]) {
  const moves = activity(items);
  const purchases = items.flatMap((b) => b.tickets);
  const tickets = purchases.filter((t) => t.kind === 'Ticket');
  const fees = tickets.flatMap((t) => (t.commission === null ? [] : [t.commission]));
  const payments = moves.filter((m) => m.kind === 'Payment');
  const returns = moves.filter((m) => m.kind === 'Refund');
  const ratio = (n: number, d: number) =>
    d ? decimal(String(n)).times('100').div(String(d)).toFixed(2) + '%' : '—';
  return {
    count: tickets.length,
    average: tickets.length
      ? decimal(sum(tickets.map((t) => t.cost)))
          .div(String(tickets.length))
          .toFixed(2)
      : null,
    cost: sum(items.map((i) => i.cost)),
    commission: fees.length ? sum(fees) : null,
    priced: fees.length,
    margin: purchases.length
      ? sum(purchases.map((t) => decimal(t.sell).minus(t.cost).toFixed()))
      : null,
    refunds: ratio(
      new Set(returns.map((m) => m.bill.doc)).size,
      new Set(items.map((i) => i.doc)).size,
    ),
    pending: sum(returns.map((m) => m.pending)),
    punctual: ratio(payments.filter((m) => m.day <= m.bill.due).length, payments.length),
    paid: sum(items.map((b) => b.paid)),
  };
}

export function voucherHref(base: string, party: { id: string; code: string }, selection: Bill[]) {
  const query = new URLSearchParams({ supplierId: party.id, supplierCode: party.code });
  for (const item of selection) query.append('bill', item.id);
  return base + '/payment-vouchers/supplier-new?' + query.toString();
}
export const types = [
  'Ticket',
  'Ancillary',
  'Payment',
  'Payment correction',
  'Refund',
  'Recovery',
  'Credit adjustment',
];
interface Line {
  kind: string;
  ref: string;
  amount: string;
}
function reference(line: Line) {
  return line.kind + '|' + line.ref.trim().toUpperCase();
}
export function statementRows(items: Bill[], from: string, to: string) {
  const between = (day: string) => (!from || day >= from) && (!to || day <= to);
  const rows: Line[] = [];
  const groups = new Map<string, Line>();
  for (const item of items) {
    if (between(item.day))
      for (const t of item.tickets)
        rows.push({
          kind: t.kind === 'Ticket' ? 'Ticket' : 'Ancillary',
          ref: t.number || item.ref,
          amount: t.cost,
        });
    for (const m of item.movements) {
      if (!between(m.day) || !types.includes(m.kind)) continue;
      const key = m.kind + '|' + m.doc + '|' + (payment(m.kind) ? m.doc : m.id);
      const prev = groups.get(key);
      groups.set(key, {
        kind: m.kind,
        ref: m.ref || item.ref,
        amount: sum([prev?.amount ?? '0', m.amount]),
      });
    }
  }
  return [...rows, ...groups.values()];
}
function group(lines: Line[]) {
  const byRef = new Map<string, Line[]>();
  for (const l of lines) {
    const k = reference(l);
    const rows = byRef.get(k) ?? [];
    rows.push(l);
    byRef.set(k, rows);
  }
  return byRef;
}
export function compareStatement(rows: string[][], expected: Line[], currency: string) {
  const headers = rows[0]
    ?.map((s) =>
      s
        .trim()
        .toLowerCase()
        .replace(/^\uFEFF/, ''),
    )
    .map((s) => (s === 'kind' ? 'type' : s));
  if (!headers || !['type', 'reference', 'amount'].every((k) => headers.includes(k)))
    throw new Error('Use Type, Reference and Amount as column headers.');
  const actual: Line[] = [];
  for (const [i, row] of rows.entries()) {
    if (!i || row.every((s) => !s.trim())) continue;
    const col = (key: string) => row[headers.indexOf(key)]?.trim() ?? '';
    const kind = types.find((k) => k.toLowerCase() === col('type').toLowerCase());
    const ref = col('reference');
    const amount = col('amount');
    if (
      !kind ||
      !ref ||
      ref.length > 100 ||
      !/^[-]?(?:\d{1,16}|\d{1,3}(?:,\d{3}){1,4})(?:\.\d{1,4})?$/.test(amount)
    )
      throw new Error('Check type, reference and amount on row ' + String(i + 1) + '.');
    if (col('currency') && col('currency').toUpperCase() !== currency)
      throw new Error('Currency on row ' + String(i + 1) + ' must be ' + currency + '.');
    actual.push({ kind, ref, amount: decimal(amount.replaceAll(',', '')).toFixed() });
  }
  if (!actual.length) throw new Error('No supplier transactions found.');
  const a = group(actual),
    b = group(expected);
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((key) => {
      const left = a.get(key) ?? [],
        right = b.get(key) ?? [];
      const first = left[0] ?? right[0];
      const uploaded = left.length ? sum(left.map((x) => x.amount)) : null;
      const book = right.length ? sum(right.map((x) => x.amount)) : null;
      const diff = decimal(uploaded ?? '0').minus(book ?? '0');
      const status =
        left.length > 1 || right.length > 1
          ? 'Duplicate'
          : uploaded === null
            ? 'Missing on statement'
            : book === null
              ? 'Missing in books'
              : diff.isZero()
                ? 'Matched'
                : 'Amount mismatch';
      return {
        key,
        ref: first?.ref,
        kind: first?.kind,
        uploaded,
        book,
        difference: diff.toFixed(),
        status,
        rows: left.length,
        entries: right.length,
      };
    })
    .sort((x, y) => Number(x.status === 'Matched') - Number(y.status === 'Matched'));
}
