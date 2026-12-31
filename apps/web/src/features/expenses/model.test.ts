import { describe, it, expect } from 'vitest';
import { expenseRuleSchema, type ExpenseItem } from '@erp/contracts';
import {
  defaults,
  periodMatches,
  restoreFilters,
  stateMatches,
  paymentReady,
  progressFor,
  canChangeBill,
} from './register-model';
import {
  preview,
  fundingMatches,
  matchingBill,
  paymentStatus,
  newRule,
  forecasts,
  available,
  remaining,
  status,
  insights,
} from './model';
const id = '01937000-0000-7000-8000-000000000001';
const rule = {
  ...newRule('2026-12-31', id),
  accountId: id,
  name: 'Rent',
  category: 'Office',
  vendor: 'Test',
  amount: '100.25',
};
const item: ExpenseItem = {
  id,
  planId: id,
  sequence: 1,
  version: 1,
  due: rule.start,
  original: rule.start,
  rule,
  amount: '100.25',
  paid: '0',
  reserved: '0',
  confirmed: true,
  status: 'open',
  reference: '',
  payments: [],
};
describe('company commitments', () => {
  it('checks the payee, account and unreserved balance before warning on standalone payments', () => {
    const line = { accountId: id, payee: '  TEST ', amount: '75.2500' };
    const lines = [line];
    const open = { ...item, paid: '20.00', reserved: '5.00' };
    expect(matchingBill([open], lines, '2026-12-28')).toBe(open);
    expect(matchingBill([{ ...open, status: 'cancelled' }], lines, item.due)).toBeUndefined();
    expect(matchingBill([{ ...open, confirmed: false }], lines, item.due)).toBeUndefined();
    expect(matchingBill([open], [{ ...line, payee: 'Another' }], item.due)).toBeUndefined();
    expect(matchingBill([open], [{ ...line, accountId: 'other' }], item.due)).toBeUndefined();
    const settled = { ...item, paid: item.amount, status: 'settled' as const };
    expect(matchingBill([settled], [{ ...line, amount: item.amount }], item.due)).toBe(settled);
  });
  it('restores valid choices and gives calendar or dashboard links priority', () => {
    const today = item.due;
    const saved = { ...defaults(today), type: 'variable', month: '2026-11', schedules: true };
    expect(restoreFilters(today, saved, null, null)).toEqual(saved);
    expect(restoreFilters(today, { ...saved, month: '2026-13' }, null, null)).toEqual(
      defaults(today),
    );
    expect(restoreFilters(today, saved, 'Overdue', null)).toMatchObject({
      type: 'all',
      schedules: false,
      period: 'all',
      state: 'overdue',
    });
    expect(restoreFilters(today, saved, null, 'once').type).toBe('once');
    const week = periodMatches(restoreFilters(today, saved, 'Next 7 days', null), today);
    expect(week({ ...item, due: '2027-01-07' })).toBe(true);
    expect(week({ ...item, due: '2027-01-08' })).toBe(false);
    expect(week({ ...item, due: '2026-12-30' })).toBe(false);
  });
  it('distinguishes paid, outstanding and pending amounts on the same bill', () => {
    const part = { ...item, paid: '50', reserved: '50.25' };
    for (const filter of ['payments', 'outstanding', 'pending', 'partial', 'overdue'] as const) {
      expect(stateMatches(part, filter, '2027-01-01')).toBe(true);
    }
    expect(stateMatches(part, 'paid', item.due)).toBe(false);
    expect(paymentReady(part)).toBe(false);
    expect(canChangeBill(part)).toBe(false);
    expect(paymentReady({ ...part, reserved: '0' })).toBe(true);
    expect(paymentReady({ ...item, confirmed: false })).toBe(false);
    expect(stateMatches({ ...item, paid: item.amount }, 'paid', item.due)).toBe(true);
    expect(stateMatches({ ...item, status: 'paused' }, 'all', item.due)).toBe(false);
    expect(stateMatches({ ...item, status: 'paused' }, 'history', item.due)).toBe(true);
  });
  it('shows prior and fully paid instalments without treating drafts as payments', () => {
    expect(
      progressFor({ ...rule, kind: 'instalment', count: 12, paidBefore: 2 }, [
        { ...item, paid: item.amount },
        { ...item, paid: '1' },
        { ...item, reserved: item.amount },
        { ...item, status: 'skipped' },
      ]),
    ).toEqual({ done: 3, total: 12 });
  });
  it('counts folded instalments only after the early payoff has posted', () => {
    const plan = { ...rule, kind: 'instalment' as const, count: 3 };
    const first = { ...item, amount: '320.5000', paid: '320.5000' };
    const merged = { ...item, sequence: 2, amount: '641.0000' };
    const folded = { ...item, sequence: 3, amount: '320.5000', status: 'settled' as const };
    for (const pending of [
      merged,
      { ...merged, reserved: merged.amount },
      { ...merged, paid: '500' },
    ]) {
      expect(progressFor(plan, [first, pending, folded])).toEqual({ done: 1, total: 3 });
    }
    const posted = { ...merged, paid: merged.amount };
    expect(progressFor(plan, [first, posted, folded])).toEqual({ done: 3, total: 3 });
    expect(progressFor(plan, [first, posted, { ...folded, status: 'skipped' }])).toEqual({
      done: 2,
      total: 3,
    });
    expect(progressFor(plan, [folded])).toEqual({ done: 0, total: 3 });
    expect(progressFor({ ...plan, paidBefore: 1 }, [posted, folded])).toEqual({
      done: 3,
      total: 3,
    });
  });
  it('preserves the original month end across leap years, limits and one-time costs', () => {
    const jan = { ...rule, start: '2028-01-31' };
    expect(preview(jan)).toEqual({
      dates: ['2028-01-31', '2028-02-29', '2028-03-31'],
      monthly: 1,
      annual: 12,
    });
    expect(preview({ ...jan, kind: 'instalment', paidBefore: 1, count: 3 }).dates).toEqual([
      '2028-02-29',
      '2028-03-31',
    ]);
    expect(preview({ ...jan, end: '2028-02-28' }).dates).toEqual(['2028-01-31']);
    expect(preview({ ...jan, kind: 'once' }).annual).toBe(1);
    expect(preview({ ...jan, frequency: 'day' }).annual).toBe(366);
    expect(preview({ ...jan, interval: NaN }).dates).toEqual([]);
  });
  it('separates pending, cleared, and overdue in a ninety-day forecast', () => {
    expect(paymentStatus({ ...item, reserved: item.amount }, item.due)).toBe('Payment pending');
    expect(paymentStatus({ ...item, paid: '10' }, '2027-01-01')).toBe('Partial · overdue');
    expect(forecasts([item, { ...item, due: '2027-04-01' }], item.due)['Next 90 days']).toEqual([
      item,
    ]);
  });
  it('checks compatible payment defaults and optional one-time payees', () => {
    expect(fundingMatches('cash_in_hand', 'Bank')).toBe(false);
    expect(fundingMatches('bank_account', 'Cash')).toBe(false);
    expect(fundingMatches('bank_account', 'Bank')).toBe(true);
    expect(expenseRuleSchema.safeParse({ ...rule, vendor: '', kind: 'once' }).success).toBe(true);
    expect(expenseRuleSchema.safeParse({ ...rule, vendor: '' }).success).toBe(false);
  });
  it('keeps draft reservations out of settled money', () => {
    const part = { ...item, paid: '50', reserved: '50.25' };
    expect(available(part).toFixed()).toBe('0');
    expect(remaining(part).toFixed()).toBe('50.25');
    expect(status(part, rule.start)).toBe('partial');
  });
  it('separates paid, skipped, overdue and upcoming across years', () => {
    const v = forecasts(
      [
        item,
        { ...item, status: 'skipped' },
        { ...item, paid: '100.25' },
        { ...item, due: '2027-01-06' },
      ],
      '2027-01-01',
    );
    expect(v.Overdue).toEqual([item]);
    expect(v['Next 7 days']).toHaveLength(1);
  });
  it('checks exact branch shares and instalment boundaries', () => {
    const a = [
      { branchId: id, percent: '33.33' },
      { branchId: '01937000-0000-7000-8000-000000000002', percent: '66.67' },
    ];
    expect(expenseRuleSchema.safeParse({ ...rule, allocation: a }).success).toBe(true);
    expect(expenseRuleSchema.safeParse({ ...rule, allocation: a.slice(1) }).success).toBe(false);
    expect(
      expenseRuleSchema.safeParse({ ...rule, kind: 'instalment', count: 2, paidBefore: 2 }).success,
    ).toBe(false);
  });
  it('only alerts for the genuine last unpaid instalment', () => {
    const first = { ...item, rule: { ...rule, kind: 'instalment' as const, count: 12 } };
    expect(insights([first], rule.start)).toEqual([]);
    expect(insights([{ ...first, sequence: 12 }], rule.start)).toHaveLength(1);
    expect(insights([{ ...first, sequence: 12, paid: rule.amount }], rule.start)).toEqual([]);
  });
  it('ignores unconfirmed bills in price alerts', () => {
    const high = { ...item, amount: '150' };
    expect(insights([item, item, item, high], rule.start)).toHaveLength(1);
    expect(insights([item, item, item, { ...high, confirmed: false }], rule.start)).toHaveLength(0);
  });
});
