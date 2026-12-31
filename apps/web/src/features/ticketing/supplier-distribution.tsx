'use client';
import { ReportIdentity } from '@/shared/print-header';
import { useState, useMemo, Fragment } from 'react';
import { useSearchParams } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import type { TicketSourcingData, SupplierCentreData as Data } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Printer,
  FileSpreadsheet,
  ShieldCheck,
  AlertCircle,
  ChartPie,
} from 'lucide-react';
import { EmailAction } from '@/features/mail/mail-centre';
import { accountingDay as day, visibleAmount as money } from '@/shared/format';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import {
  views,
  sourcingViews,
  initialFilters,
  indexPurchases,
  filterDistribution,
  staffKey,
  sourceKey,
  paymentState,
  groupsFor,
  reconcile,
  type View,
  type Filters,
  type DistributionRow as Row,
} from './distribution-model';
import {
  attributed,
  message,
  download,
  sheet,
  type Audit,
  type Groups,
} from './distribution-export';
import './supplier-distribution.css';

export function DistributionSummary({ data, open }: { data: Data; open: () => void }) {
  const buyers = new Set(data.distribution?.sales.map((s) => s.buyerId).filter(Boolean));
  return data.distribution ? (
    <button type="button" onClick={open} className="td-preview agent-card">
      <ChartPie size={18} />
      <strong>Ticket Distribution</strong>
      <span>
        {buyers.size} {buyers.size === 1 ? 'buyer' : 'buyers'} · {data.distribution.sales.length}{' '}
        {data.distribution.sales.length === 1 ? 'receipt' : 'receipts'}
      </span>
      <ArrowRight size={16} />
    </button>
  ) : null;
}
const pct = (v: string, d: string) => (dec(d).gt(0) ? dec(v).times('100').div(d).toFixed(2) : '0');
function Charts({ rows, report, sourcing }: { rows: Row[]; report: Audit; sourcing: boolean }) {
  const [metric, set] = useState<'sell' | 'margin'>(sourcing ? 'margin' : 'sell');
  const all = useMemo(
    () => groupsFor(rows, sourcing ? 'By supplier' : 'By agent'),
    [rows, sourcing],
  );
  const sources = useMemo(() => (sourcing ? groupsFor(rows, 'By source') : []), [sourcing, rows]);
  const agents = all
    .filter((g) => sourcing || g.rows[0]?.sale.kind === 'agent')
    .sort((a, b) => dec(b.stats[metric]).cmp(a.stats[metric]));
  const top = agents.slice(0, 5);
  const max = top
    .map((g) => dec(g.stats[metric]).abs())
    .reduce((a, b) => (a.gt(b) ? a : b), dec('0'));
  const mix = sourcing
    ? [
        ...sources.slice(0, 4).map((g, i) => ({
          label: g.name,
          color: ['var(--primary)', '#6c8cbf', '#239987', '#b77921'][i],
          value: g.stats.cost,
        })),
        ...(sources.length > 4
          ? [
              {
                label: 'Other sources',
                color: '#929baa',
                value: sources
                  .slice(4)
                  .reduce((a, g) => a.plus(g.stats.cost), dec('0'))
                  .toFixed(),
              },
            ]
          : []),
      ]
    : (['agent', 'direct', 'unknown'] as const)
        .map((kind, i) => ({
          label: ['Agents', 'Walk-in customers', 'Unassigned'][i],
          color: ['var(--primary)', '#6c8cbf', '#b77921'][i],
          value: all
            .filter((g) => g.rows[0]?.sale.kind === kind)
            .reduce((a, b) => a.plus(b.stats.cost), dec('0'))
            .toFixed(),
        }))
        .filter((g, i) => i < 2 || !dec(g.value).isZero());
  const cost = report.stats.cost;
  return (
    <div className="td-charts">
      <section className="agent-card">
        <strong>{sourcing ? 'Cost by source' : 'Supplier cost by buyer'}</strong>
        <div className="td-mix">
          <svg viewBox="0 0 42 42" width="108" height="108" aria-hidden="true">
            <circle cx="21" cy="21" r="17" stroke="var(--border)" fill="none" strokeWidth="5" />
            {mix.map((m, i) => (
              <circle
                key={String(i) + (m.label ?? '')}
                cx="21"
                cy="21"
                r="17"
                pathLength="100"
                fill="none"
                stroke={m.color}
                strokeWidth="5"
                transform="rotate(-90 21 21)"
                strokeDasharray={pct(m.value, cost) + ' 100'}
                strokeDashoffset={
                  '-' +
                  pct(
                    mix
                      .slice(0, i)
                      .reduce((v, g) => v.plus(g.value), dec('0'))
                      .toFixed(),
                    cost,
                  )
                }
              />
            ))}
          </svg>
          <div>
            {mix.map((m, i) => (
              <div key={String(i) + (m.label ?? '')}>
                <span>
                  <i style={{ background: m.color }} />
                  {m.label}
                </span>
                <b>{money(m.value)}</b>
                <small>{pct(m.value, cost)}%</small>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="agent-card">
        <div className="td-heading">
          <strong>{sourcing ? 'Top suppliers' : 'Top agents'}</strong>
          <div>
            {(['sell', 'margin'] as const).map((x) => (
              <button
                type="button"
                key={x}
                aria-pressed={metric === x}
                onClick={() => {
                  set(x);
                }}
              >
                {x === 'sell' ? 'Sales' : 'Margin'}
              </button>
            ))}
          </div>
        </div>
        {top.length ? (
          top.map((g) => (
            <div className="td-bar" key={g.id}>
              <span>{g.name}</span>
              <div>
                <i
                  style={{
                    width: pct(dec(g.stats[metric]).abs().toFixed(), max.toFixed()) + '%',
                    background: dec(g.stats[metric]).lt(0) ? '#b34238' : undefined,
                  }}
                />
              </div>
              <b>{money(g.stats[metric])}</b>
            </div>
          ))
        ) : (
          <p>No sales in this selection.</p>
        )}
      </section>
    </div>
  );
}
function Receipt({ r, base }: { r: Row; base: string }) {
  return (
    <WorkspaceLink className="text-link" href={base + '/ticketing/' + r.sale.doc}>
      {r.bill.ref}
      <ArrowUpRight size={12} />
    </WorkspaceLink>
  );
}
function PartyLink({ r, base, compact = false }: { r: Row; base: string; compact?: boolean }) {
  const { bill, sale, origin } = r;
  const sourcing = !!bill.supplierId;
  const id = sourcing ? bill.supplierId : sale.buyerId;
  const name = sourcing ? bill.supplierName : sale.buyer;
  const peer = sourcing ? sale.buyerId : origin;
  const kind = sourcing ? 'supplier' : sale.kind === 'direct' ? 'customer' : 'agent';
  const code = sourcing ? bill.supplierCode : sale.buyerCode;
  if (!id || !peer || !code || !name) return compact ? null : <>{name}</>;
  const params = new URLSearchParams({
    [kind]: id,
    search: code,
    section: sourcing ? 'distribution' : 'sourcing',
    [sourcing ? 'fromBuyer' : 'fromSupplier']: peer,
  });
  return (
    <WorkspaceLink
      className="text-link td-peer"
      href={base + '/master-entry/' + kind + '?' + params.toString()}
    >
      {compact ? <span className="sr-only">{'Open ' + kind + ' ' + name}</span> : name}
      <ArrowUpRight size={14} />
    </WorkspaceLink>
  );
}
const pageSize = 25;
function Tickets({ rows, base, print = false }: { rows: Row[]; base: string; print?: boolean }) {
  const [page, set] = useState(1);
  const pages = Math.ceil(rows.length / pageSize);
  const current = Math.min(page, pages);
  const visible = print ? rows : rows.slice((current - 1) * pageSize, current * pageSize);
  return (
    <>
      <div className="td-scroll">
        <table>
          <thead>
            <tr>
              {[
                'Issued / receipt',
                rows[0]?.bill.supplierId ? 'Supplier' : 'Billed to',
                'Passenger / ticket',
                'Airline',
                'Source / staff',
                'Status',
                'Cost',
                'Sales',
                'Margin',
              ].map((t, i) => (
                <th key={t} className={i >= 6 ? 'num' : ''}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const { bill: b, sale: s, line: l } = r;
              return (
                <tr key={b.id + '-' + String(l.position)}>
                  <td>
                    {day(s.issue)}
                    <small>
                      <Receipt r={r} base={base} />
                    </small>
                  </td>
                  <td>
                    <PartyLink r={r} base={base} />
                    {!b.supplierId && (
                      <small>
                        {s.kind === 'agent'
                          ? 'Agent'
                          : s.kind === 'direct'
                            ? 'Walk-in'
                            : 'Unassigned'}
                      </small>
                    )}
                  </td>
                  <td>
                    {l.passenger}
                    <small>{l.ticket || '—'}</small>
                    {l.pnr && <small>PNR {l.pnr}</small>}
                    {l.services && <small>{l.services}</small>}
                  </td>
                  <td>{l.airline}</td>
                  <td>
                    {b.source}
                    <small>
                      {s.staff} · {s.branch}
                    </small>
                  </td>
                  <td>
                    {paymentState(s)}
                    {!l.fare && <small>Service only</small>}
                  </td>
                  <td className="num">{money(l.cost)}</td>
                  <td className="num">{money(l.sell)}</td>
                  <td className="num">{money(dec(l.sell).minus(l.cost).toFixed())}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!print && pages > 1 && (
        <div className="td-pages">
          <button
            disabled={current === 1}
            type="button"
            onClick={() => {
              set(current - 1);
            }}
          >
            Previous
          </button>{' '}
          {current} / {pages}{' '}
          <button
            disabled={current === pages}
            type="button"
            onClick={() => {
              set(current + 1);
            }}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}
function GroupTable({ groups, base, view }: { groups: Groups; base: string; view: View }) {
  const [open, toggle] = useState('');
  const costTotal = groups.reduce((v, g) => v.plus(g.stats.cost), dec('0')).toFixed();
  return (
    <div className="td-scroll">
      <table>
        <thead>
          <tr>
            <th>
              {view === 'By supplier'
                ? 'Supplier'
                : view === 'By source'
                  ? 'Source'
                  : view === 'By staff'
                    ? 'Issued by'
                    : view === 'By airline'
                      ? 'Airline'
                      : 'Billed to'}
            </th>
            {['Tickets', 'Cost', 'Cost share', 'Sales', 'Margin', 'Net received', 'Due'].map(
              (t) => (
                <th key={t} className="num">
                  {t}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.id}>
              <tr>
                <td>
                  <button
                    type="button"
                    className="text-link"
                    aria-expanded={open === g.id}
                    onClick={() => {
                      toggle(open === g.id ? '' : g.id);
                    }}
                  >
                    <ChevronRight size={14} />
                    {g.name}
                  </button>
                  {g.rows[0] &&
                    g.id !== 'direct' &&
                    ['By supplier', 'By source', 'Walk-in customers', 'By agent'].includes(
                      view,
                    ) && <PartyLink r={g.rows[0]} base={base} compact />}
                  {view === 'By source' && <small>{g.rows[0]?.bill.supplierName}</small>}
                </td>
                <td className="num">{g.stats.count}</td>
                <td className="num">{money(g.stats.cost)}</td>
                <td className="num">{pct(g.stats.cost, costTotal)}%</td>
                <td className="num">{money(g.stats.sell)}</td>
                <td className="num">{money(g.stats.margin)}</td>
                <td className="num">{money(attributed(g.stats, 'received'))}</td>
                <td className="num">{money(attributed(g.stats, 'due'))}</td>
              </tr>
              {open === g.id && (
                <tr className="td-expand">
                  <td colSpan={8}>
                    {g.id === 'direct' ? (
                      <GroupTable
                        groups={groupsFor(g.rows, 'Walk-in customers')}
                        view="Walk-in customers"
                        base={base}
                      />
                    ) : (
                      <Tickets rows={g.rows} base={base} />
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Controls({ report, base }: { report: Audit; base: string }) {
  const { stats, checks, issues, partial } = report;
  const ok = report.reviewCount === 0;
  const cards = report.receiptChecks.flatMap((x) => x.cards.map((card) => ({ card, row: x.row })));
  const [only, choose] = useState(false);
  return (
    <section className="agent-card td-controls">
      <details>
        <summary data-match={ok}>
          {ok ? <ShieldCheck size={17} /> : <AlertCircle size={17} />}
          <b>{ok ? 'Purchases and ledger match' : String(report.reviewCount) + ' to review'}</b>
          <span>
            Supplier cost <b>{money(report.purchased)}</b>
          </span>
          <span>
            Assigned <b>{money(report.assigned)}</b>
          </span>
          <span>
            Difference <b>{money(report.gap)}</b>
          </span>
          <ChevronRight size={15} />
        </summary>
        <div className="td-heading">
          <b>Full payable balances · {checks.length} purchases</b>
          {!ok && (
            <button
              type="button"
              onClick={() => {
                choose(!only);
              }}
              aria-pressed={only}
            >
              Differences only
            </button>
          )}
        </div>
        <div className="td-scroll">
          <table>
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Source</th>
                {['Purchase', 'Unassigned', 'Open payable', 'Ledger', 'GL difference'].map((t) => (
                  <th className="num" key={t}>
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(only && !ok ? issues : checks).map((x) => (
                <tr key={x.bill.id} data-match={x.matched}>
                  <td>
                    <WorkspaceLink className="text-link" href={base + '/ticketing/' + x.bill.doc}>
                      {x.bill.ref}
                    </WorkspaceLink>
                  </td>
                  <td>{x.bill.source}</td>
                  {[x.bill.cost, x.gap, x.bill.remaining, x.gl, x.difference].map((v, i) => (
                    <td className="num" key={i}>
                      {v === null ? 'Missing' : money(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.receiptChecks.length > 0 && (
          <>
            <div className="td-heading">
              <b>Receivables · whole receipts</b>
            </div>
            <div className="td-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Receipt</th>
                    {[
                      'Gross sales',
                      'Credits',
                      'Received',
                      'Paid back',
                      'Due',
                      'Prior buyer credit',
                      'Ledger (net)',
                    ].map((x) => (
                      <th key={x} className="num">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.receiptChecks
                    .filter((x) => !only || ok || !x.matched)
                    .map(({ row: r, matched }) => (
                      <tr key={r.sale.doc} data-match={matched}>
                        <td>
                          <Receipt r={r} base={base} />
                        </td>
                        {[
                          r.sale.gross,
                          r.sale.credit,
                          r.sale.received,
                          r.sale.payout,
                          r.sale.due,
                          r.sale.retained ?? '0',
                          r.sale.ledgerDue,
                        ].map((v, i) => (
                          <td key={i} className="num">
                            {typeof v !== 'string' ? 'Missing' : money(v)}
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </details>
      {cards.length > 0 && (
        <details>
          <summary>
            <b>Card purchases · {cards.length}</b> Excluded from supplier totals
            <ChevronRight size={15} />
          </summary>
          <div className="td-scroll">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Ticket</th>
                  <th>Card</th>
                  <th>Service</th>
                  <th className="num">Cost</th>
                  <th className="num">Sales</th>
                </tr>
              </thead>
              <tbody>
                {cards.map(({ row, card }, i) => (
                  <tr key={i}>
                    <td>
                      <Receipt r={row} base={base} />
                    </td>
                    <td>{card.ticket}</td>
                    <td>{card.name}</td>
                    <td>{card.service}</td>
                    <td className="num">{money(card.cost)}</td>
                    <td className="num">{money(card.sell)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <div className="td-heading">
        <span>
          Funded <b>{money(report.funded)}</b>
        </span>
        <span>
          Supplier recovery <b>{money(report.recovery)}</b>
        </span>
        <span>
          Net received <b>{money(attributed(stats, 'received'))}</b>
        </span>
        <span>
          <span title="Supplier funding above net receipts, calculated separately for each receipt">
            Cash exposure
          </span>{' '}
          <b>{money(report.exposure)}</b>
        </span>
      </div>
      {partial && (
        <p>Checks include whole purchases. Select all their tickets to see cash exposure.</p>
      )}
      {stats.shared.length > 0 && (
        <details>
          <summary>
            <b>
              {stats.shared.length} shared {stats.shared.length === 1 ? 'receipt' : 'receipts'}
            </b>{' '}
            Receipt totals shown once. Dashes indicate amounts without a confirmed split.
            <ChevronRight size={15} />
          </summary>
          <div className="td-scroll">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Billed to</th>
                  {['Sales', 'Received', 'Credit', 'Paid back', 'Due'].map((t) => (
                    <th key={t} className="num">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stats.shared.map((r) => (
                  <tr key={r.sale.doc}>
                    <td>
                      <Receipt r={r} base={base} />
                    </td>
                    <td>{r.sale.buyer}</td>
                    {[r.sale.gross, r.sale.received, r.sale.credit, r.sale.payout, r.sale.due].map(
                      (v, i) => (
                        <td className="num" key={i}>
                          {money(v)}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

export function Distribution({
  data,
  base,
  currency,
  supplier,
  refresh,
  fetching,
}: {
  data: Data | TicketSourcingData;
  refresh?: () => void;
  fetching?: boolean;
  base: string;
  currency: string;
  supplier: string;
}) {
  const sourcing = 'buyer' in data;
  const title = sourcing ? 'Ticket Sourcing' : 'Ticket Distribution';
  const search = useSearchParams();
  const [view, show] = useState<View>(sourcing ? 'By supplier' : 'By agent');
  const [f, set] = useState(() => ({
    ...initialFilters,
    ...(sourcing
      ? { supplier: search.get('fromSupplier') ?? '' }
      : { buyer: search.get('fromBuyer') ?? '' }),
  }));
  const index = useMemo(() => indexPurchases(data), [data]);
  const rows = useMemo(() => filterDistribution(index.rows, f, view), [index, f, view]);
  const clean = Object.values(f).every((v) => !v);
  const report = useMemo(
    () => reconcile(index, rows, clean && view !== 'Walk-in customers'),
    [index, rows, clean, view],
  );
  const stats = report.stats;
  const groups = useMemo(
    () => groupsFor(rows, sourcing && view === 'All tickets' ? 'By supplier' : view),
    [rows, view, sourcing],
  );
  if (!data.distribution)
    return (
      <div role="alert">Ticket distribution is unavailable. Refresh the supplier to try again.</div>
    );
  function change(k: keyof Filters, value: string) {
    set({ ...f, [k]: value });
  }
  const choices = [
    sourcing
      ? ([
          'supplier',
          'Supplier',
          new Map(
            index.rows.flatMap((r) =>
              r.bill.supplierId
                ? [[r.bill.supplierId, r.bill.supplierName ?? 'Unknown'] as const]
                : [],
            ),
          ),
        ] as const)
      : ([
          'buyer',
          'Buyer',
          new Map(
            index.rows.flatMap((r) =>
              r.sale.buyerId ? [[r.sale.buyerId, r.sale.buyer] as const] : [],
            ),
          ),
        ] as const),
    [
      'branch',
      'Branch',
      new Map(index.rows.map((r) => [r.sale.branchId ?? 'none', r.sale.branch])),
    ],
    ['source', 'Source', new Map(index.rows.map((r) => [sourceKey(r.bill), r.bill.source]))],
    ['staff', 'Staff', new Map(index.rows.map((r) => [staffKey(r.sale), r.sale.staff]))],
    ['airline', 'Airline', new Map(index.rows.map((r) => [r.line.airline, r.line.airline]))],
    ['payment', 'Payment', new Map(['Settled', 'Partial', 'Unpaid', 'Credit'].map((v) => [v, v]))],
  ] as const;
  const scope = [
    view,
    'Issue dates ' + (f.from ? day(f.from) : 'Start') + ' – ' + (f.to ? day(f.to) : 'All'),
    ...choices.map(([k, label, opts]) => (f[k] ? label + ' ' + (opts.get(f[k]) ?? '') : '')),
    f.search ? 'Search ' + f.search : '',
    'As of ' + day(data.today),
  ]
    .filter(Boolean)
    .join(' · ');
  const invalid = !!f.to && f.from > f.to;
  const empty = rows.length === 0;
  return (
    <div className="td-report">
      <ReportIdentity />
      <div className="td-heading">
        <div>
          <h2>{title}</h2>
          <small>
            {currency} · Sales and margin before refunds · Settlements as of {day(data.today)}
          </small>
        </div>
        <div className="actions">
          {refresh && (
            <Button
              variant="outline"
              disabled={fetching}
              aria-label="Refresh ticket sourcing"
              onClick={refresh}
            >
              <RefreshCw size={14} />
            </Button>
          )}
          <Button
            variant="outline"
            disabled={empty}
            onClick={() => {
              window.print();
            }}
          >
            <Printer size={14} />
            Print / PDF
          </Button>
          <Button
            variant="outline"
            disabled={empty}
            onClick={() => {
              download(
                sheet(supplier, scope, currency, view, rows, report, groups, sourcing),
                data.today,
                sourcing,
              );
            }}
          >
            <FileSpreadsheet size={14} />
            Excel
          </Button>
          <EmailAction
            key={scope}
            label="Email summary"
            kind="note"
            subject={(title + ' · ' + supplier).slice(0, 160)}
            body={message(supplier, scope, currency, report, groups, title).slice(0, 5000)}
            disabled={empty}
          />
        </div>
      </div>
      <div className="td-print">
        <h3>{supplier}</h3>
        {scope}
      </div>
      <div className="td-filters agent-card supplier-ui-form">
        {(['from', 'to'] as const).map((k) => (
          <label key={k}>
            {k === 'from' ? 'Issued from' : 'Issued to'}
            <DateInput
              value={f[k]}
              aria-invalid={invalid}
              onChange={(e) => {
                change(k, e.target.value);
              }}
            />
          </label>
        ))}
        {choices.map(([k, label, opts]) => (
          <label key={k}>
            {label}
            <select
              value={f[k]}
              onChange={(e) => {
                change(k, e.target.value);
              }}
            >
              <option value="">All</option>
              {f[k] && !opts.has(f[k]) && <option value={f[k]}>No matching records</option>}
              {Array.from(opts, ([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label>
          Search
          <input
            type="search"
            value={f.search}
            onChange={(e) => {
              change('search', e.target.value);
            }}
            placeholder="Ticket, PNR, receipt, passenger"
          />
        </label>
        <button
          type="button"
          disabled={clean}
          className="text-link"
          onClick={() => {
            set(initialFilters);
          }}
        >
          Reset
        </button>
        {invalid && <span role="alert">End date must be on or after start date.</span>}
      </div>
      <nav aria-label={sourcing ? 'Sourcing view' : 'Distribution view'}>
        {(sourcing ? sourcingViews : views).map((x) => (
          <button
            type="button"
            key={x}
            aria-pressed={view === x}
            onClick={() => {
              show(x);
            }}
          >
            {x}
          </button>
        ))}
      </nav>
      <div className="td-stats agent-card">
        {[
          ['Tickets purchased', String(stats.count)],
          ['Supplier cost', money(stats.cost)],
          ['Gross sales', money(stats.sell)],
          ['Gross margin', money(stats.margin)],
          ['Customer due', money(attributed(stats, 'due'))],
        ].map(([name, value]) => (
          <div key={name}>
            {name}
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {report.checks.length > 0 && <Controls report={report} base={base} />}
      {empty ? (
        <div className="agent-card td-empty">
          {index.rows.length
            ? 'No tickets match this selection.'
            : sourcing
              ? 'No posted tickets for this profile.'
              : 'No posted tickets for this supplier.'}
        </div>
      ) : (
        <>
          <Charts rows={rows} report={report} sourcing={sourcing} />
          <section className="agent-card td-results">
            <div className="td-heading">
              <strong>{view}</strong>
              <small>
                {view === 'All tickets'
                  ? String(rows.length) + ' lines'
                  : 'Select a row to see tickets'}{' '}
                · {currency}
              </small>
            </div>
            {view === 'All tickets' ? (
              <div className="td-screen">
                <Tickets rows={rows} base={base} key={scope} />
              </div>
            ) : (
              <GroupTable groups={groups} base={base} view={view} key={scope} />
            )}
            <div className="td-print">
              <h3>Ticket details</h3>
              <Tickets rows={rows} base={base} print />
            </div>
          </section>
        </>
      )}
    </div>
  );
}
