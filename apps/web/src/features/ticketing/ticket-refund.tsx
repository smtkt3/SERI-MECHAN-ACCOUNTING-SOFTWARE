'use client';
import { allowsSection } from '@erp/contracts';

import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useId, useState } from 'react';
import { FilePlus2, List, Save, Search, Ticket, Undo2 } from 'lucide-react';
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
  if (newDraft || record.data)
    return (
      <RefundForm
        key={record.data ? record.data.id + ':' + String(record.data.version) : 'new'}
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
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const results = useRefundSearch<TicketRefundPage>(path + '/search', {
    ...(search && { search }),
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
                  <th className="amount">Supplier refund</th>
                  <th className="amount">Customer refund</th>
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
                    <td>{item.receiptNumber}</td>
                    <td className="mono">{item.pnr}</td>
                    <td>{item.billedTo}</td>
                    <td className="amount">
                      {item.draft.supplier.amount
                        ? exact(item.draft.supplier.amount) + ' ' + item.currency
                        : '—'}
                    </td>
                    <td className="amount">
                      {item.draft.customer.amount
                        ? exact(item.draft.customer.amount) + ' ' + item.currency
                        : '—'}
                    </td>
                    <td>{item.status}</td>
                  </tr>
                ))}
                {!results.data?.items.length && (
                  <tr>
                    <td colSpan={8}>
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
  const approval = useApprovalInbox(Boolean(saved)).data?.items.find(
    (item) => item.sourceId === saved?.id,
  );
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
  const preview = pricing && sale ? previewPricing(pricing, sale.due) : undefined;
  const amounts = saved && saved.status !== 'draft' ? saved.breakdown : preview;
  const [edited, setEdited] = useState(false);
  function changePricing(patch: Partial<Pricing>) {
    update({ pricing: { ...(pricing ?? emptyPricing()), ...patch } });
  }
  async function transition(action: 'submit' | 'approve' | 'post' | 'withdraw') {
    if (!saved) return;
    const result = await command.run(action, path + '/' + saved.id + '/' + action, {
      expectedVersion: saved.version,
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
                  saved.draft.pricing && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={edited || command.working}
                      onClick={() => void transition('submit')}
                    >
                      Submit for approval
                    </Button>
                  )}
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
                          disabled={isLocked}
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
                      <td className="mono">{ticket.number}</td>
                      {pricing &&
                        (['gross', 'supplierCredit'] as const).map((key) => (
                          <td key={key}>
                            <DecimalInput
                              aria-label={
                                (key === 'gross'
                                  ? 'Eligible customer amount '
                                  : 'Net supplier credit ') + ticket.number
                              }
                              disabled={isLocked || !draft.tickets.includes(ticket.line)}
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
            <div className="refund-ticket-summary">
              <Button
                type="button"
                variant="outline"
                disabled={isLocked || !selection.length}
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
                Enter the eligible amounts for a partial refund. Use the supplier credit after
                airline deductions.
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
  computed,
  kind,
  leg,
  options,
  currency,
  disabled,
  change,
}: {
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
            disabled={disabled || !options}
            onChange={(event) => {
              change({ ...leg, accountId: event.target.value || undefined });
            }}
          >
            <option value="">Select account</option>
            {leg.accountId && !accounts?.some((account) => account.id === leg.accountId) && (
              <option value={leg.accountId}>Previously selected account</option>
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
