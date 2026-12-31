import type { ChequeRecord, ChequeKind } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { accountingDay, localDay } from '@/shared/format';
import { LedgerPrintPaper } from '@/features/reports/ledger-print-documents';
import { labels, chequeStatus, chequeMoney, chequePageTotals } from './cheque-actions';

const registerTitle = {
  receive: 'Received cheques',
  payment: 'Issued cheques',
  deposit: 'Cheque deposits',
};
export function ChequePrint({
  kind,
  items,
  page,
  hasMore,
  filters,
  synthetic,
}: {
  kind: ChequeKind;
  items: readonly ChequeRecord[];
  page: number;
  hasMore: boolean;
  filters: { from: string; to: string; search: string };
  synthetic: boolean;
}) {
  const { company, caps, scope, timezone } = useCompany();
  const branchId = scope.viewBranch ?? caps.branchView?.id;
  const branch = caps.branchView?.choices.find((b) => b.id === branchId);
  const scopeName = branch
    ? branch.code + ' · ' + branch.name
    : branchId || !caps.branchView?.companyWide
      ? 'Current branch scope'
      : 'All branches';
  const totals = chequePageTotals(items);
  const dates =
    filters.from || filters.to
      ? (filters.from ? accountingDay(filters.from) : 'First entry') +
        ' – ' +
        (filters.to ? accountingDay(filters.to) : 'Latest entry')
      : 'All entry dates';
  return (
    <LedgerPrintPaper
      title={registerTitle[kind]}
      legalName={company.legalName}
      synthetic={synthetic}
      landscape
      currency={totals.map((t) => t.currency).join(' / ')}
      source="Cheque register"
      subtitle={
        <>
          {scopeName} · {dates}
          {filters.search.trim() ? ' · Search “' + filters.search.trim() + '”' : ''}
        </>
      }
    >
      <table className="statement-table statement-party-table cheque-print-table">
        <caption>
          {page > 1 || hasMore
            ? 'Displayed results only · Register page ' +
              String(page) +
              ' · Up to 50 records per page'
            : 'All matching records'}{' '}
          · {items.length} {items.length === 1 ? 'cheque' : 'cheques'}
        </caption>
        <thead>
          <tr>
            <th scope="col">Entry date</th>
            <th scope="col" className="statement-text">
              Cheque no.
            </th>
            <th scope="col" className="statement-text">
              Cheque date
            </th>
            <th scope="col" className="statement-text">
              Bank
            </th>
            <th scope="col" className="statement-text">
              Credit account
            </th>
            {kind !== 'receive' && (
              <th scope="col" className="statement-text">
                Debit account
              </th>
            )}
            <th scope="col" className="statement-text">
              Status
            </th>
            <th scope="col">Face value</th>
          </tr>
        </thead>
        <tbody>
          {items.map((entry) => (
            <tr key={entry.id}>
              <td className="statement-text">{accountingDay(entry.entryDate)}</td>
              <td className="statement-text statement-wrap">
                {entry.chequeNumber}
                {kind === 'payment' && entry.voucherReference && (
                  <small>Voucher {entry.voucherReference}</small>
                )}
              </td>
              <td className="statement-text">{accountingDay(entry.chequeDate)}</td>
              <td className="statement-text statement-wrap">{entry.bankName}</td>
              <td className="statement-text statement-wrap">{entry.creditAccountName}</td>
              {kind !== 'receive' && (
                <td className="statement-text statement-wrap">{entry.debitAccountName ?? '—'}</td>
              )}
              <td className="statement-text statement-wrap">{labels[chequeStatus(entry)]}</td>
              <td>
                {entry.currency} {chequeMoney(entry.amount)}
              </td>
            </tr>
          ))}
          {totals.map(({ currency, amount }) => (
            <tr key={currency} className="statement-total">
              <th scope="row" colSpan={kind === 'receive' ? 6 : 7}>
                Face value of displayed cheques · All statuses
              </th>
              <td>
                {currency} {amount}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="statement-notes">
        <p>
          Face values include any cancelled or bounced cheques. Use the posted bank ledger to verify
          cash movements.
        </p>
        <p className="statement-source">
          Prepared {accountingDay(localDay(timezone))} · {company.legalName}
        </p>
      </section>
    </LedgerPrintPaper>
  );
}
