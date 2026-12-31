'use client';
import { useSearchParams } from 'next/navigation';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionLabel } from '@erp/contracts';
import { useState, useRef, type ReactNode } from 'react';
import {
  ArrowLeft,
  Building2,
  Pencil,
  Printer,
  Mail,
  Wallet,
  Phone,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  controlCommandSchema,
  type TicketParty,
  type TicketLookups,
  type SupplierCentreData as Data,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay as day, visibleAmount as money } from '@/shared/format';
import { PageHeading, Panel, Failure } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { allowed } from '../business-controls/model';
import { PartyStatement } from '../reports/travel-statements';
import { canSettle } from '../receive-money/options';
import { safePhone } from './agent-model';
import { controlName } from './party-account';
import { TicketMasterCatalog } from './ticket-masters';
import {
  activity,
  payment,
  recovery,
  performance,
  plans,
  positive,
  sum,
  voucherHref,
  windows,
  type Bill,
} from './supplier-model';
import { Reconciliation } from './supplier-reconciliation';
import './agent-centre.css';
import './supplier-centre.css';
import { Distribution, DistributionSummary } from './supplier-distribution';

const path = 'business/controls/collections';
const sourcePath = '/master-entry/source';
const tabs = [
  'Overview',
  'Sources',
  'Purchases',
  'Ticket Distribution',
  'Payments',
  'Outstanding',
  'Credits & Deposits',
  'Refunds',
  'Statement',
  'Reconciliation',
  'Follow-ups',
  'Activity History',
] as const;
type Tab = (typeof tabs)[number];
type Event = Data['events'][number];
function useSupplier(id: string) {
  const { caps, generation } = useCompany();
  const enabled =
    allowed(caps, 'collections') &&
    [
      'travel.ticketing.cost',
      'travel.master.read',
      'travel.ticketing.read',
      'travel.reporting.read',
      'accounting.account.read',
      'accounting.ledger.read',
    ].every((p) => caps.permissions.includes(p)) &&
    (!isBangladesh || companyRecords(generation));
  const q = useCompanyQuery<Data>(path, { supplier: id }, enabled);
  return { q, enabled, data: enabled && !q.error && q.data?.supplier === id ? q.data : undefined };
}
function Metrics({ d }: { d: Data }) {
  const { due, credit, overdue, week } = d.totals;
  return (
    <div className="agent-metrics">
      {[
        ['Outstanding', due],
        ['Overdue', overdue],
        ['Due in 7 days', week],
        ['Available credit', credit],
      ].map(([label, v]) => (
        <div key={label} data-late={label === 'Overdue' && positive(overdue)}>
          <small>{label}</small>
          <strong>{money(v)}</strong>
        </div>
      ))}
    </div>
  );
}
export function SupplierTotals() {
  const { data, q, enabled } = useSupplier('directory');
  const { company } = useCompany();
  if (!enabled) return null;
  if (q.error) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!data) return null;
  return (
    <div className="agent-centre">
      <section className="agent-card">
        <div className="agent-profile">
          <strong>{data.totals.count} suppliers</strong>
          <span>
            Company payables · {company.baseCurrency} · {day(data.today)}
          </span>
        </div>
        <Metrics d={data} />
      </section>
    </div>
  );
}
function Grid({
  columns,
  rows,
  empty = 'No matching transactions.',
}: {
  columns: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  const [page, turn] = useState(0);
  const limit = 30;
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / limit) - 1)) * limit;
  if (!rows.length) return <div className="agent-body">{empty}</div>;
  return (
    <>
      <div className="supplier-ui-scroll">
        <table>
          <thead>
            <tr>
              {columns.map((label) => (
                <th key={label} className={label.startsWith('#') ? 'amount' : ''}>
                  {label.replace(/^#/, '')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + limit).map((row, i) => (
              <tr key={start + i}>
                {row.map((v, j) => (
                  <td key={j} className={columns[j]?.startsWith('#') ? 'amount' : ''}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div className="agent-profile">
          <Button
            variant="outline"
            disabled={!start}
            onClick={() => {
              turn(start / limit - 1);
            }}
          >
            Previous
          </Button>
          {start + 1}–{Math.min(rows.length, start + limit)} of {rows.length}
          <Button
            variant="outline"
            disabled={start + limit >= rows.length}
            onClick={() => {
              turn(start / limit + 1);
            }}
          >
            Next
          </Button>
        </div>
      )}
    </>
  );
}
function receipt(base: string, b: Bill) {
  return (
    <WorkspaceLink className="text-link" href={base + '/ticketing/' + b.doc}>
      {b.ref}
    </WorkspaceLink>
  );
}
function Planner({
  data,
  base,
  p,
  canPay,
}: {
  data: Data;
  base: string;
  p: TicketParty;
  canPay: boolean;
}) {
  const [bucket, choose] = useState<string>('All open');
  const [ids, pick] = useState<string[]>([]);
  const [source, narrow] = useState('');
  const available = source
    ? data.items.filter((b) => (b.sourceId ?? b.source) === source)
    : data.items;
  const groups = new Map(data.items.map((b) => [b.sourceId ?? b.source, b.source]));
  const list = plans(available, data.today, bucket);
  const selection = list.filter((b) => ids.includes(b.id));
  const total = (rows: Bill[]) => money(sum(rows.map((b) => b.remaining)));
  return (
    <Panel
      title="Payment planner"
      aside={
        <strong>
          {list.length} open · {total(list)}
        </strong>
      }
    >
      <div className="agent-body">
        <div className="agent-tabs">
          {windows.map((w) => (
            <button
              type="button"
              key={w}
              aria-current={w === bucket ? 'page' : undefined}
              onClick={() => {
                choose(w);
                pick([]);
              }}
            >
              {w} · {plans(available, data.today, w).length}
            </button>
          ))}
        </div>
        <div className="supplier-ui-form">
          <label>
            Source
            <select
              value={source}
              onChange={(e) => {
                narrow(e.target.value);
                pick([]);
              }}
            >
              <option value="">All sources</option>
              {[...groups].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {canPay && (
            <>
              <Button
                variant="outline"
                disabled={!list.length}
                onClick={() => {
                  pick(ids.length ? [] : list.slice(0, 60).map((b) => b.id));
                }}
              >
                {ids.length
                  ? 'Clear selection'
                  : list.length > 60
                    ? 'Select first 60'
                    : 'Select all'}
              </Button>
              <strong>
                {selection.length} selected · {total(selection)}
              </strong>
              {selection.length > 0 && (
                <Button asChild>
                  <WorkspaceLink href={voucherHref(base, p, selection)}>
                    Review payment
                  </WorkspaceLink>
                </Button>
              )}
            </>
          )}
        </div>
        {selection.length > 0 && (
          <small>
            Review current balances and use Pay selected in Payment Voucher. Normal approval rules
            apply.
          </small>
        )}
      </div>
      <Grid
        key={bucket + source}
        columns={[
          'Due',
          'Receipt',
          'Source',
          '#Purchase',
          '#Paid',
          '#Open',
          ...(canPay ? ['Select'] : []),
        ]}
        rows={list.map((b) => [
          <span key="day" className={b.due < data.today ? 'supplier-ui-late' : ''}>
            {day(b.due)}
          </span>,
          receipt(base, b),
          b.source,
          money(b.cost),
          money(b.paid),
          money(b.remaining),
          ...(canPay
            ? [
                <input
                  key="pay"
                  type="checkbox"
                  aria-label={'Select ' + b.ref + ' · ' + b.source}
                  checked={ids.includes(b.id)}
                  disabled={ids.length >= 60 && !ids.includes(b.id)}
                  onChange={(e) => {
                    pick(e.target.checked ? [...ids, b.id] : ids.filter((x) => x !== b.id));
                  }}
                />,
              ]
            : []),
        ])}
        empty="No bills in this period."
      />
    </Panel>
  );
}
function Timeline({
  events,
  base,
  resolve,
}: {
  events: Event[];
  base: string;
  resolve?: ((e: Event) => void) | undefined;
}) {
  return (
    <Grid
      columns={['Date', 'Activity', 'Reference / owner', 'Details', 'Staff', 'Status']}
      rows={events.map((e) => [
        day(e.day),
        <TransactionBadge key="kind" kind={e.kind} />,
        e.doc ? (
          <WorkspaceLink key="doc" className="text-link" href={base + '/ticketing/' + e.doc}>
            {e.ref || 'Open'}
          </WorkspaceLink>
        ) : (
          e.ref || '—'
        ),
        e.detail || '—',
        e.actor,
        <span key="state">
          {e.state}
          {e.due && <small>{day(e.due)}</small>}
          {resolve && e.task && e.state === 'open' && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                resolve(e);
              }}
            >
              Resolve
            </button>
          )}
        </span>,
      ])}
      empty="No activity yet."
    />
  );
}
function Followups({
  data,
  base,
  p,
  initial,
  write,
}: {
  data: Data;
  base: string;
  p: TicketParty;
  initial: string;
  write: boolean;
}) {
  const { generation, scope, refreshAfterChange } = useCompany();
  const [kind, choose] = useState(initial ? 'Dispute' : 'Note');
  const [staff, assign] = useState(data.actor);
  const [due, setDate] = useState(data.today);
  const [reason, describe] = useState(initial);
  const [task, pick] = useState<Event>();
  const [busy, lock] = useState(false);
  const [msg, tell] = useState('');
  const [error, fail] = useState<unknown>();
  const last = useRef({ identity: '', id: '' });
  const scheduled = kind === 'Dispute' || kind === 'Reminder';
  const events = data.events.filter((e) =>
    ['Note', 'Dispute', 'Reminder', 'Resolved'].includes(e.kind),
  );
  function clear() {
    describe('');
    pick(undefined);
    choose('Note');
    assign(data.actor);
  }
  async function submit() {
    if (busy) return;
    const command = {
      action: 'supplier-note',
      supplier: p.id,
      source: p.id,
      kind,
      note: reason.trim(),
      staff: scheduled ? staff : data.actor,
      version: data.version,
      task: task?.task ?? null,
      due: scheduled ? due : null,
    };
    const identity = JSON.stringify(command);
    if (identity !== last.current.identity) last.current = { identity, id: crypto.randomUUID() };
    const result = controlCommandSchema.safeParse({ ...command, operationId: last.current.id });
    if (!result.success) {
      tell('Check the owner and date and enter at least three characters.');
      return;
    }
    lock(true);
    tell('');
    fail(undefined);
    try {
      await erp(generation, path, scope, {}, { method: 'POST', body: result.data });
      await refreshAfterChange(path);
      clear();
      tell('Follow-up saved.');
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
    }
  }
  return (
    <Panel
      title="Supplier follow-ups"
      aside={<strong>{events.filter((e) => e.state === 'open').length} open</strong>}
    >
      {write && (
        <div className="agent-body">
          {task && <strong>Resolve · {task.detail}</strong>}
          <form
            className="supplier-ui-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {!task && (
              <label>
                Type
                <select
                  disabled={busy}
                  value={kind}
                  onChange={(e) => {
                    choose(e.target.value);
                  }}
                >
                  <option>Note</option>
                  <option>Reminder</option>
                  <option>Dispute</option>
                </select>
              </label>
            )}
            {scheduled && (
              <>
                <label>
                  Assign to
                  <select
                    required
                    value={staff}
                    disabled={busy}
                    onChange={(e) => {
                      assign(e.target.value);
                    }}
                  >
                    {data.staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Due date
                  <input
                    type="date"
                    value={due}
                    required
                    min={data.today}
                    disabled={busy}
                    onChange={(e) => {
                      setDate(e.target.value);
                    }}
                  />
                </label>
              </>
            )}
            <label className="supplier-ui-note">
              {task ? 'Resolution' : 'Follow-up details'}
              <input
                required
                minLength={3}
                maxLength={350}
                value={reason}
                disabled={busy}
                onChange={(e) => {
                  describe(e.target.value);
                }}
              />
            </label>
            <Button type="submit" disabled={busy}>
              {task ? 'Confirm resolution' : 'Save follow-up'}
            </Button>
            {task && (
              <Button type="button" disabled={busy} variant="outline" onClick={clear}>
                Cancel
              </Button>
            )}
          </form>
          {scheduled && <small>Creates an assigned calendar task.</small>}
          {msg && <div role="status">{msg}</div>}
          {error !== undefined && <Failure error={error} />}
        </div>
      )}
      <Timeline
        events={events}
        base={base}
        resolve={
          write && !busy
            ? (e) => {
                pick(e);
                choose('Resolved');
                describe('');
                tell('');
                window.scrollTo({ top: 0 });
              }
            : undefined
        }
      />
    </Panel>
  );
}
function Insights({
  data,
  base,
  canPay,
  go,
}: {
  data: Data;
  base: string;
  canPay: boolean;
  go: (x: Tab) => void;
}) {
  const stats = performance(data.items);
  const bySource = new Map<string, Bill[]>();
  for (const item of data.items) {
    const id = item.sourceId ?? item.source;
    const group = bySource.get(id) ?? [];
    group.push(item);
    bySource.set(id, group);
  }
  const metrics = [
    ['Tickets purchased', String(stats.count)],
    ['Purchases', money(stats.cost)],
    ['Average ticket cost', money(stats.average)],
    ['Recorded commission', money(stats.commission)],
    ['Sales margin before refunds', money(stats.margin)],
    ['Receipts with refunds', stats.refunds],
    ['Payments on time', stats.punctual],
    ['Pending recovery', money(stats.pending)],
  ];
  return (
    <>
      <DistributionSummary
        data={data}
        open={() => {
          go('Ticket Distribution');
        }}
      />
      <div className="agent-overview">
        <Panel title="Supplier performance" aside={<small>Posted to {day(data.today)}</small>}>
          <div className="agent-body">
            {metrics.map(([label, value]) => (
              <div className="agent-kv" key={label}>
                <span>{label}</span>
                <b>{value}</b>
              </div>
            ))}
            <small>
              Commission recorded on {stats.priced} of {stats.count} tickets. Margin uses sales less
              cost. Timeliness counts payment allocations by due date.
            </small>
          </div>
        </Panel>
        <Panel
          title="Upcoming payments"
          aside={
            <button
              type="button"
              className="text-link"
              onClick={() => {
                go('Outstanding');
              }}
            >
              {canPay ? 'Plan payment' : 'Outstanding'}
            </button>
          }
        >
          <Grid
            rows={plans(data.items, data.today, 'All open')
              .slice(0, 5)
              .map((b) => [
                receipt(base, b),
                <span key="due" className={b.due < data.today ? 'supplier-ui-late' : ''}>
                  {day(b.due)}
                </span>,
                money(b.remaining),
              ])}
            columns={['Receipt', 'Due', '#Open']}
            empty="All supplier bills are settled."
          />
          <div className="agent-body">
            <div className="agent-kv">
              <span>Paid by voucher</span>
              <b>{money(stats.paid)}</b>
            </div>
            <button
              type="button"
              className="text-link"
              onClick={() => {
                go('Follow-ups');
              }}
            >
              {data.events.filter((e) => e.task && e.state === 'open').length} open follow-ups
            </button>
          </div>
        </Panel>
      </div>
      <Panel title="Purchases by source">
        <Grid
          columns={['Source', '#Tickets', '#Purchases', '#Paid', '#Open', '#Credit']}
          rows={[...bySource.values()].map((bills) => {
            const s = performance(bills);
            return [
              bills[0]?.source,
              s.count,
              money(s.cost),
              money(s.paid),
              money(sum(bills.map((b) => (positive(b.remaining) ? b.remaining : '0')))),
              money(
                sum(bills.map((b) => (b.remaining.startsWith('-') ? b.remaining.slice(1) : '0'))),
              ),
            ];
          })}
        />
      </Panel>
    </>
  );
}
function LedgerView({ data, base, tab }: { data: Data; base: string; tab: Tab }) {
  const [term, search] = useState('');
  const [source, narrow] = useState('');
  const sources = new Map(data.items.map((b) => [b.sourceId ?? b.source, b.source]));
  const includes = (...parts: string[]) =>
    parts.join(' ').toLowerCase().includes(term.trim().toLowerCase());
  const bills = data.items.filter((b) => !source || (b.sourceId ?? b.source) === source);
  const movements = activity(bills).filter((m) =>
    includes(m.bill.ref, m.bill.source, m.kind, transactionLabel(m.kind), m.ref, m.detail, m.actor),
  );
  const purchases = tab === 'Purchases';
  const credits = tab === 'Credits & Deposits';
  const refunds = tab === 'Refunds';
  const payments = tab === 'Payments';
  const rows = movements.filter((m) =>
    payments
      ? payment(m.kind)
      : refunds
        ? recovery(m.kind)
        : credits
          ? m.kind === 'Credit adjustment' ||
            (recovery(m.kind) && /credit|deposit|offset/i.test(m.detail))
          : !payment(m.kind) && !recovery(m.kind) && m.kind !== 'Credit adjustment',
  );
  return (
    <div className="stack">
      <div className="supplier-ui-form">
        <label>
          Source
          <select
            value={source}
            onChange={(e) => {
              narrow(e.target.value);
            }}
          >
            <option value="">All sources</option>
            {[...sources].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="supplier-ui-note">
          Search {tab.toLowerCase()}
          <input
            type="search"
            placeholder="Receipt, source or reference"
            value={term}
            onChange={(e) => {
              search(e.target.value);
            }}
          />
        </label>
      </div>
      {purchases && (
        <Panel title="Current purchase details">
          <Grid
            key={term + source}
            columns={[
              'Date',
              'Receipt',
              'Source',
              'Type',
              'Ticket / EMD',
              '#Cost',
              '#Commission',
              '#Selling',
            ]}
            rows={bills.flatMap((b) =>
              b.tickets
                .filter((t) =>
                  includes(b.ref, b.source, t.kind, transactionLabel(t.kind), t.number),
                )
                .map((t) => [
                  day(b.day),
                  receipt(base, b),
                  b.source,
                  <TransactionBadge key="kind" kind={t.kind} />,
                  t.number,
                  money(t.cost),
                  money(t.commission),
                  money(t.sell),
                ]),
            )}
          />
        </Panel>
      )}
      {credits && (
        <Panel
          title="Available supplier credits"
          aside={<strong>{money(data.totals.credit)}</strong>}
        >
          <Grid
            key={term + source}
            columns={['Date', 'Receipt', 'Source', '#Credit']}
            rows={bills
              .filter((b) => b.remaining.startsWith('-') && includes(b.ref, b.source))
              .map((b) => [day(b.day), receipt(base, b), b.source, money(b.remaining.slice(1))])}
            empty="No unused credit for this selection."
          />
        </Panel>
      )}
      <Panel
        title={
          purchases ? 'Reissues & adjustments' : credits ? 'Credits, offsets & bank deposits' : tab
        }
        aside={
          payments ? (
            <strong>Net paid · {money(sum(rows.map((m) => m.amount)))}</strong>
          ) : refunds ? (
            <strong>Pending · {money(sum(rows.map((m) => m.pending)))}</strong>
          ) : undefined
        }
      >
        <Grid
          key={term + source}
          columns={[
            'Date',
            'Receipt',
            'Source',
            'Activity',
            'Reference',
            'Details',
            'Staff',
            '#Amount',
            ...(refunds ? ['#Pending'] : []),
          ]}
          rows={rows.map((m) => [
            day(m.day),
            receipt(base, m.bill),
            m.bill.source,
            <TransactionBadge key="kind" kind={m.kind} />,
            payments ? (
              <WorkspaceLink
                key="pay"
                className="text-link"
                href={base + '/payment-vouchers/supplier/' + m.doc}
              >
                {m.ref}
              </WorkspaceLink>
            ) : (
              m.ref
            ),
            m.detail || '—',
            m.actor || '—',
            money(m.amount),
            ...(refunds ? [money(m.pending)] : []),
          ])}
        />
      </Panel>
    </div>
  );
}
export function SupplierCentre({
  party: p,
  base,
  lookups,
  synthetic,
  edit,
}: {
  party: TicketParty;
  base: string;
  lookups: TicketLookups;
  synthetic: boolean;
  edit?: (() => void) | undefined;
}) {
  const { q, data, enabled } = useSupplier(p.id);
  const { caps, company } = useCompany();
  const showDistribution = useSearchParams().get('section') === 'distribution';
  const [section, select] = useState<Tab>(showDistribution ? 'Ticket Distribution' : 'Overview');
  const [note, prepare] = useState('');
  const visible = tabs.filter(
    (tab) =>
      tab === 'Overview' ||
      (tab === 'Sources'
        ? allowsSection(caps.sectionAccess, sourcePath, 'view')
        : tab === 'Statement'
          ? caps.permissions.includes('travel.reporting.read') &&
            allowsSection(caps.sectionAccess, '/source-statement', 'view')
          : enabled),
  );
  const tab = visible.includes(section) ? section : 'Overview';
  const sources = lookups.supplierSources?.filter((s) => s.supplierId === p.id) ?? [];
  const phone = safePhone(p.phone);
  const canPay = p.active && canSettle(caps.permissions, caps.sectionAccess, true);
  const write = caps.permissions.includes('accounting.journal.create');
  function go(key: Tab) {
    prepare('');
    select(key);
  }
  return (
    <div className="agent-centre supplier-centre stack">
      <WorkspaceLink className="agent-back text-link" href={base + '/master-entry/supplier'}>
        <ArrowLeft size={14} /> All suppliers
      </WorkspaceLink>
      <PageHeading
        title={p.name}
        icon={<Building2 size={22} />}
        subtitle={
          company.legalName + ' · ' + company.baseCurrency + ' · ' + String(p.termsDays) + ' days'
        }
        actions={
          <>
            {edit && (
              <Button variant="outline" onClick={edit}>
                <Pencil size={15} /> Edit supplier
              </Button>
            )}
            {visible.includes('Statement') && (
              <Button
                variant="outline"
                onClick={() => {
                  go('Statement');
                }}
              >
                <Mail size={14} />
                <Printer size={14} /> Statement
              </Button>
            )}
            {enabled && (
              <Button
                variant="outline"
                aria-label="Refresh supplier"
                disabled={q.isFetching}
                onClick={() => void q.refetch()}
              >
                <RefreshCw size={15} />
              </Button>
            )}
            {canPay && (
              <Button asChild>
                <WorkspaceLink href={voucherHref(base, p, [])}>
                  <Wallet size={15} /> Payment Voucher
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      <section className="agent-card">
        <div className="agent-profile">
          <span className="agent-state" data-state={p.active ? 'Active' : 'Inactive'}>
            {p.active ? 'Active' : 'Inactive'}
          </span>
          {phone && (
            <a className="text-link" href={phone}>
              <Phone size={14} />
              {p.phone}
            </a>
          )}
          <span>{controlName(p.control ?? lookups.supplierAccount)}</span>
          {visible.includes('Sources') && (
            <button
              className="text-link"
              type="button"
              onClick={() => {
                go('Sources');
              }}
            >
              {sources.length} linked {sources.length === 1 ? 'source' : 'sources'}
            </button>
          )}
          {data && <span>As of {day(data.today)}</span>}
        </div>
        {data ? (
          <Metrics d={data} />
        ) : (
          !enabled && (
            <div className="agent-profile">
              Outstanding {money(p.outstanding)} · Overdue {money(p.overdue)}
            </div>
          )
        )}
      </section>
      <nav className="agent-tabs" aria-label="Supplier sections">
        {visible.map((x) => (
          <button
            key={x}
            type="button"
            aria-current={x === tab ? 'page' : undefined}
            onClick={() => {
              go(x);
            }}
          >
            {x}
          </button>
        ))}
      </nav>
      {q.error && <Failure error={q.error} retry={() => void q.refetch()} />}
      {tab === 'Sources' ? (
        <>
          <div className="actions">
            <WorkspaceLink className="text-link" href={base + sourcePath}>
              Manage all sources
            </WorkspaceLink>
          </div>
          <TicketMasterCatalog kind="source" forSupplier={p} />
        </>
      ) : tab === 'Statement' ? (
        <PartyStatement base={base} agent={p} supplier synthetic={synthetic} />
      ) : !data ? (
        enabled ? (
          q.isPending && <span role="status">Loading supplier activity…</span>
        ) : (
          <Panel title="Supplier details">
            <div className="agent-body">
              {p.name} · {p.termsDays} days · {p.code}
            </div>
          </Panel>
        )
      ) : tab === 'Overview' ? (
        <Insights data={data} base={base} canPay={canPay} go={go} />
      ) : tab === 'Ticket Distribution' ? (
        <Distribution
          key={p.id}
          data={data}
          base={base}
          currency={company.baseCurrency}
          supplier={p.name}
        />
      ) : tab === 'Outstanding' ? (
        <Planner data={data} base={base} p={p} canPay={canPay} />
      ) : tab === 'Reconciliation' ? (
        <Reconciliation
          items={data.items}
          currency={company.baseCurrency}
          today={data.today}
          dispute={
            write
              ? (text) => {
                  prepare(text);
                  select('Follow-ups');
                }
              : undefined
          }
        />
      ) : tab === 'Follow-ups' ? (
        <Followups data={data} base={base} p={p} initial={note} write={write} />
      ) : tab === 'Activity History' ? (
        <Panel title="Activity History">
          <Timeline events={data.events} base={base} />
        </Panel>
      ) : (
        <LedgerView key={tab} data={data} base={base} tab={tab} />
      )}
    </div>
  );
}
