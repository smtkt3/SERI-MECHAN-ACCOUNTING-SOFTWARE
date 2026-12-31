'use client';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Printer, RefreshCw } from 'lucide-react';
import { control, problem } from './control';

interface Cursor {
  at: string;
  id: string;
}
type Row = Cursor & {
  site: string;
  kind: string;
  subject: string;
  company: string;
  recipient: string;
  state: string;
  updatedAt: string;
  reason?: string;
  action: string;
  active: boolean;
  parent?: string;
  timeline: { at: string; state: string; reason?: string }[];
};
interface Status {
  events: Row[];
  counts: Record<string, number>;
  more: boolean;
  verifiedEvents: boolean;
  health: { name: string; at: string; ok: boolean }[];
  storage: { country: string; bytes: string; backupAt: string | null; backupFailed: boolean }[];
}
const states = ['Sent', 'Delivered', 'Bounced', 'Failed', 'Pending', 'Unknown'];
const blank = { site: '', state: '', q: '', company: '', from: '', to: '', limit: 50 };
type Filters = typeof blank;
const stamp = (v: string) =>
  new Date(v).toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const cursor = (row: Row) => ({ at: row.at, id: row.id });
const load = (filters: Filters, after?: Cursor) =>
  control<Status>({
    action: 'mailStatus',
    query: {
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '')),
      cursor: after,
    },
  });
function exportRows(rows: Row[], format: 'csv' | 'print') {
  const columns = [
    'Time (MYT)',
    'Portal',
    'Company',
    'Recipient',
    'Subject',
    'Status',
    'Updated (MYT)',
    'Reason',
    'Link status',
    'Message ID',
    'Resent from',
  ];
  const data = rows.map((r) => [
    stamp(r.at),
    r.site,
    r.company,
    r.recipient,
    r.subject,
    r.state,
    stamp(r.updatedAt),
    r.reason ?? '',
    r.action,
    r.id,
    r.parent ?? '',
  ]);
  if (format === 'csv') {
    const quote = (s: string) =>
      '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
    const url = URL.createObjectURL(
      new Blob(
        ['\ufeff' + [columns, ...data].map((cols) => cols.map(quote).join(',')).join('\r\n')],
        { type: 'text/csv;charset=utf-8' },
      ),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Seri-Mechan-email-history.csv';
    a.click();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 10000);
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;bottom:0;left:-200vw;width:1100px;height:800px;border:none';
  frame.title = 'Email history print preview';
  document.body.append(frame);
  const doc = frame.contentDocument,
    win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    throw new Error('Print preview unavailable.');
  }
  doc.title = 'Seri Mechan · Email history';
  const style = doc.createElement('style');
  style.textContent =
    '@page{size:A4 landscape;margin:12mm}body{font:10px Arial;color:#142638}h1{font-size:18px;color:#087865}table{border-collapse:collapse;width:100%;table-layout:fixed}tr{break-inside:avoid}th,td{padding:6px 4px;text-align:left;vertical-align:top;border-bottom:1px solid #ccd7df;overflow-wrap:anywhere}th{background:#eef4f7}';
  doc.head.append(style);
  const heading = doc.createElement('h1');
  heading.textContent = 'Seri Mechan · Email history';
  const info = doc.createElement('p');
  info.textContent =
    String(rows.length) + ' messages · Prepared ' + stamp(new Date().toISOString()) + ' MYT';
  const table = doc.createElement('table');
  const head = table.createTHead().insertRow(),
    body = table.createTBody();
  columns.forEach((name) => {
    const th = doc.createElement('th');
    th.textContent = name;
    head.append(th);
  });
  for (const fields of data) {
    const tr = body.insertRow();
    for (const value of fields) tr.insertCell().textContent = value;
  }
  doc.body.append(heading, info, table);
  win.onafterprint = () => {
    frame.remove();
  };
  win.focus();
  win.print();
}
export function StagingActivity() {
  const [filters, setFilters] = useState(blank),
    [pages, setPages] = useState<Cursor[]>([]),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<Status>(),
    [issue, setIssue] = useState(''),
    [error, setError] = useState(''),
    [expanded, setExpanded] = useState(''),
    [staging, setStaging] = useState(false);
  const version = useRef(0),
    pending = useRef(false);
  const invalid = !!(filters.from && filters.to && filters.to < filters.from);
  const after = pages.at(-1);
  const refresh = useCallback(
    async (operation?: 'resend' | 'revoke' | 'print' | 'csv', id?: string) => {
      if (invalid || pending.current) return;
      const gen = version.current;
      pending.current = true;
      setBusy(true);
      try {
        if (operation) setIssue('');
        if (operation === 'csv' || operation === 'print') {
          const all: Row[] = [];
          let pos: Cursor | undefined;
          for (;;) {
            const batch: Status = await load({ ...filters, limit: 100 }, pos);
            if (gen !== version.current) return;
            all.push(...batch.events);
            if (!batch.more) break;
            const end = batch.events.at(-1);
            if (!end || end.id === pos?.id) throw new Error('Export stopped. Reload the list.');
            pos = cursor(end);
          }
          exportRows(all, operation);
          return;
        }
        if (operation) {
          const response = await control<{ ok: boolean }>({ action: 'mailAction', operation, id });
          if (!response.ok)
            setIssue('Delivery unconfirmed. Check the latest status before retrying.');
        }
        const data = await load(filters, after);
        if (gen === version.current) {
          setResult(data);
          setError('');
        }
      } catch (e) {
        if (gen !== version.current) return;
        if (operation) setIssue(problem(e));
        else {
          setError(problem(e));
          setResult(undefined);
        }
      } finally {
        if (gen === version.current) {
          pending.current = false;
          setBusy(false);
        }
      }
    },
    [filters, after, invalid],
  );
  useEffect(() => {
    if (location.hostname !== 'admin.seritrip.com') return;
    setStaging(true);
    pending.current = false;
    setBusy(false);
    const poll = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const first = window.setTimeout(poll, 220);
    const timer = window.setInterval(poll, 15000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      version.current++;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [refresh]);
  if (!staging) return null;
  const page = (next: Cursor[]) => {
    setPages(next);
    setExpanded('');
    setResult(undefined);
  };
  const change = (fields: Partial<Filters>) => {
    page([]);
    setFilters({ ...filters, ...fields });
  };
  const counts = result?.counts ?? {},
    total = Object.values(counts).reduce((a, b) => a + b, 0);
  const recent = result?.events.at(-1);
  const trouble = result?.health.filter((s) => !s.ok) ?? [];
  return (
    <section className="card mailArchive" aria-label="Email history">
      <header>
        <div>
          <h3>Email history</h3>
          <small>
            Malaysia time ·{' '}
            {result?.verifiedEvents
              ? 'Signed updates every 15 seconds'
              : 'Provider delivery unconfirmed'}
          </small>
        </div>
        <div className="mailTools">
          <button className="btn" disabled={busy} onClick={() => void refresh()}>
            <RefreshCw size={15} />
            Refresh
          </button>
          <button className="btn" disabled={busy || !total} onClick={() => void refresh('csv')}>
            <Download size={15} />
            CSV
          </button>
          <button className="btn" disabled={busy || !total} onClick={() => void refresh('print')}>
            <Printer size={15} />
            Print / PDF
          </button>
        </div>
      </header>
      <div className="mailKpis">
        {['Total', ...states].map((state) => (
          <div key={state} data-state={state}>
            <span>{state}</span>
            <b>{!result ? '—' : state === 'Total' ? total : (counts[state] ?? 0)}</b>
          </div>
        ))}
      </div>
      <div className="mailFilters">
        <label>
          Search
          <input
            type="search"
            maxLength={100}
            value={filters.q}
            placeholder="Recipient, subject or ID"
            onChange={(e) => {
              change({ q: e.target.value });
            }}
          />
        </label>
        <label>
          Company
          <input
            maxLength={80}
            placeholder="Name or code"
            value={filters.company}
            onChange={(e) => {
              change({ company: e.target.value });
            }}
          />
        </label>
        <label>
          Portal
          <select
            value={filters.site}
            onChange={(e) => {
              change({ site: e.target.value });
            }}
          >
            <option value="">All portals</option>
            <option value="MY">Malaysia</option>
            <option value="BD">Bangladesh</option>
            <option value="ADMIN">Super Admin</option>
          </select>
        </label>
        <label>
          Status
          <select
            value={filters.state}
            onChange={(e) => {
              change({ state: e.target.value });
            }}
          >
            <option value="">All statuses</option>
            {states.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          From
          <input
            type="date"
            max={filters.to || undefined}
            value={filters.from}
            onChange={(e) => {
              change({ from: e.target.value });
            }}
          />
        </label>
        <label>
          To
          <input
            type="date"
            min={filters.from || undefined}
            aria-invalid={invalid}
            value={filters.to}
            onChange={(e) => {
              change({ to: e.target.value });
            }}
          />
          {invalid && <span role="alert">Choose the same day or later.</span>}
        </label>
        <button
          className="btn"
          onClick={() => {
            change(blank);
          }}
        >
          Reset
        </button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="mailScroll">
        <table aria-label="Mail deliveries">
          <thead>
            <tr>
              {[
                'Message · MYT',
                'Portal / Company',
                'Recipient',
                'Delivery',
                'Link',
                'Actions',
              ].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result?.events.map((r) => (
              <Fragment key={r.id}>
                <tr>
                  <td>
                    <button
                      className="mailExpand"
                      aria-expanded={expanded === r.id}
                      onClick={() => {
                        setExpanded(expanded === r.id ? '' : r.id);
                      }}
                    >
                      {expanded === r.id ? <ChevronDown /> : <ChevronRight />}
                      <span>
                        {r.kind}
                        <small>{stamp(r.at)}</small>
                      </span>
                    </button>
                  </td>
                  <td>
                    {r.site}
                    <small>{r.company}</small>
                  </td>
                  <td>{r.recipient}</td>
                  <td>
                    <span className="tag" data-state={r.state} role="status">
                      {r.state}
                    </span>
                    <small>{stamp(r.updatedAt)}</small>
                  </td>
                  <td>{r.action || '—'}</td>
                  <td>
                    {r.active ? (
                      <div className="mailTools">
                        <button
                          className="btn"
                          disabled={
                            busy ||
                            !['Sent', 'Delivered'].includes(r.state) ||
                            Date.now() - Date.parse(r.at) < 60000
                          }
                          onClick={() => void refresh('resend', r.id)}
                        >
                          Resend
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => void refresh('revoke', r.id)}
                        >
                          Revoke
                        </button>
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
                {expanded === r.id && (
                  <tr>
                    <td colSpan={6}>
                      <div className="mailDetail">
                        <strong>{r.subject}</strong>
                        <small>ID · {r.id}</small>
                        {r.parent && <small>Resent from · {r.parent}</small>}
                        <ol>
                          {r.timeline.map((step, i) => (
                            <li key={i}>
                              <b>{step.state}</b> · {stamp(step.at)}
                              {step.reason && ' · ' + step.reason}
                            </li>
                          ))}
                        </ol>
                        {['Unknown', 'Sent'].includes(r.state) && (
                          <small>
                            Final delivery unconfirmed. Check Resend and replay the delivery event
                            before attempting another send.
                          </small>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!error && !invalid && !result && <p>Loading history…</p>}
      {result && !recent && <p>No matching messages.</p>}
      <div className="mailPager">
        <span>
          {total} matching · Page {pages.length + 1}
        </span>
        <div className="mailTools">
          <select
            aria-label="Messages per page"
            value={filters.limit}
            onChange={(e) => {
              change({ limit: parseInt(e.target.value, 10) });
            }}
          >
            {[25, 50, 100].map((n) => (
              <option value={n} key={n}>
                {n} per page
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={!pages.length || busy}
            onClick={() => {
              page(pages.slice(0, -1));
            }}
          >
            Previous
          </button>
          <button
            className="btn"
            disabled={!result?.more || !recent || busy}
            onClick={() => {
              if (recent) page([...pages, cursor(recent)]);
            }}
          >
            Next
          </button>
        </div>
      </div>
      {result && (
        <details className="mailHealth">
          <summary>
            {trouble.length ? String(trouble.length) + ' connection issues' : 'System health'} ·
            Storage and backups{' '}
            {result.storage.some((s) => s.backupFailed) ? '· Backup failed' : ''}
          </summary>
          {result.storage.map((s) => (
            <p key={s.country}>
              {s.country} · {Math.ceil(parseInt(s.bytes, 10) / 1024)} KiB including indexes ·{' '}
              {s.backupFailed
                ? 'Backup failed'
                : s.backupAt
                  ? 'Encrypted backup ' + stamp(s.backupAt)
                  : 'Awaiting first backup'}
            </p>
          ))}
          {result.health.map((h) => (
            <p key={h.name}>
              {h.name} · {h.ok ? 'Available' : 'Check connection'} · {stamp(h.at)}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
