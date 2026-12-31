import type { JournalPostingReceipt, PostingCommandInput } from '@erp/accounting-engine';
import type {
  ContraAccount,
  DirectVoucherInput,
  DirectVoucherOptions,
  DirectVoucherResult,
  ContraAccountQuery,
  JournalApprovalContext,
  JournalReviewSnapshot,
  JournalWorkflowSummary,
  LedgerPage,
  ReceiveVoucherOptions,
  ReceiveVoucherQuery,
  ReceiveVoucherRegister,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const JOURNAL_WORKFLOW_REPOSITORY = Symbol('JOURNAL_WORKFLOW_REPOSITORY');
export type WorkflowAction =
  | 'create'
  | 'create_reverse'
  | 'revise'
  | 'review'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'withdraw'
  | 'cancel'
  | 'start_post'
  | 'reconcile';

export interface WorkflowPageQuery {
  readonly paymentSearch?: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly status?: 'submitted';
  readonly voucherKind?: 'contra' | 'payment' | 'receive' | 'journal';
}

export interface WorkflowTransition {
  readonly workflow: JournalWorkflowSummary;
  readonly shouldPost: boolean;
  readonly command?: PostingCommandInput | null;
  readonly reviewId?: string | null;
  readonly receipt?: JournalPostingReceipt | null;
}

export interface WorkflowRevision {
  readonly revision: number;
  readonly preparedById: string;
  readonly createdAt: string;
  readonly draft: Readonly<Record<string, unknown>>;
}

export interface WorkflowHistoryEvent {
  readonly id: string;
  readonly revision: number;
  readonly version: number;
  readonly actorId: string;
  readonly action: string;
  readonly correlationId: string;
  readonly reason: string | null;
  readonly reviewId: string | null;
  readonly occurredAt: string;
}

export interface JournalWorkflowRepository {
  directOptions(scope: ResolvedCompanyAccountingContext): Promise<DirectVoucherOptions>;
  postConfirmed(
    scope: ResolvedCompanyAccountingContext,
    input: DirectVoucherInput,
  ): Promise<DirectVoucherResult>;
  receiveRegister(
    scope: ResolvedCompanyAccountingContext,
    query: ReceiveVoucherQuery,
  ): Promise<ReceiveVoucherRegister>;
  receiveOptions(scope: ResolvedCompanyAccountingContext): Promise<ReceiveVoucherOptions>;
  contraAccounts(
    scope: ResolvedCompanyAccountingContext,
    query: ContraAccountQuery,
  ): Promise<{ items: ContraAccount[] }>;
  approvalContext(
    scope: ResolvedCompanyAccountingContext,
    id: string,
  ): Promise<JournalApprovalContext | null>;
  mutate(
    scope: ResolvedCompanyAccountingContext,
    action: WorkflowAction,
    id: string | null,
    input: object,
  ): Promise<WorkflowTransition>;
  list(
    scope: ResolvedCompanyAccountingContext,
    page: WorkflowPageQuery,
  ): Promise<LedgerPage<JournalWorkflowSummary>>;
  find(scope: ResolvedCompanyAccountingContext, id: string): Promise<JournalWorkflowSummary | null>;
  revision(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    revision: number,
  ): Promise<WorkflowRevision | null>;
  review(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    reviewId: string,
  ): Promise<JournalReviewSnapshot | null>;
  history(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    page: WorkflowPageQuery,
  ): Promise<LedgerPage<WorkflowHistoryEvent>>;
}
