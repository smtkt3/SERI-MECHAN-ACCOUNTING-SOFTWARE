import { it, expect } from 'vitest';
import { cardCaptureSchema } from '@erp/contracts';
import {
  type Tender,
  refreshCard,
  cardIssue,
  dueDay,
  estimatedFee,
  netDeposit,
} from './card-values';
const bank: Tender = {
  accountId: 'bank',
  method: 'bank',
  valueDate: '2026-12-28',
  reference: 'TERM-01',
  currency: 'MYR',
  amount: '1000',
  card: { expectedDate: '2027-01-02', feeRate: '2', fee: '20.00' },
};
it('keeps future settlement separate from the date a card was captured', () => {
  expect(cardIssue(bank)).toBeUndefined();
  expect(dueDay(bank.valueDate, 5)).toBe('2027-01-02');
  expect(cardIssue({ ...bank, card: { expectedDate: '2026-12-20', fee: '1' } })?.field).toBe(
    'card.expectedDate',
  );
  expect(refreshCard(bank, { method: 'cash' }).card).toBeUndefined();
  expect(refreshCard(bank, { accountId: 'other' }).card).toBeUndefined();
});
it('rejects card numbers and unexpected personal information', () => {
  expect(cardIssue({ ...bank, reference: '4111 1111 1111 1111' })?.field).toBe('reference');
  expect(cardCaptureSchema.safeParse({ ...bank.card, cvv: '000' }).success).toBe(false);
});

it('estimates charges only on the card part with exact rounding', () => {
  expect(estimatedFee('1000.00', '2')).toBe('20.00');
  expect(estimatedFee('0.25', '2')).toBe('0.01');
  expect(estimatedFee('100', '1.305')).toBe('1.31');
  expect(estimatedFee('100', '100')).toBe('');
  expect(netDeposit('1000', '20.00')).toBe('980.00');
  expect(netDeposit('1000', '0')).toBe('1000.00');
  for (const f of ['-2', '1000', '20.001', '1001']) expect(netDeposit('1000', f)).toBe('');
});
it('preserves fixed charges and recalculates percentages', () => {
  expect(refreshCard(bank, { amount: '500' }).card?.fee).toBe('10.00');
  const fixed = { ...bank, card: { expectedDate: '2027-01-02', fee: '9.50' } };
  expect(refreshCard(fixed, { amount: '500' }).card?.fee).toBe('9.50');
  expect(cardIssue({ ...fixed, amount: '9.50' })?.field).toBe('card.fee');
});
