import { z } from 'zod';

export const servicePath = 'accounting/service-vouchers';
const id = z.uuid().transform((s) => s.toLowerCase());
const text = (n: number) => z.string().trim().min(1).max(n);
const money = z.string().regex(/^(0|[1-9]\d{0,15})(\.\d{1,4})?$/);
const positive = money.refine((s) => /[1-9]/.test(s), 'Enter an amount greater than zero.');
const revision = z.number().int().min(0).max(2147483646);
const common = { operationId: id };
const dated = {
  ...common,
  date: z.iso.date(),
  backdateReason: text(500)
    .refine((s) => s.length >= 10)
    .optional(),
};
const field = z
  .strictObject({
    key: id,
    label: text(60),
    type: z.enum(['text', 'date', 'number', 'choice', 'checkbox', 'memo']),
    required: z.boolean(),
    print: z.boolean(),
    options: z.array(text(70)).max(40),
  })
  .refine(
    (f) =>
      f.type === 'choice'
        ? f.options.length >= 2 && new Set(f.options).size === f.options.length
        : !f.options.length,
    'Enter distinct options for the dropdown.',
  );
export const serviceTemplateSchema = z
  .strictObject({
    ...common,
    id: id.optional(),
    expectedRevision: revision,
    name: text(64),
    prefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9]{1,11}$/),
    active: z.boolean(),
    position: z.number().int().min(1).max(9999),
    recognition: z.enum(['gross', 'fee']),
    accounts: z.strictObject({
      receivable: id,
      income: id,
      cost: id.optional(),
      payable: id.optional(),
      tax: id.optional(),
    }),
    fields: z.array(field).max(30),
    route: z
      .strictObject({ primaryId: id, fallbackId: id, emailEnabled: z.boolean() })
      .refine((r) => r.primaryId !== r.fallbackId, 'Choose different reviewers.')
      .optional(),
  })
  .refine((t) => !!t.id === t.expectedRevision > 0)
  .refine(
    (t) =>
      t.recognition === 'gross'
        ? !!t.accounts.cost === !!t.accounts.payable
        : !!t.accounts.payable && !t.accounts.cost,
    'Check the supplier payable and expense mappings.',
  )
  .refine(
    (t) => !t.accounts.tax || t.accounts.tax !== t.accounts.payable,
    'Use a separate tax account.',
  )
  .refine(
    (t) =>
      new Set(t.fields.map((f) => f.key)).size === t.fields.length &&
      new Set(t.fields.map((f) => f.label.toLowerCase())).size === t.fields.length,
    'Use distinct field names.',
  );
const party = z.strictObject({ id: id.optional(), name: text(140) });
export const serviceInvoiceSchema = z
  .strictObject({
    ...dated,
    templateId: id,
    templateRevision: revision,
    documentId: id.optional(),
    expectedRevision: revision,
    customer: party,
    supplier: party.optional(),
    reference: text(100).optional(),
    note: text(500).optional(),
    values: z.record(z.uuid(), z.string().trim().max(500)),
    lines: z
      .array(
        z.strictObject({
          description: text(120),
          quantity: z.string().regex(/^[1-9]\d{0,4}$/),
          price: positive,
          cost: money,
          tax: money,
        }),
      )
      .min(1)
      .max(60),
    submit: z.boolean(),
  })
  .refine((v) => Boolean(v.documentId) === v.expectedRevision > 0)
  .refine(
    (v) => !!v.supplier || !v.lines.some((l) => /[1-9]/.test(l.cost)),
    'Choose or enter a supplier for the cost.',
  );
export const serviceActivitySchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...dated,
      documentId: id,
      kind: z.enum(['collect', 'pay', 'refund', 'recover']),
      reference: text(100),
      payments: z
        .array(z.strictObject({ accountId: id, amount: positive }))
        .min(1)
        .max(12),
    })
    .refine(
      (v) => !['pay', 'refund'].includes(v.kind) || v.payments.length === 1,
      'Submit each payout account separately.',
    ),
  z.strictObject({
    ...dated,
    documentId: id,
    kind: z.literal('credit'),
    reference: text(100),
    sale: money,
    cost: money,
    tax: money,
  }),
]);
export const serviceQuerySchema = z
  .strictObject({
    view: z.enum(['menu', 'setup', 'register', 'report', 'detail']),
    templateId: id.optional(),
    documentId: id.optional(),
    search: z.string().trim().max(100).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    cursor: id.optional(),
  })
  .refine(
    (x) =>
      (!x.from || !x.to || x.from <= x.to) &&
      (x.view !== 'detail' || !!x.documentId) &&
      (x.view !== 'register' || !!x.templateId),
  );
export type ServiceQuery = z.output<typeof serviceQuerySchema>;
export type ServiceTemplateInput = z.output<typeof serviceTemplateSchema>;
export type ServiceInvoiceInput = z.output<typeof serviceInvoiceSchema>;
export type ServiceActivity = z.output<typeof serviceActivitySchema>;
export type ServiceTemplate = Omit<ServiceTemplateInput, 'operationId' | 'expectedRevision'> & {
  id: string;
  revision: number;
};
export type ServiceMenu = Pick<ServiceTemplate, 'id' | 'name' | 'prefix'>[];
export interface ServiceSetup {
  templates: ServiceTemplate[];
  accounts: { id: string; name: string; code: string; kind: string }[];
  parties: { id: string; name: string; kind: string; code: string }[];
  reviewers: { id: string; name: string }[];
  globalRouting: boolean;
}
export interface ServiceTotals {
  sale: string;
  cost: string;
  tax: string;
  income: string;
  margin: string;
  received: string;
  paid: string;
  due: string;
  payable: string;
}
export interface ServiceRow extends ServiceTotals {
  id: string;
  number: string;
  name: string;
  templateId: string;
  date: string;
  customer: string;
  supplier?: string;
  revision: number;
  state: string;
  pending: boolean;
}
export interface ServiceDetail extends ServiceRow {
  template: ServiceTemplate;
  invoice: ServiceInvoiceInput;
  events: {
    id: string;
    kind: string;
    date: string;
    amount: string;
    state: string;
    reference: string;
    journal?: string;
    requestId: string;
  }[];
}
export interface ServiceRegister {
  items: ServiceRow[];
  nextCursor: string | null;
}
export interface ServiceReport {
  items: (ServiceTotals & { name: string; id: string; count: number })[];
}
