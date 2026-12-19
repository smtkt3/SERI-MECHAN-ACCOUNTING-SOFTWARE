import { BookOpen, CreditCard, UserRound, Plane, ChevronRight } from 'lucide-react';
import { formatFixedDecimal, subtractFinancialDecimals } from '@erp/financial-math';
import type { TicketDetail, TicketSaleView } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { accountingDay, eventTime, summaryMoney } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';

import { Panel } from '@/shared/ui';
import './receipt-overview.css';

export function ReceiptOverview({
  base,
  detail,
  sale,
}: {
  base: string;
  detail: TicketDetail;
  sale: TicketSaleView;
}) {
  const { caps, profile, timezone } = useCompany();
  const { document: doc, receiptEdit: edit, saleItem, terms, history } = detail;
  const format = (value?: string | null) =>
    typeof value === 'string' ? summaryMoney(value, doc.currency) : '—';
  const { amount: selling, supplierAmount: cost } = doc;
  const profit =
    typeof cost === 'string' &&
    selling &&
    (!caps.sectionAccess ||
      (caps.sectionAccess.privateFields.includes('profit') &&
        caps.sectionAccess.privateFields.includes('margin')))
      ? formatFixedDecimal(subtractFinancialDecimals(selling, cost), 4)
      : null;
  const canReport = caps.permissions.includes('travel.reporting.read');
  const showJournal = caps.permissions.includes('accounting.ledger.read');
  const actor = (id?: string | null) =>
    !id
      ? '—'
      : id === profile.id
        ? profile.displayName
        : (history.find((entry) => entry.actorId === id)?.actorName ?? 'Name unavailable');
  const date = doc.accountingDate;
  const dates = '?from=' + date.slice(0, 4) + '-01-01&to=' + date + '&asOf=' + date;
  const figures = [
    ['Selling', selling, 'selling'],
    ...(typeof cost === 'string' ? [['Cost', cost, 'cost']] : []),
    ...(profit ? [['Profit', profit, profit.startsWith('-') ? 'due' : 'profit']] : []),
    ...(typeof edit?.collected === 'string' ? [['Collected', edit.collected, 'paid']] : []),
    ...(typeof saleItem?.remaining === 'string'
      ? [['Balance', saleItem.remaining, /[1-9]/.test(saleItem.remaining) ? 'due' : 'clear']]
      : []),
  ] as const;
  return (
    <>
      <dl className="panel receipt-totals" aria-label="Receipt amounts">
        {figures.map(([name, value, tone]) => (
          <div key={name} data-tone={tone}>
            <dt>
              {name} <span>{doc.currency}</span>
            </dt>
            <dd>{format(value)}</dd>
          </div>
        ))}
      </dl>
      <section className="panel receipt-facts" aria-label="Receipt information">
        <div>
          <h2>
            <UserRound size={16} />
            Customer
          </h2>
          <strong>{doc.customer}</strong>
          <span>{sale.customerPhone === undefined ? terms?.phone : sale.customerPhone}</span>
          {canReport && doc.customerId && (
            <WorkspaceLink
              className="text-link"
              href={base + '/ticket-dashboard/' + doc.customerId + dates}
            >
              Customer statement
            </WorkspaceLink>
          )}
        </div>
        <div>
          <h2>
            <Plane size={16} />
            Travel details
          </h2>
          <strong>
            {sale.route ?? sale.sector} · {accountingDay(sale.travelDate)}
          </strong>
          <span>
            PNR <b>{sale.pnr}</b>
            {sale.route && sale.route !== sale.sector && <> · {sale.sector}</>}
          </span>
          <span>
            {sale.purchaseSource}
            {canReport && sale.supplierId && (
              <>
                {' '}
                ·{' '}
                <WorkspaceLink
                  className="text-link"
                  href={base + '/ticket-dashboard/' + sale.supplierId + dates}
                >
                  Supplier statement
                </WorkspaceLink>
              </>
            )}
          </span>
        </div>
        <div>
          <h2>
            <BookOpen size={16} />
            Accounting
          </h2>
          <strong>
            {accountingDay(date)} · {actor(doc.preparedBy)}
          </strong>
          <span>Entered {eventTime(doc.createdAt, timezone)}</span>
          <span>
            {doc.journalId && showJournal && (
              <WorkspaceLink className="text-link" href={base + '/posted/' + doc.journalId}>
                Posted journal
              </WorkspaceLink>
            )}
            {edit?.changes.map((c) =>
              c.journalId && showJournal ? (
                <WorkspaceLink
                  key={c.version}
                  className="text-link"
                  href={base + '/posted/' + c.journalId}
                >
                  {' '}
                  · Adjustment {c.version}
                </WorkspaceLink>
              ) : null,
            )}
          </span>
        </div>
      </section>
      <details className="receipt-more">
        <summary>
          <ChevronRight size={15} />
          More details
        </summary>
        <dl>
          {(
            [
              ['Sector', sale.sector],
              ['Tax invoice', sale.invoiceReference],
              ['Salesperson', sale.salesperson],
              ['Issued by', sale.issuedByStaff],
              ['Approver', doc.approvedBy ? actor(doc.approvedBy) : null],
              ['Executor', doc.executorId ? actor(doc.executorId) : null],
              ['Supplier settlement', sale.settlementReference ? 'Payable recorded' : null],
              ['Settlement reference', sale.settlementReference],
              ['Note', sale.notes],
            ] as const
          ).map(
            ([k, v]) =>
              v && (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ),
          )}
        </dl>
      </details>
    </>
  );
}

export function ReceiptPayments({ base, detail }: { base: string; detail: TicketDetail }) {
  const { document: doc, paymentHistory, receiptEdit } = detail;
  if (!paymentHistory?.length) return null;
  return (
    <Panel title="Payments" icon={<CreditCard size={18} />}>
      <div className="table-region" aria-label="Posted collections" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Voucher</th>
              <th>Payment date</th>
              <th>Method</th>
              <th>Receiving account</th>
              <th>Reference</th>
              <th className="amount">Collected · {doc.currency}</th>
            </tr>
          </thead>
          <tbody>
            {paymentHistory.map((p) => {
              const rows = receiptEdit?.payments?.filter((x) => x.voucherId === p.id);
              const voucher = (
                <WorkspaceLink className="text-link" href={base + '/ticketing/' + p.id}>
                  {p.reference}
                </WorkspaceLink>
              );
              return rows?.length ? (
                rows.map((row, i) => (
                  <tr key={p.id + '-' + String(i)}>
                    <td>{voucher}</td>
                    <td>{accountingDay(row.valueDate)}</td>
                    <td>{row.method === 'bank' ? 'Bank' : 'Cash'}</td>
                    <td>{row.account}</td>
                    <td>{row.reference ?? '—'}</td>
                    <td className="amount">{summaryMoney(row.amount, doc.currency)}</td>
                  </tr>
                ))
              ) : (
                <tr key={p.id}>
                  <td>{voucher}</td>
                  <td>{accountingDay(p.date)}</td>
                  <td colSpan={3}>See receipt voucher</td>
                  <td className="amount">{summaryMoney(p.amount, doc.currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function ReceiptEdits({ detail }: { detail: TicketDetail }) {
  const { timezone } = useCompany();
  return (
    <>
      {detail.receiptEdit?.changes.map((change) => (
        <details key={change.version} className="receipt-diff">
          <summary>
            Correction {change.version} · {eventTime(change.time, timezone)} · {change.editor}
          </summary>
          <p>{change.reason}</p>
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {change.fields.map((field) => (
                  <tr key={field.label}>
                    <td>{field.label}</td>
                    <td>{field.before ?? '—'}</td>
                    <td>{field.after ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
    </>
  );
}
