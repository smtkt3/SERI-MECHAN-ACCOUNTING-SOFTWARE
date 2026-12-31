import { describe, expect, it } from 'vitest';
import type { TicketSaleDraft } from '@erp/contracts';
import {
  countRequest,
  priceEveryTicket,
  resizeTicketRows,
  ticketHasDetails,
  ticketLimit,
} from './ticket-count';

type Row = TicketSaleDraft['lines'][number];
const blank = (): Row => ({
  passenger: '',
  category: 'adult',
  issuer: '',
  carrier: '',
  ticketNumber: '',
  cost: '',
  sell: '',
  supplierTax: '',
});

describe('Receipt ticket count', () => {
  it('accepts whole numbers only in the chosen range', () => {
    expect(ticketLimit(false)).toBe(9);
    expect(ticketLimit(true)).toBe(250);
    expect(countRequest('1', false)).toBe(1);
    expect(countRequest('9', false)).toBe(9);
    expect(countRequest('10', false)).toBeUndefined();
    expect(countRequest('10', true)).toBe(10);
    expect(countRequest('250', true)).toBe(250);
    for (const input of ['251', '0', '', '1.5', '-1', '1e2', '+10', '9abc']) {
      expect(countRequest(input, true)).toBeUndefined();
    }
  });

  it('preserves existing rows, creates independent rows and keeps booking 1 as the default', () => {
    const first = { ...blank(), passenger: 'Traveller', carrier: 'BG', cost: '400' };
    const other = { ...blank(), bookingIndex: 1, passenger: 'Traveller', carrier: 'MH' };
    const original = [first, other];
    const rows = resizeTicketRows(original, 250, 'BG', blank);
    expect(rows).toHaveLength(250);
    expect(rows[0]).toBe(first);
    expect(rows[1]).toBe(other);
    expect(rows[2]).not.toBe(rows[3]);
    expect(rows[249]).toEqual({ ...blank(), carrier: 'BG' });
    expect(resizeTicketRows(rows, 1, 'BG', blank)).toEqual([first]);
    expect(original).toEqual([first, other]);
  });

  it('protects all entered details but ignores a default carrier on otherwise blank rows', () => {
    expect(ticketHasDetails({ ...blank(), carrier: 'BG' })).toBe(false);
    const details: Partial<Row>[] = [
      { passenger: 'MR.' },
      { ticketNumber: '12345678' },
      { issuer: '232' },
      { category: 'child' },
      { cost: '90' },
      { sell: '100' },
      { supplierTax: '1' },
      { bookingIndex: 1 },
      { passengerKey: 'individual' },
      { flight: 'BG21' },
    ];
    for (const detail of details) expect(ticketHasDetails({ ...blank(), ...detail })).toBe(true);
  });

  it('applies exact cost, sell, tax and fee to every page without changing passenger details', () => {
    const first = { ...blank(), passenger: 'Traveller', ticketNumber: '00000001' };
    const original = resizeTicketRows([first], 250, 'BG', blank);
    const prices = { sell: '600.0500', cost: '500.0500', supplierTax: '70.0000' };
    const priced = priceEveryTicket(original, prices, '100.0000');
    expect(priced.lines).toHaveLength(250);
    expect(priced.lines[0]).toEqual({ ...first, ...prices });
    expect(priced.lines[249]).toEqual({ ...original[249], ...prices });
    expect(priced.fees.size).toBe(250);
    expect(priced.fees.get(249)).toBe('100.0000');
    expect(priceEveryTicket(priced.lines, prices).fees.size).toBe(0);
    expect(original[0]?.cost).toBe('');
  });
});
