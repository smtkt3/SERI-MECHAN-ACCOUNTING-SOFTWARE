'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionLabel } from '@erp/contracts';
import { EmailAction } from '@/features/mail/mail-centre';
import { bookingFor } from './receipt-bookings';
import { allowsSection } from '@erp/contracts';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { DateInput } from '@/shared/date-input';
import { permissionKey } from '@/entities/company-queries';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { subtractFinancialDecimals } from '@erp/financial-math';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import {
  Banknote,
  BaggageClaim,
  Repeat2,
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
import { canDirectTicket, OwnerPost } from './owner-post';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { SupplierCorrectionEditor } from './supplier-correction';
import { SupplierPaymentEditor } from './supplier-payment';
import { TicketEditor } from './ticket-editor';
import { useSaleTicketPrint } from './sale-ticket-print';
import { ReceiptOverview, ReceiptPayments, ReceiptChange } from './receipt-overview';
import { useCredits, useCreditIndex } from './party-credits';
import {
  positive,
  receiptCredits,
  voucherCredits,
  movementLabel,
  payoutNumber,
} from './credit-impact';
import { VoucherTrace } from './credit-voucher';
import { SaleReceiptA5 } from './receipt-a5';
import { usePrintBranding, PrintProfile, BrandEnd, BrandLogo } from '@/shared/print-branding';
import {
  ReceiptHeading,
  ReceiptPrintActions,
  ReceiptPreview,
  type ReceiptCopy,
} from './receipt-preview';
import { SaleReceiptPostingDetails } from './sale-receipt-details';
import { TicketChangeDrafts } from './ticket-change-drafts';
import {
  ReceiptCheck,
  RefundActivity,
  useReceiptRefunds,
  receiptHistory,
} from './receipt-activity';
import { ReceiptServiceForm, ReceiptServices, currentFlight } from './receipt-service';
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
  const linked = useSearchParams().get('customerId');
  const customerId =
    (id === 'new-receipt' || id === 'new-sale') &&
    linked &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(linked)
      ? linked
      : '';
  if (!caps.permissions.includes('travel.ticketing.read'))
    return (
      <Notice title="Access restricted" tone="error">
        Ticketing read access is required.
      </Notice>
    );
  if (id === 'new-sale' || id === 'new-receipt')
    return (
      <TicketEditor
        key={id + customerId}
        base={base}
        kind={id === 'new-sale' ? 'sale' : 'receipt'}
        {...(customerId && { customerId })}
      />
    );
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
  const creditMovements = useCreditIndex(!recovery);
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
            ? 'My saved Receive Voucher drafts'
            : vouchers
              ? 'Receive Voucher Register'
              : 'Ticket register'
        }
        subtitle={vouchers ? undefined : 'Issued ticket sales and Receive Vouchers'}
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
                {recovery ? 'All Receive Vouchers' : 'Recover my drafts'}
              </WorkspaceLink>
            )}
            {caps.permissions.includes('travel.ticketing.collect') && (
              <Button asChild variant="outline">
                <WorkspaceLink href={ticketingHref(base, 'new-receipt')}>
                  <Banknote size={16} /> {vouchers ? 'New Voucher' : 'Receive Voucher'}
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
                <option value="sale">{transactionLabel('sale')}</option>
                <option value="receipt">{transactionLabel('receipt')}</option>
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
          title={vouchers ? 'Receive Vouchers' : 'Documents'}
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
                    ? 'No Receive Vouchers found'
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
                      {!vouchers && (
                        <td>
                          <TransactionBadge kind={row.kind} />
                        </td>
                      )}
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
                        {row.kind === 'receipt' &&
                          (() => {
                            const v = creditMovements.vouchers.get(row.id);
                            if (!v) return null;
                            return (
                              <small className="receipt-credit-ref">
                                Credit added {exact(v.added)}
                                {positive(v.reserved) && ' · Reserved ' + exact(v.reserved)}
                                {positive(v.returned) && ' · Returned ' + exact(v.returned)}
                              </small>
                            );
                          })()}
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
  const brandDocument = detail.data?.document;
  const brandProfile = usePrintBranding(
    routedSource === 'sale' ? 'receipt' : 'voucher',
    brandDocument?.status === 'posted' ? brandDocument.journalId : undefined,
    !!brandDocument,
  );
  const inbox = useApprovalInbox(
    routedSource === 'sale' ||
      routedSource === 'receipt' ||
      routedSource === 'supplier_payment' ||
      routedSource === 'supplier_correction',
  ).data;
  const approval = inbox?.items.find((item) => item.sourceId === id);
  const pendingService = inbox?.items.find(
    (item) =>
      item.saleId === id &&
      ['pending', 'awaiting_second', 'approved', 'posting_blocked'].includes(item.state),
  );
  const command = useTicketCommand(id);
  const { printTicket, ticketPrintCopy } = useSaleTicketPrint(
    routedSource === 'sale' && detail.data?.document.status === 'posted'
      ? [
          id,
          detail.data.document.version,
          detail.data.saleItem?.remaining,
          detail.dataUpdatedAt,
          detail.isFetching,
        ].join('/')
      : undefined,
  );
  const [editing, setEditing] = useState(false);
  const [printedVersion, setPrintedVersion] = useState<string>();
  const refunds = useReceiptRefunds(
    detail.data,
    allowsSection(caps.sectionAccess, '/ticketing/refund', 'view'),
  );
  const [focusVoucher, setFocusVoucher] = useState<string>();
  const [editKey, resetEdit] = useState(0);
  const [savedVoucher, setSavedVoucher] = useState<string>();
  const paymentIntent = useSearchParams();
  const [voucher, setVoucher] = useState(() => paymentIntent.get('receive') === '1');
  const [showRefundSteps, setShowRefundSteps] = useState(false);
  const [service, setService] = useState<'ancillary' | 'reissue'>();
  const [voucherCopy, setVoucherCopy] = useState<'customer' | 'journal'>();
  const [showMfa, setShowMfa] = useState(false);
  const [executor, setExecutor] = useState<'preparer' | 'approver'>('preparer');
  const [notice, setNotice] = useState('');
  const credits = useCredits(
    detail.data?.document.status === 'posted' &&
      ['sale', 'receipt'].includes(detail.data.draft.kind),
  );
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
  const activity = receiptHistory(detail.data);
  const actor = (user?: string | null) =>
    !user
      ? '—'
      : user === profile.id
        ? profile.displayName
        : (history.find((e) => e.actorId === user)?.actorName ?? 'Name unavailable');
  const needsPrivacy =
    !compact || !saleItem || /[1-9]/.test(saleItem.remaining) || detail.isFetching;
  const copyKey = [doc.id, doc.version, saleItem?.remaining, detail.dataUpdatedAt].join('/');
  const hideNumbers = needsPrivacy && printedVersion !== copyKey;
  const refundRows = refunds.isError ? undefined : refunds.data;
  const latestFlight =
    draft.kind === 'sale' && draft.lines.length === 1
      ? currentFlight(detail.data, draft.lines[0]?.ticketNumber ?? '')
      : undefined;
  const receipt = detail.data;
  const impact = receiptCredits(credits.isError ? undefined : credits.data, receipt);
  const voucherTrace =
    doc.kind === 'receipt'
      ? voucherCredits(credits.isError ? undefined : credits.data, doc.id)
      : undefined;
  const trail = impact?.trail ?? voucherTrace;
  const creditHistory = [
    ...(trail?.events ?? []),
    ...(trail?.advances ?? []).map((event) => ({ event, amount: event.amount })),
    ...(impact?.applications ?? [])
      .filter((app) => !trail?.events.some((x) => x.event.id === app.id))
      .map((event) => ({ event, amount: event.amount })),
  ];
  const creditVoucher = (print: boolean) =>
    voucherTrace && (
      <VoucherTrace
        print={print}
        base={base}
        trail={voucherTrace}
        party={doc.customer}
        amount={doc.amount ?? '0'}
      />
    );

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
    !saleItem?.remaining.startsWith('-') &&
    !savedVoucher &&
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
  const postedSale =
    compact &&
    owns &&
    draftAccess &&
    mayPost &&
    allowsSection(caps.sectionAccess, '/ticketing', 'edit') &&
    parsed.success &&
    parsed.data.kind === 'sale';
  const editPosted = postedSale && correction?.canEdit;
  const canSubmitService = postedSale && correction?.canPostChange && !pendingService;
  if (editing && editPosted && parsed.data.kind === 'sale') {
    return (
      <TicketEditor
        base={base}
        kind="sale"
        key={editKey}
        initial={parsed.data}
        savedPlan={plan ? { payer: plan.payer, payments: plan.payments } : undefined}
        correction={{
          customer: doc.customer,
          collected: correction.collected,
          canAdjustAmounts: correction.financialCorrections === true || correction.canAdjustAmounts,
          canAdjustCollection:
            !correction.financialCorrections &&
            correction.canAdjustCollection &&
            !plan?.payments.some((payment) => payment.card),
          posted: correction.financialCorrections ? receipt : undefined,
          focusVoucher,
          reset: () => {
            resetEdit((n) => n + 1);
          },
          complete: (message) => {
            setFocusVoucher(undefined);
            setEditing(false);
            setNotice(message);
            void detail.refetch();
          },
        }}
        documentId={doc.id}
        documentNumber={doc.documentNumber ?? undefined}
        version={doc.version}
        onSaved={() => {
          setFocusVoucher(undefined);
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
  const receiptCopy = (mode: ReceiptCopy) => {
    if (draft.kind === 'sale')
      return (
        <SaleReceiptA5
          detail={receipt}
          impact={impact}
          sale={draft}
          preparedBy={actor(doc.preparedBy)}
          status={documentStatus}
          summary={mode === 'summary'}
          manifest={mode === 'manifest'}
          hideNumbers={hideNumbers || mode === 'summary'}
          detailed={mode !== 'customer'}
          marks={brandProfile.data}
          refunds={refundRows}
          journal={
            mode === 'journal' && caps.permissions.includes('accounting.ledger.read')
              ? doc.journalId
              : null
          }
        />
      );
    return (
      draft.kind === 'receipt' && (
        <section className="customer-print-copy">
          <BrandLogo />
          <h1>
            {transactionLabel('receipt')}
            {doc.documentNumber ? ' · ' + doc.documentNumber : ''}
          </h1>
          <p className="receipt-print-company">{company.legalName}</p>
          <p>
            {doc.customer} · {accountingDay(doc.accountingDate)} · {doc.status}
          </p>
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
          <p className="receipt-print-total">
            {voucherTrace ? 'Applied to receipts' : 'Total'} · {doc.currency}{' '}
            {exact(doc.amount ?? saleTotal)}
          </p>
          {creditVoucher(true)}
          {draft.allocations.map((allocation) => (
            <p key={allocation.itemId}>
              Applied to receipt{' '}
              {receipt.allocationLabels?.[allocation.itemId] ?? 'reference restricted'} ·{' '}
              {doc.currency} {exact(allocation.amount)}
            </p>
          ))}
          {mode === 'journal' &&
            doc.journalId &&
            caps.permissions.includes('accounting.ledger.read') && (
              <p>
                Posted journal ·{' '}
                <WorkspaceLink href={base + '/posted/' + doc.journalId}>
                  {doc.journalId}
                </WorkspaceLink>
              </p>
            )}
          {saleItem && (
            <p className="receipt-print-due">
              Outstanding · {doc.currency} {exact(saleItem.remaining)}
            </p>
          )}
          <BrandEnd />
        </section>
      )
    );
  };
  const refundLink = canRefund && doc.status === 'posted' && (
    <Button asChild variant="outline" className="receipt-refund-link">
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
      {pendingService && (
        <Button asChild variant="outline">
          <WorkspaceLink href={base + '/approvals/' + pendingService.id}>
            View {pendingService.kind === 'reissue' ? 'reissue' : 'ancillary'} approval
          </WorkspaceLink>
        </Button>
      )}
      {canSubmitService && (
        <>
          <Button
            variant="outline"
            disabled={disabled('post-change')}
            aria-expanded={service === 'ancillary'}
            onClick={() => {
              setNotice('');
              setService('ancillary');
            }}
          >
            <BaggageClaim size={15} /> Ancillary
          </Button>
          <Button
            variant="outline"
            disabled={disabled('post-change')}
            aria-expanded={service === 'reissue'}
            onClick={() => {
              setNotice('');
              setService('reissue');
            }}
          >
            <Repeat2 size={15} /> Reissue
          </Button>
        </>
      )}
      {!compact && (
        <Button
          variant="outline"
          onClick={() => {
            void detail.refetch();
            if (credits.isEnabled) void credits.refetch();
          }}
        >
          <RefreshCw size={15} /> Refresh
        </Button>
      )}
      {compact && refundLink}
      {(doc.kind === 'sale' || doc.status === 'posted') && (
        <>
          {saleReceipt && needsPrivacy && !detail.isFetching && (
            <label className="actions receipt-private-numbers">
              <input
                type="checkbox"
                checked={!hideNumbers}
                onChange={(e) => {
                  setPrintedVersion(e.target.checked ? copyKey : undefined);
                }}
              />
              Print PNR & ticket numbers
            </label>
          )}
          {doc.status === 'posted' && (
            <EmailAction
              kind={doc.kind === 'sale' ? 'receipt' : 'voucher'}
              voucherKind={doc.kind}
              document={doc.id}
              {...(draft.kind === 'sale' && draft.bookingType === 'GROUP'
                ? {
                    copies: ['summary'] as ['summary'],
                    party: doc.customerId ?? undefined,
                    subject: (
                      'Group receipt · ' +
                      (doc.documentNumber ?? '') +
                      ' · ' +
                      (draft.groupName ?? doc.customer)
                    )
                      .replace(/[\r\n]+/g, ' ')
                      .slice(0, 180),
                    body:
                      'Hello,\n\nPlease find the attached documents for receipt ' +
                      (doc.documentNumber ?? '') +
                      '.\n\nKind regards,\n' +
                      company.legalName,
                  }
                : {})}
            />
          )}
          {saleReceipt ? (
            <ReceiptPrintActions
              group={draft.bookingType === 'GROUP'}
              key={copyKey}
              renderCopy={receiptCopy}
              secondary={canCollect}
              allowJournal={Boolean(
                doc.journalId && caps.permissions.includes('accounting.ledger.read'),
              )}
            />
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                if (doc.kind === 'receipt') setVoucherCopy('customer');
                else print();
              }}
            >
              <Printer size={15} /> {doc.kind === 'receipt' ? 'Print customer copy' : 'Print'}
            </Button>
          )}
        </>
      )}
      {compact && (
        <Button
          variant="outline"
          title="Refresh receipt"
          aria-label="Refresh"
          onClick={() => {
            void detail.refetch();
            if (credits.isEnabled) void credits.refetch();
            if (refunds.isEnabled) void refunds.refetch();
          }}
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
          Receive payment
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
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {[
            ...activity.map((entry) => ({ time: entry.occurredAt, entry })),
            ...creditHistory.map((row) => ({ time: row.event.recordedAt ?? row.event.day, row })),
          ]
            .sort((a, b) => (Date.parse(a.time) - Date.parse(b.time)) * (compact ? -1 : 1))
            .map((item, index) => {
              if ('row' in item) {
                const { event: e, amount } = item.row;
                return (
                  <tr key={e.id} className="credit-movement">
                    <td>
                      {e.recordedAt ? eventTime(e.recordedAt, timezone) : accountingDay(e.day)}
                    </td>
                    <td>
                      {movementLabel(e)} · {exact(amount)}
                    </td>
                    <td>{e.staff}</td>
                    <td>
                      {e.reason}{' '}
                      {e.journalId && caps.permissions.includes('accounting.ledger.read') && (
                        <WorkspaceLink className="text-link" href={base + '/posted/' + e.journalId}>
                          {payoutNumber(e) ?? e.journal}
                        </WorkspaceLink>
                      )}
                    </td>
                  </tr>
                );
              }
              const entry = item.entry;
              return (
                <tr key={index}>
                  <td>{eventTime(entry.occurredAt, timezone)}</td>
                  <td>
                    <Status value={entry.action} />
                  </td>
                  <td>{entry.actorName ?? entry.editor ?? actor(entry.actorId)}</td>
                  <td className="receipt-reason">
                    {compact && entry.change ? (
                      <ReceiptChange change={entry.change} />
                    ) : (
                      (entry.reason ?? '—')
                    )}
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
  const journalPrint = doc.status === 'posted' &&
    doc.kind === 'receipt' &&
    doc.journalId &&
    caps.permissions.includes('accounting.ledger.read') && (
      <Button
        variant="outline"
        onClick={() => {
          setVoucherCopy('journal');
        }}
      >
        <Printer size={15} /> Print with journal reference
      </Button>
    );
  return (
    <PrintProfile.Provider value={brandProfile.data}>
      <div
        className={
          'stack ticket-document' +
          (saleReceipt ? ' receipt-detail-page' : '') +
          (compact ? ' receipt-compact' : '')
        }
      >
        {ticketPrintCopy}
        {voucherCopy && doc.kind === 'receipt' && (voucherCopy === 'customer' || journalPrint) && (
          <ReceiptPreview
            title={transactionLabel('receipt')}
            close={() => {
              setVoucherCopy(undefined);
            }}
          >
            {receiptCopy(voucherCopy)}
          </ReceiptPreview>
        )}
        {receiptCopy(
          draft.kind === 'sale' && draft.bookingType === 'GROUP' ? 'summary' : 'customer',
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
          <ReceiptHeading>
            <span className="receipt-detail-icon" aria-hidden="true">
              <ReceiptText size={25} />
            </span>
            <div className="receipt-detail-heading-copy">
              <div className="receipt-detail-title">
                <h1>{doc.documentNumber ?? 'Ticket Sale'}</h1>
                <TransactionBadge kind={doc.kind} />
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
                      {saleItem.remaining.startsWith('-')
                        ? 'Customer credit'
                        : !/[1-9]/.test(saleItem.remaining)
                          ? totalMoney([correction.collected]) === totalMoney([saleTotal])
                            ? 'Fully paid'
                            : 'Settled'
                          : /[1-9]/.test(correction.collected)
                            ? 'Partially paid'
                            : 'Unpaid'}
                    </span>
                  )}
                {positive(impact?.available) && (
                  <span className="status fully-paid">Credit available</span>
                )}
              </div>
              <p>
                {doc.customer} · {doc.currency} · Travel date{' '}
                {accountingDay(latestFlight?.travelDate ?? draft.travelDate)}
              </p>
            </div>
            <div className="actions">{documentActions}</div>
          </ReceiptHeading>
        ) : (
          <PageHeading
            title={doc.documentNumber ?? transactionLabel(doc.kind)}
            subtitle={
              doc.customer + ' · ' + doc.currency + ' · ' + accountingDay(doc.accountingDate)
            }
            actions={
              <>
                <TransactionBadge kind={doc.kind} />
                <Status value={documentStatus} />
                {documentActions}
                {journalPrint}
              </>
            }
          />
        )}
        <TicketFeedback command={command} />
        {creditVoucher(false)}
        {credits.isError && (
          <Notice title="Credit activity unavailable · refresh before reconciling" tone="warning" />
        )}
        {savedVoucher && (
          <Notice title="Payment saved · check posting status">
            <WorkspaceLink className="text-link" href={ticketingHref(base, savedVoucher)}>
              Review Receive Voucher
            </WorkspaceLink>
          </Notice>
        )}
        {notice && <Notice title={notice} />}
        {service && canSubmitService && (
          <ReceiptServiceForm
            key={doc.id + service + String(doc.version)}
            kind={service}
            sale={draft}
            detail={detail.data}
            disabled={disabled('post-change')}
            close={() => {
              setService(undefined);
            }}
            post={async (change) => {
              if (!aal2) {
                setShowMfa(true);
                return;
              }
              const result = await command.run(
                'post-change',
                ticketPath + '/documents/' + doc.id,
                { postChange: true, expectedVersion: doc.version, change },
                'PATCH',
              );
              if (result) {
                setService(undefined);
                setNotice(
                  'approvalRequestId' in result
                    ? transactionLabel(change.kind) +
                        ' sent to Approvals. The receipt will update after final approval.'
                    : transactionLabel(change.kind) +
                        ' posted to ' +
                        (doc.documentNumber ?? 'receipt'),
                );
                await detail.refetch();
              }
            }}
          />
        )}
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
                    Open linked Receive Voucher
                  </WorkspaceLink>
                ) : plan.hasActiveVoucher ? (
                  'A linked collection is already in progress.'
                ) : doc.status !== 'posted' ? (
                  'Sale pending accounting. Payment has not posted.'
                ) : usablePlan ? (
                  doc.outstanding === doc.amount ? (
                    'Payment has not posted. Review the Receive Voucher.'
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
          <>
            {credits.isError && (
              <Notice
                tone="warning"
                title="Credit details unavailable. Showing ticket allocations only."
              />
            )}
            <ReceiptOverview base={base} detail={detail.data} sale={draft} impact={impact} />
          </>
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
                      : voucherTrace
                        ? 'Applied to receipts'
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
                <dd className="mono">{actor(doc.preparedBy)}</dd>
              </div>
              <div className="summary-cell">
                <dt>Independent approver</dt>
                <dd className="mono">{actor(doc.approvedBy)}</dd>
              </div>
              <div className="summary-cell">
                <dt>Nominated executor</dt>
                <dd className="mono">{actor(doc.executorId)}</dd>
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
                      <th className="receipt-actions-column" scope="col">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.lines.map((l, index) => (
                      <tr key={index}>
                        <td>
                          {l.passenger}
                          {draft.extraBookings && (
                            <small className="ticket-booking-tag">
                              Booking {(l.bookingIndex ?? 0) + 1} ·{' '}
                              {bookingFor(draft, l).purchaseSource} · {bookingFor(draft, l).route} ·{' '}
                              {bookingFor(draft, l).pnr} ·{' '}
                              {accountingDay(bookingFor(draft, l).travelDate)}
                            </small>
                          )}
                          {currentFlight(receipt, l.ticketNumber) && (
                            <div>
                              Reissued ·{' '}
                              {accountingDay(
                                currentFlight(receipt, l.ticketNumber)?.travelDate ??
                                  bookingFor(draft, l).travelDate,
                              )}{' '}
                              · {currentFlight(receipt, l.ticketNumber)?.pnr}
                            </div>
                          )}
                        </td>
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
                        <td className="receipt-actions-column">
                          <Button
                            type="button"
                            variant="outline"
                            className="receipt-row-print"
                            title={'Print ticket ' + String(index + 1)}
                            aria-haspopup={compact ? 'dialog' : undefined}
                            aria-label={'Print ticket ' + String(index + 1)}
                            onClick={() => {
                              printTicket({
                                ticket: {
                                  ...l,
                                  ticketNumber: hideNumbers ? '' : l.ticketNumber,
                                  ancillaries: [
                                    ...(l.ancillaries ?? []),
                                    ...(correction?.changes ?? [])
                                      .flatMap(({ service: s }) =>
                                        s?.lineIndex === index
                                          ? [
                                              {
                                                service:
                                                  s.kind === 'reissue' ? 'Reissue' : s.service,
                                                details: accountingDay(s.changeDate),
                                                sell: subtractFinancialDecimals(
                                                  s.sellDelta,
                                                  s.agencyFee,
                                                ).toFixed(4),
                                                agencyFee: s.agencyFee,
                                              },
                                            ]
                                          : [],
                                      )
                                      .reverse(),
                                  ],
                                },
                                companyName: company.legalName,
                                status: doc.status,
                                documentNumber: doc.documentNumber,
                                route: bookingFor(draft, l).route ?? bookingFor(draft, l).sector,
                                travelDate:
                                  currentFlight(receipt, l.ticketNumber)?.travelDate ??
                                  bookingFor(draft, l).travelDate,
                                pnr: hideNumbers
                                  ? ''
                                  : (currentFlight(receipt, l.ticketNumber)?.pnr ??
                                    bookingFor(draft, l).pnr),
                                currency: doc.currency,
                              });
                            }}
                          >
                            <Printer size={15} aria-hidden="true" />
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
              doc.kind === 'supplier_payment'
                ? 'Supplier payment allocations'
                : voucherTrace
                  ? 'Collection evidence · applied portion'
                  : 'Collection evidence'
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
            <ReceiptServices detail={receipt} hideNumbers={hideNumbers} />
            {refunds.isError && <Notice title="Refund history unavailable" tone="error" />}
            <RefundActivity rows={refundRows} base={base} />
            <ReceiptPayments
              base={base}
              detail={receipt}
              impact={impact}
              edit={
                editPosted && correction.financialCorrections
                  ? (voucherId) => {
                      setFocusVoucher(voucherId);
                      setEditing(true);
                    }
                  : undefined
              }
            />
            <ReceiptCheck detail={receipt} refunds={refundRows} />
            <div className="receipt-secondary-actions">
              <TicketChangeDrafts key={doc.id} saleId={doc.id} sale={draft} />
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
                {mayPost &&
                  owns &&
                  draftAccess &&
                  doc.status === 'draft' &&
                  !awaitingSettlement &&
                  (draft.kind === 'supplier_correction' &&
                  (detail.data.postingMode ?? inbox?.mode) === 'standard' ? (
                    !canDirectTicket(caps.permissions, 'supplier_correction') ? (
                      <small>Draft only</small>
                    ) : (
                      <OwnerPost
                        key={doc.id + '/' + String(doc.version)}
                        kind="supplier_correction"
                        reference={draft.evidenceReference}
                        currency={doc.currency}
                        amount={saleTotal}
                        effects={[['Supplier payable restored', saleTotal]]}
                        reason={draft.reason}
                        disabled={disabled('submit')}
                        confirm={(ownerConfirmation) => send('submit', { ownerConfirmation })}
                      />
                    )
                  ) : (
                    <Button disabled={disabled('submit')} onClick={() => void send('submit')}>
                      {doc.kind === 'supplier_correction' &&
                      (detail.data.postingMode ?? inbox?.mode) === 'custom'
                        ? 'Submit · may post immediately'
                        : recordedReceipt
                          ? 'Send for accounting review'
                          : 'Submit for approval'}
                    </Button>
                  ))}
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
                <Clock3 size={16} /> Action History · {activity.length + creditHistory.length}
              </summary>
              {historyTable}
              {correction?.changes
                .filter((change) => !activity.some((entry) => entry.change === change))
                .map((change) => (
                  <div className="receipt-unmatched" key={change.version}>
                    {eventTime(change.time, timezone)} · {change.editor}
                    <ReceiptChange change={change} />
                  </div>
                ))}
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
        {voucher && canCollect && saleItem && (
          <TicketEditor
            base={base}
            kind="receipt"
            customerId={doc.customerId ?? undefined}
            itemId={saleItem.id}
            collection={{
              previousPayments: correction?.payments ?? [],
              number: doc.documentNumber ?? 'Receipt',
              customer: doc.customer,
              due: saleItem.remaining,
              complete: (voucherId, tender) => {
                setVoucher(false);
                setSavedVoucher(voucherId);
                void detail.refetch().then((fresh) => {
                  if (fresh.error) return;
                  const payment = fresh.data?.paymentHistory?.find((p) => p.id === voucherId);
                  if (payment) {
                    setSavedVoucher(undefined);
                    if (tender) {
                      setNotice(
                        'Payment posted · ' +
                          payment.reference +
                          ' · ' +
                          doc.currency +
                          ' ' +
                          exact(tender.received) +
                          ' received · ' +
                          exact(payment.amount) +
                          ' applied · ' +
                          exact(tender.extra) +
                          ' added to credit',
                      );
                      return;
                    }
                    setNotice(
                      'Payment posted · ' +
                        payment.reference +
                        ' · ' +
                        doc.currency +
                        ' ' +
                        exact(payment.amount),
                    );
                  }
                });
              },
            }}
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
    </PrintProfile.Provider>
  );
}
