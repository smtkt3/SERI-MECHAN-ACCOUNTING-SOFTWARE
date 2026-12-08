'use client';

import { ReadableChoice } from '@/shared/readable-choice';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type SubmitEvent,
  type ReactNode,
} from 'react';
import {
  ArrowDownToLine,
  Building2,
  CalendarDays,
  CircleCheck,
  ClipboardPaste,
  History,
  List,
  Plus,
  ReceiptText,
  Route,
  Save,
  Tag,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  collectionPlanSchema,
  recordedSaleDraftSchema,
  recordedWalkInSaleDraftSchema,
  IsoDateStringSchema,
  type ExchangeRateDto,
  type OffsetPaginatedResult,
  type CollectionPlan,
  type CollectionSource,
  ticketDraftSchema,
  saleCustomerPhoneSchema,
  ticketSaleDraftSchema,
  walkInSaleDraftSchema,
  type FinancialYearDto,
  type TicketLookups,
  type TicketMasterEntry,
  type TicketSaleDraft,
  type TicketReceiptDraft,
} from '@erp/contracts';
import {
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, exact, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, totalMoney, useRoutineDirectory, useTicketCommand } from './ticketing-data';
import { ReceiptVoucherFields, TenderRows } from './receipt-voucher-fields';
import { PasteTickets } from './paste-tickets';
import { SaleTicketRow, hasPassengerName } from './sale-ticket-row';
import { useSaleTicketPrint } from './sale-ticket-print';
import { SaleEntryRail } from './sale-entry-rail';
import { SaleSettlementDialog } from './sale-settlement-dialog';
import { receiptBdtPrice, sumReceiptBdtPrices } from './receipt-bdt';
import { input } from './entry-field';
import { useRouter } from 'next/navigation';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import './entry.css';

type TicketDraft = TicketSaleDraft | TicketReceiptDraft;
type SaleLine = TicketSaleDraft['lines'][number];
type Payment = TicketReceiptDraft['payments'][number];
interface EditorProps {
  base: string;
  kind: 'sale' | 'receipt';
  initial?: TicketDraft;
  savedPlan?: CollectionPlan;
  planRevision?: number;
  expectedOutstanding?: string;
  documentId?: string;
  documentNumber?: string;
  version?: number;
  customerId?: string;
  itemId?: string;
  onClose?: () => void;
  onSaved?: () => void;
  sabreObservationId?: string;
  iurFileId?: string;
}

const line = (): SaleLine => ({
  passenger: '',
  category: 'adult',
  issuer: '',
  carrier: '',
  ticketNumber: '',
  sell: '',
  cost: '',
  supplierTax: '',
});
const payment = (currency: string, date: string): Payment => ({
  method: 'cash',
  accountId: '',
  currency,
  valueDate: date,
  amount: '',
});

function options(
  values: { id: string; name: string; code: string }[],
  placeholder: string,
): ReactNode {
  return (
    <>
      <option value="">{placeholder}</option>
      {values.map((value) => (
        <option key={value.id} value={value.id}>
          {value.code} · {value.name}
        </option>
      ))}
    </>
  );
}
function ticketStockIssuer(
  ticketNumber: string,
  carrier: string,
  carriers: TicketMasterEntry[] | undefined,
) {
  const digits = ticketNumber.trim();
  if (!/^\d{8,18}$/.test(digits)) return '';
  const stockPrefix = /^(\d{3})\d{10}$/.exec(digits)?.[1];
  const carrierName = carriers?.find((entry) => entry.code === carrier)?.name.trim();
  return stockPrefix ?? (carrierName && /^\d{3}$/.test(carrierName) ? carrierName : carrier);
}

const saleReceiptDetailsSchema = ticketSaleDraftSchema.omit({
  supplierId: true,
  settlementReference: true,
});
const walkInReceiptDetailsSchema = walkInSaleDraftSchema.omit({
  supplierId: true,
  settlementReference: true,
});
const savedSourceOption = 'saved-source';

function parseSaleDetails(
  { supplierId, settlementReference, customerId, ...sale }: TicketSaleDraft,
  receiptOnly: boolean,
  createWalkInCustomer: boolean,
  recordingReceipt: boolean,
) {
  if (recordingReceipt) {
    return createWalkInCustomer
      ? recordedWalkInSaleDraftSchema.safeParse(sale)
      : recordedSaleDraftSchema.safeParse({ ...sale, customerId });
  }
  const details = {
    ...sale,
    ...(createWalkInCustomer ? {} : { customerId }),
    ...(!receiptOnly && {
      supplierId: supplierId === '' ? undefined : supplierId,
      settlementReference,
    }),
  };
  if (createWalkInCustomer)
    return receiptOnly
      ? walkInReceiptDetailsSchema.safeParse(details)
      : walkInSaleDraftSchema.safeParse(details);
  return receiptOnly ? saleReceiptDetailsSchema.safeParse(details) : ticketDraftSchema.safeParse(details);
}

function changeRow<T>(values: T[], index: number, changes: Partial<T>) {
  return values.map((value, position) => (position === index ? { ...value, ...changes } : value));
}

export function TicketEditor({
  base,
  kind,
  initial,
  savedPlan: initialPlan,
  planRevision: initialRevision,
  expectedOutstanding: initialOutstanding,
  documentId,
  documentNumber,
  version,
  customerId,
  itemId,
  onClose,
  onSaved,
  sabreObservationId,
  iurFileId,
}: EditorProps) {
  const router = useRouter();
  const { company, timezone, dirty, caps, generation, profile, refreshAfterChange } = useCompany();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  const [selectedPlan, setSelectedPlan] = useState<CollectionSource>();
  const savedPlan = selectedPlan?.plan ?? initialPlan;
  const planRevision = selectedPlan?.revision ?? initialRevision;
  const expectedOutstanding = selectedPlan?.outstanding ?? initialOutstanding;
  const planItem = selectedPlan?.id ?? itemId;
  const today = localDay(timezone);
  const currency = company.baseCurrency;
  const [draft, setDraft] = useState<TicketDraft>(
    () =>
      initial ??
      (kind === 'sale'
        ? {
            kind,
            settlement: 'supplier_credit',
            customerId: '',
            supplierId: '',
            currency,
            accountingDate: today,
            businessDate: today,
            travelDate: today,
            pnr: '',
            sector: '',
            purchaseSource: '',
            settlementReference: '',
            lines: [line()],
          }
        : {
            kind,
            customerId: customerId ?? '',
            currency,
            accountingDate: today,
            businessDate: today,
            payer: savedPlan?.payer,
            payments: savedPlan?.payments ?? [payment(currency, today)],
            allocations: [
              {
                itemId: itemId ?? '',
                amount: savedPlan ? totalMoney(savedPlan.payments.map((p) => p.amount)) : '',
              },
            ],
          }),
  );
  const [plan, setPlan] = useState<CollectionPlan>(savedPlan ?? { payments: [] });
  const [planCustomer, setPlanCustomer] = useState(draft.customerId);
  const planned = totalMoney(plan.payments.map((p) => p.amount));
  function updatePlan(next: CollectionPlan) {
    if (!plan.payments.length) setPlanCustomer(draft.customerId);
    setPlan(next);
    setFormChecked(false);
    setValidation([]);
    dirty(true);
  }
  const [search, setSearch] = useState('');
  const customerQuery = useDebouncedValue(search.trim());
  const lookups = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    customerQuery ? { search: customerQuery } : {},
    kind === 'sale' && caps.permissions.includes('travel.master.read'),
  );
  const all = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    {},
    kind === 'sale' && caps.permissions.includes('travel.master.read'),
  );
  const planAccountIds = [...new Set(plan.payments.map((row) => row.accountId).filter(Boolean))];
  const collectionAccount =
    planAccountIds.length > 1
      ? String(planAccountIds.length) + ' receiving accounts'
      : all.data?.accounts.find((account) => account.id === planAccountIds[0])?.name;
  const showMasters = kind === 'sale' && caps.permissions.includes('travel.master.read');
  const routineDraft = useRoutineDirectory(showMasters && caps.permissions.includes('travel.master.manage') && caps.permissions.includes('travel.ticketing.draft'));
  const sources = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'source' },
    showMasters,
  );
  const routes = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'route' },
    showMasters,
  );
  const carriers = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'carrier' },
    showMasters,
  );
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'sector' },
    showMasters && Boolean(draft.kind === 'sale' && draft.routeId),
  );
  const mayReadBdtRate = caps.permissions.includes('accounting.currency.read');
  const baseToBdtRates = useCompanyQuery<OffsetPaginatedResult<ExchangeRateDto>>(
    'accounting/exchange-rates',
    {
      sourceCurrencyCode: currency,
      targetCurrencyCode: 'BDT',
      status: 'approved',
      rateType: 'spot',
      toDate: draft.accountingDate,
      limit: '1',
    },
    kind === 'sale' &&
      currency !== 'BDT' &&
      mayReadBdtRate &&
      IsoDateStringSchema.safeParse(draft.accountingDate).success,
  );
  const configuredBdtRate = baseToBdtRates.data?.items[0];
  const baseToBdtRate = currency === 'BDT' ? '1' : configuredBdtRate?.rate;
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    kind === 'sale' && caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find(
    (item) => draft.accountingDate >= item.startDate && draft.accountingDate <= item.endDate,
  );
  const [validation, setValidation] = useState<string[]>([]);
  const [formChecked, setFormChecked] = useState(false);
  const [settlementOpen, setSettlementOpen] = useState(false);
  const { printTicket, ticketPrintCopy } = useSaleTicketPrint();
  const [defaultCarrier, setDefaultCarrier] = useState<string>();
  const paymentPlan = useRef<HTMLDetailsElement>(null);
  const [paymentPlanOpen, setPaymentPlanOpen] = useState(Boolean(savedPlan?.payments.length));
  const canPlanCollection =
    kind === 'sale' &&
    caps.permissions.includes('travel.ticketing.collect') &&
    !iurFileId &&
    !sabreObservationId;
  const touchTickets = useCallback(() => {
    setFormChecked(false);
    setValidation([]);
    dirty(true);
  }, [dirty]);
  const changeTicket = useCallback(
    (index: number, patch: Partial<SaleLine>) => {
      setDraft((current) => {
        if (current.kind !== 'sale') return current;
        const ticket = current.lines[index];
        if (!ticket) return current;
        const previousStockIssuer = ticketStockIssuer(ticket.ticketNumber, ticket.carrier, carriers.data);
        const inferredIssuer =
          patch.ticketNumber !== undefined && (!ticket.issuer || ticket.issuer === previousStockIssuer)
            ? { issuer: ticketStockIssuer(patch.ticketNumber, ticket.carrier, carriers.data) }
            : {};
        return {
          ...current,
          lines: changeRow(current.lines, index, { ...inferredIssuer, ...patch }),
        };
      });
      touchTickets();
    },
    [carriers.data, touchTickets],
  );
  const command = useTicketCommand(
    documentId ??
      (iurFileId ? 'iur-' + iurFileId : undefined) ??
      (sabreObservationId ? 'sabre-' + sabreObservationId : 'new-' + kind + (itemId ?? '')),
  );
  const customer =
    (lookups.data?.customers ?? []).find((p) => p.id === draft.customerId) ??
    all.data?.customers.find((p) => p.id === draft.customerId);
  const availableCredit = customer?.availableCredit;
  const captureCustomerPhone = showMasters && !sabreObservationId && !iurFileId;
  const customerRecordPhone = saleCustomerPhoneSchema.safeParse(customer?.phone).data;
  const [walkInMode, setWalkIn] = useState<boolean>();
  const walkIn = walkInMode ?? customer?.kind === 'direct';
  const recordingReceipt = kind === 'sale' && !documentId && !sabreObservationId && !iurFileId;
  const canCreateWalkIn = recordingReceipt && caps.permissions.includes('travel.master.manage');
  const customers =
    lookups.data?.customers.filter((p) => p.active && p.kind === (walkIn ? 'direct' : 'agent')) ??
    [];
  const selectedCustomers =
    customer && !customers.some((p) => p.id === customer.id) ? [customer, ...customers] : customers;
  const sourceOptions = sources.data ?? [];
  const savedSourceName =
    initial?.kind === 'sale' && !initial.sourceId ? initial.purchaseSource : undefined;
  const routeOptions = routes.data ?? [];
  const historicSource =
    draft.kind === 'sale' &&
    draft.sourceId &&
    !sourceOptions.some((entry) => entry.id === draft.sourceId)
      ? { id: draft.sourceId, code: 'Saved', name: draft.purchaseSource }
      : undefined;
  const historicRoute =
    draft.kind === 'sale' &&
    draft.routeId &&
    !routeOptions.some((entry) => entry.id === draft.routeId)
      ? { id: draft.routeId, code: 'Saved', name: draft.route ?? draft.sector }
      : undefined;
  const selectedRoute =
    draft.kind === 'sale' ? routeOptions.find((route) => route.id === draft.routeId) : undefined;
  const routeCarrier = carriers.data?.find(
    (entry) => entry.id === selectedRoute?.details?.carrierId,
  )?.code;
  const flightType = sectors.data?.find((entry) => entry.id === selectedRoute?.details?.sectorId)
    ?.details?.flightType;
  const activeCarrier = defaultCarrier ?? routeCarrier ?? '';
  const removeTicket = useCallback(
    (index: number) => {
      setDraft((current) => {
        if (current.kind !== 'sale') return current;
        const remaining = current.lines.filter((_, position) => position !== index);
        return {
          ...current,
          lines: remaining.length ? remaining : [{ ...line(), carrier: activeCarrier }],
        };
      });
      touchTickets();
    },
    [activeCarrier, touchTickets],
  );
  const allowed =
    draft.kind === 'sale'
      ? caps.permissions.includes('travel.ticketing.draft') &&
        caps.permissions.includes('travel.ticketing.cost')
      : caps.permissions.includes('travel.ticketing.collect');
  const pastePanelId = useId();
  const pasteTrigger = useRef<HTMLButtonElement>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (onClose) modal.current?.showModal();
  }, [onClose]);
  function openPaymentPlan() {
    const section = paymentPlan.current;
    if (!section) return;
    section.open = true;
    setPaymentPlanOpen(true);
    section.querySelector('summary')?.focus();
  }
  function applyCarrier(sale: TicketSaleDraft, carrier: string) {
    setDefaultCarrier(carrier);
    set({
      ...sale,
      lines: carrier
        ? sale.lines.map((row) =>
            !row.carrier || row.carrier === activeCarrier
              ? {
                  ...row,
                  carrier,
                  issuer:
                    !row.issuer || row.issuer === ticketStockIssuer(row.ticketNumber, row.carrier, carriers.data)
                      ? ticketStockIssuer(row.ticketNumber, carrier, carriers.data)
                      : row.issuer,
                }
              : row,
          )
        : sale.lines,
    });
  }
  function set(next: TicketDraft) {
    if (
      selectedPlan &&
      (next.customerId !== selectedPlan.customerId ||
        next.kind !== 'receipt' ||
        next.allocations.length !== 1 ||
        next.allocations[0]?.itemId !== selectedPlan.id)
    )
      setSelectedPlan(undefined);
    setDraft(next);
    setFormChecked(false);
    setValidation([]);
    dirty(true);
  }
  function go(id: string) {
    dirty(false);
    if (kind === 'sale') {
      try {
        sessionStorage.setItem(['last-sale', profile.id, generation, base].join(':'), id);
      } catch {
        /* Browser storage is optional. */
      }
    }
    if (onSaved && documentId === id) onSaved();
    else router.push(base + '/ticketing/' + id);
  }
  function validate(draft: TicketDraft, receiptOnly = false) {
    setValidation([]);
    if (draft.kind === 'sale') {
      draft = {
        ...draft,
        ...(captureCustomerPhone && draft.customerPhone === undefined && customerRecordPhone && {
          customerPhone: customerRecordPhone,
        }),
        issuedByStaff: draft.issuedByStaff ?? (profile.displayName.trim().slice(0, 120) || undefined),
        lines: draft.lines.map((row) => {
          const carrier = row.carrier || activeCarrier;
          return {
            ...row,
            carrier,
            issuer: row.issuer || ticketStockIssuer(row.ticketNumber, carrier, carriers.data),
            supplierTax: row.supplierTax || '0',
          };
        }),
      };
    }
    if (draft.kind === 'sale' && all.data?.branches?.length && !draft.branchId) {
      setValidation(['Select the issuing branch.']);
      return undefined;
    }
    if (!recordingReceipt && !receiptOnly && draft.kind === 'sale' && !draft.supplierId && !routineDraft) {
      setValidation(['Select a supplier.']);
      return undefined;
    }
    const createWalkInCustomer = walkIn && !draft.customerId && canCreateWalkIn;
    if (draft.kind === 'sale' && !draft.customerId && !createWalkInCustomer) {
      setValidation([walkIn ? 'Select a direct customer.' : 'Select an agent.']);
      return undefined;
    }
    const parsed = draft.kind === 'sale'
      ? parseSaleDetails(draft, receiptOnly, createWalkInCustomer, recordingReceipt)
      : ticketDraftSchema.safeParse(draft);
    if (!parsed.success) {
      setValidation(
        parsed.error.issues.map((issue) => {
          const [field, row, name] = issue.path;
          if (field === 'customerPhone') return 'Enter a customer phone number with 7 to 15 digits.';
          if (field === 'purchaseSource') {
            return sources.isSuccess && sourceOptions.length === 0
              ? 'Add a source in Master Entry → Sources Info, then select it.'
              : 'Select a source.';
          }
          if (field === 'lines' && typeof row === 'number') {
            const ticket = 'Ticket ' + String(row + 1) + ' — ';
            if (name === 'carrier' || name === 'issuer')
              return ticket + 'Select the carrier in Receipt Details.';
            if (name === 'ticketNumber') return ticket + 'Enter a ticket number with 8 to 18 digits.';
            return ticket + String(name) + ': ' + issue.message;
          }
          return issue.path.join(' / ') + ': ' + issue.message;
        }),
      );
      return undefined;
    }
    if (parsed.data.kind === 'receipt') {
      const allocated = totalMoney(parsed.data.allocations.map((row) => row.amount));
      const received = totalMoney(parsed.data.payments.map((row) => row.amount));
      if (allocated !== received) {
        setValidation(['Allocate the full received amount to open receipts.']);
        return undefined;
      }
      if (
        new Set(parsed.data.allocations.map((row) => row.itemId)).size !==
        parsed.data.allocations.length
      ) {
        setValidation(['Use each open receipt only once in the allocation.']);
        return undefined;
      }
    }
    if (parsed.data.kind === 'sale') {
      if (plan.payments.length || plan.payer) {
        const result = collectionPlanSchema.safeParse(plan);
        if (
          !result.success ||
          planCustomer !== draft.customerId ||
          plan.payments.some(
            (p) =>
              (p.method === 'bank' && !p.reference?.trim()) || p.valueDate > draft.accountingDate,
          )
        ) {
          if (canPlanCollection) openPaymentPlan();
          setValidation(
            result.success
              ? ['Review the billed customer, payment dates and bank references.']
              : result.error.issues.map((i) => i.path.join(' · ') + ' — ' + i.message),
          );
          return undefined;
        }
        if (
          parseFinancialDecimal(planned).greaterThan(
            totalMoney(parsed.data.lines.map((p) => p.sell)),
          )
        ) {
          setValidation(['The intended collection exceeds this sale.']);
          return undefined;
        }
      }
      const seen = new Set<string>();
      const failures: string[] = [];
      for (const [index, row] of parsed.data.lines.entries()) {
        const key = row.issuer + ':' + row.ticketNumber;
        const label = 'Ticket ' + String(index + 1) + ' — ';
        if (!iurFileId && !sabreObservationId && !hasPassengerName(row.passenger))
          failures.push(label + 'Enter the passenger name.');
        if (seen.has(key)) failures.push(label + 'This issuer and ticket number are repeated.');
        seen.add(key);
        if (parseFinancialDecimal(row.supplierTax).greaterThan(row.cost))
          failures.push(label + 'Supplier tax must fit within the supplier cost.');
      }
      if (failures.length) {
        setValidation(failures);
        return undefined;
      }
    }
    return parsed.data;
  }
  const saveDraft = async (draft: TicketDraft) => {
    const checked = validate(draft);
    if (!checked) return;
    const createWalkInCustomer = checked.kind === 'sale' && !('customerId' in checked);
    const result = await command.run(
      documentId ? 'revise' : 'create',
      iurFileId
        ? ticketPath + '/iur/' + iurFileId + '/draft'
        : sabreObservationId
          ? ticketPath + '/sabre/' + sabreObservationId + '/draft'
          : ticketPath + '/documents' + (documentId ? '/' + documentId : ''),
      {
        draft: checked,
        ...(createWalkInCustomer && { createWalkInCustomer: true }),
        ...(recordingReceipt && { recordReceipt: true }),
        ...(kind === 'sale' && plan.payments.length && { collectionPlan: plan }),
        ...(kind === 'receipt' &&
          planRevision &&
          planItem && {
            planSource: { saleId: planItem, revision: planRevision, expectedOutstanding },
          }),
        ...(iurFileId && { originalIssueConfirmed: true }),
        ...(documentId && { expectedVersion: version }),
      },
      documentId ? 'PATCH' : 'POST',
    );
    if (result) {
      if (createWalkInCustomer) await refreshAfterChange(ticketPath + '/parties');
      go(result.id);
    }
  };
  function submitReceipt(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.kind === 'receipt' || recordingReceipt) {
      void saveDraft(draft);
    } else if (validate(draft, true)) {
      setSettlementOpen(true);
    }
  }
  const sell = totalMoney(
    draft.kind === 'sale'
      ? draft.lines.map((row) => row.sell)
      : draft.payments.map((row) => row.amount),
  );
  const bdtPrices =
    draft.kind === 'sale' && baseToBdtRate
      ? draft.lines.map((row) => receiptBdtPrice(row.sell, baseToBdtRate))
      : [];
  const totalBdt = sumReceiptBdtPrices(bdtPrices);
  const cost = totalMoney(
    draft.kind === 'sale'
      ? draft.lines.map((row) => row.cost)
      : draft.allocations.map((row) => row.amount),
  );
  const difference = formatFixedDecimal(subtractFinancialDecimals(sell, cost), 4);
  const title =
    draft.kind === 'sale' ? (documentId ? 'Edit sale receipt' : 'New Receipt') : 'Receipt Voucher';
  const firstLine = draft.kind === 'sale' ? draft.lines[0] : undefined;
  const replacePlaceholder =
    draft.kind === 'sale' &&
    draft.lines.length === 1 &&
    firstLine &&
    !firstLine.ticketNumber &&
    !firstLine.passenger &&
    !firstLine.issuer &&
    !firstLine.flight &&
    !firstLine.sell &&
    !firstLine.cost &&
    !firstLine.supplierTax;
  const keyField = (name: keyof Omit<TicketDraft, 'kind'>, value: string | undefined) => {
    set({ ...draft, [name]: value });
  };
  const editorActions = (
    <>
      {draft.kind === 'sale' && !recordingReceipt && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setFormChecked(Boolean(validate(draft, true)));
          }}
        >
          <CircleCheck size={16} /> Check details
        </Button>
      )}
      <Button
        type="submit"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        title={(recordingReceipt ? 'Submit' : 'Save draft') + ' (Ctrl+Enter or Cmd+Enter)'}
        disabled={command.working || Boolean(command.pending && !command.pending.absent)}
      >
        <Save size={16} />{' '}
        {recordingReceipt
          ? (command.working ? 'Submitting…' : 'Submit')
          : (command.working ? 'Saving draft…' : 'Save draft')}
      </Button>
    </>
  );
  const content = !allowed ? (
    <Notice title="Access restricted" tone="error">
      This company role cannot prepare the document.
    </Notice>
  ) : (
    <div className={draft.kind === 'sale' ? 'stack ticket-sale-editor' : 'stack'}>
      {ticketPrintCopy}
      <PageHeading
        title={title}
        icon={draft.kind === 'sale' ? <ReceiptText size={23} aria-hidden /> : undefined}
        subtitle={
          (draft.kind === 'sale' ? 'Ticket sale · ' : '') + company.legalName + ' · ' + currency
        }
        actions={
          onClose ? (
            <Button
              variant="outline"
              onClick={() => {
                if (!confirmWorkspaceNavigation()) return;
                dirty(false);
                onClose();
              }}
              aria-label="Close voucher"
            >
              <X size={16} /> Close
            </Button>
          ) : (
            <>
              {draft.kind === 'sale' && !documentId && !sabreObservationId && !iurFileId && (
                <Button asChild variant="outline">
                  <WorkspaceLink href={base + '/ticketing/sabre'}>
                    <ArrowDownToLine size={16} /> Import from Sabre
                  </WorkspaceLink>
                </Button>
              )}
              {draft.kind === 'receipt' && documentId && (
                <Button asChild>
                  <WorkspaceLink href={base + '/ticketing/new-receipt'}>
                    <Plus size={16} /> New Voucher
                  </WorkspaceLink>
                </Button>
              )}
              <Button asChild variant="outline">
                <WorkspaceLink
                  href={
                    base +
                    '/ticketing' +
                    (draft.kind === 'receipt' ? '/receipt-vouchers' : '?return=1')
                  }
                >
                  <List size={16} /> Data List
                </WorkspaceLink>
              </Button>
              {!documentId && (
                <WorkspaceLink
                  className="text-link"
                  href={
                    base +
                    (draft.kind === 'sale'
                      ? '/ticketing?status=draft&preparer=me'
                      : '/ticketing/receipt-vouchers?drafts=me')
                  }
                >
                  {draft.kind === 'sale' && <History size={15} aria-hidden />} Recover saved drafts
                </WorkspaceLink>
              )}
            </>
          )
        }
      />
      <TicketFeedback
        command={command}
        recover={(outcome) => {
          go(outcome.id);
        }}
      />
      {lookups.error && <Failure error={lookups.error} />}
      {(sources.error ?? routes.error ?? carriers.error) && (
        <Failure error={sources.error ?? routes.error ?? carriers.error} />
      )}
      {validation.length > 0 && (
        <Notice title="Check the entered details" tone="error">
          <ul>
            {validation.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
        </Notice>
      )}
      {formChecked && (
        <Notice title="Receipt details checked" tone="success">
          Save the draft to continue to accounting review.
        </Notice>
      )}
      <form
        className={draft.kind === 'sale' ? 'ticket-sale-form' : 'stack receipt-voucher-form'}
        onSubmit={submitReceipt}
        onInvalidCapture={(event) => {
          const disclosure = (event.target as HTMLElement).closest('details');
          if (disclosure) disclosure.open = true;
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.repeat) {
            event.preventDefault();
            const form = event.currentTarget;
            const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
            if (submit && !submit.disabled) form.requestSubmit(submit);
          }
        }}
      >
        {draft.kind === 'sale' ? (
          <>
            <div className="ticket-sale-main">
              <Panel title="Receipt Details" icon={<ReceiptText size={18} aria-hidden />}>
                <div className="receipt-detail-body">
                  <div className="receipt-section-row receipt-section-entry">
                    <section className="receipt-group">
                      <h3><Building2 size={15} aria-hidden /> Branch &amp; Source</h3>
                      <div className="receipt-group-fields receipt-branch-fields">
                        <label>
                          Issuing branch
                          <select
                            value={draft.branchId ?? ''}
                            onChange={(e) => { set({ ...draft, branchId: e.target.value || undefined }); }}
                          >
                            <option value="">Select branch</option>
                            {all.data?.branches?.map((branch) => (
                              <option key={branch.id} value={branch.id}>
                                {branch.code} - {branch.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          <span>
                            Source <span aria-hidden="true">*</span>
                          </span>
                          <ReadableChoice>
                            <select
                              aria-label="Source"
                              value={draft.sourceId ?? (draft.purchaseSource ? savedSourceOption : '')}
                              onChange={(event) => {
                                const sourceId = event.target.value;
                                const selected = sourceOptions.find((entry) => entry.id === sourceId);
                                set({
                                  ...draft,
                                  sourceId: selected?.id,
                                  purchaseSource:
                                    sourceId === savedSourceOption
                                      ? (savedSourceName ?? '')
                                      : (selected?.name ?? ''),
                                });
                              }}
                            >
                              {options(
                                historicSource ? [historicSource, ...sourceOptions] : sourceOptions,
                                'Select source',
                              )}
                              {savedSourceName && (
                                <option value={savedSourceOption}>Saved · {savedSourceName}</option>
                              )}
                            </select>
                          </ReadableChoice>
                        </label>
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3><ReceiptText size={15} aria-hidden /> Receipt</h3>
                      <div className="receipt-group-fields receipt-number-fields">
                        <label>
                          Receipt number
                          <input
                            aria-label="Receipt number"
                            readOnly
                            value={documentNumber ?? (recordingReceipt ? 'On submission' : 'On posting')}
                          />
                        </label>
                        {captureCustomerPhone && (
                          <label>
                            Customer phone
                            <input
                              type="tel"
                              autoComplete="off"
                              maxLength={35}
                              placeholder="+60 12-345 6789"
                              value={
                                draft.customerPhone === undefined
                                  ? customerRecordPhone ?? ''
                                  : draft.customerPhone ?? ''
                              }
                              onChange={(event) => {
                                set({ ...draft, customerPhone: event.target.value.trim() ? event.target.value : null });
                              }}
                            />
                          </label>
                        )}
                        <label>
                          <input
                            type="checkbox"
                            checked={walkIn}
                            disabled={Boolean(iurFileId && initial?.customerId)}
                            onChange={(e) => {
                              const selected = e.target.checked;
                              setWalkIn(selected);
                              setSearch('');
                              if (customer && (customer.kind === 'direct') !== selected) {
                                set({ ...draft, customerId: '', customerPhone: undefined });
                              }
                            }}
                          />
                          Walk-in customer
                        </label>
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3><CalendarDays size={15} aria-hidden /> Dates</h3>
                      <div className="receipt-group-fields receipt-date-fields">
                        {input(
                          'Accounting date',
                          draft.accountingDate,
                          (accountingDate) => {
                            set({
                              ...draft,
                              accountingDate,
                              businessDate:
                                draft.businessDate === draft.accountingDate
                                  ? accountingDate
                                  : draft.businessDate,
                            });
                          },
                          { date: true, caption: 'Entry date' },
                        )}
                        <label>
                          Fiscal year
                          <input
                            aria-label="Fiscal year"
                            readOnly
                            value={year?.code ?? ''}
                            title={
                              year
                                ? accountingDay(year.startDate) + ' \u2013 ' + accountingDay(year.endDate)
                                : undefined
                            }
                            placeholder={years.data ? 'No matching year' : 'From entry date'}
                          />
                        </label>
                        {input(
                          'Travel date',
                          draft.travelDate,
                          (travelDate) => {
                            set({ ...draft, travelDate });
                          },
                          { date: true, caption: 'Travel date *' },
                        )}
                      </div>
                    </section>
                  </div>
                  <div className="receipt-section-row receipt-section-party">
                    <section className="receipt-group">
                      <h3><Users size={15} aria-hidden /> Agent &amp; Balance</h3>
                      <div className="receipt-group-fields receipt-party-fields">
                        <div className="receipt-customer-field">
                          <label>
                            <span>
                              {walkIn ? 'Direct customer' : 'Agent'} <span aria-hidden="true">*</span>
                            </span>
                            <ReadableChoice>
                              <select
                                aria-label="Billed customer"
                                disabled={Boolean(iurFileId && initial?.customerId)}
                                value={draft.customerId}
                                onChange={(event) => {
                                  const party = selectedCustomers.find(
                                    (item) => item.id === event.target.value,
                                  );
                                  setWalkIn(party ? party.kind === 'direct' : walkIn);
                                  set({ ...draft, customerId: event.target.value, customerPhone: undefined });
                                }}
                              >
                                {options(
                                  selectedCustomers,
                                  walkIn
                                    ? (canCreateWalkIn ? 'Create customer on save' : 'Select direct customer')
                                    : 'Select agent',
                                )}
                              </select>
                            </ReadableChoice>
                          </label>
                          {!(iurFileId && initial?.customerId) && (
                            <details className="receipt-customer-search">
                              <summary>{walkIn ? 'Find customer' : 'Find agent'}</summary>
                              {input('Search by code or name', search, setSearch)}
                            </details>
                          )}
                        </div>
                        <label>
                          Limit balance
                          <input
                            readOnly
                            value={availableCredit ? currency + ' ' + exact(availableCredit) : '\u2014'}
                          />
                        </label>
                        <label>
                          Sale margin
                          <input readOnly value={currency + ' ' + summaryMoney(difference, currency)} />
                        </label>
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3><Route size={15} aria-hidden /> Route &amp; Sector</h3>
                      <div className="receipt-group-fields receipt-route-fields">
                        <label>
                          <span>
                            Route <span aria-hidden="true">*</span>
                          </span>
                          <ReadableChoice>
                            <select
                              aria-label="Route"
                              value={draft.routeId ?? ''}
                              disabled={showMasters && carriers.isFetching}
                              onChange={(event) => {
                                const selected = routeOptions.find(
                                  (entry) => entry.id === event.target.value,
                                );
                                const carrier = carriers.data?.find(
                                  (entry) => entry.id === selected?.details?.carrierId,
                                )?.code;
                                applyCarrier(
                                  {
                                    ...draft,
                                    routeId: selected?.id,
                                    route: selected?.name,
                                    sector: selected?.sector ?? '',
                                  },
                                  carrier && /^[A-Z0-9]{2,3}$/.test(carrier) ? carrier : '',
                                );
                              }}
                            >
                              {options(
                                historicRoute ? [historicRoute, ...routeOptions] : routeOptions,
                                'Enter route / sector manually',
                              )}
                            </select>
                          </ReadableChoice>
                        </label>
                        {draft.routeId ? (
                          <label>
                            Sector
                            <input aria-label="Sector" readOnly value={draft.sector} />
                          </label>
                        ) : (
                          input(
                            'Sector',
                            draft.sector,
                            (sector) => {
                              set({ ...draft, sector });
                            },
                            { caption: 'Sector *' },
                          )
                        )}
                      </div>
                    </section>
                  </div>
                  <div className="receipt-section-row receipt-section-reference">
                    <section className="receipt-group">
                      <h3><Tag size={15} aria-hidden /> Ticket Meta</h3>
                      <div className="receipt-group-fields receipt-reference-fields">
                        <label>
                          Type
                          <input
                            aria-label="Flight type"
                            readOnly
                            value={
                              flightType === 'international'
                                ? 'International'
                                : flightType === 'domestic'
                                  ? 'Domestic'
                                  : ''
                            }
                          />
                        </label>
                        <label>
                          Carrier
                          <ReadableChoice>
                            <select
                              aria-label="Default carrier"
                              value={activeCarrier}
                              onChange={(event) => {
                                applyCarrier(draft, event.target.value);
                              }}
                            >
                              <option value="">Select carrier</option>
                              {carriers.data
                                ?.filter((entry) => /^[A-Z0-9]{2,3}$/.test(entry.code))
                                .map((entry) => (
                                  <option key={entry.id} value={entry.code}>
                                    {entry.code} &middot; {entry.name}
                                  </option>
                                ))}
                            </select>
                          </ReadableChoice>
                        </label>
                        {input(
                          'PNR',
                          draft.pnr,
                          (pnr) => {
                            set({ ...draft, pnr });
                          },
                          { caption: 'PNR *' },
                        )}
                        <label>
                          Tickets
                          <input aria-label="Ticket count" readOnly value={draft.lines.length} />
                        </label>
                        {input(
                          'Invoice reference',
                          draft.invoiceReference ?? '',
                          (invoiceReference) => {
                            set({ ...draft, invoiceReference: invoiceReference || undefined });
                          },
                          { caption: 'Tax invoice reference' },
                        )}
                        <label className="sale-receipt-note">
                          Note
                          <textarea
                            aria-label="Notes"
                            value={draft.notes ?? ''}
                            rows={1}
                            maxLength={500}
                            onChange={(event) => {
                              keyField('notes', event.target.value || undefined);
                            }}
                          />
                        </label>
                      </div>
                    </section>
                  </div>
                </div>
              </Panel>
              <Panel
                title="Ticket Details"
                icon={<Ticket size={19} aria-hidden />}
                aside={
                  <div className="ticket-header-actions">
                    {!sabreObservationId && !iurFileId && (
                      <Button
                        type="button"
                        variant="outline"
                        ref={pasteTrigger}
                        aria-expanded={pasteOpen}
                        aria-controls={pasteOpen ? pastePanelId : undefined}
                        onClick={() => {
                          setPasteOpen((open) => !open);
                        }}
                      >
                        <ClipboardPaste size={16} /> Paste ticket rows
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={draft.lines.length >= 60}
                      onClick={(event) => {
                        const trigger = event.currentTarget;
                        set({
                          ...draft,
                          lines: [...draft.lines, { ...line(), carrier: activeCarrier }],
                        });
                        requestAnimationFrame(() => {
                          if (document.activeElement !== trigger) return;
                          document
                            .querySelector<HTMLInputElement>(
                              'input[aria-label="Ticket number ' +
                                String(draft.lines.length + 1) +
                                '"]',
                            )
                            ?.focus();
                        });
                      }}
                    >
                      <Plus size={15} /> Add ticket
                    </Button>
                    <span
                      className="ticket-bdt-rate"
                      aria-label="BDT exchange rate"
                      aria-live="polite"
                    >
                      <b>BDT exchange rate</b>
                      {currency === 'BDT'
                        ? 'Prices in BDT'
                        : configuredBdtRate
                          ? '1 ' +
                            currency +
                            ' = ' +
                            exact(
                              parseFinancialDecimal(
                                configuredBdtRate.rate,
                                'EXCHANGE_RATE',
                              ).toFixed(),
                            ) +
                            ' BDT (' +
                            accountingDay(configuredBdtRate.effectiveDate) +
                            ')'
                          : baseToBdtRates.isFetching
                            ? 'Loading BDT rate'
                            : baseToBdtRates.isError
                              ? 'BDT rate unavailable'
                              : mayReadBdtRate
                                ? 'No approved BDT rate for the entry date'
                                : 'BDT rate access required'}
                      {currency !== 'BDT' &&
                        mayReadBdtRate &&
                        !configuredBdtRate &&
                        !baseToBdtRates.isFetching &&
                        !baseToBdtRates.isError && (
                          <WorkspaceLink href={base + '/report-settings'}>
                            Report Settings
                          </WorkspaceLink>
                        )}
                    </span>
                  </div>
                }
              >
                {!sabreObservationId && !iurFileId && (
                  <PasteTickets
                    panelId={pastePanelId}
                    open={pasteOpen}
                    close={() => {
                      setPasteOpen(false);
                      pasteTrigger.current?.focus();
                    }}
                    existing={replacePlaceholder ? [] : draft.lines}
                    append={(lines) => {
                      set({
                        ...draft,
                        lines: replacePlaceholder ? lines : [...draft.lines, ...lines],
                      });
                    }}
                  />
                )}
                <div className="ticket-sale-grid" role="table" aria-label="Ticket lines">
                  <div className="sale-ticket-headings" role="row">
                    <span role="columnheader">No.</span>
                    <span role="columnheader">Type</span>
                    <span role="columnheader">Ticket number *</span>
                    <span role="columnheader">Prefix</span>
                    <span role="columnheader">Passenger name *</span>
                    <span role="columnheader">BDT price</span>
                    <span role="columnheader">Cost *</span>
                    <span role="columnheader">Sell price *</span>
                    <span role="columnheader">Actions</span>
                  </div>
                  <div role="rowgroup">
                    {draft.lines.map((row, index) => (
                      <SaleTicketRow
                        key={index}
                        row={row}
                        index={index}
                        bdtPrice={bdtPrices[index]}
                        canEditPrefix={!iurFileId && !sabreObservationId}
                        canRemove={
                          draft.lines.length > 1 ||
                          Boolean(
                            row.ticketNumber ||
                            row.passenger ||
                            row.sell ||
                            row.cost ||
                            row.supplierTax ||
                            row.issuer ||
                            row.flight,
                          )
                        }
                        onChange={changeTicket}
                        onRemove={removeTicket}
                        onPrint={(position) => {
                          const ticket = draft.lines[position];
                          if (!ticket) return;
                          printTicket({
                            ticket,
                            companyName: company.legalName,
                            status: 'draft',
                            documentNumber,
                            route: draft.route ?? draft.sector,
                            travelDate: draft.travelDate,
                            pnr: draft.pnr,
                            currency,
                          });
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="ticket-sale-action">{editorActions}</div>
              </Panel>
            </div>
            <SaleEntryRail
              draft={draft}
              planned={planned}
              totalBdt={totalBdt}
              routePrices={selectedRoute?.details}
              collectionAccount={collectionAccount}
              collectionOpen={paymentPlanOpen}
              openCollection={
                canPlanCollection
                  ? () => {
                      openPaymentPlan();
                      requestAnimationFrame(() => {
                        paymentPlan.current
                          ?.querySelector<HTMLSelectElement>(
                            'select[aria-label="Receiving account"], select[aria-label="Receiving account 1"]',
                          )
                          ?.focus();
                      });
                    }
                  : undefined
              }
              currency={currency}
              sell={sell}
              cost={cost}
              apply={(index, prices) => {
                set({ ...draft, lines: changeRow(draft.lines, index, prices) });
              }}
            >
              {canPlanCollection && (
                <details
                  className="sale-payment-plan ticket-rail-disclosure"
                  id="sale-payment-plan"
                  ref={paymentPlan}
                  open={paymentPlanOpen}
                  onToggle={(event) => {
                    setPaymentPlanOpen(event.currentTarget.open);
                  }}
                >
                  <summary>Payment</summary>
                  {plan.payments.length > 0 && planCustomer !== draft.customerId && (
                    <div className="actions panel-actions">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setPlanCustomer(draft.customerId);
                          dirty(true);
                        }}
                      >
                        Confirm payment for the new customer
                      </Button>
                    </div>
                  )}
                  <TenderRows
                    rows={plan.payments}
                    salePlan
                    currency={draft.currency}
                    accountingDate={draft.accountingDate}
                    valueDate={draft.businessDate}
                    base={base}
                    onRows={(payments) => {
                      updatePlan({ ...plan, payments });
                    }}
                  />
                </details>
              )}
            </SaleEntryRail>
          </>
        ) : (
          <ReceiptVoucherFields
            draft={draft}
            change={set}
            base={base}
            originalPlanReview={
              savedPlan && planRevision ? (
                <Panel title="Review original payment plan">
                  <p>
                    Outstanding when opened: {currency}{' '}
                    {expectedOutstanding && exact(expectedOutstanding)}. The voucher will use the
                    payer, payment rows and allocations entered above.
                  </p>
                  <p>Original payer: {savedPlan.payer ?? 'Unspecified'}</p>
                  {savedPlan.payments.map((row, index) => (
                    <p key={index}>
                      {row.method} ·{' '}
                      {lookups.data?.accounts.find((account) => account.id === row.accountId)
                        ?.name ?? row.accountId}{' '}
                      · {row.currency} {exact(row.amount)} ·{' '}
                      {row.valueDate ? accountingDay(row.valueDate) : 'Unavailable'} ·{' '}
                      {row.reference ?? 'No reference'}
                    </p>
                  ))}
                </Panel>
              ) : undefined
            }
            applyPlan={
              documentId || planRevision
                ? undefined
                : (source) => {
                    if (!source.plan) return;
                    set({
                      ...draft,
                      customerId: source.customerId,
                      payer: source.plan.payer,
                      payments: source.plan.payments,
                      allocations: [
                        {
                          itemId: source.id,
                          amount: totalMoney(source.plan.payments.map((row) => row.amount)),
                        },
                      ],
                    });
                    setSelectedPlan(source);
                  }
            }
          />
        )}
        {draft.kind === 'receipt' && <div className="voucher-save">{editorActions}</div>}
      </form>
      {draft.kind === 'sale' && settlementOpen && (
        <SaleSettlementDialog
          draft={draft}
          suppliers={all.data?.suppliers.filter((supplier) => supplier.active) ?? []}
          supplierOptional={routineDraft}
          backdated={draft.accountingDate < today}
          close={() => {
            setSettlementOpen(false);
          }}
          save={(settlement) => {
            const next = { ...draft, ...settlement };
            set(next);
            void saveDraft(next);
          }}
        />
      )}
    </div>
  );
  return onClose ? (
    <dialog
      className="native-dialog ticket-drawer"
      ref={modal}
      onCancel={(event) => {
        event.preventDefault();
        if (!confirmWorkspaceNavigation()) return;
        dirty(false);
        onClose();
      }}
      aria-label="Receipt voucher"
    >
      {content}
    </dialog>
  ) : (
    content
  );
}
