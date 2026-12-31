import { readiness, type ScaleEvidence } from './scale-evidence';
import type { Monitor } from './monitoring';
const duration = (n: number) => (n ? n.toLocaleString('en-US') + ' ms' : '—');

function Trial({ evidence }: { evidence: ScaleEvidence }) {
  const { intact, fast, complete } = readiness(evidence);
  const peak = Math.max(...evidence.results.map((r) => r.users));
  return (
    <details className="scale-proof">
      <summary>
        Demo load test · {evidence.agencies} agencies ·{' '}
        {new Date(evidence.at).toLocaleDateString('en-GB')}{' '}
        <span className={'badge ' + (intact && fast && complete ? 'Active' : 'Scheduled')}>
          {!intact
            ? 'Review failures'
            : !complete
              ? 'Partial test'
              : !fast
                ? 'Latency above target'
                : 'Demo targets met'}
        </span>
      </summary>
      <p>
        Confirmed shows successful responses. Ledger shows posted journals. Reconcile any difference
        before resubmitting.
      </p>
      <div className="scale-scroll">
        <table>
          <caption>
            Isolated demo API · {peak} planned per edition · burst start window{' '}
            {duration(evidence.spreadMs)} ·{' '}
            {evidence.overlap ? 'overlap observed' : 'overlap unconfirmed'}
          </caption>
          <thead>
            <tr>
              {[
                'Edition',
                'Load',
                'Users',
                'Sent',
                'Confirmed',
                'Ledger',
                'Busy',
                'Other failures',
                'Post p95',
                'Read p95',
                'Read errors',
                'Other agency',
              ].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {evidence.results.map((r) => (
              <tr key={r.edition + String(r.users) + r.mode}>
                <th>{r.edition === 'MY' ? 'Malaysia' : 'Bangladesh'}</th>
                <td>{r.mode}</td>
                <td>{r.users}</td>
                <td>{r.attempts}</td>
                <td>{r.acknowledged}</td>
                <td>{r.posted}</td>
                <td>{r.rejected}</td>
                <td>{r.attempts - r.acknowledged - r.rejected}</td>
                <td>{duration(r.p95Ms)}</td>
                <td>{duration(r.readP95Ms)}</td>
                <td>{r.readErrors}</td>
                <td>{r.scopeDenied ? 'Blocked' : 'Check'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {evidence.ledger.map((l) => (
        <p key={l.edition}>
          <b>{l.edition}</b> · {l.journals} of {l.expected} journals · {l.lines} lines · {l.missing}{' '}
          missing · {l.mismatch} mismatched · {l.balanced ? 'Balanced' : 'Review balance'}
        </p>
      ))}
    </details>
  );
}
export function Performance({ info }: { info: Pick<Monitor, 'performance'> }) {
  const data = info.performance;
  if (!data) return null;
  return (
    <section className="op-card scale-panel">
      <header>
        <h3>System performance</h3>
        <span>Local console · up to 2,048 requests in 15 minutes</span>
      </header>
      <div className="scale-strip">
        {(
          [
            ['Active operators', data.active],
            ['Requests', data.requests],
            ['Response p95', duration(data.p95Ms)],
            ['In progress', data.pending],
            ['Service errors', data.errors],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      {data.errors > 0 || data.p95Ms > 1000 ? (
        <p role="status">Check slow requests and service errors before increasing traffic.</p>
      ) : null}
      {data.evidence ? (
        <Trial evidence={data.evidence} />
      ) : (
        <small>No local demo load report available.</small>
      )}
    </section>
  );
}
