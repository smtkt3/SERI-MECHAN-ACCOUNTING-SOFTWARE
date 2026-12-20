'use client';
import { useEffect, useState } from 'react';
import { control, problem } from './control';
type Status = {
  events: { id: string; site: string; kind: string; at: string; state: string; action: string }[];
  verifiedEvents: boolean;
  health?: { name: string; ok: boolean; at: string }[];
};
export function StagingActivity() {
  const [busy, setBusy] = useState(false),
    [data, setData] = useState<Status>(),
    [issue, setIssue] = useState(''),
    [staging, setStaging] = useState(false);
  async function refresh(operation?: 'resend' | 'revoke', id?: string) {
    setIssue('');
    setBusy(true);
    try {
      if (operation) {
        const result = await control<{ ok: boolean }>({ action: 'mailAction', operation, id });
        if (!result.ok) setIssue('Delivery unconfirmed. Check the status before trying again.');
      }
      setData(await control<Status>({ action: 'mailStatus' }));
    } catch (e) {
      setIssue(problem(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (location.hostname === 'admin.seritrip.com') {
      setStaging(true);
      void refresh();
    }
  }, []);
  if (!staging) return null;
  return (
    <section className="card list">
      <header>
        <h3>Staging health and security mail</h3>
        <button className="btn" disabled={busy} onClick={() => void refresh()}>
          Refresh
        </button>
      </header>
      {issue && <p role="alert">{issue}</p>}
      <div className="history">
        {data?.health?.map((h) => (
          <div key={h.name}>
            <b>{h.name}</b>
            <span className="tag">{h.ok ? 'Available' : 'Check connection'}</span>{' '}
            {new Date(h.at).toLocaleTimeString()}
          </div>
        ))}
      </div>
      {data && (
        <>
          <p>
            {data.verifiedEvents
              ? 'Delivery updates verified by signature.'
              : 'Sent means accepted by the provider. Check Resend for final delivery.'}{' '}
            Only the approved staging inbox receives mail. Activity covers the current service run.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  {['Time', 'Portal', 'Message', 'Delivery', 'Link', 'Actions'].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td>{new Date(e.at).toLocaleString()}</td>
                    <td>{e.site}</td>
                    <td>{e.kind}</td>
                    <td>
                      <span className="tag">{e.state}</span>
                    </td>
                    <td>{e.action || '—'}</td>
                    <td>
                      {e.action === 'Awaiting use' && (
                        <>
                          <button
                            className="btn"
                            disabled={
                              busy ||
                              (e.state !== 'Sent' && e.state !== 'Delivered') ||
                              Date.now() - Date.parse(e.at) < 60000
                            }
                            onClick={() => void refresh('resend', e.id)}
                          >
                            Resend
                          </button>{' '}
                          <button
                            className="btn"
                            disabled={busy}
                            onClick={() => void refresh('revoke', e.id)}
                          >
                            Revoke
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.events.length && <p>No security mail has been sent in this session.</p>}
        </>
      )}
    </section>
  );
}
