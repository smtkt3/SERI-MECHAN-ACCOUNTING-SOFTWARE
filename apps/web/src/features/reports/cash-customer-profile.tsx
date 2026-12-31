'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { EmailAction } from '@/features/mail/mail-centre';

import { useState, type SubmitEvent } from 'react';
import { Search } from 'lucide-react';
import type { CashCustomerMatches, CashCustomerProfile } from '@erp/contracts';
import { cashCustomerSearchSchema } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { Grid } from '@/shared/table';
import WorkspaceLink from '@/shared/workspace-link';
import { ReportPagination, ReportStatus, useReportPages } from './report-controls';

const path = 'travel/ticketing/cash-customers';

export function CashCustomerDirectory({ base }: { base: string }) {
  const { caps } = useCompany();
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const allowed =
    caps.permissions.includes('travel.master.read') &&
    caps.permissions.includes('travel.ticketing.read');
  const query = useCompanyQuery<CashCustomerMatches>(
    path + '/search',
    {},
    allowed && Boolean(applied),
    undefined,
    { search: applied },
  );
  if (!allowed) return null;

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = cashCustomerSearchSchema.safeParse({ search });
    if (!parsed.success) {
      setApplied('');
      return;
    }
    if (parsed.data.search === applied) void query.refetch();
    setApplied(parsed.data.search);
  }

  return (
    <div className="cash-customer-directory">
      <Panel title="Find a customer">
        <form className="report-filters" onSubmit={submit}>
          <label>
            Customer name or phone number
            <input
              type="search"
              maxLength={140}
              required
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                if (!event.target.value.trim()) setApplied('');
              }}
            />
          </label>
          <Button type="submit" disabled={query.isFetching}>
            <Search size={15} /> Find customer
          </Button>
        </form>
        {query.error && <Failure error={query.error} />}
        {query.data && applied === search.trim() && (
          <>
            {query.data.items.length > 0 ? (
              <Grid
                label="Matching customer profiles"
                rows={query.data.items}
                rowId={(row) => row.id}
                columns={[
                  {
                    key: 'name',
                    label: 'Customer',
                    render: (row) => (
                      <WorkspaceLink className="text-link" href={base + '/cash-customer/' + row.id}>
                        {row.name}
                      </WorkspaceLink>
                    ),
                  },
                  { key: 'code', label: 'Customer code', render: (row) => row.code },
                  { key: 'phone', label: 'Phone', render: (row) => row.phone ?? '—' },
                  {
                    key: 'history',
                    label: 'Purchase history',
                    render: (row) => (row.hasReceipts ? 'Previous purchase' : 'No receipts yet'),
                  },
                ]}
              />
            ) : (
              <p className="panel-body muted">No customers match that name or phone number.</p>
            )}
            {query.data.hasMore && (
              <p className="panel-body muted">
                Enter more of the name or phone number to narrow the results.
              </p>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

export function CashCustomerDetails({ base, id }: { base: string; id: string }) {
  const { caps } = useCompany();
  const allowed =
    caps.permissions.includes('travel.master.read') &&
    caps.permissions.includes('travel.ticketing.read');
  const report = useReportPages<CashCustomerProfile>(path + '/' + id, allowed ? {} : null);
  const profile = report.pages[0];
  const rows = report.pages.flatMap((page) => page.items);
  if (!allowed) return <Notice tone="error" title="Customer profile access is restricted" />;

  return (
    <div className="stack financial-report">
      <div>
        <WorkspaceLink className="text-link" href={base + '/cash-customer'}>
          Back to Cash Customer
        </WorkspaceLink>
        {profile && <EmailAction kind="statement" party={id} label="Email statement" />}
        <PageHeading
          title={profile?.customer.name ?? 'Customer profile'}
          subtitle={
            profile
              ? [profile.customer.code, profile.customer.phone].filter(Boolean).join(' · ')
              : undefined
          }
          actions={
            profile &&
            caps.permissions.includes('travel.master.manage') && (
              <Button asChild variant="outline">
                <WorkspaceLink
                  href={
                    base +
                    '/master-entry/customer?search=' +
                    encodeURIComponent(profile.customer.code)
                  }
                >
                  Edit customer
                </WorkspaceLink>
              </Button>
            )
          }
        />
      </div>
      <ReportStatus error={report.error} loading={report.query.isPending} />
      {profile && (
        <>
          <Panel title="Purchase history">
            <dl className="summary-grid report-summary">
              <div className="summary-cell">
                <dt>Tickets purchased</dt>
                <dd>{profile.totals.tickets}</dd>
              </div>
              <div className="summary-cell">
                <dt>Sale receipts</dt>
                <dd>{profile.totals.receipts}</dd>
              </div>
              <div className="summary-cell">
                <dt>Latest purchase</dt>
                <dd>
                  {profile.totals.lastPurchase ? accountingDay(profile.totals.lastPurchase) : '—'}
                </dd>
              </div>
            </dl>
            {!profile.customer.active && (
              <p className="panel-body muted">This customer is inactive.</p>
            )}
            {profile.routes.length > 0 && (
              <Grid
                label="Recent routes booked"
                rows={profile.routes}
                rowId={(row) => row.sector}
                columns={[
                  { key: 'route', label: 'Route booked', render: (row) => row.sector },
                  { key: 'tickets', label: 'Tickets', render: (row) => row.tickets },
                  {
                    key: 'travel',
                    label: 'Latest travel date',
                    render: (row) => (row.lastTravel ? accountingDay(row.lastTravel) : '—'),
                  },
                ]}
              />
            )}
          </Panel>
          <Panel title="Receipt history">
            {rows.length ? (
              <Grid
                label="Customer receipt history"
                rows={rows}
                rowId={(row) => row.id}
                columns={[
                  {
                    key: 'receipt',
                    label: 'Receipt no.',
                    render: (row) => (
                      <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
                        {row.number}
                      </WorkspaceLink>
                    ),
                  },
                  {
                    key: 'kind',
                    label: 'Type',
                    render: (row) => <TransactionBadge kind={row.kind} />,
                  },
                  { key: 'date', label: 'Entry date', render: (row) => accountingDay(row.date) },
                  {
                    key: 'travel',
                    label: 'Travel date',
                    render: (row) => (row.travelDate ? accountingDay(row.travelDate) : '—'),
                  },
                  {
                    key: 'sector',
                    label: 'Route / sector',
                    render: (row) =>
                      [row.route, row.sector === row.route ? null : row.sector]
                        .filter(Boolean)
                        .join(' · ') || '—',
                  },
                  {
                    key: 'tickets',
                    label: 'Tickets',
                    render: (row) => (row.kind === 'sale' ? row.tickets : '—'),
                  },
                  {
                    key: 'amount',
                    label: 'Amount',
                    amount: true,
                    render: (row) =>
                      row.amount === null
                        ? '—'
                        : row.currency + ' ' + summaryMoney(row.amount, row.currency),
                  },
                  {
                    key: 'status',
                    label: 'Status',
                    render: (row) =>
                      row.status === 'posted'
                        ? 'Posted'
                        : row.status === 'cancelled'
                          ? 'Cancelled'
                          : 'Pending accounting',
                  },
                ]}
              />
            ) : (
              <p className="panel-body muted">This customer has no recorded receipts yet.</p>
            )}
            <ReportPagination
              index={report.index}
              count={rows.length}
              next={report.next}
              previous={report.previous}
              hasNext={Boolean(report.query.data?.nextCursor)}
              busy={report.query.isFetching}
            />
          </Panel>
        </>
      )}
    </div>
  );
}
