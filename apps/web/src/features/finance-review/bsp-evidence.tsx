'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useRef, useState } from 'react';
import {
  BSP_MAX_BYTES,
  bspFeedConfig,
  dhakaBspDefaults,
  type BspFeed,
  type BspOverview,
  type BspDetail,
  type BspReviewResult,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError, erp } from '@/shared/api';
import { Panel, Failure, Notice } from '@/shared/ui';
import { Button } from '@erp/ui/button';
import { useCommandVerification } from '@/features/auth/command-verification';
import { isBangladesh } from '@/shared/edition';
const base = 'integrations/bsp';
const defaults: BspFeed = {
  publisher: '',
  feed: '',
  agency: '',
  source: '',
  host: '',
  port: 22,
  directory: '/',
  suffix: '',
  fingerprint: '',
  secretRef: '',
  authMode: 'private-key',
  parser: 'unsupported',
  completion: 'unverified',
  encryption: 'none',
  pollSeconds: 300,
  overlapDays: 7,
  enabled: false,
};
const textFields = {
  publisher: 'Publisher',
  feed: 'Feed identifier',
  agency: 'Agency identifier',
  source: 'Ticket source key',
  host: 'Approved host',
  port: 'Port',
  directory: 'Remote directory',
  suffix: 'Filename suffix',
  fingerprint: 'Trusted SHA256 host fingerprint',
  secretRef: 'Authentication secret reference',
  pollSeconds: 'Poll interval (seconds)',
  overlapDays: 'Overlap (days)',
} as const;
const choices = {
  authMode: ['private-key', 'password'],
  parser: ['unsupported', 'synthetic-v1'],
  completion: ['unverified', 'sha256-marker'],
  encryption: ['none', 'requires-decryption'],
} as const;
const labels = {
  authMode: 'Authentication',
  parser: 'Parser version',
  completion: 'Completion rule',
  encryption: 'File encryption',
};
export function BspEvidencePanel({ settings = false }: { settings?: boolean }) {
  const { generation, scope, caps } = useCompany();
  const permission = settings ? 'platform.company.update' : 'airlines.bsp.reconcile';
  if (!caps.permissions.includes(permission))
    return <Notice title="BSP evidence access is restricted for this company." />;
  return (
    <Contents
      key={[generation, scope.tenantId, scope.companyId, settings, ...caps.permissions].join('/')}
      settings={settings}
    />
  );
}
function Contents({ settings }: { settings: boolean }) {
  const verification = useCommandVerification();
  const { generation, scope, caps } = useCompany(),
    path = base + (settings ? '/settings' : '');
  const localSetup = isBangladesh && generation.startsWith('records.') && settings;
  const query = useCompanyQuery<BspOverview>(path, {}),
    data = query.data;
  const [draft, setDraft] = useState<{ config: BspFeed; version: number } | null>(null);
  const [id, select] = useState(''),
    [reason, setReason] = useState(''),
    [filter, setFilter] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [message, setMessage] = useState('');
  const detail = useCompanyQuery<BspDetail>(base + '/revisions/' + id, {}, !!id);
  const command = useRef<{ key: string; id: string } | null>(null);
  const live = useRef(true);
  async function refresh() {
    await Promise.all([
      query.refetch({ throwOnError: true }),
      ...(id ? [detail.refetch({ throwOnError: true })] : []),
    ]);
  }
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const current = draft?.config ?? data?.config ?? defaults;
  const config = localSetup ? { ...current, ...dhakaBspDefaults } : current;
  function edit(key: keyof BspFeed, value: string | boolean | number) {
    setDraft({
      version: draft?.version ?? data?.version ?? 0,
      config: { ...config, [key]: value },
    });
  }
  const isLive = () => live.current;
  async function run(action: () => Promise<unknown> | undefined, success: string) {
    setError(undefined);
    setMessage('');
    setBusy(true);
    try {
      const outcome = await action();
      if (isLive()) {
        if (typeof outcome === 'string') setMessage(outcome);
        await refresh();
        if (isLive() && typeof outcome !== 'string') setMessage(success);
      }
    } catch (e) {
      if (!isLive()) return;
      if (verification.promptFor(e)) return;
      if (e instanceof ApiError && e.code === 'BSP_REVIEW_STALE') {
        command.current = null;
        setReason('');
        setMessage(
          'The evidence or ticket changed. Inspect the updated revision before reviewing again.',
        );
        try {
          await refresh();
        } catch (refreshError) {
          if (isLive()) setError(refreshError);
        }
      } else setError(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const send = (path: string, body: object, method = 'POST') =>
    erp(generation, base + '/' + path, scope, {}, { method, body });
  const canReview = caps.permissions.includes('airlines.bsp.approve');
  const canReadCost = ['travel.ticketing.read', 'travel.ticketing.cost'].every((p) =>
    caps.permissions.includes(p),
  );
  const checked =
    !busy &&
    !query.isError &&
    !query.isFetching &&
    detail.isSuccess &&
    !detail.isFetching &&
    detail.data.id === id
      ? detail.data
      : null;
  return (
    <Panel title={settings ? 'BSP file receiver' : 'Received BSP evidence'}>
      <div className="panel-body stack bsp-evidence">
        {verification.dialog}
        {localSetup && (
          <p>
            Use test values only. You can save feed settings here. Live retrieval, file parsing and
            credentials are disabled on this local site.
          </p>
        )}
        {query.isError ? (
          <>
            <Failure error={query.error} />
            <Button
              disabled={busy}
              onClick={() => void run(() => undefined, 'Feed status refreshed.')}
            >
              Refresh
            </Button>
          </>
        ) : !data ? (
          <p>Loading feed status…</p>
        ) : (
          <>
            <p>
              <strong>
                {data.config
                  ? data.config.enabled
                    ? data.receiver?.pauseReason
                      ? 'Polling paused · ' + data.receiver.pauseReason
                      : 'Polling enabled'
                    : 'Polling disabled'
                  : 'Not configured'}
              </strong>{' '}
              · Last attempt {data.lastAttempt ?? 'Unavailable'} · Last completed intake{' '}
              {data.lastIntake ?? 'Unavailable'}
              {data.receiver && (
                <>
                  {' '}
                  · Consecutive failures {data.receiver.failures}
                  {data.receiver.nextPollAt && (
                    <> · Next eligible poll {data.receiver.nextPollAt}</>
                  )}
                </>
              )}
            </p>
            {settings ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = bspFeedConfig.safeParse(config);
                  if (!parsed.success) {
                    const labelsByKey = new Map(Object.entries({ ...textFields, ...labels }));
                    const fields = parsed.error.issues.map(
                      (issue) => labelsByKey.get(String(issue.path[0])) ?? 'Feed settings',
                    );
                    setMessage(
                      'Check these fields before saving. ' + [...new Set(fields)].join(', '),
                    );
                    return;
                  }
                  if (!verification.authorize(true)) return;
                  void run(async () => {
                    await send(
                      'settings',
                      { config: parsed.data, version: draft?.version ?? data.version },
                      'PATCH',
                    );
                    setDraft(null);
                  }, 'Feed settings saved.');
                }}
              >
                <p>Publisher, feed, agency and ticket source are fixed after the first save.</p>
                <div className="form-grid">
                  {(Object.keys(textFields) as (keyof typeof textFields)[]).map((k) => (
                    <label key={k}>
                      {textFields[k]}
                      <input
                        required
                        type={typeof defaults[k] === 'number' ? 'number' : 'text'}
                        readOnly={
                          (localSetup && k === 'secretRef') ||
                          (!!data.config && ['publisher', 'feed', 'agency', 'source'].includes(k))
                        }
                        value={config[k]}
                        onChange={(e) => {
                          edit(
                            k,
                            typeof defaults[k] === 'number'
                              ? e.target.valueAsNumber
                              : e.target.value,
                          );
                        }}
                      />
                    </label>
                  ))}
                  {(Object.keys(choices) as (keyof typeof choices)[]).map((k) => (
                    <label key={k}>
                      {labels[k]}
                      <select
                        disabled={localSetup && k === 'parser'}
                        value={config[k]}
                        onChange={(e) => {
                          edit(k, e.target.value);
                        }}
                      >
                        {choices[k].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <label>
                  <input
                    type="checkbox"
                    disabled={localSetup}
                    checked={config.enabled}
                    onChange={(e) => {
                      edit('enabled', e.target.checked);
                    }}
                  />{' '}
                  Enable retrieval
                </label>
                <Button disabled={!draft || busy} type="submit">
                  Save feed settings
                </Button>
              </form>
            ) : (
              <>
                {data.config && (
                  <label>
                    Upload original BSP evidence
                    <input
                      type="file"
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        void run(async () => {
                          if (!file.size || file.size > BSP_MAX_BYTES)
                            throw Error('File exceeds the intake size limit');
                          const bytes = new Uint8Array(await file.arrayBuffer());
                          let binary = '';
                          for (const byte of bytes) binary += String.fromCharCode(byte);
                          if (live.current)
                            await send('manual', {
                              version: data.version,
                              name: file.name,
                              bytes: btoa(binary),
                            });
                        }, 'Original received for validation.');
                      }}
                    />
                  </label>
                )}
                <Button
                  disabled={busy || !data.config?.enabled}
                  onClick={() =>
                    void run(async () => {
                      await send('retry', {});
                    }, 'Retry requested.')
                  }
                >
                  Retry receiver
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void run(() => undefined, 'Statement refreshed.')}
                >
                  Refresh
                </Button>
                <label>
                  Filter received files and revisions
                  <input
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                    }}
                  />
                </label>
                <h3>Statement revisions</h3>
                {data.revisions
                  .filter((r) =>
                    (r.cycle + ' ' + r.document).toLowerCase().includes(filter.toLowerCase()),
                  )
                  .map((r) => (
                    <p key={r.id}>
                      {r.cycle} · {r.document} · revision {r.number}{' '}
                      <Button
                        disabled={!canReadCost || busy}
                        onClick={() => {
                          select(r.id);
                          setReason('');
                          setMessage('');
                          setError(undefined);
                        }}
                      >
                        Inspect
                      </Button>
                    </p>
                  ))}
                {!data.revisions.length && <p>No parsed revisions.</p>}
                {id && detail.isError && <Failure error={detail.error} />}
                {checked && (
                  <>
                    <h3>
                      {checked.document} · revision {checked.number}
                    </h3>
                    <p>
                      {checked.current ? 'Current revision' : 'Superseded'} · Original ticket cost
                      comparison · No posting or payment
                    </p>
                    <table>
                      <thead>
                        <tr>
                          {[
                            'Event',
                            'Ticket',
                            'Currency',
                            'Statement',
                            'Ticket cost',
                            'Difference',
                            'Result',
                          ].map((x) => (
                            <th key={x}>{x}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {checked.matches.map((m) => (
                          <tr key={m.event}>
                            {[
                              m.event,
                              m.ticket,
                              m.currency,
                              m.amount,
                              m.book ?? 'Unavailable',
                              m.difference ?? 'Unavailable',
                              m.outcome,
                            ].map((x, i) => (
                              <td key={i}>{x}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {checked.validation && (
                      <p role="alert">Statement validation failed · {checked.validation}</p>
                    )}
                    {checked.coverage.map((c) => (
                      <p key={c.sourceId}>
                        Whole-ticket source conflict · {c.events.join(', ')} claim{' '}
                        {Object.entries(c.claims)
                          .map(([currency, amount]) => currency + ' ' + amount)
                          .join(', ')}{' '}
                        against one {c.currency} {c.cost} source.
                      </p>
                    ))}
                    {checked.decisions.map((d) => (
                      <p key={d.id}>
                        {d.decision} · {d.reason} · {d.at} {d.stale ? '· Stale' : ''}
                      </p>
                    ))}
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const file = await erp<{ bytes: string; digest: string }>(
                            generation,
                            base + '/revisions/' + checked.id + '/raw',
                            scope,
                          );
                          if (!live.current) return;
                          const url = URL.createObjectURL(
                            new Blob([Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0))]),
                          );
                          const link = document.createElement('a');
                          link.href = url;
                          link.download = file.digest + '.bsp';
                          link.click();
                          playFeedback('exported');
                          setTimeout(() => {
                            URL.revokeObjectURL(url);
                          }, 1000);
                        }, 'Original retrieved.')
                      }
                    >
                      Download verified original
                    </Button>
                    {canReview && checked.current && (
                      <>
                        <label>
                          Review reason
                          <input
                            value={reason}
                            maxLength={240}
                            onChange={(e) => {
                              setReason(e.target.value);
                            }}
                          />
                        </label>
                        {(['accept', 'flag'] as const).map((decision) => (
                          <Button
                            key={decision}
                            disabled={
                              busy ||
                              reason.trim().length < 4 ||
                              (decision === 'accept' &&
                                (!!checked.validation ||
                                  checked.matches.some((m) => m.outcome !== 'matched')))
                            }
                            onClick={() =>
                              void run(async () => {
                                const payload = {
                                  decision,
                                  reason: reason.trim(),
                                  revision: checked.id,
                                  snapshot: checked.snapshot,
                                };
                                const key = JSON.stringify(payload);
                                if (command.current?.key !== key)
                                  command.current = { key, id: crypto.randomUUID() };
                                const result = await erp<BspReviewResult>(
                                  generation,
                                  base + '/review',
                                  scope,
                                  {},
                                  {
                                    method: 'POST',
                                    body: { ...payload, commandId: command.current.id },
                                  },
                                );
                                if (!live.current) return;
                                command.current = null;
                                setReason('');
                                return (
                                  (result.outcome === 'replayed'
                                    ? 'Previously recorded review confirmed'
                                    : 'Review recorded') +
                                  ' · ' +
                                  result.record.reason
                                );
                              }, 'Review recorded.')
                            }
                          >
                            {decision === 'accept' ? 'Accept match' : 'Flag for investigation'}
                          </Button>
                        ))}
                      </>
                    )}
                  </>
                )}
              </>
            )}
            <h3>Intake history</h3>
            {data.attempts.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Time (UTC)</th>
                    <th>Channel</th>
                    <th>File</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {data.attempts
                    .filter((a) =>
                      ((a.name ?? '') + ' ' + a.status)
                        .toLowerCase()
                        .includes(filter.toLowerCase()),
                    )
                    .map((a) => (
                      <tr key={a.id}>
                        <td>{a.at}</td>
                        <td>{a.channel}</td>
                        <td>{a.name ?? '—'}</td>
                        <td>{a.status}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            ) : (
              <p>No attempts recorded.</p>
            )}
          </>
        )}
        {error !== undefined && error !== null && <Failure error={error} />}
        <p role="status">{message}</p>
      </div>
    </Panel>
  );
}
