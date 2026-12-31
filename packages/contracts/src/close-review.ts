import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';

const ledgerVersion = z.string().regex(/^(0|[1-9]\d{0,18})$/);
const reference = z.string().trim().max(300);

export const CloseReviewEvidenceSchema = z.strictObject({
  kind: z.enum(['bank-review', 'airline-review']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  from: IsoDateStringSchema,
  to: IsoDateStringSchema,
  outstanding: z.number().int().min(0).max(200_000),
  ledgerVersion: ledgerVersion.nullable(),
  bankReview: z
    .strictObject({
      id: z.uuid(),
      revision: z.number().int().positive().max(2147483647),
      state: z.enum(['partial', 'reconciled', 'legacy']),
    })
    .optional(),
});

export const CloseReviewDraftSchema = z.strictObject({
  expectedRevision: z.number().int().min(0).max(2_147_483_646),
  periodVersion: z.number().int().min(1),
  ledgerVersion,
  checklist: z.strictObject({
    coverage: reference,
    timing: reference,
    tax: reference,
  }),
  evidence: z.array(CloseReviewEvidenceSchema).max(100),
});

export const CloseReviewApprovalSchema = z.strictObject({
  expectedRevision: z.number().int().min(1).max(2_147_483_646),
});

export type CloseReviewDraft = z.infer<typeof CloseReviewDraftSchema>;
export type CloseReviewApproval = z.infer<typeof CloseReviewApprovalSchema>;
export type CloseReviewEvidence = z.infer<typeof CloseReviewEvidenceSchema>;

export interface CloseReviewSnapshot {
  revision: number;
  periodVersion: number;
  ledgerVersion: string;
  checklist: CloseReviewDraft['checklist'];
  evidence: readonly CloseReviewEvidence[];
  preparedBy: string;
  reviewedBy: string | null;
  recordedAt: string;
  current: boolean;
}
