'use client';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';

import { useState, type SubmitEvent } from 'react';
import type { ReceiveVoucherOptions, ReceiveVoucherRegister } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { FilePlus2, Printer, Search } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workflowPath } from '@/entities/workspace';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';

export function ReceiveVoucherList({ base }: { base: string }) {
  const { caps, company, timezone, profile } = useCompany();
  const reviewer = caps.permissions.includes('accounting.journal.approve');
  const today = localDay(timezone);
  const root = base + '/receive-vouchers';
  const [dateEnabled, setDateEnabled] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [receiveTo, setReceiveTo] = useState('');
  const [creditAccount, setCreditAccount] = useState('');
  const [preparer, setPreparer] = useState(profile.id);
  const [cancelled, setCancelled] = useState('');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({ preparer: profile.id });
  const [cursors, setCursors] = useState<string[]>([]);
  const [limit, setLimit] = useState('25');
  const [issue, setIssue] = useState('');
  const cursor = cursors.at(-1);
  const options = useCompanyQuery<ReceiveVoucherOptions>(workflowPath + '/receive-options');
  const results = useCompanyQuery<ReceiveVoucherRegister>(workflowPath + '/receive-register', {
    ...filters,
    limit,
    ...(cursor && { cursor }),
  });
  const canPrepare =
    caps.permissions.includes('accounting.journal.create') &&
    caps.permissions.includes('accounting.account.read');

  function apply(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dateEnabled && (!from || !to || from > to)) {
      setIssue('Enter a start and end date in chronological order.');
      return;
    }
    setIssue('');
    setCursors([]);
    const submitted = {
      ...(dateEnabled && { from, to }),
      ...(receiveTo && { receiveTo }),
      ...(creditAccount && { creditAccount }),
      ...(preparer && { preparer }),
      ...(cancelled && { cancelled }),
      ...(search.trim() && { search: search.trim() }),
    };
    setFilters(submitted);
    if (!cursor && JSON.stringify(filters) === JSON.stringify(submitted)) void results.refetch();
  }

  return (
    <div className="stack receive-voucher-register">
      <PageHeading
        title="Receive Voucher"
        subtitle="Cash and bank credit vouchers"
        actions={
          canPrepare && (
            <Button asChild>
              <WorkspaceLink href={root + '/new'}>
                <FilePlus2 size={16} /> New voucher
              </WorkspaceLink>
            </Button>
          )
        }
      />
      <div className="receive-voucher-filters">
        <Panel title="Find vouchers">
          <form onSubmit={apply} className="panel-body commercial-header">
            <label className="commercial-checkbox">
              <input
                type="checkbox"
                checked={dateEnabled}
                onChange={(event) => {
                  setDateEnabled(event.target.checked);
                }}
              />{' '}
              Filter by date
            </label>
            <label>
              From date
              <DateInput
                type="date"
                value={from}
                disabled={!dateEnabled}
                required={dateEnabled}
                onChange={(event) => {
                  setFrom(event.target.value);
                }}
              />
            </label>
            <label>
              To date
              <DateInput
                type="date"
                value={to}
                disabled={!dateEnabled}
                required={dateEnabled}
                onChange={(event) => {
                  setTo(event.target.value);
                }}
              />
            </label>
            <label>
              Receive to
              <select
                value={receiveTo}
                onChange={(event) => {
                  setReceiveTo(event.target.value);
                }}
              >
                <option value="">All receiving accounts</option>
                {options.data?.debitAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Credit account
              <select
                value={creditAccount}
                onChange={(event) => {
                  setCreditAccount(event.target.value);
                }}
              >
                <option value="">All credit accounts</option>
                {options.data?.creditAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                value={cancelled}
                onChange={(event) => {
                  setCancelled(event.target.value);
                }}
              >
                <option value="">All statuses</option>
                <option value="no">Exclude cancelled</option>
                <option value="yes">Cancelled only</option>
              </select>
            </label>
            <label>
              Prepared by
              <select
                disabled={!reviewer}
                value={reviewer ? preparer : profile.id}
                onChange={(event) => {
                  setPreparer(event.target.value);
                }}
              >
                {reviewer && <option value="">All authorized preparers</option>}
                <option value={profile.id}>{profile.displayName}</option>
                {options.data?.preparers
                  .filter((person) => person.id !== profile.id)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Voucher number or reference
              <input
                value={search}
                maxLength={100}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
            <div className="actions">
              <Button type="submit">
                <Search size={16} /> Search
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!results.data?.items.length || results.isFetching}
                onClick={() => {
                  window.print();
                }}
              >
                <Printer size={16} /> Print page
              </Button>
            </div>
          </form>
          {issue && <Notice title={issue} tone="error" />}
          {options.error && <Failure error={options.error} />}
        </Panel>
      </div>
      <Panel title="Data List">
        {results.error ? (
          <Failure error={results.error} />
        ) : results.isPending ? (
          <Notice title="Loading receive vouchers" />
        ) : (
          <>
            <p className="sale-register-print-caption">
              {company.legalName} · Page {cursors.length + 1} · {results.data.total} matching
              vouchers
            </p>
            {results.data.items.length ? (
              <div className="sale-register-table">
                <Grid
                  label="Receive voucher register"
                  rows={results.data.items}
                  rowId={(row) => row.id}
                  columns={[
                    {
                      key: 'voucher',
                      label: 'Voucher',
                      render: (row) => (
                        <WorkspaceLink className="text-link" href={root + '/' + row.id}>
                          {row.number ?? 'Draft · ' + row.id.slice(-8)}
                        </WorkspaceLink>
                      ),
                    },
                    { key: 'date', label: 'Date', render: (row) => accountingDay(row.date) },
                    { key: 'debit', label: 'Debit account', render: (row) => row.debitAccount },
                    {
                      key: 'credit',
                      label: 'Credit accounts',
                      render: (row) => row.creditAccounts,
                    },
                    {
                      key: 'amount',
                      label: 'Amount',
                      amount: true,
                      render: (row) => row.currency + ' ' + exact(row.amount),
                    },
                    { key: 'reference', label: 'Reference', render: (row) => row.description },
                    { key: 'preparer', label: 'Prepared by', render: (row) => row.preparer ?? '—' },
                    {
                      key: 'status',
                      label: 'Status',
                      render: (row) => <Status value={row.status} />,
                    },
                  ]}
                />
              </div>
            ) : (
              <div className="panel-body">
                <Notice title="No receive vouchers match these filters" />
              </div>
            )}
            <div className="pagination">
              <span aria-live="polite">{results.data.total} matching vouchers</span>
              <div className="actions">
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
                <span>Page {cursors.length + 1}</span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!results.data.nextCursor}
                  onClick={() => {
                    if (results.data.nextCursor) setCursors([...cursors, results.data.nextCursor]);
                  }}
                >
                  Next
                </Button>
                <label>
                  Vouchers per page
                  <select
                    value={limit}
                    onChange={(event) => {
                      setLimit(event.target.value);
                      setCursors([]);
                    }}
                  >
                    <option value="25">25</option>
                    <option value="50">50</option>
                    <option value="100">100</option>
                  </select>
                </label>
              </div>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
