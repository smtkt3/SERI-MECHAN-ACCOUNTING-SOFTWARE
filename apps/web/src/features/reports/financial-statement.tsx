'use client';
import { transactionLabel } from '@erp/contracts';
import { EmailAction } from '@/features/mail/mail-centre';
import { isBangladesh } from '@/shared/edition';

import { useSearchParams } from 'next/navigation';
import { Fragment, useState } from 'react';
import { ChartNoAxesCombined, Printer, Scale } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  financialStatementsQuerySchema,
  type FinancialStatementsReport,
  type StatementCashLine,
} from '@erp/contracts';
import { addFinancialDecimals, parseFinancialDecimal } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { DateInput } from '@/shared/date-input';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { ManagementReports } from './management-reports';
import { DateFields, ReportStatus } from './report-controls';
import { StatementLetterhead } from './statement-letterhead';
import './financial-statement.css';

type Kind = 'position' | 'cash';
interface Amounts {
  current: string;
  comparative: string;
}
type Row = Amounts & {
  drill?: string;
  label: string;
  code?: string;
  emphasis?: 'subtotal' | 'total';
};

const titles = { position: 'Statement of Financial Position', cash: 'Statement of Cash Flows' };
const cashGroups: { title: string; lines: [StatementCashLine, string][] }[] = [
  {
    title: 'Operating activities',
    lines: [
      ['ticketCustomers', 'Receipts from ticket customers'],
      ['operatingReceipts', 'Other operating receipts'],
      ['ticketSuppliers', 'Payments to ticket suppliers'],
      ['ticketRefunds', 'Ticket refund cash movements'],
      ['operatingPayments', 'Other operating payments'],
      ['tax', 'Tax cash movements'],
    ],
  },
  { title: 'Investing activities', lines: [['assetPurchases', 'Purchases of fixed assets']] },
  { title: 'Financing activities', lines: [['shareIssues', 'Proceeds from issue of shares']] },
];

const zero = { current: '0', comparative: '0' };

function total(rows: Amounts[]): Amounts {
  const sum = (column: keyof Amounts) =>
    rows
      .reduce((value, row) => addFinancialDecimals(value, row[column]), parseFinancialDecimal('0'))
      .toFixed(4);
  return { current: sum('current'), comparative: sum('comparative') };
}

function money(value: string) {
  const fixed = parseFinancialDecimal(value).toFixed(4);
  return fixed.startsWith('-') ? '(' + exact(fixed.slice(1)) + ')' : exact(fixed);
}

function amountRows(report: FinancialStatementsReport, kind: Kind) {
  if (kind === 'position') {
    const categories = (names: string[]) =>
      report.position.filter((line) => names.includes(line.category));
    const section = (title: string, names: string[]) => {
      const accounts = categories(names);
      const rows: Row[] = accounts
        .filter((line) => line.category !== 'cash')
        .map((line) => ({
          ...line,
          drill: line.code ? 'account:' + line.code : 'earnings',
          label: line.name,
        }));
      if (names.includes('cash')) {
        rows.unshift({
          ...total(categories(['cash'])),
          drill: 'cash',
          label: 'Cash and bank balances',
        });
      }
      return { title, rows, amount: total(accounts) };
    };
    const position = [
      section('Non-current assets', ['non_current_asset']),
      section('Current assets', ['current_asset', 'cash']),
      section('Equity', ['share_capital_reserves', 'retained_earnings']),
      section('Non-current liabilities', ['non_current_liability']),
      section('Current liabilities', ['current_liability']),
    ];
    const assets = total(position.slice(0, 2).map((group) => group.amount));
    const liabilities = total(position.slice(3).map((group) => group.amount));
    return {
      groups: position.map(({ title, rows, amount }, index) => ({
        title,
        rows: [
          ...rows,
          { label: 'Total ' + title.toLowerCase(), ...amount, emphasis: 'subtotal' as const },
          ...(index === 1
            ? [{ label: 'Total assets', ...assets, emphasis: 'total' as const }]
            : []),
        ],
      })),
      totals: [
        { label: 'Total liabilities', ...liabilities, emphasis: 'subtotal' as const },
        {
          label: 'Total equity and liabilities',
          ...total(position.slice(2).map((group) => group.amount)),
          emphasis: 'total' as const,
        },
      ],
    };
  }

  const move = (line: StatementCashLine) => ({
    current: report.current.movements[line] ?? zero.current,
    comparative: report.comparative.movements[line] ?? zero.comparative,
  });
  const groups = cashGroups.map(({ title, lines }) => {
    const rows = lines.map(([key, label]) => ({ label, drill: key, ...move(key) }));
    return {
      title,
      rows: [
        ...rows.filter(
          ({ current, comparative }) =>
            !parseFinancialDecimal(current).isZero() ||
            !parseFinancialDecimal(comparative).isZero(),
        ),
        {
          label: 'Net cash from / (used in) ' + title.toLowerCase(),
          ...total(rows),
          emphasis: 'subtotal' as const,
        },
      ],
    };
  });
  const classified = total(cashGroups.flatMap(({ lines }) => lines.map(([line]) => move(line))));
  const unclassified = move('unclassified');
  const unresolved =
    report.current.unclassifiedCount > 0 || report.comparative.unclassifiedCount > 0;
  return {
    groups,
    totals: [
      ...(unresolved
        ? [
            {
              drill: 'unclassified',
              label: 'Cash movements awaiting classification',
              ...unclassified,
            },
          ]
        : []),
      {
        drill: 'net',
        label: 'Net movement in cash and bank balances',
        ...total([classified, unclassified]),
        emphasis: 'subtotal' as const,
      },
      {
        label: 'Cash and bank at beginning of period',
        current: report.current.cashOpening,
        comparative: report.comparative.cashOpening,
      },
      {
        label: 'Cash and bank at end of period',
        current: report.current.cashClosing,
        comparative: report.comparative.cashClosing,
        emphasis: 'total' as const,
      },
    ],
  };
}

function reconciled(difference: string | null) {
  // A withheld difference cannot be assumed to balance.
  return difference !== null && parseFinancialDecimal(difference).isZero();
}

function ledgerChecks(report: FinancialStatementsReport, kind: Kind) {
  const periods = [report.current, report.comparative];
  const mismatched = periods.some(
    (period) =>
      period.mixedCurrency ||
      !reconciled(period.positionDifference) ||
      !reconciled(period.cashPositionDifference) ||
      (kind === 'cash' && !reconciled(period.cashDifference)),
  );
  const unresolved =
    kind === 'cash' &&
    periods.some((period) => period.unclassifiedCount > 0 || period.negativeCash);
  return { mismatched, unresolved };
}

interface StatementProps {
  base: string;
  kind: Kind;
  synthetic: boolean;
}

export function FinancialStatement({ base, kind, synthetic }: StatementProps) {
  const params = useSearchParams();
  if (kind === 'position' && params.get('detail') === '1') {
    const to = params.get('to');
    const compareTo = params.get('from');
    return (
      <>
        <WorkspaceLink
          className="text-link"
          href={
            base +
            '/balance-sheet?' +
            new URLSearchParams({
              ...(to ? { to } : {}),
              ...(compareTo ? { compareTo } : {}),
            }).toString()
          }
        >
          Statement PDF
        </WorkspaceLink>
        <ManagementReports base={base} view="balance-sheet" />
      </>
    );
  }
  return <StatementReport base={base} kind={kind} synthetic={synthetic} />;
}

function StatementReport({ base, kind, synthetic }: StatementProps) {
  const { timezone, company } = useCompany();
  const params = useSearchParams();
  const today = localDay(timezone);
  const [applied, setApplied] = useState(() => {
    const candidate = financialStatementsQuerySchema.safeParse({
      from: params.get('from') ?? today.slice(0, 4) + '-01-01',
      to: params.get('to') ?? today,
      compareTo: params.get('compareTo') ?? undefined,
    });
    return candidate.success ? candidate.data : { from: today.slice(0, 4) + '-01-01', to: today };
  });
  const [dates, setDates] = useState({ from: applied.from, to: applied.to });
  const [compareTo, setCompareTo] = useState(applied.compareTo ?? '');
  const [invalid, setInvalid] = useState(false);
  const dirty =
    dates.from !== applied.from ||
    dates.to !== applied.to ||
    compareTo !== (applied.compareTo ?? '');
  const query = useCompanyQuery<FinancialStatementsReport>(ledgerPath + '/financial-statements', {
    from: applied.from,
    to: applied.to,
    ...(applied.compareTo ? { compareTo: applied.compareTo } : {}),
  });
  const report = query.isError ? undefined : query.data;
  const checks = report && ledgerChecks(report, kind);
  const history =
    report &&
    (kind === 'position' ? report.current.hasPositionHistory : report.current.hasCashHistory);

  return (
    <div className="stack financial-statement">
      <div className="statement-controls stack">
        <PageHeading
          title={kind === 'position' ? 'Balance Sheet' : 'Cash Flow'}
          icon={kind === 'position' ? <Scale size={21} /> : <ChartNoAxesCombined size={21} />}
          subtitle={company.legalName}
          actions={
            <>
              <EmailAction
                kind={kind === 'position' ? 'balance' : 'cash'}
                label={kind === 'position' ? 'Email balance sheet' : 'Email cash and bank summary'}
                from={applied.from}
                until={applied.to}
                disabled={!report || !checks || checks.mismatched || dirty || query.isFetching}
              />
              <Button
                disabled={!report || !checks || checks.mismatched || dirty || query.isFetching}
                onClick={() => {
                  window.print();
                }}
              >
                <Printer size={16} /> Print / Save PDF
              </Button>
            </>
          }
        />
        <Panel title="Reporting dates">
          <form
            className="report-filters"
            onSubmit={(event) => {
              event.preventDefault();
              const candidate = financialStatementsQuerySchema.safeParse({
                ...dates,
                compareTo: compareTo || undefined,
              });
              setInvalid(!candidate.success);
              if (!candidate.success) return;
              if (!dirty) void query.refetch();
              setApplied(candidate.data);
            }}
          >
            {kind === 'position' ? (
              <>
                <label>
                  As of
                  <DateInput
                    required
                    type="date"
                    timeZone={timezone}
                    value={dates.to}
                    onChange={(event) => {
                      const to = event.target.value;
                      setDates({ from: to.slice(0, 4) + '-01-01', to });
                    }}
                  />
                </label>
                <label>
                  Compare as of (optional)
                  <DateInput
                    type="date"
                    timeZone={timezone}
                    value={compareTo}
                    onChange={(event) => {
                      setCompareTo(event.target.value);
                    }}
                  />
                </label>
              </>
            ) : (
              <DateFields dates={dates} onChange={setDates} fiscalYear />
            )}
            <Button type="submit">View</Button>
            {kind === 'position' && (
              <WorkspaceLink
                className="text-link"
                href={
                  base +
                  '/balance-sheet?' +
                  new URLSearchParams({
                    detail: '1',
                    to: applied.to,
                    from: report?.comparative.positionDate ?? applied.from,
                  }).toString()
                }
              >
                Account detail
              </WorkspaceLink>
            )}
          </form>
        </Panel>
        {invalid && (
          <Notice tone="error" title="Check the reporting dates">
            Choose an end date on or after the start or comparison date.
          </Notice>
        )}
        <ReportStatus error={query.error} loading={query.isPending} />
        {checks?.mismatched && (
          <Notice tone="error" title="PDF unavailable">
            The balances did not reconcile in one reporting currency. Review the reporting dates and
            ledger.
          </Notice>
        )}
      </div>
      {report && checks && !checks.mismatched && (
        <StatementDocument
          report={report}
          kind={kind}
          base={base}
          synthetic={synthetic}
          review={
            synthetic ||
            !history ||
            !report.framework ||
            checks.unresolved ||
            !(kind === 'position'
              ? report.comparative.hasPositionHistory
              : report.comparative.hasCashHistory)
          }
        />
      )}
    </div>
  );
}

function StatementDocument({
  report,
  kind,
  base,
  review,
  synthetic,
}: {
  report: FinancialStatementsReport;
  kind: Kind;
  base: string;
  review: boolean;
  synthetic: boolean;
}) {
  const position = kind === 'position';
  const { current, comparative } = report;
  const { groups, totals } = amountRows(report, kind);
  const currentHistory = position ? current.hasPositionHistory : current.hasCashHistory;
  const priorHistory = position ? comparative.hasPositionHistory : comparative.hasCashHistory;
  const dateRange = (period: FinancialStatementsReport['current']) =>
    position
      ? accountingDay(period.positionDate)
      : accountingDay(period.from) + ' to ' + accountingDay(period.to);
  const { caps } = useCompany();
  const [selection, select] = useState<{ key: string; period: 'current' | 'comparative' }>();
  const cell = (line: Row, period: 'current' | 'comparative') => {
    const key = line.drill;
    const value = money(line[period]);
    if (!key || !allowsSection(caps.sectionAccess, '/posted')) return value;
    const active = selection?.key === key && selection.period === period;
    return (
      <button
        type="button"
        className="statement-amount"
        aria-expanded={active}
        aria-label={line.label + ' · ' + dateRange(report[period]) + ' · ' + value}
        onClick={() => {
          select(active ? undefined : { key, period });
        }}
      >
        {value}
      </button>
    );
  };
  const rows = (lines: Row[]) =>
    lines.map((line) => (
      <Fragment key={line.code ? line.code + line.label : line.label}>
        <tr className={line.emphasis ? 'statement-' + line.emphasis : undefined}>
          <th scope="row">
            {line.code && <span className="statement-code">{line.code}</span>}
            {line.label}
          </th>
          <td>{currentHistory ? cell(line, 'current') : '—'}</td>
          <td>{priorHistory ? cell(line, 'comparative') : '—'}</td>
        </tr>
        {selection && selection.key === line.drill && (
          <tr className="statement-drill">
            <td colSpan={3}>
              <Activity
                key={[
                  selection.key,
                  selection.period,
                  report.from,
                  report.to,
                  comparative.positionDate,
                  report.ledgerVersion,
                ].join(':')}
                base={base}
                report={report}
                detail={kind}
                line={selection.key}
                period={selection.period}
                title={line.label + ' · ' + dateRange(report[selection.period])}
                expected={line[selection.period]}
                close={() => {
                  select(undefined);
                }}
              />
            </td>
          </tr>
        )}
      </Fragment>
    ));

  return (
    <article className="statement-paper" aria-label={titles[kind]}>
      <StatementLetterhead
        legalName={report.legalName}
        registrationNumber={report.registrationNumber}
        synthetic={synthetic}
      />
      <div className="statement-title">
        <h2>{titles[kind]}</h2>
        <p>
          {position ? 'As at ' : 'For the period '} {dateRange(current)}
        </p>
        <p>
          {report.baseCurrency}
          {position ? '' : ' · Direct method'} ·{' '}
          {review ? 'Working paper for review' : 'Prepared from posted ledger'}
        </p>
      </div>
      <table className="statement-table">
        <thead>
          <tr>
            <th scope="col">Description</th>
            <th scope="col">{dateRange(current)}</th>
            <th scope="col">{dateRange(comparative)}</th>
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.title}>
            <tr className="statement-group">
              <th colSpan={3} scope="rowgroup">
                {group.title}
              </th>
            </tr>
            {rows(group.rows)}
          </tbody>
        ))}
        <tbody>{rows(totals)}</tbody>
      </table>
      <section className="statement-notes">
        <h3>Ledger reconciliation</h3>
        {!currentHistory && <p>No posted ledger history through the selected date.</p>}
        {!priorHistory && <p>No posted ledger history for the comparative date.</p>}
        {isBangladesh && synthetic ? (
          <p>Test working paper · Bangladesh reporting policy pending finance review.</p>
        ) : report.framework ? (
          <p>Configured framework · {report.framework.toUpperCase()}</p>
        ) : (
          <p>
            An approved {isBangladesh ? 'financial reporting framework' : 'MPERS or MFRS framework'}{' '}
            was unavailable for this date.
          </p>
        )}
        {currentHistory && (
          <p>
            {position
              ? 'Assets less equity and liabilities'
              : 'Opening cash and bank plus posted movements less closing cash and bank'}{' '}
            · {money(position ? current.positionDifference : current.cashDifference)}{' '}
            {report.baseCurrency}
            {' · Current'}
            {priorHistory &&
              ' · ' +
                money(position ? comparative.positionDifference : comparative.cashDifference) +
                ' ' +
                report.baseCurrency +
                ' comparative'}
          </p>
        )}
        {!position && currentHistory && (
          <>
            <p>
              Difference against the Statement of Financial Position at{' '}
              {accountingDay(current.positionDate)} · {money(current.cashPositionDifference)}{' '}
              {report.baseCurrency}.
            </p>
            <p>
              Cash scope covers cash on hand, petty cash and posting bank accounts in the Cash Book.
              Finance reviews other cash equivalents, overdrafts and any foreign-exchange effects
              for statutory presentation.
            </p>
          </>
        )}
        {!position && (current.unclassifiedCount > 0 || comparative.unclassifiedCount > 0) && (
          <>
            <p>
              Cash journals awaiting classification · {current.unclassifiedCount} current ·{' '}
              {comparative.unclassifiedCount} comparative. Up to 50 latest references are shown.
            </p>
            <ul>
              {report.exceptions.map((item) => (
                <li key={item.id}>
                  <WorkspaceLink className="text-link" href={base + '/posted/' + item.id}>
                    {item.number}
                  </WorkspaceLink>
                  {' · '}
                  {accountingDay(item.date)}
                  {' · '}
                  {money(item.amount)} {report.baseCurrency}
                </li>
              ))}
            </ul>
          </>
        )}
        {!position && (current.negativeCash || comparative.negativeCash) && (
          <p>Review cash or bank accounts with negative balances for overdraft presentation.</p>
        )}
        <p className="statement-source">Posted general ledger · Version {report.ledgerVersion}</p>
      </section>
      {!position && report.cashAccounts.length > 0 && (
        <section className="statement-notes">
          <h3>Cash and bank components</h3>
          <table className="statement-table">
            <thead>
              <tr>
                <th scope="col">Ledger account</th>
                <th scope="col">Opening</th>
                <th scope="col">Closing</th>
              </tr>
            </thead>
            <tbody>
              {report.cashAccounts.map((account) => (
                <tr key={account.code}>
                  <th scope="row">
                    <span className="statement-code">{account.code}</span>
                    {account.name}
                  </th>
                  <td>{money(account.opening)}</td>
                  <td>{money(account.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </article>
  );
}

function Activity({
  base,
  report,
  detail,
  line,
  period,
  title,
  expected,
  close,
}: {
  base: string;
  report: FinancialStatementsReport;
  detail: Kind;
  line: string;
  period: 'current' | 'comparative';
  title: string;
  expected: string;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const query = useCompanyQuery<FinancialStatementsReport>(ledgerPath + '/financial-statements', {
    from: report.from,
    to: report.to,
    compareTo: report.comparative.positionDate,
    detail,
    line,
    period,
    page: String(page),
  });
  const data = query.data?.activity;
  if (query.isError || query.isPending)
    return <ReportStatus error={query.error} loading={query.isPending} />;
  if (
    !data ||
    query.data.ledgerVersion !== report.ledgerVersion ||
    !parseFinancialDecimal(data.total).equals(expected)
  )
    return (
      <Notice title="Refresh the report before viewing transactions" tone="warning">
        The detail and summary could not be reconciled.
      </Notice>
    );
  const pages = Math.max(1, Math.ceil(data.count / 50));
  return (
    <section aria-label={title}>
      <div>
        <strong>{title}</strong>
        <button type="button" className="text-link" onClick={close}>
          Close
        </button>
      </div>
      <div>
        <span>
          {data.count} journals · {report.baseCurrency} {money(data.total)}
        </span>
        {pages > 1 && (
          <span>
            <button
              type="button"
              disabled={page === 1}
              onClick={() => {
                setPage(page - 1);
              }}
            >
              Previous
            </button>{' '}
            {page} / {pages}{' '}
            <button
              type="button"
              disabled={page === pages}
              onClick={() => {
                setPage(page + 1);
              }}
            >
              Next
            </button>
          </span>
        )}
      </div>
      {data.rows.map((item) => (
        <div key={item.id}>
          <time dateTime={item.date}>{accountingDay(item.date)}</time>
          <WorkspaceLink className="text-link" href={base + '/posted/' + item.id}>
            {item.number}
          </WorkspaceLink>
          <span>{transactionLabel(item.transactionKind ?? item.source)}</span>
          <strong>{money(item.amount)}</strong>
        </div>
      ))}
    </section>
  );
}
