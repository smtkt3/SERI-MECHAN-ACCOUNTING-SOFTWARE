import { z } from 'zod';
import { calendarReminderDaySchema } from './calendar';

const id = z.uuid();
const date = z.iso.date().refine((d) => d >= '1900-01-01' && d < '9800-01-01');
const money = z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/);
const positive = money.refine((v) => /[1-9]/.test(v), 'Enter a positive amount.');
const label = z.string().trim().min(1).max(120);
const percent = z
  .string()
  .regex(/^(?:100(?:\.0{1,2})?|[1-9]?\d(?:\.\d{1,2})?)$/)
  .refine((v) => /[1-9]/.test(v));
export const expenseRuleSchema = z
  .strictObject({
    name: label,
    category: label,
    vendor: z.string().trim().max(120),
    costCentre: z.string().trim().max(80).optional(),
    taxTag: z.string().trim().max(80).optional(),
    treatment: z.enum(['unreviewed', 'deductible', 'non-deductible', 'partial']).optional(),
    evidence: z.boolean().optional(),
    kind: z.enum(['fixed', 'variable', 'instalment', 'once']),
    amount: positive,
    frequency: z.enum(['day', 'week', 'month', 'year']),
    interval: z.int().min(1).max(365),
    start: date,
    end: date.nullable(),
    count: z.int().min(1).max(1200).nullable(),
    accountId: id,
    fundingId: id.nullable(),
    method: z.enum(['Cash', 'Bank', 'Card', 'Auto-debit']),
    assigneeId: id,
    reminders: z.array(calendarReminderDaySchema).max(4),
    allocation: z.array(z.strictObject({ branchId: id, percent })).max(100),
    notes: z.string().trim().max(1000),
    reference: z.string().trim().max(100),
    budget: money,
    deposit: money,
    expiry: date.nullable(),
    noticeDays: z.int().min(0).max(365),
    renew: z.boolean(),
    downPayment: money,
    financeCharge: money,
    paidBefore: z.int().min(0).max(1199),
    template: z.boolean(),
  })
  .superRefine((r, ctx) => {
    const problem = (message: string) => {
      ctx.addIssue({ code: 'custom', message });
    };
    if (r.kind !== 'once' && !r.vendor) problem('Enter a payee for recurring expenses.');
    if ((r.end && r.end < r.start) || (r.expiry && r.expiry < r.start))
      problem('Check the end and expiry dates.');
    if (
      r.kind === 'instalment'
        ? !r.count || r.paidBefore >= r.count || !!r.end
        : r.count !== null || r.paidBefore !== 0
    )
      problem('Check the instalment count and earlier payments.');
    if (r.kind === 'once' && r.end) problem('A one-time expense only needs a due date.');
    if (new Set(r.reminders).size !== r.reminders.length) problem('Choose each reminder once.');
    if (new Set(r.allocation.map((a) => a.branchId)).size !== r.allocation.length)
      problem('Choose each branch once.');
    if (
      r.allocation.length &&
      r.allocation.reduce((sum, { percent }) => {
        const [whole, frac = ''] = percent.split('.');
        return sum + BigInt((whole ?? '0') + frac.padEnd(2, '0'));
      }, 0n) !== 10000n
    )
      problem('Branch shares must total 100%.');
  });
export type ExpenseRule = z.infer<typeof expenseRuleSchema>;
const base = { operationId: id };
const update = { ...base, id, version: z.int().positive() };
export const expenseCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('preset'), rule: expenseRuleSchema }),
  z.strictObject({ ...base, action: z.literal('archive-preset'), id }),
  z.strictObject({
    ...base,
    action: z.literal('batch'),
    rows: z
      .array(
        z.strictObject({
          ...update,
          due: date,
          amount: positive,
          reference: z.string().trim().max(100),
        }),
      )
      .min(1)
      .max(30),
  }),
  z.strictObject({ ...base, action: z.literal('create'), rule: expenseRuleSchema }),
  z.strictObject({
    ...update,
    action: z.literal('replace'),
    rule: expenseRuleSchema,
    effective: date,
  }),
  z.strictObject({ ...update, action: z.enum(['pause', 'resume', 'cancel', 'skip', 'restore']) }),
  z.strictObject({
    ...update,
    action: z.literal('bill'),
    amount: positive.nullable(),
    due: date,
    reference: z.string().trim().max(100),
  }),
  z.strictObject({ ...update, action: z.literal('settle'), due: date }),
]);
export type ExpenseCommand = z.infer<typeof expenseCommandSchema>;
const option = z.object({ id, name: z.string() });
export const expenseListSchema = z.object({
  presets: z.array(z.object({ id, rule: expenseRuleSchema })).default([]),
  plans: z.array(
    z.object({
      id,
      version: z.int(),
      state: z.enum(['active', 'paused', 'cancelled']),
      rule: expenseRuleSchema,
      noticeId: id.nullable(),
    }),
  ),
  items: z.array(
    z.object({
      id,
      planId: id,
      version: z.int(),
      sequence: z.int(),
      due: date,
      original: date,
      accrual: z
        .object({
          id,
          accountId: id,
          state: z.enum(['pending', 'posted']),
          number: z.string().nullable(),
        })
        .nullable()
        .optional(),
      rule: expenseRuleSchema,
      status: z.enum(['open', 'paused', 'skipped', 'cancelled', 'settled']),
      amount: money,
      confirmed: z.boolean(),
      reference: z.string(),
      paid: money,
      reserved: money,
      payments: z.array(
        z.object({
          id,
          amount: money,
          status: z.string(),
          date,
          number: z.string().nullable(),
          fundingId: id,
        }),
      ),
    }),
  ),
  accounts: z.array(
    option.extend({
      classification: z.enum(['expense', 'liability', 'asset']),
      code: z.string(),
      cash: z.boolean(),
      subtype: z.string().nullable(),
    }),
  ),
  branches: z.array(option),
  staff: z.array(option.extend({ hasEmail: z.boolean() })),
  history: z.array(z.object({ at: z.string(), action: z.string(), planId: id, actor: z.string() })),
  files: z.array(z.object({ id, planId: id, itemId: id.nullable(), name: z.string() })),
});
export type ExpenseList = z.infer<typeof expenseListSchema>;
export type ExpenseItem = ExpenseList['items'][number];
export type ExpensePlan = ExpenseList['plans'][number];
export const expenseFileSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('upload'),
    planId: id,
    itemId: id.nullable(),
    data: z.base64().max(819200),
    name: label.regex(/^[^/\\\p{Cc}]+\.(?:pdf|jpg|jpeg|png)$/iu),
    operationId: id,
  }),
  z.strictObject({ action: z.literal('download'), id }),
]);
export type ExpenseFile = z.infer<typeof expenseFileSchema>;
