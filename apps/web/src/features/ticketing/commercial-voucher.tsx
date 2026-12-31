'use client';
import { AgencyFeeField, useFeePrice } from '@/shared/agency-fee-field';
import { unmatchedSchemaMessage } from '@/shared/form-validation';
import { edition, isBangladesh } from '@/shared/edition';
import { useCommandVerification } from '@/features/auth/command-verification';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';

import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  commercialDraftSchema,
  type AccountDto,
  type CommercialKind,
  type CommercialRecord,
  type CommercialRegister,
  type FinancialYearDto,
  type OffsetPaginatedResult,
  type TicketLookups,
  type TicketMasterEntry,
} from '@erp/contracts';
import {
  addFinancialDecimals,
  divideFinancialDecimals,
  formatFixedDecimal,
  multiplyFinancialDecimals,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import {
  BedDouble,
  ClipboardList,
  FilePlus2,
  FileText,
  List,
  ListOrdered,
  Plus,
  ReceiptText,
  Save,
  Trash2,
  UserRound,
} from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useDirectVoucher } from '@/entities/direct-voucher';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid, type GridColumn } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { MyInvoisReview } from '@/features/finance-review/myinvois-review';
import './commercial-voucher.css';

const path = 'travel/ticketing/vouchers';
const masterPath = 'travel/ticketing/masters';
const titles = {
  hotel: 'Hotel Invoice',
  incentive: 'Incentive Invoice',
  quotation: 'Quotation',
  'tax-invoice': 'Tax Invoice',
};
const documentIcons = {
  hotel: BedDouble,
  incentive: ReceiptText,
  quotation: FileText,
  'tax-invoice': ReceiptText,
};
interface EntryLine {
  description: string;
  quantity: string;
  unitAmount: string;
  taxAmount?: string;
}
type Fields = Record<string, string>;
const emptyLine = { description: '', quantity: '1', unitAmount: '', taxAmount: '0' };
const money = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/;
const value = (text: string) => parseFinancialDecimal(money.test(text) ? text : '0');
const lineNet = (line: EntryLine) =>
  multiplyFinancialDecimals(line.quantity, value(line.unitAmount), 'QUANTITY', 'MONEY');

export function CommercialVoucher({
  base,
  kind,
  id,
}: {
  base: string;
  kind: CommercialKind;
  id?: string;
}) {
  const { caps } = useCompany();
  const editable = caps.permissions.includes('travel.ticketing.draft');
  const detail = useCompanyQuery<CommercialRecord>(
    path + '/' + (id ?? ''),
    {},
    Boolean(id && id !== 'new'),
  );
  if (kind === 'tax-invoice' && (!id || id === 'new')) {
    return (
      <div className="stack">
        {editable ? (
          <VoucherForm base={base} kind={kind} editable />
        ) : (
          <PageHeading title={titles[kind]} />
        )}
        <Register base={base} kind={kind} editable={editable} />
      </div>
    );
  }
  if (!id) return <Register base={base} kind={kind} editable={editable} />;
  if (id === 'new')
    return editable ? (
      <VoucherForm base={base} kind={kind} editable />
    ) : (
      <Notice title="Access restricted" tone="error" />
    );
  if (detail.error) return <Failure error={detail.error} />;
  if (!detail.data) return <Notice title="Loading voucher" />;
  if (detail.data.kind !== kind) return <Notice title="Voucher unavailable" tone="error" />;
  const form = (
    <VoucherForm
      key={detail.data.revision}
      base={base}
      kind={kind}
      editable={editable && detail.data.status !== 'posted' && !detail.data.approvalRequestId}
      record={detail.data}
    />
  );
  return kind === 'tax-invoice' ? (
    <div className="stack">
      {form}
      {!isBangladesh && (
        <MyInvoisReview
          key={`${detail.data.id}/${String(detail.data.revision)}`}
          record={detail.data}
          editable={editable}
        />
      )}
      <Register base={base} kind={kind} editable={editable} />
    </div>
  ) : (
    form
  );
}

function Register({
  base,
  kind,
  editable,
}: {
  base: string;
  kind: CommercialKind;
  editable: boolean;
}) {
  const { caps } = useCompany();
  const taxInvoice = kind === 'tax-invoice';
  const DocumentIcon = documentIcons[kind];
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sectorId, setSectorId] = useState('');
  const [carrierId, setCarrierId] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [filterIssue, setFilterIssue] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const canFilterMasters = taxInvoice && caps.permissions.includes('travel.master.read');
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    masterPath,
    { kind: 'sector' },
    canFilterMasters,
  );
  const carriers = useCompanyQuery<TicketMasterEntry[]>(
    masterPath,
    { kind: 'carrier' },
    canFilterMasters,
  );
  const data = useCompanyQuery<CommercialRegister>(path, {
    kind,
    ...(taxInvoice ? filters : search.trim() ? { search: search.trim() } : {}),
    ...(cursor && { cursor }),
  });
  function applyFilters(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (from && to && from > to) {
      setFilterIssue('The end date must follow or equal the start date.');
      return;
    }
    setFilterIssue('');
    setCursors([]);
    const submitted = {
      ...(search.trim() && { search: search.trim() }),
      ...(from && { from }),
      ...(to && { to }),
      ...(sectorId && { sectorId }),
      ...(carrierId && { carrierId }),
    };
    setFilters(submitted);
    if (!cursor && JSON.stringify(filters) === JSON.stringify(submitted)) void data.refetch();
  }
  return (
    <div className="stack commercial-register" id={taxInvoice ? 'tax-invoice-register' : undefined}>
      {!taxInvoice && (
        <PageHeading
          title={titles[kind]}
          icon={<DocumentIcon size={21} />}
          actions={
            editable && (
              <Button asChild>
                <WorkspaceLink href={base + '/new'}>
                  <FilePlus2 size={16} /> New {kind === 'quotation' ? 'quotation' : 'invoice'}
                </WorkspaceLink>
              </Button>
            )
          }
        />
      )}
      <Panel title="Data List" icon={<List size={17} />}>
        {taxInvoice ? (
          <form className="panel-body commercial-header" onSubmit={applyFilters}>
            <label>
              Find invoices
              <input
                value={search}
                maxLength={100}
                placeholder="Draft reference or passenger"
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
            <label>
              Invoice date from
              <DateInput
                type="date"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value);
                }}
              />
            </label>
            <label>
              Invoice date to
              <DateInput
                type="date"
                value={to}
                onChange={(event) => {
                  setTo(event.target.value);
                }}
              />
            </label>
            {canFilterMasters && (
              <>
                <label>
                  Filter by sector
                  <select
                    value={sectorId}
                    onChange={(event) => {
                      setSectorId(event.target.value);
                    }}
                  >
                    <option value="">All sectors</option>
                    {sectors.data?.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} · {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Filter by carrier
                  <select
                    value={carrierId}
                    onChange={(event) => {
                      setCarrierId(event.target.value);
                    }}
                  >
                    <option value="">All carriers</option>
                    {carriers.data?.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} · {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <div className="actions">
              <Button type="submit">Search</Button>
            </div>
          </form>
        ) : (
          <div className="panel-body fields">
            <label>
              Search records
              <input
                maxLength={100}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setCursors([]);
                }}
                placeholder="Number or name"
              />
            </label>
          </div>
        )}
        {filterIssue && <Notice title={filterIssue} tone="error" />}
        {(sectors.error ?? carriers.error) && <Failure error={sectors.error ?? carriers.error} />}
        {data.error ? (
          <Failure error={data.error} />
        ) : data.isPending ? (
          <Notice title="Loading vouchers" />
        ) : data.data.items.length ? (
          <Grid
            label={titles[kind] + ' register'}
            rows={data.data.items}
            rowId={(row) => row.id}
            columns={[
              {
                key: 'number',
                label: taxInvoice ? 'Draft reference' : 'Reference',
                render: (row) => (
                  <WorkspaceLink className="text-link" href={base + '/' + row.id}>
                    {row.number}
                  </WorkspaceLink>
                ),
              },
              {
                key: 'title',
                label: taxInvoice ? 'Passenger' : 'Name',
                render: (row) => row.title,
              },
              { key: 'date', label: 'Date', render: (row) => accountingDay(row.date) },
              ...(taxInvoice
                ? ([
                    { key: 'sector', label: 'Sector', render: (row) => row.sector ?? '—' },
                    { key: 'carrier', label: 'Carrier', render: (row) => row.carrier ?? '—' },
                  ] satisfies GridColumn<CommercialRegister['items'][number]>[])
                : []),
              {
                key: 'net',
                label: 'Net amount',
                amount: true,
                render: (row) => row.currency + ' ' + exact(row.totals.net),
              },
              ...(taxInvoice
                ? ([
                    {
                      key: 'advance',
                      label: 'Advance',
                      amount: true,
                      render: (row) => exact(row.totals.advance ?? '0'),
                    },
                    {
                      key: 'balance',
                      label: 'Balance',
                      amount: true,
                      render: (row) => exact(row.totals.balance),
                    },
                  ] satisfies GridColumn<CommercialRegister['items'][number]>[])
                : []),
              {
                key: 'status',
                label: 'Status',
                render: (row) => (
                  <Status
                    value={
                      row.approvalState ??
                      (kind === 'quotation' && row.status === 'draft' ? 'Unsent' : row.status)
                    }
                  />
                ),
              },
            ]}
          />
        ) : (
          <Notice title="No matching vouchers" />
        )}
        {Boolean(cursor ?? data.data?.nextCursor) && (
          <div className="pagination">
            <Button
              type="button"
              variant="outline"
              disabled={!cursor}
              onClick={() => {
                setCursors(cursors.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data.data?.nextCursor}
              onClick={() => {
                if (data.data?.nextCursor) setCursors([...cursors, data.data.nextCursor]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

function VoucherForm({
  base,
  kind,
  editable,
  record,
}: {
  base: string;
  kind: CommercialKind;
  editable: boolean;
  record?: CommercialRecord;
}) {
  const { caps, company, generation, scope, timezone, dirty, refreshAfterChange } = useCompany();
  const verification = useCommandVerification();
  const router = useRouter();
  const taxInvoice = kind === 'tax-invoice';
  const travelDocument = kind === 'quotation' || taxInvoice;

  const DocumentIcon = documentIcons[kind];
  const advanceField = taxInvoice ? 'advanceAmount' : 'proposedAdvance';
  const today = localDay(timezone);
  const initial: Fields = {
    entryDate: today,
    checkIn: today,
    departureDate: today,
    rooms: '1',
    costAmount: '0',
    status: 'draft',
    discount: '0',
    taxAmount: '0',
    proposedAdvance: '0',
    advanceAmount: '0',
  };
  const [fields, setFields] = useState<Fields>(() => ({
    ...initial,
    ...Object.fromEntries(
      Object.entries(record?.draft ?? {}).flatMap(([key, text]) =>
        typeof text === 'string' && key !== 'kind' ? [[key, text]] : [],
      ),
    ),
  }));
  const [lines, setLines] = useState<EntryLine[]>(
    record?.draft && 'lines' in record.draft ? record.draft.lines : [],
  );
  const [entry, setEntry] = useState(emptyLine);
  const [paid, setPaid] = useState(
    record?.draft.kind === 'incentive' && record.draft.paymentReported,
  );
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const inFlight = useRef(false);
  const operation = useRef<{ id: string; fingerprint: string }>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    dirtyRef.current(changed);
    return () => {
      dirtyRef.current(false);
    };
  }, [changed]);

  const canReadMasters = caps.permissions.includes('travel.master.read');
  const canReadAccounts = caps.permissions.includes('accounting.account.read');
  const hotels = useCompanyQuery<TicketMasterEntry[]>(
    masterPath,
    { kind: 'hotel' },
    canReadMasters && kind === 'hotel',
  );
  const carriers = useCompanyQuery<TicketMasterEntry[]>(
    masterPath,
    { kind: 'carrier' },
    canReadMasters && travelDocument,
  );
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    masterPath,
    { kind: 'sector' },
    canReadMasters && travelDocument,
  );
  const lookups = useCompanyQuery<TicketLookups>(
    'travel/ticketing/lookups',
    {},
    canReadMasters && travelDocument,
  );
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    { limit: '100', status: 'active', isPostingAccount: 'true' },
    canReadAccounts && kind === 'hotel',
  );
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    kind === 'hotel' && caps.permissions.includes('accounting.financial_year.read'),
  );
  const lookupError =
    hotels.error ??
    carriers.error ??
    sectors.error ??
    lookups.error ??
    accounts.error ??
    years.error;
  const selectedYear = years.data?.items.find(
    (year) => year.startDate <= get('entryDate') && get('entryDate') <= year.endDate,
  );
  const postingAccounts = accounts.data?.items.filter((account) => !account.isControlAccount) ?? [];
  const gross = lines.reduce((sum, line) => addFinancialDecimals(sum, lineNet(line)), value('0'));
  const tax =
    kind === 'incentive'
      ? lines.reduce(
          (sum, line) => addFinancialDecimals(sum, value(line.taxAmount ?? '0')),
          value('0'),
        )
      : value(get('taxAmount'));
  const afterDiscount = subtractFinancialDecimals(gross, value(get('discount')));
  const net = addFinancialDecimals(afterDiscount, tax);
  const direct = useDirectVoucher(
    kind,
    !record && !travelDocument,
    editable && !travelDocument,
    kind === 'hotel'
      ? value(fields.sellingAmount ?? '')
          .plus(value(fields.costAmount ?? ''))
          .toFixed()
      : net.toFixed(),
  );
  const balance = subtractFinancialDecimals(net, value(get(advanceField)));
  const taxPercentage =
    taxInvoice && afterDiscount.gt('0')
      ? formatFixedDecimal(divideFinancialDecimals(tax, afterDiscount).times('100'), 2) + '%'
      : '—';
  const dateSpan =
    new Date(get('checkOut') + 'T00:00:00Z').getTime() -
    new Date(get('checkIn') + 'T00:00:00Z').getTime();

  function get(key: string) {
    if (
      (key === 'costAccountId' || key === 'sellingAccountId') &&
      direct.active &&
      kind === 'hotel'
    ) {
      if (key === 'costAccountId') return direct.accounts?.hotelCost ?? '';
      return direct.accounts?.hotelIncome ?? '';
    }
    return fields[key] ?? '';
  }
  const pricing = useFeePrice(
    { cost: get('costAmount'), sell: get('sellingAmount') },
    ({ cost, sell }) => {
      setFields({ ...fields, costAmount: cost, sellingAmount: sell });
      setChanged(true);
      setIssue('');
    },
  );
  function change(key: string, text: string) {
    if (kind === 'hotel' && (key === 'costAmount' || key === 'sellingAmount')) {
      pricing.change(key === 'costAmount' ? 'cost' : 'sell', text);
      return;
    }
    setFields({ ...fields, [key]: text });
    setChanged(true);
    setIssue('');
  }
  function changeLine(key: keyof typeof entry, text: string) {
    setEntry({ ...entry, [key]: text });
    setChanged(true);
    setIssue('');
  }
  function field(
    key: string,
    label: string,
    format: 'text' | 'email' | 'date' | 'datetime-local' | 'decimal' | 'whole' | 'notes' = 'text',
    maxLength = 160,
  ) {
    return (
      <label key={key} data-field={key}>
        {label}
        {format === 'notes' ? (
          <textarea
            data-validation-field={key}
            value={get(key)}
            maxLength={maxLength}
            rows={2}
            onChange={(event) => {
              change(key, event.target.value);
            }}
          />
        ) : (
          <DateInput
            data-validation-field={key}
            type={format === 'decimal' || format === 'whole' ? 'text' : format}
            inputMode={
              format === 'decimal' ? 'decimal' : format === 'whole' ? 'numeric' : undefined
            }
            pattern={format === 'whole' ? '[0-9]+' : undefined}
            maxLength={maxLength}
            value={get(key)}
            onChange={(event) => {
              change(key, event.target.value);
            }}
          />
        )}
      </label>
    );
  }
  function select(
    key: string,
    label: string,
    items: readonly { id: string; name: string; code?: string }[],
  ) {
    return (
      <label>
        {label}
        <select
          data-validation-field={key}
          value={get(key)}
          onChange={(event) => {
            change(key, event.target.value);
          }}
        >
          <option value="">Select {label.toLowerCase()}</option>
          {get(key) && !items.some((item) => item.id === get(key)) && (
            <option value={get(key)}>Previously selected</option>
          )}
          {items.map((item) => (
            <option value={item.id} key={item.id}>
              {item.code ? item.code + ' · ' : ''}
              {item.name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function addLine() {
    if (
      !entry.description.trim() ||
      !/^[1-9]\d{0,5}$/.test(entry.quantity) ||
      !money.test(entry.unitAmount) ||
      !/[1-9]/.test(entry.unitAmount) ||
      (kind === 'incentive' && !money.test(entry.taxAmount)) ||
      lines.length >= 150
    ) {
      setIssue(
        'Enter a description, a positive whole quantity and valid amounts. Up to 150 lines are allowed.',
      );
      return;
    }
    setLines([
      ...lines,
      {
        description: entry.description.trim(),
        quantity: entry.quantity,
        unitAmount: entry.unitAmount,
        ...(kind === 'incentive' && { taxAmount: entry.taxAmount }),
      },
    ]);
    setEntry(emptyLine);
    setIssue('');
    setChanged(true);
  }
  function draftInput() {
    const keys =
      kind === 'hotel'
        ? [
            'clientName',
            'clientList',
            'address',
            'contact',
            'email',
            'nationality',
            'hotelId',
            'roomType',
            'bookingRef',
            'fileNo',
            'rooms',
            'beds',
            'adults',
            'children',
            'checkIn',
            'checkOut',
            'costAmount',
            'costAccountId',
            'sellingAmount',
            'sellingAccountId',
          ]
        : kind === 'incentive'
          ? ['name', 'term', 'taxId', 'address']
          : [
              'agentId',
              'sectorId',
              'carrierId',
              ...(taxInvoice
                ? ['departureDateTime', 'returnDateTime']
                : ['departureDate', 'returnDate']),
              'status',
              'passengerName',
              'discount',
              'taxAmount',
              advanceField,
            ];
    return {
      kind,
      ...Object.fromEntries(
        ['entryDate', 'note', ...keys]
          .filter((key) => get(key).trim())
          .map((key) => [key, get(key).trim()]),
      ),
      ...(kind !== 'hotel' && { lines }),
      ...(kind === 'incentive' && { paymentReported: paid }),
    };
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !editable || direct.busy) return;
    setIssue('');
    setFailure(undefined);
    if (kind !== 'hotel' && JSON.stringify(entry) !== JSON.stringify(emptyLine)) {
      setIssue('Add the current line before saving.');
      return;
    }
    const input = draftInput();
    const prepareInvoice =
      taxInvoice &&
      event.nativeEvent.submitter instanceof HTMLButtonElement &&
      event.nativeEvent.submitter.value === 'prepare-invoice';
    const parsed = commercialDraftSchema.safeParse(
      prepareInvoice ? { ...input, status: 'ready_for_review' } : input,
    );
    if (!parsed.success) {
      if (!unmatchedSchemaMessage(event.currentTarget, parsed.error.issues)) return;
      const problem = parsed.error.issues[0];
      const fieldName = String(problem?.path[0] ?? '').replace(/([a-z])([A-Z])/g, '$1 $2');
      setIssue(
        problem?.message.startsWith('Check-') || problem?.message.startsWith('Return date')
          ? problem.message
          : 'Check ' + (fieldName || 'the voucher fields') + ' and enter a valid value.',
      );
      return;
    }
    const backdateReason =
      (direct.active || direct.routed) && get('entryDate') < today
        ? get('backdateReason').trim()
        : undefined;
    if (backdateReason !== undefined && backdateReason.length < 10) {
      setIssue('Explain the earlier invoice date in at least 10 characters.');
      return;
    }
    if (!verification.authorize()) return;
    const fingerprint = JSON.stringify([record?.id, record?.revision, parsed.data, backdateReason]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { id: crypto.randomUUID(), fingerprint };
    inFlight.current = true;
    setSaving(true);
    try {
      if (
        direct.routed &&
        (parsed.data.kind === 'hotel' || parsed.data.kind === 'incentive') &&
        event.nativeEvent instanceof SubmitEvent &&
        event.nativeEvent.submitter instanceof HTMLButtonElement &&
        event.nativeEvent.submitter.value === 'send-for-approval'
      ) {
        const saved = await erp<{ id: string }>(
          generation,
          'accounting/payment-approvals/invoices',
          scope,
          {},
          {
            method: 'POST',
            body: {
              operationId: operation.current.id,
              draft: parsed.data,
              ...(record && { documentId: record.id, expectedRevision: record.revision }),
              ...(backdateReason && { backdateReason }),
            },
          },
        );
        dirty(false);
        setChanged(false);
        await refreshAfterChange(path);
        router.replace(base + '/' + saved.id);
        return;
      }
      if (direct.active && (parsed.data.kind === 'hotel' || parsed.data.kind === 'incentive')) {
        const posted = await direct.post({
          operationId: operation.current.id,
          invoice: parsed.data,
          ...(backdateReason && { backdateReason }),
        });
        dirty(false);
        setChanged(false);
        router.replace(
          posted.invoiceId
            ? base + '/' + posted.invoiceId
            : base.slice(0, base.lastIndexOf('/')) + '/journals/' + posted.workflowId,
        );
        return;
      }
      const saved = await erp<CommercialRecord>(
        generation,
        path,
        scope,
        {},
        {
          method: 'POST',
          body: {
            operationId: operation.current.id,
            ...(record && { documentId: record.id, expectedRevision: record.revision }),
            draft: parsed.data,
          },
        },
      );
      dirty(false);
      setChanged(false);
      await refreshAfterChange(path);
      if (!record) router.push(base + '/' + saved.id);
    } catch (error) {
      if (!verification.promptFor(error)) setFailure(error);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <form
      className="stack commercial-editor"
      data-kind={kind}
      onSubmit={(event) => void save(event)}
    >
      <PageHeading
        title={titles[kind]}
        icon={<DocumentIcon size={21} />}
        subtitle={
          record?.workflowId
            ? record.journalNumber
              ? 'Posted · ' + record.journalNumber
              : 'Posted'
            : record?.approvalRequestId
              ? 'Pending approval'
              : record
                ? 'Revision ' + String(record.revision)
                : taxInvoice
                  ? 'Draft invoice'
                  : undefined
        }
        actions={
          <>
            {record?.approvalRequestId && (
              <Button asChild variant="outline">
                <WorkspaceLink
                  href={
                    base.slice(0, base.lastIndexOf('/')) + '/approvals/' + record.approvalRequestId
                  }
                >
                  View approval
                </WorkspaceLink>
              </Button>
            )}
            {record?.workflowId && (
              <Button asChild>
                <WorkspaceLink
                  href={base.slice(0, base.lastIndexOf('/')) + '/journals/' + record.workflowId}
                >
                  View posted journal
                </WorkspaceLink>
              </Button>
            )}
            <Button asChild variant="outline">
              <WorkspaceLink href={taxInvoice ? '#tax-invoice-register' : base}>
                <List size={16} /> Data List
              </WorkspaceLink>
            </Button>
          </>
        }
      />
      <Panel
        icon={<ClipboardList size={17} />}
        title={
          kind === 'quotation'
            ? 'Quotation details'
            : taxInvoice
              ? 'Draft invoice details'
              : 'Invoice details'
        }
      >
        <fieldset
          className="panel-body commercial-header document-fields"
          disabled={!editable || saving}
        >
          <label>
            {kind === 'quotation'
              ? 'Quotation no.'
              : taxInvoice
                ? 'Draft invoice reference'
                : 'Invoice no.'}
            <input readOnly value={record?.number ?? 'Assigned on save'} />
          </label>
          {field('entryDate', kind === 'hotel' ? 'Invoice date' : 'Entry date', 'date')}
          {(direct.active || direct.routed) && get('entryDate') < today && (
            <label>
              Backdate reason
              <input
                required
                minLength={10}
                maxLength={500}
                value={get('backdateReason')}
                onChange={(event) => {
                  change('backdateReason', event.target.value);
                }}
              />
            </label>
          )}
          {kind === 'hotel' && (
            <label>
              Fiscal year
              <input readOnly value={selectedYear?.code ?? 'Resolved from invoice date'} />
            </label>
          )}
          {kind === 'incentive' && (
            <>
              {field('name', 'Name')}
              {field('term', 'Term', 'text', 120)}
              {field('taxId', 'Tax registration ID', 'text', 80)}
              {field('address', 'Present address', 'notes', 500)}
              {field('note', 'Note', 'notes', 1000)}
            </>
          )}
          {travelDocument && (
            <>
              {select(
                'agentId',
                'Agent',
                lookups.data?.customers.filter((party) => party.kind === 'agent') ?? [],
              )}
              {select('sectorId', 'Sector', sectors.data ?? [])}
              {select('carrierId', 'Carrier', carriers.data ?? [])}
              {taxInvoice
                ? field('departureDateTime', 'Departure date and time', 'datetime-local')
                : field('departureDate', 'Departure date', 'date')}
              {taxInvoice
                ? field('returnDateTime', 'Return date and time', 'datetime-local')
                : field('returnDate', 'Return date', 'date')}
              {select(
                'status',
                'Status',
                taxInvoice
                  ? [
                      { id: 'draft', name: 'Draft' },
                      {
                        id: 'ready_for_review',
                        name: 'Ready for ' + edition.taxReview + ' review',
                      },
                    ]
                  : ['draft', 'sent', 'accepted', 'declined', 'expired'].map((id) => ({
                      id,
                      name: id === 'draft' ? 'Unsent' : id,
                    })),
              )}
              {field('passengerName', 'Passenger name')}
              {field('note', 'Note', 'notes', 1000)}
            </>
          )}
        </fieldset>
      </Panel>
      {lookupError && <Failure error={lookupError} />}
      {kind === 'hotel' ? (
        <div className="commercial-hotel">
          <Panel title="Client Details" icon={<UserRound size={17} />}>
            <fieldset className="panel-body stack commercial-fields" disabled={!editable || saving}>
              {field('clientName', 'Client name')}
              {field('clientList', 'Client list', 'notes', 1000)}
              {field('address', 'Address', 'notes', 500)}
              {field('contact', 'Contact', 'text', 80)}
              {field('email', 'Email', 'email', 254)}
              {field('nationality', 'Nationality', 'text', 80)}
            </fieldset>
          </Panel>
          <Panel
            title="Hotel Details"
            icon={<BedDouble size={17} />}
            aside={
              !hotels.data?.length &&
              canReadMasters && (
                <WorkspaceLink
                  className="text-link"
                  href={base.replace(/\/[^/]+$/, '/master-entry/hotel')}
                >
                  Manage hotels
                </WorkspaceLink>
              )
            }
          >
            <fieldset className="panel-body commercial-header" disabled={!editable || saving}>
              {select('hotelId', 'Hotel', hotels.data ?? [])}
              {field('roomType', 'Room type', 'text', 100)}
              {field('bookingRef', 'Booking reference', 'text', 100)}
              {field('fileNo', 'File no.', 'text', 100)}
              {field('rooms', 'Rooms', 'whole', 6)}
              {field('beds', 'Beds', 'whole', 6)}
              {field('adults', 'Adults', 'whole', 6)}
              {field('children', 'Children', 'whole', 6)}
              {field('checkIn', 'Check-in', 'date')}
              {field('checkOut', 'Check-out', 'date')}
              <label>
                Nights
                <input readOnly value={dateSpan >= 0 ? String(dateSpan / 86400000) : '—'} />
              </label>
              {field('costAmount', 'Costing (' + company.baseCurrency + ')', 'decimal', 21)}
              {direct.active ? (
                <label>
                  Costing account
                  <input
                    readOnly
                    value={
                      postingAccounts.find((a) => a.id === get('costAccountId'))?.name ??
                      'Hotel booking cost'
                    }
                  />
                </label>
              ) : (
                select(
                  'costAccountId',
                  'Costing account',
                  postingAccounts.filter((account) => account.classification === 'expense'),
                )
              )}
              {field('sellingAmount', 'Selling (' + company.baseCurrency + ')', 'decimal', 21)}
              {direct.active ? (
                <label>
                  Selling account
                  <input
                    readOnly
                    value={
                      postingAccounts.find((a) => a.id === get('sellingAccountId'))?.name ??
                      'Hotel sales'
                    }
                  />
                </label>
              ) : (
                select(
                  'sellingAccountId',
                  'Selling account',
                  postingAccounts.filter((account) => account.classification === 'income'),
                )
              )}
              <AgencyFeeField {...pricing.field} label="Hotel agency fee" />
              <div className="commercial-wide">{field('note', 'Note', 'notes', 1000)}</div>
            </fieldset>
          </Panel>
        </div>
      ) : (
        <Panel
          title="Line items"
          icon={<ListOrdered size={18} />}
          aside={<span className="currency-tag">{company.baseCurrency}</span>}
        >
          {editable && (
            <fieldset className="panel-body commercial-line-entry" disabled={saving}>
              <label>
                Description
                <input
                  maxLength={500}
                  value={entry.description}
                  onChange={(event) => {
                    changeLine('description', event.target.value);
                  }}
                />
              </label>
              <label>
                Quantity
                <input
                  inputMode="numeric"
                  pattern="[0-9]+"
                  maxLength={6}
                  value={entry.quantity}
                  onChange={(event) => {
                    changeLine('quantity', event.target.value);
                  }}
                />
              </label>
              <label>
                {taxInvoice ? 'Unit amount (' + company.baseCurrency + ')' : 'Unit amount'}
                <DecimalInput
                  maxLength={21}
                  value={entry.unitAmount}
                  onChange={(event) => {
                    changeLine('unitAmount', event.target.value);
                  }}
                />
              </label>
              {taxInvoice && (
                <label>
                  Line total ({company.baseCurrency})
                  <input
                    readOnly
                    value={
                      /^[1-9]\d{0,5}$/.test(entry.quantity) ? exact(lineNet(entry).toFixed()) : '0'
                    }
                  />
                </label>
              )}
              {kind === 'incentive' && (
                <label>
                  Line tax
                  <DecimalInput
                    maxLength={21}
                    value={entry.taxAmount}
                    onChange={(event) => {
                      changeLine('taxAmount', event.target.value);
                    }}
                  />
                </label>
              )}
              <Button type="button" onClick={addLine}>
                <Plus size={16} /> Add line
              </Button>
            </fieldset>
          )}
          <Grid
            label={titles[kind] + ' lines'}
            emptyMessage={
              editable
                ? 'No line items yet. Enter the details above and select Add line.'
                : 'No line items.'
            }
            rows={lines.map((line, index) => ({ ...line, index }))}
            rowId={(line) => String(line.index)}
            columns={[
              { key: 'description', label: 'Description', render: (line) => line.description },
              { key: 'quantity', label: 'Quantity', amount: true, render: (line) => line.quantity },
              {
                key: 'unitAmount',
                label: 'Unit amount',
                amount: true,
                render: (line) => exact(line.unitAmount),
              },
              {
                key: 'total',
                label: 'Line amount',
                amount: true,
                render: (line) => exact(lineNet(line).toFixed()),
              },
              ...(kind === 'incentive'
                ? [
                    {
                      key: 'tax',
                      label: 'Line tax',
                      amount: true,
                      render: (line: EntryLine) => exact(line.taxAmount ?? '0'),
                    },
                  ]
                : []),
              ...(editable
                ? [
                    {
                      key: 'remove',
                      label: 'Remove',
                      render: (line: EntryLine & { index: number }) => (
                        <Button
                          type="button"
                          disabled={saving}
                          variant="outline"
                          aria-label={'Remove line ' + String(line.index + 1)}
                          onClick={() => {
                            setLines(lines.filter((_, index) => index !== line.index));
                            setChanged(true);
                          }}
                        >
                          <Trash2 size={15} />
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {travelDocument && (
            <fieldset className="panel-body commercial-header" disabled={!editable || saving}>
              {field('discount', 'Discount', 'decimal', 21)}
              {field('taxAmount', 'Tax amount', 'decimal', 21)}
              {field(
                advanceField,
                taxInvoice ? 'Advance shown on draft' : 'Proposed advance',
                'decimal',
                21,
              )}
            </fieldset>
          )}
          <div className="document-summary">
            {kind === 'incentive' && (
              <label className="commercial-checkbox">
                <input
                  type="checkbox"
                  disabled={!editable || saving}
                  checked={paid}
                  onChange={(event) => {
                    setPaid(event.target.checked);
                    setChanged(true);
                  }}
                />
                {direct.active || record?.workflowId
                  ? 'Payment reported (record only)'
                  : 'Payment reported'}
              </label>
            )}
            <dl className="contra-totals" aria-live="polite">
              <div>
                <dt>Gross total</dt>
                <dd className="amount">{exact(gross.toFixed())}</dd>
              </div>
              <div>
                <dt>Tax</dt>
                <dd className="amount">{exact(tax.toFixed())}</dd>
              </div>
              {taxInvoice && (
                <div>
                  <dt>Effective tax rate</dt>
                  <dd className="amount">{taxPercentage}</dd>
                </div>
              )}
              <div>
                <dt>Net total</dt>
                <dd className="amount">{exact(net.toFixed())}</dd>
              </div>
              {travelDocument && (
                <div>
                  <dt>Balance</dt>
                  <dd className="amount">{exact(balance.toFixed())}</dd>
                </div>
              )}
            </dl>
          </div>
        </Panel>
      )}
      {issue && <Notice title={issue} tone="error" />}
      {verification.dialog}
      {Boolean(failure) && <Failure error={failure} />}
      {editable && (
        <div className="actions contra-actions">
          {(Boolean(record) || taxInvoice) && (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/new'}>
                <FilePlus2 size={16} /> New
              </WorkspaceLink>
            </Button>
          )}
          {taxInvoice && get('status') === 'draft' && (
            <Button type="submit" variant="outline" disabled={saving}>
              Save draft
            </Button>
          )}
          {direct.routed && (
            <Button type="submit" value="send-for-approval" disabled={saving || direct.busy}>
              Submit for approval
            </Button>
          )}
          <Button
            type="submit"
            variant={direct.routed ? 'outline' : 'primary'}
            value={taxInvoice ? 'prepare-invoice' : 'save'}
            disabled={saving || direct.busy}
          >
            <Save size={16} />
            {saving
              ? 'Saving…'
              : kind === 'quotation'
                ? 'Save'
                : taxInvoice
                  ? 'Save for ' + edition.taxReview + ' review'
                  : direct.label}
          </Button>
        </div>
      )}
    </form>
  );
}
