import { z } from 'zod';

const id = z.uuid().transform((value) => value.toLowerCase());
const day = z.iso.date().refine((value) => !value.startsWith('0000-'));
const currency = z.string().regex(/^[A-Z]{3}$/);
const text = (length: number) => z.string().trim().min(1).max(length);
const money = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/)
  .transform((value) => {
    const [whole = '0', fraction = ''] = value.split('.');
    return whole + '.' + fraction.padEnd(4, '0');
  });
const positive = money.refine((value) => /[1-9]/.test(value));
const version = z.number().int().positive().max(2147483647);
const operation = { operationId: id };
const dates = {
  accountingDate: day,
  businessDate: day,
  currency,
  customerId: id,
  backdateReason: z.string().trim().min(10).max(500).optional(),
  notes: text(500).optional(),
};

export const ticketSaleDraftSchema = z.strictObject({
  ...dates,
  kind: z.literal('sale'),
  settlement: z.literal('supplier_credit'),
  supplierId: id,
  routeId: id.optional(),
  sourceId: id.optional(),
  route: text(80).optional(),
  purchaseSource: text(80),
  settlementReference: text(100),
  pnr: text(35),
  sector: text(80),
  travelDate: day,
  salesperson: text(120).optional(),
  invoiceReference: text(100).optional(),
  lines: z
    .array(
      z.strictObject({
        passenger: text(120),
        category: z.enum(['adult', 'child', 'infant']),
        issuer: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9]{2,3}$/)
          .transform((value) => value.toUpperCase()),
        carrier: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9]{2,3}$/)
          .transform((value) => value.toUpperCase()),
        flight: text(16).optional(),
        ticketNumber: z
          .string()
          .trim()
          .regex(/^[0-9]{8,18}$/),
        sell: positive,
        cost: positive,
        supplierTax: money,
      }),
    )
    .min(1)
    .max(60),
});

export const ticketReceiptDraftSchema = z.strictObject({
  ...dates,
  kind: z.literal('receipt'),
  payer: text(120).optional(),
  payments: z
    .array(
      z.strictObject({
        method: z.enum(['cash', 'bank']),
        accountId: id,
        amount: positive,
        currency,
        valueDate: day,
        reference: text(120).optional(),
      }),
    )
    .min(1)
    .max(24),
  allocations: z
    .array(z.strictObject({ itemId: id, amount: positive }))
    .min(1)
    .max(60),
});

export const ticketDraftSchema = z.discriminatedUnion('kind', [
  ticketSaleDraftSchema,
  ticketReceiptDraftSchema,
]);
export const ticketCreateSchema = z.strictObject({ ...operation, draft: ticketDraftSchema });
export const ticketReviseSchema = ticketCreateSchema.extend({ expectedVersion: version });
export const ticketVersionSchema = z.strictObject({ ...operation, expectedVersion: version });
export const ticketApprovalSchema = ticketVersionSchema.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  executor: z.enum(['preparer', 'approver']),
});
export const ticketPartySchema = z.strictObject({
  ...operation,
  kind: z.enum(['agent', 'direct', 'supplier']),
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/),
  name: text(140),
  termsDays: z.number().int().min(0).max(365),
  creditLimit: money.nullable(),
  phone: text(35).optional(),
});
export const ticketIdSchema = z.strictObject({ id });
export const ticketMasterKindSchema = z.enum(['carrier', 'route', 'sector', 'source']);
export const ticketMasterCreateSchema = z
  .strictObject({
    ...operation,
    kind: ticketMasterKindSchema,
    code: text(40)
      .regex(/^[a-z0-9][a-z0-9/._-]*$/i)
      .transform((value) => value.toUpperCase()),
    name: text(80),
    sector: text(80).optional(),
  })
  .refine((entry) => (entry.kind === 'route') === (entry.sector !== undefined), {
    path: ['sector'],
    error: 'Enter the sector for a route.',
  });
export const ticketMasterQuerySchema = z.strictObject({
  kind: ticketMasterKindSchema,
  search: z.string().trim().max(80).optional(),
});
export type TicketMasterKind = z.output<typeof ticketMasterKindSchema>;
export interface TicketMasterEntry {
  id: string;
  kind: TicketMasterKind;
  code: string;
  name: string;
  sector: string | null;
}
export const ticketReportQuerySchema = z
  .strictObject({
    asOf: day,
    from: day,
    to: day,
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,1800}$/)
      .optional(),
  })
  .refine((value) => value.from <= value.to && value.to <= value.asOf);
export const ticketListSchema = z.strictObject({
  kind: z.enum(['sale', 'receipt']).optional(),
  search: z.string().trim().max(100).optional(),
  cursor: id.optional(),
  from: day.optional(),
  to: day.optional(),
});

export type TicketDraft = z.output<typeof ticketDraftSchema>;
export type TicketSaleDraft = z.output<typeof ticketSaleDraftSchema>;
export type TicketReceiptDraft = z.output<typeof ticketReceiptDraftSchema>;
export type TicketPartyInput = z.output<typeof ticketPartySchema>;
export type TicketReportQuery = z.output<typeof ticketReportQuerySchema>;

export interface TicketDocument {
  id: string;
  kind: 'sale' | 'receipt';
  status: 'draft' | 'submitted' | 'approved' | 'posted' | 'cancelled' | 'posting';
  version: number;
  revision: number;
  documentNumber: string | null;
  journalId: string | null;
  accountingDate: string;
  currency: string;
  customerId: string;
  preparedBy: string;
  approvedBy: string | null;
  executorId: string | null;
  expiresAt: string | null;
  reviewDigest: string | null;
  amount: string | null;
  supplierAmount?: string | null;
  ticketCount: number;
  outstanding: string | null;
  customer: string;
  createdAt: string;
}
export type TicketSaleView = Omit<TicketSaleDraft, 'lines'> & {
  lines: (Omit<TicketSaleDraft['lines'][number], 'cost' | 'supplierTax'> & {
    cost?: string;
    supplierTax?: string;
  })[];
};
export interface TicketDetail {
  document: TicketDocument;
  draft: TicketSaleView | TicketReceiptDraft;
  history: { action: string; actorId: string; occurredAt: string }[];
  saleItem: { id: string; remaining: string } | null;
  terms: TicketParty | null;
  canCheck: boolean;
  canApprove: boolean;
  canPost: boolean;
  executorChoices: { value: 'preparer' | 'approver'; label: string }[];
  review: {
    accountingDate: string;
    periodId: string;
    lines: {
      account: string;
      transaction_amount: string;
      direction: string;
    }[];
  } | null;
}
export interface TicketParty {
  id: string;
  kind: 'agent' | 'direct' | 'supplier';
  code: string;
  name: string;
  active: boolean;
  termsDays: number;
  creditLimit: string | null;
  phone: string | null;
  outstanding: string;
  overdue: string;
  availableCredit: string | null;
  applicableCredits: string;
}
export interface TicketLookups {
  currency: string;
  customers: TicketParty[];
  suppliers: TicketParty[];
  accounts: { id: string; method: 'cash' | 'bank'; name: string; code: string }[];
}
export interface TicketReportMeta {
  companyId: string;
  scope: 'company';
  currency: string;
  asOf: string;
  from: string;
  to: string;
  inclusion: string;
  version: string;
}
export interface TicketBalanceRow {
  id: string;
  code: string;
  name: string;
  balance: string;
  overdue: string;
}
export interface TicketDashboard extends TicketReportMeta {
  configured: boolean;
  missing: string[];
  complete: boolean;
  cashBankBalance: string;
  customerReceivables: string;
  outstandingPayables: string;
  totalBalance: string;
  netAfterPayables: string;
  cashAccounts: { id: string; code: string; name: string; method: string; balance: string }[];
  sales: { count: number; amount: string };
  collections: { count: number; amount: string };
  reconciliation: { arGl: string; arDifference: string; apGl: string; apDifference: string };
  receivables: TicketBalanceRow[];
  payables: TicketBalanceRow[];
  due: {
    itemId: string;
    documentId: string;
    documentNumber: string;
    name: string;
    kind: string;
    dueDate: string;
    remaining: string;
  }[];
}
export interface TicketStatement extends TicketReportMeta {
  items: TicketBalanceRow[];
  entries: {
    id: string;
    documentId: string;
    documentNumber: string;
    date: string;
    dueDate: string;
    kind: string;
    debit: string;
    credit: string;
    remaining: string;
  }[];
  party: TicketBalanceRow | null;
  nextCursor: string | null;
  complete: boolean;
  opening?: string;
  activityDebit?: string;
  activityCredit?: string;
}
