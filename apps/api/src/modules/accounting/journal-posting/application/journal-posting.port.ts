import type { JournalPostingReceipt, PostingCommand } from '@erp/accounting-engine';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const JOURNAL_POSTING_REPOSITORY = Symbol('JOURNAL_POSTING_REPOSITORY');

export interface JournalPostingRepository {
  post(
    scope: ResolvedCompanyAccountingContext,
    command: PostingCommand,
  ): Promise<JournalPostingReceipt>;
  reconcile(
    scope: ResolvedCompanyAccountingContext,
    command: PostingCommand,
  ): Promise<JournalPostingReceipt | null>;
}
