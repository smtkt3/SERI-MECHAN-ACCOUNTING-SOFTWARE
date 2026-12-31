import { describe, expect, it } from 'vitest';
import {
  receiptControlSchema,
  receiptPhone,
  receiptRoute,
  ticketDocumentCreateSchema,
  ticketRefundDraftSchema,
} from '../src/ticketing';

const id = '01937000-0000-7000-8000-000000000001';
const line = {
  passenger: 'Example',
  category: 'adult',
  carrier: 'MH',
  issuer: '232',
  sell: '10',
  cost: '8',
  supplierTax: '0',
};
const sale = {
  kind: 'sale',
  customerId: id,
  branchId: id,
  accountingDate: '2026-12-23',
  businessDate: '2026-12-23',
  travelDate: '2026-12-26',
  settlement: 'supplier_credit',
  currency: 'MYR',
  bookingType: 'FIT',
  sector: 'KUL/DAC/KUL',
  route: 'KUL/DAC/KUL-MH',
  purchaseSource: 'Example',
  pnr: 'abc123',
  customerPhone: '+60123456789',
  secondaryPhone: '+8801712345678',
};
const create = (size: number, patch: Record<string, unknown> = {}) =>
  ticketDocumentCreateSchema.safeParse({
    operationId: id,
    recordReceipt: true,
    draft: {
      ...sale,
      lines: Array.from({ length: size }, (_, i) => ({
        ...line,
        ticketNumber: String(1000000000000 + i),
      })),
      ...patch,
    },
  });

describe('Receipt bookings', () => {
  it('validates both editions, recognizes pasted international numbers and preserves national display', () => {
    expect(receiptPhone('012-345 6789', 'MY')).toMatchObject({
      country: 'MY',
      canonical: '+60123456789',
      valid: true,
    });
    expect(receiptPhone('01712-345678', 'BD')).toMatchObject({
      country: 'BD',
      canonical: '+8801712345678',
      valid: true,
    });
    expect(receiptPhone('+880 1712345678', 'MY').country).toBe('BD');
    expect(receiptPhone('017123456789', 'BD').tooLong).toBe(true);
    expect(receiptPhone('012', 'MY').valid).toBe(false);
    expect(create(1, { secondaryPhone: '+8800000000000' }).success).toBe(false);
  });
  it('rejects invalid PNR, ticket length and one-way extra contacts', () => {
    expect(create(1, { pnr: 'abcdef7' }).success).toBe(false);
    expect(create(1, { lines: [{ ...line, ticketNumber: '12345678901234' }] }).success).toBe(false);
    expect(create(1, { sector: 'KUL/DAC' }).success).toBe(false);
    expect(
      create(1, { sector: 'KUL/DAC', route: 'KUL/DAC-MH', secondaryPhone: undefined }).success,
    ).toBe(true);
    expect(receiptRoute('kul-dac', 'mh')).toMatchObject({
      sector: 'KUL/DAC',
      route: 'KUL/DAC-MH',
      multi: false,
    });
    expect(receiptRoute('kul / dac / sin-MH')).toMatchObject({
      destination: 'DAC',
      multi: true,
      carrier: 'MH',
    });
  });
  it('counts ticket rows across bookings and rejects conflicting passenger copies', () => {
    const booking = {
      sourceId: id,
      purchaseSource: 'Second',
      pnr: 'NEW456',
      sector: 'DAC/KUL',
      travelDate: '2026-12-28',
    };
    const first = Array.from({ length: 4 }, (_, i) => ({
      ...line,
      ticketNumber: String(2321000000000 + i),
      passengerKey: '01937000-0000-7000-8000-00000000000' + String(i),
    }));
    const copies = first.map((person, i) => ({
      ...person,
      bookingIndex: 1,
      ticketNumber: String(2322000000000 + i),
    }));
    const second = (extra: Record<string, unknown>) =>
      create(0, {
        sourceId: id,
        extraBookings: [booking],
        lines: [...first, ...copies.map((p, i) => (i === 0 ? { ...p, ...extra } : p))],
      }).success;
    expect(second({})).toBe(true);
    expect(
      create(0, {
        sourceId: id,
        extraBookings: [booking],
        lines: [
          ...first,
          ...copies,
          { ...line, ticketNumber: '2321000000005', passengerKey: id },
          { ...line, ticketNumber: '2322000000005', bookingIndex: 1, passengerKey: id },
        ],
      }).success,
    ).toBe(false);
    expect(second({ passenger: 'Different traveller' })).toBe(false);
    expect(second({ bookingIndex: 0 })).toBe(false);
    expect(second({ bookingIndex: 2 })).toBe(false);
    expect(create(1, { sourceId: id, extraBookings: [booking] }).success).toBe(false);
  });

  it('enforces FIT at nine and accepts a single large group and high refund line numbers', () => {
    expect(create(9).success).toBe(true);
    expect(create(10).success).toBe(false);
    expect(create(10, { bookingType: undefined }).success).toBe(false);
    expect(create(2, { bookingType: 'GROUP' }).success).toBe(false);
    expect(create(2, { bookingType: 'GROUP', groupName: '  ' }).success).toBe(false);
    expect(create(2, { bookingType: 'FIT', groupName: 'Staff tour' }).success).toBe(false);
    expect(create(250, { bookingType: 'GROUP', groupName: 'Staff tour' }).success).toBe(true);
    expect(create(251, { bookingType: 'GROUP', groupName: 'Staff tour' }).success).toBe(false);
    expect(create(1001, { bookingType: 'GROUP', groupName: 'Staff tour' }).success).toBe(false);
    expect(
      ticketRefundDraftSchema.shape.tickets.safeParse(Array.from({ length: 1001 }, (_, i) => i + 1))
        .success,
    ).toBe(true);
  });
});

describe('combined receipt review', () => {
  const fare = { kind: 'fare', line: 0, sell: '1100.00', cost: '810.00' };
  const payment = {
    kind: 'payment',
    voucherId: id,
    payments: [
      { method: 'cash', accountId: id, amount: '350.00', currency: 'MYR', valueDate: '2026-12-23' },
      {
        method: 'bank',
        accountId: id,
        amount: '700.00',
        currency: 'MYR',
        valueDate: '2026-12-23',
        reference: 'Example',
      },
    ],
  };
  const preview = (change: unknown) =>
    receiptControlSchema.safeParse({
      action: 'preview',
      operationId: id,
      saleId: id,
      expectedVersion: 1,
      reason: 'Correct selling price and bank split',
      change,
    });
  it('validates all changes under one receipt version and keeps single changes compatible', () => {
    expect(preview(fare).success).toBe(true);
    expect(preview({ kind: 'batch', changes: [fare, payment] }).success).toBe(true);
    expect(preview({ kind: 'batch', changes: [fare, { ...payment, voucherId: '' }] }).success).toBe(
      false,
    );
    expect(preview({ kind: 'batch', changes: [{ ...fare, sell: 500 }, payment] }).success).toBe(
      false,
    );
    expect(preview({ kind: 'batch', changes: [fare] }).success).toBe(false);
    expect(
      preview({ kind: 'batch', changes: [fare, { kind: 'batch', changes: [fare, payment] }] })
        .success,
    ).toBe(false);
  });
});
