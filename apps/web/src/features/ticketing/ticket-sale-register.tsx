'use client';

import { DateInput } from '@/shared/date-input';
import { SearchSelect } from '@/shared/search-select';
import { showFormIssues } from '@/shared/form-validation';
import './entry.css';
import './receipt-filters.css';

import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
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
import {
  ticketSaleRegisterQuerySchema,
  type TicketLookups,
  type TicketMasterEntry,
  type TicketSaleRegister,
} from '@erp/contracts';
import { companyReadKey } from '@/entities/company-queries';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay, localDay } from '@/shared/format';
import { ReceiptControlPanel } from './receipt-corrections';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { SabreReceiptInbox } from './sabre-receipt-inbox';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { IurInbox } from './sabre-iur';
import { prepareReceiptPrint, receiptPrintLimit, type ReceiptPrintPosition } from './receipt-print';
import {
  ReceiptRegisterTable,
  RegisterColumns,
  registerOrder,
  type RegisterColumn,
  type RegisterMode as Mode,
} from './receipt-register-tables';
import { receiptCarrier } from './receipt-carrier';
import { receiptRoute } from '@erp/contracts';
import { ticketPath } from './ticketing-data';

type HiddenColumns = Record<Mode, RegisterColumn[]>;
interface ReturnView {
  filter: Record<string, string>;
  mode: Mode;
  pin: boolean;
  hiddenColumns: HiddenColumns;
  scroll: number;
  tableX: number;
  tableY: number;
}
type Sale = TicketSaleRegister['items'][number];
const viewFields = [
  'from',
  'to',
  'status',
  'category',
  'customerId',
  'partyKind',
  'bookingType',
  'groupName',
  'receiptNumber',
  'preparer',
  'sort',
  'pageSize',
] as const;
const viewSchema = z.object({
  filter: z.partialRecord(z.enum(viewFields), z.string().max(80)),
  mode: z.enum(['list', 'details']),
  pin: z.boolean(),
  hiddenColumns: z
    .object({
      list: z.array(z.enum(registerOrder.list)).max(registerOrder.list.length),
      details: z.array(z.enum(registerOrder.details)).max(registerOrder.details.length),
    })
    .optional(),
});
const registerPath = ticketPath + '/sales-register';
const searchKeys = ['receiptNumber', 'groupName', 'pnr', 'ticket', 'phone', 'customerId'];

export function TicketSaleRegisterPage({ base }: { base: string }) {
  const workspace = useCompany();
  const { caps, generation, profile, scope, timezone, company } = workspace;
  const today = localDay(timezone);
  const params = useSearchParams();
  const recovering = params.get('status') === 'draft' && params.get('preparer') === 'me';
  const supervisor = caps.permissions.includes('travel.ticketing.supervise_sales');
  const reviewer = supervisor || caps.permissions.includes('travel.ticketing.approve');
  const start = new Date(today + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - 6);
  const defaults = {
    ...(!reviewer && { preparer: 'me' }),
    pageSize: '50',
  };
  const viewKey = ['receipt-register-view', profile.id, scope.tenantId, scope.companyId].join(':');
  const client = useQueryClient();
  const returnKey = companyReadKey(workspace, 'receipt-register-return', {}, false);
  const [returnView] = useState(() =>
    params.get('return') === '1' ? client.getQueryData<ReturnView>(returnKey) : undefined,
  );
  const [filter, setFilter] = useState<Record<string, string>>((): Record<string, string> => {
    if (recovering) return { status: 'draft', preparer: 'me', pageSize: '50' };
    if (returnView && ticketSaleRegisterQuerySchema.safeParse(returnView.filter).success)
      return { ...returnView.filter, ...(!reviewer && { preparer: 'me' }) };
    const requested = {
      ...defaults,
      ...Object.fromEntries(
        [
          'from',
          'to',
          'status',
          'customerId',
          'bookingType',
          'groupName',
          'partyKind',
          'receiptNumber',
          'ticket',
        ].flatMap((key) => {
          const value = params.get(key);
          return value ? [[key, value]] : [];
        }),
      ),
    };
    return ticketSaleRegisterQuerySchema.safeParse(requested).success ? requested : defaults;
  });
  const [lastSale] = useState(() => {
    try {
      return z
        .uuid()
        .safeParse(sessionStorage.getItem(['last-sale', profile.id, generation, base].join(':')))
        .data;
    } catch {
      return undefined;
    }
  });
  const [pageSize, setPageSize] = useState(filter.pageSize ?? '50');
  const [withDates, setWithDates] = useState(Boolean(filter.from && filter.to));
  const [mode, setMode] = useState<Mode>(returnView?.mode ?? 'list');
  const [pin, setPin] = useState(returnView?.pin ?? false);
  const [hiddenColumns, setHiddenColumns] = useState<HiddenColumns>(
    returnView?.hiddenColumns ?? { list: [], details: [] },
  );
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
  const canCost = caps.permissions.includes('travel.ticketing.cost');
  const canCreate = canCost && caps.permissions.includes('travel.ticketing.draft');
  const canReadMaster = caps.permissions.includes('travel.master.read');
  const usingBuyer = searchBy === 'customerId' || enabled.customerId === true;
  const buyers = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    {},
    canReadMaster && (usingBuyer || Boolean(filter.customerId)),
  );
  const sectorField = useRef<HTMLInputElement>(null);
  const carrierField = useRef<HTMLInputElement>(null);
  const routes = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'route' },
    canReadMaster && Boolean(enabled.routeLookup),
  );
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'sector' },
    canReadMaster && Boolean(enabled.sector),
  );
  const carriers = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'carrier' },
    canReadMaster && (enabled.carrier === true || enabled.routeLookup === true),
  );
  const sources = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'source' },
    canReadMaster && Boolean(enabled.source),
  );
  const list = useCompanyQuery<TicketSaleRegister>(registerPath, {}, true, undefined, {
    ...filter,
    focusId: lastSale,
    includeSnapshot: false,
  });
  const data = list.isError ? undefined : list.data;
  const tableRegion = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useEffect(() => {
    if (!data || restored.current || !returnView) return;
    restored.current = true;
    window.scrollTo(0, returnView.scroll);
    tableRegion.current?.scrollTo(returnView.tableX, returnView.tableY);
  }, [data, returnView]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 50)));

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
    if (!reviewer || enabled.preparer) next.preparer = 'me';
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
    if (
      Object.keys(requested).length === Object.keys(filter).length &&
      Object.entries(requested).every(([key, value]) => filter[key] === value)
    ) {
      void list.refetch();
    } else {
      setFilter(requested);
    }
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
  }, [viewKey, generation, filter, caps.permissions]);
  async function print(printMode: Mode, resume?: ReceiptPrintPosition) {
    if (exportRequest.current || !data || dirty || list.isFetching) return;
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
          erp<TicketSaleRegister>(
            generation,
            registerPath,
            scope,
            {},
            {
              method: 'POST',
              signal: controller.signal,
              body: { ...filter, page: String(page), pageSize: '100' },
            },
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
        void list.refetch();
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
      localStorage.setItem(viewKey, JSON.stringify({ filter: saved, mode, pin, hiddenColumns }));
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
      const stored = localStorage.getItem(viewKey);
      if (!stored) {
        setViewMessage('No view is saved in this browser.');
        return;
      }
      const view = viewSchema.parse(JSON.parse(stored));
      if (!ticketSaleRegisterQuerySchema.safeParse(view.filter).success)
        throw new Error('Invalid view');
      const next = { ...view.filter, ...(!reviewer && { preparer: 'me' }) };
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
      setHiddenColumns(view.hiddenColumns ?? { list: [], details: [] });
      setFormVersion((version) => version + 1);
      setIssues([]);
      setViewMessage('Saved view applied.');
    } catch {
      setViewMessage('The saved view could not be loaded.');
    }
  }

  const receiptCarriers = carriers.data?.map(receiptCarrier);
  const optionalFilters: {
    key: string;
    label: string;
    available?: boolean;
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
      key: 'groupName',
      label: 'Group name',
      field: (
        <input
          name="groupName"
          aria-label="Group name"
          {...searchValue('groupName')}
          maxLength={80}
          placeholder="Find a group"
        />
      ),
    },
    {
      key: 'bookingType',
      label: 'Booking type',
      field: (
        <select
          name="bookingType"
          aria-label="Booking type"
          required
          defaultValue={filter.bookingType ?? ''}
        >
          <option value="">Select booking type</option>
          <option value="FIT">FIT</option>
          <option value="GROUP">Group</option>
          <option value="unclassified">Unclassified</option>
        </select>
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
      available: canReadMaster,
      field: (
        <>
          <SearchSelect
            label="Apply a route’s sector and carrier"
            hideLabel
            placeholder="Fill sector and carrier"
            searchHint="Search by name or code"
            pending={routes.isFetching || carriers.isFetching}
            options={(routes.data ?? []).map((route) => ({
              id: route.id,
              label:
                receiptRoute(
                  route.sector ?? route.name,
                  receiptCarriers?.find((c) => c.id === route.details?.carrierId)?.code,
                ).route || route.name,
              searchText: route.displayCode ?? route.code,
              disabled:
                !route.sector ||
                !carriers.data?.some((carrier) => carrier.id === route.details?.carrierId),
            }))}
            value=""
            onSelect={(id) => {
              const route = routes.data?.find((item) => item.id === id);
              const carrier = carriers.data?.find((item) => item.id === route?.details?.carrierId);
              if (!route?.sector || !carrier || !sectorField.current || !carrierField.current)
                return;
              sectorField.current.value = receiptRoute(route.sector).sector || route.sector;
              carrierField.current.value = receiptCarrier(carrier).code;
              edited();
              setEnabled((previous) => ({ ...previous, sector: true, carrier: true }));
              setViewMessage(
                'Sector and carrier filled from ' + route.name + '. Choose List View to apply.',
              );
            }}
          />
          {routes.error && <Failure error={routes.error} />}
          {carriers.error && <Failure error={carriers.error} />}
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
      available: canReadMaster,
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
      available: canReadMaster,
      field: (
        <SearchSelect
          label="Agent / customer"
          hideLabel
          name="customerId"
          required={searchBy !== 'customerId'}
          placeholder="Select a customer"
          searchHint="Search by name or code"
          pending={buyers.isFetching}
          options={(buyers.data?.customers ?? []).map((buyer) => ({
            id: buyer.id,
            label: buyer.code + ' · ' + buyer.name,
          }))}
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
  ].filter(({ available }) => available !== false);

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
    ...(filter.preparer ? [{ key: 'preparer', label: 'User', value: profile.displayName }] : []),
    ...optionalFilters.flatMap(({ key, label }) => {
      const value = filter[key];
      if (!value) return [];
      return [
        {
          key,
          label,
          value:
            key === 'customerId'
              ? (buyers.data?.customers.find((row) => row.id === value)?.name ??
                'Selected customer')
              : value === 'pending_accounting'
                ? 'Pending accounting'
                : value,
        },
      ];
    }),
  ];

  return (
    <div
      className="stack sale-register"
      onClickCapture={(event) => {
        if ((event.target as Element).closest('a[href]')) {
          // Keep navigation state across one detail visit in this authorized session.
          client.setQueryDefaults(returnKey, { gcTime: 5 * 60 * 1000 });
          client.setQueryData<ReturnView>(returnKey, {
            filter,
            mode,
            pin,
            hiddenColumns,
            scroll: window.scrollY,
            tableX: tableRegion.current?.scrollLeft ?? 0,
            tableY: tableRegion.current?.scrollTop ?? 0,
          });
        }
      }}
    >
      <PageHeading
        title="Receipt"
        subtitle={'Receipt history · ' + company.legalName}
        actions={
          <>
            <ReceiptControlPanel mode="report" base={base} />
            {canCreate && (
              <Button asChild>
                <WorkspaceLink href={base + '/ticketing/new-sale'}>
                  <Plus size={16} /> New Receipt
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      {(!isBangladesh || !companyRecords(generation)) && (
        <>
          <SabreReceiptInbox base={base} />
          <IurInbox base={base} />
        </>
      )}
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
                      checked={!reviewer || Boolean(enabled.preparer)}
                      disabled={!reviewer}
                      onChange={(e) => {
                        toggle('preparer', e.target.checked);
                      }}
                    />{' '}
                    User
                  </label>
                </legend>
                <span className="register-preparer">
                  {!reviewer || enabled.preparer
                    ? profile.displayName
                    : supervisor
                      ? 'All permitted users'
                      : 'Review access'}
                </span>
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
                {sectors.data?.map((entry) => (
                  <option key={entry.id} value={entry.code}>
                    {entry.name}
                  </option>
                ))}
              </datalist>
              <datalist id="sale-receipt-carriers">
                {carriers.data
                  ?.map(receiptCarrier)
                  .filter((entry) => /^[A-Z0-9]{2,3}$/.test(entry.code))
                  .map((entry) => (
                    <option key={entry.id} value={entry.code}>
                      {entry.name}
                    </option>
                  ))}
              </datalist>
              <datalist id="sale-receipt-sources">
                {sources.data?.map((entry) => (
                  <option key={entry.id} value={entry.name} />
                ))}
              </datalist>
            </div>
            {buyers.error && usingBuyer && <Failure error={buyers.error} />}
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
                    setEnabled({ preparer: !reviewer });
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
                  disabled={list.isFetching || dirty}
                  onClick={() => {
                    void list.refetch();
                  }}
                >
                  <RefreshCw size={14} /> Refresh
                </Button>
                <Button
                  variant="outline"
                  aria-expanded={tools === 'print'}
                  disabled={!data?.items.length || list.isFetching || printing || dirty}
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
                  Preparing receipts · {progress} of {data?.total}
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
                  disabled={list.isFetching || !data}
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
                  disabled={!data?.items.length || list.isFetching || printing || dirty}
                  onClick={() => {
                    void print('list');
                  }}
                >
                  <Printer size={15} /> List Print · all matches
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!data?.items.length || list.isFetching || printing || dirty}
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
                <RegisterColumns
                  mode={mode}
                  canCost={canCost}
                  canReadMaster={canReadMaster}
                  hidden={hiddenColumns[mode]}
                  onChange={(next) => {
                    setHiddenColumns((current) => ({ ...current, [mode]: next }));
                    setViewMessage('');
                  }}
                />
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
      {list.error && <Failure error={list.error} />}
      {data?.savedOutsideFilters && (
        <Notice title="Saved receipt is outside these filters">
          <WorkspaceLink
            className="text-link"
            href={base + '/ticketing/' + data.savedOutsideFilters}
          >
            Open saved receipt
          </WorkspaceLink>
        </Notice>
      )}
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
        {list.isPending && <Notice title="Loading receipts" />}
        {data && list.isFetching && <p role="status">Updating receipts…</p>}
        {data && (
          <>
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
              ref={tableRegion}
              className={'table-region sale-register-table' + (pin ? ' pin-receipt-column' : '')}
              tabIndex={0}
              aria-label="Receipt register rows"
              aria-busy={list.isFetching}
            >
              <ReceiptRegisterTable
                base={base}
                rows={printRows ?? data.items}
                mode={mode}
                canCost={canCost}
                canReadMaster={canReadMaster}
                hidden={hiddenColumns[mode]}
              />
              {!data.items.length && (
                <div className="sale-register-empty">
                  <Notice title="No receipts match these filters">
                    {canCreate
                      ? 'Change the filters or choose New Receipt to record a sale.'
                      : 'Change the filters to see other sales.'}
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
                disabled={data.page <= 1 || list.isFetching}
                onClick={() => {
                  changePage(1);
                }}
              >
                First
              </Button>
              <Button
                variant="outline"
                disabled={data.page <= 1 || list.isFetching}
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
                disabled={data.page >= pages || data.page >= 99999 || list.isFetching}
                onClick={() => {
                  changePage(data.page + 1);
                }}
              >
                Next
              </Button>
              <Button
                variant="outline"
                disabled={data.page >= pages || pages > 99999 || list.isFetching}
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
          </>
        )}
      </Panel>
    </div>
  );
}
