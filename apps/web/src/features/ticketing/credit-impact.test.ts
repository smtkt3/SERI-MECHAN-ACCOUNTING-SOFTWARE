import { describe, it, expect } from 'vitest';
import type { CreditRegister, TicketDetail } from '@erp/contracts';
import { creditIndex, receiptCredits, receiptPayments, voucherCredits } from './credit-impact';

const detail = {
  document: { id: 'sale', customerId: 'buyer', status: 'posted' },
  draft: { kind: 'sale', branchId: 'hq' },
  paymentHistory: [
    { id: 'one', amount: '1200' },
    { id: 'two', amount: '300' },
  ],
  receiptEdit: {
    payments: [
      { voucherId: 'one', amount: '900', method: 'cash', accountId: 'cash' },
      { voucherId: 'one', amount: '300', method: 'bank', accountId: 'bank' },
      {
        voucherId: 'two',
        amount: '300',
        method: 'cash',
        accountId: 'cash',
        valueDate: '2026-12-28',
      },
    ],
  },
} as TicketDetail;
const base: CreditRegister['events'][number] = {
  id: 'event',
  reason: 'Excess',
  staff: 'Tester',
  journal: 'J1',
  receipt: 'R1',
  requestId: null,
  version: 1,
  canReview: false,
  canExecute: false,
  canWithdraw: false,
  waiting: false,
  partyId: 'buyer',
  branchId: 'hq',
  source: 'sale',
  kind: 'advance',
  amount: '100',
  voucherId: 'two',
  day: '2026-12-28',
  rows: [{ amount: '100', method: 'cash', accountId: 'cash', account: 'Desk', reference: null }],
};
const data: CreditRegister = {
  today: '2026-12-28',
  customerReady: true,
  agentReady: true,
  accounts: [],
  canManage: true,
  canPay: true,
  parties: [{ id: 'buyer', kind: 'direct', name: 'Buyer', code: 'B' }],
  branches: [{ id: 'hq', name: 'HQ' }],
  open: [],
  balances: [
    {
      partyId: 'buyer',
      branchId: 'hq',
      pending: '0',
      available: '100',
      held: '100',
      since: '2026-12-28',
    },
    {
      partyId: 'buyer',
      branchId: 'other',
      pending: '0',
      available: '55',
      held: '55',
      since: '2026-12-28',
    },
  ],
  events: [base, { ...base, source: null, voucherId: null, amount: '55', branchId: 'other' }],
};
describe('Receipt tender, application and credit', () => {
  const lot = { ...base, remaining: '40', voucherNumber: 'RV-2' };
  const payout = {
    ...base,
    id: 'payout',
    requestId: 'req',
    source: null,
    voucherId: null,
    journal: 'J4',
    kind: 'pay' as const,
    amount: '60',
    funding: [{ advanceId: base.id, amount: '60' }],
  };
  it('tracks the reservation once and subtracts the completed payout only', () => {
    const request = { ...payout, id: 'req', kind: 'request' as const, waiting: true };
    const approval = { ...payout, id: 'appr', kind: 'approve' as const };
    const reserved = receiptCredits({ ...data, events: [approval, request, lot] }, detail);
    expect(reserved?.trail).toMatchObject({ paid: '0.0000', reserved: '60.0000' });
    expect(receiptPayments(detail, reserved).net).toBe('1600.0000');
    const settled = { ...data, events: [payout, approval, { ...request, waiting: false }, lot] };
    const impact = receiptCredits(settled, detail);
    expect(receiptPayments(detail, impact)).toMatchObject({
      net: '1540.0000',
      received: '1600.0000',
      applied: '1500.0000',
    });
    expect(voucherCredits(settled, 'two')?.returned).toBe('60.0000');
    expect(voucherCredits(settled, 'one')).toBeUndefined();
    expect(creditIndex(settled).sales.get('sale')?.returned).toBe('60.0000');
    expect(creditIndex(settled).vouchers.get('two')?.returned).toBe('60.0000');
  });
  it('never double counts a recovery as original tender', () => {
    const recovered = {
      ...payout,
      id: 'back',
      kind: 'advance' as const,
      restorePayoutId: 'payout',
    };
    const d = { ...data, events: [recovered, payout, { ...lot, remaining: '100' }] };
    expect(receiptPayments(detail, receiptCredits(d, detail))).toMatchObject({
      net: '1600.0000',
      received: '1600.0000',
    });
    expect(creditIndex(d).vouchers.get('two')?.returned).toBe('0.0000');
  });
  it('splits one payout across original vouchers and rejects foreign evidence', () => {
    const split = {
      ...payout,
      funding: [
        { advanceId: base.id, amount: '20' },
        { advanceId: 'other', amount: '40' },
      ],
    };
    const d = {
      ...data,
      events: [split, { ...lot, id: 'other', voucherId: 'three', source: 'other-sale' }, lot],
    };
    expect(voucherCredits(d, 'two')?.paid).toBe('20.0000');
    expect(voucherCredits(d, 'three')?.paid).toBe('40.0000');
    expect(
      receiptCredits({ ...d, events: [{ ...split, branchId: 'bad' }, lot] }, detail)?.trail?.paid,
    ).toBe('0.0000');
    expect(voucherCredits({ ...d, canManage: false }, 'two')).toBeUndefined();
    expect(
      voucherCredits({ ...d, events: [{ ...split, funding: [], unlinked: true }, lot] }, 'two'),
    ).toMatchObject({ paid: '0.0000', unlinked: true });
  });
  it('attributes the excess exactly once to its original tender', () => {
    const impact = receiptCredits(data, detail);
    expect(impact).toMatchObject({
      available: '100',
      added: '100.0000',
      canReturn: true,
      canApply: false,
    });
    const payments = receiptPayments(detail, impact);
    expect(payments).toMatchObject({
      received: '1600.0000',
      applied: '1500.0000',
      added: '100.0000',
    });
    expect(payments.groups[1]?.lines).toMatchObject([
      { method: 'cash', received: '400.0000', added: '100.0000', applied: '300' },
    ]);
    expect(creditIndex(data).parties.get('buyer')).toBe('155.0000');
  });
  it('preserves the historical split after full return without making it available', () => {
    const impact = receiptCredits({ ...data, balances: [] }, detail);
    expect(impact).toMatchObject({ added: '100.0000', available: '0', canReturn: false });
    expect(receiptPayments(detail, impact).received).toBe('1600.0000');
  });
  it('does not inflate cash receipts when the allocation uses existing credit', () => {
    const applied = {
      ...requiredFixture(data.events[0]),
      kind: 'apply' as const,
      voucherId: null,
      rows: [],
      amount: '40',
    };
    const withUse = {
      ...detail,
      paymentHistory: [
        ...requiredFixture(detail.paymentHistory),
        { id: 'sale', reference: 'Credit applied', date: base.day, amount: '40' },
      ],
    };
    const impact = receiptCredits({ ...data, events: [applied] }, withUse);
    expect(receiptPayments(withUse, impact)).toMatchObject({
      received: '1500.0000',
      applied: '1540.0000',
      added: '0.0000',
    });
  });
  it('does not use the balance from another branch, another buyer or a reviewer-only view', () => {
    expect(receiptCredits({ ...data, canManage: false }, detail)).toBeUndefined();
    expect(
      receiptCredits(
        { ...data, balances: data.balances.slice(1), events: data.events.slice(1) },
        detail,
      ),
    ).toBeUndefined();
    expect(
      receiptCredits(data, { ...detail, document: { ...detail.document, customerId: 'other' } }),
    ).toBeUndefined();
  });
  it('keeps a different receiving account separate even with the same method and date', () => {
    const other = {
      ...requiredFixture(data.events[0]),
      rows: [{ ...requiredFixture(requiredFixture(data.events[0]).rows[0]), accountId: 'second' }],
    };
    const impact = receiptCredits({ ...data, events: [other] }, detail);
    const lines = receiptPayments(detail, impact).groups[1]?.lines;
    expect(lines).toHaveLength(2);
    expect(lines?.[1]).toMatchObject({ applied: '0', received: '100', accountId: 'second' });
  });
});
function requiredFixture<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Missing required fixture');
  return value;
}
