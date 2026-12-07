import { z } from 'zod';

export const refundPostingTermsSchema = z.object({
  recognition: z.literal('evidenced_base_currency_settlement'),
  taxTreatment: z.literal('no_separate_tax_adjustment'),
  feeAccountId: z.uuid(),
  penaltyRecoveryAccountId: z.uuid(),
  approvalReference: z.string().trim().min(3).max(150),
});
export type RefundPostingTerms = z.output<typeof refundPostingTermsSchema>;
export const submitRefundPolicySchema = z.strictObject({
  expectedVersion: z.int().positive(),
  effectiveFrom: z.iso.date(),
  changeReason: z.string().trim().min(5).max(500),
  terms: refundPostingTermsSchema.strict(),
});
export const approveRefundPolicySchema = z.strictObject({
  policyVersionId: z.uuid(),
  expectedVersion: z.int().positive(),
  professionalApprovalRef: z.string().trim().min(3).max(150),
});
export type SubmitRefundPolicy = z.output<typeof submitRefundPolicySchema>;
export type ApproveRefundPolicy = z.output<typeof approveRefundPolicySchema>;
export interface RefundPolicyVersion {
  id: string;
  number: number;
  from: string;
  to: string | null;
  status: 'approved' | 'pending_approval' | 'superseded';
  preparer: string;
  approvalRef: string | null;
  reason: string | null;
  terms: RefundPostingTerms | null;
  compatibleSale: boolean;
  refundSubmission: boolean;
  revenue: string | null;
  cost: string | null;
}
export interface RefundPolicySettings {
  version: number;
  currency: string;
  canPrepare: boolean;
  versions: RefundPolicyVersion[];
  accounts: {
    id: string;
    label: string;
    eligible: boolean;
    from: string | null;
    to: string | null;
  }[];
}
