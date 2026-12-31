import { describe, expect, it } from 'vitest';
import type { FlightRow } from '@erp/contracts';
import { age, byCustomer, customerSummary, matchesSearch, sum } from './customer-model';
const base: FlightRow = {
  sale: 'receipt',
  line: 1,
  number: 'TR-1234',
  branch: 'HQ',
  issue: '2026-12-10',
  due: '2026-12-25',
  travel: '2026-12-31',
  source: 'Test',
  sector: 'KUL/DAC',
  airline: 'MH',
  party: 'parent',
  kind: 'direct',
  name: 'Payer',
  phone: '+60123456789',
  staff: 'QA',
  booking: 'FIT',
  ticket: '1234567890123',
  pnr: 'QAY123',
  passenger: 'Child',
  gross: '120.10',
  paid: '100.00',
  applied: '0.00',
  balance: '20.10',
  status: 'floating',
  version: 0,
  history: [],
};
const day = '2026-12-28';
describe('Walk-in customer management', () => {
  it('keeps a shared phone distinct across payers and separates agent travel', () => {
    const index = byCustomer([
      base,
      { ...base, party: 'other' },
      { ...base, kind: 'agent', party: 'agency' },
    ]);
    expect(index.size).toBe(2);
    expect(index.get('parent')).toEqual([base]);
    expect(index.get('agency')).toBeUndefined();
  });
  it('counts group bookings once and adds exact amounts without rounding each passenger', () => {
    const info = customerSummary(
      [base, { ...base, line: 2, gross: '100.20', balance: '0.00' }],
      day,
    );
    expect(info.bookings).toBe(1);
    expect(info.sales).toBe('220.3');
    expect(info.overdue).toBe('20.1');
    expect(info.soon).toBe(true);
    expect(sum(['0.0050', '0.0050'])).toBe('0.01');
  });
  it('distinguishes verified travel, future travel, unverified past departures and credit', () => {
    const past: FlightRow = { ...base, travel: '2026-12-25', status: 'review' };
    const item = customerSummary(
      [past, { ...base, status: 'credit', line: 0, gross: '-50', balance: '-50' }],
      day,
    );
    expect(item.flown).toBe(false);
    expect(item.tickets).toHaveLength(1);
    expect(item.outstanding).toBe('20.1');
    expect(customerSummary([{ ...past, status: 'flown' }], day).flown).toBe(true);
    expect(customerSummary([{ ...past, status: 'flown', balance: '0' }], day).flown).toBe(false);
  });
  it('searches passenger, phone, PNR, receipt and ticket', () => {
    for (const q of ['child', '+60 123-456789', 'qay123', 'TR-1234', '67890123'])
      expect(matchesSearch(q, { ...base, code: 'test' }, [base])).toBe(true);
  });
  it('uses the local reporting date for ageing boundaries', () => {
    expect(
      ['2026-12-29', day, '2026-12-21', '2026-12-20', '2026-11-28', '2026-11-27'].map((d) =>
        age(d, day),
      ),
    ).toEqual(['Upcoming', 'Due today', '1–7 days', '8–30 days', '8–30 days', '31+ days']);
  });
});
