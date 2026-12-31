import { useState } from 'react';
import dynamic from 'next/dynamic';
import type { TicketDashboard } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  Landmark,
  Wallet,
  Scale,
  Layers3,
} from 'lucide-react';
import WorkspaceLink from '@/shared/workspace-link';
import { useCompany } from '@/entities/company-session';
import { exact } from '@/shared/format';
import { dashboardAmount } from './dashboard-layout';
import styles from './business-dashboard.module.css';

const CashBreakdown = dynamic(() => import('./cash-breakdown').then((m) => m.CashBreakdown), {
  loading: () => <span role="status">Opening account breakdown…</span>,
});

export function DashboardFinance({ data, base }: { data: TicketDashboard; base: string }) {
  const { company } = useCompany();
  const [after, showAfter] = useState(false);
  const [breakdown, showBreakdown] = useState(false);
  const canSee = data.cashBankBalance !== null;
  const net = after ? data.netAfterPayables : data.totalBalance;
  const dates =
    '?' + new URLSearchParams({ from: data.from, to: data.to, asOf: data.asOf }).toString();
  return (
    <>
      <div className={styles.funds}>
        {(['cash', 'bank'] as const).map((method) => {
          const rows = canSee ? data.cashAccounts.filter((row) => row.method === method) : [];
          const sum = rows.reduce(
            (partial, row) => partial.plus(dashboardAmount(row.balance)),
            dashboardAmount('0'),
          );
          const Icon = method === 'cash' ? Wallet : Landmark;
          return (
            <div key={method} className={styles.fund}>
              <span>
                <Icon size={16} aria-hidden="true" />
                {method === 'cash' ? 'Cash in hand' : 'Bank balance'}
              </span>
              <strong>{canSee ? exact(sum.toFixed()) : 'Restricted'}</strong>
              {canSee && (
                <details>
                  <summary>
                    {method === 'cash' ? 'Cash drawers & vaults' : 'Bank accounts'} · {rows.length}{' '}
                    <ChevronDown size={14} aria-hidden="true" />
                  </summary>
                  {rows.length === 0 && <small>No accounts</small>}
                  {rows.map((row) => (
                    <div className={styles.moneyRow} key={row.id}>
                      <span>
                        {row.code} · {row.name}
                      </span>
                      <b>{exact(row.balance)}</b>
                    </div>
                  ))}
                </details>
              )}
            </div>
          );
        })}
        <WorkspaceLink
          href={base + '/ticket-dashboard/receivables' + dates}
          className={styles.fund}
        >
          <span>
            <ArrowDownLeft size={16} aria-hidden="true" />
            Customer receivables
          </span>
          <strong data-testid="ticket-ar">{exact(data.customerReceivables)}</strong>
          <small>View customer balances →</small>
        </WorkspaceLink>
        <WorkspaceLink href={base + '/ticket-dashboard/payables' + dates} className={styles.fund}>
          <span>
            <ArrowUpRight size={16} aria-hidden="true" />
            Supplier payables
          </span>
          <strong data-testid="ticket-ap">{exact(data.outstandingPayables)}</strong>
          <small>View supplier balances →</small>
        </WorkspaceLink>
      </div>
      <div className={styles.net}>
        <div>
          <h3>
            <Scale size={17} aria-hidden="true" />
            {after ? 'Net After Payables' : 'Total Balance'}
          </h3>
          <span>Cash and bank + ticket receivables{after && ' − supplier payables'}</span>
        </div>
        <strong data-testid="ticket-total">
          {!data.configured
            ? 'Incomplete'
            : !canSee
              ? 'Restricted'
              : net === null
                ? 'Unavailable'
                : exact(net)}
        </strong>
        <div className={styles.switcher} role="group" aria-label="Balance view">
          <button
            type="button"
            aria-pressed={!after}
            onClick={() => {
              showAfter(false);
            }}
          >
            Before Payables
          </button>
          <button
            type="button"
            aria-pressed={after}
            onClick={() => {
              showAfter(true);
            }}
          >
            After Payables
          </button>
        </div>
      </div>
      <div className={styles.breakdown}>
        <span>
          Cash &amp; Bank Balance{' '}
          <b data-testid="ticket-cash">
            {data.cashBankBalance === null ? 'Restricted' : exact(data.cashBankBalance)}
          </b>
        </span>
        {canSee && data.configured && !after && data.netAfterPayables !== null && (
          <span>
            Net after payables <b>{exact(data.netAfterPayables)}</b>
          </span>
        )}
        {canSee && (
          <Button
            variant="outline"
            aria-expanded={breakdown}
            onClick={() => {
              showBreakdown(!breakdown);
            }}
          >
            <Layers3 size={15} aria-hidden="true" />
            {breakdown ? 'Hide account breakdown' : 'View account breakdown'}
          </Button>
        )}
      </div>
      {canSee && breakdown && (
        <CashBreakdown
          key={data.version + data.from + data.asOf}
          data={data}
          company={company.legalName}
          base={base}
        />
      )}
    </>
  );
}
