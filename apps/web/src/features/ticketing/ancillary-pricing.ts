import { ticketSaleDraftSchema, type ReceiptAncillary, type TicketSaleDraft } from '@erp/contracts';
import { formatFixedDecimal, parseFinancialDecimal } from '@erp/financial-math';

type Line = TicketSaleDraft['lines'][number];
const saleLine = ticketSaleDraftSchema.shape.lines.element.shape;
const fixed = (v: ReturnType<typeof parseFinancialDecimal>) => formatFixedDecimal(v, 4);

export function serviceTotals(items: readonly ReceiptAncillary[], passengers = 1) {
  const count = String(passengers);
  const sum = (key: 'cost' | 'sell' | 'agencyFee') =>
    items.reduce((v, a) => v.plus(a[key]), parseFinancialDecimal('0')).times(count);
  const sell = sum('sell'),
    fee = sum('agencyFee'),
    cost = sum('cost');
  return { sell: fixed(sell), fee: fixed(fee), cost: fixed(cost), charge: fixed(sell.plus(fee)) };
}

// Editors always show fare alone. Wire and persisted ticket amounts include the
// services exactly once so the standard sale, collection and approval paths agree.
export function ticketPrices(line: Line, direction: 'include' | 'exclude') {
  if (!line.ancillaries?.length) return line;
  const totals = serviceTotals(line.ancillaries);
  function adjust(value: string, delta: string) {
    if (!saleLine.sell.safeParse(value).success) return value;
    const amount = parseFinancialDecimal(value);
    return fixed(direction === 'include' ? amount.plus(delta) : amount.minus(delta));
  }
  return { ...line, sell: adjust(line.sell, totals.charge), cost: adjust(line.cost, totals.cost) };
}
