import { useState, useEffect, useRef, type SubmitEvent } from 'react';
import {
  RefreshCw,
  UserPlus,
  ShieldCheck,
  MonitorCheck,
  Cloud,
  Server,
  Clock3,
  FileDown,
  Activity,
  Database,
} from 'lucide-react';
import {
  operatorRoles,
  subscriptionRequestSchema,
  subscriptionResultSchema,
  type OperatorPanel,
  type PlatformPreferences,
} from '@erp/contracts';
import { Performance } from './performance-panel';
import { control, problem } from './control';
import { labels } from './utils';

import { evaluate, statusReport, type Monitor } from './monitoring';
export type { Monitor } from './monitoring';
type Targets = NonNullable<PlatformPreferences['backups']>;
type Member = OperatorPanel['team'][number];
const when = (v: string | number) =>
  new Date(v).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const fields = (e: SubmitEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
};
const roles = {
  Administrator: 'Pause, resume and renew agency subscriptions.',
  'Billing manager': 'Review balances, record payments and renew subscriptions.',
  'Support executive': 'Open and resolve support tickets.',
  'Technical administrator': 'Check service health and record backup results.',
  Auditor: 'Read agency balances, backup evidence and recent activity.',
};
function JobStatus({ info, targets }: { info: Monitor; targets?: Targets }) {
  const checks = evaluate(info, targets);
  const source = info.snapshot?.provider;
  return (
    <>
      <div className="op-box op-provider">
        <div className="op-line">
          <div>
            <h3>Supabase database backups</h3>
            <small>
              {source
                ? 'Provider checked ' + when(source.checkedAt)
                : 'Awaiting the first provider check'}
            </small>
          </div>
          <span
            className={
              'badge ' +
              (checks.state === 'Available'
                ? 'Active'
                : checks.state === 'In progress'
                  ? 'Scheduled'
                  : 'Expired')
            }
          >
            {checks.state}
          </span>
        </div>
        <div className="op-provider-grid">
          <div>
            <small>Completed backups</small>
            <b>{source && source.status !== 'unavailable' ? source.completed : '—'}</b>
          </div>
          <div>
            <small>Latest listed backup</small>
            <b>{source?.latest ? when(source.latest) : '—'}</b>
          </div>
          <div>
            <small>Point-in-time recovery</small>
            <b>{typeof source?.pitr !== 'boolean' ? 'Unknown' : source.pitr ? 'Enabled' : 'Off'}</b>
          </div>
        </div>
        {source?.windowStart && source.windowEnd && (
          <small>
            Provider recovery window · {when(source.windowStart)} – {when(source.windowEnd)}
          </small>
        )}
        <small>
          Automatic check every 30 minutes. File copies and restore drills require separate
          evidence.
        </small>
      </div>
      <ActionList items={checks.backups} />
      <h3>Operator reports</h3>
      <div className="op-cards">
        {checks.jobs.map(({ kind, status, completed, due }) => (
          <article key={kind}>
            <b>{kind}</b>
            <span
              className={
                'badge ' +
                (status === 'Recorded'
                  ? 'Active'
                  : status === 'No evidence'
                    ? 'Scheduled'
                    : 'Expired')
              }
            >
              {status}
            </span>
            <small>{completed ? when(completed) : 'Awaiting a job report'}</small>
            {due && <small>Due {when(due)}</small>}
          </article>
        ))}
      </div>
    </>
  );
}
function ActionList({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="op-guidance">
      <b>Needs attention · {items.length}</b>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
function Diagnostics({ info }: { info: Monitor }) {
  const checks = evaluate(info);
  const sample = info.snapshot;
  const items = [
    [MonitorCheck, 'Console', String(Math.floor(info.uptime / 60)) + ' min uptime'],
    [Server, 'Subscriber API', String(info.latency) + ' ms round trip'],
    [
      Database,
      'Database',
      info.panel.dbMs === undefined ? null : String(info.panel.dbMs) + ' ms transaction',
    ],
    [Cloud, 'Supabase Auth', info.authMs === null ? null : String(info.authMs) + ' ms'],
    [
      Clock3,
      'Background worker',
      checks.worker && sample ? 'Heartbeat · ' + when(sample.heartbeat) : null,
    ],
    [Activity, 'Subscriber sign-in', checks.site ? String(sample?.siteMs) + ' ms' : null],
  ] as const;
  return (
    <>
      <ActionList items={checks.health} />
      {info.panel.role === 'Owner' && <Performance info={info} />}
      <div className="op-cards">
        {items.map(([Icon, label, time]) => (
          <article key={label}>
            <Icon />
            <b>{label}</b>
            <span className={'badge ' + (time ? 'Active' : 'Expired')}>
              {time
                ? label === 'Background worker'
                  ? 'Monitoring'
                  : 'Responding'
                : label === 'Background worker' && sample
                  ? 'Stale'
                  : 'Unavailable'}
            </span>
            <small>
              {time ??
                (label === 'Background worker' && sample
                  ? 'Last signal · ' + when(sample.heartbeat)
                  : 'Check service status')}
            </small>
          </article>
        ))}
      </div>
      <div className="op-line">
        <div>
          <b>Service errors · {info.outages}</b>
          <small>Since console restart. Health refreshes every minute while visible.</small>
        </div>
        <small>Monitor only · job queues on standby</small>
      </div>
      {sample && (
        <details className="op-log">
          <summary>Service changes · {sample.changes.length}</summary>
          <small>Last 30 changes since worker start · {when(sample.started)}</small>
          {sample.changes.map((x) => (
            <div className="op-line" key={x.at + x.service}>
              <b>{x.service}</b>
              <span className={'badge ' + (x.status === 'available' ? 'Active' : 'Scheduled')}>
                {x.status}
              </span>
              <small>{when(x.at)}</small>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
function download(info: Monitor, targets?: Targets) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(statusReport(info, targets), null, 2)], { type: 'application/json' }),
  );
  link.href = url;
  link.download = 'service-status-' + info.panel.checkedAt.slice(0, 10) + '.json';
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export function OperatorTools({
  tab,
  initial,
  targets,
}: {
  tab: 'team' | 'health' | 'backups' | 'desk';
  initial?: Monitor;
  targets?: Targets;
}) {
  const [info, set] = useState(initial);
  const [error, fail] = useState(''),
    [message, say] = useState('');
  const [busy, wait] = useState(!initial);
  const [member, edit] = useState<Member | null | 'new'>(null);
  const [role, choose] = useState<Member['role']>('Support executive');
  const [kind, select] = useState('Database'),
    [outcome, mark] = useState('Succeeded');
  const [page, setPage] = useState(1),
    [search, filter] = useState('');
  const [showEvidence, expand] = useState(false);
  const [selected, pick] = useState('');
  const [task, action] = useState('');
  const pending = useRef<{ key: string; requestId: string } | undefined>(undefined);
  const health = tab === 'health' || initial?.panel.role === 'Technical administrator';
  const automatic =
    tab === 'health' || tab === 'backups' || initial?.panel.role === 'Technical administrator';
  const revision = useRef(0);
  const panel = info?.panel;
  const access = panel?.role;
  const technical = access === 'Technical administrator';
  const row = panel?.clients.find((b) => b.id === selected);
  async function load(next = page, q = search, passive = false) {
    const version = ++revision.current;
    if (!passive) wait(true);
    fail('');
    try {
      const result = await control<Monitor>({
        action: 'monitor',
        health: automatic,
        page: next,
        search: q,
        passive,
      });
      if (version !== revision.current) return;
      set(result);
      setPage(next);
      filter(q);
      pick('');
      action('');
    } catch (e) {
      if (version !== revision.current) return;
      fail(problem(e));
      set(undefined);
    } finally {
      if (version === revision.current) wait(false);
    }
  }
  useEffect(() => {
    if (!initial || health) void load();
  }, []);
  useEffect(() => {
    if (!automatic || busy || showEvidence) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load(1, '', true);
    }, 60000);
    return () => {
      clearInterval(timer);
    };
  }, [automatic, busy, showEvidence]);
  async function save(command: Record<string, unknown>) {
    if (busy) return;
    const key = JSON.stringify(command);
    if (pending.current?.key !== key) pending.current = { key, requestId: crypto.randomUUID() };
    const request = subscriptionRequestSchema.safeParse({
      requestId: pending.current.requestId,
      command,
    });
    if (!request.success) {
      fail(request.error.issues[0]?.message ?? 'Check the fields.');
      return;
    }
    wait(true);
    fail('');
    say('');
    try {
      const result = subscriptionResultSchema.parse(
        await control({ action: 'commit', request: request.data }),
      );
      const delivery = result.invitation;
      if (delivery?.status === 'failed') {
        const reasons = {
          'rate-limit': 'Email rate limit reached. Wait before retrying.',
          registered: 'Use a new, dedicated team email.',
          'team-only': 'This sender currently accepts Supabase project team addresses only.',
          unavailable: 'Invitation declined by the provider.',
        };
        throw Error(reasons[delivery.reason ?? 'unavailable']);
      }
      if (delivery?.status === 'unknown')
        throw Error('Invitation unconfirmed. Check the team list and inbox before retrying.');
      say(
        delivery
          ? 'Invitation accepted by Supabase. Check the recipient inbox.'
          : result.replay
            ? 'Already processed.'
            : 'Saved and recorded in history.',
      );
      edit(null);
      expand(false);
      pending.current = undefined;
      await load();
    } catch (e) {
      fail(problem(e));
    } finally {
      wait(false);
    }
  }
  function team(e: SubmitEvent<HTMLFormElement>) {
    const f = fields(e);
    if (!member) return;
    if (member === 'new') {
      if (!confirm('Send a Supabase invitation to ' + String(f.email) + ' as ' + role + '?'))
        return;
      void save({ action: 'teamInvite', role, ...f });
    } else
      void save({
        action: 'teamChange',
        role,
        userId: member.userId,
        version: member.version,
        paused: f.status === 'paused',
        reason: f.reason,
      });
  }
  function record(e: SubmitEvent<HTMLFormElement>) {
    const f = fields(e);
    if (f.completed)
      void save({
        action: 'backupEvidence',
        kind,
        outcome,
        ...f,
        completed: new Date(f.completed).toISOString(),
      });
  }
  function taskForm(e: SubmitEvent<HTMLFormElement>) {
    const values = fields(e);
    if (row && task && confirm('Apply ' + task + ' to ' + row.name + '?'))
      void save({ action: task, id: row.id, version: row.version, ...values });
  }
  const actions =
    access === 'Administrator'
      ? [row?.suspended ? 'resume' : 'suspend', 'renew']
      : access === 'Billing manager'
        ? ['payment', 'renew']
        : access === 'Support executive'
          ? ['support', 'resolve']
          : [];
  const refresh = (
    <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
      <RefreshCw /> {busy ? 'Checking…' : 'Refresh checks'}
    </button>
  );
  if (!info || !panel)
    return (
      <div className="op-line">
        {error ? <p role="alert">{error}</p> : <small>Checking operator access…</small>}
        {refresh}
      </div>
    );
  return (
    <div className="op-stack" aria-busy={busy}>
      <div className="op-line">
        <small>Checked {when(panel.checkedAt)} · local time</small>
        <div className="op-actions">
          {automatic && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                download(info, targets);
              }}
            >
              <FileDown />
              Export status
            </button>
          )}
          {refresh}
        </div>
      </div>
      {message && (
        <p role="status" className="hint">
          {message}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {tab === 'team' && (
        <>
          <div className="op-line">
            <div>
              <b>{panel.name} · Platform owner</b>
              <small>Protected account · MFA required</small>
            </div>
            {!member && (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => {
                  edit('new');
                  choose('Support executive');
                  say('');
                  fail('');
                }}
              >
                <UserPlus /> Invite admin
              </button>
            )}
          </div>
          {member && (
            <form
              className="op-box"
              key={member === 'new' ? 'invite' : member.userId}
              onSubmit={team}
            >
              <h3>{member === 'new' ? 'Invite an administrator' : member.name}</h3>
              <div className="pref-grid">
                {member === 'new' ? (
                  <>
                    <label>
                      Full name
                      <input required name="name" maxLength={120} />
                    </label>
                    <label>
                      Team email
                      <input required type="email" name="email" maxLength={254} />
                    </label>
                  </>
                ) : (
                  <label>
                    Team access
                    <select name="status" defaultValue={member.paused ? 'paused' : 'enabled'}>
                      <option value="enabled">Enabled</option>
                      <option value="paused">Paused</option>
                    </select>
                  </label>
                )}
                <label>
                  Team role
                  <select
                    value={role}
                    onChange={(e) => {
                      choose(e.target.value as Member['role']);
                    }}
                  >
                    {operatorRoles.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                {member !== 'new' && (
                  <label>
                    Access change reason
                    <input name="reason" required maxLength={180} />
                  </label>
                )}
              </div>
              <small>{roles[role]} No accounting or owner access.</small>
              <p className="hint">
                {member === 'new'
                  ? 'Use a new email. Open the setup link on this computer, then sign in on 4867 with that email and enroll MFA. The default sender may only deliver to project members.'
                  : 'Changing access signs out delegated console sessions. The owner stays signed in.'}
              </p>
              <div className="op-actions">
                <button className="btn primary" disabled={busy}>
                  {member === 'new' ? 'Send invitation' : 'Save access'}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    edit(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {!panel.team.length && !member && (
            <p className="hint">
              Only the owner has console access. Invite a colleague to delegate work.
            </p>
          )}
          {panel.team.map((m) => (
            <div className="op-line" key={m.userId}>
              <div>
                <b>{m.name}</b>
                <small>{m.email}</small>
                <small>{m.role}</small>
              </div>
              <span className={'badge ' + (m.paused ? 'Suspended' : 'Active')}>
                {m.paused ? 'Paused' : 'Enabled'}
              </span>
              <button
                className="btn"
                disabled={busy || !!member}
                onClick={() => {
                  edit(m);
                  choose(m.role);
                  fail('');
                  say('');
                }}
              >
                Manage access
              </button>
            </div>
          ))}
          <details>
            <summary>Role permissions</summary>
            {operatorRoles.map((r) => (
              <div key={r} className="op-line">
                <b>{r}</b>
                <small>{roles[r]}</small>
              </div>
            ))}
          </details>
        </>
      )}
      {(health || technical) && <Diagnostics info={info} />}
      {(tab === 'backups' || technical || access === 'Auditor') && (
        <>
          <JobStatus info={info} targets={targets} />
          <div className="op-line">
            <div>
              <h3>Backup evidence</h3>
              <small>Manual reports stay separate from provider checks.</small>
            </div>
            {!showEvidence && access !== 'Auditor' && (
              <button
                className="btn"
                onClick={() => {
                  expand(true);
                }}
              >
                Record result
              </button>
            )}
          </div>
          {showEvidence && (
            <form onSubmit={record} className="op-box">
              <div className="pref-grid">
                <label>
                  Job type
                  <select
                    value={kind}
                    onChange={(e) => {
                      select(e.target.value);
                    }}
                  >
                    <option>Database</option>
                    <option>Files</option>
                    <option>Restore drill</option>
                  </select>
                </label>
                <label>
                  Job outcome
                  <select
                    value={outcome}
                    onChange={(e) => {
                      mark(e.target.value);
                    }}
                  >
                    <option>Succeeded</option>
                    <option>Failed</option>
                  </select>
                </label>
                <label>
                  Completed · local time
                  <input required type="datetime-local" name="completed" />
                </label>
                <label>
                  Job reference
                  <input
                    required
                    name="reference"
                    maxLength={96}
                    placeholder="Job or ticket ID only"
                  />
                </label>
                {kind !== 'Restore drill' && outcome === 'Succeeded' && (
                  <label>
                    Retained through · UTC
                    <input type="date" required name="retainedUntil" />
                  </label>
                )}
              </div>
              <small>Only record completed jobs. Never enter credentials or download links.</small>
              <div className="op-actions">
                <button className="btn primary" disabled={busy}>
                  Save evidence
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    expand(false);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {panel.records.map((x) => (
            <div className="op-line" key={x.kind + x.reference}>
              <div>
                <b>
                  {x.kind} · {x.reference}
                </b>
                <small>
                  {when(x.completed)} · {x.actor}
                  {x.retainedUntil ? ' · kept through ' + x.retainedUntil : ''}
                </small>
              </div>
              <span className={'badge ' + (x.outcome === 'Failed' ? 'Expired' : 'Active')}>
                {x.outcome}
              </span>
            </div>
          ))}
        </>
      )}

      {tab === 'desk' && !technical && (
        <>
          <form className="op-actions" onSubmit={(e) => void load(1, fields(e).query ?? '')}>
            <input
              name="query"
              aria-label="Find agency"
              placeholder="Agency name"
              maxLength={80}
              defaultValue={search}
            />
            <button className="btn" disabled={busy}>
              Search
            </button>
          </form>
          {!panel.clients.length && <p>No matching agencies.</p>}
          {panel.clients.map((c) => (
            <div className="op-line" key={c.id}>
              <div>
                <b>{c.name}</b>
                <small>
                  {c.suspended ? 'Suspended' : c.trial ? 'Trial' : 'Subscription'} · ends {c.end}
                  {c.due ? ' · RM ' + c.due + ' due' : ''}
                </small>
              </div>
              {!!actions.length && (
                <button
                  className="btn"
                  onClick={() => {
                    pick(c.id);
                    action('');
                  }}
                >
                  Select agency
                </button>
              )}
            </div>
          ))}
          <div className="op-actions">
            <button
              className="btn"
              disabled={busy || page === 1}
              onClick={() => void load(page - 1)}
            >
              Previous
            </button>
            Page {page}
            <button
              className="btn"
              disabled={busy || !panel.more}
              onClick={() => void load(page + 1)}
            >
              Next
            </button>
          </div>
          {row && (
            <form key={row.id} className="op-box" onSubmit={taskForm}>
              <h3>{row.name}</h3>
              <label>
                Action
                <select
                  required
                  value={task}
                  onChange={(e) => {
                    action(e.target.value);
                  }}
                >
                  <option value="">Choose an action</option>
                  {actions.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
              {task === 'suspend' && (
                <label>
                  Reason
                  <input required name="reason" maxLength={200} />
                </label>
              )}
              {task === 'renew' && (
                <label>
                  New end date
                  <input type="date" name="end" required />
                </label>
              )}
              {task === 'payment' && (
                <>
                  <label>
                    Amount · MYR
                    <input required inputMode="decimal" name="amount" />
                  </label>
                  <label>
                    Method
                    <select name="method">
                      {panel.methods.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Reference
                    <input required name="reference" maxLength={80} />
                  </label>
                </>
              )}
              {task === 'support' && (
                <>
                  <label>
                    Subject
                    <input name="subject" maxLength={160} required />
                  </label>
                  <label>
                    Priority
                    <select name="priority">
                      <option>Normal</option>
                      <option>High</option>
                      <option>Urgent</option>
                    </select>
                  </label>
                </>
              )}
              {task === 'resolve' && (
                <>
                  <label>
                    Open ticket
                    <select name="ticketId" required>
                      <option value="">Choose an open ticket</option>
                      {panel.tickets
                        .filter((t) => t.target === row.id)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.subject}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Resolution
                    <input name="resolution" required maxLength={240} />
                  </label>
                </>
              )}
              <button className="btn primary" disabled={busy || !task}>
                Apply action
              </button>
            </form>
          )}
        </>
      )}
      {!!panel.history.length && (
        <>
          <h3>Recent activity</h3>
          {panel.history.map((h, i) => (
            <div key={i} className="op-line">
              <div>
                <b>
                  {h.label} · {labels[h.action] ?? h.action}
                </b>
                <small>{h.detail}</small>
              </div>
              <small>
                {h.actor} · {when(h.at)}
              </small>
            </div>
          ))}
        </>
      )}
      {tab === 'desk' && (
        <details>
          <summary>My security</summary>
          <PersonalSecurity />
        </details>
      )}
    </div>
  );
}

interface Security {
  factors: number;
  pending: boolean;
  active: { id: string; current: boolean; started: number; last: number }[];
  log: { time: number; event: string }[];
}
export function PersonalSecurity() {
  const [data, set] = useState<Security>(),
    [error, fail] = useState(''),
    [mode, choose] = useState(''),
    [qr, picture] = useState(''),
    [busy, wait] = useState(false);
  async function refresh() {
    try {
      set(await control<Security>({ action: 'securityStatus' }));
    } catch (e) {
      fail(problem(e));
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function update(action: string, f: Record<string, string> = {}) {
    if (busy) return;
    fail('');
    if (action === 'changePassword' && f.password !== f.repeat) {
      fail('Passwords do not match.');
      return;
    }
    wait(true);
    try {
      const payload =
        action === 'changePassword'
          ? { current: f.current, password: f.password, code: f.code }
          : f;
      const result = await control<{ qr?: string; signedOut?: boolean; warning?: string }>({
        action,
        ...payload,
      });
      if (result.signedOut) {
        window.alert(result.warning ?? 'Security updated. Sign in again.');
        location.reload();
        return;
      }
      if (result.qr) {
        picture(result.qr);
        choose('confirmFactor');
        return;
      }
      picture('');
      choose('');
      await refresh();
    } catch (e) {
      fail(problem(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="op-stack">
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <div className="op-line">
            <div>
              <b>
                <ShieldCheck size={16} /> Authenticator required
              </b>
              <small>{data.factors} verified · 8-hour maximum console session</small>
            </div>
            <div className="op-actions">
              <button
                className="btn"
                disabled={!!mode || busy}
                onClick={() => {
                  choose('changePassword');
                }}
              >
                Change password
              </button>
              <button
                className="btn"
                disabled={!!mode || busy}
                onClick={() => {
                  choose('replaceFactor');
                }}
              >
                Replace authenticator
              </button>
            </div>
          </div>
          {data.pending && !mode && (
            <div className="op-line">
              <small>
                A replacement was started in this session. Your current authenticator is still
                active.
              </small>
              <button className="btn" disabled={busy} onClick={() => void update('cancelFactor')}>
                Cancel pending setup
              </button>
            </div>
          )}
          {mode && (
            <form key={mode} className="op-box" onSubmit={(e) => void update(mode, fields(e))}>
              {mode === 'changePassword' && (
                <>
                  <label>
                    Current password
                    <input
                      required
                      type="password"
                      name="current"
                      autoComplete="current-password"
                      maxLength={128}
                    />
                  </label>
                  <div className="pref-grid">
                    <label>
                      New password
                      <input
                        required
                        minLength={12}
                        maxLength={128}
                        type="password"
                        name="password"
                        autoComplete="new-password"
                      />
                    </label>
                    <label>
                      Repeat password
                      <input required type="password" name="repeat" autoComplete="new-password" />
                    </label>
                  </div>
                  <small>Use at least 12 characters. Updating signs you out.</small>
                </>
              )}
              {mode === 'replaceFactor' && (
                <small>
                  Keep your current device until the replacement is verified. Use a fresh code.
                </small>
              )}
              {qr && (
                <>
                  <p>
                    Scan with the new authenticator, then enter the new code. Verification signs you
                    out.
                  </p>
                  <img width="200" height="200" src={qr} alt="New authenticator setup" />
                </>
              )}
              <label>
                {qr ? 'New' : 'Current'} authenticator code
                <input
                  name="code"
                  inputMode="numeric"
                  required
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                />
              </label>
              <div className="op-actions">
                <button className="btn primary" disabled={busy}>
                  {qr ? 'Verify replacement' : 'Continue'}
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  type="button"
                  onClick={() => {
                    if (qr) void update('cancelFactor');
                    else choose('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          <div className="op-line">
            <h3>My console sessions</h3>
            <button className="btn" onClick={() => void refresh()}>
              Refresh sessions
            </button>
          </div>
          {data.active.map((s) => (
            <div key={s.id} className="op-line">
              <div>
                <b>{s.current ? 'This session' : 'Other session'}</b>
                <small>
                  Started {when(s.started)} · last active {when(s.last)}
                </small>
              </div>
              {!s.current && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void update('closeSession', { id: s.id })}
                >
                  End session
                </button>
              )}
            </div>
          ))}
          <h3>Recent sign-in activity</h3>
          <small>Local time · since console restart · failed sign-ins are anonymous</small>
          {data.log.map((x, i) => (
            <div className="op-line" key={i}>
              <b>{x.event}</b>
              <small>{when(x.time)}</small>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function AdminManagement({ enabled }: { enabled: boolean }) {
  const [role, select] = useState<Member['role']>('Support executive');
  const [name, rename] = useState('Sample administrator');
  const [email, address] = useState('admin@example.invalid');
  const [preview, show] = useState(false);
  if (enabled)
    return (
      <section className="card pref-form">
        <OperatorTools tab="team" />
      </section>
    );
  return (
    <section className="card pref-form">
      <div className="op-line">
        <div>
          <b>Platform owner</b>
          <small>Private console · Owner access only</small>
        </div>
        <span className="badge Scheduled">Preview only</span>
      </div>
      <p className="hint">
        This installation cannot invite external administrators. Use sample details to preview a
        role and its setup email. No account will be created or email sent.
      </p>
      <form
        className="op-box"
        onSubmit={(e) => {
          e.preventDefault();
          show(true);
        }}
      >
        <div className="pref-grid">
          <label>
            Full name
            <input
              required
              maxLength={120}
              value={name}
              onChange={(e) => {
                rename(e.target.value);
              }}
            />
          </label>
          <label>
            Sample email
            <input
              type="email"
              required
              pattern=".+@example[.]invalid"
              value={email}
              onChange={(e) => {
                address(e.target.value);
              }}
            />
          </label>
          <label>
            Team role
            <select
              value={role}
              onChange={(e) => {
                select(e.target.value as Member['role']);
              }}
            >
              {operatorRoles.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
        </div>
        <small>{roles[role]} No accounting or owner access.</small>
        <button className="btn primary" type="submit">
          <UserPlus />
          Preview invitation
        </button>
      </form>
      {preview && (
        <article aria-label="Invitation preview" className="op-box">
          <small>To {email} · Preview only</small>
          <strong>SERI MECHAN · SUPER ADMIN</strong>
          <h3>Welcome, {name}</h3>
          <p>
            Your role is {role}. {roles[role]}
          </p>
          <p>
            Use your personal invitation to set your password, then enroll your authenticator before
            signing in.
          </p>
          <button className="btn primary" disabled>
            Set up administrator account
          </button>
          <small>
            This link is for you only. Ignore this email if you did not expect an invitation.
          </small>
        </article>
      )}
    </section>
  );
}
