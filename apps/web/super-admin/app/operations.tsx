import {
  ArrowUpRight,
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
import { money } from './utils';
import type { EditorState } from './editor';

export const views: Record<string, SubscriberBrowse['view']> = {
  Overview: 'overview',
  Subscriptions: 'subscriptions',
  Payments: 'billing',
  Activity: 'activity',
  'Usage & storage': 'usage',
  Security: 'security',
  Support: 'support',
  Reports: 'reports',
};
export const subtitles: Record<string, string> = {
  'Usage & storage': 'File storage, active staff and branches by business.',
  Security: 'Manage business administrator access and verified recovery.',
  Support: 'Track service requests and publish notices to individual businesses.',
  Reports: 'Subscription performance in MYR · Kuala Lumpur time.',
  Settings: 'Connection, identity and delivery settings for this installation.',
  Editions: 'Accounting systems available to new businesses.',
  Activity: 'Administrative changes in Kuala Lumpur time.',
};
export function bytes(value: number) {
  if (value < 1024) return String(value) + ' B';
  if (value < 1048576) return (value / 1024).toFixed(1) + ' KiB';
  if (value < 1073741824) return (value / 1048576).toFixed(2) + ' MiB';
  return (value / 1073741824).toFixed(2) + ' GiB';
}
export function Resource({
  business: b,
  expanded = false,
}: {
  business: Subscriber;
  expanded?: boolean;
}) {
  const u = b.usage;
  if (!u) return <small>Usage unavailable</small>;
  const used = u.fileBytes + u.reservedBytes;
  const cap = b.storageMiB ? b.storageMiB * 1048576 : undefined;
  return (
    <div className="usage-cell">
      <strong>{bytes(u.fileBytes)}</strong> {cap ? ' / ' + bytes(cap) : ' · No limit'}
      {cap && (
        <progress
          className={used >= cap * 0.8 ? 'nearing' : ''}
          max={cap}
          value={used}
          aria-label="BSP storage used including reservations"
        />
      )}
      <small>
        {u.files} files · {bytes(u.reservedBytes)} pending
      </small>
      {expanded && (
        <>
          <p>
            {u.staff} / {b.seats} staff · {u.branches} / {b.branches} branches
          </p>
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
          name: 'File usage ≥ 80%',
          icon: HardDrive,
          count: s.near,
          tab: 'Usage & storage',
          filter: 'Near capacity',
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
  if (section === 'Settings')
    return (
      <div className="product-grid">
        <article className="card product">
          <ShieldCheck />
          <h2>Access & security</h2>
          <strong>Super Admin</strong>
          <p>
            {data.rehearsal
              ? 'The rehearsal operator must verify sign-in with an authenticator.'
              : 'Operator verification protects recovery actions. Passwords remain with the account owner.'}
          </p>
          <button
            className="btn"
            onClick={() => {
              go('Security');
            }}
          >
            Manage access <ArrowUpRight />
          </button>
          <button
            className="link"
            onClick={() => {
              go('Activity');
            }}
          >
            View audit history
          </button>
        </article>
        <article className="card product">
          <Mail />
          <h2>Subscriber delivery</h2>
          <strong>
            {data.delivery?.mode === 'supabase'
              ? 'Local application · Supabase Auth'
              : (data.delivery?.mode ?? 'Unavailable')}
          </strong>
          {data.delivery?.mode === 'supabase' && (
            <p>
              Default mail is restricted to project team addresses. Open links on this computer.
            </p>
          )}
          {data.rehearsal && <p>Local activation only. Email and password recovery are off.</p>}
          {!data.rehearsal && data.delivery && (
            <a className="link" target="_blank" rel="noreferrer" href={data.delivery.signIn}>
              Open subscriber sign-in <ArrowUpRight />
            </a>
          )}
        </article>
        <article className="card product">
          <Building2 />
          <h2>Plan defaults</h2>
          <p>
            Set price, staff, branch and file limits for new businesses. Existing subscriptions keep
            their current terms.
          </p>
          <button
            className="btn"
            onClick={() => {
              go('Plans & pricing');
            }}
          >
            Edit defaults <ArrowUpRight />
          </button>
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
        <div className="metrics">
          <div className="card">
            Stored BSP files<strong>{bytes(s.bytes)}</strong>
          </div>
          <div className="card">
            Files<strong>{s.files}</strong>
          </div>
          <div className="card">
            Active staff<strong>{s.staff}</strong>
          </div>
          <button
            className="card"
            onClick={() => {
              go(section, 'Near capacity');
            }}
          >
            At least 80% used<strong>{s.near}</strong>
          </button>
        </div>
        <p className="hint">
          File limits include pending uploads. Open a business for its separate database estimate.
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
