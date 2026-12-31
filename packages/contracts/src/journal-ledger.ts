import type { AccountGroupBalance } from './accounting';
import type { LedgerPage, LedgerTotals, TrialBalanceAmounts } from './journal-management';

export interface PostedJournal {
  readonly id: string;
  readonly journalNumber: string;
  readonly accountingDate: string;
  readonly businessDate: string;
  readonly description: string;
  readonly baseCurrency: string;
  readonly branchId: string | null;
  readonly reversesId: string | null;
  readonly reversalReason: string | null;
  readonly policyVersionId: string;
  readonly periodId: string;
  readonly financialYearId: string;
  readonly postedById: string;
  readonly sourceModule: string;
  readonly transactionKind?: string | null;
  readonly sourceDocumentType?: string;
  readonly sourceDocumentId: string;
}

export interface PostedJournalLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly accountId: string;
  readonly accountClassification: string;
  readonly direction: 'debit' | 'credit';
  readonly transactionCurrency: string;
  readonly transactionAmount: string;
  readonly baseDebit: string;
  readonly baseCredit: string;
  readonly appliedRate: string;
  readonly exchangeRateId: string | null;
  readonly rateDate: string | null;
  readonly rateSource: string;
  readonly rateQuotation: string;
  readonly originalLineId: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly costCentreId: string | null;
  readonly profitCentreId: string | null;
  readonly salesChannelId: string | null;
  readonly productLineId: string | null;
  readonly projectId: string | null;
  readonly controlMappingId: string | null;
  readonly controlMappingVersion: number | null;
  readonly postingMappingId: string | null;
  readonly postingMappingVersion: number | null;
  readonly subledgerType: string | null;
  readonly subledgerId: string | null;
  readonly sourceLineId: string | null;
  readonly description: string | null;
}

export interface LedgerMovement extends PostedJournalLine {
  readonly journalId: string;
  readonly journalNumber: string;
  readonly accountingDate: string;
  readonly runningBalance: string;
  readonly transactionKind?: string | null;
  readonly sourceDocumentType?: string;
  readonly reversesId?: string | null;
}

export interface LedgerAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}

export interface TrialBalanceRow extends TrialBalanceAmounts, LedgerAccount {
  readonly subgroup?: string;
}

export interface ReportContext {
  readonly from: string;
  readonly to: string;
  readonly baseCurrency: string;
  readonly ledgerVersion: string;
}

export interface AccountLedgerReport extends LedgerPage<LedgerMovement>, ReportContext {
  readonly account: LedgerAccount;
  readonly totals: LedgerTotals;
}

export interface TrialBalanceReport extends LedgerPage<TrialBalanceRow>, ReportContext {
  readonly accountGroupBreakdown?: readonly AccountGroupBalance[];
  readonly totals: TrialBalanceAmounts;
}

export interface JournalRegister extends LedgerPage<PostedJournal>, ReportContext {}
