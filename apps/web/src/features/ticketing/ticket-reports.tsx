'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Filter, Printer, RefreshCw } from 'lucide-react';
import { Button } from '@erp/ui/button';
import type { TicketDashboard, TicketBalanceRow, TicketStatement } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { ticketPath } from './ticketing-data';

interface Dates {
  asOf: string;
  from: string;
  to: string;
}
const queryString = (dates: Dates) => '?' + new URLSearchParams({ ...dates }).toString();

function BalanceRows({
  rows,
  base,
  currency,
  dates,
  label,
}: {
  rows: TicketBalanceRow[];
  base: string;
  currency: string;
  dates: Dates;
  label: string;
}) {
  if (!rows.length)
    return (
      <div className="ticket-inset">
        <p className="muted">No outstanding balances for this date.</p>
      </div>
    );
  return (
    <div className="table-region" tabIndex={0} aria-label={label}>
      <table>
        <thead>
          <tr>
            <th>Counterparty</th>
            <th className="amount">Outstanding · {currency}</th>
            <th className="amount">Overdue · {currency}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <a
                  className="text-link"
                  href={base + '/ticket-dashboard/' + row.id + queryString(dates)}
                >
                  {row.name}
                </a>
                <br />
                <small className="muted">{row.code}</small>
              </td>
              <td className="amount">{exact(row.balance)}</td>
              <td className="amount">{exact(row.overdue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function TicketReports({ base, id }: { base: string; id?: string }) {
  const { caps, timezone, company } = useCompany();
  const params = useSearchParams();
  const today = localDay(timezone);
  const [fields, setFields] = useState<Dates>(() => ({
    asOf: params.get('asOf') ?? today,
    from: params.get('from') ?? today.slice(0, 4) + '-01-01',
    to: params.get('to') ?? today,
  }));
  const [dates, setDates] = useState(fields);
  const [cursors, setCursors] = useState<string[]>([]);
  const [afterPayables, setAfterPayables] = useState(false);
  const allowed = caps.permissions.includes('travel.reporting.read');
  const dashboard = useCompanyQuery<TicketDashboard>(
    ticketPath + '/reports/dashboard',
    { ...dates },
    allowed && !id,
  );
  const reportView =
    id === 'receivables' || id === 'payables' ? '/reports/' + id : '/statements/' + (id ?? '');
  const statement = useCompanyQuery<TicketStatement>(
    ticketPath + reportView,
    { ...dates, ...(cursors.at(-1) ? { cursor: cursors.at(-1) ?? '' } : {}) },
    allowed && Boolean(id),
  );
  if (!allowed)
    return (
      <Notice title="Access restricted" tone="error">
        This role cannot view ticketing balances or statements.
      </Notice>
    );
  const state = id ? statement : dashboard;
  const data = dashboard.data;
  const page = statement.data;
  const currency = data?.currency ?? page?.currency ?? company.baseCurrency;
  const title =
    id === 'receivables'
      ? 'Customer receivables'
      : id === 'payables'
        ? 'Supplier payables'
        : id
          ? 'Counterparty statement'
          : 'Ticketing dashboard';
  const amount = (value: string) => (data?.configured ? exact(value) : '—');
  return (
    <div className="stack">
      {id && (
        <a className="text-link" href={base + '/ticket-dashboard' + queryString(dates)}>
          ← Ticketing dashboard
        </a>
      )}
      <PageHeading
        title={title}
        subtitle={company.legalName + ' · ' + currency}
        actions={
          id && (
            <Button
              variant="outline"
              onClick={() => {
                window.print();
              }}
            >
              <Printer size={16} /> Print
            </Button>
          )
        }
      />
      <Panel title="Reporting dates">
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            setDates(fields);
            setCursors([]);
          }}
        >
          <label>
            Balance as of
            <input
              type="date"
              required
              value={fields.asOf}
              onChange={(event) => {
                setFields({ ...fields, asOf: event.target.value });
              }}
            />
          </label>
          <label>
            Activity from
            <input
              type="date"
              required
              value={fields.from}
              onChange={(event) => {
                setFields({ ...fields, from: event.target.value });
              }}
            />
          </label>
          <label>
            Activity to
            <input
              type="date"
              required
              value={fields.to}
              onChange={(event) => {
                setFields({ ...fields, to: event.target.value });
              }}
            />
          </label>
          <Button type="submit">
            <Filter size={15} /> Apply dates
          </Button>
        </form>
      </Panel>
      {state.isPending && <Notice title="Loading balances" />}
      {state.error &&
        (state.error instanceof ApiError && state.error.code === 'TICKET_REPORT_STALE' ? (
          <Notice title="The report changed" tone="warning">
            <p>New financial activity changed this report.</p>
            <Button
              variant="outline"
              onClick={() => {
                setCursors([]);
                void state.refetch();
              }}
            >
              <RefreshCw size={15} /> Refresh from first page
            </Button>
          </Notice>
        ) : (
          <Failure error={state.error} />
        ))}
      {!id && data && (
        <>
          {!data.configured && (
            <Notice title="Reporting configuration incomplete" tone="warning">
              {data.missing.join(', ')}
            </Notice>
          )}
          {data.configured && !data.complete && (
            <Notice title="Control reconciliation difference" tone="warning">
              The subledger does not explain the complete GL balance. Rankings show recorded
              documents and are incomplete.
            </Notice>
          )}
          <div className="ticket-metrics">
            <Panel title="Cash & Bank Balance">
              <div className="ticket-metric" data-testid="ticket-cash">
                {amount(data.cashBankBalance)}
              </div>
              <div className="ticket-breakdown">
                {data.cashAccounts.map((a) => (
                  <div key={a.id}>
                    <span>{a.name}</span>
                    <b>{exact(a.balance)}</b>
                  </div>
                ))}
              </div>
            </Panel>
            <Panel title="Customer Receivables">
              <div className="ticket-metric" data-testid="ticket-ar">
                {amount(data.customerReceivables)}
              </div>
              <div className="ticket-inset muted">
                Eligible unpaid customer and B2B agent documents.
              </div>
            </Panel>
            <Panel title="Outstanding Payables">
              <div className="ticket-metric" data-testid="ticket-ap">
                {amount(data.outstandingPayables)}
              </div>
              <div className="ticket-inset muted">Recorded ticket supplier obligations.</div>
            </Panel>
            <Panel title={afterPayables ? 'Net After Payables' : 'Total Balance'}>
              <div className="ticket-metric" data-testid="ticket-total">
                {amount(afterPayables ? data.netAfterPayables : data.totalBalance)}
              </div>
              <div className="ticket-switch" role="group" aria-label="Balance view">
                <button
                  type="button"
                  aria-pressed={!afterPayables}
                  onClick={() => {
                    setAfterPayables(false);
                  }}
                >
                  Before Payables
                </button>
                <button
                  type="button"
                  aria-pressed={afterPayables}
                  onClick={() => {
                    setAfterPayables(true);
                  }}
                >
                  After Payables
                </button>
              </div>
              <div className="ticket-inset muted">
                {afterPayables
                  ? 'Cash & bank + customer receivables − outstanding payables'
                  : 'Cash & bank + customer receivables'}
              </div>
            </Panel>
            <Panel title="Total Ticket Sales">
              <div className="ticket-metric" data-testid="ticket-selling">
                {exact(data.sales.amount)}
              </div>
              <div className="ticket-inset">
                <strong data-testid="ticket-count">{data.sales.count}</strong> issued tickets ·
                Activity dates
              </div>
            </Panel>
            <Panel title="Cash collection activity">
              <div className="ticket-metric" data-testid="ticket-collected">
                {exact(data.collections.amount)}
              </div>
              <div className="ticket-inset">
                <strong>{data.collections.count}</strong> posted cash and bank vouchers · Activity
                dates
              </div>
            </Panel>
          </div>
          <Panel
            title="Control reconciliation"
            aside={<span className="muted">GL minus recorded open items</span>}
          >
            <div className="table-region" tabIndex={0} aria-label="Control reconciliation rows">
              <table>
                <thead>
                  <tr>
                    <th>Control</th>
                    <th className="amount">GL balance</th>
                    <th className="amount">Subledger balance</th>
                    <th className="amount">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Customer receivables</td>
                    <td className="amount">{exact(data.reconciliation.arGl)}</td>
                    <td className="amount">{exact(data.customerReceivables)}</td>
                    <td className="amount">{exact(data.reconciliation.arDifference)}</td>
                  </tr>
                  <tr>
                    <td>Supplier payables</td>
                    <td className="amount">{exact(data.reconciliation.apGl)}</td>
                    <td className="amount">{exact(data.outstandingPayables)}</td>
                    <td className="amount">{exact(data.reconciliation.apDifference)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Panel>
          <div className="split ticket-ranks">
            <Panel
              title="Top 100 Receivables"
              aside={
                <a
                  className="text-link"
                  href={base + '/ticket-dashboard/receivables' + queryString(dates)}
                >
                  View all <ArrowRight size={13} />
                </a>
              }
            >
              <BalanceRows
                rows={data.receivables}
                base={base}
                dates={dates}
                currency={currency}
                label="Top customer balances"
              />
            </Panel>
            <Panel
              title="Top 15 Payables"
              aside={
                <a
                  className="text-link"
                  href={base + '/ticket-dashboard/payables' + queryString(dates)}
                >
                  View all <ArrowRight size={13} />
                </a>
              }
            >
              <BalanceRows
                rows={data.payables}
                base={base}
                dates={dates}
                currency={currency}
                label="Top supplier balances"
              />
            </Panel>
          </div>
          <Panel
            title="Due List"
            aside={<span className="muted">Earliest 50 due on or before balance date</span>}
          >
            {!data.due.length ? (
              <div className="ticket-inset muted">No open documents due as of this date.</div>
            ) : (
              <div className="table-region" tabIndex={0} aria-label="Due documents">
                <table>
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>Counterparty</th>
                      <th>Type</th>
                      <th>Due date</th>
                      <th className="amount">Remaining · {currency}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.due.map((row) => (
                      <tr key={row.itemId}>
                        <td>
                          <a className="text-link" href={base + '/ticketing/' + row.documentId}>
                            {row.documentNumber}
                          </a>
                        </td>
                        <td>{row.name}</td>
                        <td>{row.kind}</td>
                        <td>{accountingDay(row.dueDate)}</td>
                        <td className="amount">{exact(row.remaining)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <p className="muted">Management measures · {data.inclusion}</p>
        </>
      )}
      {id && page && (
        <>
          {!page.complete && (
            <Notice title="Statement coverage incomplete" tone="warning">
              Recorded source documents do not explain the full control balance or a required
              mapping is missing.
            </Notice>
          )}
          {page.party ? (
            <Panel title={page.party.name} aside={<span className="muted">{page.party.code}</span>}>
              <div className="ticket-customer-strip">
                <span>
                  Opening <b>{exact(page.opening ?? '0')}</b>
                </span>
                <span>
                  Activity debit <b>{exact(page.activityDebit ?? '0')}</b>
                </span>
                <span>
                  Activity credit <b>{exact(page.activityCredit ?? '0')}</b>
                </span>
                <span>
                  Balance as of {accountingDay(page.asOf)}{' '}
                  <b>
                    {currency} {exact(page.party.balance)}
                  </b>
                </span>
                <span>
                  Overdue <b>{exact(page.party.overdue)}</b>
                </span>
              </div>
              {page.entries.length ? (
                <div className="table-region" tabIndex={0} aria-label="Statement entries">
                  <table>
                    <thead>
                      <tr>
                        <th>Accounting date</th>
                        <th>Document</th>
                        <th>Activity</th>
                        <th>Due date</th>
                        <th className="amount">Debit</th>
                        <th className="amount">Credit</th>
                        <th className="amount">Item remaining as of date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.entries.map((row) => (
                        <tr key={row.id}>
                          <td>{accountingDay(row.date)}</td>
                          <td>
                            <a className="text-link" href={base + '/ticketing/' + row.documentId}>
                              {row.documentNumber}
                            </a>
                          </td>
                          <td>{row.kind}</td>
                          <td>{accountingDay(row.dueDate)}</td>
                          <td className="amount">{exact(row.debit)}</td>
                          <td className="amount">{exact(row.credit)}</td>
                          <td className="amount">{exact(row.remaining)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="ticket-inset muted">No activity in the selected date range.</div>
              )}
            </Panel>
          ) : (
            <Panel title={title}>
              <BalanceRows
                rows={page.items}
                base={base}
                dates={dates}
                currency={currency}
                label={title}
              />
            </Panel>
          )}
          <div className="pagination">
            <Button
              variant="outline"
              disabled={!cursors.length}
              onClick={() => {
                setCursors((old) => old.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!page.nextCursor}
              onClick={() => {
                const next = page.nextCursor;
                if (next) setCursors([...cursors, next]);
              }}
            >
              Next
            </Button>
          </div>
          <p className="muted">{page.inclusion}</p>
        </>
      )}
    </div>
  );
}
