'use client';

import { useState } from 'react';
import {
  paymentApprovalKinds,
  postingNoticeRulesSchema,
  transactionAssured,
  type PostingNotice,
  type PostingNoticeRule,
  type PostingNoticeRules,
  type PaymentApprovalSettings,
  type PaymentApprovalSave,
} from '@erp/contracts';
import { Bell, History, Inbox, Mail, Save, Settings2, Copy, Check, RotateCcw } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { eventTime, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { Authenticator } from '@/features/auth/authenticator';
import { paymentApprovalsPath } from './approval-notifications';
import type { Kind, Labels } from './staff-decision';
import './owner-notifications.css';

const quiet: PostingNoticeRule = { inbox: false, email: 'off', minimum: null };
const channels = { off: 'Off', instant: 'Instant', daily: 'Daily summary' };
const states = {
  none: 'Off',
  waiting: 'Waiting for mail',
  sending: 'Sending',
  captured: 'Test mailbox',
  failed: 'Failed',
  unknown: 'Check delivery',
};

export function noticeDefaults(policy: PaymentApprovalSettings) {
  const saved = policy.offAlerts?.matrix;
  if (saved) return saved;
  const defaults: PostingNoticeRules = {};
  for (const kind of paymentApprovalKinds) {
    if (
      policy.mode === 'custom'
        ? policy.rules.some((r) => r.kind === kind && r.notifyOwner)
        : policy.mode !== 'strict' && policy.offAlerts?.kinds.includes(kind)
    )
      defaults[kind] = { ...quiet, inbox: true };
  }
  return { default: defaults } as Record<string, PostingNoticeRules>;
}

export function copyNoticeRules(matrix: Record<string, PostingNoticeRules>, person: string) {
  const next: PostingNoticeRules = {};
  for (const kind of paymentApprovalKinds)
    next[kind] = { ...(matrix[person]?.[kind] ?? matrix.default?.[kind] ?? quiet) };
  return next;
}

function useOwnerAction() {
  const { caps, generation, scope, refreshAfterChange } = useCompany();
  const [error, fail] = useState<unknown>();
  const [busy, working] = useState(false);
  const [verify, authenticate] = useState(false);
  const submit = async (body: PaymentApprovalSave) => {
    fail(undefined);
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      authenticate(true);
      return false;
    }
    working(true);
    try {
      await erp(
        generation,
        paymentApprovalsPath + '/settings',
        scope,
        {},
        { method: 'POST', body },
      );
      await refreshAfterChange(paymentApprovalsPath, true);
      return true;
    } catch (problem) {
      fail(problem);
      return false;
    } finally {
      working(false);
    }
  };
  return {
    busy,
    submit,
    feedback: (
      <>
        {error !== undefined && error !== null && <Failure error={error} />}
        {verify && (
          <Authenticator
            generation={generation}
            onVerified={async () => {
              await refreshAfterChange(paymentApprovalsPath, true);
            }}
            onClose={() => {
              authenticate(false);
            }}
          />
        )}
      </>
    ),
  };
}

export function OwnerNoticeRows({
  rows,
  base,
  labels,
  refresh,
}: {
  rows: PostingNotice[];
  base: string;
  labels: Labels;
  refresh: () => Promise<unknown>;
}) {
  const { timezone } = useCompany();
  const action = useOwnerAction();
  return (
    <>
      {action.feedback}
      <div className="table-region on-table">
        <table aria-label="Staff posting notifications">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Prepared by</th>
              <th>Posted</th>
              <th className="on-money">Journal debits</th>
              <th>Email</th>
              <th>Inbox</th>
              <th>Journal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.journalId}>
                <td>
                  <strong>{labels[row.kind]}</strong>
                  <small>{row.reviewed ? 'After final approval' : 'Direct posting'}</small>
                </td>
                <td>{row.maker}</td>
                <td>{eventTime(row.at, timezone)}</td>
                <td className="on-money">
                  {row.currency} {exact(row.amount)}
                </td>
                <td>
                  <span className="on-state" data-state={row.state}>
                    {row.state === 'waiting' && row.email === 'daily'
                      ? 'Daily queue'
                      : states[row.state]}
                  </span>
                  {row.email !== 'off' && (
                    <small>
                      {channels[row.email]}
                      {row.finishedAt ? ' · ' + eventTime(row.finishedAt, timezone) : ''}
                    </small>
                  )}
                </td>
                <td>
                  {row.readAt ? (
                    <>
                      <span>Read</span>
                      <small>{eventTime(row.readAt, timezone)}</small>
                    </>
                  ) : row.inbox ||
                    ['failed', 'unknown', 'waiting', 'sending'].includes(row.state) ? (
                    <Button
                      variant="outline"
                      disabled={action.busy}
                      onClick={() => {
                        void action
                          .submit({ action: 'notification_read', journalId: row.journalId })
                          .then(async (ok) => {
                            if (ok) await refresh();
                          });
                      }}
                    >
                      Mark read
                    </Button>
                  ) : (
                    'Email only'
                  )}
                </td>
                <td>
                  <WorkspaceLink className="text-link" href={base + '/posted/' + row.journalId}>
                    {row.reference}
                  </WorkspaceLink>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NoticeHistory({ base, labels }: { base: string; labels: Labels }) {
  const [cursors, move] = useState<string[]>([]);
  const [search, find] = useState('');
  const [query, filter] = useState('');
  const cursor = cursors.at(-1);
  const feed = useCompanyQuery<{ items: PostingNotice[] }>(
    paymentApprovalsPath,
    {
      view: 'history',
      status: 'notifications',
      ...(query ? { search: query } : {}),
      ...(cursor ? { cursor } : {}),
    },
    true,
    () => 30000,
  );
  const rows = feed.data?.items.slice(0, 40) ?? [];
  return (
    <Panel title="Notification history" icon={<History size={16} />}>
      <div className="panel-body stack">
        <form
          className="on-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            move([]);
            filter(search.trim());
          }}
        >
          <input
            maxLength={100}
            aria-label="Search notification history"
            placeholder="Staff or journal number"
            value={search}
            onChange={(e) => {
              find(e.target.value);
            }}
          />
          <Button variant="outline" type="submit">
            Search
          </Button>
          <small>Read status tracks the inbox. Emails use the local test mailbox.</small>
        </form>
        {feed.error ? (
          <Failure error={feed.error} />
        ) : !feed.data ? (
          <small>Loading history…</small>
        ) : !rows.length ? (
          <p>
            {query
              ? 'No matching notifications.'
              : 'No staff postings have matched your notification rules yet.'}
          </p>
        ) : (
          <OwnerNoticeRows base={base} labels={labels} rows={rows} refresh={feed.refetch} />
        )}
        {(cursors.length > 0 || (feed.data?.items.length ?? 0) > 40) && (
          <div className="on-toolbar">
            <Button
              variant="outline"
              disabled={!cursors.length}
              onClick={() => {
                move(cursors.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={(feed.data?.items.length ?? 0) <= 40}
              onClick={() => {
                const id = rows.at(-1)?.journalId;
                if (id) move([...cursors, id]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}

function NoticeEditor({
  policy,
  labels,
  refresh,
}: {
  policy: PaymentApprovalSettings;
  labels: Labels;
  refresh: () => Promise<unknown>;
}) {
  const { caps, timezone } = useCompany();
  const action = useOwnerAction();
  const [target, select] = useState('default');
  const [from, choose] = useState('');
  const [changes, edit] = useState<PostingNoticeRules | null>(null);
  const [saved, confirmSave] = useState(false);
  const [version, start] = useState(policy.offAlerts?.version ?? 0);
  const matrix = noticeDefaults(policy);
  const current = changes ?? matrix[target] ?? {};
  const personal = target !== 'default';
  const members = (policy.members ?? []).filter((x) => x.id !== policy.ownership?.userId);
  const list = members.map((m) => (
    <option key={m.id} value={m.id}>
      {m.name}
    </option>
  ));
  function update(next: PostingNoticeRules | null) {
    if (!changes) start(policy.offAlerts?.version ?? 0);
    edit(next);
    confirmSave(false);
  }
  const canSave = postingNoticeRulesSchema.safeParse(current).success && !!changes;
  const mutate = (kind: Kind, rule: PostingNoticeRule | null) => {
    if (rule) update({ ...current, [kind]: rule });
    else update(Object.fromEntries(Object.entries(current).filter(([key]) => key !== kind)));
  };
  const save = async () => {
    if (!canSave) return;
    const ok = await action.submit({
      action: 'notification_rules',
      staffId: personal ? target : null,
      choices: current,
      expectedRevision: policy.revision,
      expectedAlertVersion: version,
    });
    if (ok) {
      await refresh();
      edit(null);
      confirmSave(true);
      choose('');
    }
  };
  return (
    <Panel
      title="Staff posting rules"
      icon={<Bell size={17} />}
      aside={
        <small>
          {policy.currency} · {timezone}
        </small>
      }
    >
      <div className="panel-body stack">
        <div className="on-toolbar">
          <label>
            Staff member
            <select
              aria-label="Staff member"
              value={target}
              disabled={!!changes || action.busy}
              onChange={(e) => {
                select(e.target.value);
                choose('');
                confirmSave(false);
              }}
            >
              <option value="default">All staff · Defaults</option>
              {list}
            </select>
          </label>
          <label>
            Copy settings from
            <select
              value={from}
              disabled={action.busy}
              onChange={(e) => {
                choose(e.target.value);
              }}
            >
              <option value="">Choose a profile</option>
              {personal && <option value="default">All staff · Defaults</option>}
              {members
                .filter((x) => x.id !== target)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
          <Button
            variant="outline"
            disabled={!from || action.busy}
            onClick={() => {
              update(copyNoticeRules(matrix, from));
            }}
          >
            <Copy size={15} />
            Copy settings
          </Button>
          {personal && (
            <Button
              variant="outline"
              disabled={action.busy || !Object.keys(current).length}
              onClick={() => {
                update({});
              }}
            >
              <RotateCcw size={15} />
              Use all defaults
            </Button>
          )}
        </div>
        <small>
          After posting in any approval mode · Minimum uses total journal debits, including both
          sides of a ticket sale. Leave blank for any amount.
        </small>
        {action.feedback}
        <div className="table-region on-table">
          <table aria-label="Owner notification rules">
            <thead>
              <tr>
                <th>Transaction</th>
                <th>
                  <Inbox size={14} /> In-app
                </th>
                <th>
                  <Mail size={14} /> Email
                </th>
                <th>Minimum · {policy.currency}</th>
                {personal && <th>Rule</th>}
              </tr>
            </thead>
            <tbody>
              {(Object.keys(labels) as Kind[]).map((k) => {
                const row = current[k] ?? matrix.default?.[k] ?? quiet;
                const change = (values: Partial<PostingNoticeRule>) => {
                  mutate(k, { ...row, ...values });
                };
                const invalid = !postingNoticeRulesSchema.safeParse({ [k]: row }).success;
                return (
                  <tr key={k}>
                    <th scope="row">{labels[k]}</th>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={labels[k] + ' in-app'}
                        checked={row.inbox}
                        disabled={action.busy}
                        onChange={(e) => {
                          change({ inbox: e.target.checked });
                        }}
                      />
                    </td>
                    <td>
                      <select
                        aria-label={labels[k] + ' email frequency'}
                        disabled={action.busy}
                        value={row.email}
                        onChange={(e) => {
                          change({ email: e.target.value as PostingNoticeRule['email'] });
                        }}
                      >
                        {Object.entries(channels).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-invalid={invalid}
                        aria-label={labels[k] + ' notification minimum'}
                        inputMode="decimal"
                        value={row.minimum ?? ''}
                        placeholder="Any amount"
                        disabled={action.busy}
                        onChange={(e) => {
                          change({ minimum: e.target.value || null });
                        }}
                      />
                      {invalid && (
                        <small role="alert">
                          Use a positive amount or zero, up to two decimals.
                        </small>
                      )}
                    </td>
                    {personal && (
                      <td>
                        {current[k] ? (
                          <button
                            type="button"
                            className="text-link"
                            disabled={action.busy}
                            onClick={() => {
                              mutate(k, null);
                            }}
                          >
                            Use default
                          </button>
                        ) : (
                          <small>Inherited</small>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <small>
          Instant mail uses the owner’s verified shared Accounts sender. Daily summaries group
          completed days after local midnight. Delivery problems appear in the inbox. This
          installation delivers to test mailboxes only.
        </small>
        <div className="on-toolbar on-actions">
          <span role="status">
            {saved
              ? 'Notification settings saved'
              : changes
                ? 'Unsaved changes'
                : personal
                  ? 'Inherited rows follow the defaults'
                  : 'Defaults apply to current and future staff'}
          </span>
          <Button
            variant="outline"
            disabled={action.busy || !changes}
            onClick={() => {
              update(null);
              choose('');
            }}
          >
            Discard
          </Button>
          <Button
            disabled={
              !canSave ||
              action.busy ||
              !caps.permissions.includes('accounting.posting_config.manage')
            }
            onClick={() => {
              void save();
            }}
          >
            {saved ? <Check size={15} /> : <Save size={15} />}
            {action.busy ? 'Saving…' : 'Save notifications'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

export function OwnerNotifications({ base, labels }: { base: string; labels: Labels }) {
  const settings = useCompanyQuery<PaymentApprovalSettings>(paymentApprovalsPath + '/settings');
  const [history, show] = useState(
    () => typeof window !== 'undefined' && window.location.hash === '#history',
  );
  return (
    <div className="stack approval-workspace">
      <PageHeading
        title="Notification Settings"
        actions={
          <Button
            variant="outline"
            onClick={() => {
              show(!history);
              window.history.replaceState(
                null,
                '',
                window.location.pathname + (history ? '' : '#history'),
              );
            }}
          >
            {history ? <Settings2 size={15} /> : <History size={15} />}
            {history ? 'Manage rules' : 'Notification history'}
          </Button>
        }
      />
      {settings.error ? (
        <Failure error={settings.error} />
      ) : !settings.data ? (
        <Notice title="Loading notifications" />
      ) : !settings.data.ownership?.isOwner ? (
        <Notice title="Owner access required" />
      ) : (
        <div hidden={history}>
          <NoticeEditor policy={settings.data} labels={labels} refresh={settings.refetch} />
        </div>
      )}
      {history && <NoticeHistory labels={labels} base={base} />}
    </div>
  );
}
