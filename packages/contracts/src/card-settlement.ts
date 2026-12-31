import { z } from 'zod';

const id = z.uuid();
const day = z.iso.date().refine((v) => !v.startsWith('0000'));
const amount = z
  .string()
  .regex(
    /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2}0{0,2})?$/,
    'Enter a non-negative charge to the nearest cent.',
  );
const percentage = z
  .string()
  .regex(/^(?:0|[1-9]\d?)(?:\.\d{1,4})?$/, 'Enter a percentage below 100.');
export const cardCaptureSchema = z.strictObject({
  expectedDate: day,
  fee: amount,
  feeRate: percentage.optional(),
  brand: z.enum(['visa', 'mastercard', 'amex', 'other']).optional(),
});
export type CardCapture = z.output<typeof cardCaptureSchema>;
const reference = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !/(?:\d[ -]?){13,19}/.test(s), 'Use a payout reference, never a card number.');
const reason = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !/(?:\d[ -]?){13,19}/.test(s), 'Do not enter a card number.');
const operation = { operationId: id };
const evidence = { ...operation, date: day, reference, backdateReason: reason(10, 300).optional() };
export const cardActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...operation,
    action: z.literal('configure'),
    bankId: id,
    clearingId: id,
    expenseId: id,
    enabled: z.boolean(),
    feeRate: percentage,
    delayDays: z.number().int().min(0).max(365),
    version: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ...operation,
    action: z.literal('reschedule'),
    id,
    expectedDate: day,
    reason: reason(3, 240),
  }),
  z.strictObject({
    ...evidence,
    action: z.literal('settle'),
    statementAmount: amount.refine(
      (v) => /[1-9]/.test(v),
      'Enter the positive bank statement amount.',
    ),
    bankId: id,
    lines: z
      .array(z.strictObject({ id, fee: amount }))
      .min(1)
      .max(100),
  }),
  z.strictObject({
    ...evidence,
    action: z.literal('exception'),
    kind: z.enum(['dispute', 'release', 'chargeback', 'recovery']),
    captureId: id,
    reason: reason(10, 240),
  }),
]);
export type CardAction = z.output<typeof cardActionSchema>;
export interface CardBank {
  bankId: string;
  bank: string;
  clearingId: string;
  expenseId: string;
  enabled: boolean;
  feeRate: string;
  delayDays: number;
  version: number;
  expense: string;
  clearing: string;
}
export interface CardOptions {
  banks: CardBank[];
  accounts?: { id: string; label: string; type: 'asset' | 'expense' }[];
}
export interface CardItem {
  id: string;
  saleId: string;
  receipt: string;
  voucherId: string;
  bankId: string;
  bank: string;
  branchId: string | null;
  branch?: string | null;
  reference: string;
  capturedOn: string;
  expectedDate: string;
  amount: string;
  fee: string;
  net: string;
  brand?: string | null;
  entryDate: string;
  payoutId: string | null;
  paidOn: string | null;
  depositReference: string | null;
  journalId: string | null;
  status: 'pending' | 'settled' | 'dispute' | 'chargeback';
  history: {
    kind: string;
    date: string;
    reference: string | null;
    reason: string;
    journalId: string | null;
  }[];
}
export interface CardRegister {
  today: string;
  items: CardItem[];
}
