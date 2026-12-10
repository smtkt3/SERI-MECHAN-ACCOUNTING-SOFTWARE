import type { AccountGroupBalance } from '@erp/contracts';
import { exact } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Panel } from '@/shared/ui';

export function AccountGroupReport({ rows }: { rows?: readonly AccountGroupBalance[] }) {
  if (!rows?.length) return null;

  return (
    <Panel title="Reporting Category breakdown">
      <p className="ticket-inset muted">Uses current reporting category assignments.</p>
      <Grid
        label="Reporting Category balances"
        rows={rows}
        rowId={(row) => row.subgroupId}
        columns={[
          {
            key: 'type',
            label: 'Group type',
            render: (row) =>
              row.classification.charAt(0).toUpperCase() + row.classification.slice(1),
          },
          { key: 'subgroup', label: 'Reporting Category', render: (row) => row.subgroup },
          { key: 'deb', label: 'Period debit', amount: true, render: (row) => exact(row.debit) },
          { key: 'cre', label: 'Period credit', amount: true, render: (row) => exact(row.credit) },
          {
            key: 'net',
            label: 'Net balance (Dr − Cr)',
            amount: true,
            render: (row) => exact(row.closing),
          },
        ]}
      />
    </Panel>
  );
}
