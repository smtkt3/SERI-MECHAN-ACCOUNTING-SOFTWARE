'use client';

import { useDirectVoucher } from '@/entities/direct-voucher';

import { SearchSelect } from '@/shared/search-select';

import { showFormIssues, unmatchedSchemaMessage } from '@/shared/form-validation';

import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { useRouter, useSearchParams } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useId, useState, type SubmitEvent } from 'react';
import { Button } from '@erp/ui/button';
import {
  supplierPaymentDraftSchema,
  type SupplierPaymentDraft,
  type SupplierPayableItem,
  type TicketLookups,
  type TicketDocument,
} from '@erp/contracts';
import {
  parseFinancialDecimal,
  subtractFinancialDecimals,
  formatFixedDecimal,
} from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, localDay, exact, summaryMoney, visibleAmount } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';

export function SupplierPaymentList({ base }: { base: string }) {
  const { caps } = useCompany();
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const list = useCompanyQuery<{ items: TicketDocument[]; nextCursor: string | null }>(
    ticketPath + '/documents',
    {
      kind: 'supplier_payment',
      ...(search && { search }),
      ...(pages.length && { cursor: pages.at(-1) ?? '' }),
    },
  );
  return (
    <div className="stack">
      <PageHeading
        title="Supplier payments"
        subtitle="Ticket supplier obligations"
        actions={
          caps.permissions.includes('travel.ticketing.pay') && (
            <Button asChild>
              <WorkspaceLink href={base + '/payment-vouchers/supplier-new'}>
                New supplier payment
              </WorkspaceLink>
            </Button>
          )
        }
      />
      <WorkspaceLink className="text-link" href={base + '/payment-vouchers'}>
        Payment vouchers
      </WorkspaceLink>
      <label>
        Find supplier or voucher
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPages([]);
          }}
        />
      </label>
      {list.error && <Failure error={list.error} />}
      <Panel title="Payment register">
        <table>
          <thead>
            <tr>
              <th>Voucher</th>
              <th>Supplier</th>
              <th>Accounting date</th>
              <th>Status</th>
              <th>Payment Amount</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((d) => (
              <tr key={d.id}>
                <td>
                  <WorkspaceLink
                    className="text-link"
                    href={base + '/payment-vouchers/supplier/' + d.id}
                  >
                    {d.documentNumber ?? d.id}
                  </WorkspaceLink>
                </td>
                <td>{d.customer}</td>
                <td>{d.accountingDate ? accountingDay(d.accountingDate) : 'Unavailable'}</td>
                <td>{d.status}</td>
                <td>{d.amount ? exact(d.amount) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data?.items.length === 0 && <p>No supplier payments found.</p>}
        <div className="actions panel-actions">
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
            disabled={!list.data?.nextCursor}
            onClick={() => {
              if (list.data?.nextCursor) setPages([...pages, list.data.nextCursor]);
            }}
          >
            Next
          </Button>
        </div>
      </Panel>
    </div>
  );
}

export function SupplierPaymentEditor({
  base,
  initial,
  replacement,
  documentId,
  version,
  onSaved,
}: {
  base: string;
  initial?: SupplierPaymentDraft;
  replacement?: { supplierId: string; reference: string };
  documentId?: string;
  version?: number;
  onSaved?: () => void;
}) {
  const { company, timezone, dirty } = useCompany();
  const router = useRouter();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  const today = localDay(timezone);
  const currency = company.baseCurrency;
  const original = initial?.payments[0];
  const params = useSearchParams();
  const [supplier, setSupplier] = useState(() => {
    const linked = params.get('supplierId');
    return (
      initial?.supplierId ??
      replacement?.supplierId ??
      (linked && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(linked) ? linked : '')
    );
  });
  const [supplierCode, setSupplierCode] = useState(() =>
    (params.get('supplierCode') ?? '').slice(0, 40),
  );
  const [supplierSearch, setSupplierSearch] = useState('');
  const [date, setDate] = useState(initial?.accountingDate ?? today);
  const [paymentDate, setPaymentDate] = useState(initial?.businessDate ?? today);
  const [account, setAccount] = useState(original?.accountId ?? '');
  const [reference, setReference] = useState(original?.reference ?? replacement?.reference ?? '');
  const [amount, setAmount] = useState(original?.amount ?? '');
  const [reason, setReason] = useState(initial?.backdateReason ?? '');
  const [search, setSearch] = useState('');
  const [allocations, setAllocations] = useState<Record<string, string>>(
    Object.fromEntries(initial?.allocations.map((a) => [a.itemId, a.amount]) ?? []),
  );
  const [error, setError] = useState('');
  const supplierQuery = useDebouncedValue(supplierSearch.trim());
  const itemQuery = useDebouncedValue(search.trim());
  const options = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {});
  const matches = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: supplierQuery },
    !!supplierQuery,
  );
  const choices = supplierQuery ? matches : options;
  const inList = options.data?.suppliers.find((p) => p.id === supplier);
  // Search results may be outside the first 100 suppliers. Resolve the selected ID
  // again on a balance refresh without narrowing the normal dropdown.
  const lookup = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: supplierCode },
    Boolean(supplier && supplierCode && options.data && !inList),
  );
  const selectedSupplier = inList ?? lookup.data?.suppliers.find((p) => p.id === supplier);
  const payable = options.data?.supplierAccount;
  const items = useCompanyQuery<SupplierPayableItem[]>(
    ticketPath + '/supplier-items/' + supplier,
    { asOf: date, ...(itemQuery && { search: itemQuery }) },
    Boolean(supplier && date),
  );
  const directVoucher = useDirectVoucher('supplier_payment', !documentId);
  const command = useTicketCommand(
    documentId ?? (replacement ? 'replacement-' + replacement.reference : 'new-supplier-payment'),
  );
  const allocated = totalMoney(Object.values(allocations));
  function residual(face: string, applied: string) {
    try {
      return formatFixedDecimal(
        subtractFinancialDecimals(
          parseFinancialDecimal(face || '0'),
          parseFinancialDecimal(applied || '0'),
        ),
        4,
      );
    } catch {
      return '—';
    }
  }
  // Use the supplier's full current balance, independent of bill search and allocations.
  const outstanding = selectedSupplier?.outstanding;
  const projected =
    typeof outstanding === 'string' && !amount.startsWith('-')
      ? residual(outstanding, amount)
      : '—';
  const excess = projected.startsWith('-') ? summaryMoney(projected.slice(1), currency) : null;
  const warningId = useId();
  const go = (id: string) => {
    dirty(false);
    if (id === documentId && onSaved) onSaved();
    else router.push(base + '/payment-vouchers/supplier/' + id);
  };
  async function save(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const funding = options.data?.accounts.find((a) => a.id === account);
    const parsed = supplierPaymentDraftSchema.safeParse({
      kind: 'supplier_payment',
      supplierId: supplier,
      accountingDate: date,
      businessDate: paymentDate,
      currency,
      ...(initial?.notes && { notes: initial.notes }),
      ...(reason && { backdateReason: reason }),
      payments: [
        {
          method: funding?.method,
          accountId: account,
          reference,
          amount,
          currency,
          valueDate: paymentDate,
        },
      ],
      allocations: Object.entries(allocations)
        .filter(([, v]) => v !== '')
        .map(([itemId, v]) => ({ itemId, amount: v })),
    });
    if (!parsed.success) {
      setError(unmatchedSchemaMessage(e.currentTarget, parsed.error.issues));
      return;
    }
    if (residual(amount, allocated) !== '0.0000') {
      setError('Allocate the exact payment amount before saving.');
      return;
    }
    if (paymentDate > date || date > today || (date < today && reason.trim().length < 10)) {
      const issues = showFormIssues(e.currentTarget, [
        ...(paymentDate > date
          ? [
              {
                field: 'payments.0.valueDate',
                message: 'Use a payment date on or before the accounting date.',
              },
            ]
          : []),
        ...(date > today
          ? [
              {
                field: 'accountingDate',
                message: 'Use today’s accounting date or an earlier date.',
              },
            ]
          : []),
        ...(date < today && reason.trim().length < 10
          ? [
              {
                field: 'backdateReason',
                message: 'Enter a backdate reason of at least ten characters.',
              },
            ]
          : []),
      ]);
      setError(issues.map((issue) => issue.message).join(' '));
      return;
    }
    setError('');
    if (directVoucher.busy) return;
    const result = await command.run(
      documentId ? 'revise' : 'create',
      ticketPath + '/documents' + (documentId ? '/' + documentId : ''),
      {
        draft: parsed.data,
        ...(directVoucher.active && { postVoucher: true }),
        ...(documentId && { expectedVersion: version }),
      },
      documentId ? 'PATCH' : 'POST',
    );
    if (result) go(result.id);
  }
  return (
    <div className="stack">
      <WorkspaceLink className="text-link" href={base + '/payment-vouchers/supplier'}>
        Supplier payment register
      </WorkspaceLink>
      <PageHeading
        title={documentId ? 'Revise supplier payment' : 'New supplier payment'}
        subtitle={company.legalName + ' · ' + currency}
      />
      <TicketFeedback
        command={command}
        recover={(r) => {
          go(r.id);
        }}
      />
      {error && (
        <Notice title="Check payment details" tone="error">
          {error}
        </Notice>
      )}
      {options.error && <Failure error={options.error} />}
      {supplierQuery && matches.error && <Failure error={matches.error} />}
      <form
        onChangeCapture={() => {
          dirty(true);
        }}
        className="stack supplier-payment-form"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <fieldset disabled={command.working || Boolean(command.pending && !command.pending.absent)}>
          <Panel title="Payment details">
            <div className="form-grid">
              <SearchSelect
                label="Supplier"
                required
                validationField="supplierId"
                placeholder="Choose supplier"
                searchHint="Supplier name or code"
                value={supplier}
                selectedLabel={
                  selectedSupplier?.name ?? (supplier ? 'Selected supplier' : undefined)
                }
                options={(choices.data?.suppliers ?? [])
                  .filter((p) => p.active || p.id === supplier)
                  .map(({ id, name, code }) => ({
                    id,
                    label: name,
                    detail: code,
                  }))}
                pending={choices.isFetching || supplierSearch.trim() !== supplierQuery}
                onSearch={setSupplierSearch}
                onSelect={(id) => {
                  if (id === supplier) return;
                  setSearch('');
                  setSupplierCode(choices.data?.suppliers.find((p) => p.id === id)?.code ?? '');
                  setSupplier(id);
                  setAllocations({});
                }}
              />
              <label>
                Accounting date
                <DateInput
                  required
                  type="date"
                  data-validation-field="accountingDate"
                  value={date}
                  onChange={(e) => {
                    if (date !== e.target.value) setAllocations({});
                    setDate(e.target.value);
                  }}
                />
              </label>
              <label>
                Payment date
                <DateInput
                  required
                  type="date"
                  data-validation-field="payments.0.valueDate"
                  value={paymentDate}
                  onChange={(e) => {
                    setPaymentDate(e.target.value);
                  }}
                />
              </label>
              <label>
                Funding account
                <select
                  required
                  data-validation-field="payments.0.accountId"
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value);
                  }}
                >
                  <option value="">Choose cash or bank</option>
                  {options.data?.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Payment reference
                <input
                  required
                  maxLength={120}
                  data-validation-field="payments.0.reference"
                  value={reference}
                  onChange={(e) => {
                    setReference(e.target.value);
                  }}
                />
              </label>
              {date && date < today && (
                <label>
                  Backdate reason
                  <input
                    required
                    minLength={10}
                    data-validation-field="backdateReason"
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                    }}
                  />
                </label>
              )}
            </div>
            <div className="form-grid supplier-payment-summary">
              <label>
                Total outstanding ({currency})
                <input
                  readOnly
                  value={
                    typeof outstanding === 'string' ? summaryMoney(outstanding, currency) : '—'
                  }
                />
              </label>
              <div>
                <label>
                  Payment Amount ({currency})
                  <DecimalInput
                    required
                    data-validation-field="payments.0.amount"
                    value={amount}
                    aria-invalid={excess ? true : undefined}
                    aria-describedby={excess ? warningId : undefined}
                    onChange={(e) => {
                      setAmount(e.target.value);
                    }}
                  />
                </label>
                {excess && (
                  <p className="field-error" role="alert" id={warningId}>
                    Exceeds total outstanding by {currency} {excess}.
                  </p>
                )}
              </div>
              <label aria-live="polite">
                Remaining balance ({currency})
                <input
                  readOnly
                  value={projected === '—' || excess ? '—' : summaryMoney(projected, currency)}
                />
              </label>
            </div>
            {date && date !== today && supplier && (
              <p className="muted">
                Balances use today’s outstanding bills. The accounting date determines which bills
                you can pay.
              </p>
            )}
          </Panel>
          <Panel title="Allocate to supplier items">
            <div className="form-grid">
              {supplier && (
                <>
                  <label>
                    Payable account
                    <input
                      readOnly
                      value={
                        payable
                          ? payable.code + ' · ' + payable.name
                          : options.isFetching
                            ? 'Loading…'
                            : 'No active payable account'
                      }
                    />
                  </label>
                  <label>
                    Overdue today ({currency})
                    <input readOnly value={visibleAmount(selectedSupplier?.overdue)} />
                  </label>
                </>
              )}
              <label>
                Find invoice or settlement reference
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                  }}
                />
              </label>
            </div>
            {supplier && date && !items.isFetching && !items.error && items.data?.length === 0 && (
              <p className="muted">
                {itemQuery
                  ? 'No unpaid bills match this search.'
                  : 'No posted bills are available for allocation on this accounting date.'}
              </p>
            )}
            {items.error && <Failure error={items.error} />}
            <div
              className="table-region"
              role="region"
              aria-label="Supplier item allocations"
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th>Source voucher</th>
                    <th>Reference</th>
                    <th>Due date</th>
                    <th className="amount">Face amount</th>
                    <th className="amount">Previously allocated</th>
                    <th className="amount">Available</th>
                    <th className="amount">Allocation</th>
                    <th className="amount">Projected remaining</th>
                  </tr>
                </thead>
                <tbody>
                  {items.data?.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <WorkspaceLink
                          className="text-link"
                          href={base + '/ticketing/' + i.documentId}
                        >
                          {i.documentNumber}
                        </WorkspaceLink>
                      </td>
                      <td>{i.reference}</td>
                      <td>{i.dueDate ? accountingDay(i.dueDate) : 'Unavailable'}</td>
                      <td className="amount">{exact(i.faceAmount)}</td>
                      <td className="amount">{residual(i.faceAmount, i.remaining)}</td>
                      <td className="amount">{exact(i.remaining)}</td>
                      <td>
                        <DecimalInput
                          aria-label={'Allocate ' + i.documentNumber}
                          value={allocations[i.id] ?? ''}
                          onChange={(e) => {
                            setAllocations({ ...allocations, [i.id]: e.target.value });
                          }}
                        />
                      </td>
                      <td className="amount">{residual(i.remaining, allocations[i.id] ?? '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Allocated {allocated} · Unallocated {residual(amount, allocated)} {currency}
            </p>
          </Panel>
          <Button type="submit" disabled={directVoucher.busy}>
            {command.working
              ? directVoucher.active
                ? 'Posting…'
                : 'Saving draft…'
              : directVoucher.label}
          </Button>
        </fieldset>
      </form>
    </div>
  );
}
