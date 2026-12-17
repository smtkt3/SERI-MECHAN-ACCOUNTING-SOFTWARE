'use client';
import { edition } from '@/shared/edition';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  ArrowRight,
  Filter,
  RefreshCw,
  Landmark,
  Users,
  WalletCards,
  X,
  Scale,
  Ticket,
  Banknote,
  ListChecks,
  TrendingUp,
  Plus,
  ReceiptText,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import type { TicketDashboard, TicketBalanceRow, TicketStatement } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { PendingReceipts } from '@/entities/pending-receipts';
import { ApiError } from '@/shared/api';
import { accountingDay, exact, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { DebtExport, DebtReconciliation } from './debt-reconciliation';
import { CashBreakdown } from './cash-breakdown';
import { DashboardSalesCharts, SalesChartPlaceholder } from './dashboard-sales-insights';
import { ticketPath } from './ticketing-data';
import { RecentSales } from './recent-sales';

const DashboardTicketSummary = dynamic(
  () => import('./dashboard-ticket-summary').then((module) => module.DashboardTicketSummary),
  { loading: () => <Notice title="Loading ticket summary" /> },
);

const DashboardDueList = dynamic(
  () => import('./dashboard-due-list').then((module) => module.DashboardDueList),
  { loading: () => <Notice title="Loading due list" /> },
);

function DashboardReportDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="native-dialog dashboard-report-dialog"
      aria-labelledby="dashboard-report-title"
      onClose={close}
    >
      <header className="dashboard-report-header">
        <h2 id="dashboard-report-title">{title}</h2>
        <Button type="button" variant="outline" onClick={() => dialog.current?.close()}>
          <X size={16} aria-hidden="true" /> Close
        </Button>
      </header>
      <div className="dashboard-report-body">{children}</div>
    </dialog>
  );
}

function MetricSymbol({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="metric-symbol">
      <Icon size={17} aria-hidden="true" />
    </span>
  );
}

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
                <WorkspaceLink
                  className="text-link"
                  href={base + '/ticket-dashboard/' + row.id + queryString(dates)}
                >
                  {row.name}
                </WorkspaceLink>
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
  const detailedReport = usePathname().endsWith('/ticket-dashboard');
  const today = localDay(timezone);
  const [fields, setFields] = useState<Dates>(() => ({
    asOf: params.get('asOf') ?? today,
    from: params.get('from') ?? today.slice(0, 4) + '-01-01',
    to: params.get('to') ?? today,
  }));
  const [dates, setDates] = useState(fields);
  const [cursors, setCursors] = useState<string[]>([]);
  const [afterPayables, setAfterPayables] = useState(false);
  const [showCash, setShowCash] = useState(false);
  const [openReport, setOpenReport] = useState<'tickets' | 'due' | null>(null);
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
  const data = !dashboard.error ? dashboard.data : undefined;
  const page = !statement.error ? statement.data : undefined;
  const currency = data?.currency ?? page?.currency ?? company.baseCurrency;
  const title =
    id === 'receivables'
      ? 'Customer receivables'
      : id === 'payables'
        ? 'Supplier payables'
        : id
          ? 'Counterparty statement'
          : 'Dashboard';
  const amount = (value: string | null) =>
    !data?.configured
      ? 'Incomplete'
      : value === null
        ? data.cashBankBalance === null
          ? 'Restricted'
          : 'Unavailable'
        : summaryMoney(value, currency);
  return (
    <div className={id ? 'stack ticket-paged-report balance-report' : 'stack balance-report'}>
      {id && (
        <WorkspaceLink className="text-link" href={base + '/ticket-dashboard' + queryString(dates)}>
          ← Dashboard
        </WorkspaceLink>
      )}
      <PageHeading
        title={title}
        subtitle={company.legalName + ' · ' + currency}
        actions={
          !id && (
            <>
              <Button
                type="button"
                variant="outline"
                aria-haspopup="dialog"
                onClick={() => {
                  setOpenReport('tickets');
                }}
              >
                <Ticket size={16} aria-hidden="true" /> Ticket Summary
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-haspopup="dialog"
                onClick={() => {
                  setOpenReport('due');
                }}
              >
                <ListChecks size={16} aria-hidden="true" /> Due List
              </Button>
              {['travel.ticketing.read', 'travel.ticketing.draft', 'travel.ticketing.cost'].every(
                (permission) => caps.permissions.includes(permission),
              ) && (
                <Button asChild>
                  <WorkspaceLink href={base + '/ticketing/new-sale'}>
                    <Plus size={16} aria-hidden="true" /> New Receipt
                  </WorkspaceLink>
                </Button>
              )}
            </>
          )
        }
      />
      {!id && (
        <nav className="dashboard-shortcuts" aria-label="Quick actions">
          {caps.permissions.includes('accounting.ledger.read') && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/payment-vouchers'}>
                <Banknote size={16} /> Payment vouchers
              </WorkspaceLink>
            </Button>
          )}
          {caps.permissions.includes('travel.ticketing.read') && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/ticketing'}>
                <ReceiptText size={16} /> Receipt history
              </WorkspaceLink>
            </Button>
          )}
          {['travel.ticketing.read', 'travel.ticketing.cost'].every((permission) =>
            caps.permissions.includes(permission),
          ) && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/ticketing/refund'}>
                <WalletCards size={16} /> Refunds
              </WorkspaceLink>
            </Button>
          )}
          {caps.permissions.includes('accounting.journal.approve') && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/approvals'}>
                <ListChecks size={16} /> Review approvals
              </WorkspaceLink>
            </Button>
          )}
        </nav>
      )}
      {!id && openReport && (
        <DashboardReportDialog
          title={openReport === 'tickets' ? 'Ticket Summary' : 'Due List'}
          close={() => {
            setOpenReport(null);
          }}
        >
          {openReport === 'tickets' ? (
            <DashboardTicketSummary today={today} />
          ) : dashboard.error ? (
            <Failure error={dashboard.error} />
          ) : data ? (
            <DashboardDueList
              key={data.companyId + data.version + data.asOf}
              base={base}
              data={data}
            />
          ) : (
            <Notice title="Loading due list" />
          )}
        </DashboardReportDialog>
      )}
      <details className="dashboard-details" open={Boolean(id) || detailedReport}>
        <summary>
          Reporting dates
          <span className="applied-dashboard-range">
            {accountingDay(dates.from)} – {accountingDay(dates.to)} · As of{' '}
            {accountingDay(dates.asOf)}
          </span>
        </summary>
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              fields.from === dates.from &&
              fields.to === dates.to &&
              fields.asOf === dates.asOf &&
              !cursors.length
            )
              void state.refetch();
            setDates(fields);
            setCursors([]);
          }}
        >
          <label>
            Balance as of
            <DateInput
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
            <DateInput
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
            <DateInput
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
          <Button
            variant="outline"
            onClick={() => {
              setFields({ from: today, to: today, asOf: today });
            }}
          >
            Today
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setFields({ from: today.slice(0, 8) + '01', to: today, asOf: today });
            }}
          >
            Month to date
          </Button>
        </form>
      </details>
      {state.isFetching && !state.isPending && !state.error && (
        <div role="status" className="route-progress">
          Updating report for the selected dates…
        </div>
      )}
      {state.isPending &&
        (id || detailedReport ? (
          <Notice title="Loading balances" />
        ) : (
          <SalesChartPlaceholder loading />
        ))}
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
      {!id && <PendingReceipts base={base} />}
      {page?.party && (
        <PendingReceipts
          base={base}
          filters={{ customerId: page.party.id, from: dates.from, to: dates.to }}
        />
      )}
      {!id && data && (
        <>
          <dl className="dashboard-totals" aria-label="Ticket activity and balances">
            {(
              [
                ['Tickets issued', Ticket, data.sales.count.toLocaleString(edition.locale)],
                [
                  'Ticket sales',
                  TrendingUp,
                  currency + ' ' + summaryMoney(data.sales.amount, currency),
                ],
                [
                  'Payments received',
                  Banknote,
                  currency + ' ' + summaryMoney(data.collections.amount, currency),
                ],
                [
                  'Receivables due',
                  Users,
                  currency + ' ' + summaryMoney(data.customerReceivables, currency),
                ],
                [
                  'Outstanding payables',
                  WalletCards,
                  currency + ' ' + summaryMoney(data.outstandingPayables, currency),
                ],
              ] as const
            ).map(([label, Icon, value]) => (
              <div key={label}>
                <dt>
                  <Icon size={15} aria-hidden="true" />
                  {label}
                </dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {data.salesInsights ? (
            <DashboardSalesCharts insights={data.salesInsights} currency={currency} />
          ) : (
            <SalesChartPlaceholder />
          )}
          {!detailedReport && caps.permissions.includes('travel.ticketing.read') && (
            <RecentSales base={base} />
          )}
          <details className="dashboard-details" open={detailedReport}>
            <summary>
              Financial overview and reconciliation
              {!data.configured || !data.complete ? ' · Review needed' : ''}
            </summary>
            {Object.values(data.debtCoverage).some(
              (s) => s.numerical === 'classification_conflict',
            ) && (
              <Notice title="Control classification requires review" tone="warning">
                One or more accounts have incompatible control purposes.
              </Notice>
            )}
            {!data.configured && (
              <Notice title="Reporting configuration incomplete" tone="warning">
                {data.missing.join(', ')}
              </Notice>
            )}
            {Object.values(data.debtCoverage).some((s) => s.numerical === 'unavailable') && (
              <Notice
                title={
                  data.debtAccounts === null
                    ? 'Ledger reconciliation restricted'
                    : 'Ledger reconciliation unavailable'
                }
                tone="warning"
              >
                An account comparison is unavailable for this view.
              </Notice>
            )}
            {Object.values(data.debtCoverage).some((s) => s.numerical === 'difference') && (
              <Notice title="Control reconciliation difference" tone="warning">
                Review the customer and supplier account differences below.
              </Notice>
            )}
            <div className="metric-section-heading">
              <h2>Financial overview</h2>
              <small>
                {currency} · As of {accountingDay(data.asOf)}
              </small>
            </div>
            <div className="ticket-metrics financial-overview">
              <Panel title="Cash & Bank Balance" aside={<MetricSymbol icon={Landmark} />}>
                <div className="ticket-metric" data-testid="ticket-cash">
                  {data.cashBankBalance === null
                    ? 'Restricted'
                    : summaryMoney(data.cashBankBalance, currency)}
                </div>
                <div className="ticket-inset muted">
                  Company cash, petty cash and bank posting accounts through{' '}
                  {accountingDay(data.asOf)}.
                </div>
                {data.cashBankBalance !== null && (
                  <Button
                    variant="outline"
                    aria-expanded={showCash}
                    onClick={() => {
                      setShowCash(!showCash);
                    }}
                  >
                    {showCash ? 'Hide account breakdown' : 'View account breakdown'}
                  </Button>
                )}
              </Panel>
              <Panel title="Customer Receivables" aside={<MetricSymbol icon={Users} />}>
                <div className="ticket-metric" data-testid="ticket-ar">
                  {summaryMoney(data.customerReceivables, currency)}
                </div>
                <div className="ticket-inset muted">
                  Identified ticket debt of billed customers and external B2B agents.
                </div>
              </Panel>
              <Panel title="Outstanding Payables" aside={<MetricSymbol icon={WalletCards} />}>
                <div className="ticket-metric" data-testid="ticket-ap">
                  {summaryMoney(data.outstandingPayables, currency)}
                </div>
                <div className="ticket-inset muted">
                  Identified outstanding ticket supplier items.
                </div>
              </Panel>
              <Panel
                title={afterPayables ? 'Net After Payables' : 'Total Balance'}
                aside={<MetricSymbol icon={Scale} />}
              >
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
                    ? 'Company cash & bank + ticket receivables − ticket supplier payables'
                    : 'Company cash & bank + ticket receivables'}
                </div>
              </Panel>
            </div>
            <div className="metric-section-heading">
              <h2>Transaction activity</h2>
              <small>
                {currency} · {accountingDay(data.from)} – {accountingDay(data.to)}
              </small>
            </div>
            <div className="ticket-metrics activity-metrics">
              <Panel title="Total Ticket Sales" aside={<MetricSymbol icon={Ticket} />}>
                <div className="ticket-metric" data-testid="ticket-selling">
                  {summaryMoney(data.sales.amount, currency)}
                </div>
                <div className="ticket-inset">
                  <strong data-testid="ticket-count">{data.sales.count}</strong> issued tickets ·
                  Activity dates
                </div>
              </Panel>
              <Panel title="Cash collection activity" aside={<MetricSymbol icon={Banknote} />}>
                <div className="ticket-metric" data-testid="ticket-collected">
                  {summaryMoney(data.collections.amount, currency)}
                </div>
                <div className="ticket-inset">
                  <strong>{data.collections.count}</strong> posted cash and bank vouchers · Activity
                  dates
                </div>
              </Panel>
            </div>
            {showCash && data.cashBankBalance !== null && (
              <CashBreakdown
                key={data.companyId + data.version + data.from + data.asOf}
                data={data}
                base={base}
                company={company.legalName}
              />
            )}
            <p>
              Rankings show positive outstanding ticket items for identified parties. Unattributed
              balances and valuation accounts are shown in the ledger reconciliation.
            </p>
            <div className="split ticket-ranks">
              <Panel
                title="Top 100 Receivables"
                aside={
                  <WorkspaceLink
                    className="text-link"
                    href={base + '/ticket-dashboard/receivables' + queryString(dates)}
                  >
                    View all <ArrowRight size={13} />
                  </WorkspaceLink>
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
                  <WorkspaceLink
                    className="text-link"
                    href={base + '/ticket-dashboard/payables' + queryString(dates)}
                  >
                    View all <ArrowRight size={13} />
                  </WorkspaceLink>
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
            <p className="muted">Management measures · {data.inclusion}</p>
            <DebtReconciliation
              key={data.companyId + data.version + data.from + data.asOf}
              data={data}
              base={base}
              onFailure={() => void dashboard.refetch()}
            />
          </details>
        </>
      )}
      {id && page && (
        <>
          <DebtExport
            key={page.companyId + page.version + page.asOf + page.from + page.to + id}
            report={page}
            path={ticketPath + reportView}
            onFailure={() => void statement.refetch()}
          />
          <p className="muted">
            This report covers identified ticket items. The company's opening balances and balances
            from other sources still require verification. Identified ticket balance across this
            side is {currency} {exact(page.sideCoverage.ticket)}.
          </p>
          {!page.complete && (
            <Notice title="Statement coverage incomplete" tone="warning">
              This statement contains dated ticket-source activity. Company ledger reconciliation
              for this side is {page.companyNumerical.replaceAll('_', ' ')}. A missing default
              mapping can also limit company coverage.
            </Notice>
          )}
          {page.party ? (
            <Panel title={page.party.name} aside={<span className="muted">{page.party.code}</span>}>
              <div className="ticket-customer-strip">
                <span>
                  Opening{' '}
                  <b>{typeof page.opening === 'string' ? exact(page.opening) : 'Unavailable'}</b>
                </span>
                <span>
                  Activity debit{' '}
                  <b>
                    {typeof page.activityDebit === 'string'
                      ? exact(page.activityDebit)
                      : 'Unavailable'}
                  </b>
                </span>
                <span>
                  Activity credit{' '}
                  <b>
                    {typeof page.activityCredit === 'string'
                      ? exact(page.activityCredit)
                      : 'Unavailable'}
                  </b>
                </span>
                <span>
                  Interval closing{' '}
                  <b>{typeof page.closing === 'string' ? exact(page.closing) : 'Unavailable'}</b>
                </span>
                <span>
                  Ticket balance as of {accountingDay(page.asOf)}{' '}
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
                            <WorkspaceLink
                              className="text-link"
                              href={base + '/ticketing/' + row.documentId}
                            >
                              {row.documentNumber}
                            </WorkspaceLink>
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
