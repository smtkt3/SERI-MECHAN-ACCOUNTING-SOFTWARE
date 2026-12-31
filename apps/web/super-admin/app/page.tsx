'use client';
import { operatorDefaults, platformDefaults, privateOperator } from '@erp/contracts';
import { OwnerAssistant } from './owner-assistant';
import { CountryInbox } from './country-inbox';
import { evaluate } from './monitoring';
import { OperatorTools, type Monitor } from './operator-tools';
import { AdminManagement } from './operator-tools';
import { Settings, Alerts } from './settings';
import { Statement } from './statement';
import { useState, useEffect, useRef } from 'react';
import {
  Attention,
  CapacityStatus,
  Extra,
  Resource,
  SupportRow,
  views,
  subtitles,
} from './operations';
import {
  LayoutGrid,
  Building2,
  Layers3,
  Wallet,
  ChartNoAxesCombined,
  History,
  LogOut,
  Plus,
  ArrowUpRight,
  ChevronRight,
  Search,
  RefreshCw,
  Bell,
  Globe2,
  Menu,
  X,
  ArrowRight,
  Users,
  GitBranch,
  Clock3,
  CheckCircle2,
  CalendarDays,
  HardDrive,
  ShieldCheck,
  LifeBuoy,
  Settings2,
  BookOpenCheck,
  Mail,
} from 'lucide-react';
import type { SubscriptionOverview, Subscriber } from '@erp/contracts';
type Overview = SubscriptionOverview & { testUntil?: string };
import { Auth, Brand } from './auth';
import { Editor, type EditorState } from './editor';
import {
  agencyCustomPlan,
  businessToday,
  country,
  money,
  day,
  expiry,
  labels,
  days,
  fileLimitLabel,
  isAgencyCustomPlan,
} from './utils';
import { control, problem } from './control';
import { StagingActivity } from './staging-activity';

const customQuoteEmail =
  'mailto:info@serimechan.com?subject=' +
  encodeURIComponent('Seri Mechan Accounting | Agency Custom quote') +
  '&body=' +
  encodeURIComponent(
    'Hello, I would like a quote for the Agency Custom plan.\r\n\r\n' +
      'Agency name: \r\nBranches: \r\nStaff: \r\nFile storage (GB): \r\n' +
      'Preferred billing cycle: \r\n',
  );

const sections = [
  'Overview',
  'Businesses',
  'Subscriptions',
  'Plans & pricing',
  'Payments',
  'Editions',
  'Usage & storage',
  'Security',
  'Support',
  'Reports',
  'Activity',
  'Admin Management',
  'Email Centre',
  'Settings',
] as const;
const icons = [
  LayoutGrid,
  Building2,
  CalendarDays,
  Layers3,
  Wallet,
  BookOpenCheck,
  HardDrive,
  ShieldCheck,
  LifeBuoy,
  ChartNoAxesCombined,
  History,
  ShieldCheck,
  Mail,
  Settings2,
];
type Section = (typeof sections)[number];
const colors = ['#099880', '#5572d8', '#e3a041', '#915bc8', '#d76464'];
function Charts({ data }: { data: Overview }) {
  const [months, setMonths] = useState(6);
  const grid = Array.from({ length: months }, (_, i) => {
    const d = new Date(data.today);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - months + 1 + i);
    return {
      month: d.toLocaleString('en', { month: 'short', timeZone: 'UTC' }),
      count:
        data.summary?.months.find((x) => x.month === d.toISOString().slice(0, 7))?.created ??
        data.businesses.filter((b) => b.created.slice(0, 7) === d.toISOString().slice(0, 7)).length,
    };
  });
  const max = Math.max(4, ...grid.map((c) => c.count));
  let offset = 0;
  const total = data.summary?.total ?? data.businesses.length;
  const counts = data.plans.map((p, i) => ({
    name: p.name,
    color: colors[i % colors.length] ?? '#099880',
    count:
      data.summary?.counts.find((x) => x.name === p.name)?.count ??
      data.businesses.filter((b) => b.plan === p.name).length,
  }));
  const gradient = counts
    .map((x) => {
      const from = offset;
      offset += (x.count * 100) / Math.max(1, total);
      return x.color + ' ' + String(from) + '% ' + String(offset) + '%';
    })
    .join(',');
  return (
    <div className="charts">
      <section className="card">
        <header>
          <h3>New businesses</h3>
          <select
            aria-label="Period"
            value={months}
            onChange={(e) => {
              setMonths(parseInt(e.target.value, 10));
            }}
          >
            <option value={6}>Last 6 months</option>
            <option value={12}>Last 12 months</option>
          </select>
        </header>
        <div className="plot">
          {[4, 3, 2, 1, 0].map((i) => (
            <div key={i} style={{ bottom: String(i * 25) + '%' }}>
              <span>{Math.ceil(max / 4) * i}</span>
            </div>
          ))}
          <section>
            {grid.map((m, i) => (
              <div key={i} title={m.month + ' · ' + String(m.count)}>
                <b style={{ height: String((m.count / (Math.ceil(max / 4) * 4)) * 100) + '%' }}>
                  {m.count > 0 && <em>{m.count}</em>}
                </b>
                <span>{m.month}</span>
              </div>
            ))}
          </section>
        </div>
      </section>
      <section className="card">
        <header>
          <h3>Plan distribution</h3>
          <span className="tag">{data.rehearsal ? 'MY + BD' : 'Malaysia'}</span>
        </header>
        <div className="mix">
          <div
            className="donut"
            style={{ background: total ? 'conic-gradient(' + gradient + ')' : '#edf1f4' }}
          >
            <div>
              <strong>{total}</strong>
              <small>Businesses</small>
            </div>
          </div>
          <div className="legend">
            {counts.map((p) => (
              <div key={p.name}>
                <i style={{ background: p.color }} />
                {p.name}
                <b>{p.count}</b>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

export default function Home() {
  const [delegated, showTeam] = useState<Monitor>();
  const [signIn, setSignIn] = useState<string>();
  const [rehearsal, setRehearsal] = useState(false);
  const [data, setData] = useState<Overview>(),
    [ready, setReady] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [section, setSection] = useState<Section>('Overview'),
    [menu, toggle] = useState(false),
    [edit, open] = useState<EditorState>();
  const [query, search] = useState(''),
    [filter, setFilter] = useState('All'),
    [notice, notify] = useState('');
  const revision = useRef(0);
  const [bell, ring] = useState(false);
  const [jump, setJump] = useState<{ tab: 'backups' | 'health' }>();
  const [checks, setChecks] = useState<{ health: number; backups: number } | null>();
  const [statement, printFor] = useState<Subscriber>();
  const guard = useRef(false);
  const prefs = data?.preferences ?? platformDefaults;
  const rule = prefs.subscriptions;
  const alerts = prefs.notifications;
  const [capacityCount, setCapacityCount] = useState(0);
  const [issueCount, setIssueCount] = useState(0);
  useEffect(() => {
    if (!data) return;
    const original = document.title;
    document.title = prefs.general.name + ' · Super Admin';
    const icon = document.createElement('link');
    icon.rel = 'icon';
    if (prefs.general.logo) {
      icon.href = prefs.general.logo;
      document.head.appendChild(icon);
    }
    return () => {
      document.title = original;
      icon.remove();
    };
  }, [data, prefs.general]);
  const privateStaging = data?.delivery?.signIn === privateOperator.signIn;
  const desktopSession = privateStaging || !!delegated || data?.delivery?.mode === 'supabase';
  const targets = prefs.backups ?? operatorDefaults.backups;
  const ownerDesktop = data?.delivery?.mode === 'supabase' && !delegated;
  useEffect(() => {
    if (!ownerDesktop) return;
    let active = true;
    function refreshAlerts() {
      if (document.hidden) return;
      void control<Monitor>({ action: 'monitor', health: true, passive: true })
        .then((info) => {
          if (!active) return;
          const result = evaluate(info, targets);
          setChecks({ health: result.health.length, backups: result.backups.length });
        })
        .catch(() => {
          if (active) setChecks(null);
        });
    }
    const start = setTimeout(refreshAlerts, bell ? 0 : 1500);
    const update = setInterval(refreshAlerts, 300000);
    return () => {
      active = false;
      clearTimeout(start);
      clearInterval(update);
    };
  }, [ownerDesktop, targets, bell]);
  useEffect(() => {
    if (!desktopSession) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const request = ++generation;
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const state = await control<{ remainingMs: number }>({ action: 'sessionStatus' });
        if (request === generation)
          timer = setTimeout(
            () => void check(),
            Math.max(1000, Math.min(60000, state.remainingMs)),
          );
      } catch {
        if (request === generation) reset();
      }
    }
    const visible = () => void check();
    document.addEventListener('visibilitychange', visible);
    timer = setTimeout(visible, 60000);
    return () => {
      generation++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [desktopSession]);
  const [page, setPage] = useState(1);
  const browseKey = JSON.stringify({
    page,
    filter,
    search: query.trim(),
    view: views[section] ?? 'directory',
  });
  const displayed = useRef(browseKey);
  function go(tab: Section, f = 'All') {
    if (guard.current && tab !== section && !window.confirm('Discard unsaved settings?')) return;
    if (tab === 'Settings' && (f === 'health' || f === 'backups')) {
      setJump({ tab: f });
      f = 'All';
    } else if (tab !== 'Settings') setJump(undefined);
    setPage(1);
    setSection(tab);
    setFilter(f);
    search('');
    toggle(false);
    window.scrollTo(0, 0);
  }
  async function refresh() {
    const token = ++revision.current;
    setBusy(true);
    try {
      const d = await control<
        Overview | Monitor | { signedOut: true; signIn: string; rehearsal?: boolean }
      >({
        action: 'overview',
        query: JSON.parse(browseKey) as unknown,
      });
      if ('panel' in d) {
        if (token === revision.current) showTeam(d);
        return;
      }
      if ('signedOut' in d) {
        setSignIn(d.signIn);
        setRehearsal(!!d.rehearsal);
        reset();
        throw Error('Sign in to continue.');
      }
      if (token === revision.current) {
        displayed.current = browseKey;
        setSignIn(d.delivery?.signIn);
        setRehearsal(!!d.rehearsal);
        setData(d);
        const view = views[section];
        if (view === 'overview' || view === 'usage' || view === 'reports')
          setCapacityCount(d.summary?.alerts ?? 0);
        if (view === 'overview' || view === 'settings' || view === 'delivery')
          setIssueCount(d.summary?.mailIssues ?? 0);
        setError('');
      }
      return d;
    } finally {
      if (token === revision.current) {
        setBusy(false);
        setReady(true);
      }
    }
  }
  async function refreshOwner() {
    const next = await refresh();
    if (!next) throw Error('Owner session required.');
    return next;
  }
  function reset() {
    guard.current = false;
    setChecks(undefined);
    ring(false);
    printFor(undefined);
    setIssueCount(0);
    setCapacityCount(0);
    revision.current++;
    setBusy(false);
    showTeam(undefined);
    setData(undefined);
    notify('');
    open(undefined);
    setError('');
    go('Overview');
    setReady(true);
  }
  useEffect(() => {
    window.addEventListener('signed-out', reset);
    void refresh().catch((e: unknown) => {
      if (problem(e) !== 'Sign in to continue.') setError(problem(e));
    });
    return () => {
      window.removeEventListener('signed-out', reset);
    };
  }, []);
  useEffect(() => {
    if (!data) return;
    if (displayed.current === browseKey) {
      setBusy(false);
      return;
    }
    const timer = setTimeout(
      () => {
        void refresh().catch((e: unknown) => {
          setError(problem(e));
        });
      },
      query ? 220 : 0,
    );
    return () => {
      clearTimeout(timer);
      revision.current++;
    };
  }, [browseKey, data]);
  useEffect(() => {
    const timer = setTimeout(() => {
      notify('');
    }, 4200);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);
  if (!ready)
    return (
      <div className="startup">
        <Brand />
      </div>
    );
  if (delegated)
    return (
      <main className="op-desk">
        <section className="card pref-form">
          <header>
            <div>
              <h2>{delegated.panel.name}</h2>
              <p>{delegated.panel.role} · Super Admin</p>
            </div>
            <button
              className="btn"
              onClick={() => void control({ action: 'logout' }).finally(reset)}
            >
              Sign out
            </button>
          </header>
          <fieldset>
            {delegated.panel.role === 'Support executive' && <CountryInbox />}
            <OperatorTools tab="desk" initial={delegated} />
          </fieldset>
        </section>
      </main>
    );
  if (!data)
    return (
      <>
        <Auth
          signIn={signIn}
          rehearsal={rehearsal}
          done={async () => {
            await refresh();
          }}
        />
        {error && <div className="toast">{error}</div>}
      </>
    );
  const list = data.businesses;
  const home = section === 'Overview',
    payments = section === 'Payments',
    plans = section === 'Plans & pricing';
  const soon = list.filter((b) => expiry(b, businessToday(data, b.edition), rule.reminderDays));
  const summary = data.summary;
  const renewals = summary?.expiring ?? soon.length;
  const security = section === 'Security',
    usage = section === 'Usage & storage';
  const eventsPage = section === 'Activity' || section === 'Support';
  const count = eventsPage || section === 'Email Centre' ? summary?.events : summary?.matched;
  const pages = Math.max(1, Math.ceil((count ?? 0) / 20));
  const navigate = (name: string, f?: string) => {
    const match = sections.find((x) => x === name);
    if (match) go(match, f);
  };
  const load = async (id: string) => {
    try {
      return (
        await control<Overview>({
          action: 'overview',
          query: { page: 1, filter: 'All', search: '', view: 'directory', target: id },
        })
      ).businesses[0];
    } catch (e) {
      setError(problem(e));
      return undefined;
    }
  };
  const stats = [
    {
      title: 'Total businesses',
      count: summary?.total ?? list.length,
      icon: Building2,
      tab: 'Businesses' as const,
      f: 'All',
      note:
        String(summary?.trial ?? list.filter((b) => b.status === 'Trial').length) +
        ' on trial · ' +
        String(summary?.suspended ?? list.filter((b) => b.suspended).length) +
        ' suspended',
    },
    {
      title: 'Active subscriptions',
      count: summary?.active ?? list.filter((b) => b.status === 'Active').length,
      icon: CheckCircle2,
      tab: 'Subscriptions' as const,
      f: 'Active',
      note: 'Excluding trials',
    },
    {
      title: 'Monthly recurring revenue',
      count: money(data.monthlyRevenue),
      icon: ChartNoAxesCombined,
      tab: 'Payments' as const,
      f: 'All',
      note: 'Monthly equivalent',
    },
    {
      title: 'Renewals due',
      count: renewals,
      icon: Clock3,
      tab: 'Subscriptions' as const,
      f: 'Expiring',
      note: 'Next ' + String(rule.reminderDays) + ' days',
    },
  ];
  const filtered = summary
    ? [...list]
    : list.filter(
        (b) =>
          (filter === 'All' ||
            (filter === 'Expiring'
              ? expiry(b, businessToday(data, b.edition), rule.reminderDays)
              : filter === 'Unpaid'
                ? money(b.due) !== 'RM 0.00'
                : b.status === filter)) &&
          [b.name, b.code, b.email, b.owner, b.plan]
            .join(' ')
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      );
  if (section === 'Subscriptions') filtered.sort((a, b) => a.end.localeCompare(b.end));
  const detail = (b: Subscriber) => {
    open({ mode: 'detail', business: b });
  };
  return (
    <div className={'frame ' + (menu ? 'opened' : '')}>
      <aside>
        <Brand name={prefs.general.name} logo={prefs.general.logo} />
        <button
          aria-label="Close menu"
          className="mobile icon"
          onClick={() => {
            toggle(false);
          }}
        >
          <X />
        </button>
        <small>WORKSPACE</small>
        <nav>
          {sections.map((tab, i) => {
            if (privateStaging && ['Admin Management', 'Email Centre', 'Settings'].includes(tab))
              return null;
            const Icon = icons[i] ?? LayoutGrid;
            return (
              <button
                key={tab}
                className={tab === section ? 'current' : ''}
                onClick={() => {
                  go(tab);
                }}
              >
                <Icon />
                {tab}
                {tab === 'Subscriptions' && renewals > 0 && <b>{renewals}</b>}
                {tab === 'Support' && !!summary?.openTickets && <b>{summary.openTickets}</b>}
              </button>
            );
          })}
        </nav>
        <div className="sidefoot">
          <div className="avatar">SA</div>
          <div>
            Super Admin<small>Platform owner</small>
          </div>
          <button
            className="icon"
            title="Sign out"
            aria-label="Sign out"
            onClick={() => {
              if (guard.current && !confirm('Discard unsaved settings and sign out?')) return;
              void control({ action: 'logout' })
                .then(reset)
                .catch((e: unknown) => {
                  setError(problem(e));
                });
            }}
          >
            <LogOut />
          </button>
        </div>
      </aside>
      <div className="body">
        <div className="bar">
          <button
            className="mobile icon"
            onClick={() => {
              toggle(true);
            }}
            aria-label="Open menu"
          >
            <Menu />
          </button>
          <span className="crumb">
            Platform <ChevronRight />
          </span>
          <strong>{section}</strong>
          <div className="right">
            <span>
              <Globe2 />
              {privateStaging
                ? 'Private staging · MY · Delivery off'
                : data.rehearsal
                  ? 'Local rehearsal · MY + BD'
                  : data.testUntil
                    ? 'Local test · Ends ' + day(data.testUntil)
                    : data.delivery?.mode === 'supabase'
                      ? 'Local app · Live Supabase'
                      : data.delivery?.mode === 'resend'
                        ? 'Hosted · Email invitations'
                        : data.delivery?.mode === 'pending'
                          ? 'Hosted · Email setup pending'
                          : 'Malaysia · MYR'}
            </span>
            <button
              className="icon"
              title="Refresh"
              aria-label="Refresh"
              onClick={() =>
                void refresh().catch((e: unknown) => {
                  setError(problem(e));
                })
              }
            >
              <RefreshCw className={busy ? 'spin' : ''} />
            </button>
            <button
              className="icon bell"
              title="Notifications"
              aria-label="Notifications"
              onClick={() => {
                ring(true);
              }}
            >
              <Bell />
              {((ownerDesktop && (checks === null || !!checks?.health || !!checks?.backups)) ||
                (alerts.renewals && renewals > 0) ||
                (alerts.capacity && capacityCount > 0) ||
                (alerts.mailIssues && issueCount > 0) ||
                (alerts.unpaid && !!summary?.unpaid) ||
                (alerts.newBusinesses && !!summary?.todayCount) ||
                (alerts.support && !!summary?.openTickets)) && <i />}
            </button>
          </div>
        </div>
        {bell && (
          <Alerts
            data={data}
            checks={checks}
            go={navigate}
            close={() => {
              ring(false);
            }}
          />
        )}
        {statement && (
          <Statement
            business={statement}
            prefs={prefs}
            close={() => {
              printFor(undefined);
            }}
          />
        )}
        <main className="content">
          <header className="pagehead">
            <div>
              <h1>{home ? 'Platform overview' : section}</h1>
              <p>
                {home
                  ? day(data.today) +
                    ' · Kuala Lumpur' +
                    (data.rehearsal && data.dhakaToday
                      ? '  /  ' + day(data.dhakaToday, 'BD') + ' · Dhaka'
                      : '')
                  : section === 'Businesses'
                    ? privateStaging
                      ? 'Manage synthetic agency profiles.'
                      : 'Manage agency profiles and administrator invitations.'
                    : payments
                      ? 'Manual collections in Malaysian ringgit.'
                      : plans
                        ? 'Set default prices and limits for new subscriptions.'
                        : data.rehearsal && security
                          ? 'Manage local administrator invitations. Email recovery is off.'
                          : (subtitles[section] ??
                            'Manage plans, renewal dates and workspace access.')}
              </p>
            </div>
            {((section === 'Businesses' && !privateStaging) || plans) && (
              <button
                className="btn primary"
                onClick={() => {
                  open({ mode: plans ? 'plan' : 'create' });
                }}
              >
                <Plus />
                {plans ? 'Create plan' : 'Create business'}
              </button>
            )}
          </header>
          {error && <div role="alert">{error}</div>}
          {section === 'Email Centre' && data.delivery?.mode === 'resend' && <StagingActivity />}
          {section === 'Email Centre' &&
            (displayed.current !== browseKey ? (
              !error && <p role="status">Checking email activity…</p>
            ) : (
              <section className="card list">
                <header>
                  <h3>Invitations and password recovery</h3>
                  <span className="tag">
                    {
                      {
                        local: 'Local only',
                        pending: 'Sender pending',
                        resend: 'Resend',
                        supabase: 'Supabase Auth',
                      }[data.delivery?.mode ?? 'pending']
                    }
                  </span>
                </header>
                <div className="history">
                  <div>
                    <b>{data.summary?.mailIssues ?? 0} businesses with delivery issues</b>
                    <p>
                      {data.delivery?.mode === 'local'
                        ? 'Setup links stay in this installation. No external email is sent.'
                        : 'Provider acceptance confirms submission. Check delivery before resending an invitation.'}
                    </p>
                  </div>
                  <button
                    className="btn"
                    onClick={() => {
                      go('Security', 'Mail issues');
                    }}
                  >
                    Review issues
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      go('Admin Management');
                    }}
                  >
                    Admin Management
                  </button>
                </div>
                {data.events
                  .filter((e) => /^(invite|reset)(Accepted|Failed|Unknown)?$/.test(e.action))
                  .map((e) => (
                    <div key={e.id} className="history">
                      <b>{e.label}</b>
                      <span className="tag">{labels[e.action] ?? e.action}</span>
                      <small>
                        {new Date(e.at).toLocaleString('en-GB', { timeZone: prefs.general.zone })}
                      </small>
                    </div>
                  ))}
                {!data.events.some((e) =>
                  /^(invite|reset)(Accepted|Failed|Unknown)?$/.test(e.action),
                ) && <div className="empty">No invitation or recovery activity on this page.</div>}
              </section>
            ))}
          {section === 'Admin Management' && <AdminManagement enabled={ownerDesktop} />}
          {section === 'Settings' && (
            <Settings
              data={data}
              jump={jump}
              refresh={refreshOwner}
              guard={guard}
              notify={notify}
              go={navigate}
            />
          )}
          <Extra data={data} section={section} go={navigate} open={open} />{' '}
          {home && (
            <>
              <div className="metrics">
                {stats.map((s) => (
                  <button
                    key={s.title}
                    className="card"
                    onClick={() => {
                      go(s.tab, s.f);
                    }}
                  >
                    <div>
                      <span>
                        <s.icon />
                      </span>
                      {s.title}
                      <ArrowUpRight />
                    </div>
                    <strong>{s.count}</strong>
                    <small>{s.note}</small>
                  </button>
                ))}
              </div>
              {ownerDesktop && summary && (
                <OwnerAssistant summary={summary} refresh={refreshOwner} />
              )}
              <Attention data={data} go={navigate} /> <Charts data={data} />
            </>
          )}
          {payments && (
            <div className="metrics billing">
              <div className="card">
                All payments received<strong>{money(data.collected)}</strong>
              </div>
              <button
                className="card"
                onClick={() => {
                  setPage(1);
                  setFilter('Unpaid');
                }}
              >
                Outstanding balances<strong>{money(data.outstanding)}</strong>
              </button>
            </div>
          )}
          {plans ? (
            <div className="plans">
              {data.plans
                .filter((p) => !isAgencyCustomPlan(p.name))
                .map((p) => (
                  <article className="card" key={p.name}>
                    <Layers3 />
                    <h2>{p.name}</h2>
                    <h3>
                      {money(p.monthly)} <small>/ month</small>
                    </h3>
                    <p>{money(p.yearly)} / year</p>
                    <hr />
                    <p>
                      <Users /> {p.seats} staff
                    </p>
                    <p>
                      <GitBranch /> {p.branches} {p.branches === 1 ? 'branch' : 'branches'}
                    </p>
                    <p>
                      <HardDrive />
                      {fileLimitLabel(p.storageMiB)}
                    </p>
                    <button
                      className="btn"
                      onClick={() => {
                        open({ mode: 'plan', plan: p });
                      }}
                    >
                      Edit {p.name}
                    </button>
                  </article>
                ))}
              <article className="card quote-plan" aria-labelledby="agency-custom-heading">
                <Layers3 aria-hidden="true" />
                <h2 id="agency-custom-heading">{agencyCustomPlan}</h2>
                <h3>Custom quote</h3>
                <p>Tell us how many branches, staff and how much file storage your agency needs.</p>
                <a
                  className="btn primary"
                  href={
                    prefs.general.supportEmail
                      ? customQuoteEmail.replace(
                          'info@serimechan.com',
                          encodeURIComponent(prefs.general.supportEmail).replace('%40', '@'),
                        )
                      : customQuoteEmail
                  }
                >
                  Contact sales <ArrowUpRight aria-hidden="true" />
                </a>
              </article>
            </div>
          ) : ![
              'Overview',
              'Businesses',
              'Payments',
              'Subscriptions',
              'Security',
              'Usage & storage',
            ].includes(section) ? null : (
            <section className="card list">
              <header>
                {home ? (
                  <>
                    <h3>Business directory</h3>
                    <button
                      className="link"
                      onClick={() => {
                        go('Businesses');
                      }}
                    >
                      View all <ArrowRight />
                    </button>
                  </>
                ) : (
                  <>
                    <div className="fieldIcon">
                      <Search />
                      <input
                        placeholder="Search businesses"
                        aria-label="Search businesses"
                        value={query}
                        maxLength={100}
                        onChange={(e) => {
                          setPage(1);
                          search(e.target.value);
                        }}
                      />
                    </div>
                    <select
                      value={filter}
                      onChange={(e) => {
                        setPage(1);
                        setFilter(e.target.value);
                      }}
                      aria-label="Filter businesses"
                    >
                      {[
                        'All',
                        'Active',
                        'Trial',
                        'Scheduled',
                        'Expiring',
                        'Expired',
                        'Suspended',
                        'Unpaid',
                        ...(section === 'Businesses' ? ['New today'] : []),
                        ...(security && !data.rehearsal ? ['Mail issues'] : []),
                        ...(security
                          ? data.rehearsal
                            ? ['Unlinked']
                            : ['Unlinked', 'Pending email']
                          : []),
                        ...(usage
                          ? summary?.alerts === undefined
                            ? ['Near capacity']
                            : ['Capacity alerts', 'Paused controls', 'Near capacity']
                          : []),
                      ].map((f) => (
                        <option key={f} value={f}>
                          {f === 'All'
                            ? 'All statuses'
                            : f === 'Near capacity'
                              ? 'File usage ≥ ' + String(alerts.warning) + '%'
                              : f}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </header>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      {[
                        'Business',
                        usage ? 'Staff' : security ? 'Administrator' : 'Plan',
                        usage ? 'Branches' : 'Status',
                        usage
                          ? 'BSP files'
                          : security
                            ? 'Identity'
                            : payments
                              ? 'Paid'
                              : 'End date',
                        usage
                          ? 'Capacity'
                          : security
                            ? data.rehearsal
                              ? 'Activation'
                              : 'Recovery'
                            : payments
                              ? 'Due'
                              : 'Price',
                        usage ? 'Actions' : '',
                      ].map((x) => (
                        <th key={x}>{x}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, home ? 5 : undefined).map((b) => (
                      <tr
                        key={b.id}
                        onClick={() => {
                          detail(b);
                        }}
                      >
                        <td>
                          <button
                            className="org"
                            onClick={(e) => {
                              e.stopPropagation();
                              detail(b);
                            }}
                          >
                            <span className="avatar">{b.name.slice(0, 2).toUpperCase()}</span>
                            <span>
                              {b.name}
                              <small>
                                {b.code} · {country(b.edition).name}
                                {data.rehearsal && ' · ' + country(b.edition).currency}
                              </small>
                            </span>
                          </button>
                        </td>
                        {usage ? (
                          <>
                            <td>
                              {b.usage?.staff ?? '—'} / {b.seats} <small>staff</small>
                            </td>
                            <td>
                              {b.usage?.branches ?? '—'} / {b.branches} <small>branches</small>
                            </td>
                            <td>
                              <Resource business={b} warning={alerts.warning} />
                            </td>
                            <td>
                              <CapacityStatus
                                business={b}
                                warning={alerts.warning}
                                critical={alerts.critical}
                              />
                            </td>
                          </>
                        ) : security ? (
                          <>
                            <td>
                              {b.owner}
                              <small>{b.email}</small>
                            </td>
                            <td>
                              <span className={'badge ' + b.status}>{b.status}</span>
                            </td>
                            <td>
                              {b.pendingEmail ? 'Pending email' : b.linked ? 'Linked' : 'Unlinked'}
                            </td>
                            <td>
                              {!privateStaging &&
                                !b.suspended &&
                                (b.linked ? (
                                  data.delivery?.mode === 'supabase' &&
                                  (prefs.email.recovery ? (
                                    <button
                                      className="link"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        open({ mode: 'reset', business: b });
                                      }}
                                    >
                                      Send reset
                                    </button>
                                  ) : (
                                    <small>Recovery paused</small>
                                  ))
                                ) : (
                                  <button
                                    className="link"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      open({ mode: 'invite', business: b });
                                    }}
                                  >
                                    Invite admin
                                  </button>
                                ))}
                            </td>
                          </>
                        ) : (
                          <>
                            <td>
                              {b.plan}
                              <small>{b.cycle}</small>
                            </td>
                            <td>
                              <span className={'badge ' + b.status}>{b.status}</span>
                            </td>
                            <td>
                              {payments ? money(b.paid) : day(b.end)}
                              {!payments &&
                                b.status === 'Expired' &&
                                !b.trial &&
                                days(b.end, data.today) + (b.graceDays ?? 0) >= 0 && (
                                  <small>Within grace period</small>
                                )}
                              {!payments &&
                                expiry(b, businessToday(data, b.edition), rule.reminderDays) && (
                                  <small className="gold">
                                    {days(b.end, businessToday(data, b.edition))} days left
                                  </small>
                                )}
                            </td>
                            <td>{money(payments ? b.due : b.price)}</td>
                          </>
                        )}
                        <td>
                          {usage ? (
                            <>
                              <button
                                className="link"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  open({
                                    mode: b.usage?.staffPaused === undefined ? 'terms' : 'capacity',
                                    business: b,
                                  });
                                }}
                              >
                                {b.usage?.staffPaused === undefined
                                  ? 'Edit limits'
                                  : 'Manage capacity'}
                              </button>
                              {b.usage?.staffPaused !== undefined && (
                                <>
                                  <button
                                    className="history-link"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      open({ mode: 'capacityStaff', business: b });
                                    }}
                                  >
                                    <Users />
                                    Staff access
                                  </button>
                                  <button
                                    className="history-link"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      open({ mode: 'capacityHistory', business: b });
                                    }}
                                  >
                                    <History />
                                    Change history
                                  </button>
                                </>
                              )}
                            </>
                          ) : payments && !b.trial ? (
                            <div className="billing-links">
                              <button
                                className="link"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  printFor(b);
                                }}
                              >
                                View statement
                              </button>
                              {!privateStaging && money(b.due) !== 'RM 0.00' && (
                                <button
                                  className="link"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    open({ mode: 'payment', business: b });
                                  }}
                                >
                                  Record payment
                                </button>
                              )}
                            </div>
                          ) : section === 'Subscriptions' ? (
                            <button
                              className="link"
                              onClick={(e) => {
                                e.stopPropagation();
                                open({ mode: 'terms', business: b });
                              }}
                            >
                              Manage
                            </button>
                          ) : (
                            <ChevronRight />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!filtered.length && (
                <div className="empty">
                  <Building2 />
                  <b>
                    {summary?.total || list.length ? 'No matching businesses' : 'No businesses yet'}
                  </b>
                  {usage && !summary?.total && !list.length && (
                    <small>
                      Once you add a business, you can manage its limits, pause access and review
                      changes here.
                    </small>
                  )}
                  {(section !== 'Businesses' || query || filter !== 'All') && (
                    <button
                      className="link"
                      onClick={() => {
                        if (query || filter !== 'All' || page > 1) go(section);
                        else go('Businesses');
                      }}
                    >
                      {query || filter !== 'All' || page > 1 ? 'Clear filters' : 'View businesses'}{' '}
                      <ArrowRight />
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          {section === 'Support' && ownerDesktop && <CountryInbox />}
          {(eventsPage || payments || security) && (
            <section className="card list">
              <header>
                <h3>
                  {payments
                    ? 'Recent payment history'
                    : security
                      ? 'Recent security activity'
                      : section === 'Support'
                        ? 'Tickets & announcements'
                        : 'Activity log'}
                </h3>
              </header>
              {data.events
                .filter((e) => !payments || e.action === 'payment')
                .map((e) => (
                  <div className="history" key={e.id}>
                    <b>{e.label}</b>
                    {section === 'Support' && <SupportRow event={e} open={open} load={load} />}
                    {labels[e.action]} ·{' '}
                    {data.delivery?.mode !== 'local' && e.action === 'invite'
                      ? 'Issued an activation link'
                      : e.detail}
                    <small>
                      {e.actor ? e.actor + ' · ' : ''}{' '}
                      {new Date(e.at).toLocaleString('en-GB', { timeZone: prefs.general.zone })}
                    </small>
                  </div>
                ))}
              {!data.events.some((e) => !payments || e.action === 'payment') && (
                <div className="empty">
                  {section === 'Support'
                    ? 'No support requests or announcements'
                    : 'No activity yet'}
                </div>
              )}
            </section>
          )}
          {!home &&
            [
              'Businesses',
              'Payments',
              'Subscriptions',
              'Security',
              'Usage & storage',
              'Activity',
              'Email Centre',
              'Support',
            ].includes(section) &&
            (pages > 1 || page > 1) && (
              <div className="pager">
                <button
                  className="btn"
                  disabled={busy || page <= 1}
                  onClick={() => {
                    setPage(page - 1);
                  }}
                >
                  Previous
                </button>
                <span>
                  Page {page} of {pages} · {count} results
                </span>
                <button
                  className="btn"
                  disabled={busy || page >= pages}
                  onClick={() => {
                    setPage(page + 1);
                  }}
                >
                  Next
                </button>
              </div>
            )}
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
      {edit && (
        <Editor
          key={edit.mode}
          state={edit}
          data={data}
          refresh={refreshOwner}
          open={open}
          close={() => {
            open(undefined);
          }}
          notify={notify}
        />
      )}
    </div>
  );
}
