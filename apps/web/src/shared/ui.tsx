import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Clock3, Info } from 'lucide-react';
import { ApiError } from './api';
import { SectionIcon } from './page-icon';

const errorText: Record<string, string> = {
  COMPANY_OWNER_PROTECTED: 'Transfer ownership before removing the Company Owner or their access.',
  SUBSCRIPTION_STAFF_LIMIT:
    'All staff seats are in use. Cancel an unused invitation, release a seat or increase the allowance.',
  PAYMENT_APPROVAL_RULE_CHANGED: 'These rules changed in another session. Reload before saving.',
  PAYMENT_APPROVAL_RULE_INVALID: 'Check the selected reviewers and amounts before publishing.',
  PAYMENT_FINAL_APPROVAL_REQUIRED:
    'This transaction needs independent approval. Save it as a draft and submit it for review.',
  INSUFFICIENT_PERMISSIONS: 'Your role does not allow this action for the selected company.',
  INSUFFICIENT_SCOPE: 'Select an authorised legal company to continue.',
  BRANCH_SCOPE_REQUIRED:
    'This account has branch access. Company-wide accounting requires company access.',
  COMPANY_SCOPE_REQUIRED: 'Select an authorised legal company to continue.',
  SESSION_EXPIRED: 'Your session expired. Sign in again.',
  SESSION_CHANGED: 'The signed-in account changed in another tab.',
  SIGNIN_FAILED: 'Sign-in failed. Check your username or email and password.',
  WORKFLOW_VERSION_CONFLICT: 'Another user changed this workflow. Your entries are still here.',
  JOURNAL_REVIEW_STALE:
    'The journal or its resolved effects changed. Generate and inspect a fresh review.',
  JOURNAL_SELF_APPROVAL: 'The preparer cannot approve their own journal.',
  CONTRA_ACCOUNT_INELIGIBLE:
    'Use active cash or bank posting accounts in the company’s base currency.',
  INVALID_CONTRA_VOUCHER:
    'Check the voucher date and use balanced lines on different cash or bank accounts.',
  CONTRA_VOUCHER_KIND_IMMUTABLE: 'The voucher type is fixed after the first save.',
  PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE:
    'Choose a company cash or bank account for credit and eligible posting accounts for debit.',
  INVALID_PAYMENT_VOUCHER: 'Check the payees, dates and balanced amounts.',
  RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE:
    'Choose a company cash or bank debit account and eligible general-ledger credit accounts.',
  INVALID_RECEIVE_VOUCHER: 'Check the payers, dates and balanced amounts.',
  COMMERCIAL_VOUCHER_INVALID: 'Check the voucher dates, amounts, discount and advance.',
  COMMERCIAL_VOUCHER_LOOKUP: 'Choose master entries and posting accounts from this company.',
  COMMERCIAL_VOUCHER_CHANGED: 'This document changed. Open the latest revision before saving.',
  CHEQUE_FISCAL_YEAR: 'Select a fiscal year that covers the entry date.',
  CHEQUE_ACCOUNT: 'Choose eligible and distinct accounts in the company currency.',
  CHEQUE_DATE: 'The deposit date must be on or after the receipt and cheque dates.',
  CHEQUE_SOURCE: 'Choose a received cheque from the selected company.',
  CHEQUE_ALREADY_DEPOSITED: 'This cheque already has a deposit. Check the data list.',
  CHEQUE_DUPLICATE: 'A matching cheque is already recorded. Check the data list.',
  CHEQUE_OPERATION_CONFLICT:
    'This save reference was already used. Open the data list to check the record.',
  INVALID_TRANSACTION_CURRENCY_PRECISION: 'Enter amounts using the company currency’s precision.',
  JOURNAL_EXECUTOR_INELIGIBLE: 'The selected executor is no longer eligible for this journal.',
  WORKFLOW_APPROVAL_INELIGIBLE:
    'The approval is expired, withdrawn or no longer eligible. Review the current workflow.',
  POSTING_APPROVAL_REQUIRED:
    'The current approval is missing or expired. Refresh the workflow before proceeding.',
  WORKFLOW_POSTING_UNRESOLVED:
    'Posting is unconfirmed. Use Check posting and verify the ledger before entering another voucher.',
  BD_UI_TEST_ONLY: 'UI test only. No changes were sent to the accounting service.',
  CAPACITY_BUSY: 'The service is busy. Check the voucher status before submitting again.',
  VOUCHER_POSTING_ABSENT:
    'No posting was found for this request. Verify the ledger before submitting again.',
  BANK_VOUCHER_ALREADY_POSTED:
    'This statement line already has a posted voucher. Refresh the reconciliation.',
  BANK_VOUCHER_DETAILS_MISMATCH:
    'The account, date or amount differs from the saved statement. Reopen the statement line.',
  BANK_VOUCHER_ROW_UNAVAILABLE:
    'Open the original branch and refresh the latest statement before recording this line.',
  BANK_REVIEW_BRANCH_MISMATCH: 'Switch to the branch that saved this statement to revise it.',
  BANK_VOUCHER_INVALID: 'Reopen this transaction from the saved statement.',
  BANK_VOUCHER_LINK_CHANGED: 'The statement link has changed. Reopen the original voucher.',
  VOUCHER_POLICY_UNAVAILABLE: 'Direct posting is unavailable for this company, role or entry date.',
  VOUCHER_MAPPING_REQUIRED: 'Check the invoice posting accounts for this company.',
  SERVICE_FIELDS_INVALID: 'Check the required custom fields and their formats.',
  SERVICE_CHANGED:
    'This voucher changed or is inactive. Refresh and review the latest version and dates.',
  SERVICE_DUPLICATE: 'A voucher type already uses this name or prefix.',
  SERVICE_PENDING: 'An approval is already pending for this invoice.',
  SERVICE_LIMIT: 'This amount is above the remaining balance or available credit.',
  SERVICE_NOT_FOUND: 'This service invoice is unavailable.',
  SERVICE_CREDIT_REQUIRED: 'Open the service invoice and issue a credit instead.',
  CREDIT_MAPPING: 'Check the advance liability accounts in Report Settings before posting.',
  CREDIT_INELIGIBLE: 'Choose a matching customer or agent, branch and open receipt.',
  CREDIT_CHANGED: 'The balance or review changed. Refresh the credit register before continuing.',
  CREDIT_DUPLICATE: 'This bank reference has already been used. Check the credit history.',
  CREDIT_REVIEW:
    'A separate reviewer must approve the return before the requester records payment.',
  CREDIT_PRECISION: 'Enter a positive amount with up to two decimal places.',
  COMMERCIAL_VOUCHER_POSTED: 'This invoice has already been posted.',
  WORKFLOW_IDEMPOTENCY_MISMATCH: 'This submission was already used for another voucher.',
  POSTING_APPROVAL_EFFECT_MISMATCH:
    'The accounting effects changed. Reconcile the outcome and obtain fresh approval.',
  CONTROL_ACCOUNT_ORIGIN_REQUIRED:
    'A subledger-controlled account requires its originating subledger.',
  REVERSAL_ACCOUNT_REMEDIATION_REQUIRED:
    'An account used by the original journal needs remediation before reversal.',
  POSTING_PERIOD_NOT_OPEN: 'The accounting period is closed or locked.',
  STALE_LEDGER_CURSOR: 'The ledger or report filters changed. Refresh from the first page.',
  TICKET_READ_INTERRUPTED: 'The report was interrupted. Refresh it to retrieve the figures.',
  AUTH_UNAVAILABLE: 'The sign-in service is unavailable. Try again when it is ready.',
  INVALID_SERVICE_RESPONSE:
    'The service returned an incomplete response. Refresh to check the current record.',
  ERP_UNAVAILABLE: 'We couldn’t connect to the accounting service. Try again in a moment.',
  TICKET_REPORT_STALE: 'New ticket activity changed the report. Run the report again.',
  REPORT_PRINT_LIMIT: 'Use a shorter date range to print this report.',
  REPORT_RECONCILIATION_FAILED:
    'The export did not reconcile to the posted ledger. Refresh the report and check the selected period.',
  TICKET_COMPARE_TOO_MANY_ROWS:
    'Select a shorter date range or one source to compare up to 5,000 tickets.',
  TICKET_COMPARE_TOO_MANY_SOURCES: 'Select a shorter date range to load source choices.',
  PASSWORD_TOO_SHORT: 'Use the minimum password length shown on this form.',
  PASSWORD_TOO_WEAK: 'Choose a longer, unique password with a mix of letters, numbers and symbols.',
  PASSWORD_UNCHANGED: 'Choose a password different from your current password.',
  PASSWORD_LINK_INVALID:
    'This password link is invalid or expired. Request a fresh password email.',
  PASSWORD_RECOVERY_FAILED:
    'Your password could not be saved. Request a fresh password email if this continues.',
  ACCOUNT_GROUP_CHANGED:
    'This reporting category changed. Reopen the action using the latest details.',
  ACCOUNT_GROUP_IN_USE: 'Move its accounts before deleting this reporting category.',
  ACCOUNT_GROUP_DUPLICATE:
    'A reporting category with this name already exists under this group type.',
  ACCOUNT_GROUP_NOT_ASSIGNABLE: 'Choose an active reporting category of the same group type.',
  INVALID_ACCOUNT_GROUP_TARGET:
    'Choose a different active reporting category of the same group type.',
  FINANCIAL_YEAR_CALENDAR_LOCKED: 'The calendar is locked. You can still edit the name and notes.',
  MFA_ASSURANCE_REQUIRED: 'Verify your authenticator to continue.',
  AUTHENTICATOR_ACTION_FAILED:
    'The verification could not be completed. Check the code and try again.',
  WORKSPACE_EVENT_CHANGED: 'This event changed. Reopen its latest version before saving.',
  WORKSPACE_EVENT_EXISTS: 'This event name or linked workflow already exists in the company.',
  UNAUTHORIZED_DELEGATION: 'You can delegate only roles allowed by your company permissions.',
  SELF_PRIVILEGE_MODIFICATION_DENIED: 'Select another user to assign a role.',
  ROLE_ASSIGNMENT_ALREADY_REVOKED: 'This role assignment was already revoked.',
  DUPLICATE_ROLE_ASSIGNMENT: 'This user already holds that role in this company.',
};
export const presentError = (error: unknown) =>
  error instanceof ApiError
    ? (errorText[error.code] ??
      (error.status === 429
        ? 'Wait a minute, then try again. Check any recent saves before resubmitting.'
        : error.status === 403
          ? 'Access to this resource is denied.'
          : error.status >= 500
            ? 'The service is temporarily unavailable. Try again.'
            : error.status === 404
              ? 'This record is unavailable in the selected company.'
              : 'The request could not be completed. Check the current workflow and try again.'))
    : 'The service is temporarily unavailable. Try again.';

export function Notice({
  title,
  children,
  tone = 'info',
}: {
  title: string;
  children?: ReactNode;
  tone?: 'info' | 'success' | 'error' | 'warning';
}) {
  const loading =
    tone === 'info' && /^(?:Loading|Preparing|Opening|Refreshing|Checking)\b/.test(title);
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? Clock3
        : tone === 'error'
          ? AlertCircle
          : Info;
  return (
    <section
      className={'notice notice-' + tone + (loading ? ' notice-loading' : '')}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      {loading ? (
        <span className="progress-ring" aria-hidden="true" />
      ) : (
        <Icon size={18} aria-hidden="true" />
      )}
      <div>
        <strong>{title}</strong>
        {children && <div className="notice-detail">{children}</div>}
      </div>
    </section>
  );
}

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  if (error instanceof ApiError && error.fieldIssuesShown) return null;
  const title =
    error instanceof ApiError && error.status === 429
      ? 'Too many requests'
      : error instanceof ApiError && error.status === 403
        ? 'Access restricted'
        : error instanceof ApiError && error.status >= 500
          ? 'Service unavailable'
          : 'Request could not be completed';
  return (
    <Notice title={title} tone="error">
      {presentError(error)}
      {retry && error instanceof ApiError && (error.status === 429 || error.status >= 500) && (
        <button type="button" className="text-link" onClick={retry}>
          Try again
        </button>
      )}
      {error instanceof ApiError && (
        <details>
          <summary>Support details</summary>
          <p className="mono">
            {error.code}
            {error.correlation && (
              <>
                <br />
                {error.correlation}
              </>
            )}
          </p>
          {error.issues?.map((issue, index) => (
            <p key={index}>
              {issue.field ?? (Array.isArray(issue.path) ? issue.path.join('.') : issue.path)}{' '}
              {issue.message}
            </p>
          ))}
        </details>
      )}
    </Notice>
  );
}

export function PageHeading({
  title,
  subtitle,
  actions,
  icon,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  const copy = (
    <div>
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  );
  return (
    <header className="page-heading">
      <div className="page-heading-with-icon">
        <span className="page-heading-icon" aria-hidden="true">
          {icon ?? <SectionIcon />}
        </span>
        {copy}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}
export function Panel({
  title,
  children,
  aside,
  icon,
}: {
  title?: string;
  children: ReactNode;
  aside?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <section className="panel">
      {title && (
        <header className="panel-heading">
          <h2>
            {icon}
            {title}
          </h2>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}
export function Status({ value }: { value: string }) {
  const tones: Record<string, string> = {
    posted: 'positive',
    approved: 'positive',
    active: 'positive',
    paid: 'positive',
    completed: 'positive',
    settled: 'positive',
    reconciled: 'positive',
    'pending accounting': 'pending',
    pending_accounting: 'pending',
    pending: 'pending',
    overdue: 'risk',
    failed: 'risk',
    reversed: 'risk',
    submitted: 'pending',
    posting: 'pending',
    rejected: 'risk',
  };
  const labels: Record<string, string> = {
    posting: 'Posting unconfirmed',
    submitted: 'Awaiting approval',
  };
  return (
    <span className={'status status-' + (tones[value.toLowerCase()] ?? 'neutral')}>
      <span aria-hidden="true" />
      {labels[value] ?? value.replaceAll('_', ' ')}
    </span>
  );
}
