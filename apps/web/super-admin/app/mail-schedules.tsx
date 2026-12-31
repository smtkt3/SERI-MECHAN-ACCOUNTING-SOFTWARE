'use client';
import { useState } from 'react';
import { mailView, portals, slots, type MailSchedule } from './mail-contract';
import type { z } from 'zod';
export function MailSchedules() {
  const [record, set] = useState<z.infer<typeof mailView>>();
  const [busy, lock] = useState(false);
  const [message, say] = useState('');
  async function sync(schedule?: MailSchedule) {
    lock(true);
    say('');
    try {
      const response = await fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-platform-action': '1' },
        body: JSON.stringify({ action: 'localBriefing', schedule }),
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) throw Error('Check access');
      set(mailView.parse(await response.json()));
      say(schedule ? 'Schedule saved.' : '');
    } catch {
      set(undefined);
      say('Cannot confirm the local schedule. Refresh to check access.');
    } finally {
      lock(false);
    }
  }
  return (
    <details
      style={{ marginTop: 12 }}
      onToggle={(e) => {
        if (e.currentTarget.open) void sync();
      }}
    >
      <summary style={{ cursor: 'pointer' }}>Test email delivery</summary>
      <p>
        Only the approved test inbox receives these emails. Morning covers yesterday. Evening covers
        today so far. Admin checks local services only.
      </p>
      {record && (
        <>
          <strong>{record.running ? 'Local worker online' : 'Local worker offline'}</strong>
          {portals.map((site) => {
            const last = record.last[site];
            const times = record.schedule[site];
            return (
              <fieldset
                key={site}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 14,
                  marginBlock: 8,
                  border: '1px solid #cfdee4',
                  borderRadius: 10,
                  padding: 10,
                }}
              >
                <legend>
                  {site} · {site === 'BD' ? 'Dhaka' : 'Kuala Lumpur'}
                </legend>
                {slots.map((t) => (
                  <label key={t} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <input
                      type="checkbox"
                      style={{ width: 16, minHeight: 16, height: 16 }}
                      checked={times.includes(t)}
                      onChange={() => {
                        say('Unsaved schedule');
                        set({
                          ...record,
                          schedule: {
                            ...record.schedule,
                            [site]: times.includes(t)
                              ? times.filter((v) => v !== t)
                              : [...times, t],
                          },
                        });
                      }}
                      disabled={busy}
                    />
                    {t}
                  </label>
                ))}
                <small>
                  {last
                    ? last.status + ' · ' + new Date(last.at).toLocaleString()
                    : 'No attempts yet'}
                </small>
              </fieldset>
            );
          })}
          <button type="button" disabled={busy} onClick={() => void sync(record.schedule)}>
            Save email times
          </button>{' '}
          <button
            type="button"
            disabled={busy}
            onClick={() => void sync({ MY: [], BD: [], Admin: [] })}
          >
            Turn all off
          </button>{' '}
        </>
      )}
      <button type="button" disabled={busy} onClick={() => void sync()}>
        Refresh delivery
      </button>
      <p role="status">{busy ? 'Checking…' : message}</p>
    </details>
  );
}
