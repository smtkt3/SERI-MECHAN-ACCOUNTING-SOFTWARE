import { Inject, Injectable } from '@nestjs/common';
import {
  transactionAssured,
  type CloseReviewApproval,
  type CloseReviewDraft,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../shared/application/company-scope.guard';
import { CLOSE_REVIEW_REPOSITORY, type CloseReviewRepository } from './close-review.port';

@Injectable()
export class CloseReviewService {
  constructor(
    @Inject(CLOSE_REVIEW_REPOSITORY) private readonly repository: CloseReviewRepository,
  ) {}

  async read(ctx: AuthenticatedRequestContext, id: string) {
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    requireJournalCompany(ctx, 'accounting.period.read');
    return { review: await this.repository.read(scope, id) };
  }

  save(ctx: AuthenticatedRequestContext, id: string, draft: CloseReviewDraft) {
    requireJournalCompany(ctx, 'accounting.ledger.read');
    return this.repository.save(requireJournalCompany(ctx, 'accounting.period.manage'), id, draft);
  }

  approve(ctx: AuthenticatedRequestContext, id: string, input: CloseReviewApproval) {
    requireJournalCompany(ctx, 'accounting.ledger.read');
    const scope = requireJournalCompany(ctx, 'accounting.period.lock', true);
    if (!transactionAssured(scope.mfaLevel, scope.workspaceAuthenticator)) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        code: 'MFA_ASSURANCE_REQUIRED',
        slug: 'mfa-assurance-required',
        message: 'Finance close sign-off requires a verified authenticator.',
      });
    }
    return this.repository.approve(scope, id, input);
  }
}
