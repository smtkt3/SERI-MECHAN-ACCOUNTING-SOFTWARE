import { describe, expect, it } from 'vitest';
import type { TicketSaleDraft } from '@erp/contracts';
import { fillNewNumbers } from './ticket-sequence';

type Row = TicketSaleDraft['lines'][number];
const line = (ticketNumber = '', extra: Partial<Row> = {}): Row => ({
  passenger: '',
  category: 'adult',
  issuer: '',
  carrier: 'BG',
  ticketNumber,
  cost: '',
  sell: '',
  supplierTax: '',
  ...extra,
});
const issuer = (ticket: string, carrier: string) =>
  ticket.length === 13 ? ticket.slice(0, 3) : carrier;

describe('Ticket serials when increasing a receipt count', () => {
  it.each([
    ['00000008', '00000009', '00000010'],
    ['000000000099', '000000000100', '000000000101'],
    ['0010000000998', '0010000000999', '0010000001000'],
  ])('keeps the width and issuer of %s', (seed, two, three) => {
    const rows = [line(seed), line(), line()];
    const result = fillNewNumbers(rows, 1, issuer);
    expect(result.warning).toBeUndefined();
    expect(result.lines.map((r) => r.ticketNumber)).toEqual([seed, two, three]);
    expect(result.lines[1]?.issuer).toBe(issuer(two, 'BG'));
    expect(result.lines[0]).toBe(rows[0]);
    expect(rows[1]?.ticketNumber).toBe('');
  });

  it('retains a typed override without resequencing prior ticket rows', () => {
    const rows = [line('2320000000001'), line('9990000000031'), line()];
    const result = fillNewNumbers(rows, 2, issuer);
    expect(result.lines[1]).toBe(rows[1]);
    expect(result.lines[2]?.ticketNumber).toBe('2320000000003');
  });

  it('fills up to 250 tickets and keeps existing secondary bookings unchanged', () => {
    const rows = [
      line('2320000000001'),
      line('00000099', { bookingIndex: 1, carrier: 'MH' }),
      ...Array.from({ length: 248 }, () => line()),
    ];
    const result = fillNewNumbers(rows, 2, issuer);
    expect(result.lines[1]).toBe(rows[1]);
    expect(result.lines[249]?.ticketNumber).toBe('2320000000250');
  });

  it.each(['99999999', '999999999999', '2329999999999'])(
    'does not roll %s into new stock',
    (seed) => {
      const result = fillNewNumbers([line(seed), line()], 1, issuer);
      expect(result.lines[1]?.ticketNumber).toBe('');
      expect(result.warning).toBeTruthy();
    },
  );

  it('never assigns a duplicate number, even with a different issuer', () => {
    const result = fillNewNumbers(
      [line('00000001'), line('00000003', { issuer: 'MH' }), line()],
      2,
      issuer,
    );
    expect(result.lines[2]?.ticketNumber).toBe('');
    expect(result.warning).toBeTruthy();
  });

  it('avoids generating across carriers and preserves existing unrelated rows', () => {
    for (const first of [
      line('00000001', { bookingIndex: 1 }),
      line('00000001', { carrier: 'MH' }),
    ]) {
      const result = fillNewNumbers([first, line()], 1, issuer);
      expect(result.lines[1]?.ticketNumber).toBe('');
      expect(result.warning).toBeTruthy();
    }
  });

  it('allows manual correction after serial overflow without changing a previously issued number', () => {
    const original = [line('2329999999998'), line(), line(), line('9990000000001')];
    const result = fillNewNumbers(original, 1, issuer);
    expect(result.lines[1]?.ticketNumber).toBe('2329999999999');
    expect(result.lines[2]?.ticketNumber).toBe('');
    expect(result.lines[3]).toBe(original[3]);
    expect(result.warning).toBeTruthy();
  });

  it('leaves new numbers blank when no valid seed was entered', () => {
    for (const value of ['', 'ABC12345', '000012', '12345678901234']) {
      const result = fillNewNumbers([line(value), line()], 1, issuer);
      expect(result.lines[1]?.ticketNumber).toBe('');
    }
  });
});
