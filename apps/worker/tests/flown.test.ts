import { describe, it, expect } from 'vitest';
import { allocateFlight } from '../mail/flown.mjs';
import { flightCommand } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
type Batch = Parameters<typeof allocateFlight>[0];
type Receipt = Batch['sales'][number];
const day = '2026-12-26';
const t = {
  line: 1,
  passenger: 'Traveller',
  ticket: '0123456789101',
  travel: '2026-12-25',
  pnr: 'SAM123',
  source: 'First',
  sector: 'KUL/DAC',
  airline: 'BG',
  history: [],
  gross: '1000',
  refunded: '0',
};
const sale: Receipt = {
  sale: '01937000-0000-7000-8000-000000000001',
  number: 'TEST',
  issue: '2026-12-22',
  due: '2026-12-31',
  branch: 'Test',
  staff: 'Test',
  booking: 'FIT',
  phone: '',
  name: 'Buyer',
  party: 'A',
  kind: 'agent',
  balance: '250',
  paid: '2250',
  supplier: null,
  lines: [
    t,
    { ...t, line: 2, gross: '900', source: 'Second', travel: '2027-01-05' },
    { ...t, line: 3, gross: '600' },
  ],
};
function run(changes: Partial<Receipt> = {}, currency = 'MYR') {
  const s = { ...sale, ...changes };
  return allocateFlight(
    { sales: [s], currency, canVerify: false, ledger: s.balance, outstanding: s.balance },
    day,
  ).rows;
}
describe('Flown Statement', () => {
  it.each(['MYR', 'BDT'])(
    'uses a single receipt allocation and scheduled dates in %s',
    (currency) => {
      const r = run({}, currency);
      expect(r.map((x) => x.balance)).toEqual(['100.0000', '90.0000', '60.0000']);
      expect(r.map((x) => x.status)).toEqual(['review', 'floating', 'review']);
      expect(r[1]?.source).toBe('Second');
      expect(r[0]?.funded).toBeUndefined();
    },
  );
  it('applies credits to the affected ticket and caps funding at the amount due', () => {
    const r = run({
      lines: [t, { ...t, line: 2, gross: '600', refunded: '600' }],
      paid: '250',
      balance: '750',
      supplier: '1300',
    });
    expect(r[1]).toMatchObject({
      status: 'refunded',
      paid: '0.0000',
      applied: '600.0000',
      balance: '0.0000',
    });
    expect(r[0]).toMatchObject({ funded: '750.0000', paid: '250.0000' });
  });
  it('handles retained fees and a partial payout once', () => {
    const r = run({
      lines: [t, { ...t, line: 2, gross: '600', refunded: '400' }],
      paid: '1350',
      balance: '0',
    });
    expect(r[1]).toMatchObject({ applied: '250.0000', paid: '350.0000', balance: '0.0000' });
  });
  it('requires fresh evidence after reissue and preserves correction history', () => {
    const event = {
      at: day,
      state: 'flown' as const,
      ticket: t.ticket,
      travel: t.travel,
      by: 'Tester',
      reason: 'Manifest checked',
    };
    const single = (changes: Partial<Receipt['lines'][number]>) =>
      run({ lines: [{ ...t, history: [event], ...changes }], paid: '0', balance: '1000' })[0];
    expect(single({})?.status).toBe('flown');
    expect(single({ ticket: '9999999999999' })?.status).toBe('review');
    expect(single({ travel: '2027-01-01' })?.status).toBe('floating');
    expect(single({ history: [{ ...event, state: 'no-show' }, event] })?.status).toBe('no-show');
    expect(single({ history: [{ ...event, state: 'unverified' }, event] })?.status).toBe('review');
  });
  it('retains sub-cent residuals on large groups and signed customer credits', () => {
    const group = run({
      lines: Array.from({ length: 151 }, (_, i) => ({ ...t, line: i + 1, gross: '1' })),
      balance: '0.0101',
      paid: '150.9899',
    });
    expect(group.reduce((sum, r) => sum.plus(dec(r.balance)), dec('0')).toFixed(4)).toBe('0.0101');
    expect(run({ lines: [], paid: '0', balance: '-45' })[0]).toMatchObject({
      status: 'credit',
      balance: '-45',
    });
  });
  it('rejects role or branch injection in a report command', () => {
    expect(
      flightCommand.safeParse({ action: 'flight', asOf: day, branch: sale.sale, admin: true })
        .success,
    ).toBe(false);
  });
});
