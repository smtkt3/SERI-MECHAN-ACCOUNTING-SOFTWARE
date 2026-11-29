import {
  convertAmountWithExchangeRate,
  formatFixedDecimal,
  parseFinancialDecimal,
} from '@erp/financial-math';
import { z } from 'zod';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const reference = z.string().trim().min(1).max(128);
const label = z.string().trim().min(1).max(500);
const identifier = z.string().regex(/^[a-z][a-z0-9_]{1,47}$/);
const date = z.iso.date().refine((value) => !value.startsWith('0000-'));
const currency = z.string().regex(/^[A-Z]{3}$/);
const classification = z.enum(['asset', 'liability', 'equity', 'income', 'expense']);
const amount = z
  .string()
  .refine((value) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/.test(value))
  .refine((value) => /[1-9]/.test(value))
  .transform((value) => formatFixedDecimal(parseFinancialDecimal(value), 4));

const line = z.strictObject({
  direction: z.enum(['debit', 'credit']),
  currency,
  amount,
  classification,
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('account'), accountId: uuid }),
    z.strictObject({ kind: z.literal('posting'), eventCode: identifier, mappingRole: identifier }),
    z.strictObject({
      kind: z.literal('control'),
      purpose: identifier,
      scopeQualifier: z
        .string()
        .regex(/^[a-z0-9:-]{1,64}$/)
        .default('default'),
    }),
  ]),
  branchId: uuid.optional(),
  departmentId: uuid.optional(),
  costCentreId: uuid.optional(),
  profitCentreId: uuid.optional(),
  salesChannelId: uuid.optional(),
  productLineId: uuid.optional(),
  projectId: uuid.optional(),
  subledger: z.strictObject({ type: identifier, id: reference }).optional(),
  sourceLineId: reference.optional(),
  description: label.optional(),
});

const common = {
  sourceModule: identifier,
  sourceDocumentType: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  sourceDocumentId: reference,
  sourceEventId: reference,
  sourceEventVersion: z.number().int().min(1).max(2147483647),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/),
  approvalId: uuid,
  businessDate: date,
  accountingDate: date,
  description: label,
  backdateReason: z.string().trim().min(10).max(500).optional(),
  branchId: uuid.optional(),
  causationId: reference.optional(),
};

export const postingCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('post'), lines: z.array(line).min(2).max(250) }),
  z.strictObject({
    ...common,
    kind: z.literal('reverse'),
    reversesId: uuid,
    reason: z.string().trim().min(10).max(500),
  }),
]);

export type PostingCommand = z.output<typeof postingCommandSchema>;
export type PostingCommandInput = z.input<typeof postingCommandSchema>;

export interface JournalPostingReceipt {
  readonly journalId: string;
  readonly journalNumber: string;
  readonly baseCurrency: string;
  readonly baseMinorUnits: number;
  readonly roundingMode: 'half_up' | 'half_even';
  readonly replayed: boolean;
  readonly lines: readonly {
    readonly direction: 'debit' | 'credit';
    readonly currency: string;
    readonly amount: string;
    readonly appliedRate: string;
    readonly baseDebit: string;
    readonly baseCredit: string;
  }[];
}

export class PostingIntegrityError extends Error {
  constructor() {
    super('The journal effects failed exact independent verification.');
    this.name = 'PostingIntegrityError';
  }
}

/** Recalculate effects independently before the database transaction can commit. */
export function verifyJournalEffects(
  command: PostingCommand,
  receipt: JournalPostingReceipt,
): void {
  if (
    receipt.lines.length < 2 ||
    (command.kind === 'post' && receipt.lines.length !== command.lines.length)
  ) {
    throw new PostingIntegrityError();
  }
  let debit = parseFinancialDecimal('0');
  let credit = parseFinancialDecimal('0');
  for (const [index, line] of receipt.lines.entries()) {
    const input = command.kind === 'post' ? command.lines[index] : undefined;
    const transactionAmount = parseFinancialDecimal(line.amount);
    if (
      !transactionAmount.isPositive() ||
      transactionAmount.isZero() ||
      (input &&
        (input.currency !== line.currency ||
          input.direction !== line.direction ||
          !transactionAmount.equals(parseFinancialDecimal(input.amount))))
    ) {
      throw new PostingIntegrityError();
    }
    const { convertedAmount } = convertAmountWithExchangeRate({
      amount: line.amount,
      sourceCurrency: line.currency,
      targetCurrency: receipt.baseCurrency,
      exchangeRate: line.appliedRate,
      targetMinorUnitScale: receipt.baseMinorUnits,
      roundingMode: receipt.roundingMode,
    });
    const base = parseFinancialDecimal(convertedAmount);
    const lineDebit = parseFinancialDecimal(line.baseDebit);
    const lineCredit = parseFinancialDecimal(line.baseCredit);
    if (
      base.isZero() ||
      (line.direction === 'debit'
        ? !lineDebit.equals(base) || !lineCredit.isZero()
        : !lineCredit.equals(base) || !lineDebit.isZero())
    ) {
      throw new PostingIntegrityError();
    }
    debit = debit.plus(lineDebit);
    credit = credit.plus(lineCredit);
  }
  if (debit.isZero() || !debit.equals(credit)) throw new PostingIntegrityError();
}

export class PostingOutcomeUnknownError extends Error {
  constructor() {
    super('The commit outcome is uncertain. Reconcile this command before retrying.');
    this.name = 'PostingOutcomeUnknownError';
  }
}
