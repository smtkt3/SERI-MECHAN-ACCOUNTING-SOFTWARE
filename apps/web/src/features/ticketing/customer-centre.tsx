'use client';
import { TicketSourcing, useSourcingAccess, SourcingShortcut } from './ticket-sourcing';
import { useSearchParams } from 'next/navigation';
import { TransactionBadge } from '@/shared/transaction-badge';
import { useState, useRef, useMemo, type ReactNode } from 'react';
import { ArrowLeft, UserRound, FilePlus2, Phone, Pencil, Wallet } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  controlCommandSchema,
  type CustomerCentreData,
  type ControlResult,
  type TicketParty,
  type FlightRow,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay, visibleAmount } from '@/shared/format';
import { PageHeading, Panel, Failure } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { PrintRegister } from '@/features/master-entry/controls';
import { allowed } from '../business-controls/model';
import { Detail } from '../business-controls/controls';
import { PartyStatement } from '../reports/travel-statements';
import { canSettle } from '../receive-money/options';
import { safePhone } from './agent-model';
import { controlName } from './party-account';
import { useCredits, CreditActivity, CreditNotice } from './party-credits';
import { creditLink, positive } from './credit-impact';
import { useFlights } from './flown-statement';
import {
  byCustomer,
  customerSummary,
  age,
  matchesSearch,
  sum,
  positiveBalance,
  between,
} from './customer-model';
import './agent-centre.css';
import './customer-centre.css';

const path = 'business/controls/collections';
const directory = '/master-entry/customer';
export function useCustomerAccess() {
  const { caps, generation, scope } = useCompany();
  return (
    !scope.viewBranch &&
    allowed(caps, 'collections') &&
    caps.permissions.includes('travel.master.read') &&
    allowsSection(caps.sectionAccess, directory, 'view') &&
    (!isBangladesh || companyRecords(generation))
  );
}
export function useCustomerSales() {
  const { timezone } = useCompany();
  const today = localDay(timezone);
  const { q } = useFlights(today);
  const index = useMemo(() => byCustomer(q.data?.rows ?? []), [q.data]);
  return { index, q, today };
}
const linkFor = (base: string, p: { id: string; code: string }) =>
  base + directory + '?customer=' + p.id + '&search=' + encodeURIComponent(p.code);
function Metrics({ values }: { values: [string, string][] }) {
  return (
    <div className="agent-metrics customer-metrics">
      {values.map(([name, value]) => (
        <div key={name} data-late={name === 'Overdue' && value !== '—' && positiveBalance(value)}>
          <small>{name}</small>
          <strong>
            {value === '—' ? value : name === 'Customers' ? value : visibleAmount(value)}
          </strong>
        </div>
      ))}
    </div>
  );
}
function Grid({
  cols,
  rows,
  empty = 'No matching entries.',
}: {
  cols: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  const [page, turn] = useState(0);
  const offset = Math.min(page, Math.max(0, Math.ceil(rows.length / 40) - 1)) * 40;
  return (
    <>
      <div className="table-region" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th className={c.startsWith('#') ? 'amount' : ''} key={c}>
                  {c.replace(/^#/, '')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(offset, offset + 40).map((r, i) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={cols[j]} className={cols[j]?.startsWith('#') ? 'amount' : ''}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div className="panel-body muted">{empty}</div>}
      {rows.length > 40 && (
        <div className="agent-body actions">
          <Button
            variant="outline"
            disabled={!offset}
            onClick={() => {
              turn(offset / 40 - 1);
            }}
          >
            Previous
          </Button>
          {offset + 1}–{offset + 40 > rows.length ? rows.length : offset + 40} of {rows.length}
          <Button
            variant="outline"
            disabled={offset + 40 >= rows.length}
            onClick={() => {
              turn(offset / 40 + 1);
            }}
          >
            Next
          </Button>
        </div>
      )}
    </>
  );
}
const filters = [
  'All customers',
  'Outstanding',
  'Overdue',
  'Due today',
  'Travelling within 7 days · unpaid',
  'Flown · unpaid',
  'Credit available',
  'Repeat customers',
  'No booking in 90 days',
  'Inactive',
];
export function CustomerDirectory({ base, initial }: { base: string; initial: string }) {
  const { caps, company } = useCompany();
  const [search, find] = useState(initial);
  const [filter, choose] = useState('');
  const { index, q, today } = useCustomerSales();
  const query = useCompanyQuery<CustomerCentreData>(path, { customer: 'directory' });
  const credits = useCredits();
  const data = query.data;
  const balances = !credits.isError && credits.data?.canManage ? credits.data.balances : undefined;
  const customers = useMemo(() => {
    const creditsById = new Map<string, string>();
    for (const b of balances ?? [])
      creditsById.set(b.partyId, sum([creditsById.get(b.partyId) ?? '0', b.available]));
    return (data?.contacts ?? []).map((p) => ({
      p,
      credit: creditsById.get(p.id) ?? '0',
      ...customerSummary(index.get(p.id) ?? [], today),
    }));
  }, [data, index, today, balances]);
  const entries = customers.filter(
    (x) =>
      matchesSearch(search, x.p, x.tickets) &&
      (!filter ||
        [
          true,
          positiveBalance(x.outstanding),
          positiveBalance(x.overdue),
          x.today,
          x.soon,
          x.flown,
          positiveBalance(x.credit),
          x.bookings > 1,
          x.inactive,
          !x.p.active,
        ][filters.indexOf(filter)]),
  );
  if (query.error || q.error)
    return (
      <Failure
        error={query.error ?? q.error}
        retry={() => {
          void query.refetch();
          void q.refetch();
        }}
      />
    );
  if (!data || !q.data) return <p role="status">Loading customer balances…</p>;
  return (
    <div className="agent-centre stack">
      <section className="agent-card">
        <Metrics
          values={[
            ['Customers', String(entries.length)],
            ['Ticket sales', sum(entries.map((x) => x.sales))],
            ['Outstanding', sum(entries.map((x) => x.outstanding))],
            ['Overdue', sum(entries.map((x) => x.overdue))],
            ['Available credit', balances ? sum(entries.map((x) => x.credit)) : '—'],
          ]}
        />
      </section>
      <Panel
        title={'Walk-in customers · ' + company.baseCurrency}
        aside={
          allowsSection(caps.sectionAccess, directory, 'print') ? <PrintRegister /> : undefined
        }
      >
        <div className="customer-search">
          <label>
            Find customers
            <input
              type="search"
              placeholder="Name, phone, passenger, receipt, PNR or ticket"
              value={search}
              onChange={(e) => {
                find(e.target.value);
              }}
            />
          </label>
          <label>
            Filter customers
            <select
              value={filter}
              onChange={(e) => {
                choose(e.target.value);
              }}
            >
              {filters.map((f, i) => (
                <option key={f} value={i ? f : ''}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Grid
          key={filter + search}
          cols={[
            'Customer',
            'Phone',
            '#Tickets',
            'Last booking',
            '#Ticket sales',
            '#Outstanding',
            '#Overdue',
            '#Credit',
            'Status',
            'Actions',
          ]}
          rows={entries.map((x) => {
            const { p } = x;
            const href = linkFor(base, p);
            const tel = safePhone(p.phone);
            const state = !p.active
              ? 'Inactive'
              : positiveBalance(x.overdue)
                ? 'Overdue'
                : positiveBalance(x.outstanding)
                  ? 'Outstanding'
                  : x.bookings > 1
                    ? 'Repeat'
                    : 'Active';
            return [
              <WorkspaceLink className="text-link" href={href}>
                {p.name}
              </WorkspaceLink>,
              tel ? (
                <a href={tel} className="text-link">
                  {p.phone}
                </a>
              ) : (
                p.phone || '—'
              ),
              x.tickets.length,
              x.last ? accountingDay(x.last) : '—',
              exact(x.sales),
              exact(x.outstanding),
              exact(x.overdue),
              balances ? exact(x.credit) : '—',
              <span className="agent-state" data-state={state}>
                {state}
              </span>,
              <div className="actions">
                <WorkspaceLink className="text-link" href={href}>
                  Manage
                </WorkspaceLink>
                {positiveBalance(x.outstanding) && (
                  <WorkspaceLink href={href + '&section=follow'} className="text-link">
                    Follow up
                  </WorkspaceLink>
                )}
              </div>,
            ];
          })}
          empty="No walk-in customers match this view."
        />
      </Panel>
    </div>
  );
}
const tabs = {
  overview: 'Overview',
  tickets: 'Tickets',
  sourcing: 'Ticket Sourcing',
  payments: 'Payments',
  due: 'Outstanding',
  credits: 'Credits & Advances',
  changes: 'Ancillaries & Reissues',
  refunds: 'Refunds',
  statement: 'Statement',
  follow: 'Follow-ups',
  history: 'Activity History',
};
type Tab = keyof typeof tabs;
function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="agent-body">
      {items.map(([name, value]) => (
        <div className="agent-kv" key={name}>
          <span>{name}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}
export function CustomerCentre({
  base,
  party: p,
  synthetic,
  edit,
  follow,
}: {
  base: string;
  party: TicketParty;
  synthetic: boolean;
  edit?: (() => void) | undefined;
  follow: boolean;
}) {
  const { company, caps, generation, scope, refreshAfterChange } = useCompany();
  const canSource = useSourcingAccess();
  const sourceTab = useSearchParams().get('section') === 'sourcing' && canSource;
  const [tab, go] = useState<Tab>(sourceTab ? 'sourcing' : follow ? 'follow' : 'overview');
  const [filter, choose] = useState('');
  const [selected, pick] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState('');
  const [error, fail] = useState<unknown>();
  const pending = useRef(false);
  const { index, q, today } = useCustomerSales();
  const query = useCompanyQuery<CustomerCentreData>(path, { customer: p.id });
  const credits = useCredits();
  const money = !credits.error && credits.data?.canManage ? credits.data : undefined;
  const tasks = useCompanyQuery<ControlResult>(path, {}, tab === 'follow' || tab === 'due');
  const register = tasks.data?.area === 'collections' && !tasks.error ? tasks.data : undefined;
  const dues = register?.rows.filter((r) => r.party === p.id) ?? [];
  const focus = dues.find((r) => r.id === selected) ?? dues[0];
  const balances = money?.balances.filter((b) => b.partyId === p.id) ?? [];
  const { data } = query;
  const collect = canSettle(caps.permissions, caps.sectionAccess, false);
  const create =
    p.active &&
    caps.permissions.includes('travel.ticketing.draft') &&
    caps.permissions.includes('travel.ticketing.cost') &&
    allowsSection(caps.sectionAccess, '/ticketing', 'create');
  const customerQuery = 'customerId=' + p.id + '&customerCode=' + encodeURIComponent(p.code);
  const receive = base + '/ticketing/new-receipt?receive=direct&' + customerQuery;
  const phone = safePhone(p.phone);
  const digits = phone?.slice(4).replace(/^\+/, '');
  const international = digits?.startsWith('0')
    ? (isBangladesh ? '880' : '60') + digits.slice(1)
    : digits;
  async function save(input: unknown) {
    if (pending.current) return;
    const parsed = controlCommandSchema.safeParse(input);
    if (!parsed.success) {
      notify('Check the amount and date. Check your follow-up details.');
      return;
    }
    pending.current = true;
    setBusy(true);
    notify('');
    fail(undefined);
    try {
      await erp(generation, path, scope, {}, { method: 'POST', body: parsed.data });
      await refreshAfterChange(path);
      notify('Saved');
    } catch (e) {
      fail(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const back = (
    <WorkspaceLink className="text-link agent-back" href={base + directory}>
      <ArrowLeft size={14} />
      All customers
    </WorkspaceLink>
  );
  if (query.error || q.error)
    return (
      <>
        {back}
        <Failure
          error={query.error ?? q.error}
          retry={() => {
            void query.refetch();
            void q.refetch();
          }}
        />
      </>
    );
  if (data?.customer !== p.id || !q.data)
    return (
      <>
        {back}
        <p role="status">Loading customer activity…</p>
      </>
    );
  const stats = customerSummary(index.get(p.id) ?? [], today);
  const sale = (id: string, ref: string) => (
    <WorkspaceLink className="text-link" href={base + '/ticketing/' + id}>
      {ref}
    </WorkspaceLink>
  );
  const state = (r: FlightRow) =>
    r.status === 'review'
      ? 'Awaiting verification'
      : r.status === 'floating'
        ? 'Upcoming'
        : r.status;
  const tickets = stats.tickets.filter((r) => !filter || r.status === filter);
  const dueRows = stats.open.filter(
    (r) =>
      !filter ||
      age(r.due, today) === filter ||
      (filter === 'Flown' && r.status === 'flown') ||
      (filter === 'Travel within 7 days' &&
        r.status === 'floating' &&
        between(today, r.travel) <= 7 &&
        r.travel >= today),
  );
  const posted = data.refunds.filter((r) => r.status === 'posted');
  const filterBy = (values: string[]) => (
    <select
      value={filter}
      aria-label="Filter records"
      onChange={(e) => {
        choose(e.target.value);
      }}
    >
      <option value="">All</option>
      {values.map((v) => (
        <option key={v}>{v}</option>
      ))}
    </select>
  );
  const date = (d?: string) => (d ? accountingDay(d) : '—');
  const lastPaid = data.payments[0]?.day;
  const openCount = new Set(stats.open.map((r) => r.sale)).size;
  const paidLate = new Set(
    data.payments.flatMap((v) =>
      v.allocations
        .filter((x) =>
          stats.tickets.some((r) => r.sale === x.id && r.due < v.day && positiveBalance(x.amount)),
        )
        .map((x) => x.id),
    ),
  ).size;
  const preferred =
    stats.bookings > 1 ? 'Repeat customer' : stats.bookings ? 'One booking' : 'New customer';
  return (
    <div className="agent-centre stack">
      {back}
      <PageHeading
        title={p.name}
        subtitle={'Walk-in customer · ' + company.legalName + ' · ' + company.baseCurrency}
        icon={<UserRound size={22} />}
        actions={
          <>
            {edit && (
              <Button variant="outline" onClick={edit}>
                <Pencil size={14} />
                Edit Customer
              </Button>
            )}
            {create && (
              <Button asChild variant="outline">
                <WorkspaceLink href={base + '/ticketing/new-sale?' + customerQuery}>
                  <FilePlus2 size={15} />
                  New Receipt
                </WorkspaceLink>
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                go('statement');
              }}
            >
              Statement
            </Button>
            {collect && (
              <Button asChild>
                <WorkspaceLink href={receive}>
                  <Wallet size={15} />
                  Receive Voucher
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      <section className="agent-card">
        <div className="agent-profile">
          <span className="agent-state">{p.active ? preferred : 'Inactive'}</span>
          {phone && (
            <a href={phone} className="text-link">
              <Phone size={14} />
              {p.phone}
            </a>
          )}
          {international && (
            <a
              className="text-link"
              href={'https://wa.me/' + international}
              target="_blank"
              rel="noopener noreferrer"
            >
              WhatsApp
            </a>
          )}
          <span>{controlName(p.control)}</span>
          <span>
            Last booking <b>{date(stats.last)}</b>
          </span>
          {stats.inactive && <span>No booking in 90 days</span>}
        </div>
        <Metrics
          values={[
            ['Ticket sales', stats.sales],
            ['Gross received', sum(data.payments.map((v) => v.amount))],
            ['Outstanding', stats.outstanding],
            ['Overdue', stats.overdue],
            ['Available credit', money ? sum(balances.map((b) => b.available)) : '—'],
            ['Refunds pending payout', sum(posted.map((r) => r.pending ?? '0'))],
          ]}
        />
      </section>
      <nav className="agent-tabs" aria-label="Customer sections">
        {(Object.keys(tabs) as Tab[])
          .filter((x) => (x === 'sourcing' ? canSource : x !== 'credits' || !!money))
          .map((x) => (
            <button
              key={x}
              type="button"
              aria-current={tab === x ? 'page' : undefined}
              disabled={busy}
              onClick={() => {
                go(x);
                choose('');
                notify('');
                fail(undefined);
              }}
            >
              {tabs[x]}
            </button>
          ))}
      </nav>
      {error !== undefined && <Failure error={error} />}
      {message && <div role="status">{message}</div>}
      {tab === 'sourcing' && canSource && (
        <TicketSourcing buyer={p.id} name={p.name} kind="direct" base={base} />
      )}
      {tab === 'overview' && (
        <>
          {canSource && (
            <SourcingShortcut
              open={() => {
                go('sourcing');
              }}
            />
          )}
          <div className="agent-overview">
            <Panel
              title="Travel profile"
              aside={
                <WorkspaceLink
                  className="text-link"
                  href={base + '/flown-statement?party=' + p.id + '&asOf=' + today}
                >
                  Flown Statement
                </WorkspaceLink>
              }
            >
              <Facts
                items={[
                  [
                    'Bookings · tickets',
                    String(stats.bookings) + ' · ' + String(stats.tickets.length),
                  ],
                  ['Most booked route', stats.route],
                  ['Most booked airline', stats.airline],
                  ['Last travel date', date(stats.previous)],
                  [
                    'Next departure',
                    stats.next
                      ? sale(stats.next.sale, stats.next.sector + ' · ' + date(stats.next.travel))
                      : '—',
                  ],
                  ['Verified flown', stats.tickets.filter((t) => t.status === 'flown').length],
                ]}
              />
            </Panel>
            <Panel
              title="Payment history"
              aside={
                <Button
                  variant="ghost"
                  onClick={() => {
                    go('follow');
                  }}
                >
                  Follow up
                </Button>
              }
            >
              <Facts
                items={[
                  ['Last payment', date(lastPaid)],
                  ['Receipts with a late payment', paidLate],
                  ['Open receipts', openCount],
                  [
                    'Unpaid travel',
                    stats.flown
                      ? 'Flown · outstanding'
                      : stats.soon
                        ? 'Departure within 7 days'
                        : '—',
                  ],
                  ['Refund credits', exact(sum(posted.map((r) => r.credit)))],
                  ['Refunds paid', exact(sum(posted.map((r) => r.payout)))],
                  ...(data.profit !== null && caps.permissions.includes('travel.ticketing.cost')
                    ? [['Ticket profit', exact(data.profit)] as [string, string]]
                    : []),
                ]}
              />
            </Panel>
          </div>
          <Panel title="Recent activity">
            <Grid
              cols={['Date', 'Action', 'Reference', 'Staff', 'Reason']}
              rows={data.events
                .slice(0, 5)
                .map((x) => [
                  date(x.day),
                  <TransactionBadge key="kind" kind={x.kind} />,
                  x.doc ? sale(x.doc, x.ref) : '—',
                  x.actor,
                  x.reason || '—',
                ])}
            />
          </Panel>
        </>
      )}
      {tab === 'tickets' && (
        <Panel
          title="Tickets"
          aside={filterBy(['floating', 'flown', 'review', 'refunded', 'cancelled', 'no-show'])}
        >
          <Grid
            key={filter}
            cols={[
              'Receipt',
              'Passenger',
              'Ticket / PNR',
              'Route',
              'Travel date',
              'Flight',
              '#Sales',
              '#Outstanding',
              'Actions',
            ]}
            rows={tickets.map((r) => [
              sale(r.sale, r.number),
              r.passenger,
              <>
                {r.ticket}
                <small>{r.pnr}</small>
              </>,
              r.sector + ' · ' + r.airline,
              date(r.travel),
              state(r),
              exact(r.gross),
              exact(r.balance),
              sale(r.sale, 'Open receipt'),
            ])}
          />
        </Panel>
      )}
      {tab === 'payments' && (
        <Panel title="Receive Vouchers">
          <Grid
            cols={[
              'Date',
              'Voucher',
              'Method · account · reference',
              'Applied to receipts',
              '#Received',
              'Actions',
            ]}
            rows={data.payments.map((v) => [
              date(v.day),
              sale(v.id, v.ref),
              <>
                {v.methods.map((m, i) => (
                  <div key={i}>
                    {[m.method, m.account, m.reference].filter(Boolean).join(' · ')}{' '}
                    <b>{exact(m.amount)}</b>
                  </div>
                ))}
              </>,
              <>
                {v.allocations.map((x) => (
                  <div key={x.id}>
                    {sale(x.id, x.ref)} · {exact(x.amount)}
                  </div>
                ))}
              </>,
              exact(v.amount),
              sale(v.id, 'View & print'),
            ])}
          />
        </Panel>
      )}
      {tab === 'due' && (
        <Panel
          title="Outstanding by ticket"
          aside={filterBy([
            'Upcoming',
            'Due today',
            '1–7 days',
            '8–30 days',
            '31+ days',
            'Travel within 7 days',
            'Flown',
          ])}
        >
          <Grid
            key={filter}
            cols={[
              'Receipt',
              'Passenger',
              'Due date',
              'Age',
              'Travel date',
              'Flight',
              '#Due',
              'Actions',
            ]}
            rows={dueRows.map((r) => [
              sale(r.sale, r.number),
              r.passenger,
              date(r.due),
              age(r.due, today),
              date(r.travel),
              state(r),
              exact(r.balance),
              <div className="actions">
                {collect && (
                  <WorkspaceLink
                    className="text-link"
                    href={base + '/ticketing/' + r.sale + '?receive=1'}
                  >
                    Collect
                  </WorkspaceLink>
                )}
                <Button
                  variant="ghost"
                  onClick={() => {
                    pick(dues.find((x) => x.document === r.sale)?.id ?? '');
                    go('follow');
                  }}
                >
                  Follow up
                </Button>
              </div>,
            ])}
          />
        </Panel>
      )}
      {tab === 'changes' && (
        <Panel title="Ancillaries & Reissues">
          <Grid
            cols={['Date', 'Receipt', 'Type', 'Detail', '#Charge']}
            rows={data.changes.map((x) => [
              date(x.day),
              sale(x.doc, x.ref),
              <TransactionBadge key="kind" kind={x.kind} />,
              x.detail,
              exact(x.charge),
            ])}
          />
        </Panel>
      )}
      {tab === 'refunds' && (
        <Panel title="Refunds">
          <Grid
            cols={[
              'Date',
              'Receipt',
              'Reference',
              'Status',
              '#Penalty',
              '#Fee',
              '#Credit',
              '#Against due',
              '#Payout',
              '#Pending',
            ]}
            rows={data.refunds.map((x) => [
              date(x.day),
              sale(x.doc, x.ref),
              x.number,
              x.status,
              exact(x.penalty),
              exact(x.fee),
              exact(x.credit),
              exact(x.offset),
              exact(x.payout),
              exact(x.pending ?? '0'),
            ])}
          />
        </Panel>
      )}
      {tab === 'history' && (
        <Panel title="Activity History">
          <Grid
            cols={['Date', 'Action', 'Reference', 'Staff', 'Reason']}
            rows={data.events.map((x) => [
              date(x.day),
              <TransactionBadge key="kind" kind={x.kind} />,
              x.doc ? sale(x.doc, x.ref) : '—',
              x.actor,
              x.reason || '—',
            ])}
          />
        </Panel>
      )}
      {tab === 'follow' && tasks.error && <Failure error={tasks.error} />}
      {tab === 'follow' && register && (
        <>
          <Panel title="Collection follow-ups">
            <Grid
              cols={[
                'Receipt',
                'Due date',
                'Collector',
                'Status',
                'Next reminder',
                'Promise',
                '#Balance',
                'Action',
              ]}
              rows={dues.map((x) => [
                sale(x.document, x.reference),
                date(x.due),
                register.staff.find((u) => u.id === x.staff)?.name ?? 'Unassigned',
                x.state,
                x.next ? date(x.next) : '—',
                x.promise ? exact(x.promise) + ' · ' + date(x.promisedOn ?? undefined) : '—',
                exact(x.balance),
                <Button
                  variant="outline"
                  onClick={() => {
                    pick(x.id);
                  }}
                >
                  {focus === x ? 'Selected' : 'Follow up'}
                </Button>,
              ])}
              empty="No open receipts for follow-up."
            />
          </Panel>
          {focus && (
            <Detail
              row={focus}
              key={focus.id + '-' + String(focus.version)}
              data={register}
              base={base}
              busy={busy}
              save={save}
            />
          )}
        </>
      )}
      {tab === 'credits' && money && (
        <>
          <Panel
            title="Credits by branch"
            aside={
              <div className="actions">
                {collect &&
                  caps.permissions.includes('accounting.journal.create') &&
                  caps.permissions.includes('accounting.journal.post') && (
                    <WorkspaceLink
                      className="text-link"
                      href={base + '/credits?receive=advance&party=' + p.id}
                    >
                      Receive advance
                    </WorkspaceLink>
                  )}
                <WorkspaceLink href={creditLink(base, p.id)} className="text-link">
                  Credit register
                </WorkspaceLink>
              </div>
            }
          >
            <div className="agent-body">
              {balances.map((b) => (
                <div className="agent-profile" key={b.branchId}>
                  <b>{money.branches.find((x) => x.id === b.branchId)?.name}</b>
                  <span>Held {exact(b.held)}</span>
                  <span>Reserved {exact(b.pending)}</span>
                  <strong>Available {exact(b.available)}</strong>
                  {positive(b.available) && collect && (
                    <WorkspaceLink
                      className="text-link"
                      href={creditLink(base, p.id, b.branchId, 'apply')}
                    >
                      Apply to receipt
                    </WorkspaceLink>
                  )}
                  {positive(b.available) && money.canPay && (
                    <WorkspaceLink
                      className="text-link"
                      href={creditLink(base, p.id, b.branchId, 'request')}
                    >
                      Request return
                    </WorkspaceLink>
                  )}
                </div>
              ))}
              {!balances.length && <span>No credit held for this customer.</span>}
            </div>
          </Panel>
          <CreditNotice base={base} partyId={p.id} />
          <CreditActivity base={base} partyId={p.id} />
        </>
      )}
      {tab === 'statement' && (
        <PartyStatement agent={p} customer supplier={false} base={base} synthetic={synthetic} />
      )}
    </div>
  );
}
