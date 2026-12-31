import { describe, it, expect } from 'vitest';
import {
  type Bill,
  compareStatement,
  statementRows,
  plans,
  performance,
  voucherHref,
} from './supplier-model';
const a: Bill = {
  id: 'a',
  doc: 'sale1',
  ref: 'TR1',
  sourceId: 'src',
  source: 'One',
  day: '2026-12-01',
  due: '2026-12-31',
  cost: '100',
  remaining: '0',
  paid: '80',
  tickets: [
    { number: '0012', kind: 'Ticket', cost: '90', sell: '120', commission: '5' },
    { number: 'B22', kind: 'Baggage', cost: '10', sell: '20', commission: null },
  ],
  movements: [
    {
      id: 'm',
      doc: 'v1',
      ref: 'SP1',
      kind: 'Payment',
      day: '2026-12-15',
      amount: '80',
      pending: '0',
      actor: 'A',
      detail: 'posted',
    },
    {
      id: 'r1',
      doc: 'sale1',
      ref: 'RF1',
      kind: 'Refund',
      day: '2026-12-16',
      amount: '20',
      pending: '3',
      actor: 'A',
      detail: 'credit',
    },
  ],
};
const b: Bill = {
  ...a,
  id: 'b',
  ref: 'TR2',
  doc: 'sale2',
  source: 'Two',
  sourceId: 'src2',
  tickets: [{ number: '0013', kind: 'Ticket', cost: '100', sell: '105', commission: null }],
  paid: '60',
  remaining: '40',
  movements: [
    {
      id: 'm2',
      doc: 'v1',
      ref: 'SP1',
      kind: 'Payment',
      day: '2026-12-15',
      amount: '60',
      pending: '0',
      actor: 'A',
      detail: 'posted',
    },
  ],
};
describe('Supplier Management', () => {
  it('keeps included fees and commission out of the margin calculation twice', () => {
    expect(performance([a, b])).toMatchObject({
      count: 2,
      average: '95.00',
      margin: '45',
      paid: '140',
      cost: '200',
      commission: '5',
      priced: 1,
      punctual: '100.00%',
      refunds: '50.00%',
      pending: '3',
    });
  });
  it('handles year boundaries, today and credits without selecting a settled bill', () => {
    const bills = [
      a,
      b,
      { ...b, due: '2027-01-01', id: 'c' },
      { ...b, due: '2027-01-07', id: 'd' },
      { ...b, due: '2026-12-28', id: 'e' },
      { ...b, remaining: '-90', id: 'f' },
    ];
    const due = (key: string) => plans(bills, '2026-12-31', key).map((row) => row.id);
    expect(due('Overdue')).toEqual(['e']);
    expect(due('Today')).toEqual(['b']);
    expect(due('Tomorrow')).toEqual(['c']);
    expect(due('Next 7 days')).toEqual(['b', 'c']);
    expect(due('Next 15 days')).toEqual(['b', 'c', 'd']);
    const u = new URL(voucherHref('https://local.test', { id: 'party', code: 'T&Z' }, [b]));
    expect(u.searchParams.getAll('bill')).toEqual(['b']);
    expect(u.searchParams.has('amount')).toBe(false);
    expect(u.searchParams.get('supplierCode')).toBe('T&Z');
  });
  it.each(['MYR', 'BDT'])(
    'checks all lines and groups one voucher across two bills in %s',
    (ccy) => {
      const ledger = statementRows([a, b], '', '2026-12-31');
      const header = ['Type', 'Reference', 'Amount', 'Currency'];
      const rows = [
        header,
        ['Ticket', '0012', '90.00', ccy],
        ['Payment', 'SP1', '140'],
        ['Ancillary', 'B22', '10.01'],
        ['Refund', 'RF1', '20'],
        ['Refund', 'RF1', '20'],
        ['Payment', 'ZZZ', '40'],
      ];
      const tests = compareStatement(rows, ledger, ccy);
      expect(tests.filter((r) => r.status === 'Matched')).toHaveLength(2);
      expect(tests.find((r) => r.ref === 'B22')).toMatchObject({
        difference: '0.01',
        status: 'Amount mismatch',
      });
      expect(tests.find((r) => r.ref === 'RF1')?.status).toBe('Duplicate');
      expect(tests.find((r) => r.ref === '0013')?.status).toBe('Missing on statement');
      expect(tests.find((r) => r.ref === 'ZZZ')?.status).toBe('Missing in books');
      expect(statementRows([a, b], '2026-12-15', '2026-12-15')).toEqual([
        { kind: 'Payment', ref: 'SP1', amount: '140' },
      ]);
      expect(() => compareStatement([header, ['Payment', 'SP1', '1', 'USD']], ledger, ccy)).toThrow(
        /Currency/,
      );
      expect(() => compareStatement([header, ['Payment', 'SP1', '1e3']], ledger, ccy)).toThrow(
        /row 2/,
      );
    },
  );
});
