import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';
import { CurrencyCodeSchema, MonetaryAmountStringSchema } from './money';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const ledgerVersion = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
export const BankReviewQuerySchema = z.strictObject({ statementHash: sha256 });
export const BankMatchSchema = z.strictObject({
  rowHash: sha256,
  date: IsoDateStringSchema,
  amount: MonetaryAmountStringSchema.refine((value) => /[1-9]/.test(value)),
  lineIds: z
    .array(z.uuid().transform((value) => value.toLowerCase()))
    .min(1)
    .max(100),
});
export const BankReviewControlSchema = z.strictObject({
  opening: MonetaryAmountStringSchema,
  closing: MonetaryAmountStringSchema,
  rows: z
    .array(BankMatchSchema.omit({ lineIds: true }))
    .min(1)
    .max(2000),
  note: z.string().trim().max(500),
});
const calculatedAmount = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/);
export const BankReviewEvidenceSchema = BankReviewControlSchema.extend({
  ledgerOpening: calculatedAmount,
  ledgerClosing: calculatedAmount,
  statementDifference: calculatedAmount,
  adjustedDifference: calculatedAmount,
  state: z.enum(['partial', 'reconciled']),
});
export const SaveBankReviewSchema = z
  .strictObject({
    statementHash: sha256,
    from: IsoDateStringSchema,
    to: IsoDateStringSchema,
    currency: CurrencyCodeSchema,
    ledgerVersion,
    expectedRevision: z.number().int().min(0).max(2147483646),
    matches: z.array(BankMatchSchema).max(2000),
    control: BankReviewControlSchema.optional(),
  })
  .superRefine((value, context) => {
    const fail = (path: string, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message });
    };
    const days = Date.parse(value.to) - Date.parse(value.from);
    if (days < 0 || days >= 366 * 86_400_000) fail('to', 'Choose a valid range of up to 366 days.');
    if (value.matches.some(({ date }) => date < value.from || date > value.to))
      fail('matches', 'A statement date is outside the selected period.');
    const rows = value.matches.map(({ rowHash }) => rowHash);
    const lines = value.matches.flatMap(({ lineIds }) => lineIds);
    if (value.control) {
      const data = new Map(value.control.rows.map((row) => [row.rowHash, row]));
      if (data.size !== value.control.rows.length)
        fail('control', 'Include each statement row exactly once.');
      if (value.control.rows.some(({ date }) => date < value.from || date > value.to))
        fail('control', 'A statement row falls outside the selected period.');
      const canonical = (s: string) =>
        s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
      if (
        value.matches.some((match) => {
          const row = data.get(match.rowHash);
          return (
            !row || row.date !== match.date || canonical(row.amount) !== canonical(match.amount)
          );
        })
      )
        fail('control', 'Check the date and amount of every matched statement row.');
    }
    if (
      new Set(rows).size !== rows.length ||
      new Set(lines).size !== lines.length ||
      lines.length > 5000
    )
      fail(
        'matches',
        'Use each statement row and ledger line once, with at most 5,000 ledger lines.',
      );
  });

export type BankMatch = z.infer<typeof BankMatchSchema>;
export type SaveBankReview = z.infer<typeof SaveBankReviewSchema>;
export interface BankReviewRevision {
  control?: z.infer<typeof BankReviewEvidenceSchema>;
  id: string;
  revision: number;
  from: string;
  to: string;
  currency: string;
  ledgerVersion: string;
  matches: readonly BankMatch[];
  preparedBy: string;
  recordedAt: string;
}
