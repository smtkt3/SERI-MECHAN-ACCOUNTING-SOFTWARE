'use client';
import { useState, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  type ControlArea,
  type ControlResult,
  controlCommandSchema,
  controlTitles,
  allowsSection,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { CalendarDays, RefreshCw, Search, ChevronRight, CheckCircle2 } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { PageHeading, Failure, Notice, Panel } from '@/shared/ui';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { exact, localDay, accountingDay } from '@/shared/format';
import { companyRecords, isBangladesh } from '@/shared/edition';
import {
  allowed,
  alert,
  aging,
  needsReview,
  stats,
  cashAmount,
  cashTotal,
  countDifference,
  type Row,
} from './model';
import { AssetJournal } from './asset-journal';
import { useCashPrint } from './cash-print';
import './controls.css';
import {
  CreditActivity,
  CreditBalances,
  CreditAmount,
  useCreditIndex,
} from '@/features/ticketing/party-credits';

const destinations = {
  'daily-cash': ['Cash Book', '/cash-book'],
  collections: ['Receive Vouchers', '/ticketing/receipt-vouchers'],
  'profit-leakage': ['Income & Expense', '/profit-loss'],
  'fixed-assets': ['Asset register', '/master-entry/asset'],
} as const;
const headings = {
  'daily-cash': [
    'Cash account',
    'Opening',
    'Cash in',
    'Cash out',
    'Corrections',
    'Expected',
    'Counted',
    'Variance',
  ],
  collections: ['Agent / customer', 'Receipt', 'Due date', 'Age', 'Collector', 'Balance'],
  'profit-leakage': ['Receipt', 'Sale date', 'Selling', 'Cost', 'Change', 'Posted margin'],
  'fixed-assets': ['Asset', 'Custodian', 'Next service', 'Cost', 'Depreciated', 'Book value'],
};
const empty = {
  'daily-cash': 'No active cash accounts. Set up a cash-in-hand account in Master Entry.',
  collections: 'No outstanding ticket receipts.',
  'profit-leakage': 'No posted ticket sales for these dates.',
  'fixed-assets': 'Add an asset in the register to begin.',
};
function values(r: Row, staff: string) {
  if ('opening' in r)
    return [
      r.name,
      cashAmount(r.opening),
      cashAmount(r.received),
      cashAmount(r.paid),
      cashAmount(r.adjustment),
      cashAmount(r.expected),
      r.counted ? cashAmount(r.counted) : '—',
      r.variance ? cashAmount(r.variance) : '—',
    ];
  if ('balance' in r)
    return [
      r.name,
      r.reference,
      accountingDay(r.due),
      r.days ? String(r.days) + ' d' : 'Current',
      staff,
      exact(r.balance),
    ];
  if ('book' in r)
    return [
      r.name,
      staff,
      r.due ? accountingDay(r.due) : '—',
      exact(r.cost),
      exact(r.depreciated),
      exact(r.book),
    ];
  return [
    r.reference,
    accountingDay(r.day),
    exact(r.selling),
    exact(r.cost),
    exact(r.impact),
    exact(r.margin),
  ];
}
export function Controls({
  base,
  area,
  synthetic = false,
}: {
  base: string;
  area: ControlArea;
  synthetic?: boolean;
}) {
  const { caps, generation } = useCompany();
  const params = useSearchParams();
  if (!allowed(caps, area)) return <Notice title="Company access required" />;
  if (isBangladesh && !companyRecords(generation))
    return <Notice title="Switch to Company records for finance controls" />;
  return (
    <Register
      key={base + area + (caps.branchView?.id ?? 'all') + params.toString()}
      base={base}
      area={area}
      synthetic={synthetic}
      task={params.get('task')}
      initialReview={params.get('review') === '1'}
    />
  );
}
function Register({
  base,
  area,
  task,
  initialReview,
  synthetic,
}: {
  synthetic: boolean;
  base: string;
  area: ControlArea;
  task: string | null;
  initialReview: boolean;
}) {
  const { caps, company, timezone, generation, scope, refreshAfterChange } = useCompany();
  const today = localDay(timezone),
    path = 'business/controls/' + area,
    profit = area === 'profit-leakage';
  const requestedDay = useSearchParams().get('asOf');
  const [day, setDay] = useState(
      area === 'daily-cash' &&
        requestedDay &&
        /^\d{4}-\d\d-\d\d$/.test(requestedDay) &&
        requestedDay <= today
        ? requestedDay
        : today,
    ),
    [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [review, setReview] = useState(initialReview),
    [search, searchFor] = useState(''),
    [bucket, setBucket] = useState('');
  const [selected, pick] = useState<string>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [info, setInfo] = useState('');
  const pending = useRef(false);
  const [limit, setLimit] = useState(50);
  const credits = useCreditIndex(area === 'collections');
  const valid = !!day && day <= today && (!profit || (!!from && from <= day));
  const query = useCompanyQuery<ControlResult>(
    path,
    profit ? { from, asOf: day } : area === 'daily-cash' ? { asOf: day } : {},
    valid,
  );
  const data = query.data;
  const [label, target] = destinations[area];
  function choose(id: string) {
    pick(id);
    setInfo('');
    setError(undefined);
  }
  async function save(input: unknown) {
    if (pending.current) return;
    const cmd = controlCommandSchema.safeParse(input);
    if (!cmd.success) {
      setInfo('Check the required fields and use a valid amount.');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setInfo('');
    try {
      await erp(generation, path, scope, {}, { method: 'POST', body: cmd.data });
      await refreshAfterChange(path);
      setInfo('Saved');
    } catch (e) {
      setError(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const name = (id: string | null) => data?.staff.find((s) => s.id === id)?.name ?? 'Unassigned';
  const rows: Row[] = data?.rows ?? [];
  const flags = rows.filter((r) => needsReview(r, today));
  const shown = (review ? flags : rows).filter(
    (r) =>
      (!bucket || ('balance' in r && aging(r) === bucket)) &&
      [
        r.name,
        'reference' in r ? r.reference : '',
        'staff' in r ? name(r.staff) : '',
        alert(r, today),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const print = useCashPrint(
    day,
    area === 'daily-cash',
    valid && !busy && !query.error && !query.isFetching && !!data?.rows.length,
    synthetic,
  );
  const focus = selected
    ? shown.find((r) => r.id === selected)
    : (shown.find((r) => task && 'task' in r && r.task === task) ?? shown[0]);
  return (
    <div className={print.paper ? 'ctl stack financial-report' : 'ctl stack'}>
      {print.paper}
      {print.issue && (
        <Notice title="Unable to verify or print the cash closing. Refresh and try again." />
      )}
      <PageHeading
        title={controlTitles[area]}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          <>
            {print.button}
            {!profit && (
              <Button asChild variant="outline">
                <WorkspaceLink href={base + '/calendar'}>
                  <CalendarDays size={16} />
                  Calendar
                </WorkspaceLink>
              </Button>
            )}
            <Button asChild variant="outline">
              <WorkspaceLink href={base + target}>{label}</WorkspaceLink>
            </Button>
          </>
        }
      />
      {area === 'collections' && <CreditBalances base={base} />}
      {area === 'daily-cash' && !caps.branchView?.id && valid && (
        <CreditActivity base={base} day={day} cashOnly />
      )}
      <div className="ctl-bar">
        <label className="ctl-search">
          <Search size={16} />
          <input
            aria-label="Find records"
            placeholder="Search records"
            value={search}
            onChange={(e) => {
              searchFor(e.target.value);
              pick(undefined);
            }}
          />
        </label>
        {(area === 'daily-cash' || profit) && (
          <>
            {profit && (
              <label>
                From
                <DateInput
                  type="date"
                  value={from}
                  max={day}
                  onChange={(e) => {
                    setFrom(e.target.value);
                  }}
                />
              </label>
            )}
            <label>
              {profit ? 'To' : 'Closing date'}
              <DateInput
                type="date"
                value={day}
                max={today}
                onChange={(e) => {
                  setDay(e.target.value);
                  choose('');
                }}
              />
            </label>
          </>
        )}
        {area === 'collections' && (
          <select
            aria-label="Days overdue"
            value={bucket}
            onChange={(e) => {
              setBucket(e.target.value);
              pick(undefined);
            }}
          >
            <option value="">All ages</option>
            {['Current', '1–30', '31–60', '61–90', '91+'].map((b) => (
              <option key={b} value={b}>
                {b}
                {b === 'Current' ? '' : ' days'}
              </option>
            ))}
          </select>
        )}
        <Button
          variant={review ? undefined : 'outline'}
          aria-pressed={review}
          onClick={() => {
            setReview(!review);
            choose('');
          }}
        >
          Needs review · {flags.length}
        </Button>
        <Button
          variant="outline"
          aria-label="Refresh"
          disabled={!valid || busy || query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw size={16} />
        </Button>
      </div>
      {!valid ? (
        <Notice title="Choose valid dates through today" />
      ) : query.error ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !data ? (
        <Notice title="Reading company records" />
      ) : (
        <>
          <div className="ctl-stats">
            {stats(data).map(([k, v]) => (
              <div key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </div>
            ))}
          </div>
          <Panel
            title={String(shown.length) + ' ' + (shown.length === 1 ? 'record' : 'records')}
            aside={
              profit
                ? 'Posted journals · selected sale dates'
                : data.area === 'daily-cash'
                  ? 'Net corrections · ' + cashTotal(data.rows.map((r) => r.adjustment))
                  : undefined
            }
          >
            <div className="table-region">
              <table className="ctl-grid" data-area={area}>
                <thead>
                  <tr>
                    {headings[area].map((h, i) => (
                      <th
                        key={h}
                        style={area === 'daily-cash' && i > 0 ? { textAlign: 'right' } : undefined}
                      >
                        {h}
                      </th>
                    ))}
                    <th>Status</th>
                    <th aria-label="Details" />
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, limit).map((r) => (
                    <tr
                      key={r.id}
                      className={r.id === focus?.id ? 'ctl-active' : ''}
                      onClick={() => {
                        choose(r.id);
                      }}
                    >
                      {values(r, 'staff' in r ? name(r.staff) : '').map((v, i) => (
                        <td
                          key={headings[area][i]}
                          style={
                            area === 'daily-cash' && i > 0 ? { textAlign: 'right' } : undefined
                          }
                        >
                          {i === 0 ? (
                            <button
                              type="button"
                              className="text-link"
                              onClick={() => {
                                choose(r.id);
                              }}
                            >
                              {v}
                            </button>
                          ) : (
                            v
                          )}
                          {area === 'collections' && i === 0 && 'party' in r && (
                            <CreditAmount
                              base={base}
                              party={r.party}
                              amount={credits.parties.get(r.party)}
                            />
                          )}
                        </td>
                      ))}
                      <td>
                        <span className={needsReview(r, today) ? 'ctl-flag' : 'ctl-status'}>
                          {alert(r, today)}
                        </span>
                      </td>
                      <td>
                        <ChevronRight size={15} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {shown.length > limit && (
              <Button
                variant="outline"
                onClick={() => {
                  setLimit(limit + 50);
                }}
              >
                Show more
              </Button>
            )}
            {!shown.length && (
              <div className="ctl-empty">
                <CheckCircle2 size={18} />
                {rows.length ? 'No matches for these filters.' : empty[area]}
              </div>
            )}
          </Panel>
          {info && <div role="status">{info}</div>}
          {error !== undefined && (
            <Failure
              error={error}
              retry={() => {
                setError(undefined);
                void query.refetch();
              }}
            />
          )}
          {focus && (
            <Detail
              key={focus.id + String(focus.version) + day + ('state' in focus ? focus.state : '')}
              row={focus}
              data={data}
              base={base}
              save={save}
              busy={busy}
            />
          )}
          {data.events.length > 0 && (
            <details className="ctl-events">
              <summary>Recent activity · {data.events.length}</summary>
              {data.events.map((e) => (
                <p key={e.id}>
                  {e.at.slice(0, 10)} · {e.actor} · <b>{e.action}</b> ·{' '}
                  {rows.find((r) => r.id === e.source)?.name} {e.detail} {e.note}
                </p>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}
export function Detail({
  row: r,
  data,
  base,
  save,
  busy,
}: {
  row: Row;
  data: ControlResult;
  base: string;
  save: (input: unknown) => Promise<void>;
  busy: boolean;
}) {
  const { caps } = useCompany();
  const canWrite =
    caps.permissions.includes('accounting.journal.create') &&
    !caps.roles.includes('external_auditor') &&
    (!caps.sectionAccess ||
      ('book' in r
        ? allowsSection(caps.sectionAccess, '/master-entry/asset', 'edit')
        : allowsSection(caps.sectionAccess, '/journals', 'create')));
  const [note, setNote] = useState(''),
    [value, amount] = useState(''),
    [staff, assign] = useState(('staff' in r ? r.staff : null) ?? data.actor);
  const [due, schedule] = useState(
    'balance' in r
      ? r.next && r.next >= data.today
        ? r.next
        : data.today
      : 'book' in r
        ? (r.due ?? '')
        : '',
  );
  const [promiseDate, promiseOn] = useState(
    'balance' in r && r.promisedOn && r.promisedOn >= data.today ? r.promisedOn : '',
  );
  const [escalate, flag] = useState('balance' in r && r.state === 'Escalated');
  const [journal, number] = useState(''),
    [line, select] = useState('1'),
    [kind, classify] = useState('Bank charge');
  const [warning, warn] = useState('');
  const basic = { source: r.id, version: r.version, note };
  function send(fields: object) {
    warn('');
    void save({ ...basic, ...fields, operationId: crypto.randomUUID() });
  }
  const staffSelect = (title: string) => (
    <label>
      {title}
      <select
        value={staff}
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
  );
  const notes = (
    <label className="ctl-note">
      Note
      <input
        value={note}
        maxLength={350}
        onChange={(e) => {
          setNote(e.target.value);
        }}
        placeholder="Reason or supporting reference"
      />
    </label>
  );
  const date = (text: string) => (
    <label>
      {text}
      <DateInput
        type="date"
        min={data.today}
        value={due}
        onChange={(e) => {
          schedule(e.target.value);
        }}
      />
    </label>
  );
  const price = (text: string) => (
    <label>
      {text}
      <DecimalInput
        value={value}
        onChange={(e) => {
          amount(e.target.value);
        }}
        inputMode="decimal"
      />
    </label>
  );
  const difference = 'opening' in r ? countDifference(r.expected, value) : null;
  function sendCount() {
    if (!('opening' in r)) return;
    if (difference === null) {
      warn('Enter the physical cash count to two decimal places.');
      return;
    }
    if (!difference.isZero() && !note.trim()) {
      warn(
        'Explain the difference of ' + cashAmount(difference.toFixed()) + ' before handing over.',
      );
      return;
    }
    send({ action: 'count', counted: value, day: r.day, staff, stamp: r.stamp });
  }
  const canReview =
    caps.permissions.includes('accounting.journal.approve') &&
    (!caps.sectionAccess || allowsSection(caps.sectionAccess, '/journals', 'create'));
  return (
    <Panel
      title={r.name}
      aside={
        'reference' in r ? (
          <WorkspaceLink
            className="text-link"
            href={base + '/ticketing/' + ('document' in r ? r.document : r.id)}
          >
            {r.reference} · Open receipt
          </WorkspaceLink>
        ) : undefined
      }
    >
      <div className="ctl-detail">
        {'note' in r && r.note && <div>Latest note · {r.note}</div>}
        {'opening' in r && (
          <>
            <div>
              Expected <b>{cashAmount(r.expected)}</b> · Counted{' '}
              {r.counted ? cashAmount(r.counted) : '—'} · Variance{' '}
              {r.variance ? cashAmount(r.variance) : '—'} · Handover to{' '}
              {data.staff.find((s) => s.id === r.staff)?.name ?? '—'}
            </div>
            {r.state === 'In review' ? (
              r.maker === data.actor || !canReview ? (
                <span>Waiting for independent approval</span>
              ) : (
                <div className="ctl-fields">
                  {notes}
                  <Button
                    variant="outline"
                    disabled={busy || !note.trim()}
                    onClick={() => {
                      send({ action: 'return', day: r.day, stamp: r.stamp });
                    }}
                  >
                    Return for recount
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => {
                      send({ action: 'approve', day: r.day, stamp: r.stamp });
                    }}
                  >
                    Approve count
                  </Button>
                </div>
              )
            ) : (
              r.state !== 'Approved' &&
              canWrite && (
                <div className="ctl-fields">
                  {price('Cash counted')}
                  {difference !== null && (
                    <small role="status">
                      Difference · {cashAmount(difference.toFixed())}
                      {!difference.isZero() && ' · Explain in Note'}
                    </small>
                  )}
                  {staffSelect('Hand over to')}
                  {notes}
                  <Button disabled={busy || !value} onClick={sendCount}>
                    Submit count
                  </Button>
                </div>
              )
            )}
            <small>
              Expected = opening + cash in − cash out + corrections. Approval records a count.
              Differences require a separate reviewed journal.
            </small>
          </>
        )}
        {'balance' in r && (
          <>
            <div>
              Outstanding <b>{exact(r.balance)}</b> · Customer total {exact(r.exposure)} · Credit
              limit {r.limit ? exact(r.limit) : '—'} · Next call{' '}
              {r.next ? accountingDay(r.next) : '—'} · Promised {r.promise ? exact(r.promise) : '—'}{' '}
              {r.promisedOn && accountingDay(r.promisedOn)}
            </div>
            {canWrite && (
              <div className="ctl-fields">
                {staffSelect('Collector')}
                {date('Next follow-up')}
                {price('Promise amount · optional')}
                {value && (
                  <label>
                    Promised payment date
                    <DateInput
                      type="date"
                      min={data.today}
                      value={promiseDate || due}
                      onChange={(e) => {
                        promiseOn(e.target.value);
                      }}
                    />
                  </label>
                )}
                {notes}
                <label className="ctl-check">
                  <input
                    type="checkbox"
                    checked={escalate}
                    onChange={(e) => {
                      flag(e.target.checked);
                    }}
                  />
                  Escalate
                </label>
                <Button
                  disabled={busy || !due}
                  onClick={() => {
                    if (escalate && !note.trim()) {
                      warn('Add the reason for escalation.');
                      return;
                    }
                    if (
                      value &&
                      (!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(value) ||
                        decimal(r.balance).lt(value) ||
                        decimal(value).isZero())
                    ) {
                      warn('Promise must be positive and within the open balance.');
                      return;
                    }
                    send({
                      action: 'follow',
                      party: r.party,
                      staff,
                      due,
                      promise: value || null,
                      ...(value && { promisedOn: promiseDate || due }),
                      balance: r.balance,
                      escalate,
                    });
                  }}
                >
                  Save follow-up
                </Button>
              </div>
            )}
            {caps.permissions.includes('travel.ticketing.collect') && (
              <WorkspaceLink className="text-link" href={base + '/ticketing/' + r.document}>
                Collect from receipt →
              </WorkspaceLink>
            )}
          </>
        )}
        {'book' in r && data.area === 'fixed-assets' && (
          <>
            <div>
              Purchased {accountingDay(r.purchased)} · Annual rate{' '}
              {r.rate.replace(/\.?0+$/, '') || '0'}% · Monthly estimate {exact(r.monthly)} · Last
              depreciation {r.last ? accountingDay(r.last) : '—'}
            </div>
            {canWrite && r.state !== 'Disposed' && (
              <div className="ctl-fields">
                {staffSelect('Custodian')}
                {date('Next service · optional')}
                {notes}
                <Button
                  disabled={busy}
                  onClick={() => {
                    send({
                      action: 'assign',
                      staff,
                      due: due || null,
                      assetVersion: r.assetVersion,
                    });
                  }}
                >
                  Save assignment
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !note.trim()}
                  onClick={() => {
                    send({
                      action: 'service',
                      staff,
                      due: due || null,
                      assetVersion: r.assetVersion,
                    });
                  }}
                >
                  Record service
                </Button>
              </div>
            )}
            {r.entries.map((e) => (
              <WorkspaceLink
                className="text-link"
                key={e.workflow}
                href={base + '/journals/' + e.workflow}
              >
                {accountingDay(e.day)} · {e.kind} · {exact(e.amount)} · {e.number ?? 'Open journal'}{' '}
                · {e.state}
              </WorkspaceLink>
            ))}
            {canWrite && allowsSection(caps.sectionAccess, '/journals', 'create') && (
              <AssetJournal base={base} asset={r} data={data} />
            )}
          </>
        )}
        {'margin' in r && (
          <>
            <div>
              Original margin <b>{exact(r.original)}</b> · Customer credits {exact(r.credits)} ·
              Supplier recovery {exact(r.recovered)} · Linked adjustments {exact(r.adjustments)} ·
              Posted margin <b>{exact(r.margin)}</b>
            </div>
            {r.evidence.map((e) => (
              <div className="ctl-evidence" key={e.event ?? e.journal}>
                <WorkspaceLink className="text-link" href={base + '/posted/' + e.journal}>
                  {e.number} · {e.label}
                </WorkspaceLink>
                <strong>{exact(e.amount)}</strong>
                {e.event && canWrite && (
                  <Button
                    variant="outline"
                    disabled={!note.trim() || busy}
                    onClick={() => {
                      send({ action: 'unlink', event: e.event });
                    }}
                  >
                    Unlink
                  </Button>
                )}
              </div>
            ))}
            {canWrite && (
              <>
                <div className="ctl-fields">
                  <label>
                    Additional evidence
                    <select
                      value={kind}
                      onChange={(e) => {
                        classify(e.target.value);
                      }}
                    >
                      {['Bank charge', 'Commission', 'Supplier adjustment', 'Other'].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Posted journal no.
                    <input
                      value={journal}
                      onChange={(e) => {
                        number(e.target.value);
                      }}
                    />
                  </label>
                  <label>
                    Line no.
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={line}
                      onChange={(e) => {
                        select(e.target.value);
                      }}
                    />
                  </label>
                  {notes}
                  <Button
                    disabled={busy || !note.trim() || !journal || !line}
                    onClick={() => {
                      send({ action: 'link', kind, journal, line: parseInt(line, 10) });
                    }}
                  >
                    Link line
                  </Button>
                </div>
                <small>
                  Link a whole income or expense line to one sale. Add a note to link or unlink.
                  These actions never post journals.
                </small>
              </>
            )}
          </>
        )}
        {warning && <div role="alert">{warning}</div>}
      </div>
    </Panel>
  );
}
