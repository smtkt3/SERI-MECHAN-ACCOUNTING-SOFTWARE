import { z } from 'zod';
import { MonetaryAmountStringSchema } from './money';
import { commercialSaveSchema } from './commercial-vouchers';

export const approvalModeSchema = z.enum(['standard', 'custom', 'strict']);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;
export const paymentApprovalKinds = [
  'payment',
  'contra',
  'journal',
  'supplier_payment',
  'supplier_correction',
  'refund',
  'supplier_bill',
  'sale',
  'receipt',
  'receive',
  'advance',
  'apply',
  'ancillary',
  'reissue',
] as const;
export const paymentApprovalKindSchema = z.enum(paymentApprovalKinds);
const reviewerId = z.uuid().transform((value) => value.toLowerCase());
const positiveCap = MonetaryAmountStringSchema.refine((s) => !s.startsWith('-') && /[1-9]/.test(s));
export const staffDecisionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('review') }),
  z.strictObject({ mode: z.literal('direct'), dailyLimit: positiveCap.optional() }),
  z.strictObject({
    mode: z.literal('limit'),
    limit: positiveCap,
    dailyLimit: positiveCap.optional(),
  }),
]);
export type StaffDecision = z.infer<typeof staffDecisionSchema>;
const staffRulesSchema = z
  .array(z.strictObject({ staffId: reviewerId, decision: staffDecisionSchema }))
  .max(500)
  .refine(
    (rows) => new Set(rows.map((r) => r.staffId)).size === rows.length,
    'Duplicate staff decision.',
  );
const approvalTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(48),
  decisions: z
    .partialRecord(paymentApprovalKindSchema, staffDecisionSchema)
    .refine((d) => Object.keys(d).length > 0, 'Choose editable transactions.'),
});
export type ApprovalTemplate = z.infer<typeof approvalTemplateSchema>;
export const paymentApprovalRuleSchema = z
  .strictObject({
    kind: paymentApprovalKindSchema,
    primaryId: reviewerId,
    staffRules: staffRulesSchema.optional(),
    notifyOwner: z.boolean().optional(),
    restrictions: z
      .array(
        z.strictObject({
          target: z.enum(['staff', 'role', 'branch']),
          targetId: reviewerId,
          limit: MonetaryAmountStringSchema.refine(
            (v) => !v.startsWith('-') && /[1-9]/.test(v),
          ).nullable(),
        }),
      )
      .max(100)
      .optional(),
    fallbackId: reviewerId.nullable(),
    assignment: z
      .strictObject({
        target: z.enum(['staff', 'role', 'branch']),
        targetId: reviewerId,
        reviewerId,
      })
      .nullable()
      .optional(),
    delegation: z
      .strictObject({
        reviewerId,
        until: z.iso.datetime({ offset: true }),
        limit: MonetaryAmountStringSchema.refine((v) => !v.startsWith('-') && /[1-9]/.test(v)),
      })
      .nullable()
      .optional(),
    secondId: reviewerId.nullable(),
    secondFrom: MonetaryAmountStringSchema.refine(
      (amount) => !amount.startsWith('-') && /[1-9]/.test(amount),
    ).nullable(),
    escalateAfterHours: z.number().int().min(1).max(168),
    emailEnabled: z.boolean(),
  })
  .refine(
    ({ primaryId, fallbackId, secondId, delegation, assignment }) =>
      (!assignment ||
        ![primaryId, fallbackId, secondId, delegation?.reviewerId].includes(
          assignment.reviewerId,
        )) &&
      (!delegation || ![primaryId, fallbackId, secondId].includes(delegation.reviewerId)) &&
      primaryId !== fallbackId &&
      (!secondId || (secondId !== primaryId && secondId !== fallbackId)),
    { error: 'Select different reviewers.' },
  )
  .refine(({ secondId, secondFrom }) => (secondId === null) === (secondFrom === null), {
    error: 'Specify both a second reviewer and the threshold.',
  });
export const ownerPostingKinds = [
  'payment',
  'contra',
  'journal',
  'supplier_payment',
  'supplier_bill',
  'receive',
  'receipt',
  'sale',
] as const;
export const postingGateSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('direct') }),
  z.strictObject({ mode: z.literal('review') }),
  z.strictObject({
    mode: z.literal('limit'),
    limit: MonetaryAmountStringSchema.refine((v) => !v.startsWith('-') && /[1-9]/.test(v)),
  }),
]);
export const ownerPostingPolicySchema = z.record(
  z.enum(ownerPostingKinds),
  z.strictObject({ owner: postingGateSchema, staff: postingGateSchema }),
);
export type OwnerPostingPolicy = z.infer<typeof ownerPostingPolicySchema>;
export interface CompanyOwnership {
  name: string;
  userId: string;
  isOwner: boolean;
  configured: boolean;
  subscribed: boolean;
  active: number;
  reserved: number;
  seats: number | null;
  version: number;
  policy: OwnerPostingPolicy;
  candidates: { id: string; name: string }[];
  transfer: null | { name: string; expires: string; canAccept: boolean };
  changes: { name: string; action: string; at: string; version: number }[];
}
const ownerCommand = { expectedVersion: z.number().int().nonnegative().max(2147483646) };
export const companyOwnerCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...ownerCommand,
    action: z.literal('configure'),
    policy: ownerPostingPolicySchema,
  }),
  z.strictObject({ ...ownerCommand, action: z.literal('nominate'), successor: z.uuid() }),
  z.strictObject({ ...ownerCommand, action: z.literal('accept') }),
  z.strictObject({ ...ownerCommand, action: z.literal('cancel') }),
]);
export const routingSaveSchema = z
  .strictObject({
    expectedRevision: z.number().int().min(0).max(2147483646),
    enabled: z.boolean(),
    mode: approvalModeSchema.optional(),
    templates: z
      .array(approvalTemplateSchema)
      .max(30)
      .refine(
        (list) => new Set(list.map((t) => t.name.toLowerCase())).size === list.length,
        'Duplicate template name.',
      )
      .optional(),
    rules: z.array(paymentApprovalRuleSchema).length(paymentApprovalKinds.length),
  })
  .refine(
    ({ rules }) => new Set(rules.map(({ kind }) => kind)).size === paymentApprovalKinds.length,
    { error: 'Configure one rule for each payment type.' },
  );
export const postingNoticeRuleSchema = z.strictObject({
  inbox: z.boolean(),
  email: z.enum(['off', 'instant', 'daily']),
  minimum: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/)
    .nullable(),
});
export const postingNoticeRulesSchema = z.partialRecord(
  paymentApprovalKindSchema,
  postingNoticeRuleSchema,
);
export type PostingNoticeRule = z.infer<typeof postingNoticeRuleSchema>;
export type PostingNoticeRules = z.infer<typeof postingNoticeRulesSchema>;
export interface PostingNotice {
  journalId: string;
  reference: string;
  maker: string;
  kind: PaymentApprovalRule['kind'];
  at: string;
  amount: string;
  currency: string;
  inbox: boolean;
  reviewed: boolean;
  email: PostingNoticeRule['email'];
  state: 'none' | 'waiting' | 'sending' | 'captured' | 'failed' | 'unknown';
  readAt: string | null;
  finishedAt: string | null;
}
export const paymentApprovalSaveSchema = z.union([
  z.strictObject({
    action: z.literal('notification_rules'),
    expectedRevision: z.number().int().nonnegative(),
    expectedAlertVersion: z.number().int().nonnegative(),
    staffId: reviewerId.nullable(),
    choices: postingNoticeRulesSchema,
  }),
  z.strictObject({ action: z.literal('notification_read'), journalId: z.uuid() }),
  routingSaveSchema,
  z.strictObject({
    action: z.literal('off_alerts'),
    expectedRevision: z.number().int().nonnegative(),
    expectedAlertVersion: z.number().int().nonnegative(),
    kinds: z
      .array(paymentApprovalKindSchema)
      .max(paymentApprovalKinds.length)
      .refine((items) => new Set(items).size === items.length),
  }),
  companyOwnerCommandSchema,
  z.strictObject({
    action: z.literal('activation'),
    mode: approvalModeSchema.optional(),
    expectedRevision: z.number().int().positive(),
    enabled: z.boolean(),
  }),
]);
export const paymentApprovalDecisionSchema = z
  .strictObject({
    operationId: z.uuid(),
    expectedVersion: z.number().int().positive().max(2147483646),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'reject', 'retry', 'return']),
    channel: z.enum(['email', 'inbox']).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine(
    ({ decision, reason }) =>
      !['return', 'reject'].includes(decision) || (reason?.length ?? 0) >= 10,
    {
      error: 'Give a reason of at least 10 characters.',
    },
  );
export const paymentApprovalIdSchema = z.object({ id: z.uuid() });
export const approvalArchiveQuerySchema = z
  .strictObject({
    view: z.enum(['history', 'mine']).optional(),
    status: z
      .enum([
        'all',
        'posted',
        'withdrawn',
        'rejected',
        'returned',
        'pending',
        'awaiting_second',
        'approved',
        'posting_blocked',
        'overdue',
        'direct',
        'notified',
        'notifications',
      ])
      .optional(),
    cursor: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
  })
  .refine((q) => q.view !== undefined || (!q.cursor && !q.search && !q.status));
export type ApprovalArchiveQuery = z.infer<typeof approvalArchiveQuerySchema>;

export interface ApprovalMember {
  id: string;
  name: string;
  roles: string[];
  branches: string[];
  direct: string[];
  offDirect?: string[];
  submit: string[];
}
export interface PaymentApprovalSettings {
  mode?: ApprovalMode;
  offAlerts?: {
    version: number;
    kinds: PaymentApprovalRule['kind'][];
    matrix?: Record<string, PostingNoticeRules> | null;
  };
  members?: ApprovalMember[];
  templates?: ApprovalTemplate[];
  usageDay?: string;
  usage?: { staffId: string; kind: string; amount: string }[];
  targets?: Record<'staff' | 'role' | 'branch', { id: string; name: string }[]>;
  enabled?: boolean;
  openCount?: number;
  revisions?: {
    revision: number;
    mode?: ApprovalMode;
    enabled: boolean;
    at: string;
    name: string;
  }[];
  ownership?: CompanyOwnership | null;
  revision: number;
  currency: string;
  rules: PaymentApprovalRule[];
  staff: { id: string; name: string; journal: boolean; ticket: boolean; bill: boolean }[];
}
export interface PaymentApprovalTask {
  direct?: boolean;
  notified?: boolean;
  directRule?: string;
  reference?: string;
  mine?: boolean;
  reviewer?: string;
  decidedBy?: string;
  decidedAt?: string;
  returned?: boolean;
  policyVersion?: number;
  escalated?: boolean;
  delegated?: boolean;
  risks?: string[];
  decisionReason?: string;
  serviceReference?: string;
  id: string;
  sourceId: string;
  saleId?: string | null;
  kind: z.infer<typeof paymentApprovalKindSchema>;
  version: number;
  state:
    | 'pending'
    | 'awaiting_second'
    | 'approved'
    | 'posting_blocked'
    | 'posted'
    | 'rejected'
    | 'withdrawn';
  currency: string;
  amount: string;
  submittedAt: string;
  fallbackAt: string;
  needsDecision: boolean;
  mailState: 'disabled' | 'pending' | 'sent' | 'failed' | 'captured';
  maker: string;
  journalId: string | null;
}
export interface PaymentApprovalDetail extends PaymentApprovalTask {
  digest: string;
  date: string;
  lines: { accountCode: string; accountName: string; debit: string; credit: string }[];
  reference: string;
  refund?: {
    amountAgainstDue?: string;
    cashPayout?: string;
    agencyFee?: string;
    airlinePenalty?: string;
    penaltyBearer?: string;
  };
  reason: string | null;
  events: { at: string; name: string; action: string; reason: string | null; channel?: string }[];
}
export type PaymentApprovalRule = z.infer<typeof paymentApprovalRuleSchema>;
export type PaymentApprovalSave = z.infer<typeof paymentApprovalSaveSchema>;
export type PaymentApprovalDecision = z.infer<typeof paymentApprovalDecisionSchema>;
export const paymentApprovalInvoiceSchema = commercialSaveSchema
  .safeExtend({
    backdateReason: z.string().trim().min(10).max(500).optional(),
  })
  .refine(({ draft }) => draft.kind === 'hotel' || draft.kind === 'incentive');
export type PaymentApprovalInvoice = z.infer<typeof paymentApprovalInvoiceSchema>;

export const paymentApprovalMailClaimSchema = z
  .object({
    id: z.uuid(),
    requestId: z.uuid(),
    recipient: z.email(),
    lease: z.uuid(),
    leaseExpiresAt: z.iso.datetime({ offset: true }),
    attempt: z.number().int().min(1).max(5),
  })
  .nullable();
export const paymentApprovalMailFinishSchema = z.strictObject({
  id: z.uuid(),
  lease: z.uuid(),
  outcome: z.enum(['retry', 'sent', 'failed', 'captured']),
  providerId: z.string().min(1).max(180).optional(),
});
