'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionDescription } from '@erp/contracts';
import { EmailAction } from '@/features/mail/mail-centre';
import WorkspaceLink from '@/shared/workspace-link';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { addFinancialDecimals, parseFinancialDecimal } from '@erp/financial-math';
import {
  ledgerManagementQuerySchema,
  type CashReportMovement,
  type LedgerManagementReport,
  type LedgerManagementView,
  type ManagementAccount,
  type TrialBalanceReport,
} from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { cashAmount } from '../business-controls/model';
import { Grid } from '@/shared/table';
import { AccountGroupReport } from './account-group-report';
import { comparativeDate, verifyCashReport, verifyIncomeStatement } from './ledger-print-data';
import { CashReportPdf, IncomeStatementPdf } from './ledger-print-documents';
import { PageHeading, Panel } from '@/shared/ui';
import {
  DateFields,
  ReportActions,
  ReportPagination,
  ReportRanges,
  ReportStatus,
  useReportPages,
} from './report-controls';

const titles = {
  'balance-sheet': 'Balance Sheet',
  'profit-loss': 'Income & Expense',
  'cash-book': 'Cash Book',
  'receipts-and-payments': 'Receipts and Payments',
};

const money = (value: string) => exact(value);
const label = (value: string) => value.replaceAll('_', ' ');
const balance = (value: string, sign: 'debit' | 'credit') =>
  money(sign === 'credit' ? parseFinancialDecimal(value).negated().toFixed(4) : value);
const aggregate = (rows: ManagementAccount[], value: (row: ManagementAccount) => string) =>
  rows.reduce((sum, row) => addFinancialDecimals(sum, value(row)), parseFinancialDecimal('0'));

export function ManagementReports({
  base,
  view,
  synthetic = false,
}: {
  base: string;
  view: LedgerManagementView;
  synthetic?: boolean;
}) {
  const { timezone, company, generation, scope } = useCompany();
  const today = localDay(timezone);
  const params = useSearchParams();
  const accountId = view === 'cash-book' ? params.get('accountId') : null;
  const candidate = {
    from: params.get('from') ?? today.slice(0, 4) + '-01-01',
    to: params.get('to') ?? today,
  };
  const initial = ledgerManagementQuerySchema.safeParse({ ...candidate, view }).success
    ? candidate
    : { from: today.slice(0, 4) + '-01-01', to: today };
  const [dates, setDates] = useState(initial);
  const [applied, setApplied] = useState(initial);
  const [includeProfit, setIncludeProfit] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const dirty = dates.from !== applied.from || dates.to !== applied.to;
  const profit = view === 'profit-loss';
  const book = view === 'cash-book';
  const cash = book || view === 'receipts-and-payments';
  const report = useReportPages<
    LedgerManagementReport,
    ReturnType<typeof verifyIncomeStatement> | ReturnType<typeof verifyCashReport>
  >(
    ledgerPath + '/management',
    { ...applied, view, ...(accountId ? { accountId } : {}), limit: '50' },
    dirty,
    profit
      ? {
          summaryOnly: true,
          prepare: async ([current], signal) => {
            if (!current) throw new Error('The income and expense report is unavailable.');
            const comparison = {
              from: comparativeDate(current.from),
              to: comparativeDate(current.to),
            };
            const trial = (from: string, to: string) =>
              erp<TrialBalanceReport>(
                generation,
                ledgerPath + '/trial-balance',
                scope,
                { from, to, grouped: 'true', limit: '25' },
                { signal },
              );
            const [prior, currentControl, priorControl] = await Promise.all([
              erp<LedgerManagementReport>(
                generation,
                ledgerPath + '/management',
                scope,
                { ...comparison, view, limit: '1' },
                { signal },
              ),
              trial(current.from, current.to),
              trial(comparison.from, comparison.to),
            ]);
            return verifyIncomeStatement(current, prior, currentControl, priorControl);
          },
        }
      : cash
        ? {
            prepare: (pages) => Promise.resolve(verifyCashReport(pages, book)),
          }
        : undefined,
  );
  const data = report.pages[0];
  const items = report.pages.flatMap((page) => page.items);
  const sheet = view === 'balance-sheet';
  return (
    <div className="stack financial-report">
      <PageHeading
        title={titles[view]}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
      />
      {accountId && (
        <div className="actions">
          <strong>{data?.groups[0]?.name ?? 'Selected account'}</strong>
          <a
            className="text-link"
            href={base + '/cash-book?from=' + applied.from + '&to=' + applied.to}
          >
            All accounts
          </a>
        </div>
      )}
      <Panel title="Reporting dates" aside={<ReportRanges dates={dates} onChange={setDates} />}>
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            const valid = ledgerManagementQuerySchema.safeParse({ ...dates, view });
            setInvalid(!valid.success);
            if (!valid.success) return;
            if (!report.index && !dirty) void report.query.refetch();
            setApplied(dates);
            report.reset();
          }}
        >
          <DateFields dates={dates} onChange={setDates} fiscalYear comparison={sheet} />
          {sheet && (
            <label className="report-check">
              <input
                type="checkbox"
                checked={includeProfit}
                onChange={(event) => {
                  setIncludeProfit(event.target.checked);
                }}
              />{' '}
              With Profit &amp; Loss
            </label>
          )}
          <ReportActions
            print={report.print}
            canPrint={report.canPrint}
            dirty={dirty}
            busy={report.printing}
            viewLabel={cash ? 'List' : 'View'}
            printLabel={profit || cash ? 'Print / Save PDF' : 'Print'}
          >
            {(profit || cash) && (
              <EmailAction
                kind={profit ? 'profit' : 'cash'}
                from={applied.from}
                until={applied.to}
                disabled={!report.canPrint || dirty}
              />
            )}
          </ReportActions>
        </form>
      </Panel>
      {invalid && <p role="alert">Choose a valid date range.</p>}
      <ReportStatus error={report.error} loading={report.query.isPending} />
      {data && !report.query.error && (
        <>
          <div className="financial-report-period">
            {sheet
              ? 'As of ' + accountingDay(data.to) + ' · Comparison ' + accountingDay(data.from)
              : accountingDay(data.from) + ' to ' + accountingDay(data.to)}{' '}
            · {data.baseCurrency}
          </div>
          {cash ? (
            <CashRows
              base={base}
              data={data}
              rows={items.filter((item): item is CashReportMovement => 'journalId' in item)}
              book={book}
            />
          ) : (
            <FinancialRows
              base={base}
              data={data}
              rows={items.filter((item): item is ManagementAccount => 'accountId' in item)}
              sheet={sheet}
              includeProfit={includeProfit}
            />
          )}
          <AccountGroupReport rows={data.accountGroupBreakdown} />
          <ReportPagination
            index={report.index}
            hasNext={Boolean(report.query.data?.nextCursor)}
            next={report.next}
            previous={report.previous}
            busy={dirty || report.query.isFetching || report.printing}
            count={items.length}
          />
        </>
      )}
      {report.printData &&
        ('current' in report.printData ? (
          <IncomeStatementPdf
            {...report.printData}
            legalName={company.legalName}
            synthetic={synthetic}
          />
        ) : (
          <CashReportPdf
            snapshot={report.printData}
            legalName={company.legalName}
            synthetic={synthetic}
          />
        ))}
    </div>
  );
}

function FinancialRows({
  base,
  data,
  rows,
  sheet,
  includeProfit,
}: {
  base: string;
  data: LedgerManagementReport;
  rows: ManagementAccount[];
  sheet: boolean;
  includeProfit: boolean;
}) {
  const by = (...classes: string[]) =>
    data.groups.filter((row) => classes.includes(row.classification));
  const assets = aggregate(by('asset'), (row) => row.closing);
  const liabilities = aggregate(by('liability'), (row) => row.closing).negated();
  const equity = aggregate(by('equity'), (row) => row.closing).negated();
  const unclosed = aggregate(by('income', 'expense'), (row) => row.closing).negated();
  const unclosedEarlier = aggregate(by('income', 'expense'), (row) => row.comparison).negated();
  const profit = aggregate(by('income', 'expense'), (row) =>
    parseFinancialDecimal(row.credit).minus(parseFinancialDecimal(row.debit)).toFixed(),
  );
  const income = aggregate(by('income'), (row) =>
    parseFinancialDecimal(row.credit).minus(parseFinancialDecimal(row.debit)).toFixed(),
  );
  const expense = aggregate(by('expense'), (row) =>
    parseFinancialDecimal(row.debit).minus(parseFinancialDecimal(row.credit)).toFixed(),
  );
  const totals = sheet
    ? ([
        ['Assets', assets],
        ['Liabilities', liabilities],
        ['Equity including unclosed earnings', equity.plus(unclosed)],
        ['Balance check', assets.minus(liabilities).minus(equity).minus(unclosed)],
      ] as const)
    : ([
        ['Income', income],
        ['Expenses', expense],
        ['Net profit / (loss)', profit],
      ] as const);
  return (
    <>
      <Panel title={sheet ? 'Financial position' : 'Operating result'}>
        <dl className="summary-grid report-summary">
          {totals.map(([name, value]) => (
            <div key={name} className="summary-cell">
              <dt>{name}</dt>
              <dd className="amount">{money(value.toFixed(4))}</dd>
            </div>
          ))}
        </dl>
        {sheet && (
          <p className="panel-body">
            Unclosed earnings in equity · {money(unclosed.toFixed(4))}
            {' · Comparison '}
            {money(unclosedEarlier.toFixed(4))}
          </p>
        )}
      </Panel>
      <Panel title="Account detail">
        <Grid
          label={sheet ? 'Balance sheet accounts' : 'Profit and loss accounts'}
          rows={rows}
          rowId={(row) => row.key}
          columns={[
            {
              key: 'account',
              label: 'Account',
              render: (row) => (
                <WorkspaceLink
                  className="text-link"
                  href={
                    base +
                    '/general-statement?' +
                    new URLSearchParams({
                      accountId: row.accountId,
                      from: data.from,
                      to: data.to,
                    }).toString()
                  }
                >
                  {row.code} · {row.name}
                </WorkspaceLink>
              ),
            },
            {
              key: 'category',
              label: 'Financial Statement Category',
              render: (row) => label(row.category),
            },
            ...(sheet
              ? [
                  {
                    key: 'comparison',
                    label: 'Comparison',
                    amount: true,
                    render: (row: ManagementAccount) =>
                      balance(row.comparison, row.classification === 'asset' ? 'debit' : 'credit'),
                  },
                ]
              : []),
            {
              key: 'closing',
              label: sheet ? 'Closing balance' : 'Period amount',
              amount: true,
              render: (row) =>
                balance(
                  row.closing,
                  ['asset', 'expense'].includes(row.classification) ? 'debit' : 'credit',
                ),
            },
          ]}
        />
        {!rows.length && <p className="panel-body muted">No posted accounts for this view.</p>}
      </Panel>
      {sheet && includeProfit && (
        <Panel title="Profit & Loss summary">
          <dl className="summary-grid report-summary">
            {(
              [
                ['Income', income],
                ['Expenses', expense],
                ['Net profit / (loss)', profit],
              ] as const
            ).map(([name, value]) => (
              <div key={name} className="summary-cell">
                <dt>{name}</dt>
                <dd className="amount">{money(value.toFixed(4))}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      )}
    </>
  );
}

function CashRows({
  base,
  data,
  rows,
  book,
}: {
  base: string;
  data: LedgerManagementReport;
  rows: CashReportMovement[];
  book: boolean;
}) {
  const money = cashAmount;
  return (
    <>
      <Panel title={book ? 'Cash and bank balances' : 'Net cash movement by journal'}>
        {book ? (
          <Grid
            label="Cash and bank balances"
            rows={data.groups}
            rowId={(row) => row.key}
            columns={[
              { key: 'account', label: 'Account', render: (row) => row.code + ' · ' + row.name },
              {
                key: 'opening',
                label: 'Opening balance',
                amount: true,
                render: (row) => money(row.opening),
              },
              {
                key: 'adjustment',
                label: 'Accounting correction',
                render: (row) => money(row.adjustment),
              },
              {
                key: 'received',
                label: 'Receipts',
                amount: true,
                render: (row) => money(row.debit),
              },
              { key: 'paid', label: 'Payments', amount: true, render: (row) => money(row.credit) },
              {
                key: 'closing',
                label: 'Closing balance',
                amount: true,
                render: (row) => money(row.closing),
              },
            ]}
          />
        ) : (
          <>
            <dl className="summary-grid report-summary">
              <div className="summary-cell">
                <dt>Total receipts</dt>
                <dd className="amount">{money(data.totals.received)}</dd>
              </div>
              <div className="summary-cell">
                <dt>Accounting corrections</dt>
                <dd className="amount">{money(data.totals.adjustment)}</dd>
              </div>
              <div className="summary-cell">
                <dt>Total payments</dt>
                <dd className="amount">{money(data.totals.paid)}</dd>
              </div>
            </dl>
            <p className="panel-body muted">
              Transfers between cash and bank accounts net to zero.
            </p>
          </>
        )}
      </Panel>
      <Panel title={book ? 'Cash and bank activity' : 'Posted receipts and payments'}>
        <Grid
          label={book ? 'Cash book movements' : 'Receipts and payments movements'}
          rows={rows}
          rowId={(row) => row.key}
          columns={[
            { key: 'day', label: 'Date', render: (row) => accountingDay(row.day) },
            {
              key: 'ref',
              label: 'Journal',
              render: (row) => (
                <WorkspaceLink className="text-link" href={base + '/posted/' + row.journalId}>
                  {row.number}
                </WorkspaceLink>
              ),
            },
            ...(book
              ? [
                  {
                    key: 'account',
                    label: 'Account',
                    render: (row: CashReportMovement) => row.account,
                  },
                ]
              : []),
            {
              key: 'transaction',
              label: 'Transaction type',
              render: (row) => (
                <>
                  <TransactionBadge kind={row} />
                  {typeof row.bankMatched === 'boolean' && (
                    <div>
                      <small>
                        {row.bankMatched
                          ? 'Bank matched'
                          : row.transactionKind === 'contra'
                            ? 'Transfer awaiting bank match'
                            : 'Awaiting bank match'}
                      </small>
                    </div>
                  )}
                </>
              ),
            },
            { key: 'description', label: 'Details', render: (row) => transactionDescription(row) },
            { key: 'cash', label: 'Cash movement', amount: true, render: (row) => money(row.cash) },
            { key: 'bank', label: 'Bank movement', amount: true, render: (row) => money(row.bank) },
            {
              key: 'adjustment',
              label: 'Accounting correction',
              render: (row) => money(row.adjustment),
            },
            {
              key: 'received',
              label: 'Received',
              amount: true,
              render: (row) => money(row.received),
            },
            { key: 'paid', label: 'Paid', amount: true, render: (row) => money(row.paid) },
          ]}
        />
        {!rows.length && (
          <p className="panel-body muted">No posted cash or bank movement in this range.</p>
        )}
      </Panel>
    </>
  );
}
