import { z } from 'zod';
import { masterDetailsSchema, partyProfileSchema, type MasterDetails } from './master-entry';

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
const refundLeg = z.strictObject({
  date: day,
  amount: money.optional(),
  accountId: id.optional(),
  note: text(500).optional(),
});
const refundPricing = z.strictObject({
  lines: z
    .array(z.strictObject({ line: version, gross: money, supplierCredit: money }))
    .min(1)
    .max(60),
  penaltyBearer: z.enum(['customer', 'agency']).optional(),
  airlinePenalty: money,
  agencyFee: money,
  payoutReference: text(120).optional(),
  backdateReason: text(500).optional(),
});
const refundBreakdown = z.object({
  gross: money,
  supplierCredit: money,
  netCredit: money,
  dueBefore: money,
  dueOffset: money,
  payout: money,
  dueAfter: money,
});
export const ticketRefundTransitionSchema = z.strictObject({
  ...operation,
  expectedVersion: version,
});
export const ticketRefundDraftSchema = z.strictObject({
  saleId: id,
  entryDate: day,
  tickets: z
    .array(z.number().int().min(1).max(60))
    .min(1)
    .max(60)
    .refine((lines) => new Set(lines).size === lines.length, 'Select each ticket only once.'),
  action: z.enum(['not_applied', 'applied']),
  raNumber: text(80).optional(),
  pricing: refundPricing.optional(),
  supplier: refundLeg,
  customer: refundLeg,
});
export const ticketRefundSaveSchema = z.strictObject({
  ...operation,
  expectedVersion: version.optional(),
  draft: ticketRefundDraftSchema,
});
export const ticketRefundDiscardSchema = z.strictObject({ ...operation, expectedVersion: version });
export const ticketRefundListSchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
  cursor: id.optional(),
});
export const ticketRefundSourceQuerySchema = ticketRefundListSchema.pick({ search: true });
const ticketRefundSaleSchema = z.object({
  id,
  number: z.string(),
  issueDate: day,
  customer: z.string(),
  pnr: z.string(),
});
export const ticketRefundSourcesSchema = z.array(ticketRefundSaleSchema);
export const ticketRefundSourceSchema = ticketRefundSaleSchema.extend({
  travelDate: day,
  source: z.string(),
  route: z.string().nullable(),
  sector: z.string(),
  currency,
  customerKind: z.enum(['direct', 'agent']),
  creditLimit: money.nullable(),
  due: money,
  supplierControlAccount: id,
  tickets: z.array(
    z.object({
      line: z.number().int().positive(),
      number: z.string(),
      issuer: z.string(),
      carrier: z.string(),
      passenger: z.string(),
      grossRemaining: money,
      supplierRemaining: money,
      sell: money,
      cost: money,
      tax: money,
    }),
  ),
});
const refundRecord = z.object({
  id,
  reference: z.string(),
  version,
  status: z.enum(['draft', 'submitted', 'approved', 'posted', 'discarded']),
  breakdown: refundBreakdown.nullable(),
  journalId: id.nullable(),
  canReview: z.boolean(),
  canPost: z.boolean(),
  isOwner: z.boolean(),
  receiptNumber: z.string(),
  pnr: z.string(),
  billedTo: z.string(),
  currency,
  draft: ticketRefundDraftSchema,
});
export const ticketRefundRecordSchema = refundRecord;
export const ticketRefundPageSchema = z.object({
  items: z.array(refundRecord),
  nextCursor: id.nullable(),
});
const refundAccount = z.object({ id, code: z.string(), name: z.string() });
export const ticketRefundOptionsSchema = z.object({
  receiveAccounts: z.array(refundAccount),
  paymentAccounts: z.array(refundAccount.extend({ effectiveFrom: day })),
  years: z.array(z.object({ code: z.string(), startDate: day, endDate: day })),
});
export type TicketRefundDraft = z.output<typeof ticketRefundDraftSchema>;
export type TicketRefundSource = z.output<typeof ticketRefundSourceSchema>;
export type TicketRefundSale = z.output<typeof ticketRefundSaleSchema>;
export type TicketRefundRecord = z.output<typeof ticketRefundRecordSchema>;
export type TicketRefundPage = z.output<typeof ticketRefundPageSchema>;
export type TicketRefundOptions = z.output<typeof ticketRefundOptionsSchema>;
const dates = {
  accountingDate: day,
  businessDate: day,
  currency,
  customerId: id,
  backdateReason: z.string().trim().min(10).max(500).optional(),
  notes: text(500).optional(),
};

export const ticketCollectionApprovalSchema = z.strictObject({
  operationId: z.uuid(),
  policyVersionId: z.uuid(),
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});

export const saleCustomerPhoneSchema = z
  .string()
  .trim()
  .max(35)
  .regex(/^\+?[0-9(). -]+$/)
  .refine((value) => /^\d{7,15}$/.test(value.replace(/\D/g, '')));

export const cashCustomerPhoneLookupSchema = z.strictObject({ phone: saleCustomerPhoneSchema });
export const cashCustomerSearchSchema = z.strictObject({ search: text(140) });
export const cashCustomerProfileQuerySchema = z.strictObject({ cursor: id.optional() });

const cashCustomerIdentitySchema = z.object({
  id,
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  active: z.boolean(),
  hasReceipts: z.boolean(),
});
export const cashCustomerMatchesSchema = z.object({
  items: z.array(cashCustomerIdentitySchema),
  hasMore: z.boolean(),
});
export const cashCustomerProfileSchema = z.object({
  customer: cashCustomerIdentitySchema,
  totals: z.object({
    receipts: z.number().int().nonnegative(),
    tickets: z.number().int().nonnegative(),
    lastPurchase: day.nullable(),
  }),
  routes: z.array(
    z.object({
      sector: z.string(),
      tickets: z.number().int().nonnegative(),
      lastTravel: day.nullable(),
    }),
  ),
  items: z.array(
    z.object({
      id,
      number: z.string(),
      kind: z.enum(['sale', 'receipt']),
      status: z.enum(['draft', 'submitted', 'approved', 'posting', 'posted', 'cancelled']),
      date: day,
      travelDate: day.nullable(),
      sector: z.string().nullable(),
      route: z.string().nullable(),
      tickets: z.number().int().nonnegative(),
      currency,
      amount: money.nullable(),
    }),
  ),
  nextCursor: id.nullable(),
});
export type CashCustomerMatches = z.output<typeof cashCustomerMatchesSchema>;
export type CashCustomerProfile = z.output<typeof cashCustomerProfileSchema>;

export const ticketSaleDraftSchema = z.strictObject({
  ...dates,
  kind: z.literal('sale'),
  customerPhone: saleCustomerPhoneSchema.nullish(),
  branchId: id.optional(),
  settlement: z.literal('supplier_credit'),
  supplierId: id,
  routeId: id.optional(),
  sourceId: id.optional(),
  route: text(80).optional(),
  purchaseSource: text(80),
  settlementReference: text(100),
  pnr: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9]{1,6}$/, 'Enter up to six letters or digits.')
    .toUpperCase(),
  sector: text(80),
  travelDate: day,
  salesperson: text(120).optional(),
  issuedByStaff: text(120).optional(),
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
          .regex(/^[0-9]{8,13}$/, 'Enter 8 to 13 digits.'),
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

export const supplierPaymentDraftSchema = ticketReceiptDraftSchema
  .omit({ customerId: true, payer: true })
  .extend({
    kind: z.literal('supplier_payment'),
    supplierId: id,
    payments: z
      .array(ticketReceiptDraftSchema.shape.payments.element.extend({ reference: text(120) }))
      .length(1),
  });
export type SupplierPaymentDraft = z.output<typeof supplierPaymentDraftSchema>;
export const supplierCorrectionDraftSchema = z.strictObject({
  kind: z.literal('supplier_correction'),
  originalPaymentId: id,
  accountingDate: day,
  backdateReason: dates.backdateReason,
  mode: z.enum(['partial', 'full_remaining']),
  reason: z.string().trim().min(10).max(500),
  evidenceReference: text(120),
  allocations: z
    .array(z.strictObject({ allocationId: id, amount: positive }))
    .min(1)
    .max(60),
});
export type SupplierCorrectionDraft = z.output<typeof supplierCorrectionDraftSchema>;
export interface CorrectableAllocation {
  id: string;
  itemId: string;
  saleNumber: string;
  amount: string;
  available: string;
}
export interface PaymentCorrectionLink {
  id: string;
  number: string | null;
  date: string;
  status: string;
  amount: string | null;
}
export const supplierItemQuerySchema = z.strictObject({
  asOf: day.optional(),
  search: z.string().trim().max(100).optional(),
});
export interface SupplierPayableItem {
  id: string;
  documentId: string;
  documentNumber: string;
  recognitionDate: string;
  dueDate: string;
  faceAmount: string;
  remaining: string;
  reference: string;
}
const saleEntryDraftSchema = ticketSaleDraftSchema.extend({ supplierId: id.optional() });
export const ticketSaleEditDraftSchema = saleEntryDraftSchema.extend({
  settlementReference: ticketSaleDraftSchema.shape.settlementReference.or(z.literal('')),
});
export const ticketDraftSchema = z.discriminatedUnion('kind', [
  saleEntryDraftSchema,
  ticketReceiptDraftSchema,
  supplierPaymentDraftSchema,
  supplierCorrectionDraftSchema,
]);
export const collectionPlanSchema = ticketReceiptDraftSchema.pick({ payer: true, payments: true });
export type CollectionPlan = z.output<typeof collectionPlanSchema>;
export const receivingMappingSchema = z.strictObject({
  ...operation,
  accountId: id,
  effectiveFrom: day,
  defaultCash: z.boolean(),
});
export const ticketCreateSchema = z.strictObject({
  ...operation,
  draft: ticketDraftSchema,
  collectionPlan: collectionPlanSchema.optional(),
  planSource: z
    .strictObject({ saleId: id, revision: version, expectedOutstanding: positive.optional() })
    .optional(),
});
export const walkInSaleDraftSchema = saleEntryDraftSchema.omit({ customerId: true });
export const walkInSaleCreateSchema = z.strictObject({
  ...operation,
  createWalkInCustomer: z.literal(true),
  draft: walkInSaleDraftSchema,
  collectionPlan: collectionPlanSchema.optional(),
});
export const recordedSaleDraftSchema = saleEntryDraftSchema.omit({
  supplierId: true,
  settlementReference: true,
});
export const recordedWalkInSaleDraftSchema = recordedSaleDraftSchema.omit({ customerId: true });
export const recordSaleSchema = ticketCreateSchema.omit({ planSource: true }).extend({
  recordReceipt: z.literal(true),
  draft: recordedSaleDraftSchema,
});
export const recordWalkInSaleSchema = walkInSaleCreateSchema.extend({
  recordReceipt: z.literal(true),
  draft: recordedWalkInSaleDraftSchema,
});
export type WalkInSaleCreate = z.output<
  typeof walkInSaleCreateSchema | typeof recordWalkInSaleSchema
>;
export const confirmedTicketVoucherSchema = ticketCreateSchema
  .omit({ collectionPlan: true })
  .extend({
    postVoucher: z.literal(true),
    draft: z.union([ticketReceiptDraftSchema, supplierPaymentDraftSchema]),
  })
  .refine((input) => input.draft.kind === 'receipt' || !input.planSource, {
    path: ['planSource'],
    error: 'Only a customer receipt can use a collection plan.',
  });
export const ticketDocumentCreateSchema = z.union([
  confirmedTicketVoucherSchema,
  ticketCreateSchema,
  walkInSaleCreateSchema,
  recordSaleSchema,
  recordWalkInSaleSchema,
]);
export const receiptCorrectionSchema = z.strictObject({
  ...operation,
  correctReceipt: z.literal(true),
  expectedVersion: version,
  customerName: text(120),
  reason: z.string().trim().min(10).max(300),
  draft: ticketSaleDraftSchema,
  collectionPlan: collectionPlanSchema.optional(),
});
export const ticketReviseSchema = z.union([
  ticketCreateSchema.extend({ expectedVersion: version }),
  receiptCorrectionSchema,
]);
export const ticketVersionSchema = z.strictObject({ ...operation, expectedVersion: version });
export const ticketApprovalSchema = ticketVersionSchema.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  executor: z.enum(['preparer', 'approver']),
});
const partyCode = z
  .string()
  .trim()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/);

const directoryCodePrefixes = {
  agent: 'AGT',
  direct: 'CUS',
  supplier: 'SUP',
  route: 'RTE',
  sector: 'SEC',
  source: 'SRC',
  hotel: 'HTL',
} as const;

export function ticketDirectoryCode(kind: keyof typeof directoryCodePrefixes, operationId: string) {
  const suffix = BigInt('0x' + operationId.replaceAll('-', ''))
    .toString(36)
    .toUpperCase();
  return directoryCodePrefixes[kind] + '-' + suffix;
}

export const ticketPartySchema = z.strictObject({
  ...operation,
  kind: z.enum(['agent', 'direct', 'supplier']),
  code: partyCode.optional(),
  name: text(140),
  termsDays: z.number().int().min(0).max(365),
  creditLimit: money.nullable(),
  phone: text(35).optional(),
  profile: partyProfileSchema.optional(),
  expectedProfileVersion: z.number().int().nonnegative().optional(),
});
export const ticketIdSchema = z.strictObject({ id });
const compareDates = { from: day, to: day };
const compareRange = ({ from, to }: { from: string; to: string }) =>
  to >= from && Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z') <= 365 * 86400000;
const compareRangeError = {
  path: ['to'],
  error: 'Choose an accounting date range of up to 366 days.',
};
const compareSourceKey = z
  .string()
  .max(87)
  .refine(
    (value) =>
      (value.startsWith('master:') && z.uuid().safeParse(value.slice(7)).success) ||
      (value.startsWith('legacy:') && value.slice(7).trim().length > 0),
  );

export const ticketCompareDatesSchema = z
  .strictObject(compareDates)
  .refine(compareRange, compareRangeError);
export const ticketCompareQuerySchema = z
  .strictObject({ ...compareDates, source: compareSourceKey.optional() })
  .refine(compareRange, compareRangeError);
export const ticketCompareSourcesSchema = z
  .array(
    z.strictObject({
      key: compareSourceKey,
      label: z.string().min(1).max(135),
    }),
  )
  .max(1500);
const ticketCompareRow = z.strictObject({
  id,
  documentId: id,
  receiptNumber: z.string().min(1).max(100),
  date: day,
  ticketNumber: z.string().regex(/^\d{8,18}$/),
  issuer: z.string().regex(/^[A-Z0-9]{2,3}$/),
  source: z.string().min(1).max(80),
  currency,
  cost: money,
});
export const ticketCompareDatabaseSchema = z.strictObject({
  currency,
  rows: z.array(ticketCompareRow).max(5000),
});
export const ticketRefundCompareDatabaseSchema = z.strictObject({
  currency,
  rows: z
    .array(
      ticketCompareRow.extend({
        refundId: id,
        refundReference: z.string().min(1).max(100),
        cost: money.nullable(),
        amountIssue: z.enum(['missing', 'combined']).nullable(),
      }),
    )
    .max(5000),
});
export type TicketCompareDates = z.output<typeof ticketCompareDatesSchema>;
export type TicketCompareQuery = z.output<typeof ticketCompareQuerySchema>;
export type TicketCompareSources = z.output<typeof ticketCompareSourcesSchema>;
export type TicketCompareDatabase = z.output<typeof ticketCompareDatabaseSchema>;
export type TicketCompareDatabaseRow = TicketCompareDatabase['rows'][number];
export type TicketRefundCompareDatabase = z.output<typeof ticketRefundCompareDatabaseSchema>;
export type TicketRefundCompareRow = TicketRefundCompareDatabase['rows'][number];
export const ticketMasterKindSchema = z.enum(['carrier', 'route', 'sector', 'source', 'hotel']);
const masterCode = text(40)
  .regex(/^[a-z0-9][a-z0-9/._-]*$/i)
  .transform((value) => value.toUpperCase());
export const ticketMasterCreateSchema = z
  .strictObject({
    ...operation,
    kind: ticketMasterKindSchema,
    code: masterCode.optional(),
    name: text(80),
    sector: text(80).optional(),
    active: z.boolean().optional(),
    details: masterDetailsSchema.optional(),
  })
  .refine((entry) => !entry.details?.supplierId || entry.kind === 'source', {
    path: ['details', 'supplierId'],
    error: 'Select a supplier only for a purchase source.',
  })
  .refine((entry) => entry.kind !== 'carrier' || entry.code !== undefined, {
    path: ['code'],
    error: 'Enter the airline code used on tickets.',
  })
  .refine((entry) => (entry.kind === 'route') === (entry.sector !== undefined), {
    path: ['sector'],
    error: 'Enter the sector for a route.',
  });
// ADR-028 uses distinct request shapes so protected values cannot be overwritten.
export const routinePartySchema = ticketPartySchema
  .pick({
    operationId: true,
    code: true,
    name: true,
    phone: true,
  })
  .extend({ kind: z.enum(['agent', 'direct']), id: id.optional() })
  .refine((entry) => !entry.id || entry.code !== undefined, { path: ['code'] });
export const routineMasterSchema = ticketMasterCreateSchema
  .safeExtend({
    active: z.never().optional(),
    details: masterDetailsSchema
      .omit({
        costPrice: true,
        sellPrice: true,
        taxAmount: true,
        taxPercent: true,
        accountId: true,
        supplierId: true,
      })
      .optional(),
    id: id.optional(),
    expectedVersion: version.optional(),
  })
  .refine((entry) => Boolean(entry.id) === Boolean(entry.expectedVersion))
  .refine((entry) => !entry.id || entry.code !== undefined, { path: ['code'] });
export const routinePartyFormSchema = ticketPartySchema.extend({
  id: id.optional(),
  kind: z.enum(['agent', 'direct']),
});
export const routineEntrySchema = z.union([routinePartySchema, routineMasterSchema]);
export const ticketMasterQuerySchema = z.strictObject({
  kind: ticketMasterKindSchema,
  search: z.string().trim().max(80).optional(),
  includeInactive: z.literal('true').optional(),
  after: text(40).optional(),
});
export const ticketMasterEditSchema = ticketMasterCreateSchema.safeExtend({
  id,
  code: masterCode,
  expectedVersion: version,
});
export type TicketMasterKind = z.output<typeof ticketMasterKindSchema>;
export interface TicketMasterEntry {
  id: string;
  kind: TicketMasterKind;
  code: string;
  name: string;
  sector: string | null;
  active?: boolean;
  version?: number;
  details?: MasterDetails;
}
const receiptOption = z.object({
  id,
  kind: ticketMasterKindSchema,
  code: text(40),
  name: text(80),
  sector: text(80).nullable(),
  details: z
    .object({
      carrierId: masterDetailsSchema.shape.carrierId,
      sectorId: masterDetailsSchema.shape.sectorId,
      flightType: masterDetailsSchema.shape.flightType,
      costPrice: masterDetailsSchema.shape.costPrice,
      sellPrice: masterDetailsSchema.shape.sellPrice,
      taxAmount: masterDetailsSchema.shape.taxAmount,
    })
    .optional(),
});
export const ticketReceiptOptionsSchema = z.strictObject({
  sources: z.array(receiptOption).max(250),
  routes: z.array(receiptOption).max(250),
  carriers: z.array(receiptOption).max(250),
  sectors: z.array(receiptOption).max(250),
});
export type TicketReceiptOptions = z.output<typeof ticketReceiptOptionsSchema>;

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
  kind: z.enum(['sale', 'receipt', 'supplier_payment', 'supplier_correction']).optional(),
  search: z.string().trim().max(100).optional(),
  cursor: id.optional(),
  from: day.optional(),
  to: day.optional(),
});

const saleRegisterStatus = z.enum([
  'draft',
  'submitted',
  'approved',
  'posted',
  'cancelled',
  'posting',
]);
const passengerCategory = z.enum(['adult', 'child', 'infant']);
const saleRegisterPage = z
  .string()
  .regex(/^[1-9]\d{0,4}$/)
  .transform(Number);
const saleRegisterTotal = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,4})?$/);
export const ticketSaleRegisterQuerySchema = z
  .strictObject({
    from: day.optional(),
    to: day.optional(),
    sector: text(80).optional(),
    carrier: text(3).optional(),
    source: text(80).optional(),
    flight: text(16).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9+(). -]{3,35}$/)
      .refine((value) => value.replace(/\D/g, '').length >= 3)
      .optional(),
    pnr: text(35).optional(),
    customerId: id.optional(),
    partyKind: z.enum(['agent', 'direct']).optional(),
    status: z.union([saleRegisterStatus, z.literal('pending_accounting')]).optional(),
    receiptNumber: text(80).optional(),
    ticket: z
      .string()
      .trim()
      .regex(/^\d{3,18}$/)
      .optional(),
    category: passengerCategory.optional(),
    preparer: z.literal('me').optional(),
    page: saleRegisterPage.optional(),
    includeSnapshot: z.boolean().optional(),
    sort: z.enum(['newest', 'oldest']).optional(),
    focusId: id.optional(),
    pageSize: z.enum(['25', '50', '100']).transform(Number).optional(),
  })
  .refine(
    (input) =>
      (!input.from && !input.to) ||
      (!!input.from && !!input.to && compareRange({ from: input.from, to: input.to })),
    compareRangeError,
  );

export const ticketSaleRegisterSchema = z.strictObject({
  snapshot: z.string().optional(),
  savedOutsideFilters: id.nullish(),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]),
  items: z
    .array(
      z.strictObject({
        id,
        currency,
        documentNumber: z.string().nullable(),
        accountingDate: day,
        customer: z.string(),
        contactPhone: z.string().nullable(),
        sector: z.string(),
        source: z.string(),
        pnr: z.string(),
        status: saleRegisterStatus,
        preparedBy: z.string().nullable(),
        selling: saleRegisterTotal,
        cost: saleRegisterTotal.nullable(),
        collected: money.nullable(),
        outstanding: money.nullable(),
        tickets: z
          .array(
            z.strictObject({
              number: z.string(),
              category: passengerCategory,
              carrier: z.string(),
              flight: z.string().nullable(),
              sell: money,
              cost: money.nullable(),
            }),
          )
          .max(60),
      }),
    )
    .max(100),
});
export type TicketSaleRegisterQuery = z.output<typeof ticketSaleRegisterQuerySchema>;
export type TicketSaleRegister = z.output<typeof ticketSaleRegisterSchema>;

export type TicketDraft = z.output<typeof ticketDraftSchema>;
export type TicketSaleDraft = z.output<typeof saleEntryDraftSchema>;
export type TicketReceiptDraft = z.output<typeof ticketReceiptDraftSchema>;
export type TicketPartyInput = z.output<typeof ticketPartySchema>;
export type TicketReportQuery = z.output<typeof ticketReportQuerySchema>;

export interface TicketDocument {
  id: string;
  kind: 'sale' | 'receipt' | 'supplier_payment' | 'supplier_correction';
  status: 'draft' | 'submitted' | 'approved' | 'posted' | 'cancelled' | 'posting';
  version: number;
  revision: number;
  documentNumber: string | null;
  journalId: string | null;
  accountingDate: string;
  currency: string;
  customerId: string | null;
  supplierId?: string | null;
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
export interface CollectionSource {
  id: string;
  customerId: string;
  customer: string;
  documentNumber: string;
  amount: string;
  outstanding: string;
  revision: number;
  canOpenSource: boolean;
  plan: CollectionPlan | null;
}
export interface ReceiptEditInfo {
  canEdit: boolean;
  canAdjustAmounts: boolean;
  canAdjustCollection: boolean;
  collected?: string | null;
  payments?: {
    voucherId: string;
    method: string;
    account: string;
    valueDate: string;
    reference?: string | null;
    amount: string;
  }[];
  changes: {
    version: number;
    time: string;
    editor: string;
    reason: string;
    journalId?: string | null;
    fields: { label: string; before: string | null; after: string | null }[];
  }[];
}
export interface TicketDetail {
  receiptEdit?: ReceiptEditInfo;
  accountLabels?: Record<string, string> | null;
  originalCollectionPlan?: CollectionPlan | null;
  collectionPlan?:
    | (CollectionPlan & {
        voucherId: string | null;
        cancelledVouchers?: string[];
        hasActiveVoucher?: boolean;
      })
    | null;
  paymentHistory?: { id: string; reference: string; date: string; amount: string }[];
  correctable?: CorrectableAllocation[];
  corrections?: PaymentCorrectionLink[];
  allocationLabels?: Record<string, string>;
  allocationSources?: Record<string, string>;
  document: TicketDocument;
  draft: TicketSaleView | TicketReceiptDraft | SupplierPaymentDraft | SupplierCorrectionDraft;
  history: { action: string; actorId: string; actorName?: string | null; occurredAt: string }[];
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
  supplierAccount?: { id: string; code: string; name: string } | null;
  supplierSources?: {
    id: string;
    name: string;
    supplierId: string;
    supplierName: string;
    active: boolean;
    approved: boolean;
  }[];
  branches?: { id: string; code: string; name: string }[];
  currency: string;
  customers: TicketParty[];
  suppliers: TicketParty[];
  accounts: {
    id: string;
    method: 'cash' | 'bank';
    name: string;
    code: string;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    mappingFrom?: string;
    defaultCash?: boolean;
  }[];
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
export interface DebtAccountBalance {
  id: string;
  code: string;
  name: string;
  status: string;
  side: 'receivable' | 'payable' | 'conflict';
  valuation: boolean;
  opening: string;
  debit: string;
  credit: string;
  closing: string;
  ticket: string | null;
  otherSupported: string | null;
  difference: string | null;
  ticketDifference: string | null;
  unsupported: { source: string; documentType: string; balance: string }[];
  matched: boolean;
}

export interface DebtCoverage {
  configured: boolean;
  numerical: 'matched' | 'difference' | 'classification_conflict' | 'unavailable';
  book: string | null;
  ticket: string;
  difference: string | null;
  sourceCoverage: 'ticket_only';
  catalogueOpening: 'unverified';
  ageing: {
    notDue: string;
    dueToday: string;
    days1To30: string;
    days31To60: string;
    over60: string;
    unknown: string;
  };
}

export const ticketIssuanceQuerySchema = z.strictObject({
  date: day,
  branch: z.union([id, z.literal('unassigned')]).optional(),
});
const ticketIssuanceAirline = z.strictObject({
  code: z.union([z.string().regex(/^[A-Z0-9]{2,3}$/), z.literal('Unknown')]),
  count: z.int().positive(),
});
const ticketIssuanceBreakdown = {
  total: z.int().positive(),
  airlines: z.array(ticketIssuanceAirline),
};
export const ticketIssuanceSummarySchema = z.strictObject({
  branches: z.array(z.strictObject({ id, code: z.string(), name: z.string() })),
  date: day,
  total: z.int().nonnegative(),
  airlines: z.array(ticketIssuanceAirline),
  agents: z.array(
    z.strictObject({
      ...ticketIssuanceBreakdown,
      id: id.nullable(),
      kind: z.enum(['agent', 'direct', 'unrecorded']),
      label: z.string(),
    }),
  ),
  staff: z.array(
    z.strictObject({
      ...ticketIssuanceBreakdown,
      label: z.string().nullable(),
    }),
  ),
});
export type TicketIssuanceQuery = z.output<typeof ticketIssuanceQuerySchema>;
export type TicketIssuanceSummary = z.output<typeof ticketIssuanceSummarySchema>;

const analyticsDecimal = z.string().regex(/^\d+(?:\.\d+)?$/);
const salesSlice = z.strictObject({
  label: z.string(),
  category: z.enum(['named', 'other', 'unrecorded']),
  amount: analyticsDecimal,
  tickets: z.int().nonnegative(),
  share: analyticsDecimal,
  through: analyticsDecimal,
});
const salesPeriod = z.strictObject({
  from: day,
  to: day,
  amount: analyticsDecimal,
  tickets: z.int().nonnegative(),
  average: analyticsDecimal.nullable(),
  agentShare: analyticsDecimal.nullable(),
  buckets: z
    .array(
      z.strictObject({
        date: day,
        amount: analyticsDecimal,
        tickets: z.int().nonnegative(),
        height: analyticsDecimal,
      }),
    )
    .max(31),
  agents: z.array(salesSlice).max(7),
  staff: z.array(salesSlice).max(7),
  airlines: z.array(salesSlice).max(7),
});
export const dashboardSalesInsightsSchema = z.strictObject({
  weekly: salesPeriod,
  monthly: salesPeriod,
  yearly: salesPeriod,
});
export type DashboardSalesInsights = z.output<typeof dashboardSalesInsightsSchema>;
export type SalesInsightPeriod = z.output<typeof salesPeriod>;

export interface TicketDashboard extends TicketReportMeta {
  salesInsights?: DashboardSalesInsights;
  configured: boolean;
  missing: string[];
  complete: boolean;
  branchDebt?:
    { branchId: string | null; name: string; receivable: string; payable: string }[] | null;
  debtAccounts: DebtAccountBalance[] | null;
  debtCoverage: { receivable: DebtCoverage; payable: DebtCoverage };
  cashBankBalance: string | null;
  customerReceivables: string;
  outstandingPayables: string;
  totalBalance: string | null;
  netAfterPayables: string | null;
  cashAccounts: {
    id: string;
    code: string;
    name: string;
    method: string;
    accountCurrency: string | null;
    active: boolean;
    mapped: boolean;
    opening: string;
    debit: string;
    credit: string;
    correction: string;
    balance: string;
  }[];
  sales: { count: number; amount: string };
  collections: { count: number; amount: string };
  reconciliation: {
    arGl: string | null;
    arDifference: string | null;
    apGl: string | null;
    apDifference: string | null;
  };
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
  sideCoverage: DebtCoverage;
  companyNumerical: DebtCoverage['numerical'];
  closing?: string;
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
    runningBalance?: string;
  }[];
  party: TicketBalanceRow | null;
  nextCursor: string | null;
  complete: boolean;
  opening?: string;
  activityDebit?: string;
  activityCredit?: string;
}
