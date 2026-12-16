'use client';

import { DateInput } from '../../src/shared/date-input';
import { SearchSelect } from '../../src/shared/search-select';
import { showFormIssues } from '../../src/shared/form-validation';
import { Panel, Notice } from './ticket-panels';
import { receiptRows } from './register-data';
import type { Draft } from './preview-store';
import type { Choices } from './editor';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';

import {
  ChevronDown,
  ClipboardList,
  ListFilter,
  Pin,
  Plus,
  Printer,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Ticket,
} from 'lucide-react';
import { z } from 'zod';
import { Button } from '@erp/ui/button';
import { ticketSaleRegisterQuerySchema, type TicketSaleRegister } from '@erp/contracts';
import { accountingDay } from './edition';
import {
  prepareReceiptPrint,
  receiptPrintLimit,
  type ReceiptPrintPosition,
} from '../../src/features/ticketing/receipt-print';
import { SaleRows, TicketRows } from './receipt-register-tables';

type Mode = 'list' | 'details';

type Sale = TicketSaleRegister['items'][number];
const viewFields = [
  'from',
  'to',
  'status',
  'category',
  'customerId',
  'partyKind',
  'receiptNumber',
  'preparer',
  'sort',
  'pageSize',
] as const;
const viewSchema = z.object({
  filter: z.partialRecord(z.enum(viewFields), z.string().max(80)),
  mode: z.enum(['list', 'details']),
  pin: z.boolean(),
});
const searchKeys = ['receiptNumber', 'pnr', 'ticket', 'phone', 'customerId'];
// Same search, view, paging and print workflow as the MY receipt register.
// Its only transaction source here is this session’s in-memory working set.
export function ReceiptRegister({
  drafts,
  choices,
  today,
  open,
  saved,
  user,
  scope,
}: {
  drafts: Draft[];
  choices?: Choices;
  today: string;
  open: (id: string) => void;
  saved: boolean;
  user: string;
  scope: string;
}) {
  const start = new Date(today + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - 6);
  const defaults = { preparer: 'me', pageSize: '50' };
  const viewKey = 'bd-receipt-register:' + scope;
  const [filter, setFilter] = useState<Record<string, string>>(defaults);
  const [pageSize, setPageSize] = useState(filter.pageSize ?? '50');
  const [withDates, setWithDates] = useState(Boolean(filter.from && filter.to));
  const [mode, setMode] = useState<Mode>('list');
  const [pin, setPin] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const [viewMessage, setViewMessage] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [tools, setTools] = useState<'print' | 'view'>();
  const [dirty, setDirty] = useState(false);
  const [searchBy, setSearchBy] = useState('receiptNumber');
  const [searchValues, setSearchValues] = useState(filter);
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(Object.keys(filter).map((key) => [key, true])),
  );
  const toggle = (key: string, on: boolean) => {
    setEnabled((previous) => ({ ...previous, [key]: on }));
  };
  const [issues, setIssues] = useState<string[]>([]);
  const buyers = choices?.agents ?? [];
  const routes = choices?.routes ?? [];
  const sources = [
    ...new Set(
      drafts
        .map((d) =>
          d.view === 'source' ? d.fields.Name : d.view === 'receipt' ? d.fields.Source : '',
        )
        .filter(Boolean),
    ),
  ];
  const sectorField = useRef<HTMLInputElement>(null);
  const carrierField = useRef<HTMLInputElement>(null);
  const data = useMemo(() => receiptRows(drafts, filter, user), [drafts, filter, user]);
  function refresh() {
    setFilter({ ...filter });
    setViewMessage('Receipts refreshed.');
  }
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  function edited() {
    exportRequest.current?.abort();
    setContinuation(undefined);
    setDirty(true);
    setViewMessage('');
    setIssues([]);
  }

  function searchValue(key: string) {
    return {
      value: searchValues[key] ?? '',
      required: key !== searchBy,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        setSearchValues({ ...searchValues, [key]: event.target.value });
      },
    };
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = Object.fromEntries(
      [...new FormData(event.currentTarget)].flatMap(([key, value]) =>
        typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [],
      ),
    );
    next.preparer = 'me';
    const parsed = ticketSaleRegisterQuerySchema.safeParse(next);
    if (!parsed.success) {
      const unmatched = showFormIssues(
        event.currentTarget,
        parsed.error.issues.map(({ path, message }) => ({
          field: path,
          message:
            path[0] === 'phone'
              ? 'Enter at least three digits and use only phone number characters.'
              : path[0] === 'ticket'
                ? 'Enter a ticket number with 3 to 18 digits.'
                : message,
        })),
      );
      setIssues(unmatched.map(({ message }) => message ?? 'Check this filter.'));
      return;
    }
    setDirty(false);
    setTools(undefined);
    setViewMessage('');
    setIssues([]);
    setMode(event.nativeEvent.submitter?.getAttribute('value') === 'details' ? 'details' : 'list');
    const requested = { ...next, pageSize };
    setFilter(requested);
  }
  function changePage(page: number) {
    setFilter((previous) => ({ ...previous, page: String(page) }));
  }
  function changeSize(size: string) {
    setPageSize(size);
    setFilter((previous) => ({ ...previous, page: '1', pageSize: size }));
  }
  const exportRequest = useRef<AbortController | null>(null);
  const [printing, setPrinting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [printBatch, setPrintBatch] = useState<{ rows: Sale[]; start: number }>();
  const [continuation, setContinuation] = useState<ReceiptPrintPosition>();
  const printRows = printBatch?.rows;
  useEffect(() => {
    setContinuation(undefined);
    return () => exportRequest.current?.abort();
  }, [viewKey, filter]);
  async function print(printMode: Mode, resume?: ReceiptPrintPosition) {
    if (exportRequest.current || dirty) return;
    setTools(undefined);
    const controller = new AbortController();
    exportRequest.current = controller;
    setPrinting(true);
    setProgress(resume?.offset ?? 0);
    setViewMessage('');
    setIssues([]);
    try {
      const batch = await prepareReceiptPrint({
        mode: printMode,
        total: data.total,
        oldest: filter.sort === 'oldest',
        signal: controller.signal,
        resume,
        onProgress: setProgress,
        load: (page) =>
          Promise.resolve(
            receiptRows(drafts, { ...filter, page: String(page), pageSize: '100' }, user),
          ),
      });
      controller.signal.throwIfAborted();
      flushSync(() => {
        setPrintBatch(batch);
        setMode(printMode);
      });
      window.print();
      setContinuation(batch.next);
    } catch (error) {
      if (!controller.signal.aborted) {
        setContinuation(undefined);
        setIssues([
          error instanceof Error ? error.message : 'The full register could not be loaded.',
        ]);
        refresh();
      }
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setMode(mode);
      setPrintBatch(undefined);
      setPrinting(false);
    }
  }
  function saveView() {
    try {
      const saved = Object.fromEntries(
        viewFields.flatMap((field) => (filter[field] ? [[field, filter[field]]] : [])),
      );
      sessionStorage.setItem(viewKey, JSON.stringify({ filter: saved, mode, pin }));
      const skipped = optionalFilters.filter(({ key }) => filter[key] && !saved[key]);
      setViewMessage(
        skipped.length
          ? 'View saved. Excluded filters include ' +
              skipped.map(({ label }) => label).join(', ') +
              '.'
          : 'Current filters and layout saved.',
      );
      setTools(undefined);
    } catch {
      setViewMessage('This browser could not save the view.');
    }
  }
  function loadView() {
    try {
      const stored = sessionStorage.getItem(viewKey);
      if (!stored) {
        setViewMessage('No view is saved in this browser.');
        return;
      }
      const view = viewSchema.parse(JSON.parse(stored));
      if (!ticketSaleRegisterQuerySchema.safeParse(view.filter).success)
        throw new Error('Invalid view');
      const next = { ...view.filter, preparer: 'me' };
      setFilter(next);
      setSearchBy('receiptNumber');
      setSearchValues(next);
      setDirty(false);
      setAdvanced(false);
      setTools(undefined);
      setEnabled(Object.fromEntries(Object.keys(next).map((key) => [key, true])));
      setPageSize(view.filter.pageSize ?? '50');
      setWithDates(Boolean(view.filter.from && view.filter.to));
      setMode(view.mode);
      setPin(view.pin);
      setFormVersion((version) => version + 1);
      setIssues([]);
      setViewMessage('Saved view applied.');
    } catch {
      setViewMessage('The saved view could not be loaded.');
    }
  }

  const optionalFilters: {
    key: string;
    label: string;
    field: ReactNode;
  }[] = [
    {
      key: 'receiptNumber',
      label: 'Receipt number',
      field: (
        <input
          name="receiptNumber"
          aria-label="Receipt number"
          {...searchValue('receiptNumber')}
          maxLength={80}
          placeholder="Enter a receipt number"
        />
      ),
    },
    {
      key: 'partyKind',
      label: 'Customer type',
      field: (
        <select
          name="partyKind"
          aria-label="Customer type"
          required
          defaultValue={filter.partyKind ?? ''}
        >
          <option value="">Select a customer type</option>
          <option value="agent">Agent</option>
          <option value="direct">Direct customer</option>
        </select>
      ),
    },
    {
      key: 'sector',
      label: 'Sector',
      field: (
        <input
          ref={sectorField}
          name="sector"
          aria-label="Sector"
          required
          defaultValue={filter.sector ?? ''}
          maxLength={80}
          list="sale-receipt-sectors"
          placeholder="Enter a sector"
        />
      ),
    },
    {
      key: 'carrier',
      label: 'Carrier',
      field: (
        <input
          ref={carrierField}
          name="carrier"
          aria-label="Carrier"
          required
          defaultValue={filter.carrier ?? ''}
          maxLength={3}
          list="sale-receipt-carriers"
          placeholder="Enter a carrier code"
        />
      ),
    },
    {
      key: 'routeLookup',
      label: 'Route lookup',

      field: (
        <>
          <SearchSelect
            label="Apply a route’s sector and carrier"
            hideLabel
            placeholder="Fill sector and carrier"
            searchHint="Search by name or code"
            options={routes.map((r) => ({
              id: r.label,
              label: r.label,
              disabled: !r.sector || !r.carrier,
            }))}
            value=""
            onSelect={(id) => {
              const route = routes.find((r) => r.label === id);
              if (!route?.sector || !route.carrier || !sectorField.current || !carrierField.current)
                return;
              sectorField.current.value = route.sector;
              carrierField.current.value = route.carrier;
              edited();
              setEnabled((previous) => ({ ...previous, sector: true, carrier: true }));
              setViewMessage(
                'Sector and carrier filled from ' + route.label + '. Choose List View to apply.',
              );
            }}
          />
        </>
      ),
    },
    {
      key: 'source',
      label: 'Source',
      field: (
        <input
          name="source"
          aria-label="Source"
          required
          defaultValue={filter.source ?? ''}
          maxLength={80}
          list="sale-receipt-sources"
          placeholder="Enter a source"
        />
      ),
    },
    {
      key: 'flight',
      label: 'Flight',
      field: (
        <input
          name="flight"
          aria-label="Flight"
          required
          defaultValue={filter.flight ?? ''}
          maxLength={16}
          placeholder="Flight number"
        />
      ),
    },
    {
      key: 'phone',
      label: 'Phone',

      field: (
        <input
          type="tel"
          name="phone"
          aria-label="Phone"
          {...searchValue('phone')}
          maxLength={35}
          autoComplete="off"
          placeholder="Customer phone"
        />
      ),
    },
    {
      key: 'pnr',
      label: 'PNR',
      field: (
        <input
          name="pnr"
          aria-label="PNR"
          {...searchValue('pnr')}
          maxLength={35}
          placeholder="Booking reference"
        />
      ),
    },
    {
      key: 'customerId',
      label: 'Agent / customer',

      field: (
        <SearchSelect
          label="Agent / customer"
          hideLabel
          name="customerId"
          required={searchBy !== 'customerId'}
          placeholder="Select a customer"
          searchHint="Search by name or code"
          options={buyers.map((b) => ({ id: b.id, label: b.label }))}
          value={searchValues.customerId}
          onSelect={(customerId) => {
            setSearchValues({ ...searchValues, customerId });
            edited();
          }}
        />
      ),
    },
    {
      key: 'category',
      label: 'Passenger type',
      field: (
        <select
          name="category"
          aria-label="Passenger type"
          required
          defaultValue={filter.category ?? ''}
        >
          <option value="">Select a passenger type</option>
          <option value="adult">Adult</option>
          <option value="child">Child</option>
          <option value="infant">Infant</option>
        </select>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      field: (
        <select name="status" aria-label="Status" required defaultValue={filter.status ?? ''}>
          <option value="">Select a status</option>
          <option value="pending_accounting">Pending accounting</option>
          <option value="draft">Draft</option>
          <option value="submitted">Submitted</option>
          <option value="approved">Approved</option>
          <option value="posted">Posted</option>
          <option value="cancelled">Cancelled</option>
        </select>
      ),
    },
    {
      key: 'ticket',
      label: 'Ticket',
      field: (
        <input
          name="ticket"
          aria-label="Ticket"
          {...searchValue('ticket')}
          inputMode="numeric"
          pattern="[0-9]+"
          maxLength={18}
          placeholder="Ticket number"
        />
      ),
    },
  ];

  const searchOptions = searchKeys.flatMap((field) =>
    optionalFilters.filter(({ key }) => key === field),
  );
  const otherFilters = optionalFilters.filter(({ key }) => key !== searchBy);
  const enabledCount = otherFilters.filter(({ key }) => enabled[key]).length;
  const appliedFilters = [
    ...(filter.from && filter.to
      ? [
          {
            key: 'dates',
            label: 'Entry date',
            value: accountingDay(filter.from) + ' \u2013 ' + accountingDay(filter.to),
          },
        ]
      : []),
    ...(filter.preparer ? [{ key: 'preparer', label: 'User', value: user }] : []),
    ...optionalFilters.flatMap(({ key, label }) => {
      const value = filter[key];
      if (!value) return [];
      return [
        {
          key,
          label,
          value:
            key === 'customerId'
              ? (buyers.find((b) => b.id === value)?.label ?? 'Selected customer')
              : value === 'pending_accounting'
                ? 'Pending accounting'
                : value,
        },
      ];
    }),
  ];

  return (
    <div className="bdTicket stack sale-register">
      <div className="line bdBar">
        <div className="tools">
          <Button
            onClick={() => {
              open('new');
            }}
          >
            <Plus size={16} />
            New Receipt
          </Button>
          <Link prefetch={false} href="/?view=sabre-imports">
            Sabre imports
          </Link>
        </div>
        {saved && (
          <span role="status" className="tag">
            Receipt submitted in this tab
          </span>
        )}
      </div>
      <div className="sale-register-filters">
        <Panel title="Find ticket sales">
          <form
            key={formVersion}
            onSubmit={submit}
            onChange={(event) => {
              if (!(event.target instanceof HTMLInputElement && event.target.role === 'combobox'))
                edited();
            }}
            className="stack"
          >
            <div className="sale-register-fields">
              <fieldset className="register-date-range">
                <legend>
                  <label>
                    <input
                      type="checkbox"
                      checked={withDates}
                      onChange={(event) => {
                        setWithDates(event.target.checked);
                      }}
                    />{' '}
                    Entry date
                  </label>
                </legend>
                <div>
                  <label>
                    <span className="sr-only">Entry date from</span>
                    <DateInput
                      timeZone="Asia/Dhaka"
                      type="date"
                      name="from"
                      defaultValue={filter.from ?? start.toISOString().slice(0, 10)}
                      required
                      disabled={!withDates}
                    />
                  </label>
                  <label>
                    <span className="sr-only">Entry date to</span>
                    <DateInput
                      timeZone="Asia/Dhaka"
                      type="date"
                      name="to"
                      defaultValue={filter.to ?? today}
                      required
                      disabled={!withDates}
                    />
                  </label>
                </div>
              </fieldset>
              <div className="register-quick-search">
                <label>
                  Search by
                  <select
                    aria-label="Search by"
                    value={searchBy}
                    onChange={(event) => {
                      const key = event.target.value;
                      setEnabled((current) => ({ ...current, [searchBy]: false, [key]: false }));
                      setSearchBy(key);
                    }}
                  >
                    {searchOptions.map(({ key, label }) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="register-query" key={searchBy}>
                  <span aria-hidden="true">Search</span>
                  {searchOptions.find(({ key }) => key === searchBy)?.field}
                </div>
              </div>
              <fieldset className="register-user-filter">
                <legend>
                  <label>
                    <input
                      type="checkbox"
                      aria-label="Filter by User"
                      checked
                      disabled
                      onChange={(e) => {
                        toggle('preparer', e.target.checked);
                      }}
                    />{' '}
                    User
                  </label>
                </legend>
                <span className="register-preparer">{user}</span>
              </fieldset>
              <label>
                Sort receipts
                <select
                  aria-label="Sort receipts"
                  name="sort"
                  defaultValue={filter.sort ?? 'newest'}
                >
                  <option value="newest">Newest entry first</option>
                  <option value="oldest">Oldest entry first</option>
                </select>
              </label>
            </div>
            <div className="register-optional-filters" hidden={!advanced && !enabledCount}>
              <div
                className="register-filter-options"
                id="register-options"
                hidden={!advanced}
                role="group"
                aria-label="Optional filters"
              >
                {otherFilters.map(({ key, label }) => (
                  <label className="register-filter-option" key={key}>
                    <input
                      type="checkbox"
                      aria-label={'Filter by ' + label}
                      aria-controls={'receipt-filter-' + key}
                      checked={Boolean(enabled[key])}
                      onChange={(event) => {
                        toggle(key, event.target.checked);
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div
                className="register-filter-grid"
                role="group"
                aria-label="Filter values"
                hidden={!enabledCount}
              >
                {otherFilters.map(({ key, label, field }) => (
                  <fieldset
                    className="register-filter-field"
                    key={key}
                    id={'receipt-filter-' + key}
                    disabled={!enabled[key]}
                    hidden={!enabled[key]}
                  >
                    <legend>{label}</legend>
                    {field}
                  </fieldset>
                ))}
              </div>
              <datalist id="sale-receipt-sectors">
                {[...new Set(routes.map((r) => r.sector))].map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <datalist id="sale-receipt-carriers">
                {[...new Set(routes.map((r) => r.carrier))].map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <datalist id="sale-receipt-sources">
                {sources.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>

            {issues.length > 0 && (
              <Notice title="Check the receipt filters" tone="error">
                <ul>
                  {issues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              </Notice>
            )}
            <div
              className="applied-register-filters"
              aria-label="Applied filters"
              aria-live="polite"
            >
              <strong>Showing</strong>
              {appliedFilters.length ? (
                appliedFilters.map(({ key, label, value }) => (
                  <span key={key}>
                    {label} &middot; {value}
                  </span>
                ))
              ) : (
                <span>All permitted receipts</span>
              )}
              {dirty && <b>Choose a list view to apply changes.</b>}
            </div>
            <div className="register-toolbar">
              <div className="actions" role="group" aria-label="Receipt search actions">
                <Button
                  type="submit"
                  value="list"
                  variant={mode === 'list' || dirty ? 'primary' : 'outline'}
                >
                  <Search size={15} /> List View
                </Button>
                <Button
                  type="submit"
                  value="details"
                  variant={mode === 'details' && !dirty ? 'primary' : 'outline'}
                >
                  <Ticket size={15} /> List Details View
                </Button>
                <Button
                  variant="outline"
                  aria-controls="register-options"
                  aria-expanded={advanced}
                  onClick={() => {
                    setAdvanced(!advanced);
                  }}
                >
                  <ListFilter size={15} /> More filters
                  {enabledCount > 0 && ' (' + String(enabledCount) + ')'}
                </Button>
              </div>
              <div className="actions" role="group" aria-label="Receipt print and view actions">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setFilter(defaults);
                    setSearchValues(defaults);
                    setSearchBy('receiptNumber');
                    setAdvanced(false);
                    setDirty(false);
                    setTools(undefined);
                    setEnabled({ preparer: true });
                    setPageSize('50');
                    setWithDates(false);
                    setFormVersion((v) => v + 1);
                    setMode('list');
                    setIssues([]);
                    setViewMessage('');
                  }}
                >
                  Reset filters
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={dirty}
                  onClick={() => {
                    refresh();
                  }}
                >
                  <RefreshCw size={14} /> Refresh
                </Button>
                <Button
                  variant="outline"
                  aria-expanded={tools === 'print'}
                  disabled={!data.items.length || printing || dirty}
                  onClick={() => {
                    setTools(tools === 'print' ? undefined : 'print');
                  }}
                >
                  <Printer size={15} /> {printing ? 'Preparing…' : 'Print'}{' '}
                  <ChevronDown size={13} />
                </Button>
                <Button
                  variant="outline"
                  aria-expanded={tools === 'view'}
                  onClick={() => {
                    setTools(tools === 'view' ? undefined : 'view');
                  }}
                >
                  <SlidersHorizontal size={14} /> View options <ChevronDown size={13} />
                </Button>
              </div>
            </div>
            {printing && (
              <div className="register-tools">
                <span role="status">
                  Preparing receipts · {progress} of {data.total}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    exportRequest.current?.abort();
                  }}
                >
                  Cancel print
                </Button>
              </div>
            )}
            {continuation && !printing && !dirty && (
              <div className="register-tools">
                <span role="status">
                  Prepared through receipt {continuation.offset} of {continuation.total}. Use Print
                  to restart from the first receipt.
                </span>
                <Button
                  type="button"
                  disabled={!data}
                  onClick={() => {
                    void print(continuation.mode, continuation);
                  }}
                >
                  <Printer size={15} /> Continue from receipt {continuation.offset + 1}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setContinuation(undefined);
                  }}
                >
                  Dismiss
                </Button>
              </div>
            )}
            {tools === 'print' && (
              <div className="register-tools" role="group" aria-label="Print all matching receipts">
                <span className="muted">
                  Large lists print in batches of up to {receiptPrintLimit} rows.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!data.items.length || printing || dirty}
                  onClick={() => {
                    void print('list');
                  }}
                >
                  <Printer size={15} /> List Print · all matches
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!data.items.length || printing || dirty}
                  onClick={() => {
                    void print('details');
                  }}
                >
                  <Printer size={15} /> List Details Print · all matches
                </Button>
              </div>
            )}
            {tools === 'view' && (
              <div className="register-tools" role="group" aria-label="Receipt view preferences">
                <Button
                  type="button"
                  variant={pin ? 'primary' : 'outline'}
                  onClick={() => {
                    setPin((value) => !value);
                  }}
                  aria-pressed={pin}
                >
                  <Pin size={15} /> Pin receipt number
                </Button>
                <Button type="button" variant="outline" disabled={dirty} onClick={saveView}>
                  Save current view
                </Button>
                <Button type="button" variant="outline" onClick={loadView}>
                  Load saved view
                </Button>
              </div>
            )}
            {viewMessage && (
              <p className="muted" role="status">
                {viewMessage}
              </p>
            )}
          </form>
        </Panel>
      </div>

      <Panel
        title={
          filter.status === 'draft' && filter.preparer === 'me'
            ? 'My saved ticket drafts'
            : mode === 'list'
              ? 'Sale receipts'
              : 'Ticket details'
        }
        aside={<ClipboardList size={16} aria-hidden="true" />}
      >
        <p className="sale-register-print-caption">
          {filter.from && filter.to
            ? accountingDay(filter.from) + ' – ' + accountingDay(filter.to)
            : 'All entry dates'}{' '}
          ·{' '}
          {printBatch
            ? printBatch.rows.length === data.total
              ? 'All ' + String(data.total) + ' matching receipts'
              : 'Receipts ' +
                String(printBatch.start + 1) +
                '–' +
                String(printBatch.start + printBatch.rows.length) +
                ' of ' +
                String(data.total)
            : 'Page ' + String(data.page) + ' of ' + String(pages)}
        </p>
        <div
          className={'table-region sale-register-table' + (pin ? ' pin-receipt-column' : '')}
          tabIndex={0}
          aria-label="Receipt register rows"
        >
          {mode === 'list' ? (
            <SaleRows open={open} rows={printRows ?? data.items} />
          ) : (
            <TicketRows open={open} rows={printRows ?? data.items} />
          )}
          {!data.items.length && (
            <div className="sale-register-empty">
              <Notice title="No receipts match these filters">
                Change the filters or choose New Receipt to record a sale.
              </Notice>
            </div>
          )}
        </div>
        <div className="sale-register-totals">
          Total receipts <b>{data.total}</b>
        </div>
        <div className="pagination sale-register-pagination">
          <Button
            variant="outline"
            disabled={data.page <= 1}
            onClick={() => {
              changePage(1);
            }}
          >
            First
          </Button>
          <Button
            variant="outline"
            disabled={data.page <= 1}
            onClick={() => {
              changePage(data.page - 1);
            }}
          >
            Previous
          </Button>
          <span role="status">
            Page {data.page} of {pages}
          </span>
          <Button
            variant="outline"
            disabled={data.page >= pages || data.page >= 99999}
            onClick={() => {
              changePage(data.page + 1);
            }}
          >
            Next
          </Button>
          <Button
            variant="outline"
            disabled={data.page >= pages || pages > 99999}
            onClick={() => {
              changePage(pages);
            }}
          >
            Last
          </Button>
          <label>
            Receipts per page
            <select
              value={pageSize}
              onChange={(event) => {
                changeSize(event.target.value);
              }}
            >
              <option>25</option>
              <option>50</option>
              <option>100</option>
            </select>
          </label>
        </div>
      </Panel>
    </div>
  );
}
