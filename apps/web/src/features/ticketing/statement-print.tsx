import { ReportIdentity } from '@/shared/print-header';
import { transactionLabel } from '@erp/contracts';
import type { TicketStatement } from '@erp/contracts';
import { accountingDay, exact } from '@/shared/format';

export function StatementPrint({
  report,
  company,
  generatedAt,
}: {
  report: TicketStatement;
  company: string;
  generatedAt: string;
}) {
  const party = report.party;
  const title = party ? 'Counterparty statement' : 'Ticket balance ranking';
  return (
    <article className="full-ticket-print" aria-label="Full report print copy">
      <ReportIdentity />
      <h1>{title}</h1>
      <h2>
        {company} · {report.currency}
      </h2>
      {party && (
        <h3>
          {party.name} · {party.code}
        </h3>
      )}
      <p>
        Activity {accountingDay(report.from)} to {accountingDay(report.to)} · Balance as of{' '}
        {accountingDay(report.asOf)} · Company scope
      </p>
      <p>
        Identified ticket items · Company ledger reconciliation{' '}
        {report.companyNumerical.replaceAll('_', ' ')}. Company opening balances and other source
        populations require verification.
      </p>
      {party && (
        <dl>
          {[
            ['Opening', report.opening],
            ['Activity debit', report.activityDebit],
            ['Activity credit', report.activityCredit],
            ['Interval closing', report.closing],
            ['As-of balance', party.balance],
          ].map(([label, amount]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{amount === undefined ? 'Unavailable' : exact(amount)}</dd>
            </div>
          ))}
        </dl>
      )}
      <p>
        {party ? report.entries.length : report.items.length} {party ? 'entries' : 'counterparties'}{' '}
        · Generated {generatedAt} · Version <code>{report.version}</code>
      </p>
      {party ? (
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Document reference</th>
              <th>Movement</th>
              <th>Debit</th>
              <th>Credit</th>
              <th>Remaining</th>
            </tr>
          </thead>
          <tbody>
            {report.entries.map((row) => (
              <tr key={row.id} data-entry-id={row.id}>
                <td>{row.date ? accountingDay(row.date) : 'Unavailable'}</td>
                <td>{row.documentNumber}</td>
                <td>{transactionLabel(row.kind)}</td>
                <td>{exact(row.debit)}</td>
                <td>{exact(row.credit)}</td>
                <td>{exact(row.remaining)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Counterparty</th>
              <th>Outstanding</th>
              <th>Overdue</th>
            </tr>
          </thead>
          <tbody>
            {report.items.map((row) => (
              <tr key={row.id}>
                <td>{row.code}</td>
                <td>{row.name}</td>
                <td>{exact(row.balance)}</td>
                <td>{exact(row.overdue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}
