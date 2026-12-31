'use client';
import { transactionLabel } from '@erp/contracts';
import { CustomerRecognition } from './customer-recognition';
import { useSearchParams } from 'next/navigation';
import {
  pricingContext,
  changePricingRoute,
  pricingForTicket,
  resetChangedPrices,
  type QuoteInput,
} from './ticket-pricing';
import type { ReceiptPricing } from '@erp/contracts';
import {
  receiptPhone,
  receiptRoute,
  fitPassengerLimit,
  type PhoneCountry,
  type TicketSaleRegister,
} from '@erp/contracts';
import {
  usePostedEdit,
  PostedPayments,
  PostedServices,
  ReviewReceipt,
} from './receipt-corrections';
import { ticketPrices } from './ancillary-pricing';
import { ServiceEditor, ServiceLines, type AncillarySelection } from './receipt-ancillaries';
import { ReceiptPhone } from './receipt-phone';
import { airportCountry } from './receipt-airports';
import { itineraryOptions, sourceChoices, RouteFields, CarrierField } from './receipt-itinerary';
import { edition } from '@/shared/edition';

import { useDirectVoucher } from '@/entities/direct-voucher';

import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { ApiError } from '@/shared/api';
import WorkspaceLink from '@/shared/workspace-link';
import { allowsSection } from '@erp/contracts';
import { creditLink, positive } from './credit-impact';
import { useCallback, useMemo, useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import {
  Building2,
  CalendarDays,
  CircleCheck,
  ClipboardPaste,
  History,
  List,
  Luggage,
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
  type CollectionPlan,
  type CashCustomerMatches,
  type CollectionSource,
  ticketDraftSchema,
  saleCustomerPhoneSchema,
  ticketSaleDraftSchema,
  walkInSaleDraftSchema,
  type FinancialYearDto,
  type TicketLookups,
  type TicketMasterEntry,
  type TicketReceiptOptions,
  correctionChangeSchema,
  type TicketDetail,
  type TicketSaleDraft,
  type TicketReceiptDraft,
} from '@erp/contracts';
import {
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import {
  creditPath,
  creditPlan,
  ExcessChoice,
  excessUse,
  moneyValue,
  useCredits,
} from './party-credits';
import { currencySettingsHref, useEffectiveReceiptRate } from '@/entities/company-exchange-rates';
import { receiptPriceError, receiptDateWindow, entryDateError } from './receipt-access';
import { accountingDay, exact, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { sourcePostingIssues } from './source-posting';
import { clearFieldIssue, showFormIssues, type FormIssue } from '@/shared/form-validation';
import { duplicateTicketMessage, useReceiptIssues } from './use-receipt-issues';
import { receiptSaveIssue, receiptSchemaIssue } from './receipt-field-issues';
import {
  TicketFeedback,
  ticketPath,
  totalMoney,
  useRoutineDirectory,
  useTicketCommand,
} from './ticketing-data';
import { cardIssue } from './card-values';
import { ReceiptVoucherFields, SaleReceivingAccount, TenderRows } from './receipt-voucher-fields';
import { Fragment } from 'react';
import {
  SupplierSummary,
  SourceToolbar,
  TicketSourceCell,
  addSource,
  primaryTicketFirst,
  useTicketSources,
} from './ticket-sources';
import { useSupplierReview } from './supplier-review';
import { TicketCount } from './ticket-count-field';
import { fillNewNumbers } from './ticket-sequence';
import { priceEveryTicket, resizeTicketRows, ticketHasDetails, ticketLimit } from './ticket-count';
import { BookingSections, bookingFor, passengerCount, focusNewSource } from './receipt-bookings';
import { PasteTickets } from './paste-tickets';
import { SaleTicketRow, hasPassengerName } from './sale-ticket-row';
import { useSaleTicketPrint } from './sale-ticket-print';
import { SaleEntryRail } from './sale-entry-rail';
import {
  ReceiptCustomerPicker,
  receiptCashCustomer,
  type ReceiptCustomer,
} from './receipt-customer-picker';
import { SaleSettlementDialog } from './sale-settlement-dialog';
import { ExchangeRateStringSchema, defaultReference } from '@erp/contracts';
import { useReferenceCodes } from '../settings/receipt-currency';
import { usePrintBranding } from '@/shared/print-branding';
import { receiptBdtPrice, sumReceiptBdtPrices } from './receipt-bdt';
import { input } from './entry-field';
import { useRouter } from 'next/navigation';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import './entry.css';

const sourceConfirmation = 'Review the ticket sources above and tick the confirmation box.';
type TicketDraft = TicketSaleDraft | TicketReceiptDraft;
type SaleLine = TicketSaleDraft['lines'][number];
type Payment = TicketReceiptDraft['payments'][number];
interface EditorProps {
  base: string;
  kind: 'sale' | 'receipt';
  initial?: TicketDraft;
  correction?: {
    customer: string;
    collected?: string | null;
    canAdjustAmounts: boolean;
    posted?: TicketDetail;
    focusVoucher?: string;
    reset: () => void;
    complete: (message: string) => void;
    canAdjustCollection: boolean;
  };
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
  collection?: {
    previousPayments?: readonly {
      accountId?: string | null;
      amount: string;
      reference?: string | null;
      valueDate: string;
    }[];
    number: string;
    customer: string;
    due: string;
    complete: (id: string, tender?: { received: string; extra: string }) => void;
  };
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

function ticketStockIssuer(
  ticketNumber: string,
  carrier: string,
  carriers: TicketMasterEntry[] | undefined,
) {
  const digits = ticketNumber.trim();
  if (!/^\d{8,13}$/.test(digits)) return '';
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
  return receiptOnly
    ? saleReceiptDetailsSchema.safeParse(details)
    : ticketDraftSchema.safeParse(details);
}

function changeRow<T>(values: T[], index: number, changes: Partial<T>) {
  return values.map((value, position) => (position === index ? { ...value, ...changes } : value));
}

export function TicketEditor({
  base,
  kind,
  initial,
  correction,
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
  collection,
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
  const [paymentOwner, setPaymentOwner] = useState('');
  const [paymentEvidence, setPaymentEvidence] = useState('');
  const [creditKept, setCreditKept] = useState('');
  const [customerName, setCustomerName] = useState(correction?.customer ?? '');
  const [duplicates, setDuplicates] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [editingVersion] = useState(version);
  const stale = Boolean(correction && editingVersion !== version);
  const [selectedPlan, setSelectedPlan] = useState<CollectionSource>();
  const savedPlan = selectedPlan?.plan ?? initialPlan;
  const planRevision = selectedPlan?.revision ?? initialRevision;
  const expectedOutstanding = selectedPlan?.outstanding ?? initialOutstanding;
  const planItem = selectedPlan?.id ?? itemId;
  const today = localDay(timezone);
  const currency = company.baseCurrency;
  const [serviceTarget, openServices] = useState<AncillarySelection>();
  const posted = correction?.posted;
  const edit = usePostedEdit(posted, caps.permissions.includes('travel.ticketing.collect'), dirty);
  const [draft, setDraft] = useState<TicketDraft>(
    () =>
      (initial?.kind === 'sale'
        ? {
            ...initial,
            lines: initial.lines.map(edit.prepare),
            bookingType:
              initial.bookingType ??
              (!documentId && !sabreObservationId && !iurFileId
                ? initial.lines.length > fitPassengerLimit
                  ? 'GROUP'
                  : 'FIT'
                : undefined),
          }
        : initial) ??
      (kind === 'sale'
        ? {
            kind,
            bookingType: 'FIT',
            branchId: caps.branchView?.id ?? caps.sectionAccess?.branchIds?.[0],
            settlement: 'supplier_credit',
            customerId: customerId ?? '',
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
            payments: savedPlan?.payments ?? [
              { ...payment(currency, today), amount: collection?.due ?? '' },
            ],
            allocations: [
              {
                itemId: itemId ?? '',
                amount: savedPlan
                  ? totalMoney(savedPlan.payments.map((p) => p.amount))
                  : (collection?.due ?? ''),
              },
            ],
          }),
  );
  const [startingDraft] = useState(draft);
  const [plan, setPlan] = useState<CollectionPlan>(savedPlan ?? { payments: [] });
  const [planCustomer, setPlanCustomer] = useState(draft.customerId);
  const [excess, setExcess] = useState(creditPlan);
  const [creditUse, useAmount] = useState({ key: '', value: '' });
  const planned = posted
    ? edit.paid
    : correction && !correction.canAdjustCollection && typeof correction.collected === 'string'
      ? correction.collected
      : totalMoney(plan.payments.map((p) => p.amount));
  function updatePlan(next: CollectionPlan) {
    if (!plan.payments.length) setPlanCustomer(draft.customerId);
    setPlan(next);
    if (!next.payments.length) setPaymentPlanOpen(false);
    setFormChecked(false);
    setValidation([]);
    dirty(true);
  }
  const [pickedCustomer, setPickedCustomer] = useState<ReceiptCustomer>();
  const all = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    {},
    kind === 'sale' && caps.permissions.includes('travel.master.read'),
  );
  const directVoucher = useDirectVoucher(
    'receipt',
    kind === 'receipt' && !documentId,
    true,
    draft.kind === 'receipt' ? totalMoney(draft.payments.map((row) => row.amount)) : '0',
  );
  const showProfit =
    !caps.sectionAccess ||
    (caps.sectionAccess.privateFields.includes('margin') &&
      caps.sectionAccess.privateFields.includes('profit') &&
      caps.sectionAccess.privateFields.includes('cost'));
  const showFee = showProfit && caps.permissions.includes('travel.ticketing.cost');
  const recordingReceipt = kind === 'sale' && !documentId && !sabreObservationId && !iurFileId;
  const showMasters = kind === 'sale' && caps.permissions.includes('travel.master.read');
  const routineDraft = useRoutineDirectory(
    showMasters &&
      !recordingReceipt &&
      caps.permissions.includes('travel.master.manage') &&
      caps.permissions.includes('travel.ticketing.draft'),
  );
  const receiptOptions = useCompanyQuery<TicketReceiptOptions>(
    ticketPath + '/masters/receipt-options',
    {},
    showMasters,
  );
  const receiptAccess = receiptOptions.data?.receiptAccess;
  const dateWindow = receiptDateWindow(receiptAccess, today);
  const itinerary = useMemo(() => itineraryOptions(receiptOptions.data), [receiptOptions.data]);
  const { carriers } = itinerary;
  const mayReadBdtRate = caps.permissions.includes('accounting.currency.read');
  const displaySettings = usePrintBranding(
    'report',
    null,
    kind === 'sale' && caps.permissions.includes('platform.company.read'),
  );
  const prefs = displaySettings.data?.referenceCurrency ?? defaultReference;
  const lockedQuote = initial?.kind === 'sale' ? initial.displayQuote : undefined;
  const [displayChoice, chooseCurrency] = useState<string>();
  const displayCurrency = lockedQuote?.code ?? displayChoice ?? (prefs.enabled ? prefs.code : '');
  const codes = useReferenceCodes(kind === 'sale' && !lockedQuote && prefs.enabled, prefs.code);
  const manualAllowed =
    !lockedQuote &&
    !correction &&
    prefs.manual &&
    mayReadBdtRate &&
    caps.permissions.includes('accounting.exchange_rate.manage') &&
    displayCurrency !== currency;
  const [rateInput, changeRate] = useState({ pair: '', value: '' });
  const pair = [currency, displayCurrency, draft.accountingDate].join('/');
  const manual = manualAllowed && pair === rateInput.pair ? rateInput.value : '';
  const effective = useEffectiveReceiptRate(
    currency,
    displayCurrency,
    draft.accountingDate,
    kind === 'sale' && mayReadBdtRate && !!displayCurrency && !lockedQuote && !manual,
  );
  const invalidRate = !!manual && !ExchangeRateStringSchema.safeParse(manual).success;
  const rate =
    lockedQuote?.rate ??
    (displayCurrency === currency
      ? '1'
      : manual
        ? invalidRate
          ? undefined
          : manual
        : effective.rate?.rate);
  const rateDate =
    lockedQuote?.rateDate ??
    (manual || displayCurrency === currency ? draft.accountingDate : effective.rate?.effectiveDate);
  const displayQuote =
    lockedQuote ??
    (!correction && displayCurrency && rate && rateDate
      ? { code: displayCurrency, rate, rateDate, manual: !!manual, print: prefs.print }
      : undefined);
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    kind === 'sale' && caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find(
    (item) => draft.accountingDate >= item.startDate && draft.accountingDate <= item.endDate,
  );
  const [validation, setValidation] = useState<string[]>([]);
  const receiptForm = useRef<HTMLFormElement>(null);
  const [formChecked, setFormChecked] = useState(false);
  const [settlementOpen, setSettlementOpen] = useState(false);
  const { printTicket, ticketPrintCopy } = useSaleTicketPrint();
  const [defaultCarrier, setDefaultCarrier] = useState<string>();
  const paymentPlan = useRef<HTMLDetailsElement>(null);
  const [paymentPlanOpen, setPaymentPlanOpen] = useState(Boolean(savedPlan?.payments.length));
  const canPlanCollection =
    kind === 'sale' &&
    caps.permissions.includes('travel.ticketing.collect') &&
    (!correction || correction.canAdjustCollection) &&
    !iurFileId &&
    !sabreObservationId;
  const touchTickets = useCallback(() => {
    setFormChecked(false);
    setValidation([]);
    dirty(true);
  }, [dirty]);
  const [checkedIndex, checkNumber] = useState(0);
  const [numberWarning, setNumberWarning] = useState<string>();
  const [ticketPage, setTicketPage] = useState(0);
  const pageSize = 20;
  const canAddService = !correction && !sabreObservationId && !iurFileId;
  const canResizeTickets = canAddService;
  const ticketCountRef = useRef<HTMLInputElement>(null);
  const saleLines = draft.kind === 'sale' ? draft.lines : [];
  const pageCount = Math.max(1, Math.ceil(saleLines.length / pageSize));
  const page = Math.min(pageCount - 1, ticketPage);
  const pageStart = page * pageSize;
  const group = draft.kind === 'sale' && draft.bookingType === 'GROUP';
  const limit = ticketLimit(group);
  const [primaryCountry, setPrimaryCountry] = useState<PhoneCountry>(edition.edition);
  const [secondCountry, setSecondCountry] = useState<PhoneCountry>();
  const assigned = caps.sectionAccess?.branchIds;
  const branches = (all.data?.branches ?? []).filter(
    (b) =>
      (!assigned || assigned.includes(b.id)) &&
      (!caps.branchView?.id || caps.branchView.id === b.id),
  );
  const branch =
    draft.kind === 'sale'
      ? (draft.branchId ?? (!documentId ? branches[0]?.id : undefined))
      : undefined;
  const creditKey = draft.customerId + '-' + (branch ?? '');
  const newPayment = draft.kind === 'receipt' && !documentId && !collection;
  const receiptTarget =
    newPayment && draft.allocations.length === 1 ? draft.allocations[0]?.itemId : itemId;
  const register = useCredits(
    !!collection || !!((recordingReceipt || newPayment) && draft.customerId),
  );
  const dueItem =
    receiptTarget && !register.isError
      ? register.data?.open.find((x) => x.id === receiptTarget && x.partyId === draft.customerId)
      : undefined;
  const paymentDue = collection?.due ?? (newPayment ? dueItem?.due : undefined);
  const existingCredit = dueItem
    ? register.data?.balances.find(
        (b) => b.partyId === dueItem.partyId && b.branchId === dueItem.branchId,
      )
    : undefined;
  const available =
    register.data?.balances.find((x) => x.partyId === draft.customerId && x.branchId === branch)
      ?.available ?? '0';
  const applyCredit = recordingReceipt && creditUse.key === creditKey ? creditUse.value : '';
  const creditPreview = moneyValue(applyCredit).gt(0) ? moneyValue(applyCredit).toFixed(4) : '';
  const checkedTicket = saleLines[checkedIndex]?.ticketNumber ?? '';
  const lookupTicket = useDebouncedValue(checkedTicket);
  const lookupEnabled =
    caps.permissions.includes('travel.ticketing.read') &&
    /^\d{8,13}$/.test(lookupTicket) &&
    checkedTicket === lookupTicket;
  const existingTickets = useCompanyQuery<TicketSaleRegister>(
    ticketPath + '/sales-register',
    {},
    lookupEnabled,
    undefined,
    { ticket: lookupTicket, pageSize: '25', includeSnapshot: false },
  );
  const existingNumber =
    lookupEnabled &&
    existingTickets.data?.items.some(
      (item) =>
        item.id !== documentId &&
        item.status !== 'cancelled' &&
        item.tickets.some((ticket) => ticket.number === lookupTicket),
    );
  const seen = new Set<string>();
  const repeated = saleLines.find(({ ticketNumber }) => {
    if (!ticketNumber) return false;
    if (seen.has(ticketNumber)) return true;
    seen.add(ticketNumber);
    return false;
  });
  // Page navigation unmounts off-screen rows. Keep pricing intent alongside
  // the editor so a custom fee survives pagination without entering the DTO.
  const [manualFees, setManualFees] = useState<ReadonlyMap<number, string>>(() => new Map());
  const setManualFee = useCallback((index: number, fee?: string) => {
    setManualFees((current) => {
      if (current.get(index) === fee) return current;
      const next = new Map(current);
      if (fee === undefined) next.delete(index);
      else next.set(index, fee);
      return next;
    });
  }, []);
  const changeTicket = useCallback(
    (index: number, patch: Partial<SaleLine>) => {
      if (patch.ticketNumber !== undefined) checkNumber(index);
      setDraft((current) => {
        if (current.kind !== 'sale') return current;
        const ticket = current.lines[index];
        if (!ticket) return current;
        const previousStockIssuer = ticketStockIssuer(
          ticket.ticketNumber,
          ticket.carrier,
          carriers,
        );
        const inferredIssuer =
          patch.ticketNumber !== undefined &&
          (!ticket.issuer || ticket.issuer === previousStockIssuer)
            ? { issuer: ticketStockIssuer(patch.ticketNumber, ticket.carrier, carriers) }
            : {};
        return {
          ...current,
          lines: changeRow(current.lines, index, { ...inferredIssuer, ...patch }).map((l) =>
            ticket.passengerKey && l.passengerKey === ticket.passengerKey
              ? {
                  ...l,
                  passenger: patch.passenger ?? l.passenger,
                  category: patch.category ?? l.category,
                }
              : l,
          ),
        };
      });
      touchTickets();
    },
    [carriers, touchTickets],
  );
  const command = useTicketCommand(
    documentId ??
      (iurFileId ? 'iur-' + iurFileId : undefined) ??
      (sabreObservationId ? 'sabre-' + sabreObservationId : 'new-' + kind + (itemId ?? '')),
  );
  const queryParams = useSearchParams();
  const directCode = queryParams.get('customerCode');
  const agentCode = (directCode ?? queryParams.get('agentCode'))?.slice(0, 80);
  const preselected = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: agentCode ?? '' },
    Boolean(
      agentCode && customerId && kind === 'sale' && caps.permissions.includes('travel.master.read'),
    ),
  );
  const customer =
    preselected.data?.customers.find(
      (p) => p.id === draft.customerId && p.kind === (directCode ? 'direct' : 'agent'),
    ) ??
    all.data?.customers.find((party) => party.id === draft.customerId) ??
    (pickedCustomer?.id === draft.customerId ? pickedCustomer : undefined);
  const canRebill = Boolean(posted && caps.permissions.includes('travel.ticketing.collect'));
  const buyerChanged = Boolean(canRebill && initial && draft.customerId !== initial.customerId);
  const allocated = posted?.receiptEdit?.collected ?? correction?.collected ?? '0';
  const hasAllocated = parseFinancialDecimal(allocated).gt(0);
  const availableCredit = customer?.availableCredit;
  const captureCustomerPhone = showMasters && !sabreObservationId && !iurFileId;
  const customerRecordPhone = saleCustomerPhoneSchema.safeParse(customer?.phone).data;
  const [walkInMode, setWalkIn] = useState<boolean>();
  const walkIn = walkInMode ?? customer?.kind === 'direct';
  const canCreateWalkIn = recordingReceipt && caps.permissions.includes('travel.master.manage');
  const typedPhone = draft.kind === 'sale' ? (draft.customerPhone?.trim() ?? '') : '';
  const debouncedPhone = useDebouncedValue(typedPhone);
  const lookupPhone = saleCustomerPhoneSchema.safeParse(debouncedPhone).data;
  const matchEnabled =
    recordingReceipt &&
    captureCustomerPhone &&
    walkInMode !== false &&
    customer?.kind !== 'agent' &&
    Boolean(lookupPhone) &&
    typedPhone === debouncedPhone;
  const phoneLookup = useCompanyQuery<CashCustomerMatches>(
    ticketPath + '/cash-customers/phone',
    {},
    matchEnabled,
    undefined,
    { phone: lookupPhone },
  );
  const matches = matchEnabled ? phoneLookup.data?.items : undefined;
  const matchedCustomer = matches?.find((match) => match.id === draft.customerId);
  const phoneSelection = useRef<{ id: string }>(undefined);
  useEffect(() => {
    if (matches?.length && draft.kind === 'sale' && !draft.customerId) setWalkIn(true);
  }, [draft, matches]);

  const selectedCustomer =
    customer ?? (matchedCustomer ? receiptCashCustomer(matchedCustomer) : undefined);
  const multiSale =
    draft.kind === 'sale' &&
    ((recordingReceipt && draft.extraBookings) || (posted && draft.sourceId && showMasters))
      ? draft
      : undefined;
  const supplierDirectory = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { supplierDirectory: 'true' },
    Boolean(
      multiSale &&
      showMasters &&
      caps.permissions.includes('travel.ticketing.cost') &&
      !caps.sectionAccess?.branchIds?.length,
    ),
  );
  const links = supplierDirectory.data?.supplierSources;
  const sourceOptions = (receiptOptions.data?.sources ?? []).filter(
    (source) =>
      !posted ||
      !links ||
      links.some((link) => link.id === source.id && link.active && link.approved),
  );
  const settledLines =
    posted?.receiptEdit?.settledLines ?? (edit.settled ? saleLines.map((_, index) => index) : []);
  const supplierStates = posted?.receiptEdit?.supplierSettlements ?? [];
  const blockedSources = new Set(settledLines);
  for (const item of supplierStates)
    for (const line of item.lines) {
      if (item.pending) blockedSources.add(line);
      else blockedSources.delete(line);
    }
  const savedSourceName =
    initial?.kind === 'sale' && !initial.sourceId ? initial.purchaseSource : undefined;
  const routeOptions = receiptOptions.data?.routes ?? [];
  const [pricingIndex, setPricingIndex] = useState(0);
  const [priceInputs, editPriceInputs] = useState<QuoteInput>();
  const savedPrice = initial?.kind === 'sale' ? initial.lines[0]?.pricing : undefined;
  const pricingRule: ReceiptPricing | undefined = savedPrice
    ? {
        version: savedPrice.version,
        mode: 'calculator',
        aitBasis: savedPrice.aitBasis,
        aitRate: savedPrice.aitRate,
      }
    : recordingReceipt && !documentId
      ? receiptOptions.data?.pricing
      : undefined;
  const calculator = pricingRule?.mode === 'calculator' ? pricingRule : undefined;
  const activePrice = saleLines[pricingIndex] ? pricingIndex : 0;
  const pickPrice = (i: number) => {
    if (priceInputs && activePrice !== i) {
      setValidation(['Apply or discard the current calculator changes first.']);
      return;
    }
    setPricingIndex(i);
  };
  const historicSource =
    draft.kind === 'sale' &&
    draft.sourceId &&
    !sourceOptions.some((entry) => entry.id === draft.sourceId)
      ? { id: draft.sourceId, code: 'Saved', name: draft.purchaseSource }
      : undefined;
  const selectedRoute =
    draft.kind === 'sale' ? routeOptions.find((route) => route.id === draft.routeId) : undefined;
  const routeCarrier = itinerary.routes.find((entry) => entry.id === selectedRoute?.id)?.carrier;
  const flightType = receiptOptions.data?.sectors.find(
    (entry) => entry.id === selectedRoute?.details?.sectorId,
  )?.details?.flightType;
  const activeCarrier =
    defaultCarrier ?? routeCarrier ?? saleLines.find((l) => !l.bookingIndex)?.carrier ?? '';
  const sources = useTicketSources(
    multiSale,
    set,
    activeCarrier,
    (ticket, carrier) => ticketStockIssuer(ticket, carrier, carriers),
    posted ? { options: sourceOptions, locked: [...blockedSources] } : undefined,
  );
  const supplierReview = useSupplierReview(
    posted,
    sources?.changes ?? [],
    sourceOptions,
    all.data?.accounts ?? [],
    () => {
      dirty(true);
      setValidation([]);
    },
    caps.permissions.includes('travel.ticketing.collect'),
  );
  const journey = receiptRoute(draft.kind === 'sale' ? draft.sector : '', activeCarrier);
  const alternateCountry = secondCountry ?? airportCountry(journey.destination) ?? edition.edition;
  function resizeTickets(count: number) {
    if (draft.kind !== 'sale' || !canResizeTickets || count < 1 || count > limit) return;
    const shrinking = count < draft.lines.length;
    if (shrinking) {
      if (priceInputs && activePrice >= count) {
        setValidation(['Apply or discard your calculator changes before removing this ticket.']);
        return;
      }
      if (draft.extraBookings && !draft.lines.slice(0, count).some((r) => !r.bookingIndex)) {
        setValidation([
          'Keep at least one ticket for booking 1. Reassign a ticket before reducing the count.',
        ]);
        return;
      }
      const removed = draft.lines.slice(count);
      if (
        removed.some((r, i) => ticketHasDetails(r) || manualFees.has(count + i)) &&
        !window.confirm(
          'Remove the last ' +
            String(removed.length) +
            (removed.length === 1 ? ' ticket' : ' tickets') +
            ' and all their entered details?',
        )
      )
        return;
      sources?.reset();
      setManualFees((current) => new Map([...current].filter(([index]) => index < count)));
      if (activePrice >= count) setPricingIndex(0);
      checkNumber((index) => Math.min(index, count - 1));
      setTicketPage(Math.min(page, Math.floor((count - 1) / pageSize)));
    } else {
      setTicketPage(Math.floor(draft.lines.length / pageSize));
    }
    const rows = resizeTicketRows(draft.lines, count, activeCarrier, line);
    const { lines, warning } = fillNewNumbers(rows, draft.lines.length, (number, carrier) =>
      ticketStockIssuer(number, carrier, carriers),
    );
    setNumberWarning(warning);
    set({ ...draft, lines });
  }
  const removeTicket = useCallback(
    (index: number) => {
      setPricingIndex((current) => (current > index ? current - 1 : current));
      editPriceInputs(undefined);
      setManualFees((current) => {
        if (!current.size) return current;
        const next = new Map<number, string>();
        for (const [key, fee] of current)
          if (key !== index) next.set(key > index ? key - 1 : key, fee);
        return next;
      });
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
      lines: sale.lines.map((row) =>
        !row.bookingIndex && (!row.carrier || row.carrier === activeCarrier)
          ? {
              ...row,
              carrier,
              issuer:
                !row.issuer ||
                row.issuer === ticketStockIssuer(row.ticketNumber, row.carrier, carriers)
                  ? ticketStockIssuer(row.ticketNumber, carrier, carriers)
                  : row.issuer,
            }
          : row,
      ),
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
    let notice = '';
    if (calculator && recordingReceipt && draft.kind === 'sale' && next.kind === 'sale') {
      const reviewed = resetChangedPrices(draft, next);
      if (reviewed !== next)
        notice = 'The route or source changed. Reapply pricing to the affected tickets.';
      if (priceInputs && pricingContext(draft, activePrice) !== pricingContext(next, activePrice)) {
        const { route, source } = pricingForTicket(next, activePrice, routeOptions);
        editPriceInputs(changePricingRoute(priceInputs, route, source));
      }
      setDraft(reviewed);
    } else setDraft(next);
    setFormChecked(false);
    setValidation(notice ? [notice] : []);
    dirty(true);
  }
  function go(id: string, tender?: { received: string; extra: string }) {
    dirty(false);
    if (kind === 'sale') {
      try {
        sessionStorage.setItem(['last-sale', profile.id, generation, base].join(':'), id);
      } catch {
        /* Browser storage is optional. */
      }
    }
    if (collection) collection.complete(id, tender);
    else if (onSaved && documentId === id) onSaved();
    else router.push(base + '/ticketing/' + id);
  }
  const reportIssues = useReceiptIssues(
    receiptForm,
    page,
    pageSize,
    saleLines,
    setTicketPage,
    setValidation,
  );
  const sourceChecks =
    recordingReceipt && draft.kind === 'sale' ? all.data?.sourcePosting : undefined;
  const sourceIssues = useMemo(
    () => (draft.kind === 'sale' ? sourcePostingIssues(draft, sourceChecks) : []),
    [draft, sourceChecks],
  );
  useEffect(() => {
    const form = receiptForm.current;
    if (!form || sourceIssues.length === 0) return;
    showFormIssues(form, sourceIssues, false);
    const fields = sourceIssues.map(({ field }) =>
      form.querySelector<HTMLInputElement>('[data-validation-field="' + field + '"]'),
    );
    return () => {
      for (const field of fields) if (field) clearFieldIssue(field);
    };
  }, [sourceIssues]);

  function pricingReady() {
    if (priceInputs) {
      setValidation(['Apply or discard your calculator changes before saving.']);
      return false;
    }
    if (!calculator) return true;
    const missing = saleLines.findIndex((r) => !r.pricing);
    if (missing < 0) return true;
    setPricingIndex(missing);
    setTicketPage(Math.floor(missing / pageSize));
    reportIssues([
      {
        field: 'lines.' + String(missing) + '.cost',
        message: 'Apply calculator pricing to ticket ' + String(missing + 1) + '.',
      },
    ]);
    return false;
  }
  function validate(draft: TicketDraft, receiptOnly = false) {
    if (!pricingReady()) return;
    setValidation([]);
    const issues: FormIssue[] = [];
    const issue = (field: string, message: string) => {
      issues.push({ field, message });
    };
    if (draft.kind === 'sale') {
      if (!correction) {
        const problem = entryDateError(
          receiptAccess,
          today,
          draft.accountingDate,
          recordingReceipt,
        );
        if (problem) issue('accountingDate', problem);
        if (
          recordingReceipt &&
          draft.accountingDate < today &&
          (draft.backdateReason?.trim().length ?? 0) < 10
        )
          issue('backdateReason', 'Explain the earlier entry date in at least 10 characters.');
      }
      issues.push(...lossIssues);
      if (recordingReceipt) issues.push(...sourceIssues);
      const raw =
        draft.customerPhone === undefined && !correction && captureCustomerPhone
          ? customerRecordPhone
          : draft.customerPhone;
      const primary = raw ? receiptPhone(raw, primaryCountry) : undefined;
      const second =
        (journey.multi || draft.extraBookings) && draft.secondaryPhone
          ? receiptPhone(draft.secondaryPhone, alternateCountry)
          : undefined;
      if (
        primary &&
        !primary.valid &&
        (draft.bookingType ||
          raw !== (initial?.kind === 'sale' ? initial.customerPhone : undefined))
      ) {
        issue('customerPhone', 'Check the phone number for the selected country.');
      }
      if (second && !second.valid)
        issue('secondaryPhone', 'Check the second number for the selected country.');
      if (draft.bookingType && (!journey.sector || journey.route.length > 80))
        issue('sector', 'Enter airport codes separated by /, e.g. KUL/DAC/KUL.');
      if (
        draft.bookingType === 'GROUP' &&
        !draft.groupName?.trim() &&
        !(
          documentId &&
          initial?.kind === 'sale' &&
          initial.bookingType === 'GROUP' &&
          !initial.groupName
        )
      )
        issue('groupName', 'Enter a group name.');
      if (!correction && draft.lines.length > limit)
        issue(
          'bookingType',
          group
            ? 'A group allows up to ' + String(limit) + ' tickets.'
            : 'Choose Group for more than 9 tickets.',
        );
      if (repeated) {
        const numbers = new Set<string>();
        const duplicates = new Set<string>();
        for (const { ticketNumber } of draft.lines) {
          if (ticketNumber && numbers.has(ticketNumber)) duplicates.add(ticketNumber);
          numbers.add(ticketNumber);
        }
        draft.lines.forEach(({ ticketNumber }, index) => {
          if (duplicates.has(ticketNumber))
            issue('lines.' + String(index) + '.ticketNumber', duplicateTicketMessage);
        });
      }
      if (draft.extraBookings) {
        const lines = draft.lines;
        const bookings = [draft, ...draft.extraBookings];
        const occupied = new Set(lines.map((row) => row.bookingIndex ?? 0));
        bookings.forEach((part, i) => {
          const prefix = i ? 'extraBookings.' + String(i - 1) + '.' : '';
          if (!part.sourceId) issue(prefix + 'sourceId', 'Select the purchase source.');
          else if (!occupied.has(i))
            issue(prefix + 'sourceId', 'Add or assign a ticket to booking ' + String(i + 1) + '.');
          if (!part.pnr) issue(prefix + 'pnr', 'Enter the PNR for this booking.');
          if (!part.travelDate) issue(prefix + 'travelDate', 'Choose the travel date.');
          if (!receiptRoute(part.sector).sector)
            issue(prefix + 'sector', 'Choose a route or enter a sector such as KUL/DAC.');
        });
        lines.forEach((row, n) => {
          const i = row.bookingIndex ?? 0;
          if (!bookings[i]?.sourceId)
            issue('lines.' + String(n) + '.bookingIndex', 'Choose a booking with a source.');
          if (!/^[A-Z0-9]{2,3}$/.test(row.carrier || (i === 0 ? activeCarrier : '')))
            issue(
              i ? 'extraBookings.' + String(i - 1) + '.carrier' : 'carrier',
              'Select the carrier for this booking.',
            );
        });
        if (recordingReceipt && !sources?.confirmed)
          issue('sourceConfirmation', sourceConfirmation);
      }
      if (draft.bookingType && (!branch || !branches.some((item) => item.id === branch)))
        issue(
          'branchId',
          all.isLoading
            ? 'Waiting for the branch list. Please submit again once it loads.'
            : 'An active issuing branch is required. Check your branch assignment.',
        );
      if (invalidRate)
        issue('displayQuote.rate', 'Enter a positive exchange rate with up to 10 decimal places.');
      draft = {
        ...draft,
        ...(displayQuote ? { displayQuote } : {}),
        branchId: branch,
        groupName:
          draft.bookingType === 'GROUP'
            ? draft.groupName?.trim()
              ? draft.groupName.trim()
              : undefined
            : undefined,
        ...(draft.bookingType && { sector: journey.sector, route: journey.route || undefined }),
        ...(draft.extraBookings && {
          extraBookings: draft.extraBookings.map((part) => {
            const path = receiptRoute(part.sector, receiptRoute(part.route ?? '').carrier);
            return { ...part, sector: path.sector, route: path.route };
          }),
        }),
        ...(primary && { customerPhone: primary.valid ? primary.canonical : raw }),
        secondaryPhone: second?.canonical,
        issuedByStaff: correction
          ? draft.issuedByStaff
          : (draft.issuedByStaff ?? (profile.displayName.trim().slice(0, 120) || undefined)),
        lines: draft.lines.map((row) => {
          const carrier = row.bookingIndex ? row.carrier : row.carrier || activeCarrier;
          return {
            ...row,
            carrier,
            issuer: row.issuer || ticketStockIssuer(row.ticketNumber, carrier, carriers),
            supplierTax: row.supplierTax || '0',
          };
        }),
      };
    }
    if (draft.kind === 'sale' && all.data?.branches?.length && !draft.branchId) {
      issue('branchId', 'Select the issuing branch.');
    }
    if (
      !recordingReceipt &&
      !receiptOnly &&
      draft.kind === 'sale' &&
      !draft.supplierId &&
      !routineDraft
    )
      issue('supplierId', 'Select a supplier.');
    const createWalkInCustomer = walkIn && !draft.customerId && canCreateWalkIn;
    if (createWalkInCustomer && matchEnabled && (matches?.length || phoneLookup.data?.hasMore))
      issue('customerId', 'Select the billed customer who matches this phone number.');
    if (draft.kind === 'sale' && !draft.customerId && !createWalkInCustomer)
      issue('customerId', walkIn ? 'Select a direct customer.' : 'Select an agent.');
    const parsed =
      draft.kind === 'sale'
        ? parseSaleDetails(draft, receiptOnly, createWalkInCustomer, recordingReceipt)
        : ticketDraftSchema.safeParse(draft);
    if (!parsed.success) {
      for (const error of parsed.error.issues) {
        const [root, index, name] = error.path;
        if (
          root === 'lines' &&
          typeof index === 'number' &&
          name === 'carrier' &&
          draft.kind === 'sale'
        ) {
          const booking = draft.lines[index]?.bookingIndex;
          issue(
            booking ? 'extraBookings.' + String(booking - 1) + '.carrier' : 'carrier',
            'Select the ticket carrier.',
          );
        } else if (draft.kind === 'receipt' && root === 'businessDate')
          issue('businessDate', 'Enter the payment date.');
        else issues.push(receiptSchemaIssue(error.path, error.message));
      }
    }
    if (
      draft.kind === 'sale' &&
      (!correction || canPlanCollection) &&
      (plan.payments.length || plan.payer)
    ) {
      const result = collectionPlanSchema.safeParse(plan);
      const before = issues.length;
      if (!result.success)
        issues.push(...result.error.issues.map((err) => receiptSchemaIssue(err.path, err.message)));
      plan.payments.forEach((row, index) => {
        const prefix = 'payments.' + String(index) + '.';
        const problem = cardIssue(row);
        if (
          row.card &&
          row.reference?.trim() &&
          plan.payments
            .slice(0, index)
            .some(
              (other) =>
                other.card &&
                other.accountId === row.accountId &&
                other.reference?.trim().toUpperCase() === row.reference?.trim().toUpperCase(),
            )
        )
          issue(prefix + 'reference', 'Use a different terminal reference for each card payment.');
        if (problem) issue(prefix + problem.field, problem.message);
        if (row.valueDate > draft.accountingDate)
          issue(prefix + 'valueDate', 'Choose a transaction date on or before the entry date.');
        if (row.method === 'bank' && !row.reference?.trim())
          issue(prefix + 'reference', 'Enter the bank transaction reference.');
      });
      if (planCustomer !== draft.customerId)
        issue('customerId', 'Confirm the payment for the new billed customer in Payment.');
      if (
        result.success &&
        parsed.success &&
        parsed.data.kind === 'sale' &&
        parseFinancialDecimal(planned).greaterThan(
          totalMoney(parsed.data.lines.map((p) => ticketPrices(p, 'include').sell)),
        )
      ) {
        plan.payments.forEach((_, i) => {
          issue(
            'payments.' + String(i) + '.amount',
            'The intended collection exceeds the selling total.',
          );
        });
      }
      if (canPlanCollection && issues.length > before) openPaymentPlan();
    }
    if (!parsed.success) {
      reportIssues(issues);
      return;
    }
    if (parsed.data.kind === 'receipt') {
      const allocated = totalMoney(parsed.data.allocations.map((row) => row.amount));
      const received = totalMoney(parsed.data.payments.map((row) => row.amount));
      if (paymentDue && parseFinancialDecimal(received).gt(paymentDue)) {
        if (
          !directVoucher.active ||
          !register.data?.canManage ||
          !dueItem ||
          (newPayment && Boolean(planRevision))
        ) {
          setValidation([
            newPayment && planRevision
              ? 'Use a fresh payment to record an excess separately from the saved payment plan.'
              : 'Refresh and check posting access before recording an excess payment.',
          ]);
          return;
        }
        const extra = excessUse(excess);
        if (extra.amount.gt(parseFinancialDecimal(received).minus(paymentDue))) {
          setValidation(['Apply or return up to the extra payment.']);
          return;
        }
      }
      if (collection && parseFinancialDecimal(received).lte(0)) {
        parsed.data.payments.forEach((_, i) => {
          issue('payments.' + String(i) + '.amount', 'Enter a payment greater than zero.');
        });
      }
      if (allocated !== received) {
        parsed.data.allocations.forEach((_, i) => {
          issue(
            'allocations.' + String(i) + '.amount',
            'Allocate the full received amount to open receipts.',
          );
        });
      }
      if (
        new Set(parsed.data.allocations.map((row) => row.itemId)).size !==
        parsed.data.allocations.length
      ) {
        const rows = parsed.data.allocations;
        rows.forEach((row, i) => {
          if (rows.some((r, n) => n !== i && r.itemId === row.itemId))
            issue('allocations.' + String(i) + '.itemId', 'Use each open receipt only once.');
        });
      }
    }
    if (parsed.data.kind === 'sale') {
      if (correction && canPlanCollection && savedPlan?.payments.length && !plan.payments.length) {
        setValidation(['Keep at least one payment on this receipt. Use Refund to return money.']);
        return undefined;
      }
      const seen = new Set<string>();
      const failures: FormIssue[] = [];
      for (const [index, row] of parsed.data.lines.entries()) {
        const key = row.issuer + ':' + row.ticketNumber;
        const label = 'Ticket ' + String(index + 1) + ' — ';
        if (!iurFileId && !sabreObservationId && !hasPassengerName(row.passenger))
          failures.push({
            field: ['lines', index, 'passenger'],
            message: (recordingReceipt ? '' : label) + 'Enter the passenger name.',
          });
        if (seen.has(key))
          failures.push({
            field: ['lines', index, 'ticketNumber'],
            message:
              (recordingReceipt ? '' : label) + 'This issuer and ticket number are repeated.',
          });
        seen.add(key);
        if (parseFinancialDecimal(row.supplierTax).greaterThan(row.cost))
          failures.push({
            field: ['lines', index, 'cost'],
            message:
              (recordingReceipt ? '' : label) + 'Supplier tax must fit within the supplier cost.',
          });
      }
      issues.push(...failures);
    }
    if (issues.length) {
      reportIssues(issues);
      return;
    }
    if (parsed.data.kind === 'sale')
      return {
        ...parsed.data,
        lines: (sources ? primaryTicketFirst(parsed.data.lines) : parsed.data.lines).map((l) =>
          ticketPrices(l, 'include'),
        ),
      };
    return parsed.data;
  }
  const saveDraft = async (draft: TicketDraft) => {
    const checked = validate(draft);
    if (!checked) return;
    const payments =
      checked.kind === 'receipt' ? checked.payments : correction ? [] : plan.payments;
    const duplicate = payments.some((row, i) =>
      [...(collection?.previousPayments ?? []), ...payments.slice(0, i)].some(
        (other) =>
          other.accountId === row.accountId &&
          row.valueDate === other.valueDate &&
          totalMoney([row.amount]) === totalMoney([other.amount]) &&
          (row.reference ?? '').trim().toUpperCase() ===
            (other.reference ?? '').trim().toUpperCase(),
      ),
    );
    if (
      duplicate &&
      !window.confirm(
        'A payment with the same account, date, amount and reference already appears on this receipt. Record another payment?',
      )
    )
      return;
    const createWalkInCustomer = checked.kind === 'sale' && !('customerId' in checked);
    if (
      checked.kind === 'receipt' &&
      paymentDue &&
      parseFinancialDecimal(totalMoney(checked.payments.map((x) => x.amount))).gt(paymentDue)
    ) {
      const result = await command.run('credit-receive', creditPath, {
        action: 'receive',
        receipt: checked,
        expectedDue: paymentDue,
        ...excessUse(excess).values,
      });
      if (result) {
        const received = totalMoney(checked.payments.map((x) => x.amount));
        go(result.id, {
          received,
          extra: parseFinancialDecimal(received).minus(paymentDue).toFixed(4),
        });
      }
      return;
    }
    if (
      applyCredit &&
      (!moneyValue(applyCredit).gt(0) ||
        moneyValue(applyCredit).gt(available) ||
        moneyValue(applyCredit).plus(planned).gt(sell))
    ) {
      setValidation(['Check available credit and the remaining ticket balance.']);
      return;
    }
    const result = await command.run(
      correction ? 'correct-receipt' : documentId ? 'revise' : 'create',
      iurFileId
        ? ticketPath + '/iur/' + iurFileId + '/draft'
        : sabreObservationId
          ? ticketPath + '/sabre/' + sabreObservationId + '/draft'
          : ticketPath + '/documents' + (documentId ? '/' + documentId : ''),
      {
        draft: checked,
        ...(createWalkInCustomer && { createWalkInCustomer: true }),
        ...(recordingReceipt && { recordReceipt: true }),
        ...(applyCredit && { applyCredit }),
        ...(checked.kind === 'receipt' && directVoucher.active && { postVoucher: true }),
        ...(kind === 'sale' &&
          (!correction || canPlanCollection) &&
          plan.payments.length && { collectionPlan: plan }),
        ...(correction && {
          correctReceipt: true,
          customerName: customerName.trim(),
          reason: reason.trim(),
        }),
        ...(kind === 'receipt' &&
          planRevision &&
          planItem && {
            planSource: { saleId: planItem, revision: planRevision, expectedOutstanding },
          }),
        ...(iurFileId && { originalIssueConfirmed: true }),
        ...(documentId && { expectedVersion: correction ? editingVersion : version }),
      },
      documentId ? 'PATCH' : 'POST',
      recordingReceipt && checked.kind === 'sale'
        ? (error) => {
            if (error instanceof ApiError && error.code === 'TICKET_DUPLICATE_OCCURRENCE')
              setDuplicates([...new Set(checked.lines.map((l) => l.ticketNumber))]);
            if (error instanceof ApiError && error.code === 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED') {
              // Re-read without retrying the financial command. The effective policy
              // may have changed while this form was open.
              setValidation(['Checking the purchase sources…']);
              void all.refetch().then(({ data, isError }) => {
                if (!receiptForm.current) return;
                const problems = sourcePostingIssues(
                  checked,
                  isError ? undefined : data?.sourcePosting,
                );
                if (problems.length) reportIssues(problems);
                else
                  setValidation([
                    'Check the source and supplier mapping in Sources Info for the entry date. Nothing was posted.',
                  ]);
              });
              return true;
            }
            const issue = receiptSaveIssue(
              error,
              checked,
              localDay(timezone),
              checked.lines.length,
            );
            if (!issue || !receiptForm.current) return false;
            if (issue.field === 'payments.0.accountId') openPaymentPlan();
            if (issue.field === 'customerPhone' && matchEnabled) void phoneLookup.refetch();
            return showFormIssues(receiptForm.current, [issue]).length === 0;
          }
        : undefined,
    );
    if (result) {
      if (createWalkInCustomer) await refreshAfterChange(ticketPath + '/parties');
      go(result.id);
    }
  };
  function submitReceipt(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setDuplicates([]);
    if (
      draft.kind === 'sale' &&
      canResizeTickets &&
      ticketCountRef.current &&
      ticketCountRef.current.value !== String(draft.lines.length)
    ) {
      ticketCountRef.current.focus();
      return;
    }
    if (draft.kind === 'receipt' && directVoucher.busy) return;
    if (correction && stale) return;
    if (posted && lossIssues.length) {
      reportIssues(lossIssues);
      return;
    }
    if (!pricingReady()) return;
    if (
      posted &&
      draft.kind === 'sale' &&
      startingDraft.kind === 'sale' &&
      initial?.kind === 'sale'
    ) {
      if (sources?.changes.length && !sources.confirmed) {
        reportIssues([{ field: 'sourceConfirmation', message: sourceConfirmation }]);
        return;
      }
      const changes = supplierReview.prepare(edit.changes(draft));
      if (typeof changes === 'string') {
        setValidation([changes]);
        return;
      }
      if (buyerChanged) {
        const originalContact = {
          ...startingDraft,
          customerId: draft.customerId,
          customerPhone: draft.customerPhone,
          secondaryPhone: draft.secondaryPhone,
        };
        if (
          changes.length ||
          customerName !== correction.customer ||
          JSON.stringify(originalContact) !== JSON.stringify(draft)
        ) {
          setValidation(['Save the customer transfer separately from other changes.']);
          return;
        }
        if (!selectedCustomer?.active || !draft.customerId) {
          setValidation(['Choose an active agent or existing walk-in customer.']);
          return;
        }
        if (hasAllocated && !paymentOwner) {
          setValidation(['Confirm who made the existing payment.']);
          return;
        }
        const retained =
          paymentOwner === 'original' ? allocated : paymentOwner === 'split' ? creditKept : '0';
        const parsed = correctionChangeSchema.safeParse({
          kind: 'buyer',
          customerId: draft.customerId,
          retained,
          evidence: hasAllocated ? paymentEvidence : 'No payment recorded',
        });
        if (
          !parsed.success ||
          (paymentOwner === 'split' &&
            (!parseFinancialDecimal(retained).gt(0) ||
              !parseFinancialDecimal(retained).lt(allocated)))
        ) {
          setValidation([
            'Enter payment evidence and a valid credit amount for the original customer.',
          ]);
          return;
        }
        if (reason.trim().length < 10) {
          reportIssues([{ field: 'reason', message: 'Give a reason of at least 10 characters.' }]);
          return;
        }
        setValidation([]);
        edit.setPreview({ changes: [parsed.data], reason });
        return;
      }
      if (changes.length) {
        const other = {
          ...draft,
          lines: draft.lines.map((l, i) => ({
            ...l,
            ...(calculator && {
              pricing: startingDraft.lines[i]?.pricing,
              supplierTax: startingDraft.lines[i]?.supplierTax,
            }),
            cost: startingDraft.lines[i]?.cost,
            sell: startingDraft.lines[i]?.sell,
          })),
        };
        if (
          customerName !== correction.customer ||
          JSON.stringify(other) !== JSON.stringify(startingDraft)
        ) {
          setValidation([
            'Save passenger or journey changes separately from sources, prices and payments. Undo one set of changes before saving.',
          ]);
          return;
        }
        const problems: FormIssue[] = [];
        for (const item of changes) {
          const parsed = correctionChangeSchema.safeParse(item);
          if (parsed.success) continue;
          const index = edit.edits.findIndex((e) => e.change === item);
          const entry = edit.edits[index];
          const line = item.kind === 'included' ? item.line : entry?.line;
          for (const problem of parsed.error.issues) {
            const path = problem.path.map(String).join('.');
            if (item.kind === 'payment') {
              const issue = receiptSchemaIssue(problem.path, problem.message);
              problems.push({
                field: 'voucher.' + item.voucherId + '.' + path,
                message: issue.message ?? problem.message,
              });
            } else if (item.kind === 'fare') {
              problems.push({
                field: ['lines', item.line, path],
                message: 'Enter an amount greater than zero.',
              });
            } else if (line !== undefined && index >= 0) {
              problems.push({
                field: ['lines', line, 'services', index, path],
                message: 'Enter a valid service amount or selection.',
              });
            } else problems.push({ message: 'Check the correction details. ' + problem.message });
          }
        }
        if (reason.trim().length < 10)
          problems.push({ field: 'reason', message: 'Give a reason of at least 10 characters.' });
        if (problems.length) {
          reportIssues(problems);
          return;
        }
        setValidation([]);
        edit.setPreview({ changes, reason });
        return;
      }
      // Keep later service charges in a name-only correction. The editor shows the flight separately.
      void saveDraft({
        ...draft,
        lines: draft.lines.map((l, i) => {
          const original = initial.lines[i];
          if (!original) return l;
          const price = ticketPrices(original, 'exclude');
          return { ...l, cost: price.cost, sell: price.sell };
        }),
      });
      return;
    }
    if (draft.kind === 'receipt' || recordingReceipt || correction) {
      void saveDraft(draft);
    } else if (validate(draft, true)) {
      setSettlementOpen(true);
    }
  }
  const pricedLines = useMemo(
    () => (draft.kind === 'sale' ? draft.lines.map((l) => ticketPrices(l, 'include')) : []),
    [draft],
  );
  const currentLines = posted && draft.kind === 'sale' ? draft.lines.map(edit.gross) : pricedLines;
  const priceErrors =
    draft.kind === 'sale'
      ? currentLines.map((line, i) => {
          const old =
            posted && initial?.kind === 'sale' && initial.accountingDate === draft.accountingDate
              ? initial.lines[i]
              : undefined;
          return receiptPriceError(
            receiptAccess,
            today,
            draft.accountingDate,
            { cost: line.cost, sell: line.sell, sourceId: bookingFor(draft, line).sourceId },
            old && initial?.kind === 'sale'
              ? { cost: old.cost, sell: old.sell, sourceId: bookingFor(initial, old).sourceId }
              : undefined,
          );
        })
      : [];
  const lossIssues = priceErrors.flatMap((message, index) =>
    message ? [{ field: 'lines.' + String(index) + '.sell', message }] : [],
  );
  const sell = totalMoney(
    draft.kind === 'sale'
      ? currentLines.map((row) => row.sell)
      : draft.payments.map((row) => row.amount),
  );
  const displayPrices =
    draft.kind === 'sale' && rate && displayCurrency
      ? currentLines.map((row) => receiptBdtPrice(row.sell, rate))
      : [];
  const displayTotal = sumReceiptBdtPrices(displayPrices);
  const cost = totalMoney(
    draft.kind === 'sale'
      ? currentLines.map((row) => row.cost)
      : draft.allocations.map((row) => row.amount),
  );
  const difference = formatFixedDecimal(subtractFinancialDecimals(sell, cost), 4);
  const title = correction
    ? 'Edit Receipt'
    : draft.kind === 'sale'
      ? documentId
        ? 'Edit sale receipt'
        : 'New Receipt'
      : 'Receive Voucher';
  const firstLine = draft.kind === 'sale' ? draft.lines[0] : undefined;
  const replacePlaceholder =
    draft.kind === 'sale' &&
    draft.lines.length === 1 &&
    firstLine &&
    !ticketHasDetails(firstLine) &&
    !manualFees.has(0);
  const keyField = (name: keyof Omit<TicketDraft, 'kind'>, value: string | undefined) => {
    set({ ...draft, [name]: value });
  };
  const sourceReview =
    sources && (!sources.posted || sources.changes.length > 0) ? sources : undefined;
  const editorActions = (
    <>
      {correction && (
        <Button
          type="button"
          variant="outline"
          disabled={command.working || stale}
          onClick={() => {
            dirty(false);
            editPriceInputs(undefined);
            setPricingIndex(0);
            setManualFees(new Map());
            correction.reset();
          }}
        >
          Reset changes
        </Button>
      )}
      {correction && (
        <Button
          type="button"
          variant="outline"
          disabled={command.working}
          onClick={() => {
            if (confirmWorkspaceNavigation()) {
              dirty(false);
              onSaved?.();
            }
          }}
        >
          Cancel
        </Button>
      )}
      {draft.kind === 'sale' && !recordingReceipt && !correction && (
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
        title={
          (correction ? 'Save Changes' : recordingReceipt ? 'Submit' : directVoucher.label) +
          ' (Ctrl+Enter or Cmd+Enter)'
        }
        disabled={
          stale ||
          directVoucher.busy ||
          command.working ||
          Boolean(command.pending && !command.pending.absent)
        }
      >
        <Save size={16} />{' '}
        {correction
          ? command.working
            ? 'Saving…'
            : 'Save Changes'
          : recordingReceipt
            ? command.working
              ? 'Submitting…'
              : 'Submit'
            : command.working
              ? directVoucher.active
                ? 'Posting…'
                : 'Saving draft…'
              : directVoucher.label}
      </Button>
    </>
  );
  const walkInControl = draft.kind === 'sale' && (
    <>
      <div className="booking-controls">
        <label>
          <input
            type="checkbox"
            checked={walkIn}
            disabled={Boolean(correction ? !canRebill : iurFileId && initial?.customerId)}
            onChange={(e) => {
              const selected = e.target.checked;
              setWalkIn(selected);
              const bookingType =
                !posted && selected && !group && draft.lines.length <= fitPassengerLimit
                  ? 'FIT'
                  : draft.bookingType;
              if (bookingType !== draft.bookingType) set({ ...draft, bookingType });
              if (
                (customer || matchedCustomer) &&
                ((customer?.kind ?? 'direct') === 'direct') !== selected
              ) {
                phoneSelection.current = undefined;
                set({ ...draft, bookingType, customerId: '', customerPhone: undefined });
              }
            }}
          />
          Walk-in customer
        </label>
        {(['FIT', 'GROUP'] as const).map((type) => (
          <label key={type}>
            <input
              type="radio"
              name="bookingType"
              value={type}
              checked={draft.bookingType === type}
              disabled={type === 'FIT' && draft.lines.length > fitPassengerLimit}
              onChange={() => {
                set({
                  ...draft,
                  bookingType: type,
                  groupName: type === 'GROUP' ? draft.groupName : undefined,
                });
              }}
            />
            {type === 'FIT' ? 'FIT' : 'Group'}
          </label>
        ))}
      </div>
      {(sabreObservationId ?? iurFileId) && !group && draft.lines.length > fitPassengerLimit && (
        <small role="alert">
          This import has {draft.lines.length} tickets. Select Group and enter a group name.
        </small>
      )}
      {group && (
        <label className="receipt-group-name">
          Group name *
          <input
            name="groupName"
            data-validation-field="groupName"
            aria-label="Group name"
            maxLength={80}
            aria-required={
              !(
                documentId &&
                initial?.kind === 'sale' &&
                initial.bookingType === 'GROUP' &&
                !initial.groupName
              )
            }
            placeholder="e.g. Winter tour"
            value={draft.groupName ?? ''}
            onChange={(event) => {
              set({ ...draft, groupName: event.target.value });
            }}
          />
        </label>
      )}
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
        title={collection ? 'Receive payment · ' + collection.number : title}
        icon={draft.kind === 'sale' ? <ReceiptText size={23} aria-hidden /> : undefined}
        subtitle={
          (draft.kind === 'sale' ? transactionLabel('sale') + ' · ' : '') +
          company.legalName +
          ' · ' +
          currency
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
      {duplicates.length > 0 && draft.kind === 'sale' && (
        <Notice title="Ticket already recorded" tone="warning">
          Check receipt history in a new tab before submitting again.{' '}
          {duplicates.map((ticket) => (
            <WorkspaceLink
              key={ticket}
              className="text-link"
              target="_blank"
              rel="noopener noreferrer"
              href={base + '/ticketing?ticket=' + encodeURIComponent(ticket)}
            >
              {' '}
              {ticket}{' '}
            </WorkspaceLink>
          ))}
        </Notice>
      )}
      {all.error && <Failure error={all.error} />}
      {receiptOptions.error && (
        <div className="stack">
          <Failure error={receiptOptions.error} />
          <div>
            <Button variant="outline" onClick={() => void receiptOptions.refetch()}>
              Retry loading receipt options
            </Button>
          </div>
        </div>
      )}
      {recordingReceipt && sourceIssues.length > 0 && (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <span>Check the highlighted purchase sources.</span>
          {showMasters && allowsSection(caps.sectionAccess, '/master-entry/supplier') && (
            <WorkspaceLink
              className="text-link"
              href={base + '/master-entry/supplier'}
              target="_blank"
              rel="noopener noreferrer"
            >
              Check supplier mapping ↗
            </WorkspaceLink>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={all.isFetching}
            onClick={() => {
              void all.refetch();
            }}
          >
            Recheck sources
          </Button>
        </div>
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
        ref={receiptForm}
        noValidate={recordingReceipt}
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
              {correction && (
                <Panel title={'Correct ' + (documentNumber ?? 'receipt')}>
                  <div className="receipt-edit-fields">
                    <label>
                      Billed customer name
                      <input
                        required
                        maxLength={120}
                        readOnly={buyerChanged}
                        value={buyerChanged ? (selectedCustomer?.name ?? '') : customerName}
                        onChange={(e) => {
                          setCustomerName(e.target.value);
                          dirty(true);
                        }}
                      />
                    </label>
                    <label>
                      Reason for correction
                      <input
                        required
                        minLength={10}
                        maxLength={300}
                        data-validation-field="reason"
                        value={reason}
                        placeholder="What changed and why?"
                        onChange={(e) => {
                          setReason(e.target.value);
                          dirty(true);
                        }}
                      />
                    </label>
                    {buyerChanged && (
                      <>
                        <div>
                          <strong>Reassign receipt</strong>
                          <p>
                            {correction.customer} →{' '}
                            {selectedCustomer?.name ?? 'Choose a customer below'}
                          </p>
                        </div>
                        {hasAllocated && (
                          <>
                            <label>
                              Payment · {currency} {exact(allocated)}
                              <select
                                required
                                value={paymentOwner}
                                onChange={(e) => {
                                  setPaymentOwner(e.target.value);
                                }}
                              >
                                <option value="">Confirm payment owner</option>
                                <option value="new">Move all with receipt</option>
                                <option value="original">
                                  Keep all as original customer credit
                                </option>
                                <option value="split">Split between customers</option>
                              </select>
                            </label>
                            {paymentOwner === 'split' && (
                              <label>
                                Credit to keep with {correction.customer}
                                <input
                                  inputMode="decimal"
                                  required
                                  value={creditKept}
                                  onChange={(e) => {
                                    setCreditKept(e.target.value);
                                  }}
                                />
                              </label>
                            )}
                            <label>
                              Payment evidence
                              <input
                                required
                                maxLength={120}
                                placeholder="Voucher or confirmation reference"
                                value={paymentEvidence}
                                onChange={(e) => {
                                  setPaymentEvidence(e.target.value);
                                }}
                              />
                            </label>
                          </>
                        )}
                        <small>Review required. Cash and bank balances stay unchanged.</small>
                      </>
                    )}
                    {!buyerChanged && (
                      <p className="muted">
                        Names and phone apply to this receipt only.
                        {posted
                          ? settledLines.length > 0
                            ? ' Paid ticket costs are locked. Confirm the payment recipient when changing the source.'
                            : ' Edit ticket sources, fares and payments below. Supplier changes need independent approval.'
                          : correction.canAdjustAmounts
                            ? ' Saving posts the difference and keeps the original journal.'
                            : ' Financial fields are read-only for this receipt.'}
                      </p>
                    )}
                    {stale && !command.working && (
                      <p role="alert" className="field-error">
                        This receipt changed. Close the editor and reopen it to review the latest
                        version.
                      </p>
                    )}
                  </div>
                </Panel>
              )}
              <Panel title="Receipt Details" icon={<ReceiptText size={18} aria-hidden />}>
                <div className="receipt-detail-body">
                  {recordingReceipt && (moneyValue(available).gt(0) || applyCredit) && (
                    <div className="credit-box credit-grid">
                      <strong>
                        Available credit · {currency} {exact(available)}
                      </strong>
                      <label>
                        Use credit
                        <input
                          inputMode="decimal"
                          value={applyCredit}
                          placeholder="0.00"
                          onChange={(e) => {
                            useAmount({ key: creditKey, value: e.target.value });
                          }}
                        />
                      </label>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          const due = moneyValue(sell).minus(planned);
                          useAmount({
                            key: creditKey,
                            value: due.lte(0) ? '' : due.gt(available) ? available : due.toFixed(4),
                          });
                        }}
                      >
                        Use available
                      </Button>
                      <span>
                        Due after ·{' '}
                        {exact(
                          moneyValue(sell).minus(planned).minus(moneyValue(applyCredit)).toFixed(4),
                        )}
                      </span>
                    </div>
                  )}
                  <div className="receipt-section-row receipt-section-entry">
                    <section className="receipt-group">
                      <h3>
                        <Building2 size={15} aria-hidden /> Branch &amp; Source
                      </h3>
                      <div className="receipt-group-fields receipt-branch-fields">
                        <SearchSelect
                          label="Issuing branch"
                          disabled={Boolean(correction) || branches.length <= 1}
                          validationField="branchId"
                          placeholder="Select branch"
                          searchHint="Branch name or code"
                          options={branches.map(({ id, code, name }) => ({
                            id,
                            label: code + ' - ' + name,
                          }))}
                          value={branch}
                          allowClear={false}
                          pending={all.isFetching}
                          onSelect={(branchId) => {
                            set({ ...draft, branchId: branchId || undefined });
                          }}
                        />
                        <div className="receipt-source-control">
                          <SearchSelect
                            label={
                              sources?.posted && draft.extraBookings
                                ? 'Source · booking 1 *'
                                : 'Source *'
                            }
                            disabled={
                              Boolean(correction) &&
                              (!sources?.posted ||
                                sources.primary.some((i) => sources.locked.has(i)))
                            }
                            ariaLabel="Source"
                            validationField="sourceId"
                            placeholder={
                              sources?.mixed ? 'Multiple · see tickets' : 'Select source'
                            }
                            searchHint="Search by source name"
                            value={
                              sources?.posted
                                ? sources.mixed
                                  ? ''
                                  : (sources.primarySource ?? '')
                                : (draft.sourceId ??
                                  (draft.purchaseSource ? savedSourceOption : ''))
                            }
                            options={[
                              ...sourceChoices(
                                historicSource ? [historicSource, ...sourceOptions] : sourceOptions,
                              ),
                              ...(savedSourceName
                                ? [{ id: savedSourceOption, label: 'Saved · ' + savedSourceName }]
                                : []),
                            ]}
                            pending={showMasters && receiptOptions.isFetching}
                            onSelect={(sourceId) => {
                              if (sources?.posted) {
                                sources.assign(
                                  new Set(sources.primary),
                                  sources.ids.indexOf(sourceId),
                                );
                                return;
                              }
                              if (sourceId === draft.sourceId) return;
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
                          />
                          {recordingReceipt && (
                            <button
                              type="button"
                              className="add-ticket-source"
                              onClick={() => {
                                set(addSource(draft));
                                focusNewSource();
                              }}
                              aria-label="Add source"
                              title="Add another source or PNR to this receipt"
                            >
                              <Plus size={13} aria-hidden /> Add source
                            </button>
                          )}
                        </div>
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3>
                        <ReceiptText size={15} aria-hidden /> Receipt
                      </h3>
                      <div className="receipt-group-fields receipt-number-fields">
                        <label>
                          Receipt number
                          <input
                            aria-label="Receipt number"
                            readOnly
                            value={
                              documentNumber ?? (recordingReceipt ? 'On submission' : 'On posting')
                            }
                          />
                        </label>
                        {!captureCustomerPhone && walkInControl}
                      </div>
                    </section>
                    {captureCustomerPhone && (
                      <div className="receipt-group-fields receipt-contact-fields">
                        <div className="contact-primary">
                          <ReceiptPhone
                            label="Customer phone"
                            field="customerPhone"
                            country={primaryCountry}
                            value={
                              draft.customerPhone === undefined
                                ? (customerRecordPhone ?? '')
                                : (draft.customerPhone ?? '')
                            }
                            onChange={(customerPhone, code) => {
                              setPrimaryCountry(code);
                              const automatic = phoneSelection.current;
                              if (
                                automatic?.id === draft.customerId &&
                                customerPhone?.trim() !== typedPhone
                              ) {
                                phoneSelection.current = undefined;
                                set({ ...draft, customerPhone, customerId: '' });
                              } else set({ ...draft, customerPhone });
                            }}
                          />
                          {matchEnabled &&
                            (phoneLookup.isFetching ||
                              matches !== undefined ||
                              phoneLookup.error) && (
                              <small role="status">
                                {phoneLookup.isFetching
                                  ? 'Looking for a cash customer…'
                                  : matchedCustomer
                                    ? (matchedCustomer.hasReceipts
                                        ? 'Returning customer · '
                                        : 'Customer found · ') + matchedCustomer.name
                                    : matches?.length
                                      ? matches.length > 1 || phoneLookup.data?.hasMore
                                        ? 'Several customers share this number. Choose the billed customer.'
                                        : 'Customer found · ' + (matches[0]?.name ?? '')
                                      : phoneLookup.error
                                        ? 'Customer lookup is unavailable. You can select a billed customer.'
                                        : 'No cash customer found for this number.'}
                              </small>
                            )}
                          {matches && matches.length > 0 && (
                            <CustomerRecognition
                              matches={matches}
                              base={base}
                              selected={draft.customerId}
                              onSelect={(id) => {
                                phoneSelection.current = { id };
                                setWalkIn(true);
                                setPaymentEvidence('');
                                setCreditKept('');
                                set({ ...draft, customerId: id });
                              }}
                            />
                          )}
                          {matchedCustomer && caps.permissions.includes('travel.master.manage') && (
                            <WorkspaceLink
                              className="text-link"
                              target="_blank"
                              rel="noreferrer"
                              href={
                                base +
                                '/master-entry/customer?search=' +
                                encodeURIComponent(matchedCustomer.code)
                              }
                            >
                              Manage customer
                            </WorkspaceLink>
                          )}
                        </div>
                        {(journey.multi || draft.extraBookings) && (
                          <ReceiptPhone
                            label="Second phone"
                            field="secondaryPhone"
                            country={alternateCountry}
                            value={draft.secondaryPhone ?? ''}
                            onChange={(secondaryPhone, code) => {
                              setSecondCountry(code);
                              set({ ...draft, secondaryPhone });
                            }}
                          />
                        )}
                        {walkInControl}
                      </div>
                    )}
                    <section className="receipt-group">
                      <h3>
                        <CalendarDays size={15} aria-hidden /> Dates
                      </h3>
                      <div className="receipt-group-fields receipt-date-fields">
                        {input(
                          'Accounting date',
                          draft.accountingDate,
                          (accountingDate) => {
                            set({
                              ...draft,
                              accountingDate,
                              backdateReason:
                                accountingDate < today ? draft.backdateReason : undefined,
                              businessDate:
                                draft.businessDate === draft.accountingDate
                                  ? accountingDate
                                  : draft.businessDate,
                            });
                          },
                          {
                            date: true,
                            readOnly: Boolean(correction) || dateWindow.readOnly,
                            min: correction ? undefined : dateWindow.min,
                            max: correction ? undefined : dateWindow.max,
                            caption: 'Entry date',
                            field: 'accountingDate',
                          },
                        )}
                        <label>
                          Fiscal year
                          <input
                            aria-label="Fiscal year"
                            readOnly
                            value={year?.code ?? ''}
                            title={
                              year
                                ? accountingDay(year.startDate) +
                                  ' \u2013 ' +
                                  accountingDay(year.endDate)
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
                          { date: true, caption: 'Travel date *', field: 'travelDate' },
                        )}
                        {!correction && dateWindow.readOnly && draft.accountingDate !== today && (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              set({
                                ...draft,
                                accountingDate: today,
                                businessDate: today,
                                backdateReason: undefined,
                              });
                            }}
                          >
                            Use today
                          </Button>
                        )}
                        {recordingReceipt &&
                          draft.accountingDate &&
                          draft.accountingDate < today && (
                            <label style={{ gridColumn: '1/-1' }}>
                              Backdate reason *
                              <input
                                required
                                minLength={10}
                                maxLength={500}
                                data-validation-field="backdateReason"
                                value={draft.backdateReason ?? ''}
                                onChange={(e) => {
                                  set({ ...draft, backdateReason: e.target.value });
                                }}
                              />
                            </label>
                          )}
                      </div>
                    </section>
                  </div>
                  <div className="receipt-section-row receipt-section-party">
                    <section className="receipt-group">
                      <h3>
                        <Users size={15} aria-hidden /> Agent &amp; Balance
                      </h3>
                      <div className="receipt-group-fields receipt-party-fields">
                        <ReceiptCustomerPicker
                          key={walkIn ? 'cash' : 'agent'}
                          walkIn={walkIn}
                          selected={selectedCustomer}
                          choices={all.data?.customers}
                          phoneMatches={matches}
                          canCreate={canCreateWalkIn && !posted}
                          disabled={Boolean(
                            correction ? !canRebill : iurFileId && initial?.customerId,
                          )}
                          onSelect={(party) => {
                            setPickedCustomer(party);
                            setPaymentOwner('');
                            setPaymentEvidence('');
                            setCreditKept('');
                            const selectedByPhone =
                              party && matches?.some((match) => match.id === party.id);
                            phoneSelection.current = selectedByPhone ? { id: party.id } : undefined;
                            if (party) setWalkIn(party.kind === 'direct');
                            set({
                              ...draft,
                              customerId: party?.id ?? '',
                              customerPhone: posted
                                ? party?.id === initial?.customerId && initial?.kind === 'sale'
                                  ? initial.customerPhone
                                  : saleCustomerPhoneSchema.safeParse(party?.phone).data
                                : selectedByPhone
                                  ? draft.customerPhone
                                  : undefined,
                              ...(posted && {
                                secondaryPhone:
                                  party?.id === initial?.customerId && initial?.kind === 'sale'
                                    ? initial.secondaryPhone
                                    : undefined,
                              }),
                              lines: draft.lines,
                            });
                          }}
                        />
                        <label>
                          Limit balance
                          <input
                            readOnly
                            value={
                              availableCredit ? currency + ' ' + exact(availableCredit) : '\u2014'
                            }
                          />
                        </label>
                        {showProfit && (
                          <label>
                            Sale margin
                            <input
                              readOnly
                              value={currency + ' ' + summaryMoney(difference, currency)}
                            />
                          </label>
                        )}
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3>
                        <Route size={15} aria-hidden /> Route &amp; Sector
                      </h3>
                      <div className="receipt-group-fields receipt-route-fields">
                        <RouteFields
                          journey={draft}
                          options={itinerary}
                          pending={showMasters && receiptOptions.isFetching}
                          onChange={(fields, code) => {
                            if (code === undefined) {
                              set({ ...draft, ...fields });
                              return;
                            }
                            applyCarrier(
                              {
                                ...draft,
                                ...fields,
                                secondaryPhone:
                                  draft.extraBookings || receiptRoute(fields.sector).multi
                                    ? draft.secondaryPhone
                                    : undefined,
                              },
                              code,
                            );
                          }}
                        />
                      </div>
                    </section>
                  </div>
                  <div className="receipt-section-row receipt-section-reference">
                    <section className="receipt-group">
                      <h3>
                        <Tag size={15} aria-hidden /> Ticket Meta
                      </h3>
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
                        <CarrierField
                          options={itinerary}
                          pending={showMasters && receiptOptions.isFetching}
                          value={activeCarrier}
                          locked={Boolean(routeCarrier)}
                          onSelect={(code) => {
                            applyCarrier(draft, code);
                          }}
                        />
                        {input(
                          'PNR',
                          draft.pnr,
                          (pnr) => {
                            set({ ...draft, pnr });
                          },
                          { caption: 'PNR *', field: 'pnr' },
                        )}
                        <TicketCount
                          key={String(group) + '-' + String(draft.lines.length)}
                          count={draft.lines.length}
                          group={group}
                          locked={!canResizeTickets}
                          inputRef={ticketCountRef}
                          resize={resizeTickets}
                        />
                        {input(
                          'Invoice reference',
                          draft.invoiceReference ?? '',
                          (invoiceReference) => {
                            set({ ...draft, invoiceReference: invoiceReference || undefined });
                          },
                          { caption: 'Tax invoice reference', field: 'invoiceReference' },
                        )}
                        <label className="sale-receipt-note">
                          Note
                          <textarea
                            aria-label="Notes"
                            data-validation-field="notes"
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
              {draft.extraBookings && (
                <BookingSections
                  resetSelection={sources?.reset}
                  itinerary={itinerary}
                  primaryCarrier={activeCarrier}
                  pending={showMasters && receiptOptions.isFetching}
                  sale={draft}
                  options={receiptOptions.data}
                  selectPage={(n) => {
                    setTicketPage(Math.floor(n / pageSize));
                  }}
                  locked={!recordingReceipt}
                  blank={line}
                  issuer={(ticket, code) => ticketStockIssuer(ticket, code, carriers)}
                  set={set}
                />
              )}
              <Panel
                title="Ticket Details"
                icon={<Ticket size={19} aria-hidden />}
                aside={
                  <div className="ticket-header-actions">
                    {canAddService && (
                      <Button
                        type="button"
                        variant="outline"
                        aria-haspopup="dialog"
                        onClick={() => {
                          openServices({});
                        }}
                      >
                        <Luggage size={15} /> Add ancillary
                      </Button>
                    )}
                    {!correction && !sabreObservationId && !iurFileId && (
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
                      disabled={!canResizeTickets || draft.lines.length >= limit}
                      onClick={(event) => {
                        const trigger = event.currentTarget;
                        resizeTickets(draft.lines.length + 1);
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
                      <Plus size={15} />{' '}
                      {draft.extraBookings ? 'Add ticket to booking 1' : 'Add ticket'}
                    </Button>
                    {(!!lockedQuote || prefs.enabled) && (
                      <div
                        className="ticket-bdt-rate ticket-display"
                        aria-label="Receipt display currency"
                      >
                        {!lockedQuote && !correction && (
                          <select
                            aria-label="Ticket display currency"
                            value={displayCurrency}
                            onChange={(e) => {
                              chooseCurrency(e.target.value);
                              changeRate({ pair: '', value: '' });
                            }}
                          >
                            <option value="">Hide currency</option>
                            {codes.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        )}
                        {displayCurrency && (
                          <>
                            <span
                              aria-live="polite"
                              aria-label={displayCurrency + ' exchange rate'}
                            >
                              {currency !== displayCurrency && (
                                <b>{displayCurrency} exchange rate </b>
                              )}
                              {currency === displayCurrency
                                ? 'Prices in ' + currency
                                : rate && rateDate
                                  ? '1 ' +
                                    currency +
                                    ' = ' +
                                    parseFinancialDecimal(rate, 'EXCHANGE_RATE').toFixed() +
                                    ' ' +
                                    displayCurrency +
                                    ' · ' +
                                    accountingDay(rateDate) +
                                    (manual || lockedQuote?.manual ? ' · Manual' : '')
                                  : invalidRate
                                    ? 'Enter a positive rate'
                                    : effective.isFetching
                                      ? 'Loading rate'
                                      : effective.error
                                        ? 'Rate unavailable'
                                        : mayReadBdtRate
                                          ? 'No ' + displayCurrency + ' rate for the entry date'
                                          : 'Rate access required'}
                            </span>
                            {manualAllowed && (
                              <input
                                inputMode="decimal"
                                placeholder="Auto rate"
                                aria-label="Manual exchange rate"
                                aria-invalid={invalidRate}
                                value={manual}
                                onChange={(e) => {
                                  changeRate({ pair, value: e.target.value });
                                }}
                              />
                            )}
                            {mayReadBdtRate && !lockedQuote && (
                              <WorkspaceLink
                                href={currencySettingsHref(
                                  base,
                                  currency,
                                  displayCurrency === currency
                                    ? currency === 'BDT'
                                      ? 'MYR'
                                      : 'BDT'
                                    : displayCurrency,
                                  draft.accountingDate,
                                )}
                              >
                                Manage currencies
                              </WorkspaceLink>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                }
              >
                {canResizeTickets && (
                  <PasteTickets
                    group={group}
                    panelId={pastePanelId}
                    open={pasteOpen}
                    close={() => {
                      setPasteOpen(false);
                      pasteTrigger.current?.focus();
                    }}
                    existing={replacePlaceholder ? [] : draft.lines}
                    append={(lines) => {
                      if (replacePlaceholder) setManualFees(new Map());
                      setTicketPage(
                        Math.floor((replacePlaceholder ? 0 : draft.lines.length) / pageSize),
                      );
                      set({
                        ...draft,
                        lines: [
                          ...(replacePlaceholder ? [] : draft.lines),
                          ...(calculator
                            ? lines.map((l) => ({ ...l, cost: '', sell: '', supplierTax: '0' }))
                            : lines),
                        ],
                      });
                    }}
                  />
                )}
                <div className="receipt-passenger-status">
                  <strong aria-live="polite">
                    {group ? 'Group' : (draft.bookingType ?? 'Unclassified')} ·{' '}
                    {passengerCount(draft.lines).toLocaleString(edition.locale)}
                    {!group && draft.bookingType ? '/9' : ''}{' '}
                    {passengerCount(draft.lines) === 1 ? 'passenger' : 'passengers'}
                    {draft.extraBookings && ' · ' + String(draft.lines.length) + ' tickets'}
                  </strong>
                  {numberWarning && draft.lines.some((r) => !r.ticketNumber) && (
                    <span role="alert">{numberWarning}</span>
                  )}
                  {repeated ? (
                    <span role="alert">Duplicate ticket {repeated.ticketNumber}</span>
                  ) : existingNumber ? (
                    <span role="alert">
                      Ticket {lookupTicket} already appears on another receipt.
                    </span>
                  ) : null}
                  {pageCount > 1 && (
                    <nav aria-label="Ticket pages">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={page === 0}
                        onClick={() => {
                          setTicketPage(page - 1);
                        }}
                      >
                        Previous
                      </Button>
                      <span>
                        {pageStart + 1}–{Math.min(pageStart + pageSize, draft.lines.length)} of{' '}
                        {draft.lines.length}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={page === pageCount - 1}
                        onClick={() => {
                          setTicketPage(page + 1);
                        }}
                      >
                        Next
                      </Button>
                    </nav>
                  )}
                </div>
                {sources && (
                  <SourceToolbar
                    selection={sources}
                    start={pageStart}
                    count={Math.min(pageSize, draft.lines.length - pageStart)}
                    total={draft.lines.length}
                  />
                )}
                <div
                  className={
                    'ticket-sale-grid' +
                    (sources ? ' ticket-source-grid' : '') +
                    (!displayCurrency ? ' no-fx' : '')
                  }
                  role="table"
                  aria-label="Ticket lines"
                >
                  <div className="sale-ticket-headings" role="row">
                    <span role="columnheader">No.</span>
                    <span role="columnheader">Type</span>
                    <span role="columnheader">Ticket number *</span>
                    {sources && <span role="columnheader">Source *</span>}
                    <span role="columnheader">Prefix</span>
                    <span role="columnheader">Passenger name *</span>
                    {displayCurrency && <span role="columnheader">{displayCurrency} price</span>}
                    <span role="columnheader">Cost *</span>
                    <span role="columnheader">Sell price *</span>
                    <span role="columnheader">Actions</span>
                  </div>
                  <div role="rowgroup">
                    {draft.lines.slice(pageStart, pageStart + pageSize).map((row, offset) => {
                      const index = pageStart + offset;
                      return (
                        <Fragment key={index}>
                          {!sources && draft.extraBookings && (
                            <div className="ticket-booking-tag" role="row">
                              <span role="cell">
                                Booking {(row.bookingIndex ?? 0) + 1} ·{' '}
                                {bookingFor(draft, row).purchaseSource} ·{' '}
                                {bookingFor(draft, row).pnr} · {row.carrier}
                              </span>
                            </div>
                          )}
                          <SaleTicketRow
                            priceError={priceErrors[index]}
                            priceSelected={!!calculator && index === activePrice}
                            pickPrice={calculator ? pickPrice : undefined}
                            manualFee={manualFees.get(index)}
                            onManualFee={setManualFee}
                            sourceCell={
                              sources && (
                                <TicketSourceCell selection={sources} row={row} index={index} />
                              )
                            }
                            selector={
                              sources && (
                                <input
                                  type="checkbox"
                                  aria-label={'Select ticket ' + String(index + 1)}
                                  checked={sources.selected.has(index)}
                                  disabled={sources.locked.has(index)}
                                  onChange={(e) => {
                                    sources.toggle([index], e.target.checked);
                                  }}
                                />
                              )
                            }
                            row={row}
                            index={index}
                            displayCurrency={displayCurrency}
                            displayPrice={displayPrices[index]}
                            canEditPrefix={!iurFileId && !sabreObservationId}
                            settledCost={settledLines.includes(index)}
                            frozenPrices={
                              !!calculator || Boolean(correction && !correction.canAdjustAmounts)
                            }
                            canRemove={
                              canResizeTickets &&
                              (!draft.extraBookings ||
                                !!row.bookingIndex ||
                                draft.lines.filter((l) => !l.bookingIndex).length > 1) &&
                              (draft.lines.length > 1 ||
                                ticketHasDetails(row) ||
                                manualFees.has(index))
                            }
                            onChange={changeTicket}
                            onService={canAddService ? openServices : undefined}
                            onRemove={(position) => {
                              if (!canResizeTickets) return;
                              if (priceInputs) {
                                setValidation([
                                  'Apply or discard your calculator changes before removing this ticket.',
                                ]);
                                return;
                              }
                              if (
                                (ticketHasDetails(row) || manualFees.has(position)) &&
                                !window.confirm(
                                  'Remove ticket ' +
                                    String(position + 1) +
                                    ' and all its entered details?',
                                )
                              )
                                return;
                              sources?.reset();
                              checkNumber((i) => (i > position ? i - 1 : i === position ? 0 : i));
                              removeTicket(position);
                            }}
                            onPrint={(position) => {
                              const ticket = draft.lines[position];
                              if (!ticket) return;
                              printTicket({
                                ticket: { ...edit.gross(ticket, position), ticketNumber: '' },
                                companyName: company.legalName,
                                status: 'draft',
                                documentNumber,
                                route:
                                  bookingFor(draft, ticket).route ??
                                  bookingFor(draft, ticket).sector,
                                travelDate: bookingFor(draft, ticket).travelDate,
                                pnr: '',
                                currency,
                              });
                            }}
                          />
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
                {supplierReview.content}
                {posted ? (
                  <PostedServices edit={edit} start={pageStart} end={pageStart + pageSize} />
                ) : (
                  <ServiceLines
                    currency={currency}
                    lines={draft.lines.slice(pageStart, pageStart + pageSize)}
                    offset={pageStart}
                    edit={canAddService ? openServices : undefined}
                    remove={(i, items) => {
                      changeTicket(i, { ancillaries: items.length ? items : undefined });
                    }}
                  />
                )}
                {multiSale && sourceReview && (
                  <div className="receipt-source-check">
                    <SupplierSummary
                      sale={multiSale}
                      links={links}
                      assignments={sourceReview.summary}
                      review={sourceReview}
                      canSeeCost={caps.permissions.includes('travel.ticketing.cost')}
                      pricedLines={currentLines}
                    />
                  </div>
                )}
                <div className="ticket-sale-action">
                  {correction?.canAdjustAmounts && initial?.kind === 'sale' && (
                    <small className="muted" aria-live="polite">
                      {draft.currency} · Sell {exact(totalMoney(initial.lines.map((p) => p.sell)))}{' '}
                      → {exact(sell)} · Cost {exact(totalMoney(initial.lines.map((p) => p.cost)))} →{' '}
                      {exact(cost)}
                      {(canPlanCollection || posted) &&
                        ' · Collected ' +
                          exact(correction.collected ?? '0') +
                          ' → ' +
                          exact(planned)}
                    </small>
                  )}
                  {recordingReceipt && canPlanCollection && (
                    <small className="muted" aria-live="polite">
                      {plan.payments.length
                        ? 'Payment entered · ' + draft.currency + ' ' + exact(planned)
                        : !creditPreview && 'No payment entered'}
                      {creditPreview &&
                        (plan.payments.length ? ' · ' : '') +
                          'Use credit · ' +
                          draft.currency +
                          ' ' +
                          exact(creditPreview)}
                    </small>
                  )}
                  {editorActions}
                </div>
                {serviceTarget && canAddService && (
                  <ServiceEditor
                    target={serviceTarget}
                    lines={draft.lines}
                    currency={currency}
                    close={() => {
                      openServices(undefined);
                    }}
                    apply={(lines) => {
                      set({ ...draft, lines });
                      openServices(undefined);
                    }}
                  />
                )}
              </Panel>
            </div>
            <SaleEntryRail
              calculator={
                calculator
                  ? {
                      rule: calculator,
                      active: activePrice,
                      select: pickPrice,
                      routes: routeOptions,
                      inputs: priceInputs,
                      edit: editPriceInputs,
                      fees: manualFees,
                      apply: (prices, fee) => {
                        setManualFees((previous) => {
                          const next = new Map(previous);
                          for (const i of prices.keys()) {
                            if (fee === undefined) next.delete(i);
                            else next.set(i, fee);
                          }
                          return next;
                        });
                        set({
                          ...draft,
                          lines: draft.lines.map((r, i) => {
                            const price = prices.get(i);
                            return price ? { ...r, ...price } : r;
                          }),
                        });
                      },
                    }
                  : undefined
              }
              showFee={showFee}
              showProfit={showProfit}
              frozenPrices={Boolean(
                correction && (!correction.canAdjustAmounts || settledLines.length > 0),
              )}
              posted={posted ? edit : undefined}
              draft={posted ? { ...draft, lines: draft.lines.map(edit.withIncluded) } : draft}
              planned={planned}
              credit={creditPreview}
              displayTotal={displayTotal}
              displayCurrency={displayCurrency}
              bookingRoutes={routeOptions}
              manualFees={manualFees}

              receivingAccount={
                canPlanCollection && (
                  <SaleReceivingAccount
                    payment={plan.payments[0]}
                    currency={draft.currency}
                    accountingDate={draft.accountingDate}
                    valueDate={draft.businessDate}
                    onSelect={(payment) => {
                      updatePlan({ ...plan, payments: [payment, ...plan.payments.slice(1)] });
                      setPaymentPlanOpen(true);
                      requestAnimationFrame(() => {
                        paymentPlan.current
                          ?.querySelector<HTMLInputElement>('[aria-label="Payment amount 1"]')
                          ?.focus();
                      });
                    }}
                  />
                )
              }
              currency={currency}
              sell={sell}
              cost={cost}
              applyAll={
                recordingReceipt && canResizeTickets
                  ? (prices, fee) => {
                      const priced = priceEveryTicket(draft.lines, prices, fee);
                      setManualFees(priced.fees);
                      set({ ...draft, lines: priced.lines });
                    }
                  : undefined
              }
              apply={(index, prices, fee) => {
                setManualFee(index, fee);
                set({
                  ...draft,
                  lines: changeRow(
                    draft.lines,
                    index,
                    posted ? { sell: prices.sell, cost: prices.cost } : prices,
                  ),
                });
              }}
            >
              {multiSale && !sourceReview && caps.permissions.includes('travel.ticketing.cost') && (
                <SupplierSummary
                  canSeeCost
                  sale={multiSale}
                  links={links}
                  assignments={sources?.summary}
                  pricedLines={currentLines}
                />
              )}
              {posted && (
                <PostedPayments
                  edit={edit}
                  currency={currency}
                  day={today}
                  base={base}
                  focus={correction.focusVoucher}
                />
              )}
              {canPlanCollection && plan.payments.length > 0 && (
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
                    preservePayment={Boolean(correction && savedPlan?.payments.length)}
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
        ) : collection && itemId ? (
          <div className="stack">
            <div className="actions panel-actions">
              <strong>{collection.customer}</strong>
              {dueItem && existingCredit && positive(existingCredit.available) && (
                <WorkspaceLink
                  className="text-link"
                  href={creditLink(base, dueItem.partyId, dueItem.branchId, 'apply', dueItem.id)}
                >
                  Use credit · {currency} {exact(existingCredit.available)}
                </WorkspaceLink>
              )}
              <span>
                Due · {currency} {exact(collection.due)}
              </span>
              <span>Receiving · {exact(sell)}</span>
              <span>
                Applied ·{' '}
                {exact(parseFinancialDecimal(sell).gt(collection.due) ? collection.due : sell)}
              </span>
              <strong>
                Due after ·{' '}
                {exact(
                  parseFinancialDecimal(sell).gte(collection.due)
                    ? '0.0000'
                    : parseFinancialDecimal(collection.due).minus(sell).toFixed(4),
                )}
              </strong>
              {parseFinancialDecimal(sell).gt(collection.due) && (
                <strong>
                  Extra · {exact(parseFinancialDecimal(sell).minus(collection.due).toFixed(4))}
                </strong>
              )}
            </div>
            <TenderRows
              rows={draft.payments}
              currency={draft.currency}
              accountingDate={draft.accountingDate}
              valueDate={draft.businessDate}
              balance={collection.due}
              base={base}
              onRows={(payments) => {
                set({
                  ...draft,
                  payments,
                  allocations: [{ itemId, amount: totalMoney(payments.map((row) => row.amount)) }],
                });
              }}
            />
            {parseFinancialDecimal(sell).gt(collection.due) && (
              <ExcessChoice
                data={register.data}
                item={itemId}
                plan={excess}
                set={setExcess}
                extra={parseFinancialDecimal(sell).minus(collection.due).toFixed(4)}
              />
            )}
            {savedPlan && (
              <small>Review the payment plan saved with this sale before confirming.</small>
            )}
          </div>
        ) : (
          <ReceiptVoucherFields
            fresh={newPayment}
            credit={
              dueItem && register.data?.canManage
                ? {
                    available: existingCredit?.available ?? '0',
                    href: creditLink(base, dueItem.partyId, dueItem.branchId, 'apply', dueItem.id),
                  }
                : undefined
            }
            draft={draft}
            change={(next) => {
              if (
                next.customerId !== draft.customerId ||
                next.allocations.length !== draft.allocations.length ||
                next.allocations[0]?.itemId !== receiptTarget
              )
                setExcess(creditPlan());
              set(next);
            }}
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
                      {all.data?.accounts.find((account) => account.id === row.accountId)?.name ??
                        row.accountId}{' '}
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
        {newPayment && dueItem && paymentDue && parseFinancialDecimal(sell).gt(paymentDue) && (
          <ExcessChoice
            data={register.data}
            item={dueItem.id}
            plan={excess}
            set={setExcess}
            extra={parseFinancialDecimal(sell).minus(paymentDue).toFixed(4)}
          />
        )}
        {draft.kind === 'receipt' && <div className="voucher-save">{editorActions}</div>}
      </form>
      {edit.preview && posted && (
        <ReviewReceipt
          detail={posted}
          {...edit.preview}
          close={() => {
            edit.setPreview(undefined);
          }}
          complete={(message) => {
            dirty(false);
            correction.complete(message);
          }}
        />
      )}
      {draft.kind === 'sale' && settlementOpen && (
        <SaleSettlementDialog
          draft={draft}
          suppliers={all.data?.suppliers.filter((supplier) => supplier.active) ?? []}
          supplierOptional={routineDraft}
          backdated={Boolean(draft.accountingDate) && draft.accountingDate < today}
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
      aria-label="Receive Voucher"
    >
      {content}
    </dialog>
  ) : (
    content
  );
}
