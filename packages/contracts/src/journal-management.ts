import { z } from 'zod';
import { commercialDraftSchema } from './commercial-vouchers';

const id = z.uuid().transform((value) => value.toLowerCase());
const date = z.iso.date().refine((value) => !value.startsWith('0000-'));
const narrative = z.string().trim().min(1).max(500);
const reason = z.string().trim().min(10).max(500);
const revision = z.number().int().positive().max(2147483647);

export const journalDraftLineSchema = z.strictObject({
  accountId: id,
  direction: z.enum(['debit', 'credit']),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/)
    .refine((amount) => /[1-9]/.test(amount)),
  classification: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
  branchId: id.optional(),
  departmentId: id.optional(),
  costCentreId: id.optional(),
  profitCentreId: id.optional(),
  salesChannelId: id.optional(),
  productLineId: id.optional(),
  projectId: id.optional(),
  sourceLineId: z.string().trim().min(1).max(128).optional(),
  description: narrative.optional(),
  payee: z.string().trim().min(1).max(160).optional(),
  payer: z.string().trim().min(1).max(160).optional(),
});

export const journalDraftSchema = z.strictObject({
  voucherKind: z.enum(['contra', 'payment', 'receive']).optional(),
  businessDate: date.optional(),
  accountingDate: date.optional(),
  description: narrative.optional(),
  backdateReason: reason.optional(),
  branchId: id.optional(),
  lines: z.array(journalDraftLineSchema).max(250).default([]),
});

const mutation = { operationId: id, expectedVersion: revision };
export const createJournalDraftSchema = z.strictObject({
  operationId: id,
  draft: journalDraftSchema,
});
const directFields = { operationId: id, checkOnly: z.boolean().optional() };
export const directVoucherSchema = z.union([
  z.strictObject({ ...directFields, draft: journalDraftSchema }),
  z.strictObject({
    ...directFields,
    invoice: commercialDraftSchema.refine(
      (invoice) => invoice.kind === 'hotel' || invoice.kind === 'incentive',
    ),
    backdateReason: reason.optional(),
  }),
]);
export type DirectVoucherInput = z.output<typeof directVoucherSchema>;
export interface DirectVoucherOptions {
  kinds: string[];
  approvalKinds?: string[];
  limits?: Record<string, string>;
  splitPayments?: boolean;
  accounts?: Record<string, string>;
}
export interface DirectVoucherResult {
  workflowId: string;
  journalId: string;
  journalNumber: string;
  invoiceId?: string;
}
export const reviseJournalDraftSchema = z.strictObject({ ...mutation, draft: journalDraftSchema });
export const reversalDraftSchema = z.strictObject({ accountingDate: date, reason });
export const createJournalReversalSchema = z.strictObject({
  operationId: id,
  originalJournalId: id,
  draft: reversalDraftSchema,
});
export const reviseJournalReversalSchema = z.strictObject({
  ...mutation,
  draft: reversalDraftSchema,
});
export const journalMutationSchema = z.strictObject(mutation);
export const journalReasonSchema = z.strictObject({ ...mutation, reason });

export const journalApprovalSchema = z.strictObject({
  ...mutation,
  revision,
  reviewId: id,
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
  executor: z.enum(['preparer', 'approver']).default('preparer'),
});

const limit = z
  .string()
  .regex(/^[1-9]\d{0,2}$/)
  .transform(Number)
  .pipe(z.number().int().max(100));
const page = { limit: limit.optional(), cursor: z.string().min(12).max(4096).optional() };
export const journalWorkflowListSchema = z.strictObject({
  paymentSearch: z.string().trim().min(1).max(100).optional(),
  limit: limit.optional(),
  cursor: id.optional(),
  status: z.literal('submitted').optional(),
  voucherKind: z.enum(['journal', 'contra', 'payment', 'receive']).optional(),
});
export const receiveVoucherQuerySchema = z
  .strictObject({
    limit: limit.optional(),
    cursor: id.optional(),
    from: date.optional(),
    to: date.optional(),
    receiveTo: id.optional(),
    creditAccount: id.optional(),
    preparer: id.optional(),
    cancelled: z.enum(['yes', 'no']).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['to'],
    error: 'The end date must follow or equal the start date.',
  });
export const contraAccountQuerySchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
});
export const journalPathSchema = z.strictObject({ id });
export const journalRevisionPathSchema = z.strictObject({
  id,
  revision: z.coerce.number().int().positive().max(2147483647),
});
export const journalReviewPathSchema = z.strictObject({ id, reviewId: id });
export const journalReconciliationSchema = z.strictObject({ operationId: id });

export const ledgerDateRangeSchema = z
  .strictObject({ from: date, to: date, ...page })
  .refine(({ from, to }) => from <= to, {
    error: 'The end date must follow or equal the start date',
  });
export const accountLedgerQuerySchema = z
  .strictObject({ from: date, to: date, accountId: id, ...page })
  .refine(({ from, to }) => from <= to, {
    error: 'The end date must follow or equal the start date',
  });

export const postedJournalSearchSchema = z.strictObject({
  search: z.string().trim().min(3).max(100),
});

export type JournalDraft = z.output<typeof journalDraftSchema>;
export type ContraAccountQuery = z.output<typeof contraAccountQuerySchema>;
export type ReceiveVoucherQuery = z.output<typeof receiveVoucherQuerySchema>;
export type ReversalDraft = z.output<typeof reversalDraftSchema>;
export type JournalMutation = z.output<typeof journalMutationSchema>;
export type JournalApproval = z.output<typeof journalApprovalSchema>;
export type JournalReason = z.output<typeof journalReasonSchema>;
export type LedgerDateRange = z.output<typeof ledgerDateRangeSchema>;
export type AccountLedgerQuery = z.output<typeof accountLedgerQuerySchema>;

export type JournalWorkflowStatus =
  'draft' | 'submitted' | 'approved' | 'rejected' | 'cancelled' | 'posting' | 'posted';

export interface JournalWorkflowSummary {
  readonly paymentTotal?: string | null;
  readonly payees?: string | null;
  readonly fundingAccounts?: string | null;
  readonly id: string;
  readonly kind: 'post' | 'reverse';
  readonly originalJournalId: string | null;
  readonly postedJournalId: string | null;
  readonly status: JournalWorkflowStatus;
  readonly version: number;
  readonly revision: number;
  readonly description?: string | null;
  readonly accountingDate?: string | null;
  readonly voucherKind?: 'contra' | 'payment' | 'receive' | null;
  readonly journalNumber?: string | null;
}

export interface ContraAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ReceiveVoucherRow {
  readonly id: string;
  readonly date: string;
  readonly number: string | null;
  readonly description: string;
  readonly status: JournalWorkflowStatus;
  readonly debitAccount: string;
  readonly creditAccounts: string;
  readonly amount: string;
  readonly currency: string;
  readonly preparer: string | null;
}

export interface ReceiveVoucherRegister {
  readonly items: readonly ReceiveVoucherRow[];
  readonly total: number;
  readonly nextCursor: string | null;
}

export interface ReceiveVoucherOptions {
  readonly splitAllowed?: boolean;
  readonly debitAccounts: readonly ContraAccount[];
  readonly creditAccounts: readonly ContraAccount[];
  readonly preparers: readonly { id: string; name: string }[];
}

export interface JournalReviewSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly workflowVersion: number;
  readonly draft: JournalDraft | ReversalDraft;
  readonly digest: string;
  readonly requestHash: string;
  readonly effectHash: string | null;
  readonly issues: readonly string[];
  readonly effect: Readonly<Record<string, unknown>> | null;
}

export interface JournalApprovalContext {
  readonly preparer: { readonly id: string; readonly name: string };
  readonly approver: { readonly id: string; readonly name: string } | null;
  readonly executor: { readonly id: string; readonly name: string } | null;
  readonly expiresAt: string | null;
  readonly expired: boolean;
  readonly eligibleExecutors: readonly {
    readonly value: 'preparer' | 'approver';
    readonly actorId: string;
    readonly name: string;
  }[];
}

export interface LedgerPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface LedgerTotals {
  readonly opening: string;
  readonly periodDebit: string;
  readonly periodCredit: string;
  readonly closing: string;
}

export interface TrialBalanceAmounts {
  readonly openingDebit: string;
  readonly openingCredit: string;
  readonly periodDebit: string;
  readonly periodCredit: string;
  readonly closingDebit: string;
  readonly closingCredit: string;
}
