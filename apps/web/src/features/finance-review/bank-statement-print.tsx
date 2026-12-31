import type { BankReviewRevision, LedgerMovement } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { accountingDay, eventTime } from '@/shared/format';
import { useCompany } from '@/entities/company-session';
import { printMoney } from '@/features/reports/ledger-print-data';
import { LedgerPrintPaper } from '@/features/reports/ledger-print-documents';
import type { BankRow } from './statement-files';

export function BankStatementPrint({
  review,
  account,
  rows,
  hashes,
  movements,
  synthetic,
}: {
  review: BankReviewRevision;
  account: string;
  rows: readonly BankRow[];
  hashes: ReadonlyMap<string, string>;
  movements: readonly LedgerMovement[];
  synthetic: boolean;
}) {
  const { company, caps, timezone } = useCompany();
  const control = review.control;
  if (!control) return null;
  const view = caps.branchView;
  const branch = view?.choices.find((b) => b.id === view.id);
  const byLine = new Map(movements.map((line) => [line.id, line.journalNumber]));
  const matched = new Map(review.matches.map((match) => [match.rowHash, match.lineIds]));
  const ids = new Set(review.matches.flatMap((match) => match.lineIds));
  const open = movements.filter(({ id }) => !ids.has(id));
  const total = (positive: boolean) =>
    printMoney(
      rows
        .reduce((sum, row) => {
          const amount = parseFinancialDecimal(row.amount);
          return amount.gt(0) === positive ? sum.plus(amount.abs()) : sum;
        }, parseFinancialDecimal('0'))
        .toFixed(),
    );
  const reconciled = control.state === 'reconciled';
  const ledgerTotal = (side: 'debit' | 'credit') =>
    printMoney(
      movements
        .reduce(
          (sum, line) =>
            line.transactionCurrency === review.currency && line.direction === side
              ? sum.plus(line.transactionAmount)
              : sum,
          parseFinancialDecimal('0'),
        )
        .toFixed(),
    );
  const wrapped = { whiteSpace: 'normal', overflowWrap: 'anywhere' } as const;
  return (
    <LedgerPrintPaper
      title="Bank reconciliation statement"
      legalName={company.legalName}
      synthetic={synthetic}
      currency={review.currency}
      source="Saved bank statement and posted ledger"
      landscape
      subtitle={
        <>
          <strong>{account}</strong> · {branch ? branch.code + ' · ' + branch.name : 'All branches'}
          <br />
          {accountingDay(review.from)} to {accountingDay(review.to)} · Revision {review.revision}
        </>
      }
    >
      <table className="statement-table statement-cash-table">
        <thead>
          <tr>
            <th>Statement</th>
            <th>Opening</th>
            <th>Deposits</th>
            <th>Withdrawals</th>
            <th>Closing</th>
            <th>Difference</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Bank statement</th>
            <td>{printMoney(control.opening)}</td>
            <td>{total(true)}</td>
            <td>{total(false)}</td>
            <td>{printMoney(control.closing)}</td>
            <td>{printMoney(control.statementDifference)}</td>
          </tr>
          <tr className="statement-total">
            <th scope="row">General ledger</th>
            <td>{printMoney(control.ledgerOpening)}</td>
            <td>{ledgerTotal('debit')}</td>
            <td>{ledgerTotal('credit')}</td>
            <td>{printMoney(control.ledgerClosing)}</td>
            <td>{printMoney(control.adjustedDifference)}</td>
          </tr>
        </tbody>
      </table>
      <section className="statement-notes">
        <h3>{reconciled ? 'Reconciled' : 'Partial review · Working copy'}</h3>
        <p>
          {review.matches.length} confirmed · {rows.length - review.matches.length} open statement
          rows · {open.length} open ledger entries
        </p>
        <p>
          The ledger difference compares the bank closing balance, adjusted for open items on both
          sides, with the closing ledger balance.
        </p>
        {!reconciled && (
          <p>
            Resolve the open entries or balance differences before treating this statement as
            reconciled.
          </p>
        )}
        {control.note && <p style={wrapped}>{control.note}</p>}
        <p>
          Saved {eventTime(review.recordedAt, timezone)} · Ledger version {review.ledgerVersion} ·
          This review does not certify a period close or independent sign-off.
        </p>
      </section>
      <table className="statement-table statement-cash-table">
        <thead>
          <tr>
            <th>Bank reference</th>
            <th>Date</th>
            <th>Deposit</th>
            <th>Withdrawal</th>
            <th>Match</th>
            <th>Posted journal</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const links = matched.get(hashes.get(row.reference) ?? '');
            const value = parseFinancialDecimal(row.amount);
            return (
              <tr key={row.reference}>
                <th scope="row" style={{ width: '28%' }}>
                  {row.reference}
                </th>
                <td>{accountingDay(row.date)}</td>
                <td>{value.gt(0) ? printMoney(row.amount) : '—'}</td>
                <td>{value.lt(0) ? printMoney(value.abs().toFixed()) : '—'}</td>
                <td>{links ? 'Confirmed' : 'Open'}</td>
                <td style={{ ...wrapped, width: '30%' }}>
                  {links ? links.map((id) => byLine.get(id)).join(', ') : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!!open.length && (
        <table className="statement-table statement-cash-table">
          <thead>
            <tr>
              <th>Open posted journal</th>
              <th>Date</th>
              <th>Currency</th>
              <th>Debit</th>
              <th>Credit</th>
            </tr>
          </thead>
          <tbody>
            {open.map((line) => (
              <tr key={line.id}>
                <th scope="row">{line.journalNumber}</th>
                <td>{accountingDay(line.accountingDate)}</td>
                <td>{line.transactionCurrency}</td>
                <td>{line.direction === 'debit' ? printMoney(line.transactionAmount) : '—'}</td>
                <td>{line.direction === 'credit' ? printMoney(line.transactionAmount) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </LedgerPrintPaper>
  );
}
