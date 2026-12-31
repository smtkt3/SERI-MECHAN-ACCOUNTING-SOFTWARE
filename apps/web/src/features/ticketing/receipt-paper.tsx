import { createElement, type ImgHTMLAttributes } from 'react';
import type { TicketDetail, TicketSaleView, TicketRefundRecord } from '@erp/contracts';
import { receiptBdtPrice, sumReceiptBdtPrices } from './receipt-bdt';
import { accountingDay, exact, visibleAmount } from '@/shared/format';
import {
  totalMoney,
  passengerCount,
  groupReceiptRows,
  receiptRows,
  receiptSheets,
  receiptWords,
} from './receipt-a5-data';
import type { CompanyPrinting } from '@erp/contracts';
import { positive, receiptPayments, type ReceiptCredits } from './credit-impact';
function Image(props: ImgHTMLAttributes<HTMLImageElement>) {
  return createElement('img', props);
}
export interface PrintProps {
  impact?: ReceiptCredits;
  payment?: boolean;
  detail: TicketDetail;
  sale: TicketSaleView;
  status: string;
  preparedBy: string;
  hideNumbers: boolean;
  detailed: boolean;
  summary?: boolean;
  manifest?: boolean;
  journal: string | null;
  refunds?: TicketRefundRecord[];
  marks?: CompanyPrinting;
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <small>{label}</small>
      <strong>{value}</strong>
    </div>
  );
}

export function ReceiptPaper({
  impact,
  company,
  fallbackLogo,
  payment,
  detail,
  sale,
  status,
  preparedBy,
  hideNumbers,
  detailed,
  summary = false,
  manifest = false,
  journal,
  refunds,
  marks,
}: PrintProps & {
  company: { legalName: string; registrationNumber?: string | null };
  fallbackLogo?: string;
}) {
  const { document: doc, saleItem, receiptEdit, terms } = detail;
  const { currency } = doc;
  const quote = sale.displayQuote;
  const reference =
    quote?.print && !manifest && !payment
      ? sumReceiptBdtPrices(sale.lines.map((line) => receiptBdtPrice(line.sell, quote.rate)))
      : undefined;
  const allocation = impact ? receiptPayments(detail, impact) : undefined;
  const logo =
    marks?.logo ??
    (!marks?.version &&
    /^seri\s+mechan\s+travel(?:\s+sdn\.?\s+bhd\.?)?$/i.test(company.legalName.trim())
      ? fallbackLogo
      : undefined);
  const registration =
    'registrationNumber' in company && typeof company.registrationNumber === 'string'
      ? company.registrationNumber
      : null;
  const mobile = [
    sale.customerPhone === undefined ? terms?.phone : sale.customerPhone,
    sale.secondaryPhone,
  ]
    .filter(Boolean)
    .join(' / ');
  const { rows, flights, carriers, locators } = receiptRows(
    sale,
    receiptEdit?.changes ?? [],
    hideNumbers,
    detailed,
  );
  const group = sale.bookingType === 'GROUP';
  const summaryRows = group && summary ? groupReceiptRows(sale, rows) : null;
  const sheets = summaryRows
    ? [[]]
    : receiptSheets(
        payment
          ? (detail.paymentHistory ?? []).map((entry, index) => ({
              kind: 'ticket' as const,
              index,
              title: entry.reference,
              description: '',
              extra: accountingDay(entry.date),
              amount: entry.amount,
            }))
          : manifest
            ? rows.filter((row) => row.kind === 'ticket')
            : rows,
        hideNumbers,
        !group &&
          company.legalName.length <= 52 &&
          doc.customer.length <= 44 &&
          preparedBy.length <= 42 &&
          !journal,
      );
  const total = doc.amount ?? totalMoney(sale.lines.map((line) => line.sell));
  // Only posted allocations count. A collection plan is never a payment.
  const advance =
    receiptEdit?.collected ??
    (detail.paymentHistory ? totalMoney(detail.paymentHistory.map((p) => p.amount)) : null);
  const due = saleItem?.remaining ?? doc.outstanding;
  const credit = totalMoney(
    (refunds ?? []).filter((r) => r.status === 'posted').map((r) => r.breakdown?.dueOffset ?? '0'),
  );
  const refund = summaryRows
    ? totalMoney(
        (refunds ?? [])
          .filter((r) => r.status === 'posted' && !r.draft.pricing?.plan?.parentId)
          .map((r) => r.breakdown?.netCredit ?? '0'),
      )
    : '0';
  const applied = /[1-9]/.test(credit);
  const paid = doc.status === 'posted' && typeof due === 'string' && !/[1-9]/.test(due);
  const owing = doc.status === 'posted' && !!due && !due.startsWith('-') && /[1-9]/.test(due);
  const state = paid
    ? applied || /[1-9]/.test(refund)
      ? 'Settled'
      : 'Fully paid'
    : owing
      ? advance && /[1-9]/.test(advance)
        ? 'Part paid'
        : 'Unpaid'
      : due?.startsWith('-')
        ? 'Credit'
        : status;
  const airline = Array.from(carriers).join(', ');
  const words = receiptWords(total, currency);
  return (
    <section
      className="customer-print-copy a5-receipt"
      data-market={currency}
      data-layout={summaryRows ? 'summary' : manifest ? 'manifest' : undefined}
      aria-label="A5 landscape receipt"
    >
      {sheets.map((page, p) => (
        <article key={p} className="a5-sheet">
          <div
            className="a5-head"
            style={{ borderColor: marks?.accent }}
            data-position={marks?.position}
            data-scale={marks?.size}
          >
            {logo ? (
              <Image
                loading="eager"
                className="a5-logo"
                src={logo}
                width={164}
                height={51}
                alt="Company logo"
              />
            ) : (
              <span className="a5-initials">
                {company.legalName
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part.charAt(0))
                  .join('')
                  .toUpperCase()}
              </span>
            )}
            <div className="a5-company">
              <strong>{company.legalName}</strong>
              {registration && <small>Registration no. {registration}</small>}
              {marks?.contact && <small>{marks.contact}</small>}
            </div>
            <div className="a5-number">
              <b>
                {doc.status !== 'posted' && status + ' · '}
                {payment
                  ? 'Payment receipt'
                  : summaryRows
                    ? 'Group receipt'
                    : manifest
                      ? 'Passenger list'
                      : 'Receipt'}
              </b>
              <div>
                {doc.documentNumber ?? 'Unnumbered'}
                <span> · </span>
                {accountingDay(doc.accountingDate)}
              </div>
            </div>
          </div>
          {group && (
            <div className="a5-group-title">
              <strong>{sale.groupName ?? 'Group booking'}</strong>
              <span>
                {passengerCount(sale.lines)} passengers · {sale.lines.length} tickets
              </span>
            </div>
          )}
          <div className="a5-contact">
            <Field label="Customer" value={doc.customer} />
            <Field label="Mobile" value={mobile || '—'} />
            <Field
              label="Travel date"
              value={
                flights.size > 1
                  ? 'Multiple dates'
                  : accountingDay([...flights][0] ?? sale.travelDate)
              }
            />
            <Field label="Airline" value={airline.length > 14 ? 'Multiple' : airline || '—'} />
            {!hideNumbers && (
              <Field
                label="PNR"
                value={locators.size > 1 ? 'Multiple' : ([...locators][0] ?? '—')}
              />
            )}
          </div>
          <div className="a5-body">
            <div>
              {summaryRows ? (
                <table aria-label="Group summary" className="a5-group-table">
                  <colgroup>
                    <col style={{ width: '32%' }} />
                    <col style={{ width: '12%' }} />
                    <col style={{ width: '27%' }} />
                    <col />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Ticket / Service</th>
                      <th>Qty</th>
                      <th>Unit price</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summaryRows.map((row, i) => (
                      <tr key={i}>
                        <td>
                          <strong>{row.title}</strong>
                        </td>
                        <td>{row.count}</td>
                        <td>{row.unit === null ? 'Various' : exact(row.unit)}</td>
                        <td>{exact(row.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table aria-label={manifest ? 'Passengers' : 'Receipt items'}>
                  <colgroup>
                    <col style={{ width: '9%' }} />
                    <col />
                    {!hideNumbers && <col style={{ width: '29%' }} />}
                    {!manifest && <col style={{ width: '24%' }} />}
                  </colgroup>
                  <thead>
                    <tr>
                      <th>No.</th>
                      <th>
                        {payment
                          ? 'Voucher / Date'
                          : manifest
                            ? 'Passenger'
                            : 'Passenger / Service'}
                      </th>
                      {!hideNumbers && <th>Ticket no.</th>}
                      {!manifest && <th>Amount</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {page.map((row, i) => {
                      const ticket = row.kind === 'ticket';
                      return (
                        <tr key={i} className={'a5-' + row.kind + '-line'}>
                          <td>{ticket || i === 0 ? row.index + 1 : '↳'}</td>
                          <td colSpan={!ticket && !hideNumbers ? 2 : 1}>
                            {ticket ? (
                              <strong>{row.title}</strong>
                            ) : (
                              <>
                                <b>{row.title}</b>
                                {row.description && <span> · {row.description}</span>}
                              </>
                            )}
                            {row.extra && <small>{row.extra}</small>}
                          </td>
                          {ticket && !hideNumbers && <td>{row.description}</td>}
                          {!manifest && <td>{exact(row.amount)}</td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {summaryRows && /[1-9]/.test(refund) && (
                <div className="a5-journal">
                  Posted refunds · {currency} {exact(refund)} including any credit applied below
                </div>
              )}
              {journal && <div className="a5-journal">Posted journal · {journal}</div>}
            </div>
            {!manifest && (
              <aside className="a5-totals" aria-label="Receipt totals">
                <div className="a5-status">
                  <strong>{currency}</strong>
                  <b data-state={paid ? 'paid' : owing ? 'due' : 'other'}>{state}</b>
                </div>
                <div>
                  <span>Total</span>
                  <strong>{exact(total)}</strong>
                </div>
                {allocation && positive(allocation.added) ? (
                  <div>
                    <span>Received</span>
                    <strong>{exact(allocation.received)}</strong>
                  </div>
                ) : (
                  <div>
                    <span>{currency === 'BDT' ? 'VAT' : currency === 'MYR' ? 'GST' : 'Tax'}</span>
                    <span>—</span>
                  </div>
                )}
                <div className="a5-net">
                  <b>Net Total</b>
                  <strong>{exact(total)}</strong>
                </div>
                <div>
                  <span>{impact ? 'Applied' : 'Advance'}</span>
                  <strong>{visibleAmount(advance)}</strong>
                </div>
                {impact && positive(impact.added) && (
                  <div>
                    <span>Credit added</span>
                    <strong>{exact(impact.added)}</strong>
                  </div>
                )}
                {impact?.trail && positive(impact.trail.paid) && allocation && (
                  <>
                    <div>
                      <span>Credit returned</span>
                      <strong>{exact(impact.trail.paid)}</strong>
                    </div>
                    {positive(impact.trail.recovered) && (
                      <div>
                        <span>Recovered</span>
                        <strong>{exact(impact.trail.recovered)}</strong>
                      </div>
                    )}
                    <div>
                      <span>Net received</span>
                      <strong>{impact.trail.unlinked ? 'Review' : exact(allocation.net)}</strong>
                    </div>
                  </>
                )}
                {impact && positive(impact.used) && (
                  <div>
                    <span>Credit used</span>
                    <strong>{exact(impact.used)}</strong>
                  </div>
                )}
                {applied && (
                  <div>
                    <span>Refund credit</span>
                    <strong>{exact(credit)}</strong>
                  </div>
                )}
                <div className="a5-balance" data-state={paid ? 'paid' : owing ? 'due' : 'other'}>
                  <b>{due?.startsWith('-') ? 'Customer credit' : 'Balance'}</b>
                  <strong>{visibleAmount(due?.replace(/^-/, ''))}</strong>
                </div>
              </aside>
            )}
          </div>
          <div className="a5-end">
            <div className="a5-words">
              {!manifest && (
                <>
                  <small>Net total in words</small>
                  <strong>{words}</strong>
                  {reference && quote && (
                    <small>
                      Ticket sales · {quote.code} {visibleAmount(reference)} · 1 {currency} ={' '}
                      {quote.rate} {quote.code} · {accountingDay(quote.rateDate)}
                    </small>
                  )}
                </>
              )}
              <div>
                Prepared by <b>{preparedBy}</b>
              </div>
            </div>
            {marks?.stamp && (
              <Image loading="eager" src={marks.stamp} alt="Company stamp" width={75} height={75} />
            )}
            <div className="a5-signature">
              {marks?.signature && (
                <Image
                  loading="eager"
                  src={marks.signature}
                  alt="Signature"
                  width={131}
                  height={48}
                />
              )}
              <span>
                {marks?.signatory.length ? marks.signatory : 'Authorised signature'}
                {marks?.designation && <small>{marks.designation}</small>}
              </span>
            </div>
          </div>
          <div className="a5-foot">
            <span>
              {marks?.footer.length
                ? marks.footer
                : 'Thank you for choosing ' + company.legalName + '.'}
            </span>
            <span>
              Page {p + 1} of {sheets.length}
            </span>
          </div>
        </article>
      ))}
    </section>
  );
}
