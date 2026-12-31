import { flightCommand, type FlightStatement } from './flown';
import { z } from 'zod';
const line = z
  .string()
  .trim()
  .max(180)
  .regex(/^[^\r\n\0]*$/);
const address = z.email().max(254).toLowerCase();
export const mailKinds = [
  'note',
  'statement',
  'reminder',
  'receipt',
  'voucher',
  'refund',
  'flown',
  'sales',
  'cash',
  'receivables',
  'payables',
  'profit',
  'balance',
  'trial',
  'staff',
  'payslip',
] as const;
export const mailLabels: Record<(typeof mailKinds)[number], string> = {
  note: 'Message',
  statement: 'Account statement',
  reminder: 'Payment reminder',
  receipt: 'Ticket Receipt',
  voucher: 'Voucher',
  refund: 'Refund confirmation',
  flown: 'Flown Statement',
  sales: 'Sales summary',
  cash: 'Cash and bank',
  receivables: 'Receivables',
  payables: 'Payables',
  profit: 'Profit and loss',
  balance: 'Balance sheet',
  trial: 'Trial balance',
  staff: 'Staff sales',
  payslip: 'Payslip',
};
export const mailProviders = {
  google: 'Gmail / Google Workspace',
  microsoft: 'Microsoft 365',
  smtp: 'Custom SMTP',
  domain: 'Verified domain',
};
export const mailDepartments = [
  'General',
  'Accounts',
  'Ticketing',
  'Refunds',
  'Payroll',
  'Management',
] as const;
export type MailDept = (typeof mailDepartments)[number];
export type MailKind = (typeof mailKinds)[number];
export function mailDepartment(kind: MailKind): MailDept {
  if (kind === 'note') return 'General';
  if (kind === 'receipt') return 'Ticketing';
  if (kind === 'refund') return 'Refunds';
  if (kind === 'payslip') return 'Payroll';
  if (['statement', 'voucher', 'reminder'].includes(kind)) return 'Accounts';
  return 'Management';
}
const id = z.uuid();
export const receiptCopies = {
  summary: 'Group receipt',
  manifest: 'Passenger list',
  detailed: 'Detailed receipt',
  payment: 'Payment receipt',
};
export type ReceiptCopyKind = keyof typeof receiptCopies;
export interface ReceiptMailFile {
  name: string;
  data: string;
}
const common = {
  copies: z
    .array(z.enum(['summary', 'manifest', 'detailed', 'payment']))
    .min(1)
    .max(4)
    .refine((values) => new Set(values).size === values.length)
    .optional(),
  id: id.optional(),
  kind: z.enum(mailKinds),
  subject: line,
  body: z.string().trim().max(5000),
  account: id.optional(),
  to: z.array(address).max(25),
  cc: z.array(address).max(12),
  bcc: z.array(address).max(12),
  party: id.optional(),
  document: id.optional(),
  employee: id.optional(),
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  at: z.iso.datetime().optional(),
  repeat: z.enum(['once', 'daily', 'weekly', 'monthly']).default('once'),
};
export const mailDraftSchema = z
  .strictObject(common)
  .refine(
    (d) => !d.copies || (d.kind === 'receipt' && !!d.document && !d.at && d.repeat === 'once'),
    'Group copies require a receipt and immediate delivery.',
  );
const sender = z.strictObject({
  id: id.optional(),
  provider: z.enum(['google', 'microsoft', 'smtp', 'domain']),
  address,
  name: line.min(1),
  replyTo: address.optional(),
  signature: z.string().max(700),
  shared: z.boolean(),
  department: z.enum(mailDepartments),
  preferred: z.boolean(),
  allow: z.array(z.uuid()).max(250),
  host: z.hostname().optional(),
  port: z.union([z.literal(465), z.literal(587)]).optional(),
  username: line.optional(),
  domain: z.hostname().optional(),
});
export const mailCommand = z.discriminatedUnion('action', [
  flightCommand,
  z.strictObject({ action: z.literal('view') }),
  z.strictObject({ action: z.literal('connect'), sender }),
  z.strictObject({
    action: z.literal('settings'),
    limit: z.int().min(1).max(5000),
    delays: z.array(z.int().min(-30).max(365)).max(12),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    escalate: address.optional(),
    automatic: z.boolean(),
    acknowledge: z.boolean(),
  }),
  z.strictObject({ action: z.literal('contact'), party: id, address: address.nullable() }),
  z.strictObject({
    action: z.literal('item'),
    id,
    task: z.enum(['disconnect', 'test', 'cancel', 'retry', 'remove', 'open', 'download']),
  }),
  z.strictObject({
    action: z.literal('template'),
    kind: z.enum(mailKinds),
    subject: line.min(1),
    body: z.string().trim().min(1).max(5000),
  }),
  z.strictObject({
    action: z.literal('bulk'),
    token: id,
    account: id,
    parties: z
      .array(z.strictObject({ party: id, address }))
      .min(1)
      .max(100),
    kind: z.enum(['statement', 'reminder']),
  }),
  z.strictObject({
    action: z.literal('compose'),
    task: z.enum(['draft', 'preview', 'send']),
    message: mailDraftSchema,
    proof: id.optional(),
    token: id,
  }),
]);
export type MailCommand = z.infer<typeof mailCommand>;
export type MailAccount = z.infer<typeof sender> & {
  id: string;
  owner: string;
  checked?: string;
  health?: string;
};
export type MailDraft = z.infer<typeof mailDraftSchema>;
export type MailRule = Extract<MailCommand, { action: 'settings' }>;
export type MailStatus =
  | 'Draft'
  | 'Scheduled'
  | 'Queued'
  | 'Delivering'
  | 'Delivered'
  | 'Failed'
  | 'Bounced'
  | 'Cancelled'
  | 'Review';
export interface MailDoc {
  title: string;
  caption: string;
  columns: string[];
  rows: string[][];
  totals: string[][];
  company: string;
  currency: string;
  logo?: string;
  signature?: string;
  stamp?: string;
  footer?: string;
  contact?: string;
  accent?: string;
  paper?: 'slip' | 'report';
  signatory?: string;
}
export type MailItem = MailDraft & {
  id: string;
  time: string;
  owner: string;
  status: MailStatus;
  reason?: string;
  sender: string;
  template?: string;
};
export interface MailParty {
  id: string;
  name: string;
  kind: string;
  address?: string;
  due: string;
  overdue: string;
}
export interface MailView {
  actor: string;
  admin: boolean;
  zone: string;
  company: string;
  currency: string;
  accounts: MailAccount[];
  items: MailItem[];
  parties: MailParty[];
  staff: { id: string; name: string }[];
  templates: Partial<Record<MailKind, { subject: string; body: string }>>;
  settings: MailRule;
  usage: { today: number; month: number; failed: number; bytes: string };
  kinds: MailKind[];
  capture: boolean;
  lastCheck?: string;
}
export interface MailResult {
  flight?: FlightStatement;
  error?: string;
  notice?: string;
  view?: MailView;
  preview?: {
    subject: string;
    body: string;
    doc?: MailDoc;
    files?: ReceiptMailFile[];
    proof?: string;
    concealed?: boolean;
  };
  file?: string;
}
