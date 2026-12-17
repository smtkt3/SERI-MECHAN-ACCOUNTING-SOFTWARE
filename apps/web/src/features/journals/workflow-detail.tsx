'use client';
import { allowsSection } from '@erp/contracts';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  ArrowRight,
  Check,
  ClipboardCheck,
  List,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type {
  JournalApprovalContext,
  JournalDraft,
  JournalReviewSnapshot,
  JournalWorkflowSummary,
  LedgerPage,
  ReversalDraft,
} from '@erp/contracts';
import { addFinancialDecimals, formatFixedDecimal } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied, workflowPath } from '@/entities/workspace';
import { ApiError, erp } from '@/shared/api';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { Grid } from '@/shared/table';
import { Authenticator } from '@/features/auth/authenticator';
import { JournalEditor } from './journal-editor';
import { useSavedAccountLabels } from './voucher-fields';
import { ContraVoucherEditor } from './contra-voucher-editor';
import { CashVoucherEditor } from './cash-voucher-editor';
import { PostedVoucherPrint } from './posted-voucher-print';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';

interface History {
  id: string;
  actorId: string;
  action: string;
  reason: string | null;
  reviewId: string | null;
  occurredAt: string;
  revision: number;
}
interface Revision {
  revision: number;
  preparedById: string;
  createdAt: string;
  draft: JournalDraft | ReversalDraft;
}
interface Detail {
  workflow: JournalWorkflowSummary;
  currentRevision: Revision;
}
interface Outcome {
  workflow: JournalWorkflowSummary;
  review?: JournalReviewSnapshot;
  outcome?: 'absent' | 'committed';
  receipt?: { journalId: string; journalNumber: string } | null;
}
const effectSchema = z.object({
  accountingDate: z.string(),
  periodId: z.string(),
  baseCurrency: z.string(),
  lines: z.array(
    z.object({
      line_number: z.number(),
      account_id: z.string(),
      transaction_currency: z.string(),
      transaction_amount: z.string(),
      applied_rate: z.string(),
      rate_date: z.string().nullable(),
      rate_source: z.string(),
      base_debit: z.string(),
      base_credit: z.string(),
    }),
  ),
});
const reasons = ['reject', 'withdraw', 'cancel'] as const;
type ReasonAction = (typeof reasons)[number];
const reasonLabel: Record<ReasonAction, string> = {
  reject: 'Reject',
  withdraw: 'Withdraw',
  cancel: 'Cancel draft',
};
const issueLabels: Record<string, string> = {
  INCOMPLETE_JOURNAL_DRAFT:
    'Add a description, accounting and business dates, and at least two complete lines.',
  UNBALANCED_JOURNAL: 'The server-resolved debits and credits are out of balance.',
  POSTING_PERIOD_NOT_OPEN: 'The accounting date falls in a closed or locked period.',
  CONTROL_ACCOUNT_ORIGIN_REQUIRED:
    'A subledger-controlled account requires its originating transaction.',
  REVERSAL_ACCOUNT_REMEDIATION_REQUIRED: 'An account on the original journal requires remediation.',
  CONTRA_ACCOUNT_INELIGIBLE: 'A selected account is no longer eligible for a contra voucher.',
  PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE:
    'A selected account is no longer eligible for a payment voucher.',
  RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE:
    'A selected account is no longer eligible for a receive voucher.',
};
const receiptKey = (identity: string, company: string, id: string) =>
  'erp-unresolved:' + identity + ':' + company + ':' + id;

export function WorkflowDetail({
  base,
  id,
  voucher,
  synthetic,
  refreshPermissions,
}: {
  base: string;
  id: string;
  synthetic: boolean;
  voucher?: 'contra' | 'payment' | 'receive';
  refreshPermissions: () => Promise<void>;
}) {
  const { generation, profile, company, caps, scope, timezone } = useCompany();
  const path = workflowPath + '/' + id;
  const routed = useApprovalInbox(voucher !== 'receive').data?.items.find(
    (item) => item.sourceId === id,
  );
  const key = receiptKey(profile.id, company.id, id);
  const reconciliationKey = key + ':reconcile';
  const [unresolved, setUnresolved] = useState(false);
  const [checkStorage, setCheckStorage] = useState(true);
  const details = useCompanyQuery<Detail>(path);
  const approval = useCompanyQuery<JournalApprovalContext>(path + '/approval-context');
  const [historyCursors, setHistoryCursors] = useState<string[]>([]);
  const history = useCompanyQuery<LedgerPage<History>>(path + '/history', {
    limit: '60',
    ...(historyCursors.at(-1) && { cursor: historyCursors.at(-1) ?? '' }),
  });
  const [snapshot, setSnapshot] = useState<JournalReviewSnapshot>();
  const [executor, setExecutor] = useState('');
  const [revisionNumber, setRevisionNumber] = useState<number>();
  const historicalRevision = useCompanyQuery<Revision>(
    path + '/revisions/' + (revisionNumber === undefined ? '' : String(revisionNumber)),
    {},
    !!revisionNumber,
  );
  const [historicalId, setHistoricalId] = useState<string>();
  const historyReview = useCompanyQuery<JournalReviewSnapshot>(
    path + '/reviews/' + (historicalId ?? ''),
    {},
    !!historicalId,
  );
  const [reasonAction, setReasonAction] = useState<ReasonAction>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string>();
  const [mfa, setMfa] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const inFlight = useRef(false);
  if (checkStorage && typeof window !== 'undefined') {
    setCheckStorage(false);
    setUnresolved(sessionStorage.getItem(key) !== null);
  }
  const workflow = details.data?.workflow;
  const isContra = workflow?.voucherKind === 'contra';
  const isPayment = workflow?.voucherKind === 'payment';
  const isReceive = workflow?.voucherKind === 'receive';
  const revision = details.data?.currentRevision;
  const who = approval.data;
  const owns = revision?.preparedById === profile.id;
  const has = (permission: string) => caps.permissions.includes(permission);
  const isAal2 = workspaceAssuranceSatisfied(caps);
  const canEdit =
    owns &&
    has('accounting.journal.create') &&
    (!(isContra || isPayment || isReceive) || has('accounting.account.read')) &&
    ['draft', 'rejected'].includes(workflow?.status ?? '');
  const isChecker = !owns && has('accounting.journal.approve');
  const isExecutor = who?.executor?.id === profile.id && has('accounting.journal.post');
  const currentSnapshot =
    snapshot?.revision === workflow?.revision && snapshot?.workflowVersion === workflow?.version
      ? snapshot
      : undefined;
  const held =
    workflow?.status === 'posting' ||
    (unresolved && (workflow?.status === 'approved' || workflow?.status === 'posted'));
  const postingError =
    held &&
    error instanceof ApiError &&
    (error.status >= 500 || error.code === 'WORKFLOW_POSTING_UNRESOLVED')
      ? error
      : null;
  const selected = who?.eligibleExecutors.find((item) => item.value === executor);
  const reload = async () => {
    await Promise.all([details.refetch(), approval.refetch(), history.refetch()]);
  };
  async function send(action: string, payload: object = {}, sensitive = false) {
    if (!workflow || inFlight.current) return;
    if (sensitive && !isAal2) {
      setMfa(true);
      return;
    }
    setError(undefined);
    setMessage('');
    setBusy(action);
    inFlight.current = true;
    const retry = action === 'reconcile' ? sessionStorage.getItem(reconciliationKey) : null;
    const op = retry ?? crypto.randomUUID();
    if (action === 'post') {
      sessionStorage.setItem(key, op);
      sessionStorage.removeItem(reconciliationKey);
      setUnresolved(true);
    } else if (action === 'reconcile') {
      sessionStorage.setItem(reconciliationKey, op);
    }
    try {
      const result = await erp<Outcome>(
        generation,
        path + '/' + action,
        scope,
        {},
        {
          method: 'POST',
          body: {
            operationId: op,
            ...(action !== 'reconcile' && { expectedVersion: workflow.version }),
            ...payload,
          },
        },
      );
      if (result.review) {
        setSnapshot(result.review);
        setExecutor('');
      }
      if (action === 'post' || action === 'reconcile') {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(reconciliationKey);
        setUnresolved(false);
        if (result.receipt) setMessage('Posted as ' + result.receipt.journalNumber);
        if (result.outcome === 'absent')
          setMessage(
            'No committed journal was found. Review the current workflow before trying again.',
          );
      }
      if (reasons.some((value) => value === action)) {
        setReasonAction(undefined);
        setReason('');
      }
      if (action !== 'review') setSnapshot(undefined);
      await reload();
    } catch (issue) {
      const rejectedBeforePosting =
        issue instanceof ApiError &&
        [
          'MFA_ASSURANCE_REQUIRED',
          'INSUFFICIENT_PERMISSIONS',
          'WORKFLOW_VERSION_CONFLICT',
        ].includes(issue.code);
      if (action === 'post' && rejectedBeforePosting) {
        sessionStorage.removeItem(key);
        setUnresolved(false);
      }
      if (issue instanceof ApiError && issue.code === 'MFA_ASSURANCE_REQUIRED') {
        setMfa(true);
      } else {
        setError(issue);
      }
      if (action !== 'review' && (action !== 'post' || rejectedBeforePosting)) await reload();
      if (issue instanceof ApiError && issue.code === 'JOURNAL_REVIEW_STALE')
        setSnapshot(undefined);
    } finally {
      inFlight.current = false;
      setBusy(undefined);
    }
  }
  if (details.error || approval.error) return <Failure error={details.error ?? approval.error} />;
  if (!workflow || !revision || !who) return <Notice title="Loading journal" />;
  if (voucher && voucher !== workflow.voucherKind)
    return <Notice title="Voucher unavailable" tone="error" />;
  const voucherTitle = isContra
    ? 'Contra Voucher'
    : isPayment
      ? 'Payment Voucher'
      : isReceive
        ? 'Receive Voucher'
        : null;
  const register =
    base + (workflow.voucherKind ? '/' + workflow.voucherKind + '-vouchers' : '/journals');
  const currentDraft = revision.draft;
  const manual = 'lines' in currentDraft;
  const label =
    (manual
      ? (revision.draft as JournalDraft).description
      : (revision.draft as ReversalDraft).reason) ?? 'Untitled journal';
  const postedLink = workflow.postedJournalId ? base + '/posted/' + workflow.postedJournalId : null;
  const section = workflow.voucherKind ? '/' + workflow.voucherKind + '-vouchers' : '/journals';
  const cancellation = allowsSection(caps.sectionAccess, section, 'cancel');
  const mayWithdraw =
    cancellation &&
    (owns || isChecker) &&
    ['submitted', 'approved'].includes(workflow.status) &&
    !held;
  const mayCancel =
    cancellation &&
    (owns || isChecker) &&
    ['draft', 'submitted', 'approved', 'rejected'].includes(workflow.status) &&
    !held;
  const canReview =
    allowsSection(caps.sectionAccess, section, 'post') &&
    ((owns && has('accounting.journal.create')) || isChecker) &&
    ['draft', 'submitted', 'rejected'].includes(workflow.status) &&
    !held;
  return (
    <div className="stack">
      <PageHeading
        title={voucherTitle ?? label}
        subtitle={
          (voucherTitle
            ? label
            : workflow.kind === 'reverse'
              ? 'Reversal request'
              : 'Journal Voucher') +
          ' · Revision ' +
          String(workflow.revision)
        }
        actions={
          <>
            <Status value={workflow.status} />
            <Button asChild variant="outline">
              <WorkspaceLink href={register}>
                <List size={15} /> Data List
              </WorkspaceLink>
            </Button>
            <Button variant="outline" onClick={() => void reload()}>
              <RefreshCw size={15} /> Refresh
            </Button>
            {workflow.status === 'posted' &&
              workflow.kind === 'post' &&
              workflow.postedJournalId &&
              has('accounting.ledger.read') &&
              manual && (
                <PostedVoucherPrint
                  key={workflow.postedJournalId}
                  workflow={workflow}
                  journalId={workflow.postedJournalId}
                  title={voucherTitle ?? 'Journal Voucher'}
                  preparedBy={who.preparer.name}
                  draftLines={currentDraft.lines}
                  synthetic={synthetic}
                />
              )}
          </>
        }
      />
      {Boolean(error) && !postingError && <Failure error={error} />}
      {message && <Notice title={message} tone="success" />}
      {held && (
        <Notice
          title={
            workflow.status === 'posted'
              ? 'Posting was recorded'
              : 'Posting status is not yet confirmed'
          }
          tone="warning"
        >
          {isExecutor
            ? 'Reconcile with the ledger to establish the outcome before further changes.'
            : 'The nominated executor can reconcile this workflow.'}
          {postingError && (
            <details>
              <summary>Support details</summary>
              <p className="mono">
                {postingError.code}
                {postingError.correlation && (
                  <>
                    <br />
                    {postingError.correlation}
                  </>
                )}
              </p>
            </details>
          )}
        </Notice>
      )}
      {who.expired && workflow.status !== 'posted' && (
        <Notice title="Approval expired" tone="warning">
          Withdraw the approval and request a fresh review.
        </Notice>
      )}
      {workflow.status === 'submitted' && owns && has('accounting.journal.approve') && (
        <Notice title="Independent approval required">
          You prepared this journal. A different authorised user must approve it.
        </Notice>
      )}
      <Panel title={voucherTitle ? 'Voucher status' : 'Journal context'}>
        <dl className="summary-grid">
          {[
            ['Voucher no.', workflow.journalNumber ?? 'Assigned on posting'],
            ['Preparer', who.preparer.name],
            [
              'Approver',
              who.approver?.name ??
                (workflow.status === 'posted' ? 'Company posting policy' : 'Pending'),
            ],
            [
              'Nominated executor',
              who.executor?.name ?? (workflow.status === 'posted' ? '—' : 'Pending'),
            ],
            [
              'Accounting date',
              revision.draft.accountingDate
                ? accountingDay(revision.draft.accountingDate)
                : 'Not set',
            ],
            ['Approval expiry', who.expiresAt ? eventTime(who.expiresAt, timezone) : '—'],
            ['Company', company.legalName],
          ].map(([term, value]) => (
            <div key={term} className="summary-cell">
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      {postedLink && (
        <Button asChild>
          <WorkspaceLink href={postedLink}>
            Open posted journal <ArrowRight size={16} />
          </WorkspaceLink>
        </Button>
      )}
      {workflow.originalJournalId && (
        <WorkspaceLink className="text-link" href={base + '/posted/' + workflow.originalJournalId}>
          Open original journal
        </WorkspaceLink>
      )}
      {canEdit &&
        !held &&
        ((isPayment || isReceive) && manual ? (
          <CashVoucherEditor
            key={workflow.revision}
            base={base}
            kind={isReceive ? 'receive' : 'payment'}
            workflow={workflow}
            draft={currentDraft}
            onSaved={reload}
            onDirty={setUnsaved}
          />
        ) : isContra && manual ? (
          <ContraVoucherEditor
            key={workflow.revision}
            base={base}
            workflow={workflow}
            draft={currentDraft}
            onSaved={reload}
            onDirty={setUnsaved}
          />
        ) : manual ? (
          <JournalEditor
            base={base}
            workflow={workflow}
            draft={revision.draft as JournalDraft}
            onReload={async () => {
              const latest = await details.refetch({ throwOnError: true });
              const draft = latest.data?.currentRevision.draft;
              if (!latest.data || !draft || !('lines' in draft))
                throw new Error('Journal revision is unavailable');
              return { version: latest.data.workflow.version, draft };
            }}
            onSaved={reload}
            onDirty={setUnsaved}
          />
        ) : (
          <ReversalEditor
            draft={revision.draft as ReversalDraft}
            onDirty={setUnsaved}
            save={async (value) => {
              await erp(
                generation,
                path + '/reversal-draft',
                scope,
                {},
                {
                  method: 'PATCH',
                  body: {
                    operationId: crypto.randomUUID(),
                    expectedVersion: workflow.version,
                    draft: value,
                  },
                },
              );
              await reload();
            }}
          />
        ))}
      {!canEdit && manual && (
        <DraftLines
          draft={revision.draft as JournalDraft}
          title={voucherTitle ? 'Voucher lines' : 'Submitted journal lines'}
        />
      )}
      {canReview && (
        <div className="actions">
          <Button
            variant="outline"
            disabled={!!busy || unsaved}
            onClick={() => void send('review')}
          >
            <ClipboardCheck size={16} /> Generate review
          </Button>
          {canEdit && (
            <Button disabled={!!busy || unsaved} onClick={() => void send('submit')}>
              <Send size={16} /> Submit for approval
            </Button>
          )}
        </div>
      )}
      {currentSnapshot && <ReviewPanel review={currentSnapshot} />}
      {snapshot && !currentSnapshot && (
        <Notice title="Review needs refresh" tone="warning">
          Generate a new review of the current revision.
        </Notice>
      )}
      {workflow.status === 'submitted' &&
        !routed &&
        isChecker &&
        currentSnapshot?.issues.length === 0 &&
        effectSchema.safeParse(currentSnapshot.effect).success && (
          <Panel title="Independent approval">
            <div className="panel-body stack">
              <label>
                Nominated executor
                <select
                  aria-label="Nominated executor"
                  value={executor}
                  onChange={(event) => {
                    setExecutor(event.target.value);
                  }}
                >
                  <option value="">Select authorised executor</option>
                  {who.eligibleExecutors.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.name} · {item.value}
                    </option>
                  ))}
                </select>
              </label>
              {!who.eligibleExecutors.length && (
                <Notice title="No eligible executor" tone="warning">
                  The preparer or checker must have current posting access for this journal.
                </Notice>
              )}
              <div className="actions">
                <Button
                  disabled={!selected || !!busy}
                  onClick={() =>
                    void send(
                      'approve',
                      {
                        revision: currentSnapshot.revision,
                        reviewId: currentSnapshot.id,
                        expectedDigest: currentSnapshot.digest,
                        executor: selected?.value,
                      },
                      true,
                    )
                  }
                >
                  <ShieldCheck size={16} />
                  {isAal2 ? 'Approve journal' : 'Verify to approve'}
                </Button>
              </div>
            </div>
          </Panel>
        )}
      <div className="actions">
        {routed && (workflow.status === 'submitted' || workflow.status === 'approved') && (
          <Button asChild variant="outline">
            <WorkspaceLink href={base + '/approvals/' + routed.id}>
              View approval request
            </WorkspaceLink>
          </Button>
        )}
        {!routed && workflow.status === 'approved' && isExecutor && !held && !who.expired && (
          <Button disabled={!!busy} onClick={() => void send('post', {}, true)}>
            <Check size={16} />
            {isAal2 ? 'Post journal' : 'Verify to post'}
          </Button>
        )}
        {held && isExecutor && (
          <Button disabled={!!busy} onClick={() => void send('reconcile', {}, true)}>
            <RefreshCw size={16} />
            {isAal2 ? 'Reconcile posting' : 'Verify to reconcile'}
          </Button>
        )}
        {workflow.status === 'approved' && !isExecutor && (
          <span className="muted">
            Posting is reserved for {who.executor?.name ?? 'the nominated executor'}.
          </span>
        )}
        {!routed && workflow.status === 'submitted' && isChecker && (
          <Button
            variant="outline"
            onClick={() => {
              setReasonAction('reject');
            }}
          >
            Reject
          </Button>
        )}
        {mayWithdraw && (
          <Button
            variant="outline"
            onClick={() => {
              setReasonAction('withdraw');
            }}
          >
            Withdraw
          </Button>
        )}
        {mayCancel && (
          <Button
            variant="outline"
            onClick={() => {
              setReasonAction('cancel');
            }}
          >
            Cancel draft
          </Button>
        )}
      </div>
      {reasonAction && (
        <Panel title={reasonLabel[reasonAction]}>
          <form
            className="panel-body stack"
            onSubmit={(event) => {
              event.preventDefault();
              void send(
                reasonAction,
                { reason },
                reasonAction === 'reject' || !owns || workflow.status === 'approved',
              );
            }}
          >
            <label>
              Reason
              <textarea
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                }}
                minLength={10}
                maxLength={500}
                required
              />
            </label>
            <div className="actions">
              <Button type="submit" disabled={!!busy || reason.trim().length < 10}>
                Confirm {reasonLabel[reasonAction].toLowerCase()}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setReasonAction(undefined);
                  setReason('');
                }}
              >
                Back
              </Button>
            </div>
          </form>
        </Panel>
      )}
      <Panel title="Workflow history">
        {history.error ? (
          <Failure error={history.error} />
        ) : history.isPending ? (
          <Notice title="Loading history" />
        ) : (
          <Grid
            rows={history.data.items}
            label="Workflow history"
            rowId={(item) => item.id}
            columns={[
              {
                key: 'time',
                label: 'Time',
                render: (item) => eventTime(item.occurredAt, timezone),
              },
              { key: 'action', label: 'Action', render: (item) => <Status value={item.action} /> },
              {
                key: 'actor',
                label: 'Actor',
                render: (item) =>
                  [who.preparer, who.approver, who.executor].find(
                    (person) => person?.id === item.actorId,
                  )?.name ?? item.actorId,
              },
              { key: 'reason', label: 'Reason', render: (item) => item.reason ?? '—' },
              {
                key: 'history',
                label: 'Evidence',
                render: (item) => (
                  <div className="actions">
                    <button
                      className="text-link"
                      onClick={() => {
                        setRevisionNumber(item.revision);
                      }}
                    >
                      Revision {item.revision}
                    </button>
                    {item.reviewId && (
                      <button
                        className="text-link"
                        onClick={() => {
                          setHistoricalId(item.reviewId ?? '');
                        }}
                      >
                        View review
                      </button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        )}
        <div className="pagination">
          <Button
            variant="outline"
            disabled={!historyCursors.length}
            onClick={() => {
              setHistoryCursors(historyCursors.slice(0, -1));
            }}
          >
            Previous history
          </Button>
          <Button
            variant="outline"
            disabled={!history.data?.nextCursor}
            onClick={() => {
              if (history.data?.nextCursor)
                setHistoryCursors([...historyCursors, history.data.nextCursor]);
            }}
          >
            More history
          </Button>
        </div>
      </Panel>
      {historyReview.error && <Failure error={historyReview.error} />}
      {historyReview.data && <ReviewPanel review={historyReview.data} />}
      {historicalRevision.error && <Failure error={historicalRevision.error} />}
      {historicalRevision.data &&
        ('lines' in historicalRevision.data.draft ? (
          <DraftLines
            draft={historicalRevision.data.draft}
            title={'Historical revision ' + String(historicalRevision.data.revision)}
          />
        ) : (
          <Panel title={'Historical revision ' + String(historicalRevision.data.revision)}>
            <div className="panel-body">{historicalRevision.data.draft.reason}</div>
          </Panel>
        ))}
      {mfa && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setMfa(false);
          }}
          onVerified={async () => {
            await refreshPermissions();
            await reload();
            setMessage('Authenticator verified. Confirm the financial action again.');
          }}
        />
      )}
    </div>
  );
}

function DraftLines({
  draft,
  title = 'Submitted journal lines',
}: {
  draft: JournalDraft;
  title?: string;
}) {
  const savedLabel = useSavedAccountLabels(draft.lines.length > 0);
  return (
    <Panel title={title}>
      {!draft.lines.length ? (
        <div className="panel-body muted">No lines in this revision.</div>
      ) : (
        <Grid
          rows={draft.lines}
          rowId={(item) => item.accountId + ':' + String(draft.lines.indexOf(item))}
          label={title}
          columns={[
            {
              key: 'account',
              label: 'Account or classification',
              render: (item) => (
                <>
                  {savedLabel(item.accountId)}
                  <br />
                  <span className="muted">{item.classification}</span>
                </>
              ),
            },
            { key: 'side', label: 'Side', render: (item) => item.direction },
            ...(draft.voucherKind === 'payment' || draft.voucherKind === 'receive'
              ? [
                  {
                    key: 'payee',
                    label: draft.voucherKind === 'receive' ? 'Received from' : 'Payee',
                    render: (item: JournalDraft['lines'][number]) =>
                      item.payer ?? item.payee ?? '—',
                  },
                ]
              : []),
            { key: 'currency', label: 'Currency', render: (item) => item.currency },
            { key: 'amount', label: 'Amount', amount: true, render: (item) => exact(item.amount) },
            { key: 'desc', label: 'Description', render: (item) => item.description ?? '—' },
          ]}
        />
      )}
    </Panel>
  );
}

function ReviewPanel({ review }: { review: JournalReviewSnapshot }) {
  const effect = effectSchema.safeParse(review.effect);
  const parsed = effect.data;
  const savedLabel = useSavedAccountLabels(Boolean(parsed?.lines.length));
  const totals = parsed?.lines.reduce(
    (total, line) => ({
      debit: formatFixedDecimal(addFinancialDecimals(total.debit, line.base_debit), 4),
      credit: formatFixedDecimal(addFinancialDecimals(total.credit, line.base_credit), 4),
    }),
    { debit: '0.0000', credit: '0.0000' },
  );
  return (
    <Panel
      title={'Server review · Revision ' + String(review.revision)}
      aside={<Status value={review.issues.length ? 'blocked' : 'balanced'} />}
    >
      {review.issues.length > 0 && (
        <div className="panel-body stack">
          {review.issues.map((issue) => (
            <Notice
              key={issue}
              title={issueLabels[issue] ?? 'Accounting validation blocked this review'}
              tone="warning"
            >
              <details>
                <summary>Support details</summary>
                {issue}
              </details>
            </Notice>
          ))}
        </div>
      )}
      {!parsed && review.issues.length === 0 && (
        <Notice title="Review effects unavailable" tone="error" />
      )}
      {parsed && (
        <>
          <div className="panel-body muted">
            {accountingDay(parsed.accountingDate)} · {parsed.baseCurrency} · Period{' '}
            <span className="mono">{parsed.periodId}</span>
          </div>
          <Grid
            rows={parsed.lines}
            label="Resolved accounting effects"
            rowId={(item) => String(item.line_number)}
            columns={[
              {
                key: 'account',
                label: 'Resolved account',
                render: (item) => savedLabel(item.account_id),
              },
              {
                key: 'original',
                label: 'Transaction amount',
                amount: true,
                render: (item) => item.transaction_currency + ' ' + exact(item.transaction_amount),
              },
              {
                key: 'fx',
                label: 'FX rate and evidence',
                amount: true,
                render: (item) => (
                  <>
                    {exact(item.applied_rate)}
                    <br />
                    <small>
                      {item.rate_source}
                      {item.rate_date ? ' · ' + accountingDay(item.rate_date) : ''}
                    </small>
                  </>
                ),
              },
              {
                key: 'debit',
                label: 'Base debit',
                amount: true,
                render: (item) => exact(item.base_debit),
              },
              {
                key: 'credit',
                label: 'Base credit',
                amount: true,
                render: (item) => exact(item.base_credit),
              },
            ]}
          />
          {totals && (
            <div className="panel-body amount">
              {parsed.baseCurrency} · Debit {exact(totals.debit)} · Credit {exact(totals.credit)}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

function ReversalEditor({
  draft,
  save,
  onDirty,
}: {
  draft: ReversalDraft;
  save: (value: ReversalDraft) => Promise<void>;
  onDirty: (value: boolean) => void;
}) {
  const [date, setDate] = useState(draft.accountingDate);
  const [reason, setReason] = useState(draft.reason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const { dirty } = useCompany();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  return (
    <Panel title="Reversal draft">
      <form
        className="panel-body stack"
        onSubmit={(event) => {
          event.preventDefault();
          setError(undefined);
          setBusy(true);
          void save({ accountingDate: date, reason })
            .then(() => {
              dirty(false);
              onDirty(false);
            })
            .catch(setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {Boolean(error) && <Failure error={error} />}
        <label>
          Proposed accounting date
          <DateInput
            type="date"
            required
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              dirty(true);
              onDirty(true);
            }}
          />
        </label>
        <label>
          Reversal reason
          <textarea
            required
            minLength={10}
            maxLength={500}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              dirty(true);
              onDirty(true);
            }}
          />
        </label>
        <div>
          <Button type="submit" disabled={busy}>
            Save reversal draft
          </Button>
        </div>
      </form>
    </Panel>
  );
}
