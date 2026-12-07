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

export const recordChequeSchema = z.discriminatedUnion('kind', [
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
});
export type ChequeRecord = z.infer<typeof chequeRecordSchema>;

export const chequeRegisterSchema = z.object({
  items: z.array(chequeRecordSchema),
  nextCursor: z.uuid().nullable(),
});
export type ChequeRegister = z.infer<typeof chequeRegisterSchema>;
