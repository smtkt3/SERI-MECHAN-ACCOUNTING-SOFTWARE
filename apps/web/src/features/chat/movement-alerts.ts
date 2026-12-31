import { money } from './financial-overview';
import type { TicketSaleRegister } from '@erp/contracts';
type Sale = Pick<TicketSaleRegister['items'][number], 'id' | 'tickets' | 'cost' | 'selling'>;
export function checks(rows: Sale[], cost: boolean) {
  const owners = new Map<string, Set<string>>();
  for (const row of rows)
    for (const ticket of row.tickets) {
      const id = ticket.number.replace(/[ -]/g, '');
      if (!/^\d{13}$/.test(id)) continue;
      const bucket = owners.get(id) ?? new Set<string>();
      bucket.add(row.id);
      owners.set(id, bucket);
    }
  const repeated = new Set<string>();
  for (const ids of owners.values()) if (ids.size > 1) for (const id of ids) repeated.add(id);
  return (r: Sale) => {
    const flags: string[] = [];
    if (repeated.has(r.id)) flags.push('possible duplicate ticket');
    if (cost && r.cost !== null) {
      const sold = money(r.selling),
        margin = sold.minus(money(r.cost));
      if (margin.lt('0')) flags.push('below cost');
      else if (sold.gt('0') && margin.times('100').lt(sold.times('5')))
        flags.push('margin below 5%');
    }
    return flags;
  };
}
export function expenseSignal(a: string, b: string) {
  const x = money(a),
    y = money(b);
  if (x.lte(y)) return 'Expenses did not rise against the comparison period.';
  if (!y.gt('0'))
    return 'Expenses rose from a zero or negative baseline. Check expense categories.';
  return (
    'Expenses rose ' +
    x.minus(y).times('100').div(y).toFixed(1) +
    '%. Review the largest category changes.'
  );
}
export function refundSignal(current: number, previous: number) {
  if (current === 0) return 'No posted refunds in the selected period.';
  if (!previous) return 'New refund activity. The comparison period had none.';
  return current >= previous * 2
    ? 'Check refund volume. At least twice as many refunds as the previous period.'
    : 'Refund count change · ' + String(current - previous);
}
