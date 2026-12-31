'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionLabel } from '@erp/contracts';
import { downloadStatement } from './agent-spreadsheet';
import { EmailAction } from '@/features/mail/mail-centre';
import { SearchSelect } from '@/shared/search-select';
import { canSettle, partySettlement } from '../receive-money/options';
import { parseFinancialDecimal } from '@erp/financial-math';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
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
import { CashCustomerDetails, CashCustomerDirectory } from './cash-customer-profile';
import { verifyPartyStatement } from './ledger-print-data';
import { PartyStatementPdf } from './ledger-print-documents';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { PageHeading, Panel } from '@/shared/ui';
import {
  DateFields,
  ReportActions,
  ReportPagination,
  ReportRanges,
  ReportStatus,
  useReportPages,
} from './report-controls';

const ticketing = 'travel/ticketing';
const dateLabel = (from: string, to: string) => accountingDay(from) + ' to ' + accountingDay(to);

export function PartyStatement({
  base,
  supplier,
  synthetic,
  agent,
  customer = false,
}: {
  customer?: boolean;
  agent?: { id: string; name: string };
  base: string;
  supplier: boolean;
  synthetic: boolean;
}) {
  const { caps, company, timezone } = useCompany();
  const params = useSearchParams();
  const today = localDay(timezone);
  const from = params.get('from') ?? today.slice(0, 4) + '-01-01';
  const to = params.get('to') ?? today;
  const initial = ticketReportQuerySchema.safeParse({ from, to, asOf: to });
  const [dates, setDates] = useState(initial.success ? { from, to } : { from: today, to: today });
  const [search, setSearch] = useState('');
  const searchTerm = useDebouncedValue(search.trim());
  const linked = agent?.id ?? params.get(supplier ? 'supplierId' : 'agentId');
  const initialParty =
    linked && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(linked) ? linked : '';
  const [partyId, setPartyId] = useState(initialParty);
  const [invalid, setInvalid] = useState(false);
  const [selection, setSelection] = useState<
    | {
        id: string;
        from: string;
        to: string;
        asOf: string;
      }
    | undefined
  >(() => (initialParty && initial.success ? { id: initialParty, from, to, asOf: to } : undefined));
  const canLookup = caps.permissions.includes('travel.master.read');
  const lookups = useCompanyQuery<TicketLookups>(
    ticketing + '/lookups',
    searchTerm ? { search: searchTerm } : {},
    canLookup,
  );
  const parties = supplier
    ? [
        ...(lookups.data?.suppliers ?? []),
        ...(lookups.data?.cardSources ?? []).map((card) => ({
          ...card,
          name: card.name + ' · Credit card',
        })),
      ]
    : lookups.data?.customers.filter((party) => party.kind === 'agent');
  const dirty = Boolean(
    selection &&
    (selection.id !== partyId || selection.from !== dates.from || selection.to !== dates.to),
  );
  const report = useReportPages<TicketStatement, ReturnType<typeof verifyPartyStatement>>(
    ticketing + '/statements/' + (selection?.id ?? ''),
    selection ? { from: selection.from, to: selection.to, asOf: selection.asOf } : null,
    dirty,
    selection
      ? { prepare: (pages) => verifyPartyStatement(pages, selection, company.id, supplier) }
      : undefined,
  );
  const data = report.pages[0];
  const rows = report.pages.flatMap((page) => page.entries);
  const type = customer ? 'Customer' : supplier ? 'Supplier or card' : 'Agent';
  return (
    <div className="stack financial-report">
      {!agent && (
        <PageHeading
          title={supplier ? 'Source Statement' : 'Agent Statement'}
          subtitle={
            company.legalName +
            ' · ' +
            (supplier ? 'Supplier and card balances' : 'Agent receivables')
          }
        />
      )}
      <Panel
        title={type + ' and reporting dates'}
        aside={canLookup && <ReportRanges dates={dates} onChange={setDates} />}
      >
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            const range = { ...dates, asOf: dates.to };
            const valid = Boolean(partyId) && ticketReportQuerySchema.safeParse(range).success;
            setInvalid(!valid);
            if (!valid) return;
            if (selection && !dirty && !report.index) void report.query.refetch();
            setSelection({ id: partyId, ...range });
            report.reset();
          }}
        >
          <DateFields dates={dates} onChange={setDates} />
          {canLookup && (
            <>
              {agent ? (
                <label>
                  {customer ? 'Customer' : supplier ? 'Supplier' : 'Agent'}
                  <input readOnly value={agent.name} />
                </label>
              ) : (
                <SearchSelect
                  label={type}
                  required
                  value={partyId}
                  placeholder={'Select ' + type.toLowerCase()}
                  searchHint="Code or name"
                  selectedLabel={partyId ? 'Selected ' + type.toLowerCase() : undefined}
                  options={(parties ?? []).map(({ id, code, name }) => ({
                    id,
                    label: code + ' · ' + name,
                  }))}
                  pending={lookups.isFetching || search.trim() !== searchTerm}
                  onSearch={setSearch}
                  onSelect={setPartyId}
                />
              )}
              <ReportActions
                print={report.print}
                busy={report.printing}
                canPrint={report.canPrint}
                dirty={dirty}
                viewLabel="Date View"
                printLabel="Print / Save PDF"
              >
                {selection && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!report.canPrint || dirty}
                    onClick={() =>
                      void report.print((pages) => {
                        downloadStatement(pages, synthetic, supplier, customer);
                      })
                    }
                  >
                    Excel
                  </Button>
                )}
                {selection && (
                  <EmailAction
                    kind="statement"
                    from={selection.from}
                    until={selection.to}
                    party={selection.id}
                    disabled={!report.canPrint || dirty}
                  />
                )}
              </ReportActions>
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
              The company ledger control check requires review or is unavailable for this statement.
            </p>
          )}
          <Panel
            title={data.party?.name ?? (customer ? 'Customer Statement' : titleFor(supplier))}
            aside={
              <div className="actions">
                {selection &&
                  !dirty &&
                  data.party &&
                  parseFinancialDecimal(data.party.balance).gt(0) &&
                  (!supplier ||
                    lookups.data?.suppliers.some((party) => party.id === selection.id)) &&
                  canSettle(caps.permissions, caps.sectionAccess, supplier) && (
                    <WorkspaceLink
                      className="text-link no-print"
                      href={partySettlement(base, selection.id, supplier)}
                    >
                      {supplier ? 'Pay supplier' : 'Receive payment'}
                    </WorkspaceLink>
                  )}
                <span className="muted">
                  {dateLabel(data.from, data.to)} · {data.currency}
                </span>
              </div>
            }
          >
            <dl className="summary-grid report-summary">
              {[
                ['Opening balance', data.opening],
                ['Activity debit', data.activityDebit],
                ['Activity credit', data.activityCredit],
                ['Closing balance', data.party?.balance],
                ...(supplier ? [['Available credit', data.party?.supplierCredit ?? '0']] : []),
                ['Overdue balance', data.party?.overdue],
              ].map(([label, value]) => (
                <div key={label} className="summary-cell">
                  <dt>{label}</dt>
                  <dd className="amount">{value === undefined ? '—' : exact(value)}</dd>
                </div>
              ))}
            </dl>
            <Grid
              label={(customer ? 'Customer Statement' : titleFor(supplier)) + ' transactions'}
              rows={rows}
              rowId={(row) => row.id}
              columns={[
                {
                  key: 'number',
                  label: 'Transaction no.',
                  render: (row) =>
                    !row.kind.startsWith('card_') &&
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
                  render: (row) => <TransactionBadge kind={row.kind} />,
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
              busy={dirty || report.printing || report.query.isFetching}
            />
          </Panel>
        </>
      )}
      {report.printData && (
        <PartyStatementPdf
          snapshot={report.printData}
          customer={customer}
          legalName={company.legalName}
          synthetic={synthetic}
          label={transactionLabel}
        />
      )}
    </div>
  );
}

function titleFor(supplier: boolean) {
  return supplier ? 'Source Statement' : 'Agent Statement';
}

export function CashCustomer({ base, id }: { base: string; id?: string }) {
  if (id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    return <CashCustomerDetails key={id} base={base} id={id} />;
  return <CashCustomerRegister base={base} />;
}

function CashCustomerRegister({ base }: { base: string }) {
  const { timezone, company, caps } = useCompany();
  const today = localDay(timezone);
  const [year, setYear] = useState(today.slice(0, 4));
  const [limitYear, setLimitYear] = useState(true);
  const [receipt, setReceipt] = useState('');
  const [applied, setApplied] = useState<Record<string, string>>({
    from: year + '-01-01',
    to: today,
  });
  const [invalid, setInvalid] = useState(false);
  const to = limitYear && year !== today.slice(0, 4) ? year + '-12-31' : today;
  const from = limitYear ? year + '-01-01' : undefined;
  const dirty =
    applied.from !== from || applied.to !== to || (applied.receipt ?? '') !== receipt.trim();
  const report = useReportPages<CashCustomerReport>(ticketing + '/cash-customers', applied, dirty);
  const data = report.pages[0];
  const rows = report.pages.flatMap((page) => page.items);
  function apply(dueOnly: boolean) {
    const next = {
      to,
      ...(from && { from }),
      ...(receipt.trim() && { receipt: receipt.trim() }),
      ...(dueOnly && { dueOnly: 'true' }),
    };
    const valid = cashCustomerQuerySchema.safeParse(next);
    setInvalid(!valid.success);
    if (!valid.success) return;
    if (!report.index && !dirty && Boolean(applied.dueOnly) === dueOnly)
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
      <CashCustomerDirectory base={base} />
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
          <ReportActions
            print={report.print}
            canPrint={report.canPrint}
            dirty={dirty}
            busy={report.printing}
            viewLabel="List View"
            printLabel={applied.dueOnly ? 'Due List Print' : 'List Print'}
          >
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
          </ReportActions>
        </form>
      </Panel>
      {invalid && <p role="alert">Enter a valid four-digit calendar year.</p>}
      <ReportStatus error={report.error} loading={report.query.isPending} />
      {!applied.dueOnly && (
        <PendingReceipts
          base={base}
          filters={{
            partyKind: 'direct',
            ...(applied.from && applied.to && { from: applied.from, to: applied.to }),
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
                    <>
                      <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
                        {row.number}
                      </WorkspaceLink>
                      {parseFinancialDecimal(row.balance).gt(0) &&
                        canSettle(caps.permissions, caps.sectionAccess, false) && (
                          <WorkspaceLink
                            className="text-link no-print"
                            href={base + '/ticketing/' + row.id + '?receive=1'}
                          >
                            {' '}
                            Receive payment
                          </WorkspaceLink>
                        )}
                    </>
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
            busy={dirty || report.printing || report.query.isFetching}
          />
        </Panel>
      )}
    </div>
  );
}
