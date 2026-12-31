import { useState } from 'react';
import { allowsSection, type PaymentApprovalTask, type TicketDashboard } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Banknote,
  CalendarRange,
  ChartNoAxesCombined,
  CircleAlert,
  ClipboardCheck,
  Clock3,
  HandCoins,
  ReceiptText,
  Ticket,
  Users,
  WalletCards,
} from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { companyReadKey } from '@/entities/company-queries';
import { paymentApprovalsPath } from '@/features/finance-review/approval-notifications';
import { accountingDay, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { Notice } from '@/shared/ui';
import { movement, overdue, precedingDates } from './dashboard-layout';
import { ticketPath } from './ticketing-data';
import { edition } from '@/shared/edition';
import styles from './business-dashboard.module.css';

export function useDashboardAccess() {
  const { caps } = useCompany();
  const permitted = (path: string, ...permissions: string[]) =>
    allowsSection(caps.sectionAccess, path) &&
    permissions.every((code) => caps.permissions.includes(code));
  const receipts = permitted('/ticketing', 'travel.ticketing.read');
  return {
    receipts,
    create:
      receipts &&
      permitted('/ticketing', 'travel.ticketing.cost', 'travel.ticketing.draft') &&
      allowsSection(caps.sectionAccess, '/ticketing', 'create'),
    refunds: permitted('/ticketing/refund', 'travel.ticketing.read', 'travel.ticketing.cost'),
    vouchers: permitted('/payment-vouchers', 'accounting.ledger.read'),
    payments: permitted(
      '/ticketing/new-receipt',
      'travel.ticketing.read',
      'travel.ticketing.collect',
    ),
    approvals: permitted('/approvals', 'accounting.ledger.read', 'accounting.journal.approve'),
  };
}

export function QuickActions({ base }: { base: string }) {
  const access = useDashboardAccess();
  const items = [
    [access.receipts, '/ticketing', 'Receipt history', ReceiptText],
    [access.payments, '/ticketing/receipt-vouchers', 'Receive Vouchers', HandCoins],
    [access.vouchers, '/payment-vouchers', 'Payment Vouchers', Banknote],
    [access.refunds, '/ticketing/refund', 'Refunds', WalletCards],
    [access.approvals, '/approvals', 'Review approvals', ClipboardCheck],
  ] as const;
  return (
    <nav className={styles.shortcuts} aria-label="Quick actions">
      {items.map(
        ([allowed, path, label, Icon]) =>
          allowed && (
            <WorkspaceLink href={base + path} key={path}>
              <Icon size={16} aria-hidden="true" />
              {label}
              <ArrowUpRight size={14} aria-hidden="true" />
            </WorkspaceLink>
          ),
      )}
    </nav>
  );
}

// Observe the existing navigation bell. No additional polling or finance reads.
function ApprovalAlert({ base }: { base: string }) {
  const workspace = useCompany();
  const inbox = useQuery<{ items: PaymentApprovalTask[] }>({
    queryKey: companyReadKey(
      workspace,
      paymentApprovalsPath,
      {},
      true,
      undefined,
      workspace.entitlement,
    ),
    enabled: false,
  });
  const pending = inbox.error ? 0 : inbox.data?.items.filter((task) => task.needsDecision).length;
  return pending ? (
    <WorkspaceLink href={base + '/approvals'}>
      <ClipboardCheck size={15} aria-hidden="true" />
      {pending} payment {pending === 1 ? 'approval' : 'approvals'} waiting
    </WorkspaceLink>
  ) : null;
}

export function Attention({
  base,
  data,
  review,
}: {
  base: string;
  data: TicketDashboard;
  review: () => void;
}) {
  const { approvals } = useDashboardAccess();
  const amounts = overdue(data.debtCoverage.receivable);
  const sides = Object.values(data.debtCoverage);
  const missing = data.debtAccounts === null;
  const conflict = sides.some((s) => s.numerical === 'classification_conflict');
  const diff = sides.some((s) => s.numerical === 'difference');
  const restricted = sides.some((s) => s.numerical === 'unavailable');
  const dates = new URLSearchParams({ from: data.from, to: data.to, asOf: data.asOf }).toString();
  return (
    <div className={styles.attention}>
      {!data.configured && (
        <Notice title="Reporting configuration incomplete" tone="warning">
          {data.missing.join(', ')}
        </Notice>
      )}
      <div className={styles.alerts}>
        {amounts.gt('0') && (
          <WorkspaceLink href={base + '/ticket-dashboard/receivables?' + dates}>
            <Clock3 size={15} aria-hidden="true" />
            Overdue collections · {data.currency} {exact(amounts.toFixed())}
          </WorkspaceLink>
        )}
        {approvals && <ApprovalAlert base={base} />}
        {restricted && (
          <button type="button" onClick={review}>
            <CircleAlert size={15} aria-hidden="true" />
            {missing ? 'Ledger reconciliation restricted' : 'Ledger reconciliation unavailable'}
          </button>
        )}
        {conflict && (
          <button type="button" onClick={review}>
            <CircleAlert size={15} aria-hidden="true" />
            Control classification requires review
          </button>
        )}
        {diff && (
          <button data-risk="high" type="button" onClick={review}>
            <CircleAlert size={15} aria-hidden="true" />
            Control reconciliation difference
          </button>
        )}
      </div>
    </div>
  );
}

function figures(data: TicketDashboard) {
  return [
    String(data.sales.count),
    data.sales.amount,
    data.collections.amount,
    data.customerReceivables,
    data.outstandingPayables,
  ] as const;
}
export function Overview({
  base,
  data,
  openTickets,
}: {
  base: string;
  data: TicketDashboard;
  openTickets: () => void;
}) {
  const access = useDashboardAccess();
  const [compare, show] = useState(false);
  const prior = precedingDates(data);
  const previous = useCompanyQuery<TicketDashboard>(
    ticketPath + '/reports/dashboard',
    prior ?? {},
    Boolean(prior && compare),
    undefined,
    undefined,
    () => 10_000,
  );
  const result = compare && !previous.error && previous.data;
  const before =
    result &&
    result.companyId === data.companyId &&
    result.currency === data.currency &&
    result.from === prior?.from &&
    result.to === prior.to &&
    result.asOf === prior.asOf
      ? figures(result)
      : null;
  const current = figures(data);
  const dates = new URLSearchParams({ from: data.from, to: data.to, asOf: data.asOf }).toString();
  const activity = new URLSearchParams({
    from: data.from,
    to: data.to,
    status: 'posted',
  }).toString();
  const metrics = [
    ['Tickets issued', Ticket, null, 'ticket-count'],
    [
      'Ticket sales',
      ChartNoAxesCombined,
      access.receipts ? '/ticketing?' + activity : null,
      'ticket-selling',
    ],
    [
      'Payments received',
      HandCoins,
      access.payments ? '/ticketing/receipt-vouchers' : null,
      'ticket-collected',
    ],
    ['Receivables due', Users, '/ticket-dashboard/receivables?' + dates, null],
    ['Outstanding payables', WalletCards, '/ticket-dashboard/payables?' + dates, null],
  ] as const;
  return (
    <>
      <div className={styles.periodRow}>
        {prior && (
          <button
            type="button"
            aria-pressed={compare}
            onClick={() => {
              show(!compare);
            }}
          >
            <CalendarRange size={15} aria-hidden="true" />
            {compare ? 'Hide comparison' : 'Compare previous period'}
          </button>
        )}
      </div>
      {prior && compare && (
        <div className={styles.compare} role="status">
          {previous.isPending
            ? 'Loading previous period…'
            : !before
              ? 'Comparison unavailable'
              : 'Change from ' +
                accountingDay(prior.from) +
                ' – ' +
                accountingDay(prior.to) +
                ' · Balances compared with ' +
                accountingDay(prior.asOf)}
        </div>
      )}
      <div className={styles.metrics} role="group" aria-label="Ticket activity and balances">
        {metrics.map(([label, Icon, path, id], i) => {
          const value = current[i];
          if (value === undefined) return null;
          const old = before?.[i];
          const delta = old !== undefined ? movement(value, old) : null;
          const content = (
            <>
              <span className={styles.metricName}>
                <i>
                  <Icon size={17} aria-hidden="true" />
                </i>
                {label}
                {(path !== null || !i) && <ArrowUpRight size={14} aria-hidden="true" />}
              </span>
              <span className={styles.metricValue}>
                <strong data-testid={id ?? undefined}>
                  {i === 0 ? data.sales.count.toLocaleString(edition.locale) : exact(value)}
                </strong>
                {i > 0 && <small>{data.currency}</small>}
              </span>
              {delta && (
                <span className={styles.delta}>
                  {delta.sign
                    ? delta.sign + (i === 0 ? delta.value : exact(delta.value))
                    : 'No change'}
                </span>
              )}
              {!delta && i === 2 && (
                <small>
                  {data.collections.count} posted{' '}
                  {data.collections.count === 1 ? 'voucher' : 'vouchers'}
                </small>
              )}
              {!delta && i !== 2 && (
                <small>
                  {
                    [
                      'View daily summary',
                      'Before refunds',
                      '',
                      'Overdue ' + exact(overdue(data.debtCoverage.receivable).toFixed()),
                      'Overdue ' + exact(overdue(data.debtCoverage.payable).toFixed()),
                    ][i]
                  }
                </small>
              )}
            </>
          );
          if (!i)
            return (
              <button type="button" key={label} aria-haspopup="dialog" onClick={openTickets}>
                {content}
              </button>
            );
          return path ? (
            <WorkspaceLink key={label} href={base + path}>
              {content}
            </WorkspaceLink>
          ) : (
            <div key={label}>{content}</div>
          );
        })}
      </div>
    </>
  );
}
