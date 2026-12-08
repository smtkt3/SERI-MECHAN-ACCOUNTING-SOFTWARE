'use client';

import type { TicketSaleRegister } from '@erp/contracts';
import WorkspaceLink from '@/shared/workspace-link';
import { accountingDay, exact } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Panel } from '@/shared/ui';
import { useCompany, useCompanyQuery } from './company-session';

interface ReceiptFilters {
  customerId?: string;
  partyKind?: 'agent' | 'direct';
  from?: string;
  to?: string;
  receiptNumber?: string;
}

export function PendingReceipts({
  base,
  filters = {},
}: {
  base: string;
  filters?: ReceiptFilters;
}) {
  const { caps } = useCompany();
  const allowed = caps.permissions.includes('travel.ticketing.read');
  const query = { ...filters, status: 'pending_accounting' };
  const list = useCompanyQuery<TicketSaleRegister>(
    'travel/ticketing/sales-register',
    {},
    allowed,
    undefined,
    { ...query, pageSize: '25' },
  );
  if (!allowed) return null;
  if (list.error) return <Failure error={list.error} />;
  if (!list.data?.total) return null;

  return (
    <Panel
      title="Receipts pending accounting"
      aside={
        <WorkspaceLink
          className="text-link"
          href={base + '/ticketing?' + new URLSearchParams(query).toString()}
        >
          View all {list.data.total} in Receipt
        </WorkspaceLink>
      }
    >
      <Grid
        label="Receipts pending accounting"
        rows={list.data.items.slice(0, 5)}
        rowId={(row) => row.id}
        columns={[
          {
            key: 'number',
            label: 'Receipt no.',
            render: (row) => (
              <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
                {row.documentNumber}
              </WorkspaceLink>
            ),
          },
          { key: 'date', label: 'Entry date', render: (row) => accountingDay(row.accountingDate) },
          { key: 'customer', label: 'Agent / customer', render: (row) => row.customer },
          {
            key: 'selling',
            label: 'Sale amount',
            amount: true,
            render: (row) => row.currency + ' ' + exact(row.selling),
          },
        ]}
      />
      <p className="panel-body muted">
        These receipts enter posted balances after finance posts them.
      </p>
    </Panel>
  );
}
