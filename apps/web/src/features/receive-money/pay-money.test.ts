import { describe, expect, it } from 'vitest';
import { supplierPaymentDraftSchema } from '@erp/contracts';
import { distributeReceipt } from './amounts';

describe('Payment Voucher', () => {
  const cash = '019b4a00-0faa-7000-8000-000000000001';
  const bank = '019b4a00-0faa-7000-8000-000000000002';
  const day = '2026-12-28';
  it.each(['MYR', 'BDT'])('accepts a single supplier settlement split in %s', (currency) => {
    const part = { currency, valueDate: day, reference: 'Demo' };
    const draft = {
      kind: 'supplier_payment',
      supplierId: '019b4a00-0faa-7000-8000-000000000003',
      currency,
      businessDate: day,
      accountingDate: day,
      payments: [
        { ...part, accountId: cash, amount: '150.25', method: 'cash' },
        { ...part, accountId: bank, amount: '649.75', method: 'bank' },
      ],
      allocations: [{ itemId: '019b4a00-0faa-7000-8000-000000000004', amount: '800' }],
    };
    const parsed = supplierPaymentDraftSchema.parse(draft);
    expect(parsed.payments.map((p) => p.amount)).toEqual(['150.2500', '649.7500']);
    expect(parsed.allocations[0]?.amount).toBe('800.0000');
    const [a, b] = draft.payments;
    for (const payments of [
      [a, { ...b, accountId: cash.toUpperCase() }],
      [a, { ...b, reference: ' ' }],
      [a, { ...b, amount: '0' }],
    ]) {
      expect(supplierPaymentDraftSchema.safeParse({ ...draft, payments }).success).toBe(false);
    }
  });
  it('calculates the exact first funding portion and rejects repeated accounts', () => {
    const split = [{ accountId: bank, amount: '649.75' }];
    expect(distributeReceipt('800', cash, split, true).first).toBe('150.25');
    expect(distributeReceipt('800', bank, split, true).issue).toMatch(/funding account/);
    expect(distributeReceipt('649.75', cash, split, true).parts).toBeUndefined();
  });
});
