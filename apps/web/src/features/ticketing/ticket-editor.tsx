'use client';
import { useEffect, useRef, useState, type SubmitEvent, type ReactNode } from 'react';
import { Banknote, List, Plus, Save, Trash2, X } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  ticketDraftSchema,
  ticketSaleDraftSchema,
  type FinancialYearDto,
  type TicketDraft,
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
import { accountingDay, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';

type SaleLine = TicketSaleDraft['lines'][number];
type Payment = TicketReceiptDraft['payments'][number];
type Allocation = TicketReceiptDraft['allocations'][number];
interface OpenItem {
  id: string;
  documentId: string;
  documentNumber: string;
  dueDate: string;
  remaining: string;
}
interface EditorProps {
  base: string;
  kind: 'sale' | 'receipt';
  initial?: TicketDraft;
  documentId?: string;
  version?: number;
  customerId?: string;
  itemId?: string;
  onClose?: () => void;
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

function input(
  label: string,
  value: string,
  apply: (value: string) => void,
  options: { date?: boolean; money?: boolean } = {},
) {
  return (
    <label>
      {label}
      <input
        aria-label={label}
        type={options.date ? 'date' : 'text'}
        inputMode={options.money ? 'decimal' : undefined}
        value={value}
        onChange={(event) => {
          apply(event.target.value);
        }}
      />
    </label>
  );
}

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
function changeRow<T>(values: T[], index: number, changes: Partial<T>) {
  return values.map((value, position) => (position === index ? { ...value, ...changes } : value));
}

type TicketPrices = Pick<SaleLine, 'sell' | 'cost' | 'supplierTax'>;
const ticketPriceSchema = ticketSaleDraftSchema.shape.lines.element.pick({
  sell: true,
  cost: true,
  supplierTax: true,
});

function SaleEntryRail({
  draft,
  base,
  currency,
  sell,
  cost,
  difference,
  apply,
}: {
  draft: TicketSaleDraft;
  base: string;
  currency: string;
  sell: string;
  cost: string;
  difference: string;
  apply: (index: number, prices: TicketPrices) => void;
}) {
  const { caps } = useCompany();
  const [ticket, setTicket] = useState('0');
  const [prices, setPrices] = useState<TicketPrices>({ cost: '', sell: '', supplierTax: '' });
  const [issue, setIssue] = useState('');
  const [applied, setApplied] = useState('');
  function applyPrices() {
    setApplied('');
    const index = Number(ticket);
    const parsed = ticketPriceSchema.safeParse(prices);
    if (!draft.lines[index] || !parsed.success) {
      setIssue('Select a ticket and enter exact cost, tax and selling amounts.');
      return;
    }
    if (parseFinancialDecimal(parsed.data.supplierTax).greaterThan(parsed.data.cost)) {
      setIssue('Supplier tax must fit within the recorded supplier cost.');
      return;
    }
    apply(index, parsed.data);
    setIssue('');
    setApplied('Prices applied to ticket ' + String(index + 1) + '.');
  }
  return (
    <aside className="ticket-sale-rail" aria-label="Sale totals and collection">
      <Panel title="Cost & Sell Calculator">
        <div className="ticket-rail-fields">
          <label>
            Ticket line
            <select
              value={draft.lines[Number(ticket)] ? ticket : '0'}
              onChange={(event) => {
                setTicket(event.target.value);
              }}
            >
              {draft.lines.map((_, index) => (
                <option key={index} value={String(index)}>
                  Ticket {index + 1}
                </option>
              ))}
            </select>
          </label>
          {input(
            'Calculator supplier cost',
            prices.cost,
            (cost) => {
              setPrices({ ...prices, cost });
            },
            { money: true },
          )}
          {input(
            'Calculator included tax',
            prices.supplierTax,
            (supplierTax) => {
              setPrices({ ...prices, supplierTax });
            },
            { money: true },
          )}
          {input(
            'Calculator selling amount',
            prices.sell,
            (sell) => {
              setPrices({ ...prices, sell });
            },
            { money: true },
          )}
        </div>
        <div className="ticket-rail-actions">
          <Button type="button" variant="outline" onClick={applyPrices}>
            Apply to ticket
          </Button>
          {issue && <p role="alert">{issue}</p>}
          {applied && <p role="status">{applied}</p>}
        </div>
      </Panel>
      <Panel title="Sub Total" aside={<span>{currency}</span>}>
        <dl className="ticket-sale-subtotals" aria-live="polite">
          <div>
            <dt>Tickets</dt>
            <dd>{draft.lines.length}</dd>
          </div>
          <div>
            <dt>Included supplier tax</dt>
            <dd>{exact(totalMoney(draft.lines.map((row) => row.supplierTax)))}</dd>
          </div>
          <div>
            <dt>Supplier cost</dt>
            <dd>{exact(cost)}</dd>
          </div>
          <div>
            <dt>Selling amount</dt>
            <dd>{exact(sell)}</dd>
          </div>
          <div>
            <dt>Margin</dt>
            <dd>{exact(difference)}</dd>
          </div>
        </dl>
      </Panel>
      <Panel title="Bank Details">
        <div className="ticket-rail-actions">
          <p className="muted">
            Record cash or bank collections against posted sales using a receipt voucher.
          </p>
          {caps.permissions.includes('travel.ticketing.collect') && (
            <Button asChild variant="outline">
              <a href={base + '/ticketing/new-receipt'}>
                <Banknote size={15} /> Receipt voucher
              </a>
            </Button>
          )}
        </div>
      </Panel>
    </aside>
  );
}

export function TicketEditor({
  base,
  kind,
  initial,
  documentId,
  version,
  customerId,
  itemId,
  onClose,
}: EditorProps) {
  const { company, timezone, dirty, caps } = useCompany();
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
            payments: [payment(currency, today)],
            allocations: [{ itemId: itemId ?? '', amount: '' }],
          }),
  );
  const [search, setSearch] = useState('');
  const lookups = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    search ? { search } : {},
    caps.permissions.includes('travel.master.read'),
  );
  const all = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    {},
    caps.permissions.includes('travel.master.read'),
  );
  const showMasters = kind === 'sale' && caps.permissions.includes('travel.master.read');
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
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    kind === 'sale' && caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find(
    (item) => draft.accountingDate >= item.startDate && draft.accountingDate <= item.endDate,
  );
  const items = useCompanyQuery<OpenItem[]>(
    ticketPath + '/open-items/' + draft.customerId,
    {},
    draft.kind === 'receipt' && Boolean(draft.customerId),
  );
  const [validation, setValidation] = useState<string[]>([]);
  const command = useTicketCommand(documentId ?? 'new-' + kind + (itemId ?? ''));
  const customer =
    (lookups.data?.customers ?? []).find((p) => p.id === draft.customerId) ??
    all.data?.customers.find((p) => p.id === draft.customerId);
  const customers =
    lookups.data?.customers.filter((p) => draft.kind === 'receipt' || p.active) ?? [];
  const selectedCustomers =
    customer && !customers.some((p) => p.id === customer.id) ? [customer, ...customers] : customers;
  const allowed =
    draft.kind === 'sale'
      ? caps.permissions.includes('travel.ticketing.draft') &&
        caps.permissions.includes('travel.ticketing.cost')
      : caps.permissions.includes('travel.ticketing.collect');
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (onClose) modal.current?.showModal();
  }, [onClose]);
  function set(next: TicketDraft) {
    setDraft(next);
    dirty(true);
  }
  function go(id: string) {
    dirty(false);
    window.location.assign(base + '/ticketing/' + id);
  }
  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidation([]);
    const parsed = ticketDraftSchema.safeParse(draft);
    if (!parsed.success) {
      setValidation(
        parsed.error.issues.map((issue) => issue.path.join(' · ') + ' — ' + issue.message),
      );
      return;
    }
    const result = await command.run(
      documentId ? 'revise' : 'create',
      ticketPath + '/documents' + (documentId ? '/' + documentId : ''),
      { draft: parsed.data, ...(documentId && { expectedVersion: version }) },
      documentId ? 'PATCH' : 'POST',
    );
    if (result) go(result.id);
  };
  const sell = totalMoney(
    draft.kind === 'sale'
      ? draft.lines.map((row) => row.sell)
      : draft.payments.map((row) => row.amount),
  );
  const cost = totalMoney(
    draft.kind === 'sale'
      ? draft.lines.map((row) => row.cost)
      : draft.allocations.map((row) => row.amount),
  );
  const difference = formatFixedDecimal(subtractFinancialDecimals(sell, cost), 4);
  const title =
    draft.kind === 'sale'
      ? documentId
        ? 'Edit ticket sale'
        : 'New ticket sale'
      : 'Receipt voucher';
  const keyField = (name: keyof Omit<TicketDraft, 'kind'>, value: string | undefined) => {
    set({ ...draft, [name]: value });
  };
  const content = !allowed ? (
    <Notice title="Access restricted" tone="error">
      This company role cannot prepare the document.
    </Notice>
  ) : (
    <div className="stack">
      <PageHeading
        title={title}
        subtitle={company.legalName + ' · ' + currency}
        actions={
          onClose ? (
            <Button
              variant="outline"
              onClick={() => {
                dirty(false);
                onClose();
              }}
              aria-label="Close voucher"
            >
              <X size={16} /> Close
            </Button>
          ) : (
            <Button asChild variant="outline">
              <a href={base + '/ticketing'}>
                <List size={16} /> Data List
              </a>
            </Button>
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
      {(sources.error ?? routes.error) && <Failure error={sources.error ?? routes.error} />}
      {items.error && <Failure error={items.error} />}
      {validation.length > 0 && (
        <Notice title="Check the entered details" tone="error">
          <ul>
            {validation.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
        </Notice>
      )}
      <form
        className={draft.kind === 'sale' ? 'ticket-sale-form' : 'stack'}
        onSubmit={(event) => void save(event)}
      >
        <Panel title={draft.kind === 'sale' ? 'Receipt Details' : 'Collection details'}>
          <div className="ticket-fields">
            {input(
              'Accounting date',
              draft.accountingDate,
              (v) => {
                keyField('accountingDate', v);
              },
              {
                date: true,
              },
            )}
            {draft.kind === 'sale' && (
              <>
                <label>
                  Fiscal year
                  <input
                    aria-label="Fiscal year"
                    readOnly
                    value={
                      year ? accountingDay(year.startDate) + '–' + accountingDay(year.endDate) : ''
                    }
                    placeholder={years.data ? 'No matching year' : 'From accounting date'}
                  />
                </label>
                {input(
                  'Travel date',
                  draft.travelDate,
                  (value) => {
                    set({ ...draft, travelDate: value });
                  },
                  { date: true },
                )}
                <label>
                  Source
                  <select
                    aria-label="Source"
                    value={draft.sourceId ?? ''}
                    onChange={(event) => {
                      const selected = sources.data?.find(
                        (entry) => entry.id === event.target.value,
                      );
                      set({
                        ...draft,
                        sourceId: selected?.id,
                        purchaseSource: selected?.name ?? '',
                      });
                    }}
                  >
                    {options(sources.data ?? [], 'Enter source manually')}
                  </select>
                </label>
              </>
            )}
            <label>
              {draft.kind === 'sale' ? 'Agent / customer' : 'Billed customer'}
              <select
                aria-label="Billed customer"
                value={draft.customerId}
                onChange={(event) => {
                  const next = event.target.value;
                  set(
                    draft.kind === 'receipt'
                      ? { ...draft, customerId: next, allocations: [{ itemId: '', amount: '' }] }
                      : { ...draft, customerId: next },
                  );
                }}
              >
                {options(selectedCustomers, 'Select agent or direct customer')}
              </select>
            </label>
            {input('Find customer', search, setSearch)}
            {draft.kind === 'sale' && (
              <>
                <label>
                  Route
                  <select
                    aria-label="Route"
                    value={draft.routeId ?? ''}
                    onChange={(event) => {
                      const selected = routes.data?.find(
                        (entry) => entry.id === event.target.value,
                      );
                      set({
                        ...draft,
                        routeId: selected?.id,
                        route: selected?.name,
                        sector: selected?.sector ?? '',
                      });
                    }}
                  >
                    {options(routes.data ?? [], 'Enter sector manually')}
                  </select>
                </label>
                {draft.routeId ? (
                  <label>
                    Sector
                    <input aria-label="Sector" readOnly value={draft.sector} />
                  </label>
                ) : (
                  input('Sector', draft.sector, (value) => {
                    set({ ...draft, sector: value });
                  })
                )}
              </>
            )}
            {input(
              draft.kind === 'receipt' ? 'Payment date' : 'Business date',
              draft.businessDate,
              (v) => {
                keyField('businessDate', v);
              },
              { date: true },
            )}
            {input('Backdate reason', draft.backdateReason ?? '', (v) => {
              keyField('backdateReason', v || undefined);
            })}
            {draft.kind === 'sale' ? (
              <>
                <label>
                  Supplier
                  <select
                    aria-label="Supplier"
                    value={draft.supplierId}
                    onChange={(event) => {
                      set({ ...draft, supplierId: event.target.value });
                    }}
                  >
                    {options(all.data?.suppliers.filter((p) => p.active) ?? [], 'Select supplier')}
                  </select>
                </label>
                {!draft.sourceId &&
                  input('Purchase source', draft.purchaseSource, (value) => {
                    set({ ...draft, purchaseSource: value });
                  })}
                {input('Settlement reference', draft.settlementReference, (value) => {
                  set({ ...draft, settlementReference: value });
                })}
                {input('PNR', draft.pnr, (value) => {
                  set({ ...draft, pnr: value });
                })}
                {input('Internal salesperson', draft.salesperson ?? '', (value) => {
                  set({ ...draft, salesperson: value || undefined });
                })}
                {input('Invoice reference', draft.invoiceReference ?? '', (value) => {
                  set({ ...draft, invoiceReference: value || undefined });
                })}
              </>
            ) : (
              input('Actual payer', draft.payer ?? '', (value) => {
                set({ ...draft, payer: value || undefined });
              })
            )}
            {input('Notes', draft.notes ?? '', (value) => {
              keyField('notes', value || undefined);
            })}
          </div>
          {customer && (
            <div className="ticket-customer-strip">
              <span>{customer.kind === 'agent' ? 'B2B agent' : 'Direct customer'}</span>
              <span>
                Outstanding <b>{exact(customer.outstanding)}</b>
              </span>
              <span>
                Overdue <b>{exact(customer.overdue)}</b>
              </span>
              <span>
                Credit limit{' '}
                <b>
                  {customer.creditLimit !== null
                    ? exact(customer.creditLimit)
                    : 'No configured limit'}
                </b>
              </span>
              <span>
                Available credit{' '}
                <b>{customer.availableCredit !== null ? exact(customer.availableCredit) : '—'}</b>
              </span>
              <span>
                Terms <b>{customer.termsDays} days</b>
              </span>
              <span>
                Applicable credits <b>{exact(customer.applicableCredits)}</b>
              </span>
              {caps.permissions.includes('travel.reporting.read') && (
                <a className="text-link" href={base + '/ticket-dashboard/' + customer.id}>
                  Customer statement
                </a>
              )}
            </div>
          )}
        </Panel>
        {draft.kind === 'sale' ? (
          <>
            <Panel
              title="Ticket Details"
              aside={<span className="muted">Issued tickets · supplier credit</span>}
            >
              <div className="table-region" tabIndex={0} aria-label="Ticket lines">
                <table className="ticket-entry ticket-sale-grid">
                  <colgroup>
                    <col className="ticket-passenger-column" />
                    <col className="ticket-category-column" />
                    <col span={3} className="ticket-carrier-column" />
                    <col className="ticket-number-column" />
                    <col span={3} className="ticket-money-column" />
                    <col className="ticket-remove-column" />
                  </colgroup>
                  <thead>
                    <tr>
                      {[
                        'Passenger',
                        'Category',
                        'Issuer',
                        'Carrier',
                        'Flight',
                        'Ticket number',
                        'Supplier tax',
                        'Supplier cost',
                        'Selling amount',
                        'Remove',
                      ].map((name) => (
                        <th key={name}>{name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.lines.map((row, index) => {
                      const change = (value: Partial<SaleLine>) => {
                        set({ ...draft, lines: changeRow(draft.lines, index, value) });
                      };
                      const n = String(index + 1);
                      return (
                        <tr key={index}>
                          <td>
                            {input('Passenger ' + n, row.passenger, (v) => {
                              change({ passenger: v });
                            })}
                          </td>
                          <td>
                            <select
                              aria-label={'Category ' + n}
                              value={row.category}
                              onChange={(event) => {
                                change({ category: event.target.value as SaleLine['category'] });
                              }}
                            >
                              <option value="adult">Adult</option>
                              <option value="child">Child</option>
                              <option value="infant">Infant</option>
                            </select>
                          </td>
                          <td>
                            {input('Issuer ' + n, row.issuer, (v) => {
                              change({ issuer: v.toUpperCase() });
                            })}
                          </td>
                          <td>
                            {input('Carrier ' + n, row.carrier, (v) => {
                              change({ carrier: v.toUpperCase() });
                            })}
                          </td>
                          <td>
                            {input('Flight ' + n, row.flight ?? '', (v) => {
                              change({ flight: v || undefined });
                            })}
                          </td>
                          <td>
                            {input('Ticket number ' + n, row.ticketNumber, (v) => {
                              change({ ticketNumber: v });
                            })}
                          </td>
                          <td>
                            {input(
                              'Supplier tax ' + n,
                              row.supplierTax,
                              (v) => {
                                change({ supplierTax: v });
                              },
                              { money: true },
                            )}
                          </td>
                          <td>
                            {input(
                              'Supplier cost ' + n,
                              row.cost,
                              (v) => {
                                change({ cost: v });
                              },
                              {
                                money: true,
                              },
                            )}
                          </td>
                          <td>
                            {input(
                              'Selling amount ' + n,
                              row.sell,
                              (v) => {
                                change({ sell: v });
                              },
                              {
                                money: true,
                              },
                            )}
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              aria-label={'Remove ticket ' + n}
                              disabled={draft.lines.length === 1}
                              onClick={() => {
                                set({
                                  ...draft,
                                  lines: draft.lines.filter((_, position) => position !== index),
                                });
                              }}
                            >
                              <Trash2 size={15} />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="workflow-tools">
                <small className="muted">
                  Enter the tax included in the supplier document. Enter 0 if the source shows none.
                </small>
                <Button
                  type="button"
                  variant="outline"
                  disabled={draft.lines.length >= 60}
                  onClick={() => {
                    set({ ...draft, lines: [...draft.lines, line()] });
                    requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLInputElement>(
                          'input[aria-label="Passenger ' + String(draft.lines.length + 1) + '"]',
                        )
                        ?.focus(),
                    );
                  }}
                >
                  <Plus size={15} /> Add ticket
                </Button>
              </div>
            </Panel>
          </>
        ) : (
          <>
            <Panel
              title="Payment breakdown"
              aside={<span className="muted">Actual cash and bank collections</span>}
            >
              <div className="table-region" tabIndex={0} aria-label="Voucher payment lines">
                <table className="ticket-entry">
                  <thead>
                    <tr>
                      {[
                        'Method',
                        'Receiving account',
                        'Value date',
                        'Reference',
                        'Amount',
                        'Remove',
                      ].map((name) => (
                        <th key={name}>{name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.payments.map((row, index) => {
                      const change = (value: Partial<Payment>) => {
                        set({ ...draft, payments: changeRow(draft.payments, index, value) });
                      };
                      const n = String(index + 1);
                      return (
                        <tr key={index}>
                          <td>
                            <select
                              aria-label={'Payment method ' + n}
                              value={row.method}
                              onChange={(event) => {
                                change({
                                  method: event.target.value as Payment['method'],
                                  accountId: '',
                                });
                              }}
                            >
                              <option value="cash">Cash</option>
                              <option value="bank">Bank</option>
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={'Receiving account ' + n}
                              value={row.accountId}
                              onChange={(event) => {
                                change({ accountId: event.target.value });
                              }}
                            >
                              {options(
                                all.data?.accounts.filter(
                                  (account) => account.method === row.method,
                                ) ?? [],
                                'Select receiving account',
                              )}
                            </select>
                          </td>
                          <td>
                            {input(
                              'Value date ' + n,
                              row.valueDate,
                              (v) => {
                                change({ valueDate: v });
                              },
                              { date: true },
                            )}
                          </td>
                          <td>
                            {input('Payment reference ' + n, row.reference ?? '', (v) => {
                              change({ reference: v || undefined });
                            })}
                          </td>
                          <td>
                            {input(
                              'Payment amount ' + n,
                              row.amount,
                              (v) => {
                                change({ amount: v });
                              },
                              { money: true },
                            )}
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              aria-label={'Remove payment ' + n}
                              disabled={draft.payments.length === 1}
                              onClick={() => {
                                set({
                                  ...draft,
                                  payments: draft.payments.filter(
                                    (_, position) => position !== index,
                                  ),
                                });
                              }}
                            >
                              <Trash2 size={15} />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="workflow-tools">
                <Button
                  type="button"
                  variant="outline"
                  disabled={draft.payments.length >= 24}
                  onClick={() => {
                    set({
                      ...draft,
                      payments: [...draft.payments, payment(currency, draft.businessDate)],
                    });
                  }}
                >
                  <Plus size={15} /> Add payment
                </Button>
              </div>
            </Panel>
            <Panel title="Allocate to open documents">
              <div className="table-region" tabIndex={0} aria-label="Voucher allocations">
                <table className="ticket-entry">
                  <thead>
                    <tr>
                      <th>Open document</th>
                      <th>Remaining</th>
                      <th>Allocation amount</th>
                      <th>Remove</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.allocations.map((row: Allocation, index) => {
                      const n = String(index + 1);
                      const open = items.data?.find((item) => item.id === row.itemId);
                      const change = (value: Partial<Allocation>) => {
                        set({ ...draft, allocations: changeRow(draft.allocations, index, value) });
                      };
                      return (
                        <tr key={index}>
                          <td>
                            <select
                              aria-label={'Open document ' + n}
                              value={row.itemId}
                              onChange={(event) => {
                                change({ itemId: event.target.value });
                              }}
                            >
                              <option value="">Select document</option>
                              {row.itemId && !open && (
                                <option value={row.itemId}>Previously selected document</option>
                              )}
                              {items.data?.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.documentNumber} · {exact(item.remaining)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="amount">{open ? exact(open.remaining) : '—'}</td>
                          <td>
                            {input(
                              'Allocation amount ' + n,
                              row.amount,
                              (v) => {
                                change({ amount: v });
                              },
                              { money: true },
                            )}
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              aria-label={'Remove allocation ' + n}
                              disabled={draft.allocations.length === 1}
                              onClick={() => {
                                set({
                                  ...draft,
                                  allocations: draft.allocations.filter(
                                    (_, position) => position !== index,
                                  ),
                                });
                              }}
                            >
                              <Trash2 size={15} />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="workflow-tools">
                <Button
                  type="button"
                  variant="outline"
                  disabled={draft.allocations.length >= 60}
                  onClick={() => {
                    set({
                      ...draft,
                      allocations: [...draft.allocations, { itemId: '', amount: '' }],
                    });
                  }}
                >
                  <Plus size={15} /> Add allocation
                </Button>
              </div>
            </Panel>
          </>
        )}
        {draft.kind === 'sale' && (
          <SaleEntryRail
            draft={draft}
            base={base}
            currency={currency}
            sell={sell}
            cost={cost}
            difference={difference}
            apply={(index, prices) => {
              set({ ...draft, lines: changeRow(draft.lines, index, prices) });
            }}
          />
        )}
        <div
          className={draft.kind === 'sale' ? 'ticket-sale-action' : 'ticket-totals'}
          aria-live="polite"
        >
          {draft.kind === 'receipt' && (
            <>
              <span>
                Payment rows <b>{draft.payments.length}</b>
              </span>
              <span>
                Received · {currency} <b>{exact(sell)}</b>
              </span>
              <span>
                Allocated · {currency} <b>{exact(cost)}</b>
              </span>
              <span>
                Available to allocate · {currency} <b>{exact(difference)}</b>
              </span>
            </>
          )}
          <Button
            type="submit"
            disabled={command.working || Boolean(command.pending && !command.pending.absent)}
          >
            <Save size={16} /> Save draft
          </Button>
        </div>
      </form>
    </div>
  );
  return onClose ? (
    <dialog
      className="native-dialog ticket-drawer"
      ref={modal}
      onCancel={() => {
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
