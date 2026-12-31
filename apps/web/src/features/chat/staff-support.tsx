'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Headset, Plus, RefreshCw } from 'lucide-react';
import type { SupportRequest, SupportTicket } from '@erp/contracts';
import type { StaffChannel } from './channel';

export function StaffSupport({ channel, timezone }: { channel: StaffChannel; timezone: string }) {
  const [tickets, setTickets] = useState<SupportTicket[]>();
  const [selected, select] = useState<string>();
  const [priority, changePriority] = useState<SupportTicket['priority']>('Normal');
  const [title, rename] = useState('');
  const [body, compose] = useState('');
  const [busy, saving] = useState(false);
  const [error, warn] = useState('');
  const [refresh, update] = useState(0);
  const lock = useRef(false);
  const mutation = useRef<AbortController | undefined>(undefined);
  const previous = useRef<{ key: string; id: string } | undefined>(undefined);
  const current = tickets?.find((t) => t.id === selected);
  const closed = current?.status === 'Closed' || current?.status === 'Resolved';
  const time = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  });
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    if (busy) return;
    const read = new AbortController();
    channel
      .exchange({ action: 'help', channel: 'staff', request: { mode: 'list' } }, read.signal)
      .then((result) => {
        if (!read.signal.aborted && !lock.current) {
          setTickets(result.cases ?? []);
          warn((msg) => (msg.startsWith('Could not load') ? '' : msg));
        }
      })
      .catch(() => {
        if (!read.signal.aborted && !lock.current) {
          setTickets(undefined);
          warn('Could not load your requests. Try again.');
        }
      });
    return () => {
      read.abort();
    };
  }, [channel, refresh, busy]);

  useEffect(() => {
    if (busy || selected === 'new') return;
    const timer = setInterval(() => {
      if (!document.hidden && !lock.current) update((v) => v + 1);
    }, 8000);
    return () => {
      clearInterval(timer);
    };
  }, [busy, selected]);
  function open(id?: string) {
    select(id);
    compose('');
    rename('');
    changePriority('Normal');
    warn('');
  }
  async function save(mode: Exclude<SupportRequest['mode'], 'list'>) {
    if (lock.current || (!current && mode !== 'open')) return;
    const key = JSON.stringify([selected, mode, priority, title, body]);
    const requestId = previous.current?.key === key ? previous.current.id : crypto.randomUUID();
    previous.current = { key, id: requestId };
    const ticket = selected ?? '';
    const request: SupportRequest =
      mode === 'open'
        ? { mode, title, body, priority, requestId }
        : mode === 'reply'
          ? { mode, ticket, body, requestId }
          : { mode, ticket, requestId };
    const write = new AbortController();
    mutation.current = write;
    lock.current = true;
    saving(true);
    warn('');
    try {
      const { cases: rows } = await channel.exchange(
        { action: 'help', channel: 'staff', request },
        write.signal,
      );
      if (write.signal.aborted) return;
      if (!rows?.length) throw Error();
      previous.current = undefined;
      setTickets(rows);
      open(mode === 'open' ? rows[0]?.id : ticket);
    } catch {
      if (!write.signal.aborted)
        warn('Could not confirm the change. Check the request before retrying.');
    } finally {
      lock.current = false;
      if (!write.signal.aborted) saving(false);
    }
  }
  return (
    <div className="sc-form sc-help">
      <div className="sc-head">
        {selected && (
          <button
            type="button"
            disabled={busy}
            aria-label="All requests"
            onClick={() => {
              open();
            }}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        <h3>
          <Headset size={17} />
          {current?.code ?? (selected ? 'New request' : 'My requests')}
        </h3>
        <button
          type="button"
          aria-label="Refresh support"
          disabled={busy}
          onClick={() => {
            update((v) => v + 1);
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <small className="sc-notice">
        Only support staff can answer here. Keep passwords and customer details out of requests.
      </small>
      {error && <span role="alert">{error}</span>}
      {!selected && (
        <>
          <button
            className="sc-primary"
            type="button"
            disabled={!tickets || busy}
            onClick={() => {
              open('new');
            }}
          >
            <Plus size={14} />
            New request
          </button>
          {tickets?.map((t) => (
            <button
              type="button"
              key={t.id}
              className="sc-request"
              onClick={() => {
                open(t.id);
              }}
            >
              <small>
                {t.code} · {t.priority}
              </small>
              <b>{t.title}</b>
              <small>
                {t.status} · {time.format(new Date(t.updatedAt))}
              </small>
            </button>
          ))}
          {tickets?.length === 0 && <p className="sc-empty">No requests yet</p>}
        </>
      )}
      {selected === 'new' && (
        <>
          <label>
            Subject
            <input
              maxLength={100}
              value={title}
              disabled={busy}
              onChange={(e) => {
                rename(e.target.value);
              }}
            />
          </label>
          <label>
            Priority
            <select
              value={priority}
              disabled={busy}
              onChange={(e) => {
                changePriority(e.target.value as SupportTicket['priority']);
              }}
            >
              <option>Normal</option>
              <option>High</option>
              <option>Urgent</option>
            </select>
          </label>
        </>
      )}
      {current && (
        <>
          <b>{current.title}</b>
          <small>
            {current.status} · {current.priority}
          </small>
          {current.posts.map((post, i) => (
            <article key={i}>
              <small>
                {post.from} · {time.format(new Date(post.at))}
              </small>
              <p>{post.body}</p>
            </article>
          ))}
        </>
      )}
      {(current !== undefined || selected === 'new') && !closed && (
        <>
          <label>
            {current ? 'Add details' : 'Describe the issue'}
            <textarea
              placeholder="Leave out passwords and customer information"
              rows={3}
              maxLength={2000}
              value={body}
              disabled={busy}
              onChange={(e) => {
                compose(e.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className="sc-primary"
            disabled={busy || !body.trim() || (!current && !title.trim())}
            onClick={() => void save(current ? 'reply' : 'open')}
          >
            {current ? 'Add update' : 'Save request'}
          </button>
        </>
      )}
      {current && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void save(closed ? 'reopen' : 'close')}
        >
          {closed ? 'Reopen request' : 'Close request'}
        </button>
      )}
    </div>
  );
}
