'use client';
import { ReportIdentity } from '@/shared/print-header';
import { playFeedback } from '@/shared/sound-feedback';
import { flushSync } from 'react-dom';
import { useMemo, useState } from 'react';
import { Download, Printer, RefreshCw, ChartNoAxesCombined } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { commissionQuerySchema, type CommissionReport } from '@erp/contracts';
import { parseFinancialDecimal as dec, roundDecimal } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { PageHeading, Notice, Failure } from '@/shared/ui';
import { DateInput } from '@/shared/date-input';
import { localDay, exact, accountingDay } from '@/shared/format';
import { analyseTicket } from './ticket-pricing';
import s from './commission-tax.module.css';
type Row = ReturnType<typeof analyseTicket>;
type Amount = ReturnType<typeof dec>;
const amount = (v: Amount | null) => (v === null ? '—' : exact(roundDecimal(v, 2, 'half_up')));
const tags = { source: 'Source', carrier: 'Airline', branch: 'Branch', staff: 'Staff' } as const;
type Key = keyof typeof tags;
const keys = Object.keys(tags) as Key[];
function total(rows: Row[], get: (row: Row) => Amount | null) {
  let sum: Amount | null = null;
  for (const row of rows) {
    const v = get(row);
    if (v !== null) sum = (sum ?? dec('0')).plus(v);
  }
  return sum;
}
function csvCell(v: string) {
  const cell = /^[=+@\-\t\r]/.test(v) && !/^-\d+(\.\d+)?$/.test(v) ? "'" + v : v;
  return '"' + cell.replaceAll('"', '""') + '"';
}
export function CommissionTax({ base }: { base: string }) {
  const { company, scope, timezone } = useCompany();
  const bd = company.baseCurrency === 'BDT';
  const today = localDay(timezone);
  const [from, start] = useState(today.slice(0, 8) + '01');
  const [to, end] = useState(today);
  const [filter, choose] = useState<Partial<Record<Key, string>>>({});
  const [mode, method] = useState('');
  const [page, go] = useState(0);
  const branch = scope.viewBranch;
  const params = { from, to, ...(branch && { branch }) };
  const valid = commissionQuerySchema.safeParse(params).success;
  const report = useCompanyQuery<CommissionReport>(
    'travel/ticketing/commission-tax',
    params,
    valid,
  );
  const all = useMemo(() => report.data?.rows.map(analyseTicket) ?? [], [report.data]);
  const rows = useMemo(
    () =>
      all.filter(
        (r) =>
          (!mode || (r.pricing ? 'calculator' : 'manual') === mode) &&
          keys.every((k) => !filter[k] || filter[k] === r[k]),
      ),
    [all, filter, mode],
  );
  const calculated = rows.filter((r) => r.pricing);
  const columns: [string, (r: Row) => Amount | null][] = [
    ['Airline fare', (r) => (r.pricing ? dec(r.pricing.fare) : null)],
    ['Ticket tax', (r) => r.taxAmount],
    ['Sales excl. tax', (r) => r.beforeTax],
    ['Commission', (r) => r.commission],
    ['Ticket markup', (r) => r.markup],
    ['Service margin', (r) => r.servicesMargin],
    ...(bd ? ([['Est. AIT', (r: Row) => r.ait]] as [string, (r: Row) => Amount | null][]) : []),
    ['Supplier cost', (r) => r.costAmount],
    ['Selling', (r) => r.sale],
    ['Margin', (r) => r.margin],
    ['Refund gross', (r) => dec(r.refund)],
  ];
  const [printing, printAll] = useState(false);
  const size = 40;
  const last = Math.max(0, Math.ceil(rows.length / size) - 1);
  const current = Math.min(page, last);
  const shown = printing ? rows : rows.slice(current * size, current * size + size);
  const headers = [
    'Receipt',
    'Issue date',
    'Ticket',
    'Source',
    'Carrier',
    'Branch',
    'Staff',
    'Pricing',
    'Commission %',
    ...columns.map(([name]) => name),
    'Journal',
  ];
  function download() {
    const data = [
      headers,
      ...rows.map((r) => [
        r.receipt,
        r.day,
        r.ticket,
        r.source,
        r.carrier,
        r.branch,
        r.staff,
        r.pricing ? 'Calculator' : 'Manual / legacy',
        r.pricing?.commissionRate ?? '',
        ...columns.map(([, get]) => get(r)?.toFixed(4) ?? ''),
        r.journal ?? '',
      ]),
    ];
    const url = URL.createObjectURL(
      new Blob(['\uFEFF' + data.map((line) => line.map(csvCell).join(',')).join('\r\n')], {
        type: 'text/csv;charset=utf-8',
      }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'commission-tax-' + from + '-' + to + '.csv';
    a.click();
    playFeedback('exported');
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
  const ready = valid && !!report.data && !report.error;
  return (
    <div className={s.page}>
      <ReportIdentity />
      <PageHeading
        title="Commission & Tax Statement"
        subtitle={
          company.legalName + ' · ' + company.baseCurrency + ' · Posted receipts by issue date'
        }
        actions={
          <div className={s.actions}>
            <Button
              variant="outline"
              disabled={!valid || report.isFetching}
              onClick={() => {
                void report.refetch();
              }}
            >
              <RefreshCw size={15} /> Refresh
            </Button>
            <Button
              variant="outline"
              disabled={!ready || !rows.length}
              onClick={() => {
                flushSync(() => {
                  printAll(true);
                });
                window.print();
                printAll(false);
              }}
            >
              <Printer size={15} /> Print
            </Button>
            <Button disabled={!ready || !rows.length} onClick={download}>
              <Download size={15} /> Export CSV
            </Button>
          </div>
        }
      />
      <div className={s.filters}>
        <label>
          From
          <DateInput
            type="date"
            value={from}
            onChange={(e) => {
              start(e.target.value);
              go(0);
            }}
          />
        </label>
        <label>
          Through
          <DateInput
            type="date"
            value={to}
            onChange={(e) => {
              end(e.target.value);
              go(0);
            }}
          />
        </label>
        {keys.map((k) => (
          <label key={k}>
            {tags[k]}
            <select
              value={filter[k] ?? ''}
              onChange={(e) => {
                choose({ ...filter, [k]: e.target.value });
                go(0);
              }}
            >
              <option value="">All</option>
              {[...new Set(all.map((r) => r[k]).concat(filter[k] ? [filter[k]] : []))]
                .sort()
                .map((v) => (
                  <option key={v}>{v}</option>
                ))}
            </select>
          </label>
        ))}
        <label>
          Pricing
          <select
            value={mode}
            onChange={(e) => {
              method(e.target.value);
              go(0);
            }}
          >
            <option value="">All methods</option>
            <option value="calculator">Calculator</option>
            <option value="manual">Manual / legacy</option>
          </select>
        </label>
      </div>
      {!valid ? (
        <Notice title="Choose an issue period of up to 366 days." tone="error" />
      ) : report.error ? (
        <Failure error={report.error} />
      ) : !report.data ? (
        <Notice title="Reading posted tickets" />
      ) : (
        <>
          <div className={s.cards}>
            {(
              [
                ['Ticket sales', total(rows, (r) => r.sale) ?? dec('0')],
                ['Supplier cost', total(rows, (r) => r.costAmount) ?? dec('0')],
                ['Recorded commission', total(rows, (r) => r.commission)],
                ['Ticket tax', total(rows, (r) => r.taxAmount) ?? dec('0')],
                ['Gross margin', total(rows, (r) => r.margin) ?? dec('0')],
              ] as [string, Amount | null][]
            ).map(([title, value]) => (
              <div key={title}>
                <span>{title}</span>
                <strong>{amount(value)}</strong>
              </div>
            ))}
          </div>
          <section className={s.panel}>
            <h2>
              <ChartNoAxesCombined size={17} /> Ticket breakdown{' '}
              <span>
                {calculated.length} calculator · {rows.length - calculated.length} manual / legacy
              </span>
            </h2>
            <p>
              {accountingDay(from)} – {accountingDay(to)} · Latest corrected prices including
              services and reissues. Gross refunds are shown separately. Margin already includes
              commission.
            </p>
            <div className={s.scroll}>
              <table>
                <thead>
                  <tr>
                    <th>Receipt · Ticket</th>
                    <th>Source · Airline</th>
                    <th>Rate</th>
                    {columns.map(([title]) => (
                      <th key={title}>{title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id + r.ticket}>
                      <td>
                        <WorkspaceLink className="text-link" href={base + '/ticketing/' + r.id}>
                          {r.receipt}
                        </WorkspaceLink>
                        <small>
                          {r.ticket} · {accountingDay(r.day)}
                        </small>
                      </td>
                      <td>
                        {r.source} · {r.carrier}
                        <small>
                          {r.branch} · {r.staff}
                        </small>
                      </td>
                      <td>{r.pricing ? r.pricing.commissionRate + '%' : 'Manual / legacy'}</td>
                      {columns.map(([title, get]) => (
                        <td key={title}>{amount(get(r))}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {!!rows.length && (
                  <tfoot>
                    <tr>
                      <td colSpan={3}>All {rows.length} tickets</td>
                      {columns.map(([title, get]) => (
                        <td key={title}>{amount(total(rows, get))}</td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {!rows.length && <p>No posted tickets in this selection.</p>}
            {last > 0 && (
              <div className={s.actions}>
                <Button
                  variant="outline"
                  disabled={!current}
                  onClick={() => {
                    go(current - 1);
                  }}
                >
                  Previous
                </Button>
                Page {current + 1} of {last + 1}
                <Button
                  variant="outline"
                  disabled={current === last}
                  onClick={() => {
                    go(current + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            )}
            <p>
              — means unavailable. Fare, commission, markup and sales excluding ticket tax cover
              calculator tickets only. Manual ticket tax reflects recorded entries.{' '}
              {bd ? 'AIT is an estimate. ' : ''}This is a sales breakdown before refunds, separate
              from recognised income and tax returns.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
