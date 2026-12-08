'use client';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Printer, Search } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  cashCustomerQuerySchema,
  ticketReportQuerySchema,
  type CashCustomerReport,
  type TicketLookups,
  type TicketStatement,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { PendingReceipts } from '@/entities/pending-receipts';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { PageHeading, Panel } from '@/shared/ui';
import {
  DateFields,
  ReportActions,
  ReportPagination,
  ReportStatus,
  useReportPages,
} from './report-controls';

const ticketing = 'travel/ticketing';
const dateLabel = (from: string, to: string) => accountingDay(from) + ' to ' + accountingDay(to);

export function PartyStatement({ base, supplier }: { base: string; supplier: boolean }) {
  const { caps, company, timezone } = useCompany();
  const params = useSearchParams();
  const today = localDay(timezone);
  const from = params.get('from') ?? today.slice(0, 4) + '-01-01';
  const to = params.get('to') ?? today;
  const initial = ticketReportQuerySchema.safeParse({ from, to, asOf: to });
  const [dates, setDates] = useState(initial.success ? { from, to } : { from: today, to: today });
  const [search, setSearch] = useState('');
  const searchTerm = useDebouncedValue(search.trim());
  const [partyId, setPartyId] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [selection, setSelection] = useState<{
    id: string;
    from: string;
    to: string;
    asOf: string;
  }>();
  const canLookup = caps.permissions.includes('travel.master.read');
  const lookups = useCompanyQuery<TicketLookups>(
    ticketing + '/lookups',
    searchTerm ? { search: searchTerm } : {},
    canLookup,
  );
  const parties = supplier
    ? lookups.data?.suppliers
    : lookups.data?.customers.filter((party) => party.kind === 'agent');
  const report = useReportPages<TicketStatement>(
    ticketing + '/statements/' + (selection?.id ?? ''),
    selection ? { from: selection.from, to: selection.to, asOf: selection.asOf } : null,
  );
  const data = report.pages[0];
  const rows = report.pages.flatMap((page) => page.entries);
  const type = supplier ? 'Supplier' : 'Agent';
  return (
    <div className="stack financial-report">
      <PageHeading
        title={supplier ? 'Source Statement' : 'Agent Statement'}
        subtitle={
          company.legalName + ' · ' + (supplier ? 'Ticket supplier payables' : 'Agent receivables')
        }
      />
      <Panel title={type + ' and reporting dates'}>
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            const range = { ...dates, asOf: dates.to };
            const valid = Boolean(partyId) && ticketReportQuerySchema.safeParse(range).success;
            setInvalid(!valid);
            if (!valid) return;
            if (
              selection?.id === partyId &&
              selection.from === range.from &&
              selection.to === range.to &&
              !report.index
            )
              void report.query.refetch();
            setSelection({ id: partyId, ...range });
            report.reset();
          }}
        >
          <DateFields dates={dates} onChange={setDates} />
          {canLookup && (
            <>
              <label>
                Find {type.toLowerCase()}
                <input
                  type="search"
                  maxLength={100}
                  value={search}
                  placeholder="Code or name"
                  onChange={(event) => {
                    setSearch(event.target.value);
                  }}
                />
              </label>
              <label>
                {type}
                <select
                  aria-label={type}
                  required
                  value={partyId}
                  onChange={(event) => {
                    setPartyId(event.target.value);
                  }}
                >
                  <option value="">Select {type.toLowerCase()}</option>
                  {partyId && !parties?.some((party) => party.id === partyId) && (
                    <option value={partyId}>Selected {type.toLowerCase()}</option>
                  )}
                  {parties?.map((party) => (
                    <option key={party.id} value={party.id}>
                      {party.code} · {party.name}
                    </option>
                  ))}
                </select>
              </label>
              <ReportActions
                print={report.print}
                busy={report.printing}
                canPrint={Boolean(data)}
                viewLabel="Date View"
                printLabel="Date Print"
              />
            </>
          )}
        </form>
        {!canLookup && (
          <p className="panel-body">
            <WorkspaceLink
              className="text-link"
              href={base + '/ticket-dashboard/' + (supplier ? 'payables' : 'receivables')}
            >
              Browse posted counterparty balances
            </WorkspaceLink>
          </p>
        )}
      </Panel>
      {invalid && <p role="alert">Select a {type.toLowerCase()} and valid date range.</p>}
      <ReportStatus
        error={report.error ?? lookups.error}
        loading={Boolean(selection && report.query.isPending)}
      />
      {!supplier && selection && (
        <PendingReceipts
          base={base}
          filters={{ customerId: selection.id, from: selection.from, to: selection.to }}
        />
      )}
      {data && !report.query.error && (
        <>
          {!data.complete && (
            <p className="muted">
              Statement coverage is incomplete. A control mapping or source document is missing.
            </p>
          )}
          <Panel
            title={data.party?.name ?? titleFor(supplier)}
            aside={
              <span className="muted">
                {dateLabel(data.from, data.to)} · {data.currency}
              </span>
            }
          >
            <dl className="summary-grid report-summary">
              {[
                ['Opening balance', data.opening],
                ['Activity debit', data.activityDebit],
                ['Activity credit', data.activityCredit],
                ['Closing balance', data.party?.balance],
                ['Overdue balance', data.party?.overdue],
              ].map(([label, value]) => (
                <div key={label} className="summary-cell">
                  <dt>{label}</dt>
                  <dd className="amount">{value === undefined ? '—' : exact(value)}</dd>
                </div>
              ))}
            </dl>
            <Grid
              label={titleFor(supplier) + ' transactions'}
              rows={rows}
              rowId={(row) => row.id}
              columns={[
                {
                  key: 'number',
                  label: 'Transaction no.',
                  render: (row) =>
                    caps.permissions.includes('travel.ticketing.read') ? (
                      <WorkspaceLink
                        className="text-link"
                        href={
                          base +
                          (row.kind === 'supplier_payment' || row.kind === 'supplier_correction'
                            ? '/payment-vouchers/supplier/'
                            : '/ticketing/') +
                          row.documentId
                        }
                      >
                        {row.documentNumber}
                      </WorkspaceLink>
                    ) : (
                      row.documentNumber
                    ),
                },
                {
                  key: 'type',
                  label: 'Type',
                  render: (row) => transactionLabels[row.kind] ?? row.kind,
                },
                { key: 'date', label: 'Accounting date', render: (row) => accountingDay(row.date) },
                { key: 'due', label: 'Due date', render: (row) => accountingDay(row.dueDate) },
                { key: 'dr', label: 'Debit', amount: true, render: (row) => exact(row.debit) },
                { key: 'cr', label: 'Credit', amount: true, render: (row) => exact(row.credit) },
                {
                  key: 'balance',
                  label: 'Running balance',
                  amount: true,
                  render: (row) => (row.runningBalance ? exact(row.runningBalance) : '—'),
                },
              ]}
            />
            {!rows.length && (
              <p className="panel-body muted">No posted transactions in this date range.</p>
            )}
            <ReportPagination
              index={report.index}
              count={rows.length}
              next={report.next}
              previous={report.previous}
              hasNext={Boolean(report.query.data?.nextCursor)}
              busy={report.printing || report.query.isFetching}
            />
          </Panel>
        </>
      )}
    </div>
  );
}

const transactionLabels: Record<string, string> = {
  receivable: 'Ticket sale',
  payable: 'Ticket sale',
  collection: 'Collection',
  supplier_payment: 'Supplier payment',
  supplier_correction: 'Supplier payment accounting correction',
};

function titleFor(supplier: boolean) {
  return supplier ? 'Source Statement' : 'Agent Statement';
}

export function CashCustomer({ base }: { base: string }) {
  const { timezone, company, caps } = useCompany();
  const today = localDay(timezone);
  const [year, setYear] = useState(today.slice(0, 4));
  const [limitYear, setLimitYear] = useState(true);
  const [receipt, setReceipt] = useState('');
  const [pendingYear, setPendingYear] = useState('');
  const [applied, setApplied] = useState<Record<string, string>>({
    from: year + '-01-01',
    to: today,
  });
  const [invalid, setInvalid] = useState(false);
  const report = useReportPages<CashCustomerReport>(ticketing + '/cash-customers', applied);
  const data = report.pages[0];
  const rows = report.pages.flatMap((page) => page.items);
  function apply(dueOnly: boolean) {
    const to = limitYear && year !== today.slice(0, 4) ? year + '-12-31' : today;
    const next = {
      to,
      ...(limitYear && { from: year + '-01-01' }),
      ...(receipt.trim() && { receipt: receipt.trim() }),
      ...(dueOnly && { dueOnly: 'true' }),
    };
    const valid = cashCustomerQuerySchema.safeParse(next);
    setInvalid(!valid.success);
    if (!valid.success) return;
    setPendingYear(limitYear ? year : '');
    if (!report.index && JSON.stringify(applied) === JSON.stringify(next))
      void report.query.refetch();
    setApplied(next);
    report.reset();
  }
  return (
    <div className="stack financial-report">
      <PageHeading
        title="Cash Customer"
        subtitle={company.legalName + ' · Direct customer receipts'}
      />
      <Panel title="Receipt filters">
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            apply(false);
          }}
        >
          <label>
            Receipt no.
            <input
              value={receipt}
              maxLength={80}
              onChange={(event) => {
                setReceipt(event.target.value);
              }}
            />
          </label>
          <label className="report-check">
            <input
              type="checkbox"
              checked={limitYear}
              onChange={(event) => {
                setLimitYear(event.target.checked);
              }}
            />{' '}
            Filter by year
          </label>
          <label>
            Calendar year
            <input
              inputMode="numeric"
              pattern="[0-9]{4}"
              required={limitYear}
              maxLength={4}
              disabled={!limitYear}
              value={year}
              onChange={(event) => {
                setYear(event.target.value);
              }}
            />
          </label>
          <div className="actions report-actions">
            <Button type="submit" disabled={report.printing}>
              <Search size={15} /> List View
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={report.printing}
              onClick={() => {
                apply(true);
              }}
            >
              Due List
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data || report.printing}
              onClick={() => {
                void report.print();
              }}
            >
              <Printer size={15} /> {applied.dueOnly ? 'Due List Print' : 'List Print'}
            </Button>
          </div>
        </form>
      </Panel>
      {invalid && <p role="alert">Enter a valid four-digit calendar year.</p>}
      <ReportStatus error={report.error} loading={report.query.isPending} />
      {!applied.dueOnly && (
        <PendingReceipts
          base={base}
          filters={{
            partyKind: 'direct',
            ...(pendingYear && { from: pendingYear + '-01-01', to: pendingYear + '-12-31' }),
            ...(applied.receipt && { receiptNumber: applied.receipt }),
          }}
        />
      )}
      {data && !report.query.error && (
        <Panel
          title={applied.dueOnly ? 'Amounts due' : 'Posted direct customer receipts'}
          aside={
            <span className="muted">
              Balances as of {accountingDay(applied.to ?? today)} · {data.currency}
            </span>
          }
        >
          <dl className="summary-grid report-summary">
            {[
              ['Total sales', data.totals.amount],
              ['Collected', data.totals.received],
              ['Outstanding', data.totals.balance],
            ].map(([name, value]) => (
              <div key={name} className="summary-cell">
                <dt>{name}</dt>
                <dd className="amount">
                  {typeof value === 'string' ? exact(value) : 'Unavailable'}
                </dd>
              </div>
            ))}
          </dl>
          <Grid
            label="Cash customer receipts"
            rows={rows}
            rowId={(row) => row.id}
            columns={[
              {
                key: 'receipt',
                label: 'Receipt no.',
                render: (row) =>
                  caps.permissions.includes('travel.ticketing.read') ? (
                    <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
                      {row.number}
                    </WorkspaceLink>
                  ) : (
                    row.number
                  ),
              },
              { key: 'customer', label: 'Customer', render: (row) => row.customer },
              { key: 'date', label: 'Accounting date', render: (row) => accountingDay(row.date) },
              { key: 'due', label: 'Due date', render: (row) => accountingDay(row.dueDate) },
              {
                key: 'amount',
                label: 'Sale amount',
                amount: true,
                render: (row) => exact(row.amount),
              },
              {
                key: 'received',
                label: 'Collected',
                amount: true,
                render: (row) => exact(row.received),
              },
              {
                key: 'outstanding',
                label: 'Outstanding',
                amount: true,
                render: (row) => exact(row.balance),
              },
            ]}
          />
          {!rows.length && (
            <p className="panel-body muted">No posted receipts match these filters.</p>
          )}
          <ReportPagination
            index={report.index}
            count={rows.length}
            next={report.next}
            previous={report.previous}
            hasNext={Boolean(report.query.data?.nextCursor)}
            busy={report.printing || report.query.isFetching}
          />
        </Panel>
      )}
    </div>
  );
}
