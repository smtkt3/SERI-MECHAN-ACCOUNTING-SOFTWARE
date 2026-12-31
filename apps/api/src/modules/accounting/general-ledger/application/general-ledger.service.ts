import { Inject, Injectable } from '@nestjs/common';
import { allowsSection } from '@erp/contracts';
import type {
  AccountLedgerQuery,
  FinancialStatementsQuery,
  LedgerDateRange,
  LedgerManagementQuery,
  TrialBalanceQuery,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../shared/application/company-scope.guard';
import { GENERAL_LEDGER_REPOSITORY, type GeneralLedgerRepository } from './general-ledger.port';

@Injectable()
export class GeneralLedgerService {
  constructor(
    @Inject(GENERAL_LEDGER_REPOSITORY) private readonly repository: GeneralLedgerRepository,
  ) {}

  journals(ctx: AuthenticatedRequestContext, query: LedgerDateRange) {
    return this.repository.journals(requireJournalCompany(ctx, 'accounting.ledger.read'), query);
  }

  async searchJournals(ctx: AuthenticatedRequestContext, search: string) {
    const items = await this.repository.searchJournals(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      search,
    );
    return { items };
  }

  async journal(ctx: AuthenticatedRequestContext, id: string) {
    const result = await this.repository.journal(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      id,
    );
    if (!result) {
      throw new DomainRuleViolationError({
        code: 'POSTED_JOURNAL_NOT_FOUND',
        slug: 'posted-journal-not-found',
        statusCode: 404,
        message: 'No committed journal with that ID was found in this company.',
      });
    }
    return result;
  }

  async accountLedger(
    ctx: AuthenticatedRequestContext,
    query: AccountLedgerQuery,
    bankOnly = false,
  ) {
    const result = await this.repository.accountLedger(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      query,
      bankOnly,
    );
    if (!result) {
      throw new DomainRuleViolationError({
        code: 'ACCOUNT_NOT_FOUND',
        slug: 'account-not-found',
        statusCode: 404,
        message: 'The ledger account was not found in this company.',
      });
    }
    return result;
  }

  trialBalance(ctx: AuthenticatedRequestContext, query: TrialBalanceQuery) {
    return this.repository.trialBalance(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      query,
    );
  }

  management(ctx: AuthenticatedRequestContext, query: LedgerManagementQuery) {
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    const includeBankReview =
      query.view === 'cash-book' &&
      ctx.effectivePermissions.has('accounting.account.read') &&
      allowsSection(ctx.sectionAccess, '/cash-book') &&
      allowsSection(ctx.sectionAccess, '/bank-review');
    return this.repository.management(scope, query, includeBankReview);
  }

  financialStatements(ctx: AuthenticatedRequestContext, query: FinancialStatementsQuery) {
    return this.repository.financialStatements(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      query,
    );
  }
}
