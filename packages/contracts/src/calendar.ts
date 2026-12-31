import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';

const id = z.uuid();
const date = IsoDateStringSchema;
const amount = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const dueTime = z.iso.time({ precision: -1 });
export const calendarKindSchema = z.enum(['note', 'task', 'bill', 'payable']);
export const calendarStateSchema = z.enum(['open', 'done', 'cancelled']);
export const calendarDeliverySchema = z.enum([
  'pending',
  'sending',
  'sent',
  'captured',
  'failed',
  'missed',
  'suppressed',
]);
export const CALENDAR_REMINDER_DAYS = [1, 2, 3, 7] as const;
export const calendarReminderDaySchema = z.literal(CALENDAR_REMINDER_DAYS);
const calendarReminderDaysSchema = z
  .array(calendarReminderDaySchema)
  .max(CALENDAR_REMINDER_DAYS.length)
  .refine((days) => new Set(days).size === days.length, 'Select each reminder day once.');
const calendarReminderSchema = z.object({
  daysBefore: calendarReminderDaySchema,
  scheduledAt: z.iso.datetime({ offset: true }),
  status: calendarDeliverySchema,
});
const title = z.string().trim().min(1).max(150);
const notes = z.string().trim().max(4000);

export const calendarQuerySchema = z
  .strictObject({
    from: date,
    to: date,
    focus: id.optional(),
    billSearch: z.string().trim().max(80).optional(),
    billFocus: id.optional(),
  })
  .refine(
    ({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 62 * 86_400_000,
    'Choose up to 63 calendar days.',
  );
export const calendarSaveSchema = z
  .strictObject({
    id: id.optional(),
    version: z.number().int().positive().optional(),
    operationId: id,
    kind: calendarKindSchema,
    title,
    notes,
    dueDate: date,
    dueTime: dueTime.nullable().optional(),
    assigneeId: id,
    billId: id.nullable(),
    accountId: id.nullable().optional(),
    state: calendarStateSchema,
    remind: z.boolean(),
    reminderDays: calendarReminderDaysSchema.optional(),
  })
  .refine(
    ({ remind, reminderDays }) => reminderDays === undefined || remind === reminderDays.length > 0,
    {
      path: ['reminderDays'],
      error: 'Select at least one reminder day or switch off email reminders.',
    },
  )
  .refine(
    (input) =>
      Boolean(input.id) === Boolean(input.version) &&
      (input.kind === 'bill') === Boolean(input.billId) &&
      (input.kind === 'payable') === Boolean(input.accountId),
    'Choose the linked account or bill and use the current calendar entry version.',
  );

const bill = z.object({
  id,
  documentId: id,
  number: z.string(),
  supplier: z.string(),
  dueDate: date,
  settled: z.boolean(),
  currency,
  originalAmount: amount,
  outstanding: amount,
});
const account = z.object({ id, code: z.string(), name: z.string() });
const payable = account.extend({ currency, balance: amount, outstanding: amount.nullable() });
export const calendarAccountsQuerySchema = z.strictObject({
  search: z.string().trim().max(80).optional(),
  selected: id.optional(),
});
export const calendarAccountsSchema = z.object({
  items: z.array(account),
  selected: payable.nullable(),
  version: z.string(),
});
export const calendarVersionSchema = z.object({ version: z.string().nullable() });
export const calendarEntrySchema = z.object({
  controlArea: z.enum(['collections', 'fixed-assets', 'credits']).optional(),
  id,
  version: z.number().int().positive(),
  kind: calendarKindSchema,
  title,
  notes,
  dueDate: date,
  dueTime: dueTime.nullable(),
  assigneeId: id,
  assignee: z.string(),
  state: calendarStateSchema,
  remind: z.boolean(),
  bill: bill.nullable(),
  payable: payable.nullable(),
  delivery: calendarDeliverySchema.nullable(),
  reminderAt: z.iso.datetime({ offset: true }).nullable(),
  reminders: z.array(calendarReminderSchema).max(CALENDAR_REMINDER_DAYS.length).optional(),
});
export const calendarListSchema = z.object({
  items: z.array(calendarEntrySchema),
  assignees: z.array(z.object({ id, name: z.string(), hasEmail: z.boolean().optional() })),
  bills: z.array(bill),
  selectedBill: bill.nullable(),
  canLinkBill: z.boolean(),
  canLinkAccount: z.boolean(),
  financialVersion: z.string().nullable(),
  hasMore: z.boolean(),
});
export const calendarClaimSchema = z
  .object({
    id,
    lease: id,
    leaseUntil: z.iso.datetime({ offset: true }).optional(),
    attempt: z.number().int().min(1).max(5).optional(),
    entryId: id,
    recipient: z.email(),
    timezone: z
      .string()
      .min(1)
      .max(64)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }, 'Invalid company time zone.'),
    dueDate: date,
    daysBefore: calendarReminderDaySchema.default(1),
  })
  .nullable();
export const calendarFinishSchema = z.strictObject({
  id,
  lease: id,
  outcome: z.enum(['sent', 'captured', 'retry', 'failed']),
  providerId: z.string().max(180).optional(),
});
export type CalendarQuery = z.infer<typeof calendarQuerySchema>;
export type CalendarAccountsQuery = z.infer<typeof calendarAccountsQuerySchema>;
export type CalendarAccounts = z.infer<typeof calendarAccountsSchema>;
export type CalendarVersion = z.infer<typeof calendarVersionSchema>;
export type CalendarSave = z.infer<typeof calendarSaveSchema>;
export type CalendarEntry = z.infer<typeof calendarEntrySchema>;
export type CalendarList = z.infer<typeof calendarListSchema>;
export type CalendarClaim = NonNullable<z.infer<typeof calendarClaimSchema>>;
export type CalendarFinish = z.infer<typeof calendarFinishSchema>;
