'use client';
import { allowsSection } from '@erp/contracts';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { DateInput } from '@/shared/date-input';
import { permissionKey } from '@/entities/company-queries';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import {
  Banknote,
  CircleCheck,
  CircleX,
  Clock3,
  Coins,
  FilePlus2,
  Filter,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  PencilLine,
  ShieldCheck,
  Ticket,
  Undo2,
  Zap,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  ticketDraftSchema,
  ticketSaleEditDraftSchema,
  type TicketDetail,
  type TicketDocument,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { SupplierCorrectionEditor } from './supplier-correction';
import { SupplierPaymentEditor } from './supplier-payment';
import { TicketEditor } from './ticket-editor';
import { useSaleTicketPrint } from './sale-ticket-print';
import { ReceiptOverview, ReceiptPayments, ReceiptEdits } from './receipt-overview';
import { SaleReceiptPostingDetails } from './sale-receipt-details';
import { TicketChangeDrafts } from './ticket-change-drafts';
import './sale-receipt-details.css';
import { TicketCompare } from './ticket-compare';
import { TicketRefund } from './ticket-refund';
import { TicketSaleRegisterPage } from './ticket-sale-register';
import { SabreSaleEditor } from './sabre-imports';
import { IurReview } from './sabre-iur';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';

interface Register {
  items: TicketDocument[];
  nextCursor: string | null;
}
function print() {
  window.print();
}
const ticketingHref = (base: string, id: string) => base + '/ticketing/' + id;
export function TicketingWorkspace({
  base,
  id,
  canCreateRefund,
}: {
  base: string;
  id?: string;
  canCreateRefund: boolean;
}) {
  const { caps } = useCompany();
  if (!caps.permissions.includes('travel.ticketing.read'))
    return (
      <Notice title="Access restricted" tone="error">
        Ticketing read access is required.
      </Notice>
    );
  if (id === 'new-sale' || id === 'new-receipt')
    return <TicketEditor key={id} base={base} kind={id === 'new-sale' ? 'sale' : 'receipt'} />;
  if (id?.startsWith('replace-')) return <ReplacementPayment base={base} id={id.slice(8)} />;
  if (id?.startsWith('correct-'))
    return <SupplierCorrectionEditor key={id} base={base} originalId={id.slice(8)} />;
  if (id === 'compare') return <TicketCompare base={base} />;
  if (id === 'refund-compare') return <TicketCompare base={base} kind="refund" />;
  if (id === 'refund') return <TicketRefund base={base} />;
  if (id === 'refund-new') return <TicketRefund base={base} newDraft />;
  const refund = /^refund-(new-)?([a-f0-9-]{36})$/.exec(id ?? '');
  if (refund?.[2])
    return refund[1] ? (
      <TicketRefund key={id} base={base} newDraft saleId={refund[2]} />
    ) : (
      <TicketRefund key={id} base={base} refundId={refund[2]} />
    );
  const imported = /^sabre-draft-([a-f0-9-]{36})$/.exec(id ?? '')?.[1];
  const iur = /^iur-([a-f0-9-]{36})$/.exec(id ?? '')?.[1];
  if (iur) return <IurReview key={iur} base={base} id={iur} />;
  if (imported) return <SabreSaleEditor key={imported} base={base} observationId={imported} />;
  if (id === 'documents') return <TicketRegister base={base} />;
  if (id === 'receipt-vouchers') return <TicketRegister base={base} vouchers />;
  if (id)
    return <TicketDocumentPage key={id} base={base} id={id} canCreateRefund={canCreateRefund} />;
  return <TicketSaleRegisterPage base={base} />;
}

function TicketRegister({ base, vouchers = false }: { base: string; vouchers?: boolean }) {
  const { caps, profile } = useCompany();
  const params = useSearchParams();
  const recovery = vouchers && params.get('drafts') === 'me';
  const [draftSearch, setDraftSearch] = useState('');
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [kind, setKind] = useState<'sale' | 'receipt' | ''>('');
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const list = useCompanyQuery<Register>(ticketPath + '/documents', {
    ...filter,
    ...(vouchers && { kind: 'receipt' }),
    ...(recovery && !filter.search && { search: 'draft' }),
    ...(cursors.at(-1) ? { cursor: cursors.at(-1) ?? '' } : {}),
  });
  const rows = list.data?.items.filter(
    (row) => !recovery || (row.status === 'draft' && row.preparedBy === profile.id),
  );
  return (
    <div className="stack">
      <PageHeading
        title={
          recovery
            ? 'My saved Receipt Voucher drafts'
            : vouchers
              ? 'Receipt Voucher Register'
              : 'Ticket register'
        }
        subtitle={vouchers ? undefined : 'Issued ticket sales and receipt vouchers'}
        actions={
          <>
            {!vouchers &&
              caps.permissions.includes('travel.ticketing.draft') &&
              caps.permissions.includes('travel.ticketing.cost') && (
                <Button asChild>
                  <WorkspaceLink href={ticketingHref(base, 'new-sale')}>
                    <Ticket size={16} /> New ticket sale
                  </WorkspaceLink>
                </Button>
              )}
            {vouchers && (
              <WorkspaceLink
                className="text-link"
                href={ticketingHref(base, 'receipt-vouchers') + (recovery ? '' : '?drafts=me')}
              >
                {recovery ? 'All receipt vouchers' : 'Recover my drafts'}
              </WorkspaceLink>
            )}
            {caps.permissions.includes('travel.ticketing.collect') && (
              <Button asChild variant="outline">
                <WorkspaceLink href={ticketingHref(base, 'new-receipt')}>
                  <Banknote size={16} /> {vouchers ? 'New Voucher' : 'Receipt voucher'}
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      <Panel title={vouchers ? 'Find vouchers' : 'Filter documents'}>
        <form
          className="report-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setCursors([]);
            setFilter({
              ...(draftSearch.trim() && { search: draftSearch.trim() }),
              ...(draftFrom && { from: draftFrom }),
              ...(draftTo && { to: draftTo }),
              ...(kind && { kind }),
            });
          }}
        >
          <label>
            Search
            <input
              placeholder={
                vouchers
                  ? 'Voucher number or customer'
                  : 'Agent, PNR, ticket, carrier, flight or reference'
              }
              value={draftSearch}
              onChange={(e) => {
                setDraftSearch(e.target.value);
              }}
            />
          </label>
          <label>
            Accounting from
            <DateInput
              type="date"
              value={draftFrom}
              onChange={(e) => {
                setDraftFrom(e.target.value);
              }}
            />
          </label>
          <label>
            Accounting to
            <DateInput
              type="date"
              value={draftTo}
              onChange={(e) => {
                setDraftTo(e.target.value);
              }}
            />
          </label>
          {!vouchers && (
            <label>
              Document type
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as typeof kind);
                }}
              >
                <option value="">All</option>
                <option value="sale">Ticket sale</option>
                <option value="receipt">Receipt voucher</option>
              </select>
            </label>
          )}
          <Button type="submit">
            <Filter size={15} /> Apply filters
          </Button>
        </form>
      </Panel>
      {list.error && <Failure error={list.error} />}
      {list.isPending && <Notice title="Loading ticket register" />}
      {list.data && (
        <Panel
          title={vouchers ? 'Receipt vouchers' : 'Documents'}
          aside={
            <Button variant="outline" onClick={print}>
              <Printer size={16} /> Print current page
            </Button>
          }
        >
          {rows?.length === 0 ? (
            <Notice
              title={
                recovery
                  ? 'No saved drafts on this page'
                  : vouchers
                    ? 'No receipt vouchers found'
                    : 'No documents found'
              }
            />
          ) : (
            <div className="table-region" tabIndex={0} aria-label="Ticket register rows">
              <table>
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Accounting date</th>
                    <th>Billed customer</th>
                    {!vouchers && <th>Type</th>}
                    <th>Status</th>
                    {!vouchers && <th>Tickets</th>}
                    <th className="amount">Amount</th>
                    {!vouchers && <th className="amount">Customer balance</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows?.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <WorkspaceLink className="text-link" href={ticketingHref(base, row.id)}>
                          {row.documentNumber ?? 'Draft ' + row.id.slice(-6)}
                        </WorkspaceLink>
                      </td>
                      <td>{accountingDay(row.accountingDate)}</td>
                      <td>{row.customer}</td>
                      {!vouchers && <td>{row.kind === 'sale' ? 'Ticket sale' : 'Voucher'}</td>}
                      <td>
                        <Status value={row.status} />
                      </td>
                      {!vouchers && (
                        <td>
                          {row.kind === 'sale' && row.status === 'posted' ? row.ticketCount : '—'}
                        </td>
                      )}
                      <td className="amount">
                        {row.amount ? row.currency + ' ' + exact(row.amount) : '—'}
                      </td>
                      {!vouchers && (
                        <td className="amount">
                          {row.outstanding !== null
                            ? row.currency + ' ' + exact(row.outstanding)
                            : '—'}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="pagination">
            <Button
              variant="outline"
              disabled={!cursors.length}
              onClick={() => {
                setCursors((old) => old.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!list.data.nextCursor}
              onClick={() => {
                const cursor = list.data.nextCursor;
                if (cursor) setCursors([...cursors, cursor]);
              }}
            >
              Next
            </Button>
          </div>
        </Panel>
      )}
    </div>
  );
}

function ReplacementPayment({ base, id }: { base: string; id: string }) {
  const { caps } = useCompany();
  const source = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + id);
  if (source.error) return <Failure error={source.error} />;
  const doc = source.data?.document;
  if (!doc) return <Notice title="Loading correction" />;
  if (
    !caps.permissions.includes('travel.ticketing.pay') ||
    doc.kind !== 'supplier_correction' ||
    doc.status !== 'posted' ||
    !doc.supplierId ||
    !doc.documentNumber
  )
    return <Notice title="A posted supplier correction is required" />;
  return (
    <SupplierPaymentEditor
      base={base}
      replacement={{ supplierId: doc.supplierId, reference: doc.documentNumber }}
    />
  );
}
function TicketDocumentPage({
  base,
  id,
  canCreateRefund,
}: {
  base: string;
  id: string;
  canCreateRefund: boolean;
}) {
  const { caps, generation, profile, timezone, scope, company } = useCompany();
  const queryClient = useQueryClient();
  const detail = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + id);
  const routedSource = detail.data?.document.kind;
  const approval = useApprovalInbox(
    routedSource === 'supplier_payment' || routedSource === 'supplier_correction',
  ).data?.items.find((item) => item.sourceId === id);
  const command = useTicketCommand(id);
  const { printTicket, ticketPrintCopy } = useSaleTicketPrint();
  const [editing, setEditing] = useState(false);
  const [voucher, setVoucher] = useState(false);
  const [showRefundSteps, setShowRefundSteps] = useState(false);
  const [staffCopy, setStaffCopy] = useState(false);
  const [showMfa, setShowMfa] = useState(false);
  const [executor, setExecutor] = useState<'preparer' | 'approver'>('preparer');
  const [notice, setNotice] = useState('');
  if (detail.error) return <Failure error={detail.error} />;
  if (!detail.data) return <Notice title="Loading ticket document" />;
  const {
    document: doc,
    draft,
    review,
    terms,
    saleItem,
    canCheck,
    canApprove,
    canPost,
    executorChoices,
    history,
  } = detail.data;
  const labels = detail.data.accountLabels;
  const compact = doc.status === 'posted' && draft.kind === 'sale';
  const correction = detail.data.receiptEdit;

  const owns = profile.id === doc.preparedBy;
  const section =
    doc.kind === 'sale'
      ? '/ticketing'
      : doc.kind === 'receipt'
        ? '/ticketing/new-receipt'
        : '/payment-vouchers/supplier';
  const mayPost = allowsSection(caps.sectionAccess, section, 'post');
  const mayCancel = allowsSection(caps.sectionAccess, section, 'cancel');
  const draftAccess =
    doc.kind === 'sale'
      ? caps.permissions.includes('travel.ticketing.draft') &&
        caps.permissions.includes('travel.ticketing.cost')
      : doc.kind === 'supplier_correction'
        ? caps.permissions.includes('travel.ticketing.correct') &&
          caps.permissions.includes('travel.ticketing.cost')
        : doc.kind === 'supplier_payment'
          ? caps.permissions.includes('travel.ticketing.pay') &&
            caps.permissions.includes('travel.ticketing.cost')
          : caps.permissions.includes('travel.ticketing.collect');
  const aal2 = workspaceAssuranceSatisfied(caps);
  const unresolved = Boolean(command.pending && !command.pending.absent);
  const disabled = (action: string) =>
    command.working ||
    unresolved ||
    Boolean(command.pending?.absent && command.pending.action !== action);
  const canCollect = Boolean(
    (owns || caps.permissions.includes('travel.ticketing.collect_company_items')) &&
    saleItem &&
    /[1-9]/.test(saleItem.remaining) &&
    caps.permissions.includes('travel.ticketing.collect'),
  );
  const plan = detail.data.collectionPlan;
  const postedLinkedVoucher = detail.data.paymentHistory?.find(
    (payment) => payment.id === plan?.voucherId,
  );
  const usablePlan = Boolean(
    plan &&
    !plan.hasActiveVoucher &&
    !plan.voucherId &&
    saleItem &&
    /[1-9]/.test(saleItem.remaining),
  );
  const recordedReceipt =
    doc.kind === 'sale' && doc.status === 'draft' && Boolean(doc.documentNumber);
  const awaitingSettlement =
    recordedReceipt && draft.kind === 'sale' && (!draft.supplierId || !draft.settlementReference);
  const parsed = recordedReceipt
    ? ticketSaleEditDraftSchema.safeParse(draft)
    : ticketDraftSchema.safeParse(draft);
  const editPosted =
    compact &&
    correction?.canEdit &&
    owns &&
    draftAccess &&
    mayPost &&
    allowsSection(caps.sectionAccess, '/ticketing', 'edit') &&
    parsed.success &&
    parsed.data.kind === 'sale';
  if (editing && editPosted && parsed.data.kind === 'sale') {
    return (
      <TicketEditor
        base={base}
        kind="sale"
        initial={parsed.data}
        savedPlan={plan ? { payer: plan.payer, payments: plan.payments } : undefined}
        correction={{
          customer: doc.customer,
          collected: correction.collected,
          canAdjustAmounts: correction.canAdjustAmounts,
          canAdjustCollection: correction.canAdjustCollection,
        }}
        documentId={doc.id}
        documentNumber={doc.documentNumber ?? undefined}
        version={doc.version}
        onSaved={() => {
          setEditing(false);
          void detail.refetch();
        }}
      />
    );
  }
  if (
    editing &&
    owns &&
    doc.status === 'draft' &&
    parsed.success &&
    parsed.data.kind === 'supplier_payment'
  )
    return (
      <SupplierPaymentEditor
        initial={parsed.data}
        base={base}
        documentId={id}
        onSaved={() => {
          setEditing(false);
        }}
        version={doc.version}
      />
    );
  if (
    editing &&
    owns &&
    doc.status === 'draft' &&
    parsed.success &&
    parsed.data.kind !== 'supplier_correction' &&
    parsed.data.kind !== 'supplier_payment'
  )
    return (
      <TicketEditor
        base={base}
        kind={parsed.data.kind}
        savedPlan={plan ? { payer: plan.payer, payments: plan.payments } : undefined}
        initial={parsed.data}
        documentId={id}
        documentNumber={doc.documentNumber ?? undefined}
        onSaved={() => {
          setEditing(false);
        }}
        version={doc.version}
      />
    );
  if (editing && owns && doc.status === 'draft' && draft.kind === 'supplier_correction')
    return (
      <SupplierCorrectionEditor
        base={base}
        originalId={draft.originalPaymentId}
        documentId={id}
        onSaved={() => {
          setEditing(false);
        }}
        initial={draft}
        version={doc.version}
      />
    );
  async function send(action: string, body: object = {}, sensitive = false) {
    if (sensitive && !aal2) {
      setShowMfa(true);
      return;
    }
    setNotice('');
    await command.run(action, ticketPath + '/documents/' + doc.id + '/' + action, {
      expectedVersion: doc.version,
      ...body,
    });
  }
  const choice = executorChoices.find((item) => item.value === executor) ?? executorChoices[0];
  const saleReceipt = draft.kind === 'sale';
  const canRefund =
    saleReceipt &&
    canCreateRefund &&
    (owns || caps.permissions.includes('travel.ticketing.refund_company_sources'));
  const pendingRefund =
    canRefund &&
    Boolean(doc.documentNumber) &&
    ['draft', 'submitted', 'approved'].includes(doc.status);
  const documentStatus = recordedReceipt ? 'Pending accounting' : doc.status;
  const saleTotal =
    draft.kind === 'sale'
      ? totalMoney(draft.lines.map((row) => row.sell))
      : draft.kind === 'supplier_correction'
        ? totalMoney(draft.allocations.map((a) => a.amount))
        : totalMoney(draft.payments.map((row) => row.amount));
  const refundLink = canRefund && doc.status === 'posted' && (
    <Button asChild variant="outline">
      <WorkspaceLink href={ticketingHref(base, 'refund-new-' + id)}>
        <Undo2 size={16} aria-hidden="true" /> Refund
      </WorkspaceLink>
    </Button>
  );
  const documentActions = (
    <>
      {doc.kind === 'receipt' && caps.permissions.includes('travel.ticketing.collect') && (
        <Button asChild variant="outline">
          <WorkspaceLink href={ticketingHref(base, 'new-receipt')}>
            <FilePlus2 size={15} /> New Voucher
          </WorkspaceLink>
        </Button>
      )}
      {editPosted && (
        <Button
          variant="outline"
          disabled={unresolved}
          onClick={() => {
            setEditing(true);
          }}
        >
          <PencilLine size={15} /> Edit Receipt
        </Button>
      )}
      {!compact && (
        <Button variant="outline" onClick={() => void detail.refetch()}>
          <RefreshCw size={15} /> Refresh
        </Button>
      )}
      {(doc.kind === 'sale' || doc.status === 'posted') && (
        <Button variant={saleReceipt ? 'primary' : 'outline'} onClick={print}>
          <Printer size={15} />{' '}
          {doc.kind === 'sale'
            ? 'Print Receipt'
            : doc.kind === 'receipt'
              ? 'Print customer copy'
              : 'Print'}
        </Button>
      )}
      {compact && refundLink}
      {compact && (
        <Button
          variant="outline"
          title="Refresh receipt"
          aria-label="Refresh"
          onClick={() => void detail.refetch()}
        >
          <RefreshCw size={15} />
        </Button>
      )}
      {canCollect && (
        <Button
          onClick={() => {
            setVoucher(true);
          }}
        >
          <Banknote size={15} />
          Receipt voucher
        </Button>
      )}
    </>
  );
  const historyTable = (
    <div className="table-region" tabIndex={0} aria-label="Ticketing action history">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Action</th>
            <th>Actor</th>
          </tr>
        </thead>
        <tbody>
          {history.map((entry, index) => (
            <tr key={index}>
              <td>{eventTime(entry.occurredAt, timezone)}</td>
              <td>
                <Status value={entry.action} />
              </td>
              <td>
                {entry.actorName ??
                  (entry.actorId === profile.id ? profile.displayName : 'Name unavailable')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const journalPrint = doc.status === 'posted' &&
    (doc.kind === 'sale' || doc.kind === 'receipt') &&
    doc.journalId &&
    caps.permissions.includes('accounting.ledger.read') && (
      <Button
        variant="outline"
        onClick={() => {
          flushSync(() => {
            setStaffCopy(true);
          });
          try {
            window.print();
          } finally {
            setStaffCopy(false);
          }
        }}
      >
        <Printer size={15} /> Print with journal reference
      </Button>
    );
  return (
    <div
      className={
        'stack ticket-document' +
        (saleReceipt ? ' receipt-detail-page' : '') +
        (compact ? ' receipt-compact' : '')
      }
    >
      {ticketPrintCopy}
      {(draft.kind === 'sale' || draft.kind === 'receipt') && (
        <section className="customer-print-copy">
          <h1>
            {draft.kind === 'sale' ? 'Ticket Sale Receipt' : 'Receipt voucher'}
            {draft.kind === 'sale' && doc.status === 'draft'
              ? recordedReceipt
                ? ' · Pending accounting'
                : ' · Draft'
              : ''}
            {doc.documentNumber ? ' · ' + doc.documentNumber : ''}
          </h1>
          {draft.kind === 'sale' && <p>{company.legalName}</p>}
          <p>
            {doc.customer} · {accountingDay(doc.accountingDate)} ·{' '}
            {recordedReceipt ? 'Recorded' : doc.status}
          </p>
          {draft.kind === 'sale' ? (
            <>
              <p>
                PNR {draft.pnr} · {draft.sector}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Passenger</th>
                    <th>Carrier</th>
                    <th>Selling amount</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.lines.map((line, i) => (
                    <tr key={i}>
                      <td>{line.ticketNumber}</td>
                      <td>{line.passenger}</td>
                      <td>{line.carrier}</td>
                      <td>{exact(line.sell)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <>
              <p>
                Actual payer {draft.payer ?? doc.customer} · Payment date{' '}
                {accountingDay(draft.businessDate)}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Receiving account</th>
                    <th>Value date</th>
                    <th>Reference</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.payments.map((row, i) => (
                    <tr key={i}>
                      <td>{row.method}</td>
                      <td>{labels?.[row.accountId] ?? row.accountId}</td>
                      <td>{accountingDay(row.valueDate)}</td>
                      <td>{row.reference}</td>
                      <td>{exact(row.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <p>
            Total · {doc.currency} {exact(doc.amount ?? saleTotal)}
          </p>
          {draft.kind === 'receipt' &&
            draft.allocations.map((allocation) => (
              <p key={allocation.itemId}>
                Applied to receipt{' '}
                {detail.data.allocationLabels?.[allocation.itemId] ?? 'reference restricted'} ·{' '}
                {doc.currency} {exact(allocation.amount)}
              </p>
            ))}
          {staffCopy && doc.journalId && caps.permissions.includes('accounting.ledger.read') && (
            <p>
              Posted journal ·{' '}
              <WorkspaceLink href={base + '/posted/' + doc.journalId}>
                {doc.journalId}
              </WorkspaceLink>
            </p>
          )}
          {saleItem && (
            <p>
              Outstanding · {doc.currency} {exact(saleItem.remaining)}
            </p>
          )}
        </section>
      )}
      <WorkspaceLink
        className="text-link"
        href={
          doc.kind === 'supplier_payment' || doc.kind === 'supplier_correction'
            ? base + '/payment-vouchers/supplier'
            : base + '/ticketing' + (doc.kind === 'receipt' ? '/receipt-vouchers' : '?return=1')
        }
      >
        {saleReceipt ? '← Back to Data List' : '← Data List'}
      </WorkspaceLink>
      {draft.kind === 'sale' ? (
        <header className="receipt-detail-heading">
          <span className="receipt-detail-icon" aria-hidden="true">
            <ReceiptText size={25} />
          </span>
          <div className="receipt-detail-heading-copy">
            <div className="receipt-detail-title">
              <h1>{doc.documentNumber ?? 'Ticket sale'}</h1>
              <Status value={documentStatus} />
              {compact &&
                typeof saleItem?.remaining === 'string' &&
                typeof correction?.collected === 'string' && (
                  <span
                    className={
                      'status ' +
                      (!/[1-9]/.test(saleItem.remaining) ? 'fully-paid' : 'status-neutral')
                    }
                  >
                    {!/[1-9]/.test(saleItem.remaining)
                      ? totalMoney([correction.collected]) === totalMoney([saleTotal])
                        ? 'Fully paid'
                        : 'Settled'
                      : /[1-9]/.test(correction.collected)
                        ? 'Partially paid'
                        : 'Unpaid'}
                  </span>
                )}
            </div>
            <p>
              {doc.customer} · {doc.currency} · Travel date {accountingDay(draft.travelDate)}
            </p>
          </div>
          <div className="actions">
            {documentActions}
            {!compact && journalPrint}
          </div>
        </header>
      ) : (
        <PageHeading
          title={
            doc.documentNumber ??
            (doc.kind === 'supplier_correction'
              ? 'Supplier payment accounting correction'
              : doc.kind === 'supplier_payment'
                ? 'Supplier payment'
                : doc.kind === 'sale'
                  ? 'Ticket sale'
                  : 'Receipt voucher')
          }
          subtitle={doc.customer + ' · ' + doc.currency + ' · ' + accountingDay(doc.accountingDate)}
          actions={
            <>
              <Status value={documentStatus} />
              {documentActions}
              {journalPrint}
            </>
          }
        />
      )}
      <TicketFeedback command={command} />
      {notice && <Notice title={notice} />}
      {detail.data.originalCollectionPlan && (
        <Panel title="Original intended collection">
          <p>
            Actual payer on the original plan:{' '}
            {detail.data.originalCollectionPlan.payer ?? 'Unspecified'}
          </p>
          {detail.data.originalCollectionPlan.payments.map((row, index) => (
            <p key={index}>
              {row.method} · {detail.data.accountLabels?.[row.accountId] ?? row.accountId} ·{' '}
              {row.currency} {exact(row.amount)} ·{' '}
              {row.valueDate ? accountingDay(row.valueDate) : 'Unavailable'} ·{' '}
              {row.reference ?? 'No reference'}
            </p>
          ))}
        </Panel>
      )}
      {plan && !postedLinkedVoucher && (
        <section className="panel receipt-collection" role="status">
          <h2>
            <Coins size={22} aria-hidden="true" /> Intended Collection
          </h2>
          <div className="receipt-collection-body">
            <p>
              <strong>
                {doc.currency} {exact(totalMoney(plan.payments.map((p) => p.amount)))}
              </strong>{' '}
              ·{' '}
              {plan.voucherId ? (
                <WorkspaceLink href={ticketingHref(base, plan.voucherId)}>
                  Open linked receipt voucher
                </WorkspaceLink>
              ) : plan.hasActiveVoucher ? (
                'A linked collection is already in progress.'
              ) : doc.status !== 'posted' ? (
                'Sale pending accounting. Payment has not posted.'
              ) : usablePlan ? (
                doc.outstanding === doc.amount ? (
                  'Payment has not posted. Review the receipt voucher.'
                ) : (
                  'Outstanding balance changed. Review the payment and allocation before saving.'
                )
              ) : (
                'Balance changed. Review before collecting.'
              )}
            </p>
            {plan.cancelledVouchers?.map((voucherId) => (
              <p key={voucherId}>
                <WorkspaceLink href={ticketingHref(base, voucherId)}>
                  View cancelled collection attempt
                </WorkspaceLink>
              </p>
            ))}
            {plan.payments.map((p, i) => (
              <p key={i}>
                {p.method} · {p.valueDate} · {exact(p.amount)} {p.reference ?? ''}
              </p>
            ))}
          </div>
        </section>
      )}
      {compact ? (
        <ReceiptOverview base={base} detail={detail.data} sale={draft} />
      ) : saleReceipt ? (
        <SaleReceiptPostingDetails base={base} detail={detail.data} selling={saleTotal} />
      ) : (
        <Panel title="Document and posting details">
          <dl className="summary-grid ticket-summary">
            <div className="summary-cell">
              <dt>{doc.supplierId ? 'Supplier' : 'Billed customer'}</dt>
              <dd>{doc.customer}</dd>
            </div>
            <div className="summary-cell">
              <dt>Accounting date</dt>
              <dd>{accountingDay(doc.accountingDate)}</dd>
            </div>
            <div className="summary-cell">
              <dt>Entered</dt>
              <dd>{eventTime(doc.createdAt, timezone)}</dd>
            </div>
            <div className="summary-cell">
              <dt>
                {doc.kind === 'supplier_correction'
                  ? 'Accounting correction'
                  : doc.kind === 'supplier_payment'
                    ? 'Payment Amount'
                    : 'Received'}{' '}
                · {doc.currency}
              </dt>
              <dd className="amount">{exact(doc.amount ?? saleTotal)}</dd>
            </div>
            {doc.supplierAmount && (
              <div className="summary-cell">
                <dt>Supplier amount · {doc.currency}</dt>
                <dd className="amount">{exact(doc.supplierAmount)}</dd>
              </div>
            )}
            <div className="summary-cell">
              <dt>Journal</dt>
              <dd>
                {doc.journalId && caps.permissions.includes('accounting.ledger.read') ? (
                  <WorkspaceLink className="text-link" href={base + '/posted/' + doc.journalId}>
                    Posted journal
                  </WorkspaceLink>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div className="summary-cell">
              <dt>Preparer</dt>
              <dd className="mono">{doc.preparedBy}</dd>
            </div>
            <div className="summary-cell">
              <dt>Independent approver</dt>
              <dd className="mono">{doc.approvedBy ?? '—'}</dd>
            </div>
            <div className="summary-cell">
              <dt>Nominated executor</dt>
              <dd className="mono">{doc.executorId ?? '—'}</dd>
            </div>
          </dl>
          {terms && caps.permissions.includes('travel.reporting.read') && (
            <div className="workflow-tools">
              <WorkspaceLink className="text-link" href={base + '/ticket-dashboard/' + terms.id}>
                {doc.supplierId ? 'Supplier statement' : 'Customer statement'}
              </WorkspaceLink>
            </div>
          )}
        </Panel>
      )}
      {draft.kind === 'sale' ? (
        <div className="receipt-issued">
          <Panel
            title="Issued Tickets"
            icon={<Ticket size={20} aria-hidden="true" />}
            aside={
              <div className="receipt-issued-heading">
                {!compact && (
                  <div className="ticket-customer-strip">
                    <span>
                      PNR <b>{draft.pnr}</b>
                    </span>
                    <span>
                      Route <b>{draft.route ?? draft.sector}</b>
                    </span>
                    <span>
                      Sector <b>{draft.sector}</b>
                    </span>
                    <span>
                      Purchase source <b>{draft.purchaseSource}</b>
                    </span>
                    {draft.settlementReference && (
                      <span>
                        Settlement reference <b>{draft.settlementReference}</b>
                      </span>
                    )}
                    <span>
                      Travel date <b>{accountingDay(draft.travelDate)}</b>
                    </span>
                    {draft.salesperson && (
                      <span>
                        Salesperson <b>{draft.salesperson}</b>
                      </span>
                    )}
                    {draft.supplierId && caps.permissions.includes('travel.reporting.read') && (
                      <WorkspaceLink
                        className="text-link"
                        href={base + '/ticket-dashboard/' + draft.supplierId}
                      >
                        Supplier statement
                      </WorkspaceLink>
                    )}
                  </div>
                )}
                <span className="receipt-ticket-count">
                  <Ticket size={15} aria-hidden="true" />
                  {draft.lines.length} {draft.lines.length === 1 ? 'ticket' : 'tickets'}
                </span>
              </div>
            }
          >
            <div className="table-region" tabIndex={0} aria-label="Recorded ticket rows">
              <table>
                <thead>
                  <tr>
                    <th>Passenger</th>
                    <th>Category</th>
                    <th>Ticket number</th>
                    <th>Issuer</th>
                    <th>Carrier / flight</th>
                    <th className="amount">Selling amount</th>
                    {draft.lines.some((l) => l.cost !== undefined) && (
                      <>
                        <th className="amount">Supplier cost</th>
                        <th className="amount">Supplier tax</th>
                      </>
                    )}
                    <th scope="col">Print</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.lines.map((l, index) => (
                    <tr key={index}>
                      <td>{l.passenger}</td>
                      <td>{l.category}</td>
                      <td className="mono">{l.ticketNumber}</td>
                      <td>{l.issuer}</td>
                      <td>
                        {l.carrier} {l.flight}
                      </td>
                      <td className="amount">{exact(l.sell)}</td>
                      {l.cost !== undefined && (
                        <>
                          <td className="amount">{exact(l.cost)}</td>
                          <td className="amount">{exact(l.supplierTax ?? '0')}</td>
                        </>
                      )}
                      <td>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={'Print ticket ' + String(index + 1)}
                          onClick={() => {
                            printTicket({
                              ticket: l,
                              companyName: company.legalName,
                              status: doc.status,
                              documentNumber: doc.documentNumber,
                              route: draft.route ?? draft.sector,
                              travelDate: draft.travelDate,
                              pnr: draft.pnr,
                              currency: doc.currency,
                            });
                          }}
                        >
                          <Printer size={15} aria-hidden="true" /> Print
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      ) : draft.kind === 'supplier_correction' ? (
        <Panel title="Accounting correction evidence">
          <p>{draft.reason}</p>
          <p>Evidence reference · {draft.evidenceReference}</p>
          <WorkspaceLink
            className="text-link"
            href={base + '/payment-vouchers/supplier/' + draft.originalPaymentId}
          >
            Original supplier payment
          </WorkspaceLink>
          <ul>
            {draft.allocations.map((a) => (
              <li key={a.allocationId}>
                {a.allocationId} · {doc.currency} {exact(a.amount)}
              </li>
            ))}
          </ul>
        </Panel>
      ) : (
        <Panel
          title={
            doc.kind === 'supplier_payment' ? 'Supplier payment allocations' : 'Collection evidence'
          }
          aside={
            <span className="muted">
              {doc.status === 'posted'
                ? 'Bank-statement matching pending for bank rows'
                : doc.kind === 'supplier_payment'
                  ? 'Payment not yet recorded'
                  : 'Collection not yet recorded'}
            </span>
          }
        >
          <div className="ticket-customer-strip">
            <span>
              {draft.kind === 'supplier_payment' ? 'Supplier' : 'Actual payer'}{' '}
              <b>{draft.kind === 'receipt' ? (draft.payer ?? doc.customer) : doc.customer}</b>
            </span>
            <span>
              Payment date <b>{accountingDay(draft.businessDate)}</b>
            </span>
            <span>
              Allocated{' '}
              <b>{exact(totalMoney(draft.allocations.map((allocation) => allocation.amount)))}</b>
            </span>
          </div>
          <div className="table-region" tabIndex={0} aria-label="Recorded payment rows">
            <table>
              <thead>
                <tr>
                  <th>Method</th>
                  <th>
                    {doc.kind === 'supplier_payment' ? 'Funding account' : 'Receiving account'}
                  </th>
                  <th>Value date</th>
                  <th>Reference</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {draft.payments.map((p, index) => (
                  <tr key={index}>
                    <td>{p.method === 'cash' ? 'Cash' : 'Bank'}</td>
                    <td className="mono">{labels?.[p.accountId] ?? p.accountId}</td>
                    <td>{accountingDay(p.valueDate)}</td>
                    <td>{p.reference ?? '—'}</td>
                    <td className="amount">
                      {p.currency} {exact(p.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ticket-customer-strip">
            {draft.allocations.map((a) => (
              <WorkspaceLink
                key={a.itemId}
                className="text-link"
                href={ticketingHref(base, detail.data.allocationSources?.[a.itemId] ?? a.itemId)}
              >
                Allocated {doc.currency} {exact(a.amount)} · open sale
              </WorkspaceLink>
            ))}
          </div>
        </Panel>
      )}
      {review && (
        <Panel
          title="Resolved accounting review"
          aside={
            <span>
              Period <span className="mono">{review.periodId}</span>
            </span>
          }
        >
          <div className="table-region" tabIndex={0} aria-label="Ticketing posting effects">
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Side</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {review.lines.map((item, index) => (
                  <tr key={index}>
                    <td>{item.account}</td>
                    <td>{item.direction}</td>
                    <td className="amount">
                      {doc.currency} {exact(item.transaction_amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {compact && (
        <>
          <ReceiptPayments base={base} detail={detail.data} />
          <div className="receipt-secondary-actions">
            <TicketChangeDrafts key={doc.id} saleId={doc.id} sale={draft} />
            {journalPrint}
          </div>
        </>
      )}
      <div className="stack ticket-document-bottom">
        {!compact && (
          <Panel
            title={saleReceipt ? 'Workflow Actions' : 'Workflow actions'}
            icon={saleReceipt && <Zap size={20} aria-hidden="true" />}
          >
            <div className="ticket-action-row">
              {owns && draftAccess && doc.status === 'draft' && (
                <Button
                  variant={awaitingSettlement ? 'primary' : 'outline'}
                  onClick={() => {
                    setEditing(true);
                  }}
                  disabled={unresolved}
                >
                  {awaitingSettlement ? (
                    <Plus size={17} aria-hidden="true" />
                  ) : (
                    <FilePlus2 size={16} aria-hidden="true" />
                  )}{' '}
                  {awaitingSettlement
                    ? 'Add settlement details'
                    : recordedReceipt
                      ? 'Edit receipt'
                      : 'Edit draft'}
                </Button>
              )}
              {mayPost && canCheck && !awaitingSettlement && (
                <Button
                  variant="outline"
                  disabled={disabled('check')}
                  onClick={() => void send('check')}
                >
                  Check
                </Button>
              )}
              {mayPost && owns && draftAccess && doc.status === 'draft' && !awaitingSettlement && (
                <Button disabled={disabled('submit')} onClick={() => void send('submit')}>
                  {recordedReceipt ? 'Send for accounting review' : 'Submit for approval'}
                </Button>
              )}
              {approval && (doc.status === 'submitted' || doc.status === 'approved') && (
                <Button asChild variant="outline">
                  <WorkspaceLink href={base + '/approvals/' + approval.id}>
                    View approval request
                  </WorkspaceLink>
                </Button>
              )}
              {!approval && mayPost && canApprove && choice && (
                <>
                  <label>
                    Nominated executor
                    <select
                      value={choice.value}
                      onChange={(event) => {
                        setExecutor(event.target.value as typeof executor);
                      }}
                    >
                      {executorChoices.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button
                    disabled={disabled('approve')}
                    onClick={() =>
                      void send(
                        'approve',
                        { executor: choice.value, digest: doc.reviewDigest },
                        true,
                      )
                    }
                  >
                    <ShieldCheck size={15} />
                    {aal2 ? 'Approve' : 'Verify to approve'}
                  </Button>
                </>
              )}
              {!approval && mayPost && canPost && (
                <Button disabled={disabled('post')} onClick={() => void send('post', {}, true)}>
                  <CircleCheck size={15} />
                  {aal2 ? 'Finalise' : 'Verify to finalise'}
                </Button>
              )}
              {(doc.kind === 'supplier_payment' || doc.kind === 'supplier_correction') &&
                mayCancel &&
                (owns || profile.id === doc.approvedBy) &&
                ['submitted', 'approved'].includes(doc.status) && (
                  <Button
                    variant="outline"
                    disabled={disabled('withdraw')}
                    onClick={() => void send('withdraw', {}, doc.status === 'approved')}
                  >
                    Withdraw for revision
                  </Button>
                )}
              {refundLink}
              {pendingRefund && (
                <Button
                  variant="outline"
                  aria-expanded={showRefundSteps}
                  onClick={() => {
                    setShowRefundSteps((shown) => !shown);
                  }}
                >
                  <Undo2 size={16} aria-hidden="true" /> Refund
                </Button>
              )}
              {mayCancel && owns && ['draft', 'submitted', 'approved'].includes(doc.status) && (
                <Button
                  variant="outline"
                  disabled={disabled('cancel')}
                  onClick={() => {
                    if (window.confirm('Cancel this ticketing document?'))
                      void send('cancel', {}, doc.status === 'approved');
                  }}
                >
                  {saleReceipt && <CircleX size={16} aria-hidden="true" />} Cancel document
                </Button>
              )}
              {doc.kind === 'supplier_correction' &&
                doc.status === 'posted' &&
                caps.permissions.includes('travel.ticketing.pay') && (
                  <Button asChild variant="outline">
                    <WorkspaceLink href={base + '/payment-vouchers/supplier/replace-' + id}>
                      Prepare replacement payment
                    </WorkspaceLink>
                  </Button>
                )}
              {doc.kind === 'supplier_payment' &&
                doc.status === 'posted' &&
                caps.permissions.includes('travel.ticketing.correct') &&
                detail.data.correctable?.some((a) => /[1-9]/.test(a.available)) && (
                  <Button asChild variant="outline">
                    <WorkspaceLink href={base + '/payment-vouchers/supplier/correct-' + id}>
                      Correct accounting entry
                    </WorkspaceLink>
                  </Button>
                )}
              {detail.data.corrections?.map((x) => (
                <WorkspaceLink
                  className="text-link"
                  href={base + '/payment-vouchers/supplier/' + x.id}
                  key={x.id}
                >
                  {x.number ?? 'Correction draft'} · {accountingDay(x.date)} · {x.status}
                  {x.amount && ' · ' + exact(x.amount) + ' ' + doc.currency}
                </WorkspaceLink>
              ))}
              {doc.status === 'posted' && !canRefund && (
                <span className="muted">
                  {doc.kind === 'supplier_payment'
                    ? 'Posted supplier payment.'
                    : 'Posted source document.'}
                </span>
              )}
              {pendingRefund && showRefundSteps && (
                <p className="receipt-refund-steps" role="status">
                  {awaitingSettlement
                    ? 'Add settlement details and post this receipt before issuing a refund.'
                    : 'Once this receipt is posted, select Refund to choose the tickets.'}
                </p>
              )}
              {doc.status === 'submitted' && owns && (
                <span className="muted">A separate checker must review this revision.</span>
              )}
            </div>
          </Panel>
        )}
        {compact ? (
          <details className="panel receipt-history">
            <summary>
              <Clock3 size={16} /> Action History · {history.length}
            </summary>
            <ReceiptEdits detail={detail.data} />
            {historyTable}
          </details>
        ) : (
          <Panel
            title={saleReceipt ? 'Action History' : 'Action history'}
            icon={saleReceipt && <Clock3 size={20} aria-hidden="true" />}
          >
            {historyTable}
          </Panel>
        )}
      </div>
      {voucher && saleItem && (
        <TicketEditor
          base={base}
          kind="receipt"
          customerId={doc.customerId ?? undefined}
          itemId={saleItem.id}
          savedPlan={usablePlan ? (plan ?? undefined) : undefined}
          planRevision={usablePlan ? doc.revision : undefined}
          expectedOutstanding={usablePlan ? saleItem.remaining : undefined}
          onClose={() => {
            setVoucher(false);
          }}
        />
      )}
      {showMfa && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setShowMfa(false);
          }}
          onVerified={async () => {
            await queryClient.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
            });
            await detail.refetch();
            setShowMfa(false);
            setNotice('Authenticator verified. Confirm the financial action again.');
          }}
        />
      )}
    </div>
  );
}
