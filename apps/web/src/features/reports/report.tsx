'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { Filter, RefreshCw } from 'lucide-react';
import {
  accountLedgerQuerySchema,
  ledgerDateRangeSchema,
  type AccountDto,
  type AccountLedgerReport,
  type JournalRegister,
  type OffsetPaginatedResult,
  type TrialBalanceReport,
  type TrialBalanceRow,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { ApiError } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { Grid, type GridColumn } from '@/shared/table';

type Kind = 'journals' | 'account' | 'trial-balance';
interface Filters {
  from: string;
  to: string;
  accountId: string;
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
const columns = [
  ['openingDebit', 'Opening debit'],
  ['openingCredit', 'Opening credit'],
  ['periodDebit', 'Period debit'],
  ['periodCredit', 'Period credit'],
  ['closingDebit', 'Closing debit'],
  ['closingCredit', 'Closing credit'],
] as const;

export function Report({ base, kind }: { base: string; kind: Kind }) {
  const { timezone, company } = useCompany();
  const initial = () => {
    const to = localDay(timezone);
    return { from: to.slice(0, 4) + '-01-01', to, accountId: '' };
  };
  const [filters, setFilters] = useState<Filters>(initial);
  const [applied, setApplied] = useState<Filters>(initial);
  const [ref, setRef] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [error, setError] = useState('');
  const cursor = cursors.at(-1);
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    {
      limit: '100',
      isPostingAccount: 'true',
      ...(ref.trim() && { search: ref.trim() }),
    },
    kind === 'account',
  );
  const scopeParams = {
    from: applied.from,
    to: applied.to,
    limit: '25',
    ...(cursor && { cursor }),
    ...(kind === 'account' && { accountId: applied.accountId }),
  };
  const result = useCompanyQuery<JournalRegister | AccountLedgerReport | TrialBalanceReport>(
    ledgerPath + '/' + kind,
    scopeParams,
    kind !== 'account' || !!applied.accountId,
  );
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
    setCursors([]);
    setApplied(filters);
    if (
      filters.from === applied.from &&
      filters.to === applied.to &&
      filters.accountId === applied.accountId &&
      !cursors.length
    ) {
      void result.refetch();
    }
  }
  const data = result.data;
  const show = data && !result.error;
  return (
    <div className="stack">
      <PageHeading title={names[kind]} subtitle={descriptors[kind]} />
      <Panel title="Report filters">
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          {kind === 'account' && (
            <>
              <label>
                Search accounts
                <input
                  value={ref}
                  maxLength={100}
                  onChange={(event) => {
                    setRef(event.target.value);
                  }}
                  placeholder="Account code or name"
                />
              </label>
              <label>
                Account
                <select
                  aria-label="Account"
                  value={filters.accountId}
                  onChange={(event) => {
                    setFilters({ ...filters, accountId: event.target.value });
                  }}
                >
                  <option value="">Select an account</option>
                  {filters.accountId &&
                    !accounts.data?.items.some((item) => item.id === filters.accountId) && (
                      <option value={filters.accountId}>
                        {data && 'account' in data ? data.account.name : 'Selected account'}
                      </option>
                    )}
                  {accounts.data?.items.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.code} · {item.name}
                      {item.status === 'active' ? '' : ' (inactive)'}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            From
            <input
              required
              type="date"
              value={filters.from}
              onChange={(event) => {
                setFilters({ ...filters, from: event.target.value });
              }}
            />
          </label>
          <label>
            To
            <input
              required
              type="date"
              value={filters.to}
              onChange={(event) => {
                setFilters({ ...filters, to: event.target.value });
              }}
            />
          </label>
          <Button type="submit">
            <Filter size={15} /> Apply filters
          </Button>
        </form>
      </Panel>
      {error && <Notice title={error} tone="error" />}
      {kind === 'account' && accounts.error && <Failure error={accounts.error} />}
      {result.error instanceof ApiError && result.error.code === 'STALE_LEDGER_CURSOR' ? (
        <Notice title="The ledger changed" tone="warning">
          Refresh the report to start from the first page.
          <div>
            <Button
              variant="outline"
              onClick={() => {
                setCursors([]);
                if (!cursor) void result.refetch();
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
              : names[kind]
          }
          aside={
            <span className="muted">
              {data.baseCurrency} · {accountingDay(data.from)} to {accountingDay(data.to)}
            </span>
          }
        >
          {kind === 'journals' && <JournalRows data={data as JournalRegister} base={base} />}
          {'account' in data && <AccountRows data={data} base={base} />}
          {kind === 'trial-balance' && 'totals' in data && !('account' in data) && (
            <TrialRows data={data} />
          )}
          {!data.items.length && (
            <div className="panel-body muted">
              {kind === 'account'
                ? 'No movements for the selected dates. Opening and closing balances are shown above.'
                : 'No records for the selected dates.'}
            </div>
          )}
          <div className="pagination">
            <span className="muted">
              {data.items.length} rows on this page · {data.baseCurrency || company.baseCurrency}
            </span>
            <div className="actions">
              <Button
                variant="outline"
                disabled={!cursor || result.isFetching}
                onClick={() => {
                  setCursors(cursors.slice(0, -1));
                }}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                disabled={!data.nextCursor || result.isFetching}
                onClick={() => {
                  if (data.nextCursor) setCursors([...cursors, data.nextCursor]);
                }}
              >
                Next
              </Button>
            </div>
          </div>
        </Panel>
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
              <a className="mono text-link" href={base + '/posted/' + item.id}>
                {item.journalNumber}
              </a>
            ),
          },
          { key: 'description', label: 'Description', render: (item) => item.description },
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
            render: (item) => (item.reversesId ? 'Reversal' : 'Journal'),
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
            <dd className="amount">{exact(value ?? '')}</dd>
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
                <a className="mono text-link" href={base + '/posted/' + item.journalId}>
                  {item.journalNumber}
                </a>
              ),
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
              render: (item) => exact(item.appliedRate),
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

function TrialRows({ data }: { data: TrialBalanceReport }) {
  const cells: GridColumn<TrialBalanceRow>[] = [
    {
      key: 'code',
      label: 'Account',
      render: (item) => (
        <>
          <span className="mono">{item.code}</span> · {item.name}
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
      <dl className="summary-grid report-summary" aria-label="Company totals">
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
