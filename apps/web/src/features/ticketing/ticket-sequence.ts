import type { TicketSaleDraft } from '@erp/contracts';

type Row = TicketSaleDraft['lines'][number];

// Generate only newly appended, empty rows from booking 1. The 3-digit airline
// prefix on full ticket stock must never change when the 10-digit serial rolls over.
export function fillNewNumbers(
  rows: Row[],
  previousCount: number,
  inferIssuer: (number: string, carrier: string) => string,
): { lines: Row[]; warning?: string } {
  const first = rows[0];
  if (!first || previousCount >= rows.length || !/^\d{8,13}$/.test(first.ticketNumber))
    return { lines: rows };

  const prefix = first.ticketNumber.length === 13 ? first.ticketNumber.slice(0, 3) : '';
  const digits = first.ticketNumber.slice(prefix.length);
  const start = BigInt(digits);
  const used = new Set(rows.map((r) => r.ticketNumber));
  let warning: string | undefined;
  const lines = rows.map((row, index) => {
    if (index < previousCount || index === 0 || row.ticketNumber) return row;
    if (
      first.bookingIndex ||
      row.bookingIndex ||
      (first.carrier && row.carrier && first.carrier !== row.carrier)
    ) {
      warning ??= 'Different booking or carrier. Enter the new ticket numbers manually.';
      return row;
    }
    const next = (start + BigInt(index)).toString().padStart(digits.length, '0');
    if (next.length > digits.length) {
      warning ??= 'Ticket series ended. Enter the remaining numbers manually.';
      return row;
    }
    const ticketNumber = prefix + next;
    if (used.has(ticketNumber)) {
      warning ??=
        'Ticket ' +
        ticketNumber +
        ' is already on this receipt. Enter another number for ticket ' +
        String(index + 1) +
        '.';
      return row;
    }
    used.add(ticketNumber);
    return { ...row, ticketNumber, issuer: inferIssuer(ticketNumber, row.carrier) };
  });
  return { lines, warning };
}
