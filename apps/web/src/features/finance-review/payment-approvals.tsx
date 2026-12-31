'use client';
import { ApprovalMatrix, Restrictions, modeName } from './approval-matrix';
import { OwnerNotifications, OwnerNoticeRows } from './owner-notifications';
import { CompanyOwnerPanel } from './company-owner';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionLabel } from '@erp/contracts';
import { showFormIssues, type FormIssue } from '@/shared/form-validation';
import { PartyTransfers } from '@/features/ticketing/party-account';

import { useRef, useState } from 'react';
import {
  paymentApprovalKinds,
  transactionAssured,
  routingSaveSchema,
  type PaymentApprovalRule,
  type ApprovalTemplate,
  type PaymentApprovalSettings,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { allowsSection, type PaymentApprovalSave } from '@erp/contracts';
import './approval-centre.css';
import {
  AlarmClock,
  Clock3,
  CheckCircle2,
  CircleX,
  History,
  Users,
  ShieldAlert,
  Settings2,
  Check,
  Inbox,
  Send,
} from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { refreshAuthorization } from '@/entities/company-queries';
import { Authenticator } from '@/features/auth/authenticator';
import { erp } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { eventTime, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import type { PaymentApprovalDetail, PaymentApprovalTask } from '@erp/contracts';
import { WorkflowList } from '@/features/journals/workflow-list';
import { PayrollTasks } from '@/features/payroll/payroll-tasks';
import { paymentApprovalsPath, useApprovalInbox } from './approval-notifications';
import './approval-tables.css';

const reviewerFields = [
  ['primaryId', 'Primary reviewer'],
  ['fallbackId', 'Fallback reviewer'],
  ['secondId', 'Second reviewer'],
] as const;

const labels: Record<PaymentApprovalRule['kind'], string> = {
  sale: 'Ticket sales',
  advance: 'Standalone advances',
  apply: 'Credit applications',
  ancillary: 'Post-sale ancillaries',
  reissue: 'Ticket reissues',
  receipt: 'Ticket collections',
  receive: 'Receive Voucher',
  payment: 'Payments and expenses',
  contra: 'Contra and cash transfers',
  journal: 'Manual journals',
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
  fallbackId: null,
  secondId: null,
  secondFrom: null,
  escalateAfterHours: 24,
  emailEnabled: true,
});

import { ReceiptControlPanel } from '../ticketing/receipt-corrections';
export function PaymentApprovalRules() {
  const policy = useCompanyQuery<PaymentApprovalSettings>(paymentApprovalsPath + '/settings');
  return (
    <section id="approval-rules" className="stack">
      {policy.data?.ownership?.isOwner !== false && (
        <Panel title="Approval Matrix">
          {policy.error && <Failure error={policy.error} />}
          {policy.data ? (
            <RulesForm key={policy.data.revision} policy={policy.data} reload={policy.refetch} />
          ) : (
            !policy.error && <div className="panel-body">Loading approval rules…</div>
          )}
        </Panel>
      )}
      {policy.data?.ownership && (
        <CompanyOwnerPanel
          key={policy.data.ownership.version}
          info={policy.data.ownership}
          enabled={policy.data.mode === 'custom'}
          currency={policy.data.currency}
          reload={policy.refetch}
        />
      )}
      {policy.data?.ownership?.isOwner && <ReceiptControlPanel mode="settings" />}
    </section>
  );
}

function initialRules(policy: PaymentApprovalSettings): PaymentApprovalRule[] {
  return paymentApprovalKinds.map((kind) => {
    const existing = policy.rules.find((r) => r.kind === kind);
    if (existing) return { ...existing, notifyOwner: existing.notifyOwner ?? false };
    const parent =
      kind === 'advance' || kind === 'apply'
        ? 'receipt'
        : kind === 'ancillary' || kind === 'reissue'
          ? 'sale'
          : undefined;
    const inherited = parent && policy.rules.find((r) => r.kind === parent);
    return inherited
      ? { ...inherited, kind, staffRules: undefined, restrictions: undefined, notifyOwner: false }
      : { ...emptyRule(kind), notifyOwner: false };
  });
}

function RulesForm({
  policy,
  reload,
}: {
  policy: PaymentApprovalSettings;
  reload: () => Promise<unknown>;
}) {
  const { caps, generation, scope, refreshAfterChange, timezone } = useCompany();
  const query = useQueryClient();
  const [templates, setTemplates] = useState<ApprovalTemplate[]>(policy.templates ?? []);
  const [rules, change] = useState(() => initialRules(policy));
  const [error, setError] = useState<unknown>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState(false);
  const canEdit =
    caps.permissions.includes('accounting.posting_config.manage') &&
    policy.ownership?.isOwner === true;

  const dirty =
    JSON.stringify(templates) !== JSON.stringify(policy.templates ?? []) ||
    JSON.stringify(rules) !== JSON.stringify(initialRules(policy));
  const update = (kind: PaymentApprovalRule['kind'], values: Partial<PaymentApprovalRule>) => {
    change((list) => list.map((rule) => (rule.kind === kind ? { ...rule, ...values } : rule)));
  };

  async function save(form: HTMLFormElement) {
    setIssue('');
    setError(undefined);
    if (
      rules.some(
        (r) =>
          (!!r.delegation &&
            [r.primaryId, r.secondId, r.fallbackId, r.assignment?.reviewerId].includes(
              r.delegation.reviewerId,
            )) ||
          (r.assignment &&
            [r.primaryId, r.secondId, r.fallbackId].includes(r.assignment.reviewerId)),
      )
    ) {
      setIssue(
        'Choose different reviewers for delegation, assignment, primary, backup and second review.',
      );
      return;
    }
    const request = routingSaveSchema.safeParse({
      expectedRevision: policy.revision,
      enabled: !!policy.enabled,
      mode: policy.mode,
      templates,
      rules,
    });
    if (!request.success) {
      const issues: FormIssue[] = [];
      for (const issue of request.error.issues) {
        const [, index, key] = issue.path;
        if (issue.path[0] === 'templates' || key === 'staffRules') {
          setIssue(
            'Check staff limits and templates in Custom. Enter positive amounts and unique template names.',
          );
          return;
        }
        const rule = typeof index === 'number' ? rules[index] : undefined;
        if (!rule || typeof index !== 'number') {
          issues.push({ message: issue.message });
          continue;
        }
        const add = (field: string, message: string) => {
          issues.push({ field: ['rules', index, field], message });
        };
        if (key === 'assignment') {
          add('assignment', 'Choose a matching entry and an eligible alternate reviewer.');
        } else if (key === 'delegation') {
          add('delegation', 'Enter a maximum amount and expiry for the delegate.');
        } else if (key) {
          add(
            String(key),
            key === 'escalateAfterHours'
              ? 'Use 1 to 168 hours.'
              : key === 'secondFrom'
                ? 'Enter a positive threshold.'
                : 'Select an eligible reviewer.',
          );
        } else if (issue.message === 'Select different reviewers.') {
          for (const field of ['primaryId', 'fallbackId', 'secondId'] as const) {
            if (
              rule[field] &&
              [rule.primaryId, rule.fallbackId, rule.secondId].filter((id) => id === rule[field])
                .length > 1
            )
              add(field, issue.message);
          }
        } else add(rule.secondId ? 'secondFrom' : 'secondId', issue.message);
      }
      setIssue(showFormIssues(form, issues)[0]?.message ?? '');
      return;
    }
    if (
      rules.some(
        (r) =>
          r.delegation &&
          (!(Date.parse(r.delegation.until) > Date.now()) ||
            Date.parse(r.delegation.until) > Date.now() + 90 * 86400000),
      )
    ) {
      setIssue('Choose a future delegation expiry within 90 days or remove the expired delegate.');
      return;
    }
    await commit(request.data);
  }
  async function commit(body: PaymentApprovalSave) {
    setError(undefined);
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
        { method: 'POST', body },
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
    <>
      <div className="panel-body stack">
        <ApprovalMatrix
          change={change}
          key={policy.offAlerts?.version ?? 0}
          saveAlerts={(kinds) =>
            void commit({
              action: 'off_alerts',
              expectedRevision: policy.revision,
              expectedAlertVersion: policy.offAlerts?.version ?? 0,
              kinds,
            })
          }
          templates={templates}
          setTemplates={setTemplates}
          policy={policy}
          rules={rules}
          labels={labels}
          canEdit={canEdit}
          busy={busy}
          dirty={dirty}
          activate={(mode) =>
            void commit({
              action: 'activation',
              expectedRevision: policy.revision,
              enabled: mode !== 'standard',
              mode,
            })
          }
        />
        {error !== undefined && error !== null && <Failure error={error} />}
        {policy.revisions?.length ? (
          <details>
            <summary>Routing history · Version {policy.revision}</summary>
            {policy.revisions.map((r) => (
              <div key={r.revision}>
                Version {r.revision} · {modeName(r.mode ?? (r.enabled ? 'custom' : 'standard'))} ·{' '}
                {r.name} · {eventTime(r.at, timezone)}
              </div>
            ))}
          </details>
        ) : null}
      </div>
      <form
        className="panel-body stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save(event.currentTarget);
        }}
      >
        <strong>Reviewers and notifications</strong>
        <div className="muted">
          {policy.revision
            ? 'Saved routing version ' + String(policy.revision)
            : 'Approval routing is awaiting company setup.'}{' '}
          Thresholds use {policy.currency}. For email, the owner must test the preferred shared
          Accounts sender in Mail Centre. A backup can review after the deadline or failed delivery.
          These reviewer settings apply only in Custom and Strict modes.
        </div>
        {policy.staff.length < 1 && (
          <Notice title="Assign independent reviewers before publishing">
            Reviewers need the relevant approval and posting permissions in this company.
          </Notice>
        )}
        <div
          className="table-region approval-rules-grid"
          tabIndex={0}
          aria-label="Reviewer assignments"
        >
          <table aria-label="Payment approval rules">
            <thead>
              <tr>
                <th scope="col">Transaction</th>
                {reviewerFields.map(([field, label]) => (
                  <th scope="col" key={field}>
                    {label}
                  </th>
                ))}
                <th scope="col">Threshold</th>
                <th scope="col">Fallback hours</th>
                <th scope="col">Email</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule, index) => {
                const ticket = [
                  'advance',
                  'apply',
                  'ancillary',
                  'reissue',
                  'sale',
                  'receipt',
                  'supplier_payment',
                  'supplier_correction',
                  'refund',
                ].includes(rule.kind);
                const staff = policy.staff.filter((actor) =>
                  ticket
                    ? actor.ticket
                    : rule.kind === 'supplier_bill'
                      ? actor.bill
                      : actor.journal,
                );
                return (
                  <tr key={rule.kind}>
                    <th scope="row">{labels[rule.kind]}</th>
                    {reviewerFields.map(([field, label]) => (
                      <td key={field} data-label={label}>
                        <select
                          aria-label={labels[rule.kind] + ' ' + label.toLowerCase()}
                          data-validation-field={'rules.' + String(index) + '.' + field}
                          value={rule[field] ?? ''}
                          disabled={!canEdit || busy}
                          onChange={(event) => {
                            update(rule.kind, {
                              [field]:
                                field !== 'primaryId'
                                  ? event.target.value || null
                                  : event.target.value,
                              ...(field === 'secondId' && !event.target.value
                                ? { secondFrom: null }
                                : {}),
                            });
                          }}
                        >
                          <option value="">
                            {field === 'secondId'
                              ? 'One approval'
                              : field === 'fallbackId'
                                ? 'No backup'
                                : 'Choose reviewer'}
                          </option>
                          {staff.map((person) => (
                            <option key={person.id} value={person.id}>
                              {person.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    ))}
                    <td data-label="Threshold">
                      <input
                        data-validation-field={'rules.' + String(index) + '.secondFrom'}
                        value={rule.secondFrom ?? ''}
                        inputMode="decimal"
                        disabled={!canEdit || busy || !rule.secondId}
                        aria-label={labels[rule.kind] + ' second approval threshold'}
                        onChange={(e) => {
                          update(rule.kind, { secondFrom: e.target.value || null });
                        }}
                      />
                    </td>
                    <td data-label="Fallback hours">
                      <input
                        data-validation-field={'rules.' + String(index) + '.escalateAfterHours'}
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
                    <td data-label="Notification">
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
        <details className="ac-delegate">
          <summary>Reviewer by staff, role or branch</summary>
          <p>
            Use a different primary reviewer for matching submissions. The above limits, fallback
            and second review still apply.
          </p>
          {rules.map((r, index) => {
            const a = r.assignment;
            const choices = policy.staff.filter(
              (p) =>
                ([
                  'sale',
                  'receipt',
                  'supplier_payment',
                  'supplier_correction',
                  'refund',
                  'advance',
                  'apply',
                  'ancillary',
                  'reissue',
                ].includes(r.kind)
                  ? p.ticket
                  : r.kind === 'supplier_bill'
                    ? p.bill
                    : p.journal) &&
                ![r.primaryId, r.fallbackId, r.secondId, r.delegation?.reviewerId].includes(p.id),
            );
            return (
              <div className="ac-delegate-row" key={r.kind}>
                <strong>{labels[r.kind]}</strong>
                <label>
                  Match
                  <select
                    aria-label={labels[r.kind] + ' match'}
                    value={a?.target ?? ''}
                    disabled={!canEdit || busy}
                    onChange={(e) => {
                      update(r.kind, {
                        assignment: e.target.value
                          ? {
                              target: e.target.value as 'role' | 'staff' | 'branch',
                              targetId: '',
                              reviewerId: '',
                            }
                          : null,
                      });
                    }}
                  >
                    <option value="">Default routing</option>
                    <option value="staff">Staff member</option>
                    <option value="role">Staff role</option>
                    <option value="branch">Transaction branch</option>
                  </select>
                </label>
                <label>
                  Applies to
                  <select
                    value={a?.targetId ?? ''}
                    data-validation-field={'rules.' + String(index) + '.assignment'}
                    disabled={!a || !canEdit || busy}
                    onChange={(e) => {
                      if (a) update(r.kind, { assignment: { ...a, targetId: e.target.value } });
                    }}
                  >
                    <option value="">Choose</option>
                    {a &&
                      policy.targets?.[a.target].map((p) => (
                        <option value={p.id} key={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Primary reviewer
                  <select
                    aria-label={labels[r.kind] + ' alternate reviewer'}
                    value={a?.reviewerId ?? ''}
                    disabled={!a || !canEdit || busy}
                    onChange={(e) => {
                      if (a) update(r.kind, { assignment: { ...a, reviewerId: e.target.value } });
                    }}
                  >
                    <option value="">Choose reviewer</option>
                    {choices.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })}
        </details>
        <details className="ac-delegate">
          <summary>
            Temporary delegation ·{' '}
            {
              rules.filter((r) => r.delegation && Date.parse(r.delegation.until) > Date.now())
                .length
            }{' '}
            configured
          </summary>
          <p>
            Choose an independent reviewer, maximum amount in {policy.currency} and expiry within 90
            days. Only first-stage decisions can be delegated. Times use this computer’s time zone.
          </p>
          {rules.map((r, index) => {
            const eligible = policy.staff.filter(
              (a) =>
                ([
                  'sale',
                  'receipt',
                  'supplier_payment',
                  'supplier_correction',
                  'refund',
                  'advance',
                  'apply',
                  'ancillary',
                  'reissue',
                ].includes(r.kind)
                  ? a.ticket
                  : r.kind === 'supplier_bill'
                    ? a.bill
                    : a.journal) &&
                ![r.primaryId, r.fallbackId, r.secondId, r.assignment?.reviewerId].includes(a.id),
            );
            const d = r.delegation;
            const date = d?.until ? new Date(d.until) : null;
            return (
              <div className="ac-delegate-row" key={r.kind}>
                <strong>{labels[r.kind]}</strong>
                <label>
                  Delegate
                  <select
                    aria-label={labels[r.kind] + ' delegate'}
                    value={d?.reviewerId ?? ''}
                    disabled={!canEdit || busy}
                    onChange={(e) => {
                      update(r.kind, {
                        delegation: e.target.value
                          ? { reviewerId: e.target.value, limit: '', until: '' }
                          : null,
                      });
                    }}
                  >
                    <option value="">No delegation</option>
                    {eligible.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Maximum amount
                  <input
                    inputMode="decimal"
                    disabled={!d || !canEdit || busy}
                    value={d?.limit ?? ''}
                    data-validation-field={'rules.' + String(index) + '.delegation'}
                    onChange={(e) => {
                      if (d) update(r.kind, { delegation: { ...d, limit: e.target.value } });
                    }}
                  />
                </label>
                <label>
                  Expires
                  <input
                    type="datetime-local"
                    disabled={!d || !canEdit || busy}
                    value={
                      date
                        ? new Date(date.getTime() - date.getTimezoneOffset() * 60000)
                            .toISOString()
                            .slice(0, 16)
                        : ''
                    }
                    onChange={(e) => {
                      if (d)
                        update(r.kind, {
                          delegation: {
                            ...d,
                            until: e.target.value ? new Date(e.target.value).toISOString() : '',
                          },
                        });
                    }}
                  />
                </label>
              </div>
            );
          })}
        </details>
        <Restrictions
          policy={policy}
          rules={rules}
          labels={labels}
          disabled={!canEdit || busy}
          update={update}
        />
        {issue && <Notice title={issue} tone="error" />}
        {canEdit && (
          <div className="actions">
            <Button type="submit" disabled={busy || !dirty || policy.staff.length < 1}>
              <Check size={16} />{' '}
              {busy ? 'Saving…' : policy.enabled ? 'Publish approval rules' : 'Save routing draft'}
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
    </>
  );
}

const centrePages = {
  overview: 'Approvals',
  pending: 'Pending Approvals',
  mine: 'My Requests',
  history: 'Approval History',
  notifications: 'Notification Settings',
  settings: 'Approval Settings',
} as const;
type View = keyof typeof centrePages;

export function PaymentApprovals({ base, id }: { base: string; id?: string }) {
  const view = !id ? 'overview' : Object.hasOwn(centrePages, id) ? (id as View) : null;
  if (!view && id) return <PaymentApprovalReview base={base} id={id} />;
  return <ApprovalCentre key={view} base={base} view={view ?? 'overview'} />;
}

function ApprovalCentre({ base, view }: { base: string; view: View }) {
  const { timezone, caps } = useCompany();
  const inbox = useApprovalInbox();
  const [search, setSearch] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [cursors, move] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const history = view === 'history';
  const paged = history || view === 'mine';
  const [status, filter] = useState('all');
  const archive = useCompanyQuery<{ items: PaymentApprovalTask[] }>(
    paymentApprovalsPath,
    {
      view: history ? 'history' : 'mine',
      status,
      ...(cursor ? { cursor } : {}),
      ...(submitted ? { search: submitted } : {}),
    },
    paged,
  );
  if (inbox.error) return <Failure error={inbox.error} />;
  if (!inbox.data) return <Notice title="Loading approvals" />;
  const { active, items, isOwner } = inbox.data;
  const manage =
    isOwner &&
    caps.permissions.includes('accounting.configuration.read') &&
    allowsSection(caps.sectionAccess, '/settings#approval-rules');
  if (view === 'notifications')
    return manage ? (
      <OwnerNotifications base={base} labels={labels} />
    ) : (
      <Notice title="Only the Company Owner can manage notifications." />
    );
  if (view === 'settings')
    return manage ? (
      <div className="stack approval-workspace">
        <PageHeading
          title="Approval Settings"
          actions={
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/approvals/notifications'}>
                Notification Settings
              </WorkspaceLink>
            </Button>
          }
        />
        <PaymentApprovalRules />
      </div>
    ) : (
      <Notice title="Only the Company Owner can manage approval settings." />
    );
  const today = (s: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(s));
  const day = today(new Date().toISOString());
  const open = items.filter((i) =>
    ['pending', 'awaiting_second', 'approved', 'posting_blocked'].includes(i.state),
  );
  const overdue = (i: PaymentApprovalTask) =>
    ['pending', 'awaiting_second'].includes(i.state) && Date.parse(i.fallbackAt) <= Date.now();
  const actionable = open.filter((i) => i.needsDecision);
  const ended = items.filter((i) => i.decidedAt && today(i.decidedAt) === day);
  const main = view === 'overview';
  const stats = [
    ['Pending', open.filter((i) => i.state === 'pending').length, 'pending', Clock3],
    ['Overdue', open.filter(overdue).length, 'overdue', AlarmClock],
    [
      'Approved today',
      inbox.data.approvedToday ?? ended.filter((i) => i.state === 'posted').length,
      'history',
      CheckCircle2,
    ],
    [
      'Rejected today',
      inbox.data.rejectedToday ?? ended.filter((i) => i.state === 'rejected' && !i.returned).length,
      'history',
      CircleX,
    ],
    [
      'Second review',
      open.filter((i) => i.state === 'awaiting_second').length,
      'awaiting_second',
      Users,
    ],
    [
      'Posting blocked',
      open.filter((i) => i.state === 'posting_blocked').length,
      'posting_blocked',
      ShieldAlert,
    ],
  ] as const;
  const pending = main || view === 'pending';
  const source = paged ? (archive.data?.items.slice(0, 40) ?? []) : open;
  const visible = paged
    ? source
    : source.filter(
        (i) =>
          (status === 'all' ||
            (status === 'overdue'
              ? overdue(i)
              : status === 'mine'
                ? i.needsDecision
                : status === 'returned'
                  ? i.returned
                  : !i.returned && i.state === status)) &&
          [i.reference, i.maker, i.serviceReference, i.amount, i.reviewer, transactionLabel(i.kind)]
            .join(' ')
            .toLowerCase()
            .includes(search.trim().toLowerCase()),
      );
  const total = open.reduce((a, i) => a.plus(i.amount), dec('0')).toFixed(2);
  const hasNext = paged && (archive.data?.items.length ?? 0) > 40;
  return (
    <div className="stack approval-workspace ac">
      <PageHeading
        title={centrePages[view]}
        actions={
          <>
            <span className="approval-state" data-state={active ? 'posted' : 'withdrawn'}>
              {active ? modeName(inbox.data.mode ?? 'custom') + ' mode' : 'Approval OFF'}
            </span>
            {manage && (
              <Button asChild variant="outline">
                <WorkspaceLink href={base + '/approvals/settings'}>
                  <Settings2 size={15} />
                  Approval Settings
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      {main && (
        <div className="ac-stats">
          {stats.map(([name, count, key, Icon]) => {
            const contents = (
              <>
                <span>
                  <Icon size={15} />
                  {name}
                </span>
                <strong>{count}</strong>
              </>
            );
            return key === 'history' ? (
              <WorkspaceLink key={name} href={base + '/approvals/history'}>
                {contents}
              </WorkspaceLink>
            ) : (
              <button
                type="button"
                key={name}
                data-tone={count ? key : undefined}
                aria-pressed={status === key}
                onClick={() => {
                  filter(status === key ? 'all' : key);
                }}
              >
                {contents}
              </button>
            );
          })}
        </div>
      )}
      {pending && isOwner && !!inbox.data.postingAlerts?.length && (
        <Panel
          title="Unread staff postings"
          aside={
            <WorkspaceLink className="text-link" href={base + '/approvals/notifications#history'}>
              Notification history
            </WorkspaceLink>
          }
        >
          <OwnerNoticeRows
            base={base}
            labels={labels}
            rows={inbox.data.postingAlerts}
            refresh={inbox.refetch}
          />
        </Panel>
      )}
      {pending && isOwner && !!inbox.data.directAlerts?.length && (
        <Panel title="Direct postings today">
          <small>
            Latest owner alerts · No approval needed. See Approval History for all direct postings.
          </small>
          <RequestTable base={base} rows={inbox.data.directAlerts} history />
        </Panel>
      )}
      <Panel
        title={pending ? 'Notification inbox' : history ? 'Decision history' : 'Submitted by me'}
        icon={<Inbox size={16} />}
        aside={
          pending && (
            <span className="ac-total">
              {actionable.length} for you · {open[0]?.currency} {exact(total)} pending
            </span>
          )
        }
      >
        <div className="ac-tools">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              move([]);
              setSubmitted(search.trim());
            }}
          >
            <input
              type="search"
              maxLength={100}
              placeholder={
                history
                  ? 'Search references, people, decisions or reasons'
                  : 'Search reference, type or staff'
              }
              aria-label="Search approvals"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (!e.target.value) {
                  setSubmitted('');
                  move([]);
                }
              }}
            />
            {paged && (
              <Button type="submit" variant="outline">
                Search
              </Button>
            )}
          </form>
          <select
            value={status}
            onChange={(e) => {
              filter(e.target.value);
              move([]);
            }}
            aria-label="Filter requests"
          >
            <option value="all">All statuses</option>
            {history && isOwner && <option value="direct">Direct postings</option>}
            {history && isOwner && <option value="notified">Owner alerts</option>}
            {!history && (
              <>
                {pending && <option value="mine">For my decision</option>}
                <option value="overdue">Overdue</option>
              </>
            )}
            {Object.entries(states)
              .filter(([key]) =>
                history
                  ? ['posted', 'rejected', 'withdrawn'].includes(key)
                  : !pending || !['posted', 'rejected', 'withdrawn'].includes(key),
              )
              .map(([k, label]) => (
                <option value={k} key={k}>
                  {label}
                </option>
              ))}
            {!pending && <option value="returned">Returned for correction</option>}
          </select>
          <Button
            variant="outline"
            onClick={() => {
              filter('all');
              setSearch('');
              setSubmitted('');
              move([]);
            }}
          >
            Clear
          </Button>
        </div>
        {paged && archive.error ? (
          <Failure error={archive.error} />
        ) : paged && !archive.data ? (
          <Notice title="Loading history" />
        ) : (
          <RequestTable base={base} rows={visible} history={history} />
        )}
        {paged && (hasNext || cursor) && (
          <div className="ac-tools">
            <Button
              variant="outline"
              disabled={!cursor}
              onClick={() => {
                move((p) => p.slice(0, -1));
              }}
            >
              Newer
            </Button>
            <span>Page {cursors.length + 1}</span>
            <Button
              variant="outline"
              disabled={!hasNext}
              onClick={() => {
                const last = source.at(-1);
                if (last) move((p) => [...p, last.id]);
              }}
            >
              Older
            </Button>
          </div>
        )}
      </Panel>
      {main && (
        <Panel
          title="Recent decisions"
          icon={<History size={16} />}
          aside={
            <WorkspaceLink className="text-link" href={base + '/approvals/history'}>
              View history
            </WorkspaceLink>
          }
        >
          <RequestTable
            base={base}
            history
            rows={items
              .filter((i) => ['rejected', 'posted', 'withdrawn'].includes(i.state))
              .slice(0, 5)}
          />
        </Panel>
      )}
      {pending && (
        <>
          <PayrollTasks base={base} />
          <PartyTransfers />
          <ReceiptControlPanel mode="review" base={base} />
          {!active && <WorkflowList base={base} approvals />}
        </>
      )}
    </div>
  );
}

function RequestTable({
  base,
  rows,
  history,
}: {
  base: string;
  rows: PaymentApprovalTask[];
  history: boolean;
}) {
  const { timezone } = useCompany();
  if (!rows.length)
    return (
      <div className="ac-empty">
        <CheckCircle2 size={18} />
        {history ? 'No matching decisions' : 'No matching requests'}
      </div>
    );
  return (
    <div className="table-region approval-review-grid" tabIndex={0} aria-label="Payment requests">
      <table className="approval-requests" aria-label="Approval requests">
        <thead>
          <tr>
            <th>Transaction</th>
            <th>Submitted by</th>
            <th className="amount">Amount</th>
            <th>Status</th>
            <th>{history ? 'Decided by' : 'Reviewer'}</th>
            <th>Notification</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i.id}>
              <th scope="row">
                <TransactionBadge kind={i.kind} />
                <div className="ac-ref">{i.serviceReference ?? i.reference}</div>
              </th>
              <td data-label="Submitted by">
                {i.maker}
                <small>{eventTime(i.submittedAt, timezone)}</small>
              </td>
              <td data-label="Amount" className="amount">
                {i.currency} {exact(i.amount)}
              </td>
              <td data-label="Status">
                <span className="approval-state" data-state={i.state}>
                  {i.direct ? 'Posted directly' : i.returned ? 'Returned' : states[i.state]}
                </span>
                {i.escalated && <small>Escalated to backup</small>}
                {i.delegated && <small>Delegated to you</small>}
                {!!i.risks?.length && (
                  <small className="ac-risk">{i.risks.length} risk flags</small>
                )}
              </td>
              <td data-label="Reviewer">
                {i.direct ? i.directRule : history ? (i.decidedBy ?? '—') : (i.reviewer ?? '—')}
                {i.direct && i.decisionReason && <small>{i.decisionReason}</small>}
                {i.direct && !!i.policyVersion && <small>Policy v{i.policyVersion}</small>}
                <small>
                  {history
                    ? i.decidedAt
                      ? eventTime(i.decidedAt, timezone)
                      : ''
                    : i.state === 'pending'
                      ? eventTime(i.fallbackAt, timezone)
                      : ''}
                </small>
              </td>
              <td data-label="Email">
                {i.direct
                  ? i.notified
                    ? 'Owner alert'
                    : '—'
                  : i.mailState === 'captured'
                    ? 'Test mailbox'
                    : i.mailState === 'failed'
                      ? 'Delivery failed'
                      : i.mailState === 'disabled'
                        ? 'Inbox only'
                        : i.mailState}
              </td>
              <td data-label="Action">
                <WorkspaceLink
                  className="text-link"
                  href={
                    i.direct && i.journalId
                      ? base + '/posted/' + i.journalId
                      : base + '/approvals/' + i.id
                  }
                >
                  {i.direct ? 'View journal' : i.needsDecision ? 'Review' : 'View details'}
                </WorkspaceLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
  const [rejecting, setRejecting] = useState<false | 'return' | 'reject'>(false);
  const [reason, setReason] = useState('');
  const item = review.data;

  async function decide(decision: 'approve' | 'retry' | 'reject' | 'return') {
    if (!item?.needsDecision || saving.current) return;
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    const details = {
      expectedVersion: item.version,
      digest: item.digest,
      decision,
      channel: window.location.hash === '#email' ? 'email' : 'inbox',
      ...((decision === 'reject' || decision === 'return') && { reason: reason.trim() }),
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
        title={item.serviceReference ? 'Service voucher' : transactionLabel(item.kind)}
        subtitle={item.reference}
        actions={
          <Button asChild variant="outline">
            <WorkspaceLink href={base + '/approvals'}>Notification inbox</WorkspaceLink>
          </Button>
        }
      />
      <Panel title={item.returned ? 'Returned for correction' : states[item.state]}>
        <div className="panel-body stack">
          <div className="actions">
            <strong>
              {item.currency} {exact(item.amount)}
            </strong>
            <span>{item.date}</span>
            <span>Submitted by {item.maker}</span>
          </div>
          <div className="muted">
            Submitted {eventTime(item.submittedAt, timezone)} · Policy v{item.policyVersion} ·
            Reviewer {item.reviewer ?? '—'}{' '}
            {item.saleId && (
              <WorkspaceLink className="text-link" href={base + '/ticketing/' + item.saleId}>
                Original receipt
              </WorkspaceLink>
            )}{' '}
            {item.journalId && (
              <WorkspaceLink className="text-link" href={base + '/posted/' + item.journalId}>
                Posted journal
              </WorkspaceLink>
            )}
          </div>
          {!!item.risks?.length && (
            <Notice title="Review before approving">
              {item.risks.map((v) => (
                <div key={v}>{v}</div>
              ))}
            </Notice>
          )}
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
                      setRejecting('reject');
                    }}
                  >
                    Reject
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setRejecting('return');
                    }}
                  >
                    Return for correction
                  </Button>
                </>
              )}
            </div>
          )}
          {item.needsDecision && rejecting && (
            <div className="stack">
              <label>
                Reason for {rejecting === 'return' ? 'correction' : 'rejection'} (at least 10
                characters)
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
                  onClick={() => void decide(rejecting)}
                >
                  Confirm {rejecting === 'return' ? 'return' : 'rejection'}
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
                {eventTime(event.at, timezone)} · {event.name} · {event.action} ·{' '}
                {event.channel === 'email' ? 'Email link' : 'Inbox'}
                {event.reason && ' · ' + event.reason}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
