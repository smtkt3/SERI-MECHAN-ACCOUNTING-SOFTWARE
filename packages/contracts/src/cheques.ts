import { z } from 'zod';
import { CurrencyCodeSchema, NonNegativeMonetaryAmountStringSchema } from './money';

export const chequeKindSchema = z.enum(['deposit', 'payment', 'receive']);
export type ChequeKind = z.infer<typeof chequeKindSchema>;

const day = z.iso.date().refine((date) => !date.startsWith('0000-'));
const accountId = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const amount = NonNegativeMonetaryAmountStringSchema.refine((value) => /[1-9]/.test(value));
const common = {
  entryDate: day,
  financialYearId: z.uuid(),
  operationId: z.uuid(),
  note: z.string().trim().max(500),
};
const instrument = {
  chequeNumber: text(40),
  chequeDate: day,
  cashCheque: z.boolean(),
  creditAccountId: accountId,
  amount,
};

const newChequeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    ...instrument,
    kind: z.literal('receive'),
    bankName: text(120),
  }),
  z.strictObject({
    ...common,
    ...instrument,
    kind: z.literal('payment'),
    voucherReference: z.string().trim().max(64),
    debitAccountId: accountId,
  }),
  z.strictObject({
    ...common,
    kind: z.literal('deposit'),
    receivedChequeId: z.uuid(),
    debitAccountId: accountId,
  }),
]);
const action = z.enum(['clear', 'bounce', 'cancel']);
export const chequeEventSchema = z
  .strictObject({
    action,
    kind: chequeKindSchema,
    id: z.uuid(),
    operationId: z.uuid(),
    date: day,
    reference: text(100),
    reason: text(240).min(3),
    journalNumber: text(120).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'clear' && !v.journalNumber)
      ctx.addIssue({
        code: 'custom',
        path: ['journalNumber'],
        message: 'Enter the posted journal number.',
      });
    if (v.action === 'cancel' && v.journalNumber)
      ctx.addIssue({
        code: 'custom',
        path: ['journalNumber'],
        message: 'Only unposted cheques can be cancelled.',
      });
  });
export const recordChequeSchema = z.union([newChequeSchema, chequeEventSchema]);
export type RecordCheque = z.infer<typeof recordChequeSchema>;

export const chequeRegisterQuerySchema = z
  .strictObject({
    kind: chequeKindSchema,
    from: day.optional(),
    to: day.optional(),
    search: z.string().trim().max(120).optional(),
    cursor: z.uuid().optional(),
    eligible: z.literal(true).optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, 'Choose a valid date range.')
  .refine(({ kind, eligible }) => !eligible || kind === 'receive');
export type ChequeRegisterQuery = z.infer<typeof chequeRegisterQuerySchema>;

export const chequeRecordSchema = z.object({
  id: z.uuid(),
  kind: chequeKindSchema,
  entryDate: day,
  financialYearId: z.uuid(),
  financialYearCode: z.string(),
  chequeNumber: z.string(),
  chequeDate: day,
  currency: CurrencyCodeSchema,
  amount,
  bankName: z.string(),
  cashCheque: z.boolean(),
  creditAccountId: accountId,
  creditAccountName: z.string(),
  debitAccountId: accountId.nullable(),
  debitAccountName: z.string().nullable(),
  receivedChequeId: z.uuid().nullable(),
  voucherReference: z.string(),
  note: z.string(),
  deposited: z.boolean(),
  status: z
    .enum(['awaiting_deposit', 'deposited', 'issued', 'cleared', 'bounced', 'cancelled'])
    .optional(),
  journalId: z.uuid().nullable().optional(),
  events: z
    .array(
      z.object({
        action,
        date: day,
        reference: z.string(),
        reason: z.string(),
        journalId: z.uuid().nullable(),
      }),
    )
    .optional(),
});
export type ChequeRecord = z.infer<typeof chequeRecordSchema>;

export const chequeRegisterSchema = z.object({
  items: z.array(chequeRecordSchema),
  summary: z
    .object({
      outstanding: z.int().nonnegative(),
      overdue: z.int().nonnegative(),
      cleared: z.int().nonnegative(),
      bounced: z.int().nonnegative(),
      cancelled: z.int().nonnegative(),
    })
    .optional(),
  nextCursor: z.uuid().nullable(),
});
export type ChequeRegister = z.infer<typeof chequeRegisterSchema>;
