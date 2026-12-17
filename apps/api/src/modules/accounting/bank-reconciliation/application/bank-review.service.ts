import { Inject, Injectable } from '@nestjs/common';
import type { AccountLedgerQuery, BankReviewRevision, SaveBankReview } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { GeneralLedgerService } from '../../general-ledger/application/general-ledger.service';
import {
  requireJournalCompany,
  type ResolvedCompanyAccountingContext,
} from '../../shared/application/company-scope.guard';

export const BANK_REVIEW_REPOSITORY = Symbol('BANK_REVIEW_REPOSITORY');

export interface BankReviewRepository {
  read(
    scope: ResolvedCompanyAccountingContext,
    accountId: string,
    statementHash: string,
  ): Promise<BankReviewRevision | null>;
  save(
    scope: ResolvedCompanyAccountingContext,
    accountId: string,
    review: SaveBankReview,
  ): Promise<BankReviewRevision>;
}

@Injectable()
export class BankReviewService {
  constructor(
    @Inject(BANK_REVIEW_REPOSITORY) private readonly repository: BankReviewRepository,
    private readonly generalLedger: GeneralLedgerService,
  ) {}

  ledger(
    ctx: AuthenticatedRequestContext,
    accountId: string,
    query: Omit<AccountLedgerQuery, 'accountId'>,
  ) {
    requireJournalCompany(ctx, 'accounting.account.read');
    return this.generalLedger.accountLedger(ctx, { ...query, accountId }, true);
  }

  async read(ctx: AuthenticatedRequestContext, accountId: string, statementHash: string) {
    requireJournalCompany(ctx, 'accounting.account.read');
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    const review = await this.repository.read(scope, accountId, statementHash);
    if (review) await this.ledger(ctx, accountId, { from: review.from, to: review.to, limit: 1 });
    return { review };
  }

  async save(ctx: AuthenticatedRequestContext, accountId: string, input: SaveBankReview) {
    const scope = requireJournalCompany(ctx, 'accounting.configuration.manage', true);
    const ledger = await this.ledger(ctx, accountId, { from: input.from, to: input.to, limit: 1 });
    if (ledger.ledgerVersion !== input.ledgerVersion) {
      throw new DomainRuleViolationError({
        statusCode: 409,
        code: 'BANK_REVIEW_LEDGER_CHANGED',
        message: 'The bank ledger changed. Find matches again before saving.',
      });
    }
    return this.repository.save(scope, accountId, input);
  }
}
