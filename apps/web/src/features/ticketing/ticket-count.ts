import { fitPassengerLimit, groupTicketLimit, type TicketSaleDraft } from '@erp/contracts';

type Row = TicketSaleDraft['lines'][number];

export function ticketLimit(group: boolean) {
  return group ? groupTicketLimit : fitPassengerLimit;
}

export function countRequest(input: string, group: boolean) {
  if (!/^[1-9]\d{0,2}$/.test(input)) return;
  const count = Number(input);
  return count <= ticketLimit(group) ? count : undefined;
}

// An inherited carrier alone does not make an otherwise empty ticket a passenger.
export function ticketHasDetails(row: Row) {
  return Boolean(
    row.ticketNumber ||
    row.passenger ||
    row.category !== 'adult' ||
    !!row.passengerKey ||
    !!row.bookingIndex ||
    row.issuer ||
    !!row.flight ||
    row.sell ||
    row.cost ||
    row.supplierTax ||
    !!row.pricing ||
    row.ancillaries?.length,
  );
}

export function resizeTicketRows(rows: Row[], count: number, carrier: string, blank: () => Row) {
  if (count <= rows.length) return rows.slice(0, count);
  return [...rows, ...Array.from({ length: count - rows.length }, () => ({ ...blank(), carrier }))];
}

export function priceEveryTicket(
  rows: Row[],
  prices: Pick<Row, 'sell' | 'cost' | 'supplierTax'>,
  fee?: string,
) {
  const fees = new Map<number, string>();
  const lines = rows.map((row, index) => {
    if (fee !== undefined) fees.set(index, fee);
    return { ...row, ...prices };
  });
  return { lines, fees };
}
