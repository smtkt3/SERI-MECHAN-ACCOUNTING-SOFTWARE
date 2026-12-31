'use client';

import { CardFields, refreshCard } from './card-fields';
import { DateInput } from '@/shared/date-input';
import { ReadOnlyCapture } from './posted-card';
import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useId, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { allocationPreview, allocateInOrder } from '../receive-money/amounts';
import { Plus, Trash2 } from 'lucide-react';
import { SearchSelect } from '@/shared/search-select';
import type {
  FinancialYearDto,
  TicketDetail,
  CollectionSource,
  TicketLookups,
  TicketParty,
  TicketReceiptDraft,
} from '@erp/contracts';
import { formatFixedDecimal, subtractFinancialDecimals } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, exact, localDay, summaryMoney } from '@/shared/format';
import { Failure, Panel } from '@/shared/ui';
import { ticketPath, totalMoney } from './ticketing-data';

type Payment = TicketReceiptDraft['payments'][number];
type Allocation = TicketReceiptDraft['allocations'][number];
interface OpenItem {
  id: string;
  documentNumber: string;
  remaining: string;
}

function Field({
  label,
  caption,
  value,
  change,
  type,
  money,
  issueId,
  validationField,
  required,
}: {
  label: string;
  caption?: string;
  value?: string;
  change?: (value: string) => void;
  type?: 'date';
  money?: boolean;
  issueId?: string;
  validationField?: string;
  required?: boolean;
}) {
  return (
    <label>
      {caption ?? label}
      <DateInput
        aria-label={label}
        data-validation-field={validationField}
        aria-invalid={issueId ? true : undefined}
        aria-describedby={issueId}
        aria-required={required}
        type={type ?? 'text'}
        readOnly={!change}
        placeholder={change ? undefined : '—'}
        value={value ?? ''}
        inputMode={money ? 'decimal' : undefined}
        onChange={
          change &&
          ((event) => {
            change(event.target.value);
          })
        }
      />
    </label>
  );
}

export function ReceiptVoucherFields({
  fresh,
  credit,
  draft,
  change,
  base,
  applyPlan,
  originalPlanReview,
}: {
  applyPlan?: (source: CollectionSource) => void;
  fresh?: boolean;
  credit?: { available: string; href: string };
  originalPlanReview?: ReactNode;
  base: string;
  draft: TicketReceiptDraft;
  change: (draft: TicketReceiptDraft) => void;
}) {
  const { caps, timezone } = useCompany();
  const today = localDay(timezone);
  const [optionsOpen, setOptionsOpen] = useState(
    () =>
      draft.payments.length > 1 ||
      draft.allocations.length > 1 ||
      Boolean(draft.payer) ||
      Boolean(draft.backdateReason) ||
      draft.accountingDate !== today ||
      draft.payments.some((row) => row.valueDate !== draft.businessDate),
  );
  const [receiptSearch, setReceiptSearch] = useState('');
  const receiptQuery = useDebouncedValue(receiptSearch.trim());
  const [customerSearch, setCustomerSearch] = useState('');
  const [chosenCustomer, setChosenCustomer] = useState<TicketParty>();
  const [manualAllocation, setManualAllocation] = useState(() =>
    draft.allocations.some((allocation) => Boolean(allocation.amount)),
  );
  const canReadMaster = caps.permissions.includes('travel.master.read');
  const params = useSearchParams();
  const kind = params.get('receive');
  const agentCode = (
    kind === 'direct' ? params.get('customerCode') : params.get('agentCode')
  )?.slice(0, 80);
  const preselected = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: agentCode ?? '' },
    Boolean(canReadMaster && agentCode && (kind === 'agent' || kind === 'direct')),
  );
  const filter = fresh && canReadMaster && (kind === 'agent' || kind === 'direct') ? kind : null;
  const choices = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {}, canReadMaster);
  const customerQuery = useDebouncedValue(customerSearch.trim());
  const customers = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: customerQuery },
    canReadMaster && Boolean(customerQuery),
  );
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    caps.permissions.includes('accounting.financial_year.read'),
  );
  const items = useCompanyQuery<OpenItem[]>(
    ticketPath + '/open-items/' + draft.customerId,
    {},
    Boolean(draft.customerId),
  );
  const receipts = useCompanyQuery<{ items: CollectionSource[] }>(
    ticketPath + '/collection-sources',
    { search: receiptQuery },
    Boolean(receiptQuery),
  );
  const matches = receipts.data?.items;
  const selectedItem = draft.allocations.length === 1 ? draft.allocations[0]?.itemId : undefined;
  const source = useCompanyQuery<CollectionSource>(
    ticketPath + '/collection-sources/' + (selectedItem ?? ''),
    {},
    Boolean(selectedItem && items.data?.some((item) => item.id === selectedItem)),
  );
  // The posting gateway uses the sale document ID for its receivable open item.
  const receipt = useCompanyQuery<TicketDetail>(
    ticketPath + '/documents/' + (selectedItem ?? ''),
    {},
    Boolean(selectedItem && source.data?.canOpenSource),
  );
  const sale =
    receipt.data?.draft.kind === 'sale' && receipt.data.document.status === 'posted'
      ? receipt.data
      : undefined;
  const saleDraft = sale?.draft.kind === 'sale' ? sale.draft : undefined;
  const party =
    sale?.terms ??
    preselected.data?.customers.find((p) => p.id === draft.customerId && p.kind === kind) ??
    choices.data?.customers.find((item) => item.id === draft.customerId) ??
    (chosenCustomer?.id === draft.customerId ? chosenCustomer : undefined);
  const customerChoices = new Map<string, TicketParty>();
  if (party?.id === draft.customerId) customerChoices.set(party.id, party);
  for (const item of (customerQuery ? customers.data : choices.data)?.customers ?? [])
    customerChoices.set(item.id, item);
  const year = years.data?.items.find(
    (item) => draft.accountingDate >= item.startDate && draft.accountingDate <= item.endDate,
  );
  const total = sale?.document.amount ?? source.data?.amount;
  const balance = sale?.document.outstanding ?? source.data?.outstanding;
  const paid =
    total && balance ? formatFixedDecimal(subtractFinancialDecimals(total, balance), 4) : undefined;
  const received = totalMoney(draft.payments.map((row) => row.amount));
  const allocated = totalMoney(draft.allocations.map((row) => row.amount));
  const available = formatFixedDecimal(subtractFinancialDecimals(received, allocated), 4);
  const dueRows = draft.allocations.map((a) => items.data?.find((row) => row.id === a.itemId));
  const due =
    balance ??
    (dueRows.length && dueRows.every(Boolean)
      ? totalMoney(dueRows.map((x) => x?.remaining ?? '0'))
      : undefined);
  const preview = allocationPreview(due, received, allocated);
  const quickAllocation = !manualAllocation && draft.allocations.length === 1;
  function newAllocation(itemId: string): Allocation {
    return {
      itemId,
      amount: itemId && quickAllocation ? totalMoney(draft.payments.map((p) => p.amount)) : '',
    };
  }
  function allocationLine(index: number, patch: Partial<Allocation>) {
    if (patch.amount !== undefined) setManualAllocation(true);
    if (!quickAllocation && patch.itemId) setOptionsOpen(true);
    const updated =
      quickAllocation && patch.itemId !== undefined ? newAllocation(patch.itemId) : patch;
    change({
      ...draft,
      allocations: draft.allocations.map((row, position) =>
        index === position ? { ...row, ...updated } : row,
      ),
    });
  }
  function selectReceipt(row: CollectionSource) {
    change({ ...draft, customerId: row.customerId, allocations: [newAllocation(row.id)] });
    if (!quickAllocation) setOptionsOpen(true);
    setReceiptSearch('');
  }

  function entryDate(accountingDate: string) {
    const keepSynchronized = draft.businessDate === draft.accountingDate;
    if (accountingDate && accountingDate !== today) setOptionsOpen(true);
    change({
      ...draft,
      accountingDate,
      businessDate: keepSynchronized ? accountingDate : draft.businessDate,
      payments: keepSynchronized
        ? draft.payments.map((row) =>
            row.valueDate === draft.businessDate ? { ...row, valueDate: accountingDate } : row,
          )
        : draft.payments,
    });
  }
  const formatAmount = (value: string | undefined) =>
    value === undefined ? undefined : summaryMoney(value, draft.currency);
  const selectingFromCustomer =
    Boolean(draft.customerId) && draft.allocations.length === 1 && !selectedItem;
  function openReceipt(row: Allocation, index: number) {
    const number = String(index + 1);
    return (
      <SearchSelect
        label="Open receipt"
        validationField={'allocations.' + String(index) + '.itemId'}
        ariaLabel={'Open document ' + number}
        value={row.itemId}
        disabled={!draft.customerId}
        selectedLabel={
          row.itemId
            ? (source.data?.documentNumber ??
              sale?.document.documentNumber ??
              'Previously selected receipt')
            : undefined
        }
        placeholder="Select open receipt"
        searchHint="Receipt number"
        pending={items.isFetching}
        options={(items.data ?? []).map(({ id, documentNumber, remaining }) => ({
          id,
          label: documentNumber,
          detail: exact(remaining) + ' due',
        }))}
        onSelect={(itemId) => {
          allocationLine(index, { itemId });
        }}
      />
    );
  }
  const summary = (
    <>
      <Field label="Net total" caption="Net Total" value={formatAmount(total)} money />
      <Field label="Previously received" caption="Paid" value={formatAmount(paid)} money />
      <Field label="Posted balance" caption="Due" value={formatAmount(balance)} money />
    </>
  );
  const note = (
    <label className="compact-voucher-note">
      Note
      <textarea
        maxLength={500}
        rows={1}
        data-validation-field="notes"
        value={draft.notes ?? ''}
        onChange={(event) => {
          change({ ...draft, notes: event.target.value || undefined });
        }}
      />
    </label>
  );

  return (
    <>
      <Panel title="Voucher details" aside={<span className="voucher-direction">Receive</span>}>
        <div className="voucher-fields compact-voucher-header">
          <Field label="Receive Voucher No." value="Assigned on posting" />
          <label>
            Entry date
            <DateInput
              type="date"
              aria-label="Accounting date"
              data-validation-field="accountingDate"
              value={draft.accountingDate}
              onChange={(event) => {
                entryDate(event.target.value);
              }}
            />
          </label>
          <Field
            label="Fiscal year"
            value={
              year
                ? accountingDay(year.startDate) + ' \u2013 ' + accountingDay(year.endDate)
                : undefined
            }
          />
        </div>
      </Panel>
      <Panel title={fresh ? 'Receipt and payer' : 'Receive Voucher Information'}>
        {(choices.error ??
          customers.error ??
          receipts.error ??
          items.error ??
          source.error ??
          receipt.error) && (
          <Failure
            error={
              choices.error ??
              customers.error ??
              receipts.error ??
              items.error ??
              source.error ??
              receipt.error
            }
          />
        )}
        <div className="voucher-fields compact-voucher-receipt">
          <div className="compact-receipt-lookup">
            {!filter && draft.allocations.length === 1 && (
              <SearchSelect
                label="Receipt"
                ariaLabel="Find a receipt"
                validationField="allocations.0.itemId"
                value={selectedItem}
                selectedLabel={
                  source.data?.documentNumber ?? sale?.document.documentNumber ?? undefined
                }
                placeholder="Find a receipt"
                searchHint="Receipt number or PNR"
                emptyMessage={
                  receiptQuery
                    ? 'No matching receipts with a balance.'
                    : 'Enter a receipt number or PNR.'
                }
                options={(matches ?? []).map((item) => ({
                  id: item.id,
                  label: item.documentNumber + ' · ' + item.customer,
                  detail: exact(item.outstanding) + ' due',
                }))}
                pending={
                  (Boolean(receiptQuery) && receipts.isFetching) ||
                  receiptSearch.trim() !== receiptQuery
                }
                onSearch={setReceiptSearch}
                onSelect={(id) => {
                  const selected = matches?.find((item) => item.id === id);
                  if (selected) selectReceipt(selected);
                  else if (!id) allocationLine(0, { itemId: '' });
                }}
              />
            )}
            {!fresh && (source.data ?? sale) && (
              <output className="compact-matched-receipt" aria-label="Receipt number">
                {source.data?.documentNumber ?? sale?.document.documentNumber}
              </output>
            )}
            {(selectingFromCustomer || (filter && draft.allocations.length === 1)) &&
              draft.allocations[0] &&
              openReceipt(draft.allocations[0], 0)}
          </div>
          <Field label="Issue date" value={saleDraft && accountingDay(saleDraft.businessDate)} />
          <Field label="Travel date" value={saleDraft && accountingDay(saleDraft.travelDate)} />
          <Field label="Source" value={saleDraft?.purchaseSource} />
          <SearchSelect
            label={filter === 'agent' ? 'Agent' : filter ? 'Customer' : 'Agent / customer'}
            validationField="customerId"
            ariaLabel="Billed customer"
            value={draft.customerId}
            selectedLabel={
              draft.customerId
                ? (sale?.document.customer ?? party?.name ?? 'Selected customer')
                : undefined
            }
            placeholder={
              filter === 'agent'
                ? 'Select agent'
                : filter
                  ? 'Select customer'
                  : 'Select agent or direct customer'
            }
            searchHint="Customer name or code"
            options={[...customerChoices.values()]
              .filter((p) => !filter || p.kind === filter)
              .map(({ id, code, name }) => ({
                id,
                label: fresh ? name + ' · ' + code : code + ' · ' + name,
              }))}
            pending={
              (customerQuery ? customers.isFetching : choices.isFetching) ||
              customerSearch.trim() !== customerQuery
            }
            onSearch={setCustomerSearch}
            onSelect={(id) => {
              setChosenCustomer(customerChoices.get(id));
              setManualAllocation(false);
              change({ ...draft, customerId: id, allocations: [{ itemId: '', amount: '' }] });
            }}
          />
        </div>
        <details className="money-receipt-facts" open={!fresh || undefined}>
          <summary>
            Receipt details ·{' '}
            {[saleDraft?.pnr, source.data?.documentNumber].find(Boolean) ?? 'Travel and contact'}
          </summary>
          <div className="voucher-fields compact-voucher-sale">
            <Field label="Route" value={saleDraft?.route ?? saleDraft?.sector} />
            <Field label="PNR" value={saleDraft?.pnr} />
            <Field label="Tickets" value={sale && String(sale.document.ticketCount)} />
            {caps.permissions.includes('travel.ticketing.cost') && (
              <Field
                label="Cost price"
                value={formatAmount(sale?.document.supplierAmount ?? undefined)}
                money
              />
            )}
            <Field label="Sell price" value={formatAmount(total)} money />
            <Field label="Reference" value={saleDraft?.invoiceReference} />
          </div>
          <div className="voucher-fields compact-voucher-contact">
            {canReadMaster && <Field label="Phone / Mobile" value={party?.phone ?? undefined} />}
            <Field label="Receipt note" value={saleDraft?.notes} />
          </div>
        </details>
        {source.data?.plan && applyPlan && (
          <div className="actions panel-actions compact-voucher-saved-plan">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setOptionsOpen(true);
                applyPlan(source.data);
              }}
            >
              Use saved payer and payment rows
            </Button>
          </div>
        )}
      </Panel>
      <TenderRows
        base={base}
        rows={draft.payments}
        currency={draft.currency}
        accountingDate={draft.accountingDate}
        valueDate={draft.businessDate}
        balance={due ?? undefined}
        compact={{ summary, note, showTools: optionsOpen }}
        onRows={(payments) => {
          change({
            ...draft,
            payments,
            allocations:
              quickAllocation && selectedItem
                ? [{ itemId: selectedItem, amount: totalMoney(payments.map((p) => p.amount)) }]
                : draft.allocations,
          });
        }}
      />
      {fresh && (
        <dl className="money-totals" aria-live="polite">
          {[
            ['Outstanding', due],
            ['Available credit', credit?.available],
            ['Receiving now', received],
            ['Applied', preview.applied],
            ['Remaining due', preview.remaining],
            ...(preview.excess ? [['Excess', preview.excess]] : []),
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd
                data-emphasis={label === 'Remaining due' || label === 'Excess' ? true : undefined}
              >
                {value === undefined ? '—' : formatAmount(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {fresh && (
        <div className="money-extra">
          {filter === 'agent' && draft.customerId && credit && (
            <WorkspaceLink
              className="text-link"
              href={base + '/credits?receive=advance&party=' + draft.customerId}
            >
              Receive as advance
            </WorkspaceLink>
          )}
          {credit && subtractFinancialDecimals(credit.available, '0').gt(0) && (
            <WorkspaceLink href={credit.href}>Apply existing credit</WorkspaceLink>
          )}
          {draft.customerId && (items.data?.length ?? 0) > 1 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setOptionsOpen(true);
                setManualAllocation(true);
              }}
            >
              Manual allocation
            </Button>
          )}
          {draft.customerId &&
            (items.data?.length ?? 0) > 1 &&
            subtractFinancialDecimals(received, '0').gt(0) && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const next = allocateInOrder(items.data ?? [], received);
                  if (
                    !next.length ||
                    (draft.allocations.some((a) => a.itemId) &&
                      !window.confirm(
                        'Apply this payment to the oldest due receipts first? Review the allocation before posting.',
                      ))
                  )
                    return;
                  setOptionsOpen(true);
                  setManualAllocation(true);
                  change({ ...draft, allocations: next });
                }}
              >
                Oldest due first
              </Button>
            )}
        </div>
      )}
      <details
        className="compact-voucher-options"
        open={optionsOpen}
        onToggle={(event) => {
          setOptionsOpen(event.currentTarget.open);
        }}
      >
        <summary>More options</summary>
        <div className="voucher-fields compact-voucher-option-fields">
          <Field
            label="Payment date"
            validationField="businessDate"
            type="date"
            value={draft.businessDate}
            change={(businessDate) => {
              change({ ...draft, businessDate });
            }}
          />
          <Field
            label="Actual payer"
            validationField="payer"
            value={draft.payer}
            change={(payer) => {
              change({ ...draft, payer: payer || undefined });
            }}
          />
          <Field
            label="Backdate reason"
            validationField="backdateReason"
            value={draft.backdateReason}
            change={(reason) => {
              change({ ...draft, backdateReason: reason || undefined });
            }}
          />
        </div>
        <Panel title="Allocate to receipts">
          {draft.allocations.map((row, index) => {
            const number = String(index + 1);
            const open = items.data?.find((item) => item.id === row.itemId);
            return (
              <div className="voucher-fields voucher-row" key={index}>
                {!selectingFromCustomer &&
                  !(filter && draft.allocations.length === 1) &&
                  openReceipt(row, index)}
                <Field
                  label={'Remaining ' + number}
                  value={open ? exact(open.remaining) : undefined}
                  money
                />
                <Field
                  label={'Allocation amount ' + number}
                  validationField={'allocations.' + String(index) + '.amount'}
                  value={row.amount}
                  money
                  change={(amount) => {
                    allocationLine(index, { amount });
                  }}
                />
                {draft.allocations.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={'Remove allocation ' + number}
                    onClick={() => {
                      change({
                        ...draft,
                        allocations: draft.allocations.filter((_, position) => position !== index),
                      });
                    }}
                  >
                    <Trash2 size={15} />
                  </Button>
                )}
              </div>
            );
          })}
          <div className="voucher-controls actions">
            <Button
              type="button"
              variant="outline"
              disabled={!draft.customerId || draft.allocations.length >= 60}
              onClick={() => {
                setManualAllocation(true);
                change({
                  ...draft,
                  allocations: [...draft.allocations, { itemId: '', amount: '' }],
                });
              }}
            >
              <Plus size={15} /> Add allocation
            </Button>
          </div>
          <div className="ticket-totals voucher-totals" aria-live="polite">
            <span>
              Received &middot; {draft.currency} <b>{exact(received)}</b>
            </span>
            <span>
              Allocated <b>{exact(allocated)}</b>
            </span>
            <span>
              Available to allocate <b>{exact(available)}</b>
            </span>
            {balance !== undefined && !fresh && (
              <span>
                Remaining after this payment{' '}
                <b>{exact(formatFixedDecimal(subtractFinancialDecimals(balance, allocated), 4))}</b>
              </span>
            )}
          </div>
        </Panel>
        {originalPlanReview}
      </details>
    </>
  );
}

type ReceivingAccount = TicketLookups['accounts'][number];

function paymentDateIssue(date: string, accountingDate: string) {
  if (!date) return 'Enter the transaction date.';
  if (!accountingDate) return 'Enter the receipt entry date.';
  if (date > accountingDate) return 'Use a transaction date on or before the receipt entry date.';
  return undefined;
}

function eligibleReceivingAccounts(
  accounts: ReceivingAccount[],
  date: string,
  accountingDate: string,
) {
  if (paymentDateIssue(date, accountingDate)) return [];
  return accounts.filter(
    (account) =>
      (account.effectiveFrom ?? '') <= date &&
      (!account.effectiveTo || account.effectiveTo >= date),
  );
}

function accountOptions(accounts: ReceivingAccount[], grouped: boolean) {
  const sorted = grouped
    ? [
        ...accounts.filter((item) => item.method === 'cash'),
        ...accounts.filter((item) => item.method === 'bank'),
      ]
    : accounts;
  return sorted.map(({ id, code, name, method }) => ({
    id,
    label: code + ' · ' + name,
    group: grouped ? (method === 'cash' ? 'Cash' : 'Bank') : undefined,
  }));
}

export function SaleReceivingAccount({
  payment,
  currency,
  valueDate,
  accountingDate,
  onSelect,
}: {
  payment?: Payment;
  currency: string;
  valueDate: string;
  accountingDate: string;
  onSelect: (payment: Payment) => void;
}) {
  const { caps } = useCompany();
  const lookup = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    {},
    caps.permissions.includes('travel.master.read'),
  );
  const [otherDate, setOtherDate] = useState<string>();
  const issueId = useId();
  const date = payment?.valueDate ?? otherDate ?? valueDate;
  const choices = lookup.isError ? [] : (lookup.data?.accounts ?? []);
  const options = eligibleReceivingAccounts(choices, date, accountingDate);
  const accountId = payment?.accountId ?? '';
  const saved = accountId && !options.some((account) => account.id === accountId);
  const dateIssue = paymentDateIssue(date, accountingDate);
  const hint =
    dateIssue ??
    (lookup.isSuccess && saved
      ? 'The selected account is unavailable for this transaction date. Select another account.'
      : lookup.isSuccess && !options.length
        ? 'No receiving accounts for this transaction date.'
        : undefined);
  const previousAccount = choices.find((account) => account.id === accountId);
  return (
    <div className="sale-subtotal-account">
      <SearchSelect
        label="Receiving account"
        hideLabel
        validationField="payments.0.accountId"
        controlsId={payment ? 'sale-payment-plan' : undefined}
        descriptionId={hint ? issueId : undefined}
        invalid={Boolean(saved && lookup.isSuccess) || undefined}
        disabled={Boolean(dateIssue) || !options.length}
        value={accountId}
        allowClear={false}
        placeholder={lookup.isLoading ? 'Loading accounts…' : 'Choose receiving account'}
        searchHint="Account code or name"
        selectedLabel={
          accountId
            ? previousAccount
              ? previousAccount.code + ' · ' + previousAccount.name
              : 'Previously selected account'
            : undefined
        }
        options={accountOptions(options, true)}
        onSelect={(id) => {
          const account = options.find((option) => option.id === id);
          if (!account) return;
          onSelect({
            accountId: account.id,
            method: account.method,
            currency: payment?.currency ?? currency,
            valueDate: date,
            amount: payment?.amount ?? '',
          });
          setOtherDate(undefined);
        }}
      />
      {hint && <small id={issueId}>{hint}</small>}
      {!payment && (otherDate !== undefined || (lookup.isSuccess && !options.length)) && (
        <Field label="Payment transaction date" type="date" value={date} change={setOtherDate} />
      )}
      {lookup.isError && (
        <Button type="button" variant="outline" onClick={() => void lookup.refetch()}>
          Retry accounts
        </Button>
      )}
    </div>
  );
}

export function TenderRows({
  rows,
  currency,
  accountingDate,
  valueDate,
  balance,
  onRows,
  base,
  salePlan = false,
  preservePayment = false,
  compact,
}: {
  rows: Payment[];
  currency: string;
  accountingDate: string;
  valueDate: string;
  balance?: string;
  onRows: (rows: Payment[]) => void;
  base: string;
  salePlan?: boolean;
  preservePayment?: boolean;
  compact?: { summary: ReactNode; note: ReactNode; showTools: boolean };
}) {
  const { caps } = useCompany();
  const canReadAccounts = caps.permissions.includes('travel.master.read');
  const lookup = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {}, canReadAccounts);
  const container = useRef<HTMLDivElement>(null);
  const messagePrefix = useId();
  const [notice, setNotice] = useState('');
  const choices = lookup.isError ? [] : (lookup.data?.accounts ?? []);
  const single = Boolean(compact && rows.length === 1);
  const showTools = !compact || compact.showTools || rows.length === 0;
  function blank(method: Payment['method']): Payment {
    return { method, accountId: '', amount: '', currency, valueDate };
  }
  function paymentLine(index: number, patch: Partial<Payment>) {
    onRows(rows.map((row, i) => (i === index ? refreshCard(row, patch) : row)));
  }
  const dateProblem = (date: string) => paymentDateIssue(date, accountingDate);
  const eligibleAccounts = (method: Payment['method'], date: string) =>
    eligibleReceivingAccounts(choices, date, accountingDate).filter(
      (account) => account.method === method,
    );
  const firstPayment =
    (salePlan || balance) && rows.length === 1 && !(preservePayment && rows[0]?.card)
      ? rows[0]
      : undefined;
  const splitMethod = firstPayment?.method === 'bank' ? 'cash' : 'bank';
  const splitAccounts = firstPayment && eligibleAccounts(splitMethod, firstPayment.valueDate);

  const manageAccounts = caps.permissions.includes('accounting.account.read') && (
    <a className="text-link" href={base + '/master-entry/account'} target="_blank" rel="noreferrer">
      Manage receiving accounts
    </a>
  );
  const unusedCashRow = rows.findIndex(
    (row) => row.method === 'cash' && !row.amount && !row.reference,
  );
  const canAddCash = unusedCashRow >= 0 || rows.length < 24;
  function cash() {
    if (!canAddCash) return;
    const index = unusedCashRow < 0 ? rows.length : unusedCashRow;
    const date = rows[index]?.valueDate ?? valueDate;
    const accountId = rows[index]?.accountId ?? '';
    const eligible = eligibleAccounts('cash', date);
    const account = accountId
      ? eligible.find((item) => item.id === accountId)
      : eligible.find((item) => item.defaultCash);
    const remaining = balance
      ? subtractFinancialDecimals(balance, totalMoney(rows.map((row) => row.amount)))
      : undefined;
    const row = {
      ...blank('cash'),
      valueDate: date,
      accountId: account?.id ?? accountId,
      amount: remaining?.greaterThan(0) ? formatFixedDecimal(remaining, 4) : '',
    };
    const next = rows.slice();
    next[index] = row;
    onRows(next);
    const dateIssue = dateProblem(date);
    setNotice(
      dateIssue ??
        (account ? 'Cash row ready.' : 'Select an eligible cash account for the transaction date.'),
    );
    const focusField = dateIssue
      ? 'Value date '
      : account
        ? 'Payment amount '
        : 'Receiving account ';
    requestAnimationFrame(() =>
      container.current
        ?.querySelector<HTMLElement>('[aria-label="' + focusField + String(index + 1) + '"]')
        ?.focus(),
    );
  }
  const splitButton =
    firstPayment?.accountId && splitAccounts && splitAccounts.length > 0 ? (
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          const defaultCash = splitAccounts.find((account) => account.defaultCash);
          onRows([
            firstPayment,
            {
              ...blank(splitMethod),
              amount:
                balance &&
                subtractFinancialDecimals(balance, totalMoney([firstPayment.amount])).gt(0)
                  ? formatFixedDecimal(
                      subtractFinancialDecimals(balance, totalMoney([firstPayment.amount])),
                      4,
                    )
                  : '',
              valueDate: firstPayment.valueDate,
              accountId: defaultCash?.id ?? '',
            },
          ]);
        }}
      >
        Split cash and bank
      </Button>
    ) : undefined;
  return (
    <div ref={container}>
      <Panel
        title={compact ? 'Collection' : 'Receiving account and amount'}
        aside={compact ? splitButton : undefined}
      >
        {lookup.error && <Failure error={lookup.error} />}
        {salePlan && lookup.isError && (
          <div className="actions panel-actions">
            <Button type="button" variant="outline" onClick={() => void lookup.refetch()}>
              Retry accounts
            </Button>
          </div>
        )}
        {compact && !single && (
          <div className="voucher-fields compact-voucher-payment-summary">
            {compact.summary}
            {compact.note}
          </div>
        )}
        {!compact && splitButton && <div className="actions panel-actions">{splitButton}</div>}
        {showTools && !salePlan && (
          <div className="actions panel-actions">
            <Button
              type="button"
              variant="outline"
              onClick={cash}
              disabled={lookup.isFetching || !canAddCash}
            >
              Pay by cash
            </Button>
            <Button type="button" variant="outline" onClick={() => void lookup.refetch()}>
              Refresh accounts
            </Button>
            {manageAccounts}
          </div>
        )}
        {showTools && notice && <p role="status">{notice}</p>}
        {rows.map((row, index) => {
          const number = String(index + 1);
          if (row.card && (preservePayment || !salePlan)) {
            const bank = choices.find((entry) => entry.id === row.accountId);
            return <ReadOnlyCapture key={index} row={row} bank={bank?.name} />;
          }
          const primarySalePayment = salePlan && index === 0;
          const bothMethods = single;
          const options = bothMethods
            ? eligibleReceivingAccounts(choices, row.valueDate, accountingDate)
            : eligibleAccounts(row.method, row.valueDate);
          const isBank = row.method === 'bank';
          const dateIssue = dateProblem(row.valueDate);
          const showDetails =
            !single ||
            showTools ||
            isBank ||
            row.valueDate !== valueDate ||
            Boolean(row.reference) ||
            Boolean(dateIssue);
          const accountUnavailable =
            Boolean(row.accountId) && !options.some((option) => option.id === row.accountId);
          const previousAccount = choices.find((option) => option.id === row.accountId);
          let accountHint: string | undefined;
          if (!dateIssue && canReadAccounts && lookup.isSuccess) {
            if (accountUnavailable) {
              accountHint =
                'The selected account is ineligible for this method or transaction date. Select another account.';
            } else if (options.length === 0) {
              accountHint =
                'No eligible ' +
                (bothMethods ? 'receiving' : row.method) +
                ' account for this transaction date. Check the receiving account mapping.';
            }
          }
          const missingReference = isBank && Boolean(row.amount) && !row.reference?.trim();
          const messageId = messagePrefix + '-' + number;
          const paymentDetails = (
            <>
              <Field
                label={'Value date ' + number}
                validationField={'payments.' + String(index) + '.valueDate'}
                caption={
                  row.card
                    ? 'Card payment date'
                    : isBank
                      ? 'Bank transaction date'
                      : 'Cash transaction date'
                }
                issueId={dateIssue ? messageId + '-date' : undefined}
                type="date"
                required
                value={row.valueDate}
                change={(valueDate) => {
                  paymentLine(index, { valueDate });
                }}
              />
              {(!salePlan || isBank || row.reference) && (
                <Field
                  label={'Payment reference ' + number}
                  validationField={'payments.' + String(index) + '.reference'}
                  caption={
                    row.card
                      ? 'Card reference *'
                      : isBank
                        ? 'Bank reference (required)'
                        : 'Cash reference'
                  }
                  required={isBank}
                  issueId={missingReference ? messageId + '-reference' : undefined}
                  value={row.reference}
                  change={(reference) => {
                    paymentLine(index, { reference: reference || undefined });
                  }}
                />
              )}
            </>
          );
          return (
            <div
              className={
                single ? 'voucher-fields compact-voucher-payment' : 'voucher-fields voucher-row'
              }
              key={index}
            >
              {single && compact?.summary}
              {!primarySalePayment && !bothMethods && (
                <label>
                  Method
                  <select
                    aria-label={'Payment method ' + number}
                    value={row.method}
                    onChange={(e) => {
                      paymentLine(index, {
                        method: e.target.value === 'bank' ? 'bank' : 'cash',
                        accountId: '',
                        reference: undefined,
                      });
                    }}
                  >
                    <option value="cash">Cash</option>
                    <option value="bank">Bank</option>
                  </select>
                </label>
              )}
              {!primarySalePayment && (
                <div>
                  <SearchSelect
                    label={
                      single
                        ? 'Receive Account'
                        : bothMethods
                          ? 'Account'
                          : isBank
                            ? 'Bank account'
                            : 'Cash account'
                    }
                    ariaLabel={'Receiving account ' + number}
                    validationField={'payments.' + String(index) + '.accountId'}
                    invalid={Boolean(accountHint) || undefined}
                    descriptionId={accountHint ? messageId + '-account' : undefined}
                    disabled={Boolean(dateIssue)}
                    value={row.accountId}
                    placeholder={
                      bothMethods
                        ? 'Select receiving account'
                        : isBank
                          ? 'Select bank account'
                          : 'Select cash account'
                    }
                    searchHint="Account code or name"
                    selectedLabel={
                      row.accountId
                        ? previousAccount
                          ? previousAccount.code + ' · ' + previousAccount.name
                          : 'Previously selected account'
                        : undefined
                    }
                    options={accountOptions(options, bothMethods)}
                    onSelect={(accountId) => {
                      const account = options.find((entry) => entry.id === accountId);
                      paymentLine(
                        index,
                        account && account.method !== row.method
                          ? { accountId, method: account.method, reference: undefined }
                          : { accountId },
                      );
                    }}
                  />
                  {accountHint && <small id={messageId + '-account'}>{accountHint}</small>}
                </div>
              )}
              {!single && paymentDetails}
              <Field
                label={'Payment amount ' + number}
                validationField={'payments.' + String(index) + '.amount'}
                caption={
                  single
                    ? 'Amount (' + currency + ')'
                    : (isBank ? 'Bank amount' : 'Cash amount') + ' (' + currency + ')'
                }
                money
                value={row.amount}
                change={(amount) => {
                  paymentLine(index, { amount });
                }}
              />
              {salePlan && isBank && row.accountId && (
                <CardFields
                  row={row}
                  index={index}
                  change={(card) => {
                    paymentLine(index, { card });
                  }}
                />
              )}
              {single && compact?.note}
              {single && showDetails && (
                <div className="voucher-fields compact-voucher-payment-extra">{paymentDetails}</div>
              )}
              {(!single || showTools) && (!preservePayment || rows.length > 1) && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={'Remove payment ' + number}
                  onClick={() => {
                    onRows(rows.filter((_, i) => i !== index));
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              )}
              {salePlan && !primarySalePayment && accountHint && manageAccounts}
              {dateIssue && <small id={messageId + '-date'}>{dateIssue}</small>}
              {missingReference && (
                <small id={messageId + '-reference'}>
                  Enter the actual bank transaction reference.
                </small>
              )}
            </div>
          );
        })}
        {showTools && (
          <div className="actions panel-actions">
            <Button
              type="button"
              variant="outline"
              disabled={rows.length >= 24}
              onClick={() => {
                onRows([...rows, blank('cash')]);
              }}
            >
              <Plus size={15} /> Add payment
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}
