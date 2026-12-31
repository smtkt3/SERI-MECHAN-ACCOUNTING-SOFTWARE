import { BookOpen, CreditCard, UserRound, Plane, ChevronRight, Pencil } from 'lucide-react';
import { formatFixedDecimal, subtractFinancialDecimals } from '@erp/financial-math';
import {
  allowsSection,
  type CardRegister,
  type ReceiptEditInfo,
  type TicketDetail,
  type TicketSaleView,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ticketPath, totalMoney } from './ticketing-data';
import { CaptureStatus, linkedCapture } from './posted-card';
import { currentFlight } from './receipt-service';
import { ReceiptSlip } from './receipt-slip';
import { accountingDay, eventTime, summaryMoney } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';

import { Panel } from '@/shared/ui';
import { creditLink, positive, receiptPayments, type ReceiptCredits } from './credit-impact';
import { CreditPaymentRows } from './credit-voucher';
import './receipt-overview.css';

export function ReceiptOverview({
  base,
  detail,
  sale,
  impact,
}: {
  impact?: ReceiptCredits;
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
  const flight =
    sale.lines.length === 1 ? currentFlight(detail, sale.lines[0]?.ticketNumber ?? '') : undefined;
  const date = doc.accountingDate;
  const through = impact && impact.today > date ? impact.today : date;
  const dates = '?from=' + date.slice(0, 4) + '-01-01&to=' + through + '&asOf=' + through;
  const payments = impact ? receiptPayments(detail, impact) : undefined;
  const figures = [
    ['Selling', selling, 'selling'],
    ...(typeof cost === 'string' ? [['Cost', cost, 'cost']] : []),
    ...(profit ? [['Profit', profit, profit.startsWith('-') ? 'due' : 'profit']] : []),
    ...(typeof edit?.collected === 'string'
      ? [[payments ? 'Gross received' : 'Collected', payments?.received ?? edit.collected, 'paid']]
      : []),
    ...(impact?.trail && positive(impact.trail.paid) && payments
      ? [
          ['Credit returned', impact.trail.paid, 'returned'],
          ...(positive(impact.trail.recovered)
            ? [['Recovered', impact.trail.recovered, 'paid']]
            : []),
          ...(!impact.trail.unlinked ? [['Net received', payments.net, 'paid']] : []),
        ]
      : []),
    ...(impact ? [[impact.label, impact.available, 'credit']] : []),
    ...(typeof saleItem?.remaining === 'string'
      ? [
          [
            saleItem.remaining.startsWith('-')
              ? 'Receipt credit'
              : impact
                ? 'Outstanding'
                : 'Balance',
            saleItem.remaining.replace(/^-/, ''),
            saleItem.remaining.startsWith('-')
              ? 'credit'
              : /[1-9]/.test(saleItem.remaining)
                ? 'due'
                : 'clear',
          ],
        ]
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
            <dd>
              {format(value)}
              {tone === 'credit' && positive(value) && ' CR'}
            </dd>
          </div>
        ))}
      </dl>
      {impact && (
        <div className="receipt-credit-tools">
          <span>
            <b>{impact.label}</b> · {impact.branch} · {format(impact.available)} available
            {positive(impact.pending) && ' · ' + format(impact.pending) + ' reserved'}
            {impact.trail?.unlinked
              ? ' · Source needs review'
              : impact.trail &&
                  positive(impact.trail.paid) &&
                  !positive(impact.trail.reserved) &&
                  !positive(impact.trail.available) &&
                  saleItem?.remaining &&
                  !positive(saleItem.remaining)
                ? ' · Fully settled'
                : ''}
            {impact.trail &&
              positive(impact.trail.moved) &&
              ' · Applied elsewhere ' + format(impact.trail.moved)}
          </span>
          <div className="actions">
            {impact.canApply && (
              <WorkspaceLink
                className="button outline"
                href={creditLink(
                  base,
                  impact.partyId,
                  impact.branchId,
                  'apply',
                  impact.target,
                  impact.advances.find((a) => positive(a.remaining))?.id,
                )}
              >
                Use credit
              </WorkspaceLink>
            )}
            {impact.canReturn && (
              <WorkspaceLink
                className="button outline"
                href={creditLink(
                  base,
                  impact.partyId,
                  impact.branchId,
                  'request',
                  undefined,
                  impact.advances.find((a) => positive(a.remaining))?.id,
                )}
              >
                Return credit
              </WorkspaceLink>
            )}
            <WorkspaceLink
              className="text-link"
              href={creditLink(base, impact.partyId, impact.branchId)}
            >
              Credit history
            </WorkspaceLink>
          </div>
        </div>
      )}
      <section className="panel receipt-facts" aria-label="Receipt information">
        <div>
          <h2>
            <UserRound size={16} />
            Customer
          </h2>
          <strong>{doc.customer}</strong>
          <span>
            {[
              sale.customerPhone === undefined ? terms?.phone : sale.customerPhone,
              sale.secondaryPhone,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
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
            {sale.bookingType &&
              (sale.bookingType === 'GROUP' ? (sale.groupName ?? 'Group') + ' · ' : 'FIT · ')}
            {sale.route ?? sale.sector} · {accountingDay(flight?.travelDate ?? sale.travelDate)}
          </strong>
          <span>
            PNR <b>{flight?.pnr ?? sale.pnr}</b>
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

export { receiptPaymentRows } from './credit-impact';

export function ReceiptPayments({
  base,
  detail,
  edit,
  impact,
}: {
  base: string;
  detail: TicketDetail;
  edit?: (voucherId: string) => void;
  impact?: ReceiptCredits;
}) {
  const { document: doc } = detail;
  const { groups, received, applied, added, net } = receiptPayments(detail, impact);
  const { caps } = useCompany();
  const hasCards = groups.some((group) => group.lines.some((leg) => leg.card));
  const canViewCards =
    hasCards &&
    caps.permissions.includes('travel.ticketing.collect') &&
    caps.permissions.includes('accounting.ledger.read') &&
    allowsSection(caps.sectionAccess, '/ticketing/new-receipt');
  const cards = useCompanyQuery<CardRegister>(ticketPath + '/cards', {}, canViewCards);
  if (!groups.length) return null;
  const fmt = (v: string) => summaryMoney(v, doc.currency);
  const money = (v: string) => doc.currency + ' ' + fmt(v);
  const breakdown = new Map<string, { label: string; amounts: string[] }>();
  const method = (key: string) =>
    key === 'card'
      ? 'Credit card'
      : key === 'bank'
        ? 'Bank'
        : key === 'cash'
          ? 'Cash'
          : key === 'credit'
            ? 'Credit'
            : 'Other allocations';
  const split = positive(added) || groups.some((g) => g.application);
  for (const g of groups)
    for (const row of g.lines) {
      if (!positive(row.received)) continue;
      const tender = row.card ? 'card' : row.method;
      const key = tender + '/' + (row.accountId ?? row.account);
      const entry = breakdown.get(key) ?? {
        label: method(tender) + (row.method === 'other' ? '' : ' · ' + row.account),
        amounts: [],
      };
      entry.amounts.push(row.received);
      breakdown.set(key, entry);
    }
  return (
    <Panel title="Payments" icon={<CreditCard size={18} />}>
      <div className="table-region receipt-payments" aria-label="Posted collections" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Voucher</th>
              <th>Payment date</th>
              <th>Method</th>
              <th>
                {impact?.trail?.events.length ? 'Account / destination' : 'Receiving account'}
              </th>
              <th className="amount">
                {split ? 'Received' : 'Collected'} · {doc.currency}
              </th>
              {split && (
                <>
                  <th className="amount">Applied</th>
                  <th className="amount" title="Credit added or used">
                    Credit ±
                  </th>
                </>
              )}
              <th className="receipt-actions-column">Actions</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(
              (
                {
                  payment: p,
                  lines,
                  received: paid,
                  added: extra,
                  application,
                  editable,
                  extra: links,
                },
                n,
              ) => {
                const isVoucher = !application && !links.some((e) => e.id === p.id);
                const label = application ? 'Credit applied' : p.reference;
                const fields: [string, string][] = [
                  ['Customer', doc.customer],
                  ['Payment date', accountingDay(p.date)],
                  [isVoucher ? 'Voucher' : 'Reference', p.reference],
                  ...lines
                    .filter((l) => positive(l.received) && l.method !== 'other')
                    .map((l): [string, string] => [
                      method(l.card ? 'card' : l.method),
                      l.account + ' · ' + money(l.received),
                    ]),
                  ...(!application ? [['Received', money(paid)] as [string, string]] : []),
                  ['Applied to this receipt', money(p.amount)],
                  ...(positive(extra) ? [['Credit added', money(extra)] as [string, string]] : []),
                  ...(impact?.trail?.events.flatMap(({ event: e }) => {
                    if (e.kind !== 'pay' && !e.restorePayoutId) return [];
                    const portion = totalMoney(
                      (e.funding ?? [])
                        .filter((s) => links.some((l) => l.id === s.advanceId))
                        .map((s) => s.amount),
                    );
                    return positive(portion)
                      ? [
                          [
                            e.restorePayoutId ? 'Recovered' : 'Credit returned',
                            (e.restorePayoutId ? '' : 'CPV-') +
                              String(e.journal) +
                              ' · ' +
                              money(portion),
                          ] as [string, string],
                        ]
                      : [];
                  }) ?? []),
                ];
                return lines.map((row, i) => {
                  const item =
                    canViewCards && !cards.isError
                      ? linkedCapture(cards.data, doc.id, p.id, row)
                      : undefined;
                  return (
                    <tr key={[p.id, n, i].join('-')}>
                      <td>
                        {isVoucher ? (
                          <WorkspaceLink className="text-link" href={base + '/ticketing/' + p.id}>
                            {label}
                          </WorkspaceLink>
                        ) : (
                          label
                        )}
                        {positive(row.added) &&
                          links.map((e) => (
                            <small className="receipt-credit-ref" key={e.id}>
                              {e.journal}
                            </small>
                          ))}
                      </td>
                      <td>{accountingDay(row.valueDate)}</td>
                      <td>
                        <span
                          className="receipt-method"
                          data-method={row.card ? 'card' : row.method}
                        >
                          {method(row.card ? 'card' : row.method)}
                        </span>
                      </td>
                      <td>
                        {row.account}
                        {(application || row.reference) && (
                          <small className="receipt-credit-ref">
                            Ref · {application ? p.reference : row.reference}
                          </small>
                        )}
                        {item ? (
                          <CaptureStatus item={item} currency={doc.currency} />
                        ) : row.card && canViewCards ? (
                          <small className="receipt-credit-ref">
                            {cards.isPending ? 'Checking deposit…' : 'Deposit status unavailable'}
                          </small>
                        ) : null}
                      </td>
                      <td className="amount">{application ? '—' : fmt(row.received)}</td>
                      {split && (
                        <>
                          <td className="amount">{fmt(row.applied)}</td>
                          <td className="amount credit-figure">
                            {application
                              ? '−' + fmt(row.applied)
                              : positive(row.added)
                                ? '+' + fmt(row.added)
                                : '—'}
                          </td>
                        </>
                      )}
                      {i === 0 && (
                        <td className="receipt-actions-column" rowSpan={lines.length}>
                          <div className="receipt-row-tools">
                            {edit && editable && (
                              <button
                                type="button"
                                className="button receipt-row-edit"
                                data-variant="outline"
                                title="Edit payment"
                                aria-label={'Edit payment ' + p.reference}
                                onClick={() => {
                                  edit(p.id);
                                }}
                              >
                                <Pencil size={15} aria-hidden="true" />
                              </button>
                            )}
                            {positive(paid) || application ? (
                              <ReceiptSlip
                                title={application ? 'Credit applied' : 'Payment received'}
                                voucherId={isVoucher ? p.id : undefined}
                                receipt={doc.documentNumber}
                                label={'Print payment ' + p.reference}
                                fields={fields}
                              />
                            ) : (
                              '—'
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                });
              },
            )}
            {split && impact?.trail && (
              <CreditPaymentRows base={base} trail={impact.trail} party={doc.customer} />
            )}
          </tbody>
          {split && (
            <tfoot>
              <tr>
                <th colSpan={4}>Gross received · {doc.currency}</th>
                <th className="amount">{fmt(received)}</th>
                <th className="amount">{fmt(applied)}</th>
                <th className="amount credit-figure">{fmt(added)}</th>
                <td />
              </tr>
              {impact?.trail && positive(impact.trail.paid) && (
                <tr>
                  <th colSpan={4}>Net received · {doc.currency}</th>
                  <th className="amount">{impact.trail.unlinked ? 'Review source' : fmt(net)}</th>
                  <th colSpan={3} />
                </tr>
              )}
            </tfoot>
          )}
        </table>
      </div>
      {hasCards && (
        <div className="receipt-card-guide">
          <span>
            Collected includes the gross card amount. Only a confirmed deposit increases the bank
            balance. Use Refund for customer returns.
          </span>
          {canViewCards && (
            <WorkspaceLink
              className="text-link"
              href={base + '/card-settlements?sale=' + encodeURIComponent(doc.id)}
            >
              Card settlements
            </WorkspaceLink>
          )}
        </div>
      )}
      {impact?.trail && positive(impact.trail.paid) && (
        <small className="credit-gross-label">Gross collections by account · before returns</small>
      )}
      {breakdown.size > 0 && (
        <dl className="receipt-breakdown" aria-label="Collections by account">
          {[...breakdown].map(([key, group]) => (
            <div key={key}>
              <dt>{group.label}</dt>
              <dd>{money(totalMoney(group.amounts))}</dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}

export function ReceiptChange({ change }: { change: ReceiptEditInfo['changes'][number] }) {
  const { timezone } = useCompany();
  return (
    <details className="receipt-diff">
      <summary>
        {change.reason} <span>{change.fields.length ? 'View changes' : 'Details'}</span>
      </summary>
      <small>
        Revision {change.version} · {eventTime(change.time, timezone)} · {change.editor}
      </small>
      <div className="receipt-diff-fields">
        {change.fields.map((field) => (
          <div key={field.label}>
            <strong>{field.label}</strong>
            <span>
              <small>Before</small> {field.before ?? '—'}
            </span>
            <span>
              <small>After</small> {field.after ?? '—'}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}
