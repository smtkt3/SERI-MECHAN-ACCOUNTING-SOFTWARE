'use client';

import { TransactionBadge } from '@/shared/transaction-badge';
import type { TicketSaleRegister } from '@erp/contracts';
import { ArrowRight, ReceiptText } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { accountingDay, exact } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';
import { ticketPath } from './ticketing-data';
import { collectionStatus } from './dashboard-layout';
import styles from './business-dashboard.module.css';

export function RecentSales({ base }: { base: string }) {
  const { caps } = useCompany();
  const all = ['travel.ticketing.supervise_sales', 'travel.ticketing.approve'].some((code) =>
    caps.permissions.includes(code),
  );
  const recent = useCompanyQuery<TicketSaleRegister>(
    ticketPath + '/sales-register',
    {},
    true,
    undefined,
    { pageSize: '25', sort: 'newest', status: 'posted', ...(!all && { preparer: 'me' }) },
    () => 10_000,
  );
  return (
    <Panel
      title={all ? 'Latest posted receipts' : 'My latest posted receipts'}
      icon={<ReceiptText size={16} aria-hidden="true" />}
      aside={
        <WorkspaceLink className="text-link" href={base + '/ticketing'}>
          All receipts <ArrowRight size={14} aria-hidden="true" />
        </WorkspaceLink>
      }
    >
      {recent.error ? (
        <Failure error={recent.error} retry={() => void recent.refetch()} />
      ) : !recent.data ? (
        <Notice title="Loading receipts" />
      ) : !recent.data.items.length ? (
        <p className="muted">Posted ticket receipts will appear here.</p>
      ) : (
        <div className="table-region" role="region" tabIndex={0} aria-label="Recent posted sales">
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Receipt</th>
                <th>Entry date</th>
                <th>Agent / customer</th>
                <th>Sector</th>
                <th className="amount">Selling</th>
                <th className="amount">Collected</th>
                <th className="amount">Balance</th>
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {recent.data.items.slice(0, 5).map((sale) => (
                <tr key={sale.id}>
                  <td>
                    <TransactionBadge kind="sale" />
                  </td>
                  <td>
                    <WorkspaceLink className="text-link mono" href={base + '/ticketing/' + sale.id}>
                      {sale.documentNumber ?? 'View receipt'}
                    </WorkspaceLink>
                  </td>
                  <td>{accountingDay(sale.accountingDate)}</td>
                  <td>{sale.customer}</td>
                  <td>{sale.sector}</td>
                  {[sale.selling, sale.collected, sale.outstanding].map((value, column) => (
                    <td key={column} className="amount">
                      {value === null ? '—' : sale.currency + ' ' + exact(value)}
                    </td>
                  ))}
                  <td>
                    <span className={styles.payment} data-status={collectionStatus(sale)}>
                      {collectionStatus(sale)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
