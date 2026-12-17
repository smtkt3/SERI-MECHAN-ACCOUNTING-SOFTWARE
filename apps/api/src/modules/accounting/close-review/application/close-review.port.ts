import type { CloseReviewApproval, CloseReviewDraft, CloseReviewSnapshot } from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const CLOSE_REVIEW_REPOSITORY = Symbol('CLOSE_REVIEW_REPOSITORY');

export interface CloseReviewRepository {
  read(
    scope: ResolvedCompanyAccountingContext,
    periodId: string,
  ): Promise<CloseReviewSnapshot | null>;
  save(
    scope: ResolvedCompanyAccountingContext,
    periodId: string,
    draft: CloseReviewDraft,
  ): Promise<CloseReviewSnapshot>;
  approve(
    scope: ResolvedCompanyAccountingContext,
    periodId: string,
    input: CloseReviewApproval,
  ): Promise<CloseReviewSnapshot>;
}
