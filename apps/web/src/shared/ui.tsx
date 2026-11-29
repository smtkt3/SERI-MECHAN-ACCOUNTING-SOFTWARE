import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Clock3, Info } from 'lucide-react';
import { ApiError } from './api';

const errorText: Record<string, string> = {
  INSUFFICIENT_PERMISSIONS: 'Your role does not allow this action for the selected company.',
  INSUFFICIENT_SCOPE: 'Select an authorised legal company to continue.',
  BRANCH_SCOPE_REQUIRED:
    'This account has branch access. Company-wide accounting requires company access.',
  COMPANY_SCOPE_REQUIRED: 'Select an authorised legal company to continue.',
  SESSION_EXPIRED: 'Your session expired. Sign in again.',
  SESSION_CHANGED: 'The signed-in account changed in another tab.',
  SIGNIN_FAILED: 'Sign-in failed. Check your email and password.',
  WORKFLOW_VERSION_CONFLICT: 'Another user changed this workflow. Your entries are still here.',
  JOURNAL_REVIEW_STALE:
    'The journal or its resolved effects changed. Generate and inspect a fresh review.',
  JOURNAL_SELF_APPROVAL: 'The preparer cannot approve their own journal.',
  JOURNAL_EXECUTOR_INELIGIBLE: 'The selected executor is no longer eligible for this journal.',
  WORKFLOW_APPROVAL_INELIGIBLE:
    'The approval is expired, withdrawn or no longer eligible. Review the current workflow.',
  POSTING_APPROVAL_REQUIRED:
    'The current approval is missing or expired. Refresh the workflow before proceeding.',
  WORKFLOW_POSTING_UNRESOLVED: 'Posting status is not yet confirmed. Reconcile with the ledger.',
  POSTING_APPROVAL_EFFECT_MISMATCH:
    'The accounting effects changed. Reconcile the outcome and obtain fresh approval.',
  CONTROL_ACCOUNT_ORIGIN_REQUIRED:
    'A subledger-controlled account requires its originating subledger.',
  REVERSAL_ACCOUNT_REMEDIATION_REQUIRED:
    'An account used by the original journal needs remediation before reversal.',
  POSTING_PERIOD_NOT_OPEN: 'The accounting period is closed or locked.',
  STALE_LEDGER_CURSOR: 'The ledger or report filters changed. Refresh from the first page.',
  MFA_ASSURANCE_REQUIRED: 'Verify your authenticator to continue.',
  AUTHENTICATOR_ACTION_FAILED:
    'The verification could not be completed. Check the code and try again.',
};
export const presentError = (error: unknown) =>
  error instanceof ApiError
    ? (errorText[error.code] ??
      (error.status === 403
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
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? Clock3
        : tone === 'error'
          ? AlertCircle
          : Info;
  return (
    <section className={'notice notice-' + tone} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        {children && <div className="notice-detail">{children}</div>}
      </div>
    </section>
  );
}

export function Failure({ error }: { error: unknown }) {
  const title =
    error instanceof ApiError && error.status === 403
      ? 'Access restricted'
      : error instanceof ApiError && error.status >= 500
        ? 'Service unavailable'
        : 'Request could not be completed';
  return (
    <Notice title={title} tone="error">
      {presentError(error)}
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
              {Array.isArray(issue.path) ? issue.path.join('.') : issue.path} {issue.message}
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
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}
export function Panel({
  title,
  children,
  aside,
}: {
  title?: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="panel">
      {title && (
        <header className="panel-heading">
          <h2>{title}</h2>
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
    submitted: 'pending',
    posting: 'pending',
    rejected: 'risk',
  };
  const labels: Record<string, string> = {
    posting: 'Posting unconfirmed',
    submitted: 'Awaiting approval',
  };
  return (
    <span className={'status status-' + (tones[value] ?? 'neutral')}>
      <span aria-hidden="true" />
      {labels[value] ?? value.replaceAll('_', ' ')}
    </span>
  );
}
