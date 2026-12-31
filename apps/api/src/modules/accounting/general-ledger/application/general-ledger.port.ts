import type {
  AccountLedgerQuery,
  LedgerDateRange,
  LedgerManagementQuery,
  LedgerManagementReport,
  FinancialStatementsQuery,
  FinancialStatementsReport,
  TrialBalanceQuery,
  JournalRegister,
  AccountLedgerReport,
  TrialBalanceReport,
  PostedJournal,
  PostedJournalLine,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const GENERAL_LEDGER_REPOSITORY = Symbol('GENERAL_LEDGER_REPOSITORY');

export interface GeneralLedgerRepository {
  searchJournals(scope: ResolvedCompanyAccountingContext, search: string): Promise<PostedJournal[]>;
  journals(
    scope: ResolvedCompanyAccountingContext,
    query: LedgerDateRange,
  ): Promise<JournalRegister>;
  journal(
    scope: ResolvedCompanyAccountingContext,
    id: string,
  ): Promise<{
    journal: PostedJournal;
    lines: PostedJournalLine[];
    reversedById: string | null;
  } | null>;
  accountLedger(
    scope: ResolvedCompanyAccountingContext,
    query: AccountLedgerQuery,
    bankOnly?: boolean,
  ): Promise<AccountLedgerReport | null>;
  trialBalance(
    scope: ResolvedCompanyAccountingContext,
    query: TrialBalanceQuery,
  ): Promise<TrialBalanceReport>;
  management(
    scope: ResolvedCompanyAccountingContext,
    query: LedgerManagementQuery,
    includeBankReview?: boolean,
  ): Promise<LedgerManagementReport>;
  financialStatements(
    scope: ResolvedCompanyAccountingContext,
    query: FinancialStatementsQuery,
  ): Promise<FinancialStatementsReport>;
}
