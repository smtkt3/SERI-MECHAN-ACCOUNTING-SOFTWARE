import {
  ArrowUpRight,
  TriangleAlert,
  CirclePause,
  Building2,
  HardDrive,
  ShieldCheck,
  CheckCircle2,
  Clock3,
  LifeBuoy,
  UserRound,
  Mail,
  Globe2,
  Download,
} from 'lucide-react';
import type {
  SubscriptionOverview as Overview,
  Subscriber,
  SubscriberBrowse,
} from '@erp/contracts';
import { bytesPerMiB, formatStorageGB, money } from './utils';
import type { EditorState } from './editor';

export const views: Record<string, SubscriberBrowse['view']> = {
  Overview: 'overview',
  'Admin Management': 'settings',
  'Email Centre': 'delivery',
  Settings: 'settings',
  Subscriptions: 'subscriptions',
  Payments: 'billing',
  Activity: 'activity',
  'Usage & storage': 'usage',
  Security: 'security',
  Support: 'support',
  Reports: 'reports',
};
export const subtitles: Record<string, string> = {
  'Usage & storage': 'Manage each agency’s limits, uploads and staff access.',
  Security: 'Manage business administrator access and verified recovery.',
  Support: 'Track service requests and publish notices to individual businesses.',
  Reports: 'Subscription performance in MYR · Kuala Lumpur time.',
  'Email Centre': 'Review business account emails, provider responses and issues.',
  'Admin Management': 'Manage dedicated console roles separately from agency staff.',
  Settings: 'Manage agency defaults, your admin team and platform operations.',
  Editions: 'Accounting systems available to new businesses.',
  Activity: 'Administrative changes in your selected time zone.',
};
export function bytes(value: number) {
  if (value < 1_000) return String(value) + ' B';
  if (value < 1_000_000) return (value / 1_000).toFixed(1) + ' KB';
  if (value < 1_000_000_000) return (value / 1_000_000).toFixed(2) + ' MB';
  return formatStorageGB(value);
}
export function CapacityStatus({
  business: b,
  warning = 80,
  critical = 95,
}: {
  business: Subscriber;
  warning?: number;
  critical?: number;
}) {
  const u = b.usage;
  if (!u) return <small>Usage unavailable</small>;
  const alerts = [
    ['Staff', u.staff, b.seats],
    ['Branches', u.branches, b.branches],
    ['Files', u.fileBytes + u.reservedBytes, (b.storageMiB ?? 0) * bytesPerMiB],
  ] as const;
  const warnings = alerts.filter(([, used, limit]) => limit > 0 && used * 100 >= limit * warning);
  return (
    <div className="capacity-status">
      {warnings.map(([name, used, limit]) => (
        <span
          className={'badge ' + (used * 100 >= limit * critical ? 'Suspended' : 'Scheduled')}
          key={name}
        >
          {name} {used >= limit ? 'full' : String(Math.floor((used * 100) / limit)) + '%'}
        </span>
      ))}
      {u.uploadsPaused && <span className="badge Trial">Uploads paused</span>}
      {u.staffPaused && <span className="badge Trial">Staff paused</span>}
      {!!u.pausedMembers && (
        <span className="badge Trial">
          {u.pausedMembers} individual {u.pausedMembers === 1 ? 'hold' : 'holds'}
        </span>
      )}
      {!warnings.length && !u.staffPaused && !u.uploadsPaused && !u.pausedMembers && (
        <span className="badge Active">Within limits</span>
      )}
    </div>
  );
}
export function Resource({
  business: b,
  expanded = false,
  warning = 80,
}: {
  business: Subscriber;
  expanded?: boolean;
  warning?: number;
}) {
  const u = b.usage;
  if (!u) return <small>Usage unavailable</small>;
  const used = u.fileBytes + u.reservedBytes;
  const cap = b.storageMiB ? b.storageMiB * bytesPerMiB : undefined;
  return (
    <div className="usage-cell">
      <strong>{bytes(u.fileBytes)}</strong> {cap ? ' / ' + formatStorageGB(cap) : ' · No limit'}
      {cap && (
        <progress
          className={used * 100 >= cap * warning ? 'nearing' : ''}
          max={cap}
          value={used}
          aria-label="BSP storage used including reservations"
        />
      )}
      <small>
        {u.files} {u.files === 1 ? 'file' : 'files'} · {bytes(u.reservedBytes)} pending
      </small>
      {b.performance && (
        <details>
          <summary>
            Performance · {b.performance.users} active · {b.performance.queued} queued
          </summary>
          <small>This API replica · last 15 minutes</small>
          <small>
            {b.performance.requests} requests ·{' '}
            {b.performance.p95Ms === null ? 'No timing' : String(b.performance.p95Ms) + ' ms p95'} ·{' '}
            {b.performance.errors} service errors
          </small>
          <small>
            {b.performance.databaseMs.toLocaleString('en-US')} ms in transactions ·{' '}
            {b.performance.posting} posting now · {b.performance.postingFailures} unsuccessful
            voucher requests
          </small>
          {b.performance.queued > 0 ||
          b.performance.errors > 0 ||
          (b.performance.p95Ms ?? 0) > 1000 ? (
            <strong>Review capacity</strong>
          ) : null}
        </details>
      )}
      {expanded && (
        <>
          <p>
            {u.staff} / {b.seats} staff seats · {Math.max(0, b.seats - u.staff)} available ·{' '}
            {u.branches} / {b.branches} branches
          </p>
          <small>
            Company Owner · {b.owner} · {b.linked ? 'Linked' : 'Awaiting activation'}
          </small>
          <small>
            {u.reservedSeats === undefined ? (
              'Current plan includes the owner in staff usage.'
            ) : (
              <>
                {u.staff - u.reservedSeats} active · {u.reservedSeats} invitations reserved · Owner
                included separately
              </>
            )}
          </small>
          <small>
            Selected records ·{' '}
            {u.rowBytes === null ? 'Estimate unavailable' : bytes(u.rowBytes) + ' estimated'} ·
            Memberships, branches, ticket documents and journal rows. Excludes indexes, other tables
            and backups.
          </small>
        </>
      )}
    </div>
  );
}
interface Props {
  data: Overview;
  section: string;
  open: (s: EditorState) => void;
  go: (s: string, filter?: string) => void;
}
export function Attention({ data, go }: Pick<Props, 'data' | 'go'>) {
  const s = data.summary;
  if (!s) return null;
  return (
    <div className="watch">
      {[
        {
          name: 'Unlinked admins',
          icon: UserRound,
          count: s.unlinked,
          tab: 'Security',
          filter: 'Unlinked',
        },
        {
          name: 'Unpaid balances',
          icon: Clock3,
          count: s.unpaid,
          tab: 'Payments',
          filter: 'Unpaid',
        },
        {
          name: 'Capacity alerts',
          icon: HardDrive,
          count: s.alerts ?? s.near,
          tab: 'Usage & storage',
          filter: s.alerts === undefined ? 'Near capacity' : 'Capacity alerts',
        },
        {
          name: 'Open tickets',
          icon: LifeBuoy,
          count: s.openTickets,
          tab: 'Support',
          filter: 'All',
        },
      ].map((x) => (
        <button
          key={x.name}
          className={x.count ? 'attention' : ''}
          onClick={() => {
            go(x.tab, x.filter);
          }}
        >
          <x.icon />
          {x.name}
          <strong>{x.count}</strong>
          <ArrowUpRight />
        </button>
      ))}
    </div>
  );
}
export function Extra({ section, data, go }: Props) {
  const s = data.summary;
  if (section === 'Editions')
    return (
      <div className="product-grid">
        <article className="card product">
          <Globe2 />
          <h2>Malaysia</h2>
          <span className="badge Active">{data.rehearsal ? 'Local rehearsal' : 'Available'}</span>
          <p>MYR · Asia/Kuala_Lumpur</p>
          <strong>
            {data.rehearsal
              ? 'Synthetic businesses only'
              : String(s?.total ?? data.businesses.length) + ' businesses'}
          </strong>
          <button
            className="btn"
            onClick={() => {
              go('Plans & pricing');
            }}
          >
            View plans <ArrowUpRight />
          </button>
        </article>
        <article className="card product">
          <Globe2 />
          <h2>Bangladesh</h2>
          <span className="badge Scheduled">
            {data.rehearsal ? 'Local rehearsal' : 'In development'}
          </span>
          <p>BDT · Asia/Dhaka</p>
          <strong>{data.rehearsal ? 'Synthetic businesses only' : 'Provisioning disabled'}</strong>
          <small>
            {data.rehearsal
              ? 'Local administrator activation and subscription management only. Billing stays in MYR.'
              : 'Available after the Bangladesh accounting rules and workflows are released.'}
          </small>
        </article>
      </div>
    );
  if (section === 'Reports' && s) {
    function download() {
      const csv = [
        'Month,New businesses,Payments received (MYR)',
        ...(s?.months ?? []).map((row) => [row.month, row.created, row.collected].join(',')),
      ].join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'subscriber-report-' + data.today + '.csv';
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    }
    return (
      <>
        <div className="metrics">
          <div className="card">
            Monthly recurring revenue<strong>{money(data.monthlyRevenue)}</strong>
          </div>
          <div className="card">
            Collected to date<strong>{money(data.collected)}</strong>
          </div>
          <div className="card">
            Outstanding<strong>{money(data.outstanding)}</strong>
          </div>
          <div className="card">
            Renewal value · next 30 days<strong>{money(s.forecast)}</strong>
          </div>
        </div>
        <section className="card list">
          <header>
            <h3>Last 12 months</h3>
            <button className="btn" onClick={download}>
              <Download />
              Export CSV
            </button>
          </header>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th>New businesses</th>
                  <th>Collections</th>
                </tr>
              </thead>
              <tbody>
                {[...s.months].reverse().map((row) => (
                  <tr key={row.month}>
                    <td>{row.month}</td>
                    <td>{row.created}</td>
                    <td>{money(row.collected)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <p className="hint">
          Recurring revenue uses active paid plans at their monthly equivalent. Renewal value
          assumes unchanged terms. Collections reflect recorded payments.
        </p>
      </>
    );
  }
  if (section === 'Usage & storage' && s)
    return (
      <>
        <div className="metrics capacity-metrics">
          <div className="card">
            <span>
              <HardDrive /> BSP storage · {s.files} {s.files === 1 ? 'file' : 'files'}
            </span>
            <strong>{bytes(s.bytes)}</strong>
          </div>
          <div className="card">
            <span>
              <UserRound /> Active staff
            </span>
            <strong>{s.staff}</strong>
          </div>
          <button
            className="card"
            onClick={() => {
              go(section, s.alerts === undefined ? 'Near capacity' : 'Capacity alerts');
            }}
          >
            <span>
              <TriangleAlert /> Capacity alerts <ArrowUpRight />
            </span>
            <strong>{s.alerts ?? s.near}</strong>
          </button>
          <button
            className="card"
            disabled={s.paused === undefined}
            onClick={() => {
              go(section, 'Paused controls');
            }}
          >
            <span>
              <CirclePause /> Agencies with pauses <ArrowUpRight />
            </span>
            <strong>{s.paused ?? '—'}</strong>
          </button>
        </div>
        <p className="hint">
          Alerts start at {data.preferences?.notifications.warning ?? 80}% of any limit. Critical
          alerts start at {data.preferences?.notifications.critical ?? 95}%. File capacity includes
          pending BSP uploads.
        </p>
      </>
    );
  if (section === 'Security' && s)
    return (
      <div className="watch">
        <button
          onClick={() => {
            go(section, 'Unlinked');
          }}
        >
          <UserRound />
          Unlinked admins <strong>{s.unlinked}</strong>
        </button>
        {!data.rehearsal && (
          <button
            onClick={() => {
              go(section, 'Pending email');
            }}
          >
            <Mail />
            Pending email changes
            <ArrowUpRight />
          </button>
        )}
        <button
          onClick={() => {
            go(section, 'Suspended');
          }}
        >
          <ShieldCheck />
          Suspended<strong>{s.suspended}</strong>
        </button>
      </div>
    );
  if (section === 'Support')
    return (
      <div className="watch">
        <button
          onClick={() => {
            go('Businesses');
          }}
        >
          <Building2 />
          Select a business to open a ticket or publish a notice <ArrowUpRight />
        </button>
        <span>
          <LifeBuoy />
          Open tickets <strong>{s?.openTickets ?? '—'}</strong>
        </span>
      </div>
    );
  return null;
}

export function SupportRow({
  event,
  open,
  load,
}: {
  event: Overview['events'][number];
  open: Props['open'];
  load: (id: string) => Promise<Subscriber | undefined>;
}) {
  if (event.action !== 'support' || !event.target) return null;
  return event.closed ? (
    <span className="badge Active">
      <CheckCircle2 size={14} /> Resolved
    </span>
  ) : (
    <button
      className="btn"
      onClick={() => {
        const id = event.target;
        if (!id) return;
        void load(id).then((b) => {
          if (b) open({ mode: 'resolve', business: b, ticketId: event.id });
        });
      }}
    >
      Resolve
    </button>
  );
}
