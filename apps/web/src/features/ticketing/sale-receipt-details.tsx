import {
  BookOpen,
  CalendarDays,
  CircleCheck,
  Clock3,
  Coins,
  CreditCard,
  ExternalLink,
  ReceiptText,
  Truck,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { TicketDetail } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

function Detail({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="receipt-info">
      <Icon size={17} aria-hidden="true" />
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function SaleReceiptPostingDetails({
  base,
  detail,
  selling,
}: {
  base: string;
  detail: TicketDetail;
  selling: string;
}) {
  const { caps, profile, timezone } = useCompany();
  const { document: doc, draft, saleItem } = detail;
  const customerPhone = draft.kind === 'sale' ? draft.customerPhone : null;
  const date = doc.accountingDate;
  const statementDates = new URLSearchParams({
    from: date.slice(0, 4) + '-01-01',
    to: date,
    asOf: date,
  });
  const paymentStatus =
    doc.status !== 'posted'
      ? 'Awaiting finalisation'
      : saleItem && !/[1-9]/.test(saleItem.remaining)
        ? 'Settled'
        : saleItem?.remaining === doc.amount
          ? 'Outstanding'
          : 'Partially paid';
  return (
    <div className="receipt-posting-panel">
      <Panel
        title="Document and Posting Details"
        icon={<ReceiptText size={20} aria-hidden="true" />}
      >
        <div className="receipt-posting">
          <div className="receipt-posting-details">
            <dl>
              <Detail icon={UserRound} label="Billed customer">
                {doc.customer}
                {draft.kind === 'sale' && draft.bookingType && (
                  <span>
                    {draft.bookingType === 'GROUP' ? (draft.groupName ?? 'Group') : 'FIT'}
                  </span>
                )}
                {draft.kind === 'sale' && draft.secondaryPhone && (
                  <span className="receipt-customer-phone">{draft.secondaryPhone}</span>
                )}
                {customerPhone && <span className="receipt-customer-phone">{customerPhone}</span>}
              </Detail>
              <Detail icon={CalendarDays} label="Accounting date">
                {accountingDay(date)}
              </Detail>
              <Detail icon={Clock3} label="Entered">
                {eventTime(doc.createdAt, timezone)}
              </Detail>
            </dl>
            <dl>
              <Detail icon={BookOpen} label="Journal">
                {doc.journalId && caps.permissions.includes('accounting.ledger.read') ? (
                  <WorkspaceLink className="text-link" href={base + '/posted/' + doc.journalId}>
                    Posted journal
                  </WorkspaceLink>
                ) : (
                  '—'
                )}
              </Detail>
              <Detail icon={UsersRound} label="Preparer">
                {profile.id === doc.preparedBy ? profile.displayName : doc.preparedBy}
              </Detail>
              <Detail icon={CircleCheck} label="Independent approver">
                {doc.approvedBy ?? '—'}
              </Detail>
              <Detail icon={UserRound} label="Nominated executor">
                {doc.executorId ?? '—'}
              </Detail>
            </dl>
          </div>
          <div className="receipt-posting-finances">
            <dl className="receipt-posting-amounts">
              <Detail icon={Coins} label={'Selling amount (' + doc.currency + ')'}>
                <span className="receipt-selling-amount">{exact(doc.amount ?? selling)}</span>
              </Detail>
              {saleItem && (
                <Detail icon={Coins} label={'Remaining customer balance · ' + doc.currency}>
                  <span data-testid="sale-balance">{exact(saleItem.remaining)}</span>
                </Detail>
              )}
              {doc.supplierAmount && (
                <Detail icon={Truck} label={'Supplier amount · ' + doc.currency}>
                  {exact(doc.supplierAmount)}
                </Detail>
              )}
            </dl>
            <dl className="receipt-posting-status">
              <Detail icon={CreditCard} label="Customer payment">
                <span className="receipt-status-pill">{paymentStatus}</span>
              </Detail>
              <Detail icon={Truck} label="Supplier settlement">
                <span className="receipt-status-pill">
                  {doc.status === 'posted' ? 'Payable recorded' : 'Supplier credit pending'}
                </span>
              </Detail>
            </dl>
            {doc.customerId && caps.permissions.includes('travel.reporting.read') && (
              <WorkspaceLink
                className="receipt-statement-link text-link"
                href={
                  base + '/ticket-dashboard/' + doc.customerId + '?' + statementDates.toString()
                }
              >
                <ReceiptText size={16} aria-hidden="true" />
                Customer statement
                <ExternalLink size={14} aria-hidden="true" />
              </WorkspaceLink>
            )}
          </div>
        </div>
      </Panel>
    </div>
  );
}
