'use client';
import { transactionActivity } from '@erp/contracts';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionLabel, transactionDescription } from '@erp/contracts';
import { allowsSection } from '@erp/contracts';
import WorkspaceLink from '@/shared/workspace-link';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  CommercialKind,
  CommercialRecord,
  CommercialRegister,
  PostedJournal,
  PostedJournalLine,
  TicketDetail,
  TicketDocument,
  TicketRefundPage,
} from '@erp/contracts';
import { formatFixedDecimal, subtractFinancialDecimals } from '@erp/financial-math';
import { ArrowLeft, ArrowUpRight, Search, X } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, Status } from '@/shared/ui';
import { ticketPath } from '@/features/ticketing/ticketing-data';

const commercial = {
  hotel: ['Hotel Invoice', '/hotel-invoices/'],
  incentive: ['Incentive Invoice', '/incentive-invoices/'],
  quotation: ['Quotation', '/quotations/'],
  'tax-invoice': ['Tax Invoice', '/tax-invoices/'],
} as const satisfies Record<CommercialKind, readonly [string, string]>;

type RecordType = 'ticket' | 'journal' | CommercialKind;
interface Result {
  id: string;
  type: RecordType;
  label: string;
  reference: string;
  description: string;
  date: string;
  status: string;
}

function useCommercialSearch(kind: CommercialKind, search: string, enabled: boolean) {
  return useCompanyQuery<CommercialRegister>(ticketPath + '/vouchers', { kind, search }, enabled);
}

export function RecordSearch({
  base,
  open,
  close,
}: {
  base: string;
  open: boolean;
  close: () => void;
}) {
  return open ? <SearchDialog base={base} close={close} /> : null;
}

function SearchDialog({ base, close }: { base: string; close: () => void }) {
  const { caps, company } = useCompany();
  const [input, setInput] = useState('');
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState<Result>();
  const [showAll, setShowAll] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    searchField.current?.focus();
  }, []);
  useEffect(() => {
    if (selected) back.current?.focus();
    else searchField.current?.focus();
  }, [selected]);
  const active = term.length >= 3;
  const show = (path: string) => allowsSection(caps.sectionAccess, path);
  const sale = show('/ticketing'),
    receipt = show('/ticketing/new-receipt');
  const serial = term.replace(/[\s-]/g, '');
  const tickets = useCompanyQuery<{ items: TicketDocument[]; nextCursor: string | null }>(
    ticketPath + '/documents',
    {
      search: /^\d{8,18}$/.test(serial) ? serial : term,
      ...(sale !== receipt && { kind: sale ? 'sale' : 'receipt' }),
    },
    active && (sale || receipt) && caps.permissions.includes('travel.ticketing.read'),
  );
  const journals = useCompanyQuery<{ items: PostedJournal[] }>(
    ledgerPath + '/journals/search',
    { search: term },
    active && show('/posted') && caps.permissions.includes('accounting.ledger.read'),
  );
  const canCost = active && caps.permissions.includes('travel.ticketing.cost');
  const hotel = useCommercialSearch('hotel', term, canCost && show('/hotel-invoices'));
  const incentive = useCommercialSearch('incentive', term, canCost && show('/incentive-invoices'));
  const quotation = useCommercialSearch('quotation', term, canCost && show('/quotations'));
  const tax = useCommercialSearch('tax-invoice', term, canCost && show('/tax-invoices'));
  const queries = [tickets, journals, hotel, incentive, quotation, tax];
  const results: Result[] = [
    ...(tickets.data?.items ?? []).map((item): Result => ({
      id: item.id,
      type: 'ticket',
      label: transactionLabel(item.kind),
      reference: item.documentNumber ?? 'Draft ' + item.id.slice(-6),
      description: item.customer,
      date: item.accountingDate,
      status: item.status,
    })),
    ...(journals.data?.items ?? []).map((item): Result => ({
      id: item.id,
      type: 'journal',
      label: transactionLabel(item),
      reference: item.journalNumber,
      description: transactionDescription(item),
      date: item.accountingDate,
      status: 'posted',
    })),
    ...[hotel, incentive, quotation, tax].flatMap((query) =>
      (query.data?.items ?? []).map((item): Result => ({
        id: item.id,
        type: item.kind,
        label: commercial[item.kind][0],
        reference: item.number,
        description: item.title,
        date: item.date,
        status: item.status,
      })),
    ),
  ];
  results.sort((a, b) => {
    const key = term.toLowerCase();
    return (
      (b.reference.toLowerCase() === key ? 1 : 0) - (a.reference.toLowerCase() === key ? 1 : 0) ||
      b.date.localeCompare(a.date)
    );
  });
  const loading = queries.some((query) => query.isFetching);
  const error = queries.find((query) => query.error)?.error;
  const partial = [tickets, hotel, incentive, quotation, tax].some(
    (query) => query.data?.nextCursor,
  );
  return (
    <dialog
      ref={dialog}
      className="native-dialog record-drawer"
      aria-labelledby="record-search-title"
      onClose={close}
    >
      <header className="record-drawer-title">
        <div>
          <p className="muted">{company.legalName}</p>
          <h2 id="record-search-title">{selected ? 'Transaction Passport' : 'Search records'}</h2>
        </div>
        <Button
          type="button"
          variant="ghost"
          aria-label="Close record search"
          onClick={() => {
            dialog.current?.close();
          }}
        >
          <X size={20} />
        </Button>
      </header>
      {selected ? (
        <div className="record-drawer-body stack">
          <div>
            <Button
              ref={back}
              type="button"
              variant="outline"
              onClick={() => {
                setSelected(undefined);
              }}
            >
              <ArrowLeft size={15} /> Search results
            </Button>
          </div>
          <Passport base={base} result={selected} />
        </div>
      ) : (
        <div className="record-drawer-body stack">
          <form
            className="record-search-form"
            onSubmit={(event) => {
              event.preventDefault();
              setTerm(input.trim());
              setShowAll(false);
            }}
          >
            <label>
              Transaction reference
              <input
                ref={searchField}
                type="search"
                value={input}
                autoComplete="off"
                maxLength={100}
                minLength={3}
                required
                placeholder="Ticket, PNR, invoice, receipt or journal"
                onChange={(event) => {
                  setInput(event.target.value);
                }}
              />
            </label>
            <Button type="submit">
              <Search size={16} /> Search
            </Button>
          </form>
          {active && (
            <p role="status" className="muted">
              {loading ? 'Searching company recordsâ€¦' : String(results.length) + ' results'}
            </p>
          )}
          {error && <Failure error={error} />}
          {active && !loading && !results.length && !error && (
            <Notice title="No matching records" />
          )}
          {partial && (
            <p className="muted">
              Some registers have more matches. Enter a fuller reference to narrow the search.
            </p>
          )}
          <ul className="record-results">
            {(showAll ? results : results.slice(0, 24)).map((result) => (
              <li key={result.type + ':' + result.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelected(result);
                  }}
                >
                  <span>
                    <small>
                      <TransactionBadge kind={result.label} /> · {accountingDay(result.date)}
                    </small>
                    <strong>{result.reference}</strong>
                    <span>{result.description}</span>
                  </span>
                  <Status value={result.status} />
                </button>
              </li>
            ))}
          </ul>
          {results.length > 24 && !showAll && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setShowAll(true);
              }}
            >
              Show all loaded results
            </Button>
          )}
        </div>
      )}
    </dialog>
  );
}

function Passport({ base, result }: { base: string; result: Result }) {
  if (result.type === 'ticket') return <TicketPassport base={base} id={result.id} />;
  if (result.type === 'journal') return <JournalPassport base={base} id={result.id} />;
  return <CommercialPassport base={base} id={result.id} kind={result.type} />;
}

function money(currency: string, amount: string | null | undefined) {
  return amount === null || amount === undefined ? 'â€”' : currency + ' ' + exact(amount);
}

function Fields({ values }: { values: [string, ReactNode][] }) {
  return (
    <dl className="passport-fields">
      {values.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value ?? 'â€”'}</dd>
        </div>
      ))}
    </dl>
  );
}

function TicketPassport({ base, id }: { base: string; id: string }) {
  const { caps, timezone } = useCompany();
  const detail = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + id);
  const { document, draft, history } = detail.data ?? {};
  const sale = draft?.kind === 'sale' ? draft : undefined;
  const receipt = draft?.kind === 'receipt' ? draft : undefined;
  const canCost = caps.permissions.includes('travel.ticketing.cost');
  const refundReference = sale && document?.status === 'posted' ? document.documentNumber : null;
  const refundPath = base + '/ticketing/refund';
  if (detail.error) return <Failure error={detail.error} />;
  if (!document || !draft) return <Notice title="Loading ticket evidence" />;
  const due = detail.data?.saleItem?.remaining;
  const collected =
    document.amount !== null && due !== undefined
      ? formatFixedDecimal(subtractFinancialDecimals(document.amount, due), 4)
      : null;
  const journal =
    caps.permissions.includes('accounting.ledger.read') && (document.kind !== 'sale' || canCost)
      ? document.journalId
      : null;
  return (
    <>
      <div className="passport-record-heading">
        <h3>{document.documentNumber ?? 'Draft ' + id.slice(-6)}</h3>
        <Status value={document.status} />
      </div>
      <Fields
        values={[
          ['Document', transactionLabel(document.kind)],
          ['Accounting date', accountingDay(document.accountingDate)],
          ['Billed party', document.customer],
          ['Amount', money(document.currency, document.amount)],
          ...(sale
            ? ([
                ['PNR', sale.pnr],
                ['Invoice reference', sale.invoiceReference],
                ['Ticket numbers', sale.lines.map((line) => line.ticketNumber).join(', ')],
                ['Purchase source', sale.purchaseSource],
                ['Supplier reference', sale.settlementReference],
                ['Collected', money(document.currency, collected)],
                ['Outstanding', money(document.currency, due)],
              ] satisfies [string, ReactNode][])
            : []),
          ...(canCost && sale
            ? [
                ['Supplier cost', money(document.currency, document.supplierAmount)] satisfies [
                  string,
                  ReactNode,
                ],
              ]
            : []),
          [
            'Approval',
            document.approvedBy
              ? 'Independent approval recorded'
              : document.status === 'submitted'
                ? 'Awaiting approval'
                : 'â€”',
          ],
        ]}
      />
      {receipt && (
        <section className="passport-section stack">
          <h4>Recorded payments</h4>
          <ul>
            {receipt.payments.map((payment, index) => (
              <li key={index}>
                {payment.method === 'bank' ? 'Bank' : 'Cash'} ·{' '}
                {money(document.currency, payment.amount)} · {accountingDay(payment.valueDate)}
              </li>
            ))}
          </ul>
          <h4>Applied to</h4>
          <ul>
            {receipt.allocations.map((row) => (
              <li key={row.itemId}>
                <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.itemId}>
                  Open sale receipt
                </WorkspaceLink>{' '}
                · {money(document.currency, row.amount)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {refundReference && canCost && (
        <RefundEvidence base={refundPath} receipt={refundReference} saleId={id} />
      )}
      {journal && <JournalEvidence base={base} id={journal} />}
      {history && history.length > 0 && (
        <section className="passport-section stack">
          <h4>Workflow history</h4>
          <ul>
            {history
              .slice(-12)
              .reverse()
              .map((event, index) => (
                <li key={event.occurredAt + ':' + String(index)}>
                  {transactionActivity(event.action)} · {eventTime(event.occurredAt, timezone)}
                </li>
              ))}
          </ul>
        </section>
      )}
      <Button asChild variant="outline">
        <WorkspaceLink href={base + '/ticketing/' + id}>
          Open record <ArrowUpRight size={15} />
        </WorkspaceLink>
      </Button>
    </>
  );
}

function JournalEvidence({ base, id }: { base: string; id: string }) {
  const entry = useCompanyQuery<{ journal: PostedJournal; lines: PostedJournalLine[] }>(
    ledgerPath + '/journals/' + id,
  );
  if (entry.error) return <Failure error={entry.error} />;
  if (!entry.data) return <Notice title="Loading posted journal" />;
  const { journal, lines } = entry.data;
  return (
    <section className="passport-section stack">
      <h4>
        Posted journal · <TransactionBadge kind={journal} />
      </h4>
      <WorkspaceLink className="text-link mono" href={base + '/posted/' + id}>
        {journal.journalNumber}
      </WorkspaceLink>
      <div className="table-region">
        <table aria-label="Posted journal lines">
          <thead>
            <tr>
              <th>Line</th>
              <th>Account class</th>
              <th>Debit</th>
              <th>Credit</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td>{line.lineNumber}</td>
                <td>{line.accountClassification}</td>
                <td>{money(journal.baseCurrency, line.baseDebit)}</td>
                <td>{money(journal.baseCurrency, line.baseCredit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RefundEvidence({
  base,
  receipt,
  saleId,
}: {
  base: string;
  receipt: string;
  saleId: string;
}) {
  const refunds = useCompanyQuery<TicketRefundPage>(
    ticketPath + '/refunds/search',
    {},
    true,
    undefined,
    { search: receipt },
  );
  return (
    <section className="passport-section stack">
      <h4>Refund records</h4>
      {refunds.error ? (
        <Failure error={refunds.error} />
      ) : refunds.data ? (
        <>
          <ul>
            {refunds.data.items
              .filter((item) => item.draft.saleId === saleId)
              .map((item) => (
                <li key={item.id}>
                  <WorkspaceLink className="text-link" href={base + '-' + item.id}>
                    {item.reference}
                  </WorkspaceLink>{' '}
                  · {item.status}
                </li>
              ))}
          </ul>
          {!refunds.data.nextCursor &&
            !refunds.data.items.some((item) => item.draft.saleId === saleId) && (
              <p className="muted">No linked refund records.</p>
            )}
          {refunds.data.nextCursor && (
            <WorkspaceLink className="text-link" href={base}>
              Open Refund register for more results
            </WorkspaceLink>
          )}
        </>
      ) : (
        <p className="muted">Loading linked refundsâ€¦</p>
      )}
    </section>
  );
}

function JournalPassport({ base, id }: { base: string; id: string }) {
  return <JournalEvidence base={base} id={id} />;
}

function CommercialPassport({
  base,
  id,
  kind,
}: {
  base: string;
  id: string;
  kind: CommercialKind;
}) {
  const detail = useCompanyQuery<CommercialRecord>(ticketPath + '/vouchers/' + id);
  if (detail.error) return <Failure error={detail.error} />;
  if (!detail.data) return <Notice title="Loading voucher" />;
  const item = detail.data;
  return (
    <>
      <div className="passport-record-heading">
        <h3>{item.number}</h3>
        <Status value={item.status} />
      </div>
      <Fields
        values={[
          ['Document', commercial[kind][0]],
          ['Description', item.title],
          ['Entry date', accountingDay(item.date)],
          ['Net amount', money(item.currency, item.totals.net)],
          ['Balance on document', money(item.currency, item.totals.balance)],
        ]}
      />
      <Button asChild variant="outline">
        <WorkspaceLink href={base + commercial[kind][1] + id}>
          Open record <ArrowUpRight size={15} />
        </WorkspaceLink>
      </Button>
    </>
  );
}
