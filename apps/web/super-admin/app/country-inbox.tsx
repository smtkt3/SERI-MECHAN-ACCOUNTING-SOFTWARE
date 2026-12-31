'use client';
import { useEffect, useRef, useState } from 'react';
import { Headset, RefreshCw } from 'lucide-react';
import { deskResult, type DeskRequest, type DeskResult } from './desk-contract';
import { control } from './control';
import { supportTicket } from '@erp/contracts';

export function CountryInbox() {
  const [country, change] = useState<DeskRequest['country']>('MY');
  const [inbox, load] = useState<DeskResult>();
  const [selected, select] = useState('');
  const [q, query] = useState('');
  const [body, edit] = useState('');
  const [internal, note] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [version, reload] = useState(0);
  const lock = useRef(false);
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const rows = inbox?.connected ? inbox.cases : [];
  const ticket = rows.find((t) => t.id === selected);
  const visible = rows.filter((t) =>
    [t.title, t.status, t.code, t.priority]
      .join(' ')
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  useEffect(() => {
    let cancelled = false;
    setError('');
    control({ action: 'countrySupport', country, command: { mode: 'list' } })
      .then((raw) => {
        if (!cancelled && !lock.current) load(deskResult.parse(raw));
      })
      .catch(() => {
        if (!cancelled) {
          load(undefined);
          setError('Could not refresh support. Check your access and try again.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [country, version]);
  useEffect(() => {
    if (pending || body || !inbox?.connected) return;
    const timer = setInterval(() => {
      if (!document.hidden && !lock.current) reload((v) => v + 1);
    }, 15000);
    return () => {
      clearInterval(timer);
    };
  }, [pending, body, inbox]);
  function reset() {
    select('');
    edit('');
    note(false);
    query('');
    setError('');
  }
  async function send(status?: (typeof supportTicket.shape.status.options)[number]) {
    if (lock.current || !ticket) return;
    const key = JSON.stringify([country, ticket.id, status, body, internal]);
    const requestId = attempt.current?.key === key ? attempt.current.id : crypto.randomUUID();
    attempt.current = { key, id: requestId };
    const command: DeskRequest['command'] = status
      ? { mode: 'status', status, requestId, ticket: ticket.id }
      : { mode: internal ? 'note' : 'reply', requestId, body, ticket: ticket.id };
    setPending(true);
    lock.current = true;
    setError('');
    try {
      const result = deskResult.parse(
        await control({ action: 'countrySupport', country, command }),
      );
      load(result);
      if (result.connected) {
        edit('');
        note(false);
        attempt.current = undefined;
      }
    } catch {
      load(undefined);
      setError('Unable to confirm the update. Refresh before retrying.');
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return (
    <section className="card country-desk" aria-label="Country support">
      <header>
        <h3>
          <Headset size={17} /> Staff support
        </h3>
        {(['MY', 'BD'] as const).map((c) => (
          <button
            className="btn"
            type="button"
            aria-pressed={country === c}
            disabled={pending || !!body}
            key={c}
            onClick={() => {
              if (country !== c) {
                reset();
                load(undefined);
                change(c);
              }
            }}
          >
            {c}
          </button>
        ))}
        <button
          type="button"
          className="btn"
          aria-label="Refresh staff support"
          disabled={pending}
          onClick={() => {
            reload((v) => v + 1);
          }}
        >
          <RefreshCw size={14} />
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {inbox?.connected && (
        <p role="status">
          {country} · Connected · {rows.length} recent requests
        </p>
      )}
      {!error && !inbox && <p role="status">Checking connection…</p>}
      {inbox?.connected === false && (
        <p role="status">{country} · Inbox disconnected. Requests remain in the local workspace.</p>
      )}
      {inbox?.connected && (
        <div className="country-desk-grid">
          <div>
            <input
              type="search"
              aria-label="Find requests"
              placeholder="Number, subject or status"
              value={q}
              onChange={(e) => {
                query(e.target.value);
              }}
            />
            {!visible.length && <p>No matching requests</p>}
            {visible.map((t) => (
              <button
                className="desk-choice"
                type="button"
                key={t.id}
                aria-pressed={selected === t.id}
                onClick={() => {
                  select(t.id);
                  note(false);
                }}
                disabled={pending || !!body}
              >
                <small>
                  {t.code} · {t.priority}
                </small>
                <strong>{t.title}</strong>
                <small>{t.status}</small>
              </button>
            ))}
          </div>
          {ticket && (
            <div>
              <h3>{ticket.title}</h3>
              <label>
                Status
                <select
                  value={ticket.status}
                  disabled={pending || !!body}
                  onChange={(e) => void send(supportTicket.shape.status.parse(e.target.value))}
                >
                  {supportTicket.shape.status.options.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              {ticket.posts.map((p, i) => (
                <article key={i}>
                  <small>
                    {p.from} · {new Date(p.at).toLocaleString()}
                  </small>
                  <p>{p.body}</p>
                </article>
              ))}
              {ticket.notes.length > 0 && (
                <details>
                  <summary>Internal notes ({ticket.notes.length})</summary>
                  {ticket.notes.map((n, i) => (
                    <p key={i}>{n.body}</p>
                  ))}
                </details>
              )}
              <label>
                <input
                  type="checkbox"
                  disabled={pending || !!body}
                  checked={internal}
                  onChange={(e) => {
                    note(e.target.checked);
                  }}
                />{' '}
                Internal note
              </label>
              <textarea
                aria-label={internal ? 'Internal note text' : 'Reply to staff'}
                value={body}
                placeholder={internal ? 'Only support can see this' : 'Reply to staff'}
                disabled={pending}
                maxLength={2000}
                onChange={(e) => {
                  edit(e.target.value);
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={pending || !body.trim()}
                onClick={() => void send()}
              >
                {internal ? 'Save internal note' : 'Send reply'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
