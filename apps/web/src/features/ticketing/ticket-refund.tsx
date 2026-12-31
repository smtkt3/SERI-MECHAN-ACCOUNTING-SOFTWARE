'use client';
import { EmailAction } from '@/features/mail/mail-centre';
import { allowsSection } from '@erp/contracts';

import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { createPortal } from 'react-dom';
import { BrandLogo, BrandEnd, usePrintBranding } from '@/shared/print-branding';
import { clearFormIssues, showFormIssues, type FormIssue } from '@/shared/form-validation';
import { useEffect, useId, useState, useMemo, useRef } from 'react';
import { FilePlus2, Printer, List, Save, Search, Ticket, Undo2 } from 'lucide-react';
import {
  ticketRefundDraftSchema,
  type TicketRefundDraft,
  type TicketRefundOptions,
  type TicketRefundPage,
  type TicketRefundRecord,
  type TicketRefundSale,
  type TicketRefundSource,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';
import { canDirectTicket, OwnerRefund, type OwnerConfirmation } from './owner-post';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';
import './ticket-refund.css';

const path = ticketPath + '/refunds';
const editHref = (base: string, id: string) => base + '/ticketing/refund-' + id;

function useRefundSearch<T>(endpoint: string, body: object, enabled = true) {
  return useCompanyQuery<T>(endpoint, {}, enabled, undefined, body);
}

export function TicketRefund({
  base,
  refundId,
  newDraft,
  saleId,
}: {
  base: string;
  refundId?: string;
  newDraft?: boolean;
  saleId?: string;
}) {
  const { caps } = useCompany();
  const canRead = caps.permissions.includes('travel.ticketing.cost');
  const canWrite = caps.permissions.includes('travel.ticketing.draft');
  const [settleId, setSettleId] = useState<string>();
  const settling = !!refundId && refundId === settleId;
  const record = useCompanyQuery<TicketRefundRecord>(
    path + '/' + (refundId ?? ''),
    {},
    canRead && Boolean(refundId),
  );
  if (!canRead || (newDraft && !canWrite))
    return (
      <Notice title="Access restricted" tone="error">
        Your role cannot open this refund page.
      </Notice>
    );
  if (record.error) return <Failure error={record.error} />;
  if (refundId && !record.data) return <Notice title="Loading refund" />;
  if (newDraft || record.data?.draft.pricing?.plan)
    return (
      <RefundDesk
        key={(record.data?.id ?? saleId ?? 'new') + String(record.data?.version) + String(settling)}
        base={base}
        canWrite={canWrite}
        initialSaleId={saleId}
        saved={settling ? undefined : record.data}
        parent={settling ? record.data : undefined}
        onContinue={() => {
          setSettleId(refundId);
        }}
      />
    );
  if (record.data)
    return (
      <RefundForm
        key={record.data.id + ':' + String(record.data.version)}
        base={base}
        saved={record.data}
        initialSaleId={saleId}
        canWrite={canWrite}
      />
    );
  return <RefundRegister base={base} canWrite={canWrite} />;
}

function RefundRegister({ base, canWrite }: { base: string; canWrite: boolean }) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [queue, setQueue] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const results = useRefundSearch<TicketRefundPage>(path + '/search', {
    ...(search && { search }),
    ...(queue && { queue }),
    ...(cursor && { cursor }),
  });
  const next = results.data?.nextCursor;
  return (
    <div className="stack ticket-refund">
      <PageHeading
        title="Refund"
        icon={<Undo2 size={21} />}
        actions={
          canWrite && (
            <Button asChild>
              <WorkspaceLink href={editHref(base, 'new')}>
                <FilePlus2 size={16} /> New Refund
              </WorkspaceLink>
            </Button>
          )
        }
      />
      <Panel title="Refund register">
        <form
          className="refund-search"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(input.trim());
            setPages([]);
          }}
        >
          <label>
            Find refund
            <input
              value={input}
              maxLength={100}
              placeholder="Refund reference, receipt number, PNR or customer"
              onChange={(event) => {
                setInput(event.target.value);
              }}
            />
          </label>
          <label>
            Follow-up
            <select
              value={queue}
              onChange={(e) => {
                setQueue(e.target.value);
                setPages([]);
              }}
            >
              <option value="">All refunds</option>
              <option value="review">Awaiting approval or posting</option>
              <option value="customer">Customer balance</option>
              <option value="supplier">Supplier outstanding</option>
              <option value="overdue">Overdue</option>
              <option value="disputed">Disputed</option>
              <option value="closed">Settled</option>
            </select>
          </label>
          <Button type="submit" variant="outline">
            <Search size={16} /> Search
          </Button>
        </form>
        {results.error ? (
          <Failure error={results.error} />
        ) : (
          <div className="table-region">
            <table aria-label="Refund register">
              <thead>
                <tr>
                  <th>Refund reference</th>
                  <th>Entry date</th>
                  <th>Receipt</th>
                  <th>PNR</th>
                  <th>Agent / customer</th>
                  <th className="amount">Recovered</th>
                  <th className="amount">Paid out</th>
                  <th className="amount">Supplier pending</th>
                  <th className="amount">Customer balance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {results.data?.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <WorkspaceLink className="text-link mono" href={editHref(base, item.id)}>
                        {item.reference}
                      </WorkspaceLink>
                    </td>
                    <td>{accountingDay(item.draft.entryDate)}</td>
                    <td>
                      {item.receiptNumber}
                      {item.bookingType && (
                        <small> · {item.bookingType === 'GROUP' ? 'Group' : 'FIT'}</small>
                      )}
                    </td>
                    <td className="mono">{item.pnr}</td>
                    <td>{item.billedTo}</td>
                    <td className="amount">
                      {item.draft.supplier.amount
                        ? exact(item.draft.supplier.amount) + ' ' + item.currency
                        : '—'}
                    </td>
                    <td className="amount">
                      {item.draft.customer.amount
                        ? exact(item.breakdown?.paidNow ?? item.draft.customer.amount) +
                          ' ' +
                          item.currency
                        : '—'}
                    </td>
                    <td className="amount">
                      {item.progress ? exact(item.progress.supplier) : '—'}
                    </td>
                    <td className="amount">
                      {item.progress ? exact(item.progress.customer) : '—'}
                    </td>
                    <td>
                      {item.draft.pricing?.plan?.parentId ? 'Settlement · ' : ''}
                      {item.status}
                      {item.progress?.disputed && ' · Disputed'}
                      {item.progress?.overdue && ' · Overdue'}
                    </td>
                  </tr>
                ))}
                {!results.data?.items.length && (
                  <tr>
                    <td colSpan={10}>
                      {results.isPending ? 'Loading refunds…' : 'No refunds found.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {(pages.length > 0 || next) && (
          <div className="refund-pagination actions">
            <Button
              variant="outline"
              disabled={!pages.length}
              onClick={() => {
                setPages(pages.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!next}
              onClick={() => {
                if (next) setPages([...pages, next]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

type Pricing = NonNullable<TicketRefundDraft['pricing']>;
const emptyPricing = (): Pricing => ({ lines: [], airlinePenalty: '0', agencyFee: '0' });
function previewPricing(pricing: Pricing, due: string) {
  try {
    const gross = parseFinancialDecimal(totalMoney(pricing.lines.map((row) => row.gross)));
    const supplier = parseFinancialDecimal(
      totalMoney(pricing.lines.map((row) => row.supplierCredit)),
    );
    const penalty = parseFinancialDecimal(pricing.airlinePenalty);
    const fee = parseFinancialDecimal(pricing.agencyFee);
    if (penalty.isNegative() || fee.isNegative() || (!penalty.isZero() && !pricing.penaltyBearer))
      return;
    const credit = gross.minus(fee).minus(pricing.penaltyBearer === 'customer' ? penalty : '0');
    if (credit.isNegative()) return;
    const available = parseFinancialDecimal(due);
    const offset = credit.lessThan(available) ? credit : available;
    return {
      gross: gross.toFixed(4),
      supplierCredit: supplier.toFixed(4),
      netCredit: credit.toFixed(4),
      dueBefore: available.toFixed(4),
      dueOffset: offset.toFixed(4),
      payout: credit.minus(offset).toFixed(4),
      dueAfter: available.minus(offset).toFixed(4),
    };
  } catch {
    return;
  }
}

function RefundForm({
  base,
  saved,
  initialSaleId,
  canWrite,
}: {
  base: string;
  saved?: TicketRefundRecord;
  initialSaleId?: string;
  canWrite: boolean;
}) {
  const { timezone, dirty, caps } = useCompany();
  const approvalInbox = useApprovalInbox(Boolean(saved)).data;
  const approval = approvalInbox?.items.find((item) => item.sourceId === saved?.id);
  const router = useRouter();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  const refundFormId = useId();
  const today = localDay(timezone);
  const [draft, setDraft] = useState<TicketRefundDraft>(
    () =>
      saved?.draft ?? {
        saleId: initialSaleId ?? '',
        entryDate: today,
        tickets: [],
        pricing: emptyPricing(),
        action: 'not_applied',
        supplier: { date: today },
        customer: { date: today },
      },
  );
  const [input, setInput] = useState('');
  const search = useDebouncedValue(input.trim());
  const [validation, setValidation] = useState<string>();
  const source = useCompanyQuery<TicketRefundSource>(
    path + '/sources/' + draft.saleId,
    {},
    Boolean(draft.saleId),
  );
  const receipts = useRefundSearch<TicketRefundSale[]>(
    path + '/sources/search',
    search ? { search } : {},
    !saved,
  );
  const options = useCompanyQuery<TicketRefundOptions>(path + '/options');
  const command = useTicketCommand(saved?.id ?? 'new-refund', path + '/operations/');
  const isLocked =
    !canWrite ||
    (saved !== undefined && (saved.status !== 'draft' || !saved.isOwner)) ||
    command.working ||
    Boolean(command.pending && !command.pending.absent);
  const selection =
    source.data?.tickets.filter((ticket) => draft.tickets.includes(ticket.line)) ?? [];
  const sale = source.data;
  const pricing = draft.pricing;
  const serviceRefund = pricing?.ancillaryIndex !== undefined;
  const services =
    sale?.tickets.flatMap((ticket) =>
      (ticket.ancillaries ?? []).map((a) => ({
        ...a,
        line: ticket.line,
        passenger: ticket.passenger,
        ticket: ticket.number,
        key: String(ticket.line) + '-' + String(a.index),
      })),
    ) ?? [];
  const serviceKey = serviceRefund
    ? String(draft.tickets[0]) + '-' + String(pricing.ancillaryIndex)
    : '';
  const service = services.find((a) => a.key === serviceKey);
  const preview = pricing && sale ? previewPricing(pricing, sale.due) : undefined;
  const amounts = saved && saved.status !== 'draft' ? saved.breakdown : preview;
  const [edited, setEdited] = useState(false);
  function changePricing(patch: Partial<Pricing>) {
    update({ pricing: { ...(pricing ?? emptyPricing()), ...patch } });
  }
  async function transition(
    action: 'submit' | 'approve' | 'post' | 'withdraw',
    ownerConfirmation?: OwnerConfirmation,
  ) {
    if (!saved) return;
    const result = await command.run(action, path + '/' + saved.id + '/' + action, {
      expectedVersion: saved.version,
      ...(ownerConfirmation && { ownerConfirmation }),
    });
    if (result) go(result.id);
  }
  function update(patch: Partial<TicketRefundDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setValidation(undefined);
    setEdited(true);
    dirty(true);
  }
  function go(id: string) {
    dirty(false);
    if (id !== saved?.id) router.push(editHref(base, id));
  }
  async function save() {
    if (isLocked) return;
    if (!sale || !draft.tickets.length) {
      setValidation('Select a posted receipt and at least one ticket.');
      return;
    }
    if (
      serviceRefund &&
      (!service ||
        service.refunded ||
        !preview ||
        parseFinancialDecimal(preview.supplierCredit).greaterThan(service.supplierCredit))
    ) {
      setValidation(
        'Choose an available ancillary and enter supplier credit up to its original cost.',
      );
      return;
    }
    if (pricing && !preview) {
      setValidation(
        'Check the eligible amounts, penalty bearer and agency fee. Deductions cannot exceed the refund.',
      );
      return;
    }
    const parsed = ticketRefundDraftSchema.safeParse(
      pricing && preview
        ? {
            ...draft,
            customer: { ...draft.customer, amount: preview.payout },
            supplier: { ...draft.supplier, amount: preview.supplierCredit },
          }
        : draft,
    );
    if (!parsed.success) {
      setValidation(
        'Check the dates, refund amounts, RA number and notes. Amounts accept up to four decimal places.',
      );
      return;
    }
    const result = await command.run(
      'save',
      saved ? path + '/' + saved.id : path,
      { draft: parsed.data, ...(saved && { expectedVersion: saved.version }) },
      saved ? 'PATCH' : 'POST',
    );
    if (result) go(result.id);
  }
  async function discard() {
    if (!saved || !window.confirm('Discard this refund draft and release its selected tickets?'))
      return;
    const result = await command.run('discard', path + '/' + saved.id + '/discard', {
      expectedVersion: saved.version,
    });
    if (result) go(result.id);
  }
  return (
    <div className="stack ticket-refund ticket-refund-editor">
      <PageHeading
        title={saved ? 'Refund' : 'New Refund'}
        icon={<Undo2 size={21} />}
        actions={
          <>
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/ticketing/refund'}>
                <List size={16} /> Data List
              </WorkspaceLink>
            </Button>
            {saved && (
              <>
                {allowsSection(caps.sectionAccess, '/ticketing/refund', 'post') &&
                  saved.status === 'draft' &&
                  saved.isOwner &&
                  saved.draft.pricing &&
                  ((saved.postingMode ?? approvalInbox?.mode) === 'standard' ? (
                    !canDirectTicket(caps.permissions, 'refund') ? (
                      <small>Draft only</small>
                    ) : (
                      <OwnerRefund
                        saved={saved}
                        disabled={edited || command.working}
                        confirm={(intent) => transition('submit', intent)}
                      />
                    )
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={edited || command.working}
                      onClick={() => void transition('submit')}
                    >
                      {(saved.postingMode ?? approvalInbox?.mode) === 'custom'
                        ? 'Submit · may post immediately'
                        : 'Submit for approval'}
                    </Button>
                  ))}
                {approval && (saved.status === 'submitted' || saved.status === 'approved') && (
                  <Button asChild variant="outline">
                    <WorkspaceLink href={base + '/approvals/' + approval.id}>
                      View approval request
                    </WorkspaceLink>
                  </Button>
                )}
                {!approval &&
                  saved.status === 'submitted' &&
                  saved.canReview &&
                  caps.permissions.includes('travel.ticketing.approve') && (
                    <Button
                      type="button"
                      disabled={command.working}
                      onClick={() => void transition('approve')}
                    >
                      Approve refund
                    </Button>
                  )}
                {!approval &&
                  saved.canPost &&
                  caps.permissions.includes('travel.ticketing.post') && (
                    <Button
                      type="button"
                      disabled={command.working}
                      onClick={() => void transition('post')}
                    >
                      Post refund
                    </Button>
                  )}
                {allowsSection(caps.sectionAccess, '/ticketing/refund', 'cancel') &&
                  saved.isOwner &&
                  (saved.status === 'submitted' || saved.status === 'approved') && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={command.working}
                      onClick={() => void transition('withdraw')}
                    >
                      Return to draft
                    </Button>
                  )}
              </>
            )}
            {canWrite && (!saved || (saved.status === 'draft' && saved.isOwner)) && (
              <>
                {saved && allowsSection(caps.sectionAccess, '/ticketing/refund', 'cancel') && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isLocked || command.pending?.action === 'save'}
                    onClick={() => void discard()}
                  >
                    Discard Draft
                  </Button>
                )}
                <Button
                  type="submit"
                  form={refundFormId}
                  disabled={isLocked || !selection.length || command.pending?.action === 'discard'}
                >
                  <Save size={16} /> Save Draft
                </Button>
              </>
            )}
          </>
        }
      />
      <TicketFeedback
        command={command}
        recover={(result) => {
          go(result.id);
        }}
      />
      {validation && (
        <Notice title="Check refund details" tone="error">
          {validation}
        </Notice>
      )}
      <Panel title="Refund and receipt">
        <div className="refund-lookup">
          <div className="refund-meta refund-fields">
            <label>
              Refund No.
              <input readOnly value={saved?.reference ?? ''} placeholder="Assigned on save" />
            </label>
            <label>
              Entry Date
              <DateInput
                type="date"
                form={refundFormId}
                required
                disabled={isLocked}
                value={draft.entryDate}
                onChange={(event) => {
                  update({ entryDate: event.target.value });
                }}
              />
            </label>
            {saved && <span className="refund-state">{saved.status}</span>}
          </div>
          <div className="refund-receipt-entry">
            <div className="refund-fields refund-receipt-choice">
              {saved ? (
                <ReadField label="Receipt" value={saved.receiptNumber} />
              ) : (
                <SearchSelect
                  label="Receipt"
                  ariaLabel="Posted receipt"
                  disabled={isLocked}
                  value={draft.saleId}
                  selectedLabel={
                    draft.saleId ? (sale?.number ?? 'Loading selected receipt…') : undefined
                  }
                  placeholder="Select posted receipt"
                  searchHint="Receipt number or PNR"
                  emptyMessage="No posted receipts found."
                  options={(receipts.data ?? []).map(({ id, number, pnr, customer }) => ({
                    id,
                    label: number + ' · ' + pnr + ' · ' + customer,
                  }))}
                  pending={receipts.isFetching || input.trim() !== search}
                  onSearch={setInput}
                  onSelect={(saleId) => {
                    if (saleId === draft.saleId) return;
                    update({
                      saleId,
                      tickets: [],
                      pricing: emptyPricing(),
                      action: 'not_applied',
                      raNumber: undefined,
                      supplier: { date: today },
                      customer: { date: today },
                    });
                  }}
                />
              )}
            </div>
          </div>
        </div>
        {receipts.error && <Failure error={receipts.error} />}
        {source.error && <Failure error={source.error} />}
        <div className="refund-fields refund-receipt-summary">
          <ReadField label="Issue Date" value={sale && accountingDay(sale.issueDate)} />
          <ReadField label="Travel Date" value={sale && accountingDay(sale.travelDate)} />
          <ReadField label="Agent / Customer" value={sale?.customer} />
          <ReadField
            label="Billing type"
            value={sale && (sale.customerKind === 'direct' ? 'Direct customer' : 'Agent')}
          />
          <ReadField label="PNR" value={sale?.pnr} />
          <ReadField
            label="Tickets selected"
            value={sale && String(selection.length) + ' / ' + String(sale.tickets.length)}
          />
        </div>
        {sale && (
          <details className="refund-receipt-context">
            <summary>Receipt details</summary>
            <div className="refund-fields">
              <ReadField label="Source" value={sale.source} />
              <ReadField
                label="Credit Limit"
                value={sale.creditLimit ? exact(sale.creditLimit) : undefined}
              />
              <ReadField label="Route" value={sale.route ?? undefined} />
              <ReadField label="Sector" value={sale.sector} />
              <ReadField
                label="Carrier"
                value={[...new Set(sale.tickets.map((ticket) => ticket.carrier))].join(', ')}
              />
            </div>
          </details>
        )}
      </Panel>
      <form
        id={refundFormId}
        className="stack refund-draft-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Panel title="Ticket Details" icon={<Ticket size={17} />}>
          {services.length > 0 && (
            <div className="refund-fields">
              <label>
                Refund for
                <select
                  disabled={isLocked}
                  value={serviceKey}
                  onChange={(e) => {
                    const chosen = services.find((a) => a.key === e.target.value);
                    update({
                      tickets: chosen ? [chosen.line] : [],
                      supplier: { ...draft.supplier, accountId: chosen?.card?.id },
                      pricing: chosen
                        ? {
                            ...emptyPricing(),
                            ancillaryIndex: chosen.index,
                            lines: [
                              {
                                line: chosen.line,
                                gross: chosen.gross,
                                supplierCredit: chosen.supplierCredit,
                              },
                            ],
                          }
                        : emptyPricing(),
                      action: 'not_applied',
                      raNumber: undefined,
                    });
                  }}
                >
                  <option value="">Flight fare only</option>
                  {services.map((a) => (
                    <option key={a.key} value={a.key} disabled={a.refunded}>
                      {a.passenger} · {a.ticket} · {a.service} {a.details} {a.reference} ·{' '}
                      {exact(a.gross)}
                      {a.refunded ? ' · Refunded' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {service && (
                <small>
                  Service only · {service.service} · {sale?.currency} {exact(service.gross)} ·
                  Flight remains active
                </small>
              )}
            </div>
          )}
          <div className="refund-ticket-layout">
            <div
              className="table-region"
              tabIndex={0}
              role="region"
              aria-label="Tickets on receipt"
            >
              <table aria-label="Tickets on receipt">
                <thead>
                  <tr>
                    <th scope="col">Refund</th>
                    <th scope="col">Ticket Number</th>
                    {pricing && (
                      <>
                        <th scope="col">Eligible customer amount</th>
                        <th
                          scope="col"
                          title="Enter the airline’s confirmed credit after its penalty."
                        >
                          Net supplier credit
                        </th>
                      </>
                    )}
                    <th scope="col">Issuer</th>
                    <th scope="col">Passenger Name</th>
                    <th scope="col" className="amount">
                      Cost Price
                    </th>
                    <th scope="col" className="amount">
                      Sale Price
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sale?.tickets.map((ticket) => (
                    <tr key={ticket.line}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'Refund ticket ' + ticket.number}
                          disabled={
                            isLocked ||
                            serviceRefund ||
                            selection.some((row) => row.bookingIndex !== ticket.bookingIndex)
                          }
                          checked={draft.tickets.includes(ticket.line)}
                          onChange={(event) => {
                            update({
                              ...(pricing && {
                                pricing: {
                                  ...pricing,
                                  lines: event.target.checked
                                    ? [
                                        ...pricing.lines,
                                        {
                                          line: ticket.line,
                                          gross: ticket.grossRemaining,
                                          supplierCredit: ticket.supplierRemaining,
                                        },
                                      ]
                                    : pricing.lines.filter((row) => row.line !== ticket.line),
                                },
                              }),
                              tickets: event.target.checked
                                ? [...draft.tickets, ticket.line].sort((a, b) => a - b)
                                : draft.tickets.filter((line) => line !== ticket.line),
                            });
                          }}
                        />
                      </td>
                      <td className="mono">
                        {ticket.number}
                        {ticket.source && (
                          <small className="ticket-booking-tag">
                            {ticket.source} · Booking {(ticket.bookingIndex ?? 0) + 1}
                          </small>
                        )}
                      </td>
                      {pricing &&
                        (['gross', 'supplierCredit'] as const).map((key) => (
                          <td key={key}>
                            <DecimalInput
                              aria-label={
                                (key === 'gross'
                                  ? 'Eligible customer amount '
                                  : 'Net supplier credit ') + ticket.number
                              }
                              disabled={
                                isLocked ||
                                !draft.tickets.includes(ticket.line) ||
                                (serviceRefund && key === 'gross')
                              }
                              value={
                                pricing.lines.find((row) => row.line === ticket.line)?.[key] ?? ''
                              }
                              onChange={(e) => {
                                changePricing({
                                  lines: pricing.lines.map((row) =>
                                    row.line === ticket.line
                                      ? { ...row, [key]: e.target.value }
                                      : row,
                                  ),
                                });
                              }}
                            />
                          </td>
                        ))}
                      <td>{ticket.issuer}</td>
                      <td>{ticket.passenger}</td>
                      <td className="amount">{exact(ticket.cost)}</td>
                      <td className="amount">{exact(ticket.sell)}</td>
                    </tr>
                  ))}
                  {!sale && (
                    <tr>
                      <td className="grid-empty" colSpan={pricing ? 8 : 6}>
                        {draft.saleId && !source.error
                          ? 'Loading tickets…'
                          : 'Select a posted receipt to view its tickets.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {sale?.tickets.some((t) => t.bookingIndex) && (
              <small>
                Select one booking per refund. Each supplier credit is settled separately.
              </small>
            )}
            <div className="refund-ticket-summary">
              <Button
                type="button"
                variant="outline"
                disabled={isLocked || !selection.length || serviceRefund}
                onClick={() => {
                  update({
                    ...(pricing && {
                      pricing: {
                        ...pricing,
                        lines: selection.map((ticket) => ({
                          line: ticket.line,
                          gross: ticket.grossRemaining,
                          supplierCredit: ticket.supplierRemaining,
                        })),
                      },
                    }),
                    supplier: {
                      ...draft.supplier,
                      amount: totalMoney(selection.map((ticket) => ticket.cost)),
                    },
                    customer: {
                      ...draft.customer,
                      amount: totalMoney(selection.map((ticket) => ticket.sell)),
                    },
                  });
                }}
              >
                Use full ticket amounts
              </Button>
              <small>
                {serviceRefund
                  ? 'Confirm supplier terms and enter the net supplier credit. Use the RA number as evidence.'
                  : 'Enter eligible flight amounts. Separately listed ancillaries are excluded.'}
              </small>
              <div className="refund-fields refund-two-fields">
                <label>
                  Action
                  <select
                    value={draft.action}
                    disabled={isLocked || !sale}
                    onChange={(event) => {
                      update({
                        action: event.target.value === 'applied' ? 'applied' : 'not_applied',
                      });
                    }}
                  >
                    <option value="not_applied">Not Applied</option>
                    <option value="applied">Applied</option>
                  </select>
                </label>
                <label>
                  RA Number
                  <input
                    value={draft.raNumber ?? ''}
                    maxLength={80}
                    disabled={isLocked || !sale}
                    onChange={(event) => {
                      update({ raNumber: event.target.value || undefined });
                    }}
                  />
                </label>
              </div>
              <dl className="refund-totals">
                {(['cost', 'sell', 'tax'] as const).map((key, index) => (
                  <div key={key}>
                    <dt>{['Original Cost', 'Original Sell', 'Supplier Tax'][index]}</dt>
                    <dd className="amount">
                      {sale ? exact(totalMoney(selection.map((ticket) => ticket[key]))) : '—'}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </Panel>
        {pricing ? (
          <Panel title="Refund calculation">
            <div className="refund-fields refund-calculation">
              <label>
                Airline penalty
                <DecimalInput
                  disabled={isLocked}
                  value={pricing.airlinePenalty}
                  onChange={(e) => {
                    changePricing({ airlinePenalty: e.target.value });
                  }}
                />
              </label>
              <label>
                Penalty paid by
                <select
                  aria-label="Penalty paid by"
                  value={pricing.penaltyBearer ?? ''}
                  disabled={isLocked}
                  onChange={(e) => {
                    changePricing({
                      penaltyBearer:
                        e.target.value === 'customer'
                          ? 'customer'
                          : e.target.value === 'agency'
                            ? 'agency'
                            : undefined,
                    });
                  }}
                >
                  <option value="">Select payer</option>
                  <option value="customer">Customer</option>
                  <option value="agency">Agency</option>
                </select>
              </label>
              <label>
                Agency service fee
                <DecimalInput
                  disabled={isLocked}
                  value={pricing.agencyFee}
                  onChange={(e) => {
                    changePricing({ agencyFee: e.target.value });
                  }}
                />
              </label>
              <ReadField label="Customer credit" value={amounts && exact(amounts.netCredit)} />
              <ReadField
                label="Current due before refund"
                value={amounts && exact(amounts.dueBefore)}
              />
              <ReadField label="Applied against due" value={amounts && exact(amounts.dueOffset)} />
              <ReadField label="Pay back to customer" value={amounts && exact(amounts.payout)} />
              <ReadField label="Due after refund" value={amounts && exact(amounts.dueAfter)} />
              {amounts && parseFinancialDecimal(amounts.payout).gt(0) && (
                <label>
                  Confirmed payout reference
                  <input
                    maxLength={120}
                    value={pricing.payoutReference ?? ''}
                    disabled={isLocked}
                    onChange={(e) => {
                      changePricing({ payoutReference: e.target.value || undefined });
                    }}
                  />
                </label>
              )}
              {draft.entryDate && draft.entryDate < today && (
                <label>
                  Backdate reason
                  <input
                    maxLength={500}
                    disabled={isLocked}
                    value={pricing.backdateReason ?? ''}
                    onChange={(e) => {
                      changePricing({ backdateReason: e.target.value || undefined });
                    }}
                  />
                </label>
              )}
            </div>
          </Panel>
        ) : (
          saved?.status === 'draft' &&
          saved.isOwner && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                update({
                  pricing: {
                    ...emptyPricing(),
                    lines: selection.map((ticket) => ({
                      line: ticket.line,
                      gross: ticket.grossRemaining,
                      supplierCredit: ticket.supplierRemaining,
                    })),
                  },
                });
              }}
            >
              Enter refund pricing
            </Button>
          )
        )}
        {options.error && <Failure error={options.error} />}
        <div className="refund-legs">
          <RefundLeg
            kind="supplier"
            card={service?.card ?? undefined}
            computed={Boolean(pricing)}
            leg={pricing ? { ...draft.supplier, amount: amounts?.supplierCredit } : draft.supplier}
            options={options.data}
            currency={sale?.currency}
            disabled={isLocked || !sale}
            change={(supplier) => {
              update({ supplier });
            }}
          />
          <RefundLeg
            kind="customer"
            computed={Boolean(pricing)}
            leg={pricing ? { ...draft.customer, amount: amounts?.payout } : draft.customer}
            options={options.data}
            currency={sale?.currency}
            disabled={isLocked || !sale}
            change={(customer) => {
              update({ customer });
            }}
          />
        </div>
      </form>
    </div>
  );
}

function ReadField({ label, value }: { label: string; value?: string | null }) {
  return (
    <label>
      {label}
      <input readOnly value={value ?? ''} placeholder="—" />
    </label>
  );
}

function RefundLeg({
  card,
  computed,
  kind,
  leg,
  options,
  currency,
  disabled,
  change,
}: {
  card?: { id: string; name: string };
  computed: boolean;
  kind: 'supplier' | 'customer';
  leg: TicketRefundDraft['supplier'];
  options?: TicketRefundOptions;
  currency?: string;
  disabled: boolean;
  change: (leg: TicketRefundDraft['supplier']) => void;
}) {
  const receive = kind === 'supplier';
  const accounts = receive
    ? options?.receiveAccounts
    : options?.paymentAccounts.filter((account) => account.effectiveFrom <= leg.date);
  const year = options?.years.find(
    (entry) => leg.date >= entry.startDate && leg.date <= entry.endDate,
  );
  const accountLabel = receive ? 'Receive From Account' : 'Credit Account';
  return (
    <Panel title={receive ? 'Refund Receive Details' : 'Refund Payment Details'}>
      <div className="refund-fields refund-two-fields">
        <label>
          Date
          <DateInput
            aria-label={receive ? 'Supplier refund date' : 'Customer refund date'}
            type="date"
            value={leg.date}
            disabled={disabled}
            onChange={(event) => {
              change({ ...leg, date: event.target.value });
            }}
          />
        </label>
        <ReadField
          label="Fiscal Year"
          value={
            year &&
            year.code + ' · ' + accountingDay(year.startDate) + ' – ' + accountingDay(year.endDate)
          }
        />
        <label>
          Amount{currency ? ' (' + currency + ')' : ''}
          <input
            aria-label={receive ? 'Supplier refund amount' : 'Customer refund amount'}
            inputMode="decimal"
            readOnly={computed}
            value={leg.amount ?? ''}
            disabled={disabled}
            onChange={(event) => {
              change({ ...leg, amount: event.target.value || undefined });
            }}
          />
        </label>
        <label>
          {accountLabel}
          <select
            value={leg.accountId ?? ''}
            disabled={disabled || !options || Boolean(card)}
            onChange={(event) => {
              change({ ...leg, accountId: event.target.value || undefined });
            }}
          >
            <option value="">Select account</option>
            {leg.accountId && !accounts?.some((account) => account.id === leg.accountId) && (
              <option value={leg.accountId}>
                {card ? 'Original credit card · ' + card.name : 'Previously selected account'}
              </option>
            )}
            {accounts?.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} · {account.name}
              </option>
            ))}
          </select>
        </label>
        <label className="refund-note">
          Note
          <textarea
            aria-label={receive ? 'Supplier refund note' : 'Customer refund note'}
            rows={1}
            maxLength={500}
            disabled={disabled}
            value={leg.note ?? ''}
            onChange={(event) => {
              change({ ...leg, note: event.target.value || undefined });
            }}
          />
        </label>
      </div>
    </Panel>
  );
}

type Choice = Pricing['lines'][number];
type Plan = NonNullable<Pricing['plan']>;
type Mode = NonNullable<Choice['mode']>;
const kinds = {
  partial: 'Selected items',
  full: 'Full receipt',
  unused: 'Unused sector',
  tax: 'Tax only',
  involuntary: 'Airline cancellation',
  service: 'Ancillary only',
  void: 'Same-day void',
  settlement: 'Settle balance',
};
const methods = {
  pending: 'Awaiting supplier',
  offset: 'Reduce payable',
  credit: 'Supplier credit',
  card: 'Original card credited',
  deposit: 'Cash / bank received',
  disputed: 'Disputed',
  rejected: 'Rejected',
};
const keyOf = (x: { line: number; serviceIndex?: number | null }) =>
  String(x.line) + '-' + String(x.serviceIndex ?? 0);
const dec = parseFinancialDecimal;
const positiveAmount = (s?: string | null) => !!s && /^\d+(\.\d{1,4})?$/.test(s) && dec(s).gt('0');
function itemsOf(sale: TicketRefundSource | undefined) {
  return (
    sale?.tickets.flatMap((t) => {
      const common = {
        line: t.line,
        number: t.number,
        passenger: t.passenger,
        source: t.source ?? sale.source,
        payable: t.payable,
        history: t.history,
      };
      return [
        {
          ...common,
          serviceIndex: undefined as number | undefined,
          description: t.history?.length ? 'Reissued fare' : 'Flight fare',
          gross: t.grossRemaining,
          cost: t.supplierRemaining,
          card: undefined as string | undefined,
          reference: '',
        },
        ...(t.ancillaries ?? []).map((a) => ({
          ...common,
          serviceIndex: a.index,
          description: [a.service, a.details].filter(Boolean).join(' '),
          reference: a.reference ?? '',
          source: a.source ?? common.source,
          card: a.card?.name,
          payable: a.payable ?? common.payable,
          gross: a.refunded ? '0' : a.gross,
          cost: a.supplierCredit,
        })),
      ];
    }) ?? []
  );
}
type Item = ReturnType<typeof itemsOf>[number];
function choiceOf(item: Item): Choice {
  return {
    line: item.line,
    serviceIndex: item.serviceIndex,
    gross: item.gross,
    supplierCredit: '0',
    expected: item.cost,
    mode: 'pending',
  };
}
function totalsFor(price: Pricing, sale: TicketRefundSource, prior?: TicketRefundRecord) {
  const result = previewPricing(price, sale.due);
  if (!result || !price.plan) return;
  try {
    const paid = dec(totalMoney(price.plan.payouts.map((x) => x.amount)));
    const eligible = dec(prior?.progress?.customer ?? result.payout);
    const held = eligible.minus(paid);
    const expected = dec(totalMoney(price.lines.map((x) => x.expected ?? '0')));
    const before = dec(totalMoney(sale.tickets.map((t) => t.sell)))
      .minus(totalMoney(sale.tickets.map((t) => t.cost)))
      .minus(sale.previousCredit ?? '0')
      .plus(sale.previousRecovery ?? '0');
    const profit = before.minus(result.netCredit).plus(result.supplierCredit);
    return {
      ...result,
      payout: eligible.toFixed(4),
      paidNow: paid.toFixed(4),
      held: held.toFixed(4),
      expected: expected.toFixed(4),
      before: before.toFixed(4),
      profit: profit.toFixed(4),
      potential: profit.plus(expected).minus(result.supplierCredit).toFixed(4),
    };
  } catch {
    return;
  }
}
function RefundDesk({
  base,
  saved,
  initialSaleId,
  canWrite,
  parent,
  onContinue,
}: {
  base: string;
  saved?: TicketRefundRecord;
  initialSaleId?: string;
  canWrite: boolean;
  parent?: TicketRefundRecord;
  onContinue: () => void;
}) {
  const { company, timezone, dirty, caps } = useCompany();
  const today = localDay(timezone);
  const approvalInbox = useApprovalInbox(Boolean(saved)).data;
  const approval = approvalInbox?.items.find((i) => i.sourceId === saved?.id);
  const router = useRouter();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  const command = useTicketCommand(saved?.id ?? 'new-refund', path + '/operations/');
  const blank = (saleId: string): TicketRefundDraft => ({
    saleId,
    entryDate: today,
    tickets: [],
    action: 'not_applied',
    supplier: { date: today },
    customer: { date: today },
    pricing: {
      ...emptyPricing(),
      plan: {
        kind: parent ? 'settlement' : 'partial',
        stamp: '',
        reason: '',
        hold: 'pending',
        payouts: [],
        parentId: parent?.id,
      },
    },
  });
  const [draft, setDraft] = useState<TicketRefundDraft>(
    () => saved?.draft ?? blank(parent?.draft.saleId ?? initialSaleId ?? ''),
  );
  const [input, setInput] = useState('');
  const search = useDebouncedValue(input.trim());
  const [edited, setEdited] = useState(false);
  const [validation, setValidation] = useState<string>();
  const [printing, setPrinting] = useState(false);
  const desk = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState('');
  const [quick, setQuick] = useState('');
  const source = useCompanyQuery<TicketRefundSource>(
    path + '/sources/' + draft.saleId,
    {},
    !!draft.saleId,
  );
  const sale = source.data?.id === draft.saleId ? source.data : undefined;
  const receipts = useRefundSearch<TicketRefundSale[]>(
    path + '/sources/search',
    search ? { search } : {},
    !saved && !parent,
  );
  const options = useCompanyQuery<TicketRefundOptions>(path + '/options');
  const price = draft.pricing ?? emptyPricing();
  const plan: Plan = price.plan ?? {
    kind: 'partial',
    stamp: '',
    reason: '',
    hold: 'pending',
    payouts: [],
  };
  const previous = useCompanyQuery<TicketRefundRecord>(
    path + '/' + (plan.parentId ?? ''),
    {},
    Boolean(plan.parentId && !parent),
  );
  const prior = parent ?? previous.data;
  const posted = saved?.status === 'posted';
  const locked =
    !canWrite ||
    Boolean(saved && (saved.status !== 'draft' || !saved.isOwner)) ||
    command.working ||
    Boolean(command.pending && !command.pending.absent);
  const immutable = Boolean(saved && saved.status !== 'draft');
  const stale = !immutable && !!plan.stamp && !!sale && sale.stamp !== plan.stamp;
  const items = useMemo(() => itemsOf(sale), [sale]);
  const byKey = new Map(items.map((i) => [keyOf(i), i]));
  const lineIndices = new Map(price.lines.map((x, index) => [keyOf(x), index]));
  const selected = new Map(price.lines.map((x) => [keyOf(x), x]));
  const due = prior?.progress?.customer ?? '0';
  const follow = Boolean(plan.parentId);
  const remaining = new Map(prior?.progress?.items.map((i) => [keyOf(i), i.remaining]));
  const available = items.filter((i) =>
    follow ? remaining.has(keyOf(i)) : positiveAmount(i.gross),
  );
  const shown = items.filter(
    (i) =>
      (immutable ? selected.has(keyOf(i)) : follow ? remaining.has(keyOf(i)) : true) &&
      (!find ||
        [i.passenger, i.number, i.source, i.description]
          .join(' ')
          .toLowerCase()
          .includes(find.toLowerCase())),
  );
  const calc = sale ? totalsFor(price, sale, prior) : undefined;
  const preview = immutable ? saved?.breakdown : calc;
  const accounts =
    options.data?.paymentAccounts.filter((a) => a.effectiveFrom <= draft.entryDate) ?? [];
  const year = options.data?.years.find(
    (y) => y.startDate <= draft.entryDate && y.endDate >= draft.entryDate,
  );
  const profile = usePrintBranding('receipt', posted ? saved.journalId : undefined, printing);
  function update(patch: Partial<TicketRefundDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setEdited(true);
    setValidation(undefined);
    dirty(true);
  }
  function change(p: Partial<Pricing>, extra: Partial<Plan> = {}) {
    const next = {
      ...price,
      ...p,
      plan: { ...plan, stamp: plan.stamp || (sale?.stamp ?? ''), ...extra },
    };
    update({ pricing: next, tickets: [...new Set(next.lines.map((x) => x.line))] });
  }
  function choose(lines: Choice[], kind: Plan['kind'] = follow ? 'settlement' : 'partial') {
    setQuick('');
    change({ lines }, { kind });
  }
  function row(x: Choice, patch: Partial<Choice>) {
    change({ lines: price.lines.map((v) => (keyOf(x) === keyOf(v) ? { ...v, ...patch } : v)) });
  }
  function pay(index: number, patch: Partial<Plan['payouts'][number]>) {
    change({}, { payouts: plan.payouts.map((v, n) => (index === n ? { ...v, ...patch } : v)) });
  }
  function go(id: string) {
    dirty(false);
    setEdited(false);
    if (id !== saved?.id) router.push(editHref(base, id));
    else void source.refetch();
  }
  async function transition(
    action: 'submit' | 'approve' | 'post' | 'withdraw' | 'discard',
    ownerConfirmation?: OwnerConfirmation,
  ) {
    if (!saved || (action === 'discard' && !window.confirm('Discard this draft?'))) return;
    const result = await command.run(action, path + '/' + saved.id + '/' + action, {
      expectedVersion: saved.version,
      ...(ownerConfirmation && { ownerConfirmation }),
    });
    if (result) go(result.id);
  }
  async function save() {
    if (locked) return;
    const target = desk.current;
    if (!target) return;
    clearFormIssues(target);
    setValidation(undefined);
    const issues: FormIssue[] = [];
    const issue = (field: string, message: string) => issues.push({ field, message });
    function report(errors: FormIssue[]) {
      const render = () => {
        if (!target?.isConnected) return;
        const remaining = showFormIssues(target, errors);
        setValidation(remaining[0]?.message);
      };
      if (
        find &&
        errors.some((e) => String(e.field).startsWith('pricing.lines.') || e.field === 'tickets')
      ) {
        setFind('');
        requestAnimationFrame(render);
      } else render();
    }
    if (!sale && !draft.saleId) {
      report([{ field: 'saleId', message: 'Select a posted receipt.' }]);
      return;
    }
    if (!sale?.stamp || stale) {
      setValidation(
        'Refresh the receipt and confirm the updated amounts, penalty and service fee.',
      );
      return;
    }
    if (plan.reason.trim().length < 3) {
      issue('pricing.plan.reason', 'Enter a reason or the unused sector and supporting details.');
    }
    if (follow && !prior?.progress) {
      setValidation('Reload the original refund before settling it.');
      return;
    }
    const lines = [...price.lines];
    if (follow && !lines.length && prior?.progress?.items[0]) {
      const first = prior.progress.items[0];
      lines.push({
        line: first.line,
        serviceIndex: first.serviceIndex ?? undefined,
        gross: '0',
        expected: '0',
        supplierCredit: '0',
        mode: 'pending',
      });
    }
    if (!lines.length) issue('tickets', 'Select a refundable ticket or service.');
    const money = (v?: string | null) => !!v && /^\d+(\.\d{1,4})?$/.test(v);
    lines.forEach((x, n) => {
      const i = byKey.get(keyOf(x));
      const key = 'pricing.lines.' + String(n) + '.';
      if (!i) {
        issue('tickets', 'Refresh the receipt and reselect the ticket.');
        return;
      }
      if (!money(x.gross) || (!follow && (!positiveAmount(x.gross) || dec(x.gross).gt(i.gross))))
        issue(key + 'gross', 'Enter a positive amount within the refundable balance.');
      if (
        !money(x.expected) ||
        dec(x.expected ?? '0').gt(follow ? (remaining.get(keyOf(x)) ?? '0') : i.cost)
      )
        issue(key + 'expected', 'Enter a supplier credit within the available cost.');
      if (
        !money(x.supplierCredit) ||
        (money(x.expected) && dec(x.supplierCredit).gt(x.expected ?? '0')) ||
        (x.mode === 'offset' && dec(x.supplierCredit).gt(i.payable ?? '0'))
      )
        issue(
          key + 'supplierCredit',
          'Check the confirmed recovery against the available credit and payable.',
        );
      if (x.mode === 'deposit' && !x.accountId)
        issue(key + 'accountId', 'Select a recovery account.');
    });
    if (!money(price.airlinePenalty))
      issue('pricing.airlinePenalty', 'Enter a valid penalty or zero.');
    if (!money(price.agencyFee)) issue('pricing.agencyFee', 'Enter a valid fee or zero.');
    if (positiveAmount(price.airlinePenalty) && !price.penaltyBearer)
      issue('pricing.penaltyBearer', 'Choose who pays the penalty.');
    if (plan.payouts.length && !plan.payee?.trim())
      issue('pricing.plan.payee', 'Enter the payee name.');
    plan.payouts.forEach((q, n) => {
      const key = 'pricing.plan.payouts.' + String(n) + '.';
      if (!q.accountId) issue(key + 'accountId', 'Select a payment account.');
      if (!positiveAmount(q.amount)) issue(key + 'amount', 'Enter a positive payment.');
      else if (calc && dec(calc.held).lt(0))
        issue(key + 'amount', 'Total payments exceed the amount owed.');
      if (!q.reference.trim()) issue(key + 'reference', 'Enter the payment reference.');
    });
    if (!calc) {
      if (!issues.length) {
        issue('pricing.agencyFee', 'The fee and customer penalty cannot exceed the refund.');
        if (price.penaltyBearer === 'customer')
          issue('pricing.airlinePenalty', 'Check the penalty against the refund.');
      }
      report(issues);
      return;
    }
    if (dec(calc.held).lt(0) && !plan.payouts.length)
      issue('pricing.plan.payee', 'The payment exceeds the amount owed.');
    if (follow && !positiveAmount(calc.paidNow) && !positiveAmount(calc.supplierCredit))
      issue(
        plan.payouts.length ? 'pricing.plan.payouts.0.amount' : 'pricing.lines.0.supplierCredit',
        'Enter the new confirmed payment or recovery.',
      );
    if (
      !plan.dueDate &&
      (dec(calc.expected).gt(calc.supplierCredit) ||
        (positiveAmount(calc.held) && plan.hold === 'pending'))
    )
      issue('pricing.plan.dueDate', 'Set a follow-up date for the outstanding balance.');
    if (plan.dueDate && plan.dueDate < draft.entryDate)
      issue('pricing.plan.dueDate', 'Follow-up cannot precede the refund.');
    if (issues.length) {
      report(issues);
      return;
    }
    const parsed = ticketRefundDraftSchema.safeParse({
      ...draft,
      pricing: { ...price, lines, plan: { ...plan, stamp: plan.stamp || sale.stamp } },
      tickets: [...new Set(lines.map((x) => x.line))],
      customer: { date: draft.entryDate, amount: calc.payout },
      supplier: { date: draft.entryDate, amount: calc.supplierCredit },
    });
    if (!parsed.success) {
      report(parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
      return;
    }
    const result = await command.run(
      'save',
      saved ? path + '/' + saved.id : path,
      { draft: parsed.data, ...(saved && { expectedVersion: saved.version }) },
      saved ? 'PATCH' : 'POST',
    );
    if (result) go(result.id);
  }
  const needsDate =
    !!plan.dueDate ||
    (!!calc &&
      (dec(calc.expected).gt(calc.supplierCredit) ||
        (positiveAmount(calc.held) && plan.hold === 'pending')));
  const summary = (label: string, value?: string, strong = false) => (
    <div className={strong ? 'rf-emphasis' : ''}>
      <span>{label}</span>
      <b>{value ? exact(value) : '—'}</b>
    </div>
  );
  const progress = saved?.progress;
  return (
    <div ref={desk} className="stack ticket-refund rf-desk">
      <PageHeading
        title={follow ? 'Refund settlement' : saved ? 'Refund' : 'New Refund'}
        icon={<Undo2 size={21} />}
        actions={
          <>
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/ticketing/refund'}>
                <List size={15} /> Data List
              </WorkspaceLink>
            </Button>
            {posted && <EmailAction kind="refund" document={saved.id} />}
            {sale && price.lines.length > 0 && preview && (
              <Button
                variant="outline"
                onClick={() => {
                  setPrinting(true);
                }}
              >
                <Printer size={15} /> {posted ? 'Print acknowledgment' : 'Print quotation'}
              </Button>
            )}
            {saved?.status === 'draft' &&
              saved.isOwner &&
              allowsSection(caps.sectionAccess, '/ticketing/refund', 'cancel') && (
                <Button
                  disabled={locked}
                  variant="outline"
                  onClick={() => void transition('discard')}
                >
                  Discard draft
                </Button>
              )}
            {saved && approval && (saved.status === 'submitted' || saved.status === 'approved') && (
              <Button asChild>
                <WorkspaceLink href={base + '/approvals/' + approval.id}>
                  View approval request
                </WorkspaceLink>
              </Button>
            )}
            {!approval &&
              saved?.status === 'submitted' &&
              saved.canReview &&
              caps.permissions.includes('travel.ticketing.approve') && (
                <Button disabled={command.working} onClick={() => void transition('approve')}>
                  Approve refund
                </Button>
              )}
            {!approval && saved?.canPost && caps.permissions.includes('travel.ticketing.post') && (
              <Button disabled={command.working} onClick={() => void transition('post')}>
                Post refund
              </Button>
            )}
            {saved?.isOwner &&
              ['submitted', 'approved'].includes(saved.status) &&
              allowsSection(caps.sectionAccess, '/ticketing/refund', 'cancel') && (
                <Button
                  variant="outline"
                  disabled={command.working}
                  onClick={() => void transition('withdraw')}
                >
                  Return to draft
                </Button>
              )}
            {canWrite &&
              posted &&
              progress &&
              (positiveAmount(progress.customer) || positiveAmount(progress.supplier)) && (
                <Button onClick={onContinue}>Record settlement</Button>
              )}
          </>
        }
      />
      <TicketFeedback
        command={command}
        recover={(result) => {
          go(result.id);
        }}
      />
      {validation && (
        <Notice title="Check refund details" tone="error">
          {validation}
        </Notice>
      )}
      {(source.error ?? receipts.error ?? options.error ?? previous.error) && (
        <Failure error={source.error ?? receipts.error ?? options.error ?? previous.error} />
      )}
      {stale && (
        <Notice title="Receipt balances changed" tone="error">
          Review the latest values.{' '}
          <Button
            variant="outline"
            onClick={() => {
              setQuick('');
              update(blank(draft.saleId));
            }}
          >
            Recalculate from receipt
          </Button>
        </Notice>
      )}
      <div className="rf-context">
        <div>
          {saved || follow ? (
            <WorkspaceLink className="text-link" href={base + '/ticketing/' + draft.saleId}>
              {sale?.number ?? saved?.receiptNumber}
            </WorkspaceLink>
          ) : (
            <SearchSelect
              label="Receipt"
              ariaLabel="Posted receipt"
              validationField="saleId"
              disabled={locked}
              value={draft.saleId}
              selectedLabel={draft.saleId ? sale?.number : undefined}
              placeholder="Find a posted receipt"
              searchHint="Receipt number or PNR"
              emptyMessage="No posted receipts found."
              pending={receipts.isFetching || input.trim() !== search}
              onSearch={setInput}
              options={(receipts.data ?? []).map((s) => ({
                id: s.id,
                label: s.number + ' · ' + s.pnr + ' · ' + s.customer,
              }))}
              onSelect={(id) => {
                if (id !== draft.saleId) {
                  setQuick('');
                  setFind('');
                  update(blank(id));
                }
              }}
            />
          )}
          {saved && (
            <small>
              {saved.reference} · {saved.status}
            </small>
          )}
          {prior && (
            <WorkspaceLink className="text-link" href={editHref(base, prior.id)}>
              {prior.reference}
            </WorkspaceLink>
          )}
        </div>
        <label>
          Entry date
          <DateInput
            type="date"
            disabled={locked}
            data-validation-field="entryDate"
            value={draft.entryDate}
            onChange={(e) => {
              update({ entryDate: e.target.value });
            }}
          />
        </label>
        <div>
          <small>Customer · {sale?.customerKind === 'agent' ? 'Agent' : 'Walk-in'}</small>
          <strong>{sale?.customer ?? '—'}</strong>
          <small>{sale?.phone}</small>
        </div>
        <div>
          <small>Issuing branch</small>
          <strong>{sale?.branch ?? '—'}</strong>
          <small>{year?.code}</small>
        </div>
        <label>
          PNR
          <input readOnly value={sale?.pnr ?? ''} />
        </label>
        <div>
          <small>Issued / travel</small>
          <strong>{sale ? accountingDay(sale.issueDate) : '—'}</strong>
          <small>{sale ? accountingDay(sale.travelDate) : ''}</small>
        </div>
      </div>
      {!sale ? (
        <Notice title={draft.saleId ? 'Loading receipt' : 'Choose a receipt to start a refund'} />
      ) : (
        <>
          <div className="rf-columns">
            <div className="rf-main">
              <Panel title="Refundable items" icon={<Ticket size={16} />}>
                <div className="rf-toolbar">
                  <label>
                    Refund type
                    <select
                      disabled={locked || follow}
                      data-validation-field="pricing.plan.kind"
                      value={plan.kind}
                      onChange={(e) => {
                        const kind = e.target.value as Plan['kind'];
                        setQuick('');
                        change(
                          {
                            lines:
                              kind === 'full'
                                ? available.map(choiceOf)
                                : kind === 'service'
                                  ? price.lines.filter((x) => x.serviceIndex)
                                  : ['tax', 'unused', 'void'].includes(kind)
                                    ? []
                                    : price.lines,
                          },
                          { kind },
                        );
                      }}
                    >
                      {Object.entries(kinds).map(
                        ([key, label]) =>
                          (key !== 'settlement' || follow) && (
                            <option
                              key={key}
                              value={key}
                              disabled={key === 'void' && sale.issueDate !== draft.entryDate}
                            >
                              {label}
                            </option>
                          ),
                      )}
                    </select>
                  </label>
                  <label>
                    Find passenger or ticket
                    <input
                      type="search"
                      placeholder="Name, ticket or source"
                      value={find}
                      onChange={(e) => {
                        setFind(e.target.value);
                      }}
                    />
                  </label>
                  {!follow && !immutable && (
                    <label>
                      Refund for
                      <select
                        aria-label="Refund for"
                        disabled={locked}
                        value={quick}
                        onChange={(e) => {
                          const k = e.target.value;
                          const it = byKey.get(k);
                          choose(it ? [choiceOf(it)] : [], it ? 'service' : 'partial');
                          setQuick(k);
                        }}
                      >
                        <option value="">Select items below</option>
                        {available
                          .filter((i) => i.serviceIndex)
                          .map((i) => (
                            <option key={keyOf(i)} value={keyOf(i)}>
                              {i.passenger} · {i.description}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <span>{price.lines.length} selected</span>
                </div>
                <div className="rf-table">
                  <table aria-label="Refundable items">
                    <thead>
                      <tr>
                        <th>Passenger / item</th>
                        <th>Purchase source</th>
                        <th className="amount">Eligible</th>
                        <th>Refund amount</th>
                        <th>Expected back</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((i) => {
                        const k = keyOf(i),
                          x = selected.get(k),
                          cap = follow ? remaining.get(k) : i.cost;
                        const disabled =
                          locked ||
                          plan.kind === 'full' ||
                          (follow ? !positiveAmount(cap) : !positiveAmount(i.gross)) ||
                          (plan.kind === 'service' && !i.serviceIndex) ||
                          (['void', 'tax', 'unused'].includes(plan.kind) && !!i.serviceIndex) ||
                          (plan.kind === 'void' && !!i.history?.length);
                        const label =
                          i.serviceIndex && !quick
                            ? ' ' + i.number + ' service ' + String(i.serviceIndex)
                            : ' ' + i.number;
                        return (
                          <tr
                            key={k}
                            data-picked={!!x}
                            className={i.serviceIndex ? 'rf-extra' : ''}
                          >
                            <td>
                              <label className="rf-check">
                                <input
                                  aria-label={
                                    i.serviceIndex
                                      ? 'Refund ' + i.description + ' ' + i.number
                                      : 'Refund ticket ' + i.number
                                  }
                                  type="checkbox"
                                  data-validation-field="tickets"
                                  disabled={disabled}
                                  checked={!!x}
                                  onChange={(e) => {
                                    const next: Choice = follow
                                      ? {
                                          ...choiceOf(i),
                                          gross: '0',
                                          expected: cap,
                                          supplierCredit: '0',
                                        }
                                      : ['tax', 'unused'].includes(plan.kind)
                                        ? { ...choiceOf(i), gross: '', expected: '0' }
                                        : plan.kind === 'void'
                                          ? {
                                              ...choiceOf(i),
                                              mode: 'offset',
                                              supplierCredit: i.cost,
                                            }
                                          : choiceOf(i);
                                    choose(
                                      e.target.checked
                                        ? [...price.lines, next]
                                        : price.lines.filter((y) => keyOf(y) !== k),
                                      plan.kind,
                                    );
                                  }}
                                />
                                <span>
                                  {i.serviceIndex ? i.description : i.passenger}
                                  <small>
                                    {i.serviceIndex
                                      ? i.passenger + ' · ' + (i.reference || i.number)
                                      : i.number + ' · ' + i.description}
                                  </small>
                                </span>
                              </label>
                              {!i.serviceIndex && !!i.history?.length && (
                                <details>
                                  <summary>Exchange history · {i.history.length}</summary>
                                  {i.history.map((h) => (
                                    <small key={h.next}>
                                      {h.old} → {h.next} · Fare {exact(h.fare ?? '0')} · Penalty{' '}
                                      {exact(h.penalty ?? '0')}
                                    </small>
                                  ))}
                                </details>
                              )}
                            </td>
                            <td>
                              {i.source}
                              <small>
                                {i.card ? 'Company card' : 'Payable ' + exact(i.payable ?? '0')}
                              </small>
                            </td>
                            <td className="amount">
                              {exact(immutable && x ? x.gross : follow ? '0' : i.gross)}
                              <small>
                                {i.card ? 'Card' : 'Cost'} {exact(cap ?? '0')}
                              </small>
                            </td>
                            <td>
                              {x ? (
                                <DecimalInput
                                  aria-label={'Eligible customer amount' + label}
                                  disabled={
                                    locked ||
                                    follow ||
                                    plan.kind === 'full' ||
                                    plan.kind === 'void' ||
                                    quick === k
                                  }
                                  data-validation-field={
                                    'pricing.lines.' + String(lineIndices.get(k)) + '.gross'
                                  }
                                  value={x.gross}
                                  onChange={(e) => {
                                    row(x, { gross: e.target.value });
                                  }}
                                />
                              ) : (
                                <span>—</span>
                              )}
                            </td>
                            <td>
                              {x ? (
                                <DecimalInput
                                  aria-label={'Net supplier credit' + label}
                                  disabled={locked || plan.kind === 'void'}
                                  data-validation-field={
                                    'pricing.lines.' + String(lineIndices.get(k)) + '.expected'
                                  }
                                  value={x.expected ?? ''}
                                  onChange={(e) => {
                                    row(x, {
                                      expected: e.target.value,
                                      supplierCredit:
                                        follow ||
                                        !['pending', 'disputed', 'rejected'].includes(
                                          x.mode ?? 'pending',
                                        )
                                          ? e.target.value
                                          : '0',
                                    });
                                  }}
                                />
                              ) : (
                                <span>—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>

              <Panel title="Supplier recovery">
                {price.lines.length === 0 ? (
                  <div className="rf-empty">
                    {follow
                      ? 'Select items above to record further supplier credits.'
                      : 'Select items above. Expected amounts stay pending until confirmed.'}
                  </div>
                ) : (
                  <div className="rf-recovers">
                    {price.lines.map((x, index) => {
                      const item = byKey.get(keyOf(x));
                      if (!item) return null;
                      const mode = x.mode ?? 'pending',
                        confirmed = !['pending', 'rejected', 'disputed'].includes(mode);
                      return (
                        <div className="rf-recover" key={keyOf(x)}>
                          <div>
                            <strong>{item.source}</strong>
                            <small>
                              {item.description} · {item.number}
                            </small>
                          </div>
                          <label>
                            Recovery method
                            <select
                              disabled={locked}
                              data-validation-field={'pricing.lines.' + String(index) + '.mode'}
                              value={mode}
                              onChange={(e) => {
                                const m = e.target.value as Mode;
                                row(x, {
                                  mode: m,
                                  accountId: undefined,
                                  supplierCredit: ['pending', 'rejected', 'disputed'].includes(m)
                                    ? '0'
                                    : (x.expected ?? '0'),
                                });
                              }}
                            >
                              {Object.entries(methods)
                                .filter(
                                  ([m]) =>
                                    ['pending', 'disputed', 'rejected'].includes(m) ||
                                    (item.card ? m === 'card' : m !== 'card'),
                                )
                                .map(([m, label]) => (
                                  <option key={m} value={m}>
                                    {label}
                                  </option>
                                ))}
                            </select>
                          </label>
                          <label>
                            Confirmed
                            <DecimalInput
                              disabled={locked || !confirmed}
                              data-validation-field={
                                'pricing.lines.' + String(index) + '.supplierCredit'
                              }
                              value={x.supplierCredit}
                              onChange={(e) => {
                                row(x, {
                                  supplierCredit: e.target.value,
                                  ...(follow ? { expected: e.target.value } : {}),
                                });
                              }}
                            />
                          </label>
                          {mode === 'deposit' && (
                            <label>
                              Received into
                              <select
                                disabled={locked}
                                data-validation-field={
                                  'pricing.lines.' + String(index) + '.accountId'
                                }
                                value={x.accountId ?? ''}
                                onChange={(e) => {
                                  row(x, { accountId: e.target.value || undefined });
                                }}
                              >
                                <option value="">Choose account</option>
                                {accounts.map((a) => (
                                  <option value={a.id} key={a.id}>
                                    {a.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          <label>
                            Reference
                            <input
                              disabled={locked}
                              maxLength={120}
                              placeholder="RA / credit note"
                              data-validation-field={
                                'pricing.lines.' + String(index) + '.reference'
                              }
                              value={x.reference ?? ''}
                              onChange={(e) => {
                                row(x, { reference: e.target.value || undefined });
                              }}
                            />
                          </label>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>
              <Panel title="Customer settlement">
                <div className="rf-settle">
                  <div className="rf-original">
                    <strong>{sale.customer}</strong>
                    {sale.collections?.map((p, i) => (
                      <span key={i}>
                        {p.name} · {exact(p.amount)}
                      </span>
                    ))}
                    {!sale.collections?.length && (
                      <WorkspaceLink className="text-link" href={base + '/ticketing/' + sale.id}>
                        Check receipt payments
                      </WorkspaceLink>
                    )}
                  </div>
                  {!!plan.payouts.length && (
                    <label>
                      Confirmed payee
                      <input
                        disabled={locked}
                        data-validation-field="pricing.plan.payee"
                        value={plan.payee ?? ''}
                        placeholder="Verify against payment evidence"
                        maxLength={140}
                        onChange={(e) => {
                          change({}, { payee: e.target.value || undefined });
                        }}
                      />
                    </label>
                  )}
                  {plan.payouts.map((q, n) => (
                    <div className="rf-payment" key={n}>
                      <label>
                        Paid from
                        <select
                          disabled={locked}
                          data-validation-field={'pricing.plan.payouts.' + String(n) + '.accountId'}
                          value={q.accountId}
                          onChange={(e) => {
                            pay(n, { accountId: e.target.value });
                          }}
                        >
                          <option value="">Cash or bank account</option>
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Amount
                        <DecimalInput
                          disabled={locked}
                          data-validation-field={'pricing.plan.payouts.' + String(n) + '.amount'}
                          value={q.amount}
                          onChange={(e) => {
                            pay(n, { amount: e.target.value });
                          }}
                        />
                      </label>
                      <label>
                        Payment reference
                        <input
                          disabled={locked}
                          maxLength={120}
                          data-validation-field={'pricing.plan.payouts.' + String(n) + '.reference'}
                          value={q.reference}
                          onChange={(e) => {
                            pay(n, { reference: e.target.value });
                          }}
                        />
                      </label>
                      {!locked && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            change({}, { payouts: plan.payouts.filter((_, i) => n !== i) });
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  ))}
                  <div className="rf-settle-actions">
                    {!locked && (
                      <Button
                        variant="outline"
                        disabled={!positiveAmount(calc?.held) || plan.payouts.length >= 20}
                        onClick={() => {
                          change(
                            {},
                            {
                              payouts: [
                                ...plan.payouts,
                                { accountId: '', amount: calc?.held ?? '', reference: '' },
                              ],
                            },
                          );
                        }}
                      >
                        + Record payment
                      </Button>
                    )}
                    {positiveAmount(preview?.held) && (
                      <label>
                        Unpaid balance
                        <select
                          disabled={locked || follow}
                          value={
                            follow ? (prior?.draft.pricing?.plan?.hold ?? plan.hold) : plan.hold
                          }
                          onChange={(e) => {
                            change(
                              {},
                              { hold: e.target.value === 'pending' ? 'pending' : 'credit' },
                            );
                          }}
                        >
                          <option value="pending">Payment pending</option>
                          <option value="credit">Keep as customer credit</option>
                        </select>
                      </label>
                    )}
                    {needsDate && (
                      <label>
                        Follow up by
                        <DateInput
                          type="date"
                          disabled={locked}
                          data-validation-field="pricing.plan.dueDate"
                          value={plan.dueDate ?? ''}
                          onChange={(e) => {
                            change({}, { dueDate: e.target.value || undefined });
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              </Panel>
            </div>
            <aside className="rf-rail">
              <Panel title={'Refund calculation · ' + sale.currency}>
                {!follow && (
                  <div className="rf-costs">
                    <label>
                      Airline penalty
                      <DecimalInput
                        disabled={locked}
                        data-validation-field="pricing.airlinePenalty"
                        value={price.airlinePenalty}
                        onChange={(e) => {
                          change({ airlinePenalty: e.target.value });
                        }}
                      />
                    </label>
                    <label>
                      Penalty paid by
                      <select
                        disabled={locked}
                        data-validation-field="pricing.penaltyBearer"
                        value={price.penaltyBearer ?? ''}
                        onChange={(e) => {
                          change({
                            penaltyBearer:
                              e.target.value === 'agency'
                                ? 'agency'
                                : e.target.value === 'customer'
                                  ? 'customer'
                                  : undefined,
                          });
                        }}
                      >
                        <option value="">Select payer</option>
                        <option value="customer">Customer</option>
                        <option value="agency">Agency</option>
                      </select>
                    </label>
                    <label>
                      Agency service fee
                      <DecimalInput
                        disabled={locked}
                        data-validation-field="pricing.agencyFee"
                        value={price.agencyFee}
                        onChange={(e) => {
                          change({ agencyFee: e.target.value });
                        }}
                      />
                    </label>
                    <label>
                      RA / evidence
                      <input
                        disabled={locked}
                        maxLength={80}
                        placeholder="Required to submit"
                        data-validation-field="raNumber"
                        value={draft.raNumber ?? ''}
                        onChange={(e) => {
                          update({
                            raNumber: e.target.value || undefined,
                            action: e.target.value.trim() ? 'applied' : 'not_applied',
                          });
                        }}
                      />
                    </label>
                  </div>
                )}
                <div className="rf-totals">
                  {!follow && (
                    <>
                      {summary('Eligible refund', preview?.gross)}
                      {summary('Net customer credit', preview?.netCredit, true)}
                      {summary('Receipt due', preview?.dueBefore)}
                      {summary('Applied against due', preview?.dueOffset)}
                      {summary('Due after refund', preview?.dueAfter)}
                    </>
                  )}
                  {summary(
                    follow ? 'Previous balance' : 'Customer payout',
                    preview?.payout ?? due,
                    true,
                  )}
                  {summary('Paid now', preview?.paidNow)}
                  {summary('Customer credit left', preview?.held)}
                  {summary('Expected recovery', preview?.expected)}
                  {summary('Confirmed recovery', preview?.supplierCredit)}
                  {progress && (
                    <>
                      {summary('Still owed to customer', progress.customer, true)}
                      {summary('Supplier outstanding', progress.supplier)}
                    </>
                  )}
                  {calc &&
                    !immutable &&
                    caps.permissions.includes('travel.ticketing.cost') &&
                    (!caps.sectionAccess ||
                      caps.sectionAccess.privateFields.includes('profit')) && (
                      <details>
                        <summary>
                          Profit impact · {exact(dec(calc.profit).minus(calc.before).toFixed(4))}
                        </summary>
                        {summary('Before refund', calc.before)}
                        {summary('On confirmed recovery', calc.profit)}
                        {summary('If fully recovered', calc.potential)}
                      </details>
                    )}
                </div>
                <div className="rf-evidence">
                  {follow && (
                    <label>
                      Settlement evidence
                      <input
                        maxLength={80}
                        disabled={locked}
                        data-validation-field="raNumber"
                        value={draft.raNumber ?? ''}
                        onChange={(e) => {
                          update({
                            raNumber: e.target.value || undefined,
                            action: e.target.value.trim() ? 'applied' : 'not_applied',
                          });
                        }}
                      />
                    </label>
                  )}
                  <label>
                    {plan.kind === 'unused'
                      ? 'Unused sector and evidence'
                      : plan.kind === 'tax'
                        ? 'Refundable tax evidence'
                        : 'Reason'}
                    <input
                      disabled={locked}
                      maxLength={500}
                      placeholder="Reason for refund"
                      data-validation-field="pricing.plan.reason"
                      value={plan.reason}
                      onChange={(e) => {
                        change({}, { reason: e.target.value });
                      }}
                    />
                  </label>
                  {draft.entryDate < today && (
                    <label>
                      Backdate reason
                      <input
                        disabled={locked}
                        maxLength={500}
                        data-validation-field="pricing.backdateReason"
                        value={price.backdateReason ?? ''}
                        onChange={(e) => {
                          change({ backdateReason: e.target.value || undefined });
                        }}
                      />
                    </label>
                  )}
                  {plan.kind === 'void' && (
                    <small>
                      Same-day financial reversal only. Confirm the void with the airline first.
                    </small>
                  )}
                  {plan.kind === 'tax' && (
                    <small>
                      Use confirmed amounts only. Separate statutory adjustments require finance
                      review.
                    </small>
                  )}
                  {!immutable && (
                    <div className="rf-actions">
                      <Button disabled={locked || stale} onClick={() => void save()}>
                        <Save size={15} />
                        Save draft
                      </Button>
                      {saved?.isOwner &&
                        allowsSection(caps.sectionAccess, '/ticketing/refund', 'post') &&
                        ((saved.postingMode ?? approvalInbox?.mode) === 'standard' ? (
                          !canDirectTicket(caps.permissions, 'refund') ? (
                            <small>Draft only</small>
                          ) : (
                            <OwnerRefund
                              saved={saved}
                              disabled={locked || edited || stale || !draft.raNumber}
                              confirm={(intent) => transition('submit', intent)}
                            />
                          )
                        ) : (
                          <Button
                            variant="outline"
                            disabled={locked || edited || stale || !draft.raNumber}
                            onClick={() => void transition('submit')}
                          >
                            {(saved.postingMode ?? approvalInbox?.mode) === 'custom'
                              ? 'Submit · may post immediately'
                              : 'Submit for approval'}
                          </Button>
                        ))}
                    </div>
                  )}
                </div>
              </Panel>
            </aside>
          </div>
          {printing &&
            preview &&
            createPortal(
              <div
                className="rf-print-mask"
                role="dialog"
                aria-label="Refund print preview"
                aria-modal="true"
              >
                <style>
                  {
                    '@media print{@page{size:A5 landscape;margin:6mm} body > :not(.rf-print-mask){display:none!important}}'
                  }
                </style>
                <div className="rf-print-tools">
                  <Button
                    disabled={profile.isFetching}
                    onClick={() => {
                      window.print();
                    }}
                  >
                    Print / Save PDF
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setPrinting(false);
                    }}
                  >
                    Close
                  </Button>
                </div>
                {Array.from({ length: Math.max(1, Math.ceil(price.lines.length / 6)) }, (_, n) => (
                  <article className="rf-paper" key={n}>
                    <header>
                      <BrandLogo profile={profile.data} />
                      <div>
                        <strong>{company.legalName}</strong>
                        <small>
                          {posted
                            ? 'Refund acknowledgment'
                            : 'Refund quotation · Not proof of payment'}
                        </small>
                      </div>
                      <div>
                        {sale.number}
                        <small>
                          {saved?.reference} · {accountingDay(draft.entryDate)}
                        </small>
                      </div>
                    </header>
                    <p>
                      {sale.customer} · {kinds[plan.kind]} · {sale.currency} · {n + 1} /{' '}
                      {Math.ceil(price.lines.length / 6)}
                    </p>
                    <table>
                      <thead>
                        <tr>
                          <th>Passenger</th>
                          <th>Item</th>
                          <th className="amount">Refund</th>
                        </tr>
                      </thead>
                      <tbody>
                        {price.lines.slice(n * 6, n * 6 + 6).map((x) => (
                          <tr key={keyOf(x)}>
                            <td>{byKey.get(keyOf(x))?.passenger}</td>
                            <td>{byKey.get(keyOf(x))?.description}</td>
                            <td className="amount">{exact(x.gross)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="rf-print-totals">
                      {summary('Eligible', preview.gross)}
                      {summary(
                        'Penalty',
                        price.penaltyBearer === 'customer' ? price.airlinePenalty : '0',
                      )}
                      {summary('Fee', price.agencyFee)}
                      {summary('Due offset', preview.dueOffset)}
                      {summary('Payable', preview.payout)}
                      {posted && summary('Paid', preview.paidNow)}
                      {summary('Balance', preview.held)}
                    </div>
                    <BrandEnd profile={profile.data} />
                  </article>
                ))}
              </div>,
              document.body,
            )}
        </>
      )}
    </div>
  );
}
