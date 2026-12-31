'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Boxes,
  Cable,
  FlaskConical,
  ShieldCheck,
  RefreshCw,
  ChevronRight,
  ArrowLeft,
  Layers,
} from 'lucide-react';
import {
  clientFeatures,
  clientWorkspace,
  defaultClientFeatures,
  type ClientChange,
  type ClientWorkspace,
  type ClientFeatures,
  type ClientRequest,
} from '@erp/contracts';
import './client-workspace.css';

const labels = {
  whiteLabel: 'Company workspace identity',
  summary: 'Usage summary',
  csv: 'Download usage CSV',
  booking: 'Booking status API',
  payment: 'Payment status API',
};
const features = ['whiteLabel', 'summary', 'csv', 'booking', 'payment'] as const;
const pages = [
  ['Features', Boxes],
  ['APIs', Cable],
  ['Sandbox', FlaskConical],
  ['Support', ShieldCheck],
  ['History', Activity],
] as const;
const descriptions = {
  whiteLabel: 'Use the company name and logo in the sidebar and on remembered sign-in screens.',
  summary: 'Compare requests, checks and failures by connector.',
  csv: 'Export the summary from the owner portal.',
  booking: 'Read booking status by reference.',
  payment: 'Check payment status without posting.',
};
const when = (date: string) =>
  new Date(date).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
function exportUsage(data: ClientWorkspace) {
  const csv = [
    'Connector,Requests,Checks,Errors',
    ...data.connectors.map((c) => [c.kind, c.uses, c.checks, c.errors].join(',')),
  ].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.download = 'connector-usage.csv';
  link.href = url;
  link.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function sandboxKit(box: NonNullable<ClientWorkspace['sandbox']>, currency: string) {
  const reference = box.settings.referenceLabel;
  const example = {
    expires: box.until,
    mode: 'synthetic',
    currency,
    features: box.settings,
    responses: [
      ...(box.settings.booking
        ? [{ kind: 'booking', reference: 'DEMO-B01', status: 'confirmed' }]
        : []),
      ...(box.settings.payment
        ? [{ kind: 'payment', reference: 'DEMO-P01', status: 'settled' }]
        : []),
    ],
    columns: [reference, 'Status'],
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(example, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.download = 'sandbox-settings.json';
  link.href = url;
  link.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
export function ClientWorkspacePanel({
  tenant,
  send,
  owner = false,
  back,
}: {
  tenant: string;
  send: (request: ClientRequest) => Promise<unknown>;
  owner?: boolean;
  back?: () => void;
}) {
  const [tab, select] = useState<(typeof pages)[number][0]>('Features');
  const [data, set] = useState<ClientWorkspace>();
  const [settings, draft] = useState<ClientFeatures>(defaultClientFeatures);
  const [busy, wait] = useState(false),
    [error, warn] = useState(''),
    [reason, explain] = useState(''),
    [scope, choose] = useState<'configuration' | 'connections'>('configuration');
  const [duration, limit] = useState<15 | 30 | 60>(15),
    [ref, enter] = useState('');
  const [now, tick] = useState(Date.now);
  const lock = useRef(false);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);
  const active = useRef(true);
  async function run(change: ClientChange) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    warn('');
    try {
      const next = clientWorkspace.parse(
        await sendRef.current({
          id: tenant,
          requestId: crypto.randomUUID(),
          version: data?.version ?? 0,
          change,
        }),
      );
      if (!active.current || next.id !== tenant) return;
      set(next);
      tick(Date.now());
      if (['save', 'read', 'discard', 'publish', 'suspend'].includes(change.type))
        draft(next.sandbox?.settings ?? next.live);
      if (change.type === 'save') select('Sandbox');
      if (change.type === 'export') exportUsage(next);
      if (change.type === 'request') explain('');
    } catch (e) {
      if (active.current)
        warn(
          e instanceof Error && e.name === 'Error'
            ? e.message
            : 'Workspace unavailable. Refresh and check access.',
        );
    } finally {
      lock.current = false;
      if (active.current) wait(false);
    }
  }
  useEffect(() => {
    if (!data?.diagnostics) return;
    const until = Math.min(30000, Math.max(0, Date.parse(data.diagnostics.until) - Date.now()));
    const timer = window.setTimeout(() => {
      set((previous) => (previous ? { ...previous, diagnostics: undefined } : undefined));
    }, until);
    return () => {
      window.clearTimeout(timer);
    };
  }, [data?.diagnostics]);
  const load = useRef(run);
  useEffect(() => {
    active.current = true;
    void load.current({ type: 'read' });
    const timer = window.setInterval(() => {
      tick(Date.now());
    }, 5000);
    return () => {
      active.current = false;
      window.clearInterval(timer);
    };
  }, []);
  const box = data?.sandbox;
  const support = data?.support;
  const open =
    support && ['pending', 'active'].includes(support.status) && Date.parse(support.until) > now;
  const currentBox = box && Date.parse(box.until) > now;
  const dirty =
    !!data && JSON.stringify(settings) !== JSON.stringify(data.sandbox?.settings ?? data.live);
  const button = (text: string, cmd: ClientChange, disabled = false, primary = false) => (
    <button
      type="button"
      className={primary ? 'cw-primary' : ''}
      disabled={busy || disabled}
      onClick={() => void run(cmd)}
    >
      {text}
    </button>
  );
  function save() {
    const input = clientFeatures.safeParse(settings);
    if (!input.success) {
      warn(
        'Use 2–32 letters, numbers, spaces, full stops, underscores or hyphens for the reference label.',
      );
      return;
    }
    void run({ type: 'save', settings: input.data });
  }
  function preview(f: ClientFeatures) {
    return (
      <div className="cw-list">
        {features.map((k) => (
          <div key={k}>
            <b>{labels[k]}</b>
            <span className={f[k] ? 'cw-on' : ''}>{f[k] ? 'Enabled' : 'Off'}</span>
          </div>
        ))}
        <div>
          <b>Reference label</b>
          <span>{f.referenceLabel}</span>
        </div>
      </div>
    );
  }
  return (
    <section className="client-space" aria-label="Client workspace" aria-busy={busy}>
      <div className="cw-header">
        <div>
          {back && (
            <button type="button" disabled={busy} onClick={back}>
              <ArrowLeft />
              Profile
            </button>
          )}
          <strong>Client workspace</strong>
        </div>
        <button type="button" disabled={busy} onClick={() => void run({ type: 'read' })}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && busy && <p role="status">Checking workspace access…</p>}
      {data && (
        <>
          <div className="cw-meta">
            <span>
              {data.plan} · {data.currency}
            </span>
            <span>
              {data.seats} seats · {data.branches} branches
            </span>
            <span>{data.active ? 'Active' : 'Inactive'}</span>
          </div>
          <div className="cw-nav">
            {pages.map(([name, Icon]) => (
              <button
                type="button"
                key={name}
                aria-pressed={name === tab}
                onClick={() => {
                  select(name);
                }}
              >
                <Icon />
                {name}
                {((name === 'Support' && !!open) || (name === 'Sandbox' && !!currentBox)) && <i />}
              </button>
            ))}
          </div>
          {data.notice && <p role="status">{data.notice}</p>}
          {tab === 'Features' && (
            <>
              {owner ? (
                <>
                  <h3>My add-ons</h3>
                  {preview(data.live)}
                  {data.live.summary && (
                    <>
                      <h3>Usage summary</h3>
                      {data.connectors.map((c) => (
                        <p key={c.kind}>
                          {labels[c.kind]} · {c.uses} requests · {c.checks} checks · {c.errors}{' '}
                          errors
                        </p>
                      ))}
                      {data.live.csv && button('Download CSV', { type: 'export' }, !data.active)}
                    </>
                  )}
                  {currentBox && box.state === 'review' && (
                    <button
                      className="cw-primary"
                      type="button"
                      onClick={() => {
                        select('Sandbox');
                      }}
                    >
                      Review proposed changes <ChevronRight />
                    </button>
                  )}
                  {open && (
                    <button
                      type="button"
                      onClick={() => {
                        select('Support');
                      }}
                    >
                      Review support access <ChevronRight />
                    </button>
                  )}
                </>
              ) : (
                <>
                  <h3>Features & add-ons</h3>
                  <p>Edit a separate copy of the settings. Each release needs owner approval.</p>
                  <div className="cw-list">
                    {features.map((k) => (
                      <div key={k}>
                        <label>
                          <input
                            type="checkbox"
                            checked={!!settings[k]}
                            disabled={busy || !data.active || (k === 'csv' && !settings.summary)}
                            onChange={(e) => {
                              draft({
                                ...settings,
                                [k]: e.target.checked,
                                ...(k === 'summary' && !e.target.checked ? { csv: false } : {}),
                              });
                            }}
                          />
                          <span>
                            <b>{labels[k]}</b>
                            <small>{descriptions[k]}</small>
                          </span>
                        </label>
                        <span className={data.live[k] ? 'cw-on' : ''}>
                          {data.live[k] ? 'Live' : 'Off'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <label>
                    Custom reference label
                    <input
                      type="text"
                      value={settings.referenceLabel}
                      maxLength={32}
                      onChange={(e) => {
                        draft({ ...settings, referenceLabel: e.target.value });
                      }}
                    />
                  </label>
                  <div className="cw-actions">
                    <button
                      type="button"
                      className="cw-primary"
                      disabled={
                        busy || !data.active || (!dirty && !!currentBox && box.state !== 'declined')
                      }
                      onClick={save}
                    >
                      <FlaskConical />
                      {currentBox ? 'Replace sandbox' : 'Create sandbox'}
                    </button>
                    {dirty && (
                      <button
                        type="button"
                        onClick={() => {
                          draft(box?.settings ?? data.live);
                        }}
                      >
                        Reset edits
                      </button>
                    )}
                  </div>
                  {currentBox && <p>Replacing a sandbox clears its tests and approval.</p>}
                  {features.some((k) => data.live[k]) && (
                    <details>
                      <summary>Immediate suspension</summary>
                      <p>
                        Suspending an add-on cancels any pending release. Pausing the summary also
                        disables CSV.
                      </p>
                      {features.map(
                        (k) =>
                          data.live[k] && (
                            <div key={k}>
                              {button('Suspend ' + labels[k], { type: 'suspend', feature: k })}
                            </div>
                          ),
                      )}
                    </details>
                  )}
                </>
              )}
            </>
          )}
          {tab === 'APIs' && (
            <>
              <h3>API integrations</h3>
              {owner ? (
                <label>
                  {data.live.referenceLabel}
                  <input
                    type="text"
                    maxLength={32}
                    placeholder="Enter reference"
                    value={ref}
                    onChange={(e) => {
                      enter(e.target.value.toUpperCase());
                    }}
                  />
                </label>
              ) : (
                <p>
                  Each connection uses this business’s registered server credentials. Tests send a
                  health check only.
                </p>
              )}
              {data.connectors.map((c) => (
                <article key={c.kind}>
                  <div className="cw-line">
                    <b>{labels[c.kind]}</b>
                    <span className={c.configured ? 'cw-on' : ''}>
                      {c.configured ? 'Configured' : 'Setup needed'}
                    </span>
                  </div>
                  <p>
                    {data.live[c.kind] ? 'Live' : 'Off'} · {c.last} · {c.uses} requests · {c.checks}{' '}
                    checks · {c.errors} errors
                  </p>
                  {owner
                    ? data.live[c.kind] &&
                      button(
                        'Look up ' + c.kind,
                        { type: 'lookup', kind: c.kind, reference: ref },
                        !data.active || !c.configured || !/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(ref),
                      )
                    : button(
                        'Test connection',
                        { type: 'test', kind: c.kind },
                        !data.active ||
                          !c.configured ||
                          !(data.live[c.kind] || box?.settings[c.kind]),
                      )}
                </article>
              ))}
              {owner && data.result && (
                <p role="status">
                  {data.result.reference} · {data.result.status}
                </p>
              )}
              {!owner && (
                <details>
                  <summary>Connection setup</summary>
                  <p>
                    Register the approved HTTPS endpoint and token on the private subscriber API
                    using this business ID. Never paste keys into support requests.
                  </p>
                  <code>{tenant}</code>
                </details>
              )}
            </>
          )}
          {tab === 'Sandbox' && (
            <>
              <h3>Development sandbox</h3>
              {!currentBox ? (
                <p>
                  No active sandbox.{' '}
                  {owner
                    ? 'Your provider can propose changes here.'
                    : 'Select features and create a sandbox to begin.'}
                </p>
              ) : (
                <>
                  <div className="cw-meta">
                    <span>{box.state}</span>
                    <span>Expires {when(box.until)}</span>
                  </div>
                  <p>Synthetic data only. No access to accounting records or external APIs.</p>
                  {preview(box.settings)}
                  {!owner && (
                    <button
                      type="button"
                      onClick={() => {
                        sandboxKit(box, data.currency);
                      }}
                    >
                      Download developer fixtures
                    </button>
                  )}
                  {box.settings.summary && (
                    <article>
                      <b>Sample usage</b>
                      <p>12 requests · 2 checks · 0 errors</p>
                    </article>
                  )}
                  {data.connectors.map(
                    (c) =>
                      box.settings[c.kind] && (
                        <article key={c.kind}>
                          <div className="cw-line">
                            <b>{labels[c.kind]}</b>
                            <span>{box.tested.includes(c.kind) ? 'Passed' : 'Untested'}</span>
                          </div>
                          {box.tested.includes(c.kind) && (
                            <p>
                              {box.settings.referenceLabel} ·{' '}
                              {c.kind === 'booking' ? 'DEMO-B01 · confirmed' : 'DEMO-P01 · settled'}
                            </p>
                          )}
                          {!owner &&
                            box.state === 'draft' &&
                            button(
                              'Run ' + c.kind + ' example',
                              { type: 'simulate', kind: c.kind },
                              dirty || !data.active,
                            )}
                        </article>
                      ),
                  )}
                  {dirty && !owner && <p>Save or reset changes in Features before continuing.</p>}
                  <div className="cw-actions">
                    {owner && box.state === 'review' && (
                      <>
                        {button(
                          'Approve release',
                          { type: 'review', id: box.id, accept: true },
                          !data.active,
                          true,
                        )}
                        {button(
                          'Decline release',
                          { type: 'review', id: box.id, accept: false },
                          !data.active,
                        )}
                      </>
                    )}
                    {!owner && (
                      <>
                        {box.state === 'draft' &&
                          button(
                            'Request owner review',
                            { type: 'submit' },
                            dirty ||
                              !data.active ||
                              data.connectors.some(
                                (c) => box.settings[c.kind] && !box.tested.includes(c.kind),
                              ),
                            true,
                          )}
                        {box.state === 'approved' &&
                          button(
                            'Activate release',
                            { type: 'publish' },
                            dirty || !data.active,
                            true,
                          )}
                        {button('Discard sandbox', { type: 'discard' })}
                      </>
                    )}
                  </div>
                  {!owner && box.state === 'review' && (
                    <p>Waiting for the owner in Subscriber notices.</p>
                  )}
                </>
              )}
            </>
          )}
          {tab === 'Support' && (
            <>
              <h3>Temporary support access</h3>
              <p>
                Read-only diagnostics. No impersonation, customer documents, passwords or posting
                access.
              </p>
              {support && (
                <article>
                  <div className="cw-line">
                    <b>
                      {support.scope === 'configuration'
                        ? 'Staff & branch counts'
                        : 'BSP upload diagnostics'}
                    </b>
                    <span>
                      {!open && ['pending', 'active'].includes(support.status)
                        ? 'expired'
                        : support.status}
                    </span>
                  </div>
                  <p>{support.reason}</p>
                  <small>
                    Operator {support.operator.slice(0, 8)} · {support.minutes} min{' '}
                    {open ? '· Until ' + when(support.until) : ''}
                  </small>
                  <div className="cw-actions">
                    {open && (
                      <>
                        {support.status === 'pending' && owner ? (
                          <>
                            {button(
                              'Allow access',
                              { type: 'consent', id: support.id, accept: true },
                              !data.active,
                              true,
                            )}
                            {button('Decline request', {
                              type: 'consent',
                              id: support.id,
                              accept: false,
                            })}
                          </>
                        ) : (
                          <>
                            {support.status === 'active' &&
                              !owner &&
                              button(
                                'View diagnostics',
                                { type: 'inspect', id: support.id },
                                !data.active,
                                true,
                              )}
                            {button(
                              support.status === 'pending' ? 'Cancel request' : 'Revoke access',
                              { type: 'revoke', id: support.id },
                            )}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </article>
              )}
              {data.diagnostics && open && !error && (
                <div className="cw-list">
                  {data.diagnostics.items.map((x) => (
                    <div key={x.label}>
                      <b>{x.label}</b>
                      <span>{x.value}</span>
                    </div>
                  ))}
                </div>
              )}
              {!open && !owner && (
                <>
                  <div className="cw-pair">
                    <label>
                      Scope
                      <select
                        value={scope}
                        onChange={(e) => {
                          choose(
                            e.target.value === 'configuration' ? 'configuration' : 'connections',
                          );
                        }}
                      >
                        <option value="configuration">Staff & branch counts</option>
                        <option value="connections">BSP upload diagnostics</option>
                      </select>
                    </label>
                    <label>
                      Duration
                      <select
                        value={duration}
                        onChange={(e) => {
                          limit(e.target.value === '15' ? 15 : e.target.value === '30' ? 30 : 60);
                        }}
                      >
                        {[15, 30, 60].map((n) => (
                          <option key={n} value={n}>
                            {n} minutes
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    Reason for access
                    <input
                      type="text"
                      value={reason}
                      placeholder="Describe the issue without confidential details"
                      maxLength={160}
                      onChange={(e) => {
                        explain(e.target.value);
                      }}
                    />
                  </label>
                  {button(
                    'Request support access',
                    { type: 'request', minutes: duration, scope, reason },
                    reason.trim().length < 8 || !data.active,
                    true,
                  )}
                </>
              )}
              {owner && !support && <p>No requests for access.</p>}
            </>
          )}
          {tab === 'History' && (
            <>
              <h3>Recent activity</h3>
              <p>Last 50 events · Times shown in your time zone</p>
              {!data.history.length && <p>No changes yet.</p>}
              {data.history.map((event, i) => (
                <article key={i}>
                  <div className="cw-line">
                    <b>
                      {event.action} · {event.side}
                    </b>
                    <small>{when(event.time)}</small>
                  </div>
                  <small>
                    {event.detail} · {event.actor.slice(0, 8)}
                  </small>
                </article>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}

export function ClientWorkspaceButton({ open }: { open: () => void }) {
  return (
    <button type="button" className="btn primary" onClick={open}>
      <Layers />
      Client workspace
      <ChevronRight />
    </button>
  );
}
