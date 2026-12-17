import { z } from 'zod';
import { MonetaryAmountStringSchema } from './money';
import { commercialSaveSchema } from './commercial-vouchers';

export const paymentApprovalKinds = [
  'payment',
  'contra',
  'journal',
  'supplier_payment',
  'supplier_correction',
  'refund',
  'supplier_bill',
] as const;
export const paymentApprovalKindSchema = z.enum(paymentApprovalKinds);
const reviewerId = z.uuid().transform((value) => value.toLowerCase());
export const paymentApprovalRuleSchema = z
  .strictObject({
    kind: paymentApprovalKindSchema,
    primaryId: reviewerId,
    fallbackId: reviewerId,
    secondId: reviewerId.nullable(),
    secondFrom: MonetaryAmountStringSchema.refine(
      (amount) => !amount.startsWith('-') && /[1-9]/.test(amount),
    ).nullable(),
    escalateAfterHours: z.number().int().min(1).max(168),
    emailEnabled: z.boolean(),
  })
  .refine(
    ({ primaryId, fallbackId, secondId }) =>
      primaryId !== fallbackId &&
      (!secondId || (secondId !== primaryId && secondId !== fallbackId)),
    { error: 'Select different reviewers.' },
  )
  .refine(({ secondId, secondFrom }) => (secondId === null) === (secondFrom === null), {
    error: 'Specify both a second reviewer and the threshold.',
  });
export const paymentApprovalSaveSchema = z
  .strictObject({
    expectedRevision: z.number().int().min(0).max(2147483646),
    rules: z.array(paymentApprovalRuleSchema).length(paymentApprovalKinds.length),
  })
  .refine(
    ({ rules }) => new Set(rules.map(({ kind }) => kind)).size === paymentApprovalKinds.length,
    { error: 'Configure one rule for each payment type.' },
  );
export const paymentApprovalDecisionSchema = z
  .strictObject({
    operationId: z.uuid(),
    expectedVersion: z.number().int().positive().max(2147483646),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'reject', 'retry']),
    reason: z.string().trim().max(500).optional(),
  })
  .refine(({ decision, reason }) => decision !== 'reject' || (reason?.length ?? 0) >= 10, {
    error: 'Give a reason of at least 10 characters.',
  });
export const paymentApprovalIdSchema = z.object({ id: z.uuid() });

export interface PaymentApprovalSettings {
  revision: number;
  currency: string;
  rules: PaymentApprovalRule[];
  staff: { id: string; name: string; journal: boolean; ticket: boolean; bill: boolean }[];
}
export interface PaymentApprovalTask {
  serviceReference?: string;
  id: string;
  sourceId: string;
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
  events: { at: string; name: string; action: string; reason: string | null }[];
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
