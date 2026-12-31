import { expect, it } from 'vitest';
import { recordChequeSchema, chequeRegisterSchema } from '../src/cheques';
const record = {
  kind: 'payment',
  id: '0192b1a0-0001-7000-8000-000000000001',
  operationId: '0192b1a0-0001-7000-8000-000000000002',
  date: '2026-12-29',
  reference: 'bank-ref',
  reason: 'Bank statement',
};
it('requires posted journal evidence for clearance and rejects client-defined balances', () => {
  expect(recordChequeSchema.safeParse({ ...record, action: 'clear' }).success).toBe(false);
  expect(
    recordChequeSchema.safeParse({ ...record, action: 'clear', journalNumber: 'J-01' }).success,
  ).toBe(true);
  expect(
    recordChequeSchema.safeParse({ ...record, action: 'cancel', journalNumber: 'J-01' }).success,
  ).toBe(false);
  expect(recordChequeSchema.safeParse({ ...record, action: 'bounce', amount: '100' }).success).toBe(
    false,
  );
});
it('preserves forward-compatible and historical register imports', () => {
  const page = { items: [], nextCursor: null };
  expect(chequeRegisterSchema.parse(page)).toEqual(page);
  const summary = { outstanding: 3, overdue: 1, bounced: 2, cancelled: 1, cleared: 5 };
  expect(chequeRegisterSchema.parse({ ...page, summary }).summary).toEqual(summary);
});
