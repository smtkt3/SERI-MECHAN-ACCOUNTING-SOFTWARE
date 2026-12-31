'use client';
import { ReportIdentity } from '@/shared/print-header';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  ArrowUpRight,
  Download,
  Plane,
  Printer,
  PlaneLanding,
  Clock3,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import type { FlightChange, FlightRow as Row, FlightStatus, MailResult } from '@erp/contracts';
import { parseFinancialDecimal as dec, formatFixedDecimal as fixed } from '@erp/financial-math';
import { useCompany } from '@/entities/company-session';
import { companyPrefix, companyReadKey } from '@/entities/company-queries';
import { ApiError, erp } from '@/shared/api';
import { localDay, accountingDay, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { DateInput } from '@/shared/date-input';
import { EmailAction } from '@/features/mail/mail-centre';
import s from './flown.module.css';

const statusNames: Record<FlightStatus, string> = {
  floating: 'Floating',
  flown: 'Flown',
  review: 'Awaiting verification',
  'no-show': 'No-show',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
  credit: 'Credit',
};
const observations: Record<FlightChange['state'], string> = {
  flown: 'Flown',
  'no-show': 'No-show',
  cancelled: 'Cancelled',
  unverified: 'Reset to unverified',
};
const measures = [
  ['floating', 'Floating', Plane],
  ['flown', 'Flown outstanding', PlaneLanding],
  ['review', 'Awaiting verification', Clock3],
  ['week', 'Flying next 7 days', CalendarDays],
] as const;
const zero = dec('0');
const money = (n: typeof zero) => exact(fixed(n, 2));
const sum = (rows: Row[], field: 'paid' | 'balance' | 'applied' | 'gross' | 'funded' = 'balance') =>
  rows.reduce((a, r) => a.plus(dec(r[field] ?? '0')), zero);
const open = (r: Row) => dec(r.balance).gt(zero);
const add = (d: string, n: number) => {
  const date = new Date(d + 'T12:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
};
const keyOf = (r: Row) => r.sale + '-' + String(r.line);
const format = (d: string) => (d ? accountingDay(d) : '—');
function groupBy(rows: Row[], field: 'party' | 'travel' | 'sale') {
  const map = new Map<string, [Row, ...Row[]]>();
  for (const r of rows) {
    const k = r[field];
    const group = map.get(k);
    if (group) group.push(r);
    else map.set(k, [r]);
  }
  return [...map.entries()]
    .map(([id, items]) => ({ id, items, total: sum(items), first: items[0] }))
    .sort((a, b) =>
      field === 'travel'
        ? a.id.localeCompare(b.id)
        : b.total.cmp(a.total) || a.first.name.localeCompare(b.first.name),
    );
}
const matches = (r: Row, k: string, d: string) =>
  k === 'week'
    ? r.status === 'floating' && r.travel < add(d, 7)
    : k === 'exceptions'
      ? ['cancelled', 'no-show', 'refunded'].includes(r.status)
      : ['forecast7', 'forecast15', 'forecast30', 'forecast90'].includes(k)
        ? r.status === 'floating' &&
          r.travel < add(d, parseInt(k.slice(8), 10)) &&
          r.due < add(d, parseInt(k.slice(8), 10))
        : !k || r.status === k;
export function useFlights(asOf: string) {
  const ws = useCompany();
  const { generation, scope } = ws;
  const queryKey = companyReadKey(
    ws,
    'flown-statement',
    { asOf, branch: scope.viewBranch ?? '' },
    true,
  );
  const fetchReport = async (confirm?: FlightChange) => {
    const result = await erp<MailResult>(
      generation,
      'local/mail',
      { tenantId: scope.tenantId, companyId: scope.companyId, viewBranch: scope.viewBranch },
      {},
      { method: 'POST', body: { action: 'flight', asOf, confirm } },
    );
    if (!result.flight) throw Error(result.error ?? 'Statement unavailable');
    return result.flight;
  };
  const q = useQuery({
    queryKey,
    queryFn: () => fetchReport(),
    retry: (count, error) => count === 0 && error instanceof ApiError && error.status === 503,
    staleTime: 15000,
    refetchInterval: 120000,
    refetchIntervalInBackground: false,
  });
  const client = useQueryClient();
  async function save(change: FlightChange) {
    const data = await fetchReport(change);
    await client.invalidateQueries({
      queryKey: [...companyPrefix(ws), 'flown-statement'],
      refetchType: 'none',
    });
    client.setQueryData(queryKey, data);
  }
  return { q, save };
}
function ReportState({ q }: { q: ReturnType<typeof useFlights>['q'] }) {
  return (
    <div role="status" className={s.state}>
      {q.isError ? (
        <>
          {q.error.message}{' '}
          <Button variant="outline" onClick={() => void q.refetch()}>
            Retry
          </Button>
        </>
      ) : (
        'Loading flight balances…'
      )}
    </div>
  );
}
function Cards({
  rows,
  day,
  link,
}: {
  rows: Row[];
  day: string;
  link: (key: string, content: ReactNode) => ReactNode;
}) {
  return (
    <div className={s.cards}>
      {measures.map(([k, title, Icon]) => {
        const items = rows.filter((r) => open(r) && matches(r, k, day));
        return (
          <div key={k} data-mode={k}>
            {link(
              k,
              <>
                <span>
                  <Icon size={16} />
                  {title}
                </span>
                <strong>{money(sum(items))}</strong>
                <small>
                  {items.length} ticket{items.length === 1 ? '' : 's'}
                  {k === 'week' ? ' · included in floating' : ''}
                </small>
              </>,
            )}
          </div>
        );
      })}
    </div>
  );
}
function pct(amount: typeof zero, total: typeof zero) {
  return total.isZero() ? '0' : fixed(amount.div(total).times('100'), 3);
}
export function FlightSummary({ base, asOf }: { base: string; asOf: string }) {
  const { q } = useFlights(asOf);
  if (!q.data || q.isError) return <ReportState q={q} />;
  const rows = q.data.rows.filter(open),
    total = sum(rows);
  const target = (k: string, party = '') =>
    base + '/flown-statement?' + new URLSearchParams({ asOf, flight: k, party }).toString();
  const keys = ['floating', 'flown', 'review', 'exceptions'];
  let cursor = zero;
  const parts = keys.map((k, i) => {
    const amount = sum(rows.filter((r) => matches(r, k, asOf)));
    const start = cursor;
    cursor = cursor.plus(amount);
    return {
      k,
      title: ['Floating', 'Flown', 'Verify', 'Exceptions'][i],
      amount,
      band: 'var(--f' + String(i) + ') ' + pct(start, total) + '% ' + pct(cursor, total) + '%',
    };
  });
  const floating = rows.filter((r) => r.status === 'floating');
  const agents = groupBy(
    floating.filter((r) => r.kind === 'agent'),
    'party',
  ).slice(0, 5);
  const review = rows.filter((r) => r.status === 'review' || matches(r, 'exceptions', asOf));
  const overdue = rows.filter((r) => r.due < asOf);
  return (
    <div className={s.root}>
      <Cards
        rows={rows}
        day={asOf}
        link={(k, c) => <WorkspaceLink href={target(k)}>{c}</WorkspaceLink>}
      />
      <div className={s.graphs}>
        <section>
          <h3>Outstanding by flight status</h3>
          <div className={s.mix}>
            <div
              className={s.ring}
              style={{
                background: total.isZero()
                  ? 'var(--border)'
                  : 'conic-gradient(' + parts.map((p) => p.band).join(',') + ')',
              }}
            >
              <strong>
                {rows.length}
                <small>Tickets</small>
              </strong>
            </div>
            <div>
              {parts.map(({ k, title, amount }, i) => (
                <WorkspaceLink key={k} href={target(k)}>
                  <span>
                    <i style={{ background: 'var(--f' + String(i) + ')' }} />
                    {title}
                  </span>
                  <b>{money(amount)}</b>
                </WorkspaceLink>
              ))}
            </div>
          </div>
        </section>
        <section>
          <h3>
            Expected collections <small>Cumulative</small>
          </h3>
          {[7, 15, 30, 90].map((n) => {
            const value = sum(floating.filter((r) => matches(r, 'forecast' + String(n), asOf)));
            return (
              <WorkspaceLink href={target('forecast' + String(n))} key={n}>
                <span>{n} days</span>
                <em>
                  <i style={{ width: pct(value, sum(floating)) + '%' }} />
                </em>
                <b>{money(value)}</b>
              </WorkspaceLink>
            );
          })}
          <small>Floating amounts by the later of travel and due date.</small>
        </section>
        <section>
          <h3>
            Top agents <small>Floating balance</small>
          </h3>
          {agents.length ? (
            agents.map(({ id, first, total: amount }, i) => (
              <WorkspaceLink key={id} href={target('floating', id)}>
                <span>
                  {i + 1}. {first.name}
                </span>
                <b>{money(amount)}</b>
              </WorkspaceLink>
            ))
          ) : (
            <div className={s.state}>No floating agent balances</div>
          )}
        </section>
      </div>
      <div className={s.strip}>
        <span>
          Outstanding <b>{money(total)}</b>
        </span>
        <WorkspaceLink href={target('') + '&payment=overdue'}>
          Overdue · {money(sum(overdue))}
        </WorkspaceLink>
        {review.length > 0 && (
          <WorkspaceLink href={target('attention')}>Review {review.length} tickets</WorkspaceLink>
        )}
        <WorkspaceLink href={target('')}>
          Full statement <ArrowUpRight size={15} />
        </WorkspaceLink>
      </div>
    </div>
  );
}
const flightOptions = {
  ...statusNames,
  week: 'Flying next 7 days',
  attention: 'Review queue',
  exceptions: 'Exceptions',
  forecast7: 'Forecast · 7 days',
  forecast15: 'Forecast · 15 days',
  forecast30: 'Forecast · 30 days',
  forecast90: 'Forecast · 90 days',
};
const payOptions = {
  outstanding: 'Outstanding',
  overdue: 'Overdue',
  unpaid: 'Unpaid',
  partial: 'Part paid',
  paid: 'Settled',
  all: 'All balances',
};
const views = {
  party: 'By agent / customer',
  ticket: 'By ticket',
  travel: 'By travel date',
  sale: 'By group',
};
type View = keyof typeof views;
const initial = {
  flight: '',
  party: '',
  staff: '',
  search: '',
  airline: '',
  source: '',
  payment: 'outstanding',
  issueFrom: '',
  issueTo: '',
  travelFrom: '',
  travelTo: '',
  booking: '',
  kind: '',
  branch: '',
};
type Filters = typeof initial;
function filterRows(rows: Row[], f: Filters, asOf: string) {
  const text = f.search.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.payment === 'paid' ? !dec(r.balance).isZero() : f.payment !== 'all' && !open(r))
      return false;
    if (
      (f.payment === 'overdue' && r.due >= asOf) ||
      (f.payment === 'partial' && dec(r.paid).isZero()) ||
      (f.payment === 'unpaid' && !dec(r.paid).isZero())
    )
      return false;
    if (
      f.flight === 'attention'
        ? r.status !== 'review' && !matches(r, 'exceptions', asOf)
        : !matches(r, f.flight, asOf)
    )
      return false;
    if (
      (f.issueFrom && r.issue < f.issueFrom) ||
      (f.issueTo && r.issue > f.issueTo) ||
      (f.travelFrom && r.travel < f.travelFrom) ||
      (f.travelTo && r.travel > f.travelTo)
    )
      return false;
    if (
      (['airline', 'source', 'staff', 'branch', 'party', 'booking', 'kind'] as const).some(
        (k) => f[k] && r[k] !== f[k],
      )
    )
      return false;
    return (
      !text ||
      [r.name, r.groupName, r.phone, r.passenger, r.ticket, r.number, r.pnr, r.sector]
        .join(' ')
        .toLowerCase()
        .includes(text)
    );
  });
}
function exportRows(headers: string[], body: string[][], date: string) {
  const escape = (v: string) =>
    v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Flown Statement"><Table>' +
    [headers, ...body]
      .map(
        (r, i) =>
          '<Row>' +
          r
            .map((v, j) => {
              const numeric =
                i &&
                [
                  'Balance',
                  'Sales',
                  'Applied',
                  'Paid',
                  'Funded',
                  'Floating',
                  'Flown',
                  'Verify',
                  'Exceptions',
                  'Overdue',
                ].includes(headers[j] ?? '') &&
                /^-?[\d,]+\.\d\d$/.test(v);
              return (
                '<Cell><Data ss:Type="' +
                (numeric ? 'Number' : 'String') +
                '">' +
                escape(numeric ? v.replaceAll(',', '') : v) +
                '</Data></Cell>'
              );
            })
            .join('') +
          '</Row>',
      )
      .join('') +
    '</Table></Worksheet></Workbook>';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  a.download = 'Flown-' + date + '.xml';
  a.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
  }, 1000);
}

export function FlownStatement({ base }: { base: string }) {
  const ws = useCompany();
  const params = useSearchParams();
  const today = localDay(ws.timezone);
  const [date, setDate] = useState(() => {
    const d = params.get('asOf');
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today ? d : today;
  });
  const { q, save } = useFlights(date);
  const [f, setF] = useState<Filters>(() => ({
    ...initial,
    flight: params.get('flight') ?? '',
    party: params.get('party') ?? '',
    payment: params.get('payment') === 'overdue' ? 'overdue' : 'outstanding',
  }));
  const [mode, changeMode] = useState<View>(params.has('flight') || f.party ? 'ticket' : 'party');
  const [page, setPage] = useState(0);
  const [picks, select] = useState<Row[]>([]);
  const [reason, why] = useState('');
  const [state, mark] = useState<FlightChange['state']>('flown');
  const [working, setWorking] = useState(false);
  const [notice, message] = useState('');
  const report = q.data;
  const data = report?.rows;
  const rows = useMemo(() => {
    const matches = filterRows(data ?? [], f, date);
    if (mode !== 'sale') return matches;
    // Refund credits and commercial margin belong to the entire receipt.
    // A matching ticket brings in the whole group, even if some fares are settled.
    const receipts = new Set(
      matches.filter((r) => r.booking === 'GROUP' && r.line > 0).map((r) => r.sale),
    );
    return (data ?? []).filter((r) => r.line > 0 && receipts.has(r.sale));
  }, [data, f, date, mode]);
  const valid =
    (!f.issueTo || f.issueFrom <= f.issueTo) && (!f.travelTo || f.travelFrom <= f.travelTo);
  const list = useMemo(
    () =>
      mode === 'ticket'
        ? rows.map((r) => ({ id: keyOf(r), items: [r], first: r, total: dec(r.balance) }))
        : groupBy(rows, mode),
    [mode, rows],
  );
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const begin = () => {
      flushSync(() => {
        setPrinting(true);
      });
    };
    const done = () => {
      setPrinting(false);
    };
    window.addEventListener('beforeprint', begin);
    window.addEventListener('afterprint', done);
    return () => {
      window.removeEventListener('beforeprint', begin);
      window.removeEventListener('afterprint', done);
    };
  }, []);
  const size = printing ? Math.max(1, list.length) : 40;
  const end = Math.max(0, Math.ceil(list.length / size) - 1);
  const index = Math.min(end, page);
  const { caps, scope, timezone, company } = ws;
  const branch = scope.viewBranch ?? caps.branchView?.id;
  const verify = report?.canVerify && mode === 'ticket';
  function update(values: Partial<Filters>, view: View = mode) {
    setF({ ...f, ...values });
    setPage(0);
    select([]);
    changeMode(view);
    message('');
  }
  function dropdown(k: keyof Filters, label: string, options: Record<string, string>, all = true) {
    return (
      <label>
        {label}
        <select
          value={f[k]}
          onChange={(e) => {
            update({ [k]: e.target.value });
          }}
        >
          {all && <option value="">All</option>}
          {Object.entries(options).map(([id, name]) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function options(k: 'airline' | 'source' | 'party' | 'staff' | 'branch') {
    return Object.fromEntries(
      (data ?? [])
        .filter((r) => r[k])
        .map((r) => [r[k], k === 'party' ? r.name : r[k]] as const)
        .sort((a, b) => a[1].localeCompare(b[1])),
    );
  }
  function range(k: 'travelFrom' | 'travelTo' | 'issueFrom' | 'issueTo', label: string) {
    return (
      <label>
        {label}
        <DateInput
          type="date"
          value={f[k]}
          onChange={(e) => {
            update({ [k]: e.target.value });
          }}
        />
      </label>
    );
  }
  const showMargin = !!data?.some((r) => typeof r.margin === 'string');
  const fields =
    mode === 'sale'
      ? [
          'Group',
          'Receipt',
          'Customer',
          'Tickets',
          'Sales',
          'Collected',
          'Refund credit',
          'Balance',
          ...(showMargin ? ['Profit'] : []),
        ]
      : mode === 'ticket'
        ? [
            'Receipt',
            'Agent / customer',
            'Passenger',
            'Ticket',
            'PNR',
            'Carrier',
            'Source',
            'Issued by',
            'Issued',
            'Travel',
            'Due date',
            'Flight',
            'Payment',
            'Sales',
            'Applied',
            'Paid',
            'Balance',
          ]
        : [
            mode === 'party' ? 'Agent / customer' : 'Travel date',
            'Tickets',
            'Floating',
            'Flown',
            'Verify',
            'Exceptions',
            'Overdue',
            'Balance',
          ];
  const hasFunding = !!data?.some((r) => r.funded !== undefined);
  if (hasFunding) fields.push('Funded');
  function cells({ first: r, items, total }: (typeof list)[number]) {
    const values =
      mode === 'sale'
        ? [
            r.groupName?.length ? r.groupName : 'Unnamed group',
            r.number,
            r.name,
            String(items.length),
            money(sum(items, 'gross')),
            money(sum(items, 'paid')),
            typeof r.refundCredit !== 'string' ? '—' : exact(r.refundCredit),
            money(total),
            ...(showMargin ? [typeof r.margin !== 'string' ? '—' : exact(r.margin)] : []),
          ]
        : mode === 'ticket'
          ? [
              r.number,
              r.name,
              r.passenger,
              r.ticket,
              r.pnr,
              r.airline,
              r.source,
              r.staff,
              format(r.issue),
              format(r.travel),
              format(r.due),
              statusNames[r.status],
              r.status === 'credit'
                ? 'Credit'
                : !open(r)
                  ? 'Settled'
                  : r.due < date
                    ? 'Overdue'
                    : dec(r.paid).isZero()
                      ? 'Unpaid'
                      : 'Part paid',
              exact(r.gross),
              exact(r.applied),
              exact(r.paid),
              exact(r.balance),
            ]
          : [
              mode === 'party' ? r.name : format(r.travel),
              String(items.filter((i) => i.line > 0).length),
              ...['floating', 'flown', 'review', 'exceptions'].map((k) =>
                money(sum(items.filter((i) => matches(i, k, date)))),
              ),
              money(sum(items.filter((i) => open(i) && i.due < date))),
              money(total),
            ];
    return hasFunding ? [...values, money(sum(items, 'funded'))] : values;
  }
  const submit = async () => {
    setWorking(true);
    message('');
    try {
      await save({
        operation: crypto.randomUUID(),
        reason,
        state,
        selected: picks.map(({ sale, line, ticket, travel, version }) => ({
          sale,
          line,
          ticket,
          travel,
          version,
        })),
      });
      message('Recorded ' + String(picks.length) + ' ticket status changes.');
      select([]);
      why('');
    } catch {
      message('Unable to verify. Refresh and check the ticket, date and latest status.');
    } finally {
      setWorking(false);
    }
  };
  const canSelect = (r: Row) => !!r.line && r.status !== 'refunded';
  const eligible = list
    .slice(index * size, (index + 1) * size)
    .map((x) => x.first)
    .filter(canSelect);
  const picked = (r: Row) => picks.some((x) => keyOf(x) === keyOf(r));
  const currentPicks = picks.every((p) =>
    data?.some(
      (r) =>
        keyOf(r) === keyOf(p) &&
        r.ticket === p.ticket &&
        r.travel === p.travel &&
        r.version === p.version &&
        canSelect(r),
    ),
  );
  const tooEarly = (state === 'flown' || state === 'no-show') && picks.some((p) => p.travel > date);
  const selected = Object.entries(f)
    .filter(([, v]) => v)
    .map(([key, v]) => (key === 'party' ? options('party')[v] : v))
    .filter(Boolean)
    .join(' · ');
  const pages = (
    <div className={s.page}>
      <span>
        {list.length} rows · Page {index + 1} of {end + 1}
      </span>
      <button
        type="button"
        disabled={!index}
        onClick={() => {
          setPage(index - 1);
          select([]);
        }}
        aria-label="Previous page"
      >
        <ChevronLeft size={16} />
      </button>
      <button
        type="button"
        disabled={index === end}
        onClick={() => {
          setPage(index + 1);
          select([]);
        }}
        aria-label="Next page"
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
  return (
    <div className={s.root}>
      <ReportIdentity />
      <header className={s.top}>
        <div>
          <h1>
            <Plane size={24} />
            Flown Statement
          </h1>
          <p>
            {company.legalName} · {company.baseCurrency} · As of {format(date)} ·{' '}
            {caps.branchView?.choices.find((x) => x.id === branch)?.name ??
              (branch ? 'Selected branch' : 'All branches')}
          </p>
        </div>
        <div className={s.tools}>
          <Button
            variant="outline"
            disabled={q.isFetching || working}
            onClick={() => {
              select([]);
              void q.refetch();
            }}
          >
            <RefreshCw size={15} />
            Refresh
          </Button>
          <Button
            variant="outline"
            disabled={!rows.length || q.isError}
            onClick={() => {
              exportRows(fields, list.map(cells), date);
            }}
          >
            <Download size={15} />
            Excel
          </Button>
          <Button
            disabled={!rows.length || q.isError}
            onClick={() => {
              window.print();
            }}
          >
            <Printer size={15} />
            Print / PDF
          </Button>
        </div>
      </header>
      <section className={s.filters}>
        <div className={s.line}>
          <label>
            As of
            <DateInput
              type="date"
              required
              max={today}
              value={date}
              onChange={(e) => {
                const day = e.target.value;
                if (day && day <= today) {
                  setDate(day);
                  update({});
                }
              }}
            />
          </label>
          <label>
            Search
            <input
              type="search"
              value={f.search}
              onChange={(e) => {
                update({ search: e.target.value });
              }}
              placeholder="Receipt, group, ticket, PNR, name or phone"
            />
          </label>
          {dropdown('party', 'Agent / customer', options('party'))}
          {dropdown('flight', 'Flight status', flightOptions)}
          {dropdown('payment', 'Payment', payOptions, false)}
          <Button
            variant="outline"
            onClick={() => {
              update(initial, 'party');
              setDate(today);
            }}
          >
            Reset
          </Button>
        </div>
        <details>
          <summary>More filters</summary>
          <div className={s.more}>
            {range('issueFrom', 'Issued from')}
            {range('issueTo', 'Issued to')}
            {range('travelFrom', 'Travel from')}
            {range('travelTo', 'Travel to')}
            {!branch && dropdown('branch', 'Issuing branch', options('branch'))}
            {dropdown('kind', 'Customer type', { agent: 'Agent', direct: 'Walk-in' })}
            {dropdown('airline', 'Airline', options('airline'))}
            {dropdown('source', 'Source', options('source'))}
            {dropdown('staff', 'Issued by', options('staff'))}
            {dropdown('booking', 'Booking', { FIT: 'FIT', GROUP: 'Group' })}
          </div>
        </details>
        {!valid && <strong role="alert">Check the date range. Start must come before end.</strong>}
      </section>
      {report && !q.isError ? (
        <>
          <Cards
            rows={filterRows(report.rows, { ...f, flight: '' }, date)}
            day={date}
            link={(k, c) => (
              <button
                aria-pressed={f.flight === k}
                onClick={() => {
                  update({ flight: f.flight === k ? '' : k }, 'ticket');
                }}
              >
                {c}
              </button>
            )}
          />
          <section className={s.panel}>
            <div className={s.strip}>
              <div className={s.tabs}>
                {(Object.keys(views) as View[]).map((v) => (
                  <button
                    key={v}
                    aria-pressed={mode === v}
                    onClick={() => {
                      update(
                        v === 'sale'
                          ? { payment: 'all', booking: 'GROUP' }
                          : mode === 'sale'
                            ? { booking: '' }
                            : {},
                        v,
                      );
                    }}
                  >
                    {views[v]}
                  </button>
                ))}
              </div>
              <span>
                Filtered balance <strong>{money(sum(rows))}</strong>
              </span>
              <span>
                Overdue <b>{money(sum(rows.filter((r) => open(r) && r.due < date)))}</b>
              </span>
              {pages}
            </div>
            <p className={s.caption}>
              {views[mode]} · {selected}
              {mode === 'sale' && ' · Full receipt totals for matching groups'}
            </p>
            {verify && picks.length > 0 && (
              <div className={s.verify}>
                <b>{picks.length} selected</b>
                <label>
                  Flight outcome
                  <select
                    value={state}
                    onChange={(e) => {
                      mark(e.target.value as FlightChange['state']);
                    }}
                  >
                    {Object.entries(observations).map(([v, name]) => (
                      <option key={v} value={v}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Evidence or reason
                  <input
                    value={reason}
                    placeholder="How was this verified?"
                    maxLength={240}
                    onChange={(e) => {
                      why(e.target.value);
                    }}
                  />
                </label>
                <Button
                  disabled={working || reason.trim().length < 3 || tooEarly || !currentPicks}
                  onClick={() => void submit()}
                >
                  Record status
                </Button>
                <Button
                  variant="outline"
                  disabled={working}
                  onClick={() => {
                    select([]);
                  }}
                >
                  Clear
                </Button>
                {tooEarly && (
                  <span role="alert">Travel date has not arrived for all selected tickets.</span>
                )}
                {!currentPicks && (
                  <span role="alert">Selection changed. Select the tickets again.</span>
                )}
              </div>
            )}
            {notice && <p role="status">{notice}</p>}
            <div className={s.scroll}>
              <table>
                <thead>
                  <tr>
                    {verify && (
                      <th className={s.control}>
                        <input
                          type="checkbox"
                          aria-label="Select eligible tickets on page"
                          checked={eligible.length > 0 && eligible.every(picked)}
                          disabled={!eligible.length || working}
                          onChange={(e) => {
                            select(e.target.checked ? eligible : []);
                          }}
                        />
                      </th>
                    )}
                    {fields.map((k, i) => (
                      <th
                        key={k}
                        className={
                          i >= (mode === 'ticket' ? 13 : mode === 'sale' ? 3 : 1)
                            ? s.num
                            : undefined
                        }
                      >
                        {k}
                      </th>
                    ))}
                    <th className={s.control}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.slice(index * size, (index + 1) * size).map((item) => {
                    const { first: r, id } = item;
                    const detail = base + '/ticketing/' + r.sale;
                    return (
                      <tr key={id} data-picked={picked(r)}>
                        {verify && (
                          <td className={s.control}>
                            {canSelect(r) && (
                              <input
                                type="checkbox"
                                aria-label={'Select ticket ' + r.ticket}
                                disabled={working}
                                checked={picked(r)}
                                onChange={() => {
                                  select(
                                    picked(r)
                                      ? picks.filter((x) => keyOf(x) !== keyOf(r))
                                      : [...picks, r],
                                  );
                                }}
                              />
                            )}
                          </td>
                        )}
                        {cells(item).map((v, i) => (
                          <td
                            key={fields[i]}
                            className={
                              i >= (mode === 'ticket' ? 13 : mode === 'sale' ? 3 : 1)
                                ? s.num
                                : undefined
                            }
                          >
                            {i === 0 ? (
                              mode === 'ticket' || mode === 'sale' ? (
                                <WorkspaceLink href={detail}>{v}</WorkspaceLink>
                              ) : (
                                <button
                                  className={s.link}
                                  onClick={() => {
                                    update(
                                      mode === 'party'
                                        ? { party: r.party }
                                        : { travelFrom: r.travel, travelTo: r.travel },
                                      'ticket',
                                    );
                                  }}
                                >
                                  {v}
                                </button>
                              )
                            ) : mode === 'ticket' && i === 11 ? (
                              <span className={s.pill} data-state={r.status}>
                                {v}
                              </span>
                            ) : (
                              v || '—'
                            )}
                          </td>
                        ))}
                        <td className={s.control}>
                          {mode === 'travel' ? (
                            <button
                              className={s.link}
                              onClick={() => {
                                update({ travelFrom: r.travel, travelTo: r.travel }, 'ticket');
                              }}
                            >
                              View tickets
                            </button>
                          ) : (
                            <details>
                              <summary>{mode === 'ticket' ? 'Details' : 'Contact'}</summary>
                              <div className={s.actions}>
                                {mode === 'ticket' && (
                                  <span>
                                    {r.branch} · {r.sector} · {r.booking}
                                    {r.groupName && ' · ' + r.groupName}
                                  </span>
                                )}
                                {r.phone && (
                                  <a href={'tel:' + r.phone.replace(/[^+\d]/g, '')}>{r.phone}</a>
                                )}
                                <WorkspaceLink
                                  href={
                                    base +
                                    '/ticket-dashboard/' +
                                    r.party +
                                    '?asOf=' +
                                    date +
                                    '&to=' +
                                    date
                                  }
                                >
                                  Account statement
                                </WorkspaceLink>
                                {mode === 'ticket' &&
                                  open(r) &&
                                  caps.permissions.includes('travel.ticketing.collect') &&
                                  date === today && (
                                    <WorkspaceLink href={detail + '?receive=1'}>
                                      Receive payment
                                    </WorkspaceLink>
                                  )}
                                {!branch && (
                                  <EmailAction
                                    kind="flown"
                                    party={r.party}
                                    until={date}
                                    label="Email all open tickets"
                                  />
                                )}
                                {mode === 'ticket' &&
                                  r.history.map((h, i) => (
                                    <span key={i}>
                                      <b>{observations[h.state]}</b> · {h.by} ·{' '}
                                      {new Date(h.at).toLocaleString('en-GB', {
                                        timeZone: timezone,
                                      })}
                                      <br />
                                      {h.ticket} · {format(h.travel)} · {h.reason}
                                    </span>
                                  ))}
                              </div>
                            </details>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!list.length && <div className={s.state}>No matching tickets</div>}
            </div>
          </section>
          <footer className={s.strip}>
            <span>
              {branch ? 'Branch' : 'Company'} ticket balance <b>{exact(report.outstanding)}</b>
            </span>
            {report.ledger !== undefined && (
              <>
                <span>
                  Customer ledger <b>{exact(report.ledger)}</b>
                </span>
                <strong>
                  {dec(report.ledger).eq(dec(report.outstanding)) ? (
                    <>
                      <CheckCircle2 size={15} />
                      Matched
                    </>
                  ) : (
                    'Difference ' + money(dec(report.outstanding).minus(dec(report.ledger)))
                  )}
                </strong>
              </>
            )}
            <details>
              <summary>How to read this statement</summary>
              <p>
                Flight status is confirmed manually for each ticket. A past travel date moves an
                unconfirmed ticket to verification. Travel uses the recorded booking date or
                replacement itinerary. Paid and applied amounts are allocated across ticket prices
                on the same receipt. Applied includes refund offsets. Overdue follows the existing
                due date. Select All balances to include settled tickets and credits. The ledger
                check covers all company tickets before filters.
              </p>
              {hasFunding && (
                <p>
                  Funded estimates supplier payments above collections, capped at the open receipt
                  balance and split across outstanding tickets.
                </p>
              )}
            </details>
          </footer>
        </>
      ) : (
        <ReportState q={q} />
      )}
    </div>
  );
}
