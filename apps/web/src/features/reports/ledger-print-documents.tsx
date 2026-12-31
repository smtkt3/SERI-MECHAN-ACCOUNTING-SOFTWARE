import { transactionLabel, transactionDescription } from '@erp/contracts';
import { edition } from '@/shared/edition';
import type { ReactNode } from 'react';
import type { LedgerManagementReport, ReportContext, TrialBalanceReport } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { accountingDay } from '@/shared/format';
import {
  balanceDifference,
  incomeStatementLines,
  printMoney,
  trialBalanceColumns,
  type verifyCashReport,
  type verifyPartyStatement,
} from './ledger-print-data';
import { StatementLetterhead } from './statement-letterhead';
import './financial-statement.css';

interface PrintCompany {
  legalName: string;
  synthetic: boolean;
}

const range = (report: ReportContext) =>
  accountingDay(report.from) + ' to ' + accountingDay(report.to);

export function LedgerPrintPaper({
  title,
  legalName,
  synthetic,
  currency,
  source = 'Posted general ledger',
  subtitle,
  landscape = false,
  children,
}: PrintCompany & {
  title: string;
  currency: string;
  source?: string;
  subtitle: ReactNode;
  landscape?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={'financial-statement statement-export' + (landscape ? ' statement-landscape' : '')}
      data-report-export
    >
      <article className="statement-paper" aria-label={title}>
        <StatementLetterhead legalName={legalName} synthetic={synthetic} />
        <div className="statement-title">
          <h2>{title}</h2>
          <p>{subtitle}</p>
          <p>
            {currency} · {synthetic ? 'Synthetic data' : source}
          </p>
        </div>
        {children}
      </article>
    </div>
  );
}

export function PartyStatementPdf({
  customer = false,
  snapshot,
  label,
  ...company
}: PrintCompany & {
  customer?: boolean;
  snapshot: ReturnType<typeof verifyPartyStatement>;
  label: (kind: string) => string;
}) {
  const { supplier, party, entries, from, to, currency, controlMatched, controlAvailable } =
    snapshot;
  const balanceLabel = supplier ? 'Payable balance' : 'Receivable balance';
  return (
    <LedgerPrintPaper
      {...company}
      title={customer ? 'Customer Statement' : supplier ? 'Source Statement' : 'Agent Statement'}
      currency={currency}
      source="Posted ticket subledger"
      subtitle={
        <>
          <strong>
            {party.code} · {party.name}
          </strong>
          <br />
          {accountingDay(from)} to {accountingDay(to)}
        </>
      }
      landscape
    >
      <table className="statement-table statement-party-table">
        <thead>
          <tr>
            <th scope="col">Balance summary</th>
            <th scope="col">Opening balance</th>
            <th scope="col">Debits</th>
            <th scope="col">Credits</th>
            <th scope="col">Closing balance</th>
            <th scope="col">Overdue at period end</th>
          </tr>
        </thead>
        <tbody>
          <tr className="statement-total">
            <th scope="row">{balanceLabel}</th>
            <td>{printMoney(snapshot.opening)}</td>
            <td>{printMoney(snapshot.debit)}</td>
            <td>{printMoney(snapshot.credit)}</td>
            <td>{printMoney(snapshot.closing)}</td>
            <td>{printMoney(party.overdue)}</td>
          </tr>
        </tbody>
      </table>
      <section className="statement-notes">
        <h3>{controlMatched ? 'Ledger reconciliation' : 'Ledger reconciliation for review'}</h3>
        <p>
          {controlMatched
            ? 'The company ticket ' +
              (supplier ? 'payables' : 'receivables') +
              ' agree with their general ledger control accounts at ' +
              accountingDay(snapshot.asOf) +
              '.'
            : controlAvailable
              ? 'The company control-account check needs review. Use this statement as a working copy.'
              : 'The company control-account check is unavailable for this statement. Use this statement as a working copy.'}
        </p>
        {!entries.length && <p>No posted statement transactions in this date range.</p>}
        <p className="statement-source">Posted ticket subledger · Snapshot {snapshot.version}</p>
      </section>
      {entries.length > 0 && (
        <table className="statement-table statement-party-table">
          <caption>Posted transactions</caption>
          <thead>
            <tr>
              <th scope="col">Accounting date</th>
              <th scope="col" className="statement-text">
                Transaction reference
              </th>
              <th scope="col" className="statement-text">
                Type
              </th>
              <th scope="col">Due date</th>
              <th scope="col">Debit</th>
              <th scope="col">Credit</th>
              <th scope="col">{balanceLabel}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((row) => (
              <tr key={row.id}>
                <td className="statement-text">{accountingDay(row.date)}</td>
                <th scope="row">{row.documentNumber}</th>
                <td className="statement-text statement-wrap">{label(row.kind)}</td>
                <td>{accountingDay(row.dueDate)}</td>
                <td>{printMoney(row.debit)}</td>
                <td>{printMoney(row.credit)}</td>
                <td>{printMoney(row.runningBalance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </LedgerPrintPaper>
  );
}

export function CashReportPdf({
  snapshot,
  ...company
}: PrintCompany & { snapshot: ReturnType<typeof verifyCashReport> }) {
  const { book, report, accounts, rows, opening, closing, net } = snapshot;
  return (
    <LedgerPrintPaper
      {...company}
      title={book ? 'Cash Book' : 'Receipts and Payments'}
      currency={report.baseCurrency}
      subtitle={range(report)}
      landscape
    >
      <table className="statement-table statement-cash-table">
        <thead>
          <tr>
            <th scope="col">{book ? 'Cash and bank accounts' : 'Cash and bank summary'}</th>
            <th scope="col">Opening balance</th>
            <th scope="col">Receipts</th>
            <th scope="col">Payments</th>
            <th scope="col">Corrections</th>
            <th scope="col">Closing balance</th>
          </tr>
        </thead>
        <tbody>
          {book &&
            accounts.map((account) => (
              <tr key={account.accountId}>
                <th scope="row">
                  <span className="statement-code">{account.code}</span>
                  {account.name}
                </th>
                <td>{printMoney(account.opening)}</td>
                <td>{printMoney(account.debit)}</td>
                <td>{printMoney(account.credit)}</td>
                <td>{printMoney(account.adjustment)}</td>
                <td>{printMoney(account.closing)}</td>
              </tr>
            ))}
          <tr className="statement-total">
            <th scope="row">Total cash and bank</th>
            <td>{printMoney(opening)}</td>
            <td>{printMoney(report.totals.received)}</td>
            <td>{printMoney(report.totals.paid)}</td>
            <td>{printMoney(report.totals.adjustment)}</td>
            <td>{printMoney(closing)}</td>
          </tr>
        </tbody>
      </table>
      <section className="statement-notes">
        <h3>Ledger reconciliation</h3>
        <p>
          Net movement of {printMoney(net)} {report.baseCurrency} ties the opening and closing
          balances to the posted ledger.
        </p>
        <p>
          {book
            ? 'Internal transfers appear in both affected accounts. Accounting corrections are shown separately.'
            : 'Movements are netted by journal. Transfers within cash and bank cancel, and accounting corrections are shown separately.'}
        </p>
        {!rows.length && <p>No posted cash or bank movement in this period.</p>}
        <p className="statement-source">Posted general ledger · Version {report.ledgerVersion}</p>
      </section>
      {rows.length > 0 && (
        <table className="statement-table statement-cash-table">
          <caption>
            {book ? 'Posted cash and bank entries' : 'Posted receipts and payments by journal'}
          </caption>
          <thead>
            <tr>
              <th scope="col">Accounting date</th>
              <th scope="col" className="statement-text">
                Journal and details
              </th>
              {book ? (
                <th scope="col" className="statement-text">
                  Cash or bank account
                </th>
              ) : (
                <>
                  <th scope="col">Cash movement</th>
                  <th scope="col">Bank movement</th>
                </>
              )}
              <th scope="col">Receipts</th>
              <th scope="col">Payments</th>
              <th scope="col">Corrections</th>
              <th scope="col">Net movement</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="statement-text">{accountingDay(row.day)}</td>
                <th scope="row">
                  <strong>{row.number}</strong>
                  <div>{transactionLabel(row)}</div>
                  {row.description && transactionDescription(row) !== transactionLabel(row) && (
                    <div>{transactionDescription(row)}</div>
                  )}
                </th>
                {book ? (
                  <td className="statement-text statement-wrap">{row.account}</td>
                ) : (
                  <>
                    <td>{printMoney(row.cash)}</td>
                    <td>{printMoney(row.bank)}</td>
                  </>
                )}
                <td>{printMoney(row.received)}</td>
                <td>{printMoney(row.paid)}</td>
                <td>{printMoney(row.adjustment)}</td>
                <td>{printMoney(parseFinancialDecimal(row.cash).plus(row.bank).toFixed(4))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </LedgerPrintPaper>
  );
}

export function IncomeStatementPdf({
  current,
  comparative,
  ...company
}: PrintCompany & {
  current: LedgerManagementReport;
  comparative: LedgerManagementReport;
}) {
  const currentLines = incomeStatementLines(current);
  const comparativeLines = incomeStatementLines(comparative);
  return (
    <LedgerPrintPaper
      {...company}
      title="Statement of Profit or Loss"
      currency={current.baseCurrency}
      subtitle={'Income & Expense · ' + range(current)}
    >
      <table className="statement-table">
        <thead>
          <tr>
            <th scope="col">Description</th>
            <th scope="col">{range(current)}</th>
            <th scope="col">{range(comparative)}</th>
          </tr>
        </thead>
        <tbody>
          {currentLines.map(({ label, amount, emphasis }, index) => {
            const earlier = comparativeLines[index];
            return (
              <tr key={label} className={emphasis ? 'statement-' + emphasis : undefined}>
                <th scope="row">{label}</th>
                <td>{current.groups.length ? printMoney(amount.toFixed(4)) : '—'}</td>
                <td>
                  {earlier && comparative.groups.length
                    ? printMoney(earlier.amount.toFixed(4))
                    : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <section className="statement-notes">
        <h3>Ledger reconciliation</h3>
        <p>Income and expense totals agree to the Trial Balance movements for both periods.</p>
        {!current.groups.length && (
          <p>No posted income or expense activity in the selected period.</p>
        )}
        {!comparative.groups.length && (
          <p>No posted income or expense activity in the comparative period.</p>
        )}
        <p className="statement-source">Posted general ledger · Version {current.ledgerVersion}</p>
      </section>
    </LedgerPrintPaper>
  );
}

export function TrialBalancePdf({
  report,
  category,
  grouped,
  ...company
}: PrintCompany & { report: TrialBalanceReport; category: string; grouped: boolean }) {
  const items = [...report.items].sort((a, b) =>
    grouped
      ? a.name.localeCompare(b.name)
      : a.code.localeCompare(b.code, edition.locale, { numeric: true }),
  );
  return (
    <LedgerPrintPaper
      {...company}
      title="Trial Balance"
      currency={report.baseCurrency}
      subtitle={'As at ' + accountingDay(report.to) + ' · Movements ' + range(report)}
      landscape
    >
      {category && <p className="statement-scope">Filtered to {category.replaceAll('_', ' ')}</p>}
      <table className="statement-table statement-trial-table">
        <thead>
          <tr>
            <th scope="col" rowSpan={2}>
              {grouped ? 'Financial statement category' : 'Account code and description'}
            </th>
            <th scope="colgroup" colSpan={2}>
              Opening balances
            </th>
            <th scope="colgroup" colSpan={2}>
              Period movements
            </th>
            <th scope="colgroup" colSpan={2}>
              Closing balances
            </th>
          </tr>
          <tr>
            {trialBalanceColumns.map(([key, label]) => (
              <th key={key} scope="col">
                {label.endsWith('debit') ? 'Debit' : 'Credit'}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <th scope="row">
                {!grouped && <span className="statement-code">{item.code}</span>}
                {grouped ? item.name.replaceAll('_', ' ') : item.name}
              </th>
              {trialBalanceColumns.map(([key]) => (
                <td key={key}>{printMoney(item[key])}</td>
              ))}
            </tr>
          ))}
          <tr className="statement-total">
            <th scope="row">{category ? 'Selected category totals' : 'Company totals'}</th>
            {trialBalanceColumns.map(([key]) => (
              <td key={key}>{printMoney(report.totals[key])}</td>
            ))}
          </tr>
        </tbody>
      </table>
      <section className="statement-notes">
        <h3>Ledger reconciliation</h3>
        {!items.length && <p>No posted balances or movements for this selection.</p>}
        <p>
          {category
            ? 'Selected rows agree to the posted ledger for this category.'
            : 'All rows agree to the posted ledger. Opening, movement and closing debits equal credits.'}
        </p>
        <p>
          {category ? 'Net closing debit / (credit)' : 'Closing debit less credit'} ·{' '}
          {printMoney(balanceDifference(report.totals, 'closing').toFixed(4))} {report.baseCurrency}
        </p>
        <p className="statement-source">Posted general ledger · Version {report.ledgerVersion}</p>
      </section>
    </LedgerPrintPaper>
  );
}
