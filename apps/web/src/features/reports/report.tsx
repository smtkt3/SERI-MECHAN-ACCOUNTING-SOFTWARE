'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionDescription } from '@erp/contracts';
import { EmailAction } from '@/features/mail/mail-centre';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import {
  AccountReportingSubcategorySchema,
  accountLedgerQuerySchema,
  ledgerDateRangeSchema,
  type AccountDto,
  type AccountLedgerReport,
  type JournalRegister,
  type LedgerMovement,
  type PostedJournal,
  type OffsetPaginatedResult,
  type TrialBalanceReport,
  type TrialBalanceRow,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { ApiError } from '@/shared/api';
import { accountingDay, groupedDigits, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { Grid, type GridColumn } from '@/shared/table';
import { AccountGroupReport } from './account-group-report';
import { trialBalanceColumns as columns, verifyTrialBalance } from './ledger-print-data';
import { TrialBalancePdf } from './ledger-print-documents';
import {
  DateFields,
  ReportActions,
  ReportPagination,
  ReportRanges,
  useReportPages,
} from './report-controls';

type Kind = 'journals' | 'account' | 'trial-balance';
interface Filters {
  from: string;
  to: string;
  accountId: string;
  subgroup: string;
  grouped: boolean;
}
const names: Record<Kind, string> = {
  journals: 'Posted journals',
  account: 'General Ledger',
  'trial-balance': 'Trial balance',
};
const descriptors: Record<Kind, string> = {
  journals: 'Committed journals by accounting date',
  account: 'Account movements and balances in company base currency',
  'trial-balance': 'Company opening, period and closing balances',
};
export function Report({
  base,
  kind,
  statement = false,
  synthetic = false,
}: {
  base: string;
  kind: Kind;
  statement?: boolean;
  synthetic?: boolean;
}) {
  const { timezone, caps, company } = useCompany();
  const params = useSearchParams();
  const title = statement ? 'General Statement' : names[kind];
  const initial = () => {
    const to = localDay(timezone);
    const dates = {
      from: params.get('from') ?? to.slice(0, 4) + '-01-01',
      to: params.get('to') ?? to,
    };
    const accountId = params.get('accountId') ?? '';
    const valid = ledgerDateRangeSchema.safeParse(dates);
    return {
      ...(valid.success ? dates : { from: to.slice(0, 4) + '-01-01', to }),
      accountId: accountLedgerQuerySchema.safeParse({ ...dates, accountId }).success
        ? accountId
        : '',
      subgroup: '',
      grouped: false,
    };
  };
  const [filters, setFilters] = useState<Filters>(initial);
  const [applied, setApplied] = useState<Filters>(initial);
  const [ref, setRef] = useState('');
  const searchTerm = useDebouncedValue(ref.trim());
  const [error, setError] = useState('');
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    {
      limit: '100',
      isPostingAccount: 'true',
      ...(searchTerm && { search: searchTerm }),
    },
    kind === 'account' && caps.permissions.includes('accounting.account.read'),
  );
  const scopeParams = {
    from: applied.from,
    to: applied.to,
    limit: '25',
    ...(kind === 'account' && { accountId: applied.accountId }),
    ...(kind === 'trial-balance' && {
      ...(applied.subgroup && { subgroup: applied.subgroup }),
      ...(applied.grouped && { grouped: 'true' }),
    }),
  };
  const dirty =
    filters.from !== applied.from ||
    filters.to !== applied.to ||
    filters.accountId !== applied.accountId ||
    filters.subgroup !== applied.subgroup ||
    filters.grouped !== applied.grouped;
  const report = useReportPages<
    JournalRegister | AccountLedgerReport | TrialBalanceReport,
    TrialBalanceReport
  >(
    ledgerPath + '/' + kind,
    kind !== 'account' || applied.accountId ? scopeParams : null,
    dirty,
    kind === 'trial-balance'
      ? {
          prepare: (pages) =>
            verifyTrialBalance(pages as TrialBalanceReport[], Boolean(applied.subgroup)),
        }
      : undefined,
  );
  const result = report.query;
  function apply() {
    setError('');
    const values = {
      from: filters.from,
      to: filters.to,
      ...(kind === 'account' && { accountId: filters.accountId }),
    };
    const parsed = (
      kind === 'account' ? accountLedgerQuerySchema : ledgerDateRangeSchema
    ).safeParse(values);
    if (!parsed.success) {
      setError('Select a valid account and accounting date range.');
      return;
    }
    report.reset();
    setApplied(filters);
    if (!dirty && !report.index) void result.refetch();
  }
  const first = report.pages[0];
  const items = report.pages.flatMap<PostedJournal | LedgerMovement | TrialBalanceRow>(
    (page) => page.items,
  );
  const data = first && { ...first, items };
  const show = data && !result.error;
  return (
    <div className="stack financial-report">
      <PageHeading title={title} subtitle={descriptors[kind]} />
      <Panel
        title="Report filters"
        aside={
          <ReportRanges
            dates={filters}
            onChange={(dates) => {
              setFilters({ ...filters, ...dates });
            }}
          />
        }
      >
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          {kind === 'account' && (
            <SearchSelect
              label="Account"
              required
              value={filters.accountId}
              placeholder="Select an account"
              searchHint="Account code or name"
              selectedLabel={
                filters.accountId
                  ? data && 'account' in data && applied.accountId === filters.accountId
                    ? data.account.name
                    : 'Selected account'
                  : undefined
              }
              options={(accounts.data?.items ?? []).map(({ id, code, name, status }) => ({
                id,
                label: code + ' · ' + name + (status === 'active' ? '' : ' (inactive)'),
              }))}
              pending={accounts.isFetching || ref.trim() !== searchTerm}
              onSearch={setRef}
              onSelect={(accountId) => {
                setFilters({ ...filters, accountId });
              }}
            />
          )}
          <DateFields
            dates={filters}
            fiscalYear={kind === 'trial-balance'}
            onChange={(dates) => {
              setFilters({ ...filters, ...dates });
            }}
          />
          {kind === 'trial-balance' && (
            <>
              <label className="report-category">
                Financial Statement Category
                <select
                  aria-label="Financial Statement Category"
                  value={filters.subgroup}
                  onChange={(event) => {
                    setFilters({ ...filters, subgroup: event.target.value });
                  }}
                >
                  <option value="">All financial statement categories</option>
                  {AccountReportingSubcategorySchema.options.map((group) => (
                    <option key={group} value={group}>
                      {group.replaceAll('_', ' ')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="report-check">
                <input
                  type="checkbox"
                  checked={filters.grouped}
                  onChange={(event) => {
                    setFilters({ ...filters, grouped: event.target.checked });
                  }}
                />{' '}
                Group by financial statement category
              </label>
            </>
          )}
          <ReportActions
            print={report.print}
            canPrint={report.canPrint}
            dirty={dirty && Boolean(applied.accountId || kind !== 'account')}
            busy={report.printing}
            viewLabel={statement ? 'Date View' : 'Apply filters'}
            printLabel={
              kind === 'trial-balance' ? 'Print / Save PDF' : statement ? 'Date Print' : 'Print'
            }
          >
            {kind === 'trial-balance' && (
              <EmailAction
                kind="trial"
                from={applied.from}
                until={applied.to}
                disabled={!report.canPrint || dirty}
              />
            )}
          </ReportActions>
        </form>
        {statement && (
          <div className="actions panel-body report-shortcuts">
            {caps.permissions.includes('travel.ticketing.read') && (
              <WorkspaceLink
                className="text-link"
                href={
                  base +
                  '/ticketing?' +
                  new URLSearchParams({
                    from: applied.from,
                    to: applied.to,
                    status: 'posted',
                  }).toString()
                }
              >
                Ticket Summary
              </WorkspaceLink>
            )}
            {caps.permissions.includes('travel.reporting.read') && (
              <WorkspaceLink
                className="text-link"
                href={
                  base +
                  '/agent-statement?' +
                  new URLSearchParams({ from: applied.from, to: applied.to }).toString()
                }
              >
                Agent Summary
              </WorkspaceLink>
            )}
          </div>
        )}
      </Panel>
      {error && <Notice title={error} tone="error" />}
      {report.error && !result.error && <Failure error={report.error} />}
      {kind === 'account' && accounts.error && <Failure error={accounts.error} />}
      {result.error instanceof ApiError && result.error.code === 'STALE_LEDGER_CURSOR' ? (
        <Notice title="The ledger changed" tone="warning">
          Refresh the report to start from the first page.
          <div>
            <Button
              variant="outline"
              onClick={() => {
                report.reset();
                if (!report.index) void result.refetch();
              }}
            >
              <RefreshCw size={15} /> Refresh report
            </Button>
          </div>
        </Notice>
      ) : result.error ? (
        <Failure error={result.error} />
      ) : kind === 'account' && !applied.accountId ? (
        <Notice title="Select an account to see movements and balances" />
      ) : result.isPending ? (
        <Notice title="Loading report" />
      ) : null}
      {show && (
        <Panel
          title={
            kind === 'account' && 'account' in data
              ? data.account.code + ' · ' + data.account.name
              : title
          }
          aside={
            <span className="muted">
              {data.baseCurrency} · {accountingDay(data.from)} to {accountingDay(data.to)}
            </span>
          }
        >
          {kind === 'journals' && <JournalRows data={data as JournalRegister} base={base} />}
          {'account' in data && <AccountRows data={data as AccountLedgerReport} base={base} />}
          {kind === 'trial-balance' && 'totals' in data && !('account' in data) && (
            <>
              <TrialRows
                base={base}
                data={data as TrialBalanceReport}
                grouped={applied.grouped}
                scoped={Boolean(applied.subgroup)}
              />
              <AccountGroupReport rows={(data as TrialBalanceReport).accountGroupBreakdown} />
            </>
          )}
          {!data.items.length && (
            <div className="panel-body muted">
              {kind === 'account'
                ? 'No movements for the selected dates. Opening and closing balances are shown above.'
                : 'No records for the selected dates.'}
            </div>
          )}
          <ReportPagination
            index={report.index}
            count={items.length}
            next={report.next}
            previous={report.previous}
            hasNext={Boolean(result.data?.nextCursor)}
            busy={dirty || result.isFetching || report.printing}
          />
        </Panel>
      )}
      {report.printData && (
        <TrialBalancePdf
          report={report.printData}
          legalName={company.legalName}
          synthetic={synthetic}
          grouped={applied.grouped}
          category={applied.subgroup}
        />
      )}
    </div>
  );
}

function JournalRows({ data, base }: { data: JournalRegister; base: string }) {
  return (
    data.items.length > 0 && (
      <Grid
        label="Posted journal register"
        rows={data.items}
        rowId={(item) => item.id}
        columns={[
          {
            key: 'number',
            label: 'Journal number',
            render: (item) => (
              <WorkspaceLink className="mono text-link" href={base + '/posted/' + item.id}>
                {item.journalNumber}
              </WorkspaceLink>
            ),
          },
          {
            key: 'description',
            label: 'Description',
            render: (item) => transactionDescription(item),
          },
          {
            key: 'day',
            label: 'Accounting date',
            render: (item) => accountingDay(item.accountingDate),
          },
          {
            key: 'source',
            label: 'Source',
            render: (item) => item.sourceModule.replaceAll('_', ' '),
          },
          {
            key: 'type',
            label: 'Type',
            render: (item) => <TransactionBadge kind={item} />,
          },
        ]}
      />
    )
  );
}

function AccountRows({ data, base }: { data: AccountLedgerReport; base: string }) {
  const { totals } = data;
  return (
    <>
      <dl className="summary-grid report-summary account-summary">
        {[
          ['Opening balance', totals.opening],
          ['Period debit', totals.periodDebit],
          ['Period credit', totals.periodCredit],
          ['Closing balance', totals.closing],
        ].map(([label, value]) => (
          <div className="summary-cell" key={label}>
            <dt>
              {label} · {data.baseCurrency}
            </dt>
            <dd className="amount">{typeof value === 'string' ? exact(value) : 'Unavailable'}</dd>
          </div>
        ))}
      </dl>
      {data.items.length > 0 && (
        <Grid
          label="General Ledger movements"
          rows={data.items}
          rowId={(item) => item.id}
          columns={[
            {
              key: 'date',
              label: 'Accounting date',
              render: (item) => accountingDay(item.accountingDate),
            },
            {
              key: 'journal',
              label: 'Journal number',
              render: (item) => (
                <WorkspaceLink className="mono text-link" href={base + '/posted/' + item.journalId}>
                  {item.journalNumber}
                </WorkspaceLink>
              ),
            },
            {
              key: 'type',
              label: 'Transaction type',
              render: (item) => <TransactionBadge kind={item} />,
            },
            { key: 'narrative', label: 'Description', render: (item) => item.description ?? '—' },
            {
              key: 'currency',
              label: 'Transaction amount',
              amount: true,
              render: (item) => item.transactionCurrency + ' ' + exact(item.transactionAmount),
            },
            {
              key: 'fx',
              label: 'Applied FX',
              amount: true,
              render: (item) => groupedDigits(item.appliedRate),
            },
            {
              key: 'dr',
              label: 'Debit · ' + data.baseCurrency,
              amount: true,
              render: (item) => exact(item.baseDebit),
            },
            {
              key: 'cr',
              label: 'Credit · ' + data.baseCurrency,
              amount: true,
              render: (item) => exact(item.baseCredit),
            },
            {
              key: 'balance',
              label: 'Running balance · ' + data.baseCurrency,
              amount: true,
              render: (item) => exact(item.runningBalance),
            },
          ]}
        />
      )}
    </>
  );
}

function TrialRows({
  base,
  data,
  grouped,
  scoped,
}: {
  base: string;
  data: TrialBalanceReport;
  grouped: boolean;
  scoped: boolean;
}) {
  const cells: GridColumn<TrialBalanceRow>[] = [
    {
      key: 'code',
      label: grouped ? 'Financial Statement Category' : 'Account',
      render: (item) =>
        grouped ? (
          item.name.replaceAll('_', ' ')
        ) : (
          <>
            <WorkspaceLink
              className="text-link"
              href={
                base +
                '/general-statement?' +
                new URLSearchParams({ accountId: item.id, from: data.from, to: data.to }).toString()
              }
            >
              <span className="mono">{item.code}</span> · {item.name}
            </WorkspaceLink>
            {item.status === 'active' ? '' : ' (inactive)'}
          </>
        ),
    },
    ...columns.map(([key, label]): GridColumn<TrialBalanceRow> => ({
      key,
      label,
      amount: true,
      render: (item) => exact(item[key]),
    })),
  ];
  return (
    <>
      <dl
        className="summary-grid report-summary"
        aria-label={scoped ? 'Filtered financial statement category totals' : 'Company totals'}
      >
        {columns.map(([key, label]) => (
          <div className="summary-cell" key={key}>
            <dt>
              {label} · {data.baseCurrency}
            </dt>
            <dd className="amount">{exact(data.totals[key])}</dd>
          </div>
        ))}
      </dl>
      {data.items.length > 0 && (
        <Grid
          label="Trial balance movements"
          rows={data.items}
          rowId={(row) => row.id}
          columns={cells}
        />
      )}
    </>
  );
}
