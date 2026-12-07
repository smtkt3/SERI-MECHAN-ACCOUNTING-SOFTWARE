import { z } from 'zod';

const reviewText = z.string().trim().max(500);
export const refundRuleProposalSchema = z
  .strictObject({
    penaltyBearer: z.enum(['review', 'customer', 'agency', 'per_contract']),
    agencyFee: z.enum(['review', 'documented', 'none', 'fixed']),
    fixedFee: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/)
      .nullable(),
    creditHandling: z.enum(['review', 'outstanding_first', 'case_by_case']),
    supplierEvidence: reviewText,
    customerEvidence: reviewText,
    partialAndFull: reviewText,
    taxAndFx: reviewText,
    approvals: reviewText,
    correction: reviewText,
    effectiveFrom: z.iso.date().nullable(),
  })
  .refine(
    (v) => (v.agencyFee === 'fixed' ? v.fixedFee !== null : v.fixedFee === null),
    'Enter a fixed amount only when a fixed agency fee has been selected.',
  );
export const refundRuleDraftSchema = z.strictObject({
  version: z.int().nonnegative(),
  proposal: refundRuleProposalSchema.nullable(),
});
export const saveRefundRuleDraftSchema = z.strictObject({
  expectedVersion: z.int().nonnegative(),
  operationId: z.uuid(),
  proposal: refundRuleProposalSchema,
});
export type RefundRuleProposal = z.output<typeof refundRuleProposalSchema>;
export type RefundRuleDraft = z.output<typeof refundRuleDraftSchema>;
