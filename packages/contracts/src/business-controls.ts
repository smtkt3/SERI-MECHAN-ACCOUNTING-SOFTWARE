import { z } from 'zod';

export const controlAreas = [
  'daily-cash',
  'collections',
  'fixed-assets',
  'profit-leakage',
] as const;
export const controlAreaSchema = z.enum(controlAreas);
export type ControlArea = z.infer<typeof controlAreaSchema>;
export const controlTitles: Record<ControlArea, string> = {
  'daily-cash': 'Daily Cash Closing',
  collections: 'Collection Management',
  'fixed-assets': 'Fixed Assets',
  'profit-leakage': 'Profit Leakage',
};
export function controlPermissions(area: ControlArea): string[] {
  return [
    'accounting.ledger.read',
    'accounting.account.read',
    ...(['collections', 'profit-leakage'].includes(area)
      ? ['travel.reporting.read', 'travel.ticketing.read']
      : []),
    ...(area === 'profit-leakage' ? ['travel.ticketing.cost'] : []),
  ];
}
const id = z.uuid(),
  date = z.iso.date(),
  amount = z.string().regex(/^(0|[1-9]\d{0,15})(\.\d{1,4})?$/);
const common = {
  operationId: id,
  source: id,
  version: z.int().min(0),
  note: z.string().trim().max(350),
};
export const controlQuerySchema = z.union([
  z.strictObject({ sourcing: id }),
  z.strictObject({ customer: z.union([id, z.literal('directory')]) }),
  z.strictObject({ supplier: z.union([id, z.literal('directory')]) }),
  z.strictObject({ asOf: date.optional(), from: date.optional() }),
  z.strictObject({
    agent: id,
    page: z.coerce.number().int().min(0).max(100000).default(0),
    activity: z
      .enum(['overview', 'sales', 'collections', 'changes', 'history'])
      .default('overview'),
  }),
]);
export type ControlQuery = z.infer<typeof controlQuerySchema>;
const review = { ...common, note: common.note.min(3), agent: id };
export const controlCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...common,
    action: z.literal('supplier-note'),
    supplier: id,
    note: common.note.min(3),
    kind: z.enum(['Note', 'Dispute', 'Reminder', 'Resolved']),
    staff: id,
    due: date.nullable(),
    task: id.nullable(),
  }),
  z.strictObject({
    ...review,
    action: z.literal('agent-rule'),
    rule: z.enum(['open', 'overdue', 'suspended']),
  }),
  z.strictObject({
    ...review,
    action: z.literal('agent-request'),
    ceiling: amount.refine((v) => /[1-9]/.test(v)),
  }),
  z.strictObject({ ...review, action: z.enum(['agent-approve', 'agent-decline', 'agent-cancel']) }),
  z.strictObject({
    ...common,
    action: z.literal('count'),
    day: date,
    counted: amount.regex(/^(0|[1-9]\d{0,15})(\.\d{1,2}0{0,2})?$/),
    staff: id,
    stamp: z.string().length(32),
  }),
  z.strictObject({
    ...common,
    action: z.enum(['approve', 'return']),
    day: date,
    stamp: z.string().length(32).optional(),
  }),
  z.strictObject({
    ...common,
    action: z.literal('follow'),
    promisedOn: date.optional(),
    staff: id,
    due: date,
    promise: amount.nullable(),
    balance: amount,
    party: id,
    escalate: z.boolean(),
  }),
  z.strictObject({
    ...common,
    action: z.literal('assign'),
    staff: id,
    due: date.nullable(),
    assetVersion: z.int().positive(),
  }),
  z.strictObject({
    ...common,
    action: z.literal('service'),
    staff: id,
    due: date.nullable(),
    assetVersion: z.int().positive(),
  }),
  z.strictObject({
    ...common,
    action: z.literal('link'),
    journal: z.string().trim().min(1).max(100),
    line: z.int().positive(),
    kind: z.enum(['Bank charge', 'Commission', 'Supplier adjustment', 'Other']),
  }),
  z.strictObject({ ...common, action: z.literal('unlink'), event: id }),
]);
export type ControlCommand = z.infer<typeof controlCommandSchema>;
const str = z.string(),
  money = str.regex(/^-?\d+(\.\d+)?$/);
const ref = z.object({ id, name: str });
const supplierEvent = z.object({
  id,
  day: date,
  kind: str,
  ref: str,
  detail: str,
  actor: str,
  doc: id.nullable(),
  task: id.nullable(),
  due: date.nullable(),
  state: str,
});
export const customerCentreSchema = z.object({
  customer: z.union([id, z.literal('directory')]),
  today: date,
  contacts: z.array(z.object({ id, code: str, name: str, phone: str, active: z.boolean() })),
  profit: money.nullable(),
  payments: z.array(
    z.object({
      id,
      day: date,
      ref: str,
      amount: money,
      methods: z.array(z.object({ method: str, amount: money, reference: str, account: str })),
      allocations: z.array(z.object({ id, ref: str, amount: money })),
    }),
  ),
  refunds: z.array(
    z.object({
      id,
      doc: id,
      ref: str,
      day: date,
      number: str,
      status: str,
      credit: money,
      offset: money,
      payout: money,
      pending: money.nullable(),
      penalty: money,
      fee: money,
    }),
  ),
  changes: z.array(
    z.object({ doc: id, ref: str, day: date, kind: str, detail: str, charge: money }),
  ),
  events: z.array(
    z.object({ day: date, kind: str, actor: str, reason: str, doc: id.nullable(), ref: str }),
  ),
});
export type CustomerCentreData = z.infer<typeof customerCentreSchema>;
// Amounts for collection and refunds belong to the sale, never to each passenger.
const distributionSchema = z.object({
  sales: z.array(
    z.object({
      doc: id,
      buyerId: id.nullable(),
      buyerCode: str.optional(),
      ledgerDue: money.nullable().optional(),
      retained: money.optional(),
      cards: z
        .array(
          z.object({
            position: z.int().positive(),
            name: str,
            service: str,
            ticket: str,
            cost: money,
            sell: money,
          }),
        )
        .optional(),
      buyer: str,
      kind: z.enum(['agent', 'direct', 'unknown']),
      branch: str,
      branchId: id.nullable(),
      staff: str,
      staffId: id,
      issue: date,
      gross: money,
      received: money,
      due: money,
      credit: money,
      payout: money,
      lines: z.array(
        z.object({
          item: id,
          position: z.int().positive(),
          pnr: str.optional(),
          ticket: str,
          passenger: str,
          airline: str,
          fare: z.boolean(),
          services: str,
          cost: money,
          sell: money,
        }),
      ),
    }),
  ),
  ledger: z.array(z.object({ item: id, balance: money.nullable() })),
});
export type SupplierDistribution = z.infer<typeof distributionSchema>;
export const supplierCentreSchema = z.object({
  distribution: distributionSchema.optional(),
  supplier: z.union([id, z.literal('directory')]),
  today: date,
  actor: id,
  staff: z.array(ref),
  totals: z.object({ count: z.int(), due: money, overdue: money, credit: money, week: money }),
  items: z.array(
    z.object({
      id,
      doc: id,
      ref: str,
      source: str,
      sourceId: id.nullable(),
      supplierId: id.optional(),
      supplierCode: str.optional(),
      supplierName: str.optional(),
      recovery: money.optional(),
      adjustment: money.optional(),
      day: date,
      due: date,
      cost: money,
      paid: money,
      remaining: money,
      tickets: z.array(
        z.object({
          number: str,
          kind: str,
          cost: money,
          sell: money,
          commission: money.nullable(),
        }),
      ),
      movements: z.array(
        z.object({
          id,
          day: date,
          kind: str,
          ref: str,
          amount: money,
          pending: money,
          doc: id,
          actor: str,
          detail: str,
        }),
      ),
    }),
  ),
  events: z.array(supplierEvent),
  version: z.int(),
});
export type SupplierCentreData = z.infer<typeof supplierCentreSchema>;
export const ticketSourcingSchema = supplierCentreSchema.pick({ today: true, items: true }).extend({
  buyer: id,
  kind: z.enum(['agent', 'direct']),
  distribution: distributionSchema,
});
export type TicketSourcingData = z.infer<typeof ticketSourcingSchema>;
export const agentCentreSchema = z.object({
  agent: id,
  actor: id,
  today: date,
  version: z.int(),
  rule: z.enum(['open', 'overdue', 'suspended']),
  held: z.boolean(),
  canReview: z.boolean(),
  canManage: z.boolean(),
  request: z
    .object({
      maker: id,
      staff: str,
      day: date,
      ceiling: money,
      reason: str,
      approved: z.boolean(),
    })
    .nullable(),
  sales: money,
  received: money,
  profit: money.nullable(),
  lastPayment: date.nullable(),
  serviceSales: money.nullable(),
  serviceDue: money.nullable(),
  serviceReceived: money.nullable(),
  more: z.boolean(),
  entries: z.array(
    z.object({
      id,
      day: date,
      kind: str,
      reference: str,
      amount: money.nullable(),
      document: id.nullable(),
      template: id.nullable(),
      detail: str,
      actor: str,
    }),
  ),
});
export type AgentCentreData = z.infer<typeof agentCentreSchema>;
const row = { id, name: str, version: z.int(), note: str, staff: id.nullable() };
const envelope = {
  today: date,
  staff: z.array(ref),
  actor: id,
  events: z.array(
    z.object({ id, source: id, action: str, actor: str, at: str, note: str, detail: str }),
  ),
};
const cash = z.object({
  ...row,
  opening: money,
  received: money,
  paid: money,
  adjustment: money,
  expected: money,
  counted: money.nullable(),
  variance: money.nullable(),
  stamp: str,
  state: str,
  maker: id.nullable(),
  day: date,
});
const follow = z.object({
  ...row,
  document: id,
  party: id,
  reference: str,
  due: date,
  balance: money,
  limit: money.nullable(),
  exposure: money,
  days: z.int(),
  next: date.nullable(),
  promise: money.nullable(),
  promisedOn: date.nullable().optional(),
  state: str,
  task: id.nullable(),
});
const asset = z.object({
  ...row,
  assetVersion: z.int(),
  cost: money,
  rate: money,
  purchased: date,
  debit: id,
  credit: id,
  accumulated: id.nullable(),
  depreciated: money,
  book: money,
  monthly: money,
  due: date.nullable(),
  state: str,
  last: date.nullable(),
  task: id.nullable(),
  entries: z.array(
    z.object({
      workflow: id,
      kind: str,
      state: str,
      day: date,
      amount: money,
      number: str.nullable(),
    }),
  ),
});
const sale = z.object({
  id,
  name: str,
  version: z.int(),
  reference: str,
  day: date,
  journal: id,
  original: money,
  selling: money,
  cost: money,
  credits: money,
  recovered: money,
  adjustments: money,
  margin: money,
  impact: money,
  evidence: z.array(
    z.object({ journal: id, number: str, label: str, amount: money, event: id.nullable() }),
  ),
});
export const controlResultSchema = z.discriminatedUnion('area', [
  z.object({ ...envelope, area: z.literal('daily-cash'), rows: z.array(cash) }),
  z.object({ ...envelope, area: z.literal('collections'), rows: z.array(follow) }),
  z.object({
    ...envelope,
    area: z.literal('fixed-assets'),
    rows: z.array(asset),
    accounts: z.array(
      ref.extend({
        classification: z.enum(['expense', 'asset', 'liability', 'income', 'revenue', 'equity']),
        cash: z.boolean(),
      }),
    ),
  }),
  z.object({ ...envelope, area: z.literal('profit-leakage'), rows: z.array(sale) }),
]);
export type ControlResult = z.infer<typeof controlResultSchema>;
export type ControlRow<T extends ControlArea> = Extract<ControlResult, { area: T }>['rows'][number];
