'use client';

import { useRef, useState } from 'react';
import {
  paymentApprovalKinds,
  transactionAssured,
  paymentApprovalSaveSchema,
  type PaymentApprovalRule,
  type PaymentApprovalSettings,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Send } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { refreshAuthorization } from '@/entities/company-queries';
import { Authenticator } from '@/features/auth/authenticator';
import { erp } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { eventTime, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import type { PaymentApprovalDetail, PaymentApprovalTask } from '@erp/contracts';
import { WorkflowList } from '@/features/journals/workflow-list';
import { paymentApprovalsPath, useApprovalInbox } from './approval-notifications';

const labels: Record<PaymentApprovalRule['kind'], string> = {
  payment: 'Payments and expenses',
  contra: 'Contra and cash transfers',
  journal: 'Adjustments and reversals',
  supplier_payment: 'Supplier payments',
  supplier_correction: 'Supplier payment corrections',
  refund: 'Ticket refunds',
  supplier_bill: 'Supplier liabilities from invoices',
};
const states: Record<PaymentApprovalTask['state'], string> = {
  pending: 'Pending approval',
  awaiting_second: 'Awaiting second approval',
  approved: 'Approved',
  posting_blocked: 'Approved · Posting blocked',
  posted: 'Posted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};
const emptyRule = (kind: PaymentApprovalRule['kind']): PaymentApprovalRule => ({
  kind,
  primaryId: '',
  fallbackId: '',
  secondId: null,
  secondFrom: null,
  escalateAfterHours: 24,
  emailEnabled: true,
});

export function PaymentApprovalRules() {
  const policy = useCompanyQuery<PaymentApprovalSettings>(paymentApprovalsPath + '/settings');
  return (
    <section id="approval-rules">
      <Panel title="Reviewers and notifications">
        {policy.error && <Failure error={policy.error} />}
        {policy.data ? (
          <RulesForm key={policy.data.revision} policy={policy.data} reload={policy.refetch} />
        ) : (
          !policy.error && <div className="panel-body">Loading approval rules…</div>
        )}
      </Panel>
    </section>
  );
}

function RulesForm({
  policy,
  reload,
}: {
  policy: PaymentApprovalSettings;
  reload: () => Promise<unknown>;
}) {
  const { caps, generation, scope, refreshAfterChange } = useCompany();
  const query = useQueryClient();
  const [rules, change] = useState(() =>
    paymentApprovalKinds.map(
      (kind) => policy.rules.find((rule) => rule.kind === kind) ?? emptyRule(kind),
    ),
  );
  const [error, setError] = useState<unknown>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState(false);
  const canEdit = caps.permissions.includes('accounting.posting_config.manage');
  const update = (kind: PaymentApprovalRule['kind'], values: Partial<PaymentApprovalRule>) => {
    change((list) => list.map((rule) => (rule.kind === kind ? { ...rule, ...values } : rule)));
  };

  async function save() {
    setIssue('');
    setError(undefined);
    const request = paymentApprovalSaveSchema.safeParse({
      expectedRevision: policy.revision,
      rules,
    });
    if (!request.success) {
      setIssue(
        'Set two eligible, different reviewers for each type. A second approval requires a threshold and a third reviewer.',
      );
      return;
    }
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    setBusy(true);
    try {
      await erp(
        generation,
        paymentApprovalsPath + '/settings',
        scope,
        {},
        { method: 'POST', body: request.data },
      );
      await refreshAfterChange(paymentApprovalsPath, true);
      await query.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey.some((key) => key === 'accounting/journal-workflows/direct'),
      });
      await reload();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="panel-body stack"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="muted">
        {policy.revision
          ? 'Active routing version ' + String(policy.revision)
          : 'Approval routing is awaiting company setup.'}{' '}
        Thresholds use {policy.currency}.
      </div>
      {policy.staff.length < 2 && (
        <Notice title="Assign independent reviewers before publishing">
          Reviewers need the relevant approval and posting permissions in this company.
        </Notice>
      )}
      <div className="scroll-area">
        <table aria-label="Payment approval rules">
          <thead>
            <tr>
              <th scope="col">Transaction</th>
              <th scope="col">Primary reviewer</th>
              <th scope="col">Fallback reviewer</th>
              <th scope="col">Second reviewer</th>
              <th scope="col">Threshold</th>
              <th scope="col">Fallback hours</th>
              <th scope="col">Email</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => {
              const ticket = ['supplier_payment', 'supplier_correction', 'refund'].includes(
                rule.kind,
              );
              const staff = policy.staff.filter((actor) =>
                ticket ? actor.ticket : rule.kind === 'supplier_bill' ? actor.bill : actor.journal,
              );
              return (
                <tr key={rule.kind}>
                  <th scope="row">{labels[rule.kind]}</th>
                  {(['primaryId', 'fallbackId', 'secondId'] as const).map((field) => (
                    <td key={field}>
                      <select
                        aria-label={
                          labels[rule.kind] +
                          ' ' +
                          {
                            primaryId: 'primary reviewer',
                            fallbackId: 'fallback reviewer',
                            secondId: 'second reviewer',
                          }[field]
                        }
                        value={rule[field] ?? ''}
                        disabled={!canEdit || busy}
                        onChange={(event) => {
                          update(rule.kind, {
                            [field]:
                              field === 'secondId'
                                ? event.target.value || null
                                : event.target.value,
                            ...(field === 'secondId' && !event.target.value
                              ? { secondFrom: null }
                              : {}),
                          });
                        }}
                      >
                        <option value="">
                          {field === 'secondId' ? 'One approval' : 'Choose reviewer'}
                        </option>
                        {staff.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  ))}
                  <td>
                    <input
                      value={rule.secondFrom ?? ''}
                      inputMode="decimal"
                      disabled={!canEdit || busy || !rule.secondId}
                      aria-label={labels[rule.kind] + ' second approval threshold'}
                      onChange={(e) => {
                        update(rule.kind, { secondFrom: e.target.value || null });
                      }}
                    />
                  </td>
                  <td>
                    <input
                      value={rule.escalateAfterHours || ''}
                      type="number"
                      min={1}
                      max={168}
                      disabled={!canEdit || busy}
                      aria-label={labels[rule.kind] + ' fallback hours'}
                      onChange={(e) => {
                        update(rule.kind, { escalateAfterHours: e.target.valueAsNumber || 0 });
                      }}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={rule.emailEnabled}
                      disabled={!canEdit || busy}
                      aria-label={labels[rule.kind] + ' email'}
                      onChange={(e) => {
                        update(rule.kind, { emailEnabled: e.target.checked });
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {issue && <Notice title={issue} tone="error" />}
      {error !== undefined && error !== null && <Failure error={error} />}
      {canEdit && (
        <div className="actions">
          <Button type="submit" disabled={busy || policy.staff.length < 2}>
            <Check size={16} /> {busy ? 'Publishing…' : 'Publish approval rules'}
          </Button>
        </div>
      )}
      {verify && (
        <Authenticator
          generation={generation}
          onVerified={async () => {
            await refreshAfterChange(paymentApprovalsPath, true);
          }}
          onClose={() => {
            setVerify(false);
          }}
        />
      )}
    </form>
  );
}

export function PaymentApprovals({ base, id }: { base: string; id?: string }) {
  const inbox = useApprovalInbox(!id);
  const { caps } = useCompany();
  if (id) return <PaymentApprovalReview base={base} id={id} />;
  if (inbox.error) return <Failure error={inbox.error} />;
  if (!inbox.data) return <Notice title="Loading approvals" />;
  return (
    <div className="stack">
      <PageHeading
        title="Approvals"
        actions={
          caps.permissions.includes('accounting.configuration.read') && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/settings/approval-rules'}>Approval Rules</WorkspaceLink>
            </Button>
          )
        }
      />
      <Panel title="Notification inbox">
        {inbox.data.items.length === 0 ? (
          <div className="panel-body">No payment approvals in this workspace.</div>
        ) : (
          <div className="scroll-area">
            <table className="approval-requests" aria-label="Approval requests">
              <thead>
                <tr>
                  <th scope="col">Transaction</th>
                  <th scope="col">Submitted by</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Status</th>
                  <th scope="col">Email</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {inbox.data.items.map((item) => (
                  <tr key={item.id}>
                    <th scope="row">{item.serviceReference ?? labels[item.kind]}</th>
                    <td data-label="Submitted by">{item.maker}</td>
                    <td className="amount" data-label="Amount">
                      {item.currency} {exact(item.amount)}
                    </td>
                    <td data-label="Status">{states[item.state]}</td>
                    <td data-label="Email">
                      {item.mailState === 'captured'
                        ? 'Test mailbox'
                        : item.mailState === 'failed'
                          ? 'Delivery failed'
                          : item.mailState}
                    </td>
                    <td>
                      <WorkspaceLink className="text-link" href={base + '/approvals/' + item.id}>
                        {item.needsDecision ? 'Review' : 'View details'}
                      </WorkspaceLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {!inbox.data.active && <WorkflowList base={base} approvals />}
    </div>
  );
}

function PaymentApprovalReview({ base, id }: { base: string; id: string }) {
  const workspace = useCompany();
  const client = useQueryClient();
  const { caps, generation, scope, refreshAfterChange, timezone } = workspace;
  const review = useCompanyQuery<PaymentApprovalDetail>(paymentApprovalsPath + '/' + id);
  const pending = useRef<{ fingerprint: string; id: string } | null>(null);
  const saving = useRef(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const item = review.data;

  async function decide(decision: 'approve' | 'retry' | 'reject') {
    if (!item?.needsDecision || saving.current) return;
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    const details = {
      expectedVersion: item.version,
      digest: item.digest,
      decision,
      ...(decision === 'reject' && { reason: reason.trim() }),
    };
    const fingerprint = JSON.stringify(details);
    if (pending.current?.fingerprint !== fingerprint)
      pending.current = { fingerprint, id: crypto.randomUUID() };
    setError(undefined);
    setBusy(true);
    saving.current = true;
    try {
      await erp(
        generation,
        paymentApprovalsPath + '/' + id + '/decision',
        scope,
        {},
        { method: 'POST', body: { ...details, operationId: pending.current.id } },
      );
      pending.current = null;
      setRejecting(false);
      await refreshAfterChange(paymentApprovalsPath, true);
      await review.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  if (review.error) return <Failure error={review.error} />;
  if (!item) return <Notice title="Loading the approval request" />;
  return (
    <div className="stack">
      <PageHeading
        title={item.serviceReference ? 'Service voucher' : labels[item.kind]}
        subtitle={item.reference}
        actions={
          <Button asChild variant="outline">
            <WorkspaceLink href={base + '/approvals'}>Notification inbox</WorkspaceLink>
          </Button>
        }
      />
      <Panel title={states[item.state]}>
        <div className="panel-body stack">
          <div className="actions">
            <strong>
              {item.currency} {exact(item.amount)}
            </strong>
            <span>{item.date}</span>
            <span>Submitted by {item.maker}</span>
          </div>
          {item.mailState === 'failed' && (
            <Notice title="Email delivery failed">
              The request is available in the notification inbox.
            </Notice>
          )}
          {item.refund && (
            <p>
              Due adjustment {exact(item.refund.amountAgainstDue ?? '0')} · Payout{' '}
              {exact(item.refund.cashPayout ?? '0')} · Agency fee{' '}
              {exact(item.refund.agencyFee ?? '0')} · Airline penalty{' '}
              {exact(item.refund.airlinePenalty ?? '0')}{' '}
              {item.refund.penaltyBearer && '(' + item.refund.penaltyBearer + ')'}
            </p>
          )}
          {item.reason && (
            <Notice
              title={
                item.state === 'posting_blocked'
                  ? 'Review the accounting period and posting eligibility'
                  : item.reason
              }
            />
          )}
          <table className="approval-ledger" aria-label="Ledger effect">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Debit</th>
                <th scope="col">Credit</th>
              </tr>
            </thead>
            <tbody>
              {item.lines.map((line, index) => (
                <tr key={line.accountCode + '-' + String(index)}>
                  <td>
                    {line.accountCode} {line.accountName}
                  </td>
                  <td className="amount">{exact(line.debit)}</td>
                  <td className="amount">{exact(line.credit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {item.needsDecision && !rejecting && (
            <div className="actions approval-decisions">
              {item.state === 'posting_blocked' ? (
                <Button disabled={busy} onClick={() => void decide('retry')}>
                  Retry posting
                </Button>
              ) : (
                <>
                  <Button disabled={busy} onClick={() => void decide('approve')}>
                    <Send size={16} /> Approve
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setRejecting(true);
                    }}
                  >
                    Reject
                  </Button>
                </>
              )}
            </div>
          )}
          {item.needsDecision && rejecting && (
            <div className="stack">
              <label>
                Reason for rejection (at least 10 characters)
                <input
                  value={reason}
                  maxLength={500}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              </label>
              <div className="actions approval-decisions">
                <Button
                  disabled={busy || reason.trim().length < 10}
                  onClick={() => void decide('reject')}
                >
                  Confirm rejection
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setRejecting(false);
                    setReason('');
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          {error !== undefined && error !== null && <Failure error={error} />}
          {verify && (
            <Authenticator
              generation={generation}
              onVerified={async () => {
                await refreshAuthorization(client, workspace, scope);
                await refreshAfterChange(paymentApprovalsPath, true);
              }}
              onClose={() => {
                setVerify(false);
              }}
            />
          )}
        </div>
      </Panel>
      {item.events.length > 0 && (
        <Panel title="Decision history">
          <ul className="panel-body">
            {item.events.map((event, index) => (
              <li key={event.at + '-' + String(index)}>
                {eventTime(event.at, timezone)} · {event.name} · {event.action}
                {event.reason && ' · ' + event.reason}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
