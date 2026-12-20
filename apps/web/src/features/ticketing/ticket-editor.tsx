'use client';
import { edition } from '@/shared/edition';

import { useDirectVoucher } from '@/entities/direct-voucher';

import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { ApiError } from '@/shared/api';
import WorkspaceLink from '@/shared/workspace-link';
import { useCallback, useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import {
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
  type TicketSaleDraft,
  type TicketReceiptDraft,
} from '@erp/contracts';
import {
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { currencySettingsHref, useEffectiveReceiptRate } from '@/entities/company-exchange-rates';
import { accountingDay, exact, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { showFormIssues, type FormIssue } from '@/shared/form-validation';
import { receiptSaveIssue, receiptSchemaIssue } from './receipt-field-issues';
import {
  TicketFeedback,
  ticketPath,
  totalMoney,
  useRoutineDirectory,
  useTicketCommand,
} from './ticketing-data';
import { ReceiptVoucherFields, SaleReceivingAccount, TenderRows } from './receipt-voucher-fields';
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
  correction?: {
    customer: string;
    collected?: string | null;
    canAdjustAmounts: boolean;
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

function masterChoices(values: readonly { id: string; name: string; code: string }[]) {
  return values.map(({ id, name, code }) => ({ id, label: name, detail: code }));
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
  const [draft, setDraft] = useState<TicketDraft>(
    () =>
      initial ??
      (kind === 'sale'
        ? {
            kind,
            branchId:
              caps.branchView?.id ??
              (caps.sectionAccess?.branchIds?.length === 1
                ? caps.sectionAccess.branchIds[0]
                : undefined),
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
  const planned =
    correction && !correction.canAdjustCollection && typeof correction.collected === 'string'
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
  const directVoucher = useDirectVoucher('receipt', kind === 'receipt' && !documentId);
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
  const carriers = receiptOptions.data?.carriers;
  const mayReadBdtRate = caps.permissions.includes('accounting.currency.read');
  const baseToBdtRates = useEffectiveReceiptRate(
    currency,
    'BDT',
    draft.accountingDate,
    kind === 'sale' && mayReadBdtRate,
  );
  const configuredBdtRate = baseToBdtRates.rate;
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
  const changeTicket = useCallback(
    (index: number, patch: Partial<SaleLine>) => {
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
          lines: changeRow(current.lines, index, { ...inferredIssuer, ...patch }),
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
  const customer =
    all.data?.customers.find((party) => party.id === draft.customerId) ??
    (pickedCustomer?.id === draft.customerId ? pickedCustomer : undefined);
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
  const phoneSelection = useRef<{ id: string; filledPassenger?: string }>(undefined);
  useEffect(() => {
    if (!matches?.length || draft.kind !== 'sale' || draft.customerId) return;
    setWalkIn(true);
    const [match] = matches;
    if (!match || matches.length !== 1 || phoneLookup.data?.hasMore) return;
    const first = draft.lines[0];
    const filledPassenger = first && !first.passenger.trim() ? match.name : undefined;
    phoneSelection.current = { id: match.id, filledPassenger };
    setDraft({
      ...draft,
      customerId: match.id,
      lines: filledPassenger
        ? changeRow(draft.lines, 0, { passenger: filledPassenger })
        : draft.lines,
    });
  }, [draft, matches, phoneLookup.data?.hasMore]);

  const selectedCustomer =
    customer ?? (matchedCustomer ? receiptCashCustomer(matchedCustomer) : undefined);
  const sourceOptions = receiptOptions.data?.sources ?? [];
  const savedSourceName =
    initial?.kind === 'sale' && !initial.sourceId ? initial.purchaseSource : undefined;
  const routeOptions = receiptOptions.data?.routes ?? [];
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
  const routeCarrier = carriers?.find(
    (entry) => entry.id === selectedRoute?.details?.carrierId,
  )?.code;
  const flightType = receiptOptions.data?.sectors.find(
    (entry) => entry.id === selectedRoute?.details?.sectorId,
  )?.details?.flightType;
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
                    !row.issuer ||
                    row.issuer === ticketStockIssuer(row.ticketNumber, row.carrier, carriers)
                      ? ticketStockIssuer(row.ticketNumber, carrier, carriers)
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
  function reportIssues(issues: FormIssue[]) {
    const rest =
      (correction || recordingReceipt) && receiptForm.current
        ? showFormIssues(receiptForm.current, issues)
        : issues;
    setValidation(rest.flatMap((issue) => (issue.message ? [issue.message] : [])));
  }
  function validate(draft: TicketDraft, receiptOnly = false) {
    setValidation([]);
    if (draft.kind === 'sale') {
      draft = {
        ...draft,
        ...(!correction &&
          captureCustomerPhone &&
          draft.customerPhone === undefined &&
          customerRecordPhone && {
            customerPhone: customerRecordPhone,
          }),
        issuedByStaff: correction
          ? draft.issuedByStaff
          : (draft.issuedByStaff ?? (profile.displayName.trim().slice(0, 120) || undefined)),
        lines: draft.lines.map((row) => {
          const carrier = row.carrier || activeCarrier;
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
      reportIssues([{ field: 'branchId', message: 'Select the issuing branch.' }]);
      return undefined;
    }
    if (
      !recordingReceipt &&
      !receiptOnly &&
      draft.kind === 'sale' &&
      !draft.supplierId &&
      !routineDraft
    ) {
      setValidation(['Select a supplier.']);
      return undefined;
    }
    const createWalkInCustomer = walkIn && !draft.customerId && canCreateWalkIn;
    if (createWalkInCustomer && matchEnabled && (matches?.length || phoneLookup.data?.hasMore)) {
      reportIssues([
        {
          field: 'customerId',
          message: 'Select the billed customer who matches this phone number.',
        },
      ]);
      return undefined;
    }
    if (draft.kind === 'sale' && !draft.customerId && !createWalkInCustomer) {
      reportIssues([
        { field: 'customerId', message: walkIn ? 'Select a direct customer.' : 'Select an agent.' },
      ]);
      return undefined;
    }
    const parsed =
      draft.kind === 'sale'
        ? parseSaleDetails(draft, receiptOnly, createWalkInCustomer, recordingReceipt)
        : ticketDraftSchema.safeParse(draft);
    if (!parsed.success && (correction || recordingReceipt)) {
      reportIssues(
        parsed.error.issues.map((issue) => receiptSchemaIssue(issue.path, issue.message)),
      );
      return undefined;
    }
    if (!parsed.success) {
      setValidation(
        parsed.error.issues.map((issue) => {
          const [field, row, name] = issue.path;
          if (field === 'customerPhone')
            return 'Enter a customer phone number with 7 to 15 digits.';
          if (field === 'purchaseSource') {
            return receiptOptions.isSuccess && sourceOptions.length === 0
              ? 'Add a source in Master Entry → Sources Info, then select it.'
              : 'Select a source.';
          }
          if (field === 'lines' && typeof row === 'number') {
            const ticket = 'Ticket ' + String(row + 1) + ' — ';
            if (name === 'carrier' || name === 'issuer')
              return ticket + 'Select the carrier in Receipt Details.';
            if (name === 'ticketNumber')
              return ticket + 'Enter a ticket number with 8 to 13 digits.';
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
      if (correction && canPlanCollection && savedPlan?.payments.length && !plan.payments.length) {
        setValidation(['Keep at least one payment on this receipt. Use Refund to return money.']);
        return undefined;
      }
      if ((!correction || canPlanCollection) && (plan.payments.length || plan.payer)) {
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
          if (correction || recordingReceipt) {
            const issues = result.success
              ? plan.payments.flatMap((row, index): FormIssue[] => [
                  ...(row.valueDate > draft.accountingDate
                    ? [
                        {
                          field: ['payments', index, 'valueDate'],
                          message: 'Use a transaction date on or before the entry date.',
                        },
                      ]
                    : []),
                  ...(row.method === 'bank' && !row.reference?.trim()
                    ? [
                        {
                          field: ['payments', index, 'reference'],
                          message: 'Enter the bank transaction reference.',
                        },
                      ]
                    : []),
                ])
              : result.error.issues.map((issue) => receiptSchemaIssue(issue.path, issue.message));
            if (planCustomer !== draft.customerId)
              issues.push({
                field: 'customerId',
                message: 'Confirm the payment for the new billed customer in Payment.',
              });
            reportIssues(issues);
            return undefined;
          }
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
          if ((correction || recordingReceipt) && plan.payments.length === 1) {
            openPaymentPlan();
            reportIssues([
              {
                field: 'payments.0.amount',
                message: 'The intended collection exceeds the selling total.',
              },
            ]);
          } else setValidation(['The intended collection exceeds this sale.']);
          return undefined;
        }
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
      if (failures.length) {
        reportIssues(failures);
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
    if (draft.kind === 'receipt' && directVoucher.busy) return;
    if (correction && stale) return;
    if (draft.kind === 'receipt' || recordingReceipt || correction) {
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
  const title = correction
    ? 'Edit Receipt'
    : draft.kind === 'sale'
      ? documentId
        ? 'Edit sale receipt'
        : 'New Receipt'
      : 'Receipt Voucher';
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
    <label>
      <input
        type="checkbox"
        checked={walkIn}
        disabled={Boolean(correction ?? (iurFileId && initial?.customerId))}
        onChange={(e) => {
          const selected = e.target.checked;
          setWalkIn(selected);
          if (
            (customer || matchedCustomer) &&
            ((customer?.kind ?? 'direct') === 'direct') !== selected
          ) {
            phoneSelection.current = undefined;
            set({ ...draft, customerId: '', customerPhone: undefined });
          }
        }}
      />
      Walk-in customer
    </label>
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
                        value={customerName}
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
                        value={reason}
                        placeholder="What changed and why?"
                        onChange={(e) => {
                          setReason(e.target.value);
                          dirty(true);
                        }}
                      />
                    </label>
                    <p className="muted">
                      Names and phone apply to this receipt only.
                      {correction.canAdjustAmounts &&
                        ' Saving posts the difference and keeps the original journal.'}
                      {correction.canAdjustAmounts &&
                        !correction.canAdjustCollection &&
                        ' Payment is read-only for this receipt.'}
                      {!correction.canAdjustAmounts &&
                        ' Financial fields are read-only for this receipt.'}
                    </p>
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
                  <div className="receipt-section-row receipt-section-entry">
                    <section className="receipt-group">
                      <h3>
                        <Building2 size={15} aria-hidden /> Branch &amp; Source
                      </h3>
                      <div className="receipt-group-fields receipt-branch-fields">
                        <SearchSelect
                          label="Issuing branch"
                          disabled={Boolean(correction)}
                          validationField="branchId"
                          placeholder="Select branch"
                          searchHint="Branch name or code"
                          options={(all.data?.branches ?? []).map(({ id, code, name }) => ({
                            id,
                            label: code + ' - ' + name,
                          }))}
                          value={draft.branchId}
                          pending={all.isFetching}
                          onSelect={(branchId) => {
                            set({ ...draft, branchId: branchId || undefined });
                          }}
                        />
                        <SearchSelect
                          label="Source *"
                          disabled={Boolean(correction)}
                          ariaLabel="Source"
                          validationField="sourceId"
                          placeholder="Select source"
                          searchHint="Source name or code"
                          value={draft.sourceId ?? (draft.purchaseSource ? savedSourceOption : '')}
                          options={[
                            ...masterChoices(
                              historicSource ? [historicSource, ...sourceOptions] : sourceOptions,
                            ),
                            ...(savedSourceName
                              ? [{ id: savedSourceOption, label: 'Saved · ' + savedSourceName }]
                              : []),
                          ]}
                          pending={showMasters && receiptOptions.isFetching}
                          onSelect={(sourceId) => {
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
                        <label>
                          Customer phone
                          <input
                            type="tel"
                            data-validation-field="customerPhone"
                            autoComplete="off"
                            maxLength={35}
                            placeholder={edition.phoneExample}
                            value={
                              draft.customerPhone === undefined
                                ? (customerRecordPhone ?? '')
                                : (draft.customerPhone ?? '')
                            }
                            onChange={(event) => {
                              const customerPhone = event.target.value.trim()
                                ? event.target.value
                                : null;
                              const automatic = phoneSelection.current;
                              if (
                                automatic?.id === draft.customerId &&
                                customerPhone?.trim() !== typedPhone
                              ) {
                                phoneSelection.current = undefined;
                                const clearPassenger =
                                  automatic.filledPassenger &&
                                  draft.lines[0]?.passenger === automatic.filledPassenger;
                                set({
                                  ...draft,
                                  customerPhone,
                                  customerId: '',
                                  lines: clearPassenger
                                    ? changeRow(draft.lines, 0, { passenger: '' })
                                    : draft.lines,
                                });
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
                              Edit customer name
                            </WorkspaceLink>
                          )}
                        </label>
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
                              businessDate:
                                draft.businessDate === draft.accountingDate
                                  ? accountingDate
                                  : draft.businessDate,
                            });
                          },
                          {
                            date: true,
                            readOnly: Boolean(correction),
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
                          canCreate={canCreateWalkIn}
                          disabled={Boolean(correction ?? (iurFileId && initial?.customerId))}
                          onSelect={(party) => {
                            setPickedCustomer(party);
                            const selectedByPhone =
                              party && matches?.some((match) => match.id === party.id);
                            const filledPassenger =
                              selectedByPhone && !draft.lines[0]?.passenger.trim()
                                ? party.name
                                : undefined;
                            phoneSelection.current = selectedByPhone
                              ? { id: party.id, filledPassenger }
                              : undefined;
                            if (party) setWalkIn(party.kind === 'direct');
                            set({
                              ...draft,
                              customerId: party?.id ?? '',
                              customerPhone: selectedByPhone ? draft.customerPhone : undefined,
                              lines: filledPassenger
                                ? changeRow(draft.lines, 0, { passenger: filledPassenger })
                                : draft.lines,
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
                        <label>
                          Sale margin
                          <input
                            readOnly
                            value={currency + ' ' + summaryMoney(difference, currency)}
                          />
                        </label>
                      </div>
                    </section>
                    <section className="receipt-group">
                      <h3>
                        <Route size={15} aria-hidden /> Route &amp; Sector
                      </h3>
                      <div className="receipt-group-fields receipt-route-fields">
                        <SearchSelect
                          label="Route *"
                          ariaLabel="Route"
                          validationField="routeId"
                          placeholder="Enter route / sector manually"
                          searchHint="Route name or code"
                          value={draft.routeId}
                          options={masterChoices(
                            historicRoute ? [historicRoute, ...routeOptions] : routeOptions,
                          )}
                          disabled={showMasters && receiptOptions.isFetching}
                          onSelect={(routeId) => {
                            if (routeId === draft.routeId) return;
                            const selected = routeOptions.find((entry) => entry.id === routeId);
                            const carrier = carriers?.find(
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
                        />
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
                            { caption: 'Sector *', field: 'sector' },
                          )
                        )}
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
                        <SearchSelect
                          label="Carrier"
                          ariaLabel="Default carrier"
                          validationField="carrier"
                          placeholder="Select carrier"
                          searchHint="Carrier name or code"
                          value={activeCarrier}
                          selectedLabel={activeCarrier}
                          pending={showMasters && receiptOptions.isFetching}
                          options={(carriers ?? [])
                            .filter((entry) => /^[A-Z0-9]{2,3}$/.test(entry.code))
                            .map(({ code, name }) => ({ id: code, label: code + ' · ' + name }))}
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
              <Panel
                title="Ticket Details"
                icon={<Ticket size={19} aria-hidden />}
                aside={
                  <div className="ticket-header-actions">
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
                      disabled={Boolean(correction) || draft.lines.length >= 60}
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
                            : baseToBdtRates.error
                              ? 'BDT rate unavailable'
                              : mayReadBdtRate
                                ? 'No BDT rate for the entry date'
                                : 'BDT rate access required'}
                      {mayReadBdtRate && (
                        <WorkspaceLink
                          href={currencySettingsHref(
                            base,
                            currency,
                            currency === 'BDT' ? 'MYR' : 'BDT',
                            draft.accountingDate,
                          )}
                        >
                          Manage currencies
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
                        frozenPrices={Boolean(correction && !correction.canAdjustAmounts)}
                        canRemove={
                          !correction &&
                          (draft.lines.length > 1 ||
                            Boolean(
                              row.ticketNumber ||
                              row.passenger ||
                              row.sell ||
                              row.cost ||
                              row.supplierTax ||
                              row.issuer ||
                              row.flight,
                            ))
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
                <div className="ticket-sale-action">
                  {correction?.canAdjustAmounts && initial?.kind === 'sale' && (
                    <small className="muted" aria-live="polite">
                      {draft.currency} · Sell {exact(totalMoney(initial.lines.map((p) => p.sell)))}{' '}
                      → {exact(sell)} · Cost {exact(totalMoney(initial.lines.map((p) => p.cost)))} →{' '}
                      {exact(cost)}
                      {canPlanCollection &&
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
                        : 'No payment entered'}
                    </small>
                  )}
                  {editorActions}
                </div>
              </Panel>
            </div>
            <SaleEntryRail
              frozenPrices={Boolean(correction && !correction.canAdjustAmounts)}
              draft={draft}
              planned={planned}
              totalBdt={totalBdt}
              routePrices={selectedRoute?.details}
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
              apply={(index, prices) => {
                set({ ...draft, lines: changeRow(draft.lines, index, prices) });
              }}
            >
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
        {draft.kind === 'receipt' && <div className="voucher-save">{editorActions}</div>}
      </form>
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
      aria-label="Receipt voucher"
    >
      {content}
    </dialog>
  ) : (
    content
  );
}
