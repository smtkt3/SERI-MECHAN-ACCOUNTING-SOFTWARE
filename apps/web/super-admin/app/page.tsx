'use client';
import { useState, useEffect, useRef } from 'react';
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
} from 'lucide-react';
import type { SubscriptionOverview, Subscriber } from '@erp/contracts';
type Overview = SubscriptionOverview & { testUntil?: string };
import { Auth, Brand } from './auth';
import { Editor, type EditorState } from './editor';
import { money, day, expiry, labels, days } from './utils';
import { control, problem } from './control';

const sections = [
  'Overview',
  'Businesses',
  'Subscriptions',
  'Plans & pricing',
  'Payments',
  'Activity',
] as const;
const icons = [LayoutGrid, Building2, CalendarDays, Layers3, Wallet, History];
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
      count: data.businesses.filter((b) => b.created.slice(0, 7) === d.toISOString().slice(0, 7))
        .length,
    };
  });
  const max = Math.max(4, ...grid.map((c) => c.count));
  let offset = 0;
  const total = data.businesses.length;
  const counts = data.plans.map((p, i) => ({
    name: p.name,
    color: colors[i % colors.length] ?? '#099880',
    count: data.businesses.filter((b) => b.plan === p.name).length,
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
          <span className="tag">Malaysia</span>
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
  const [signIn, setSignIn] = useState<string>();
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
  function go(tab: Section, f = 'All') {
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
      const d = await control<Overview | { signedOut: true; signIn: string }>({
        action: 'overview',
      });
      if ('signedOut' in d) {
        setSignIn(d.signIn);
        reset();
        throw Error('Sign in to continue.');
      }
      if (token === revision.current) {
        setData(d);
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
  function reset() {
    revision.current++;
    setBusy(false);
    setData(undefined);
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
  if (!data)
    return (
      <>
        <Auth
          signIn={signIn}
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
  const soon = list.filter((b) => expiry(b, data.today));
  const stats = [
    {
      title: 'Total businesses',
      count: list.length,
      icon: Building2,
      tab: 'Businesses' as const,
      f: 'All',
      note:
        String(list.filter((b) => b.status === 'Trial').length) +
        ' on trial · ' +
        String(list.filter((b) => b.suspended).length) +
        ' suspended',
    },
    {
      title: 'Active subscriptions',
      count: list.filter((b) => b.status === 'Active').length,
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
      count: soon.length,
      icon: Clock3,
      tab: 'Subscriptions' as const,
      f: 'Expiring',
      note: 'Next 30 days',
    },
  ];
  const filtered = list.filter(
    (b) =>
      (filter === 'All' ||
        (filter === 'Expiring'
          ? expiry(b, data.today)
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
        <Brand />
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
                {tab === 'Subscriptions' && soon.length > 0 && <b>{soon.length}</b>}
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
              {data.testUntil
                ? 'Local test · Ends ' + day(data.testUntil)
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
              title="Renewals due"
              aria-label="Renewals due"
              onClick={() => {
                go('Subscriptions', 'Expiring');
              }}
            >
              <Bell />
              {soon.length > 0 && <i />}
            </button>
          </div>
        </div>
        <main className="content">
          <header className="pagehead">
            <div>
              <h1>{home ? 'Platform overview' : section}</h1>
              <p>
                {home
                  ? day(data.today) + '  ·  Kuala Lumpur'
                  : section === 'Businesses'
                    ? 'Manage agency profiles and administrator invitations.'
                    : payments
                      ? 'Manual collections in Malaysian ringgit.'
                      : plans
                        ? 'Set default prices and limits for new subscriptions.'
                        : section === 'Activity'
                          ? 'Latest 500 administrative changes in Malaysia time.'
                          : 'Manage plans, renewal dates and workspace access.'}
              </p>
            </div>
            {section !== 'Activity' && (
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
              <Charts data={data} />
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
                  setFilter('Unpaid');
                }}
              >
                Outstanding balances<strong>{money(data.outstanding)}</strong>
              </button>
            </div>
          )}
          {plans ? (
            <div className="plans">
              {data.plans.map((p) => (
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
            </div>
          ) : section === 'Activity' ? null : (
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
                        onChange={(e) => {
                          search(e.target.value);
                        }}
                      />
                    </div>
                    <select
                      value={filter}
                      onChange={(e) => {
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
                      ].map((f) => (
                        <option key={f} value={f}>
                          {f === 'All' ? 'All statuses' : f}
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
                        'Plan',
                        'Status',
                        payments ? 'Paid' : 'End date',
                        payments ? 'Due' : 'Price',
                        '',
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
                            onClick={() => {
                              detail(b);
                            }}
                          >
                            <span className="avatar">{b.name.slice(0, 2).toUpperCase()}</span>
                            <span>
                              {b.name}
                              <small>{b.code}</small>
                            </span>
                          </button>
                        </td>
                        <td>
                          {b.plan}
                          <small>{b.cycle}</small>
                        </td>
                        <td>
                          <span className={'badge ' + b.status}>{b.status}</span>
                        </td>
                        <td>
                          {payments ? money(b.paid) : day(b.end)}
                          {!payments && expiry(b, data.today) && (
                            <small className="gold">{days(b.end, data.today)} days left</small>
                          )}
                        </td>
                        <td>{money(payments ? b.due : b.price)}</td>
                        <td>
                          {payments && !b.trial && money(b.due) !== 'RM 0.00' ? (
                            <button
                              className="link"
                              onClick={(e) => {
                                e.stopPropagation();
                                open({ mode: 'payment', business: b });
                              }}
                            >
                              Record payment
                            </button>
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
                  <b>{list.length ? 'No matching businesses' : 'No businesses yet'}</b>
                  <button
                    className="link"
                    onClick={() => {
                      if (list.length) go(section);
                      else open({ mode: 'create' });
                    }}
                  >
                    {list.length ? 'Clear filters' : 'Create your first business'} <ArrowRight />
                  </button>
                </div>
              )}
            </section>
          )}
          {(section === 'Activity' || payments) && (
            <section className="card list">
              <header>
                <h3>{payments ? 'Recent payment history' : 'Activity log'}</h3>
              </header>
              {data.events
                .filter((e) => !payments || e.action === 'payment')
                .map((e) => (
                  <div className="history" key={e.id}>
                    <b>{e.label}</b>
                    {labels[e.action]} ·{' '}
                    {data.delivery?.mode !== 'local' && e.action === 'invite'
                      ? 'Issued an activation link'
                      : e.detail}
                    <small>
                      {new Date(e.at).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })}
                    </small>
                  </div>
                ))}
              {!data.events.some((e) => !payments || e.action === 'payment') && (
                <div className="empty">No activity yet</div>
              )}
            </section>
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
          refresh={refresh}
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
