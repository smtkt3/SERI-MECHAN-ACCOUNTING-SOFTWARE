'use client';

import { useInboxSound } from '@/shared/use-sounds';
import type { ApprovalMode, PaymentApprovalTask, PostingNotice } from '@erp/contracts';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';

export const paymentApprovalsPath = 'accounting/payment-approvals';

export function useApprovalInbox(enabled = true) {
  const { caps } = useCompany();
  return useCompanyQuery<{
    active: boolean;
    mode?: ApprovalMode;
    isOwner?: boolean;
    directAlerts?: PaymentApprovalTask[];
    postingAlerts?: PostingNotice[];
    alertCount?: number;
    approvedToday?: number;
    rejectedToday?: number;
    items: PaymentApprovalTask[];
  }>(
    paymentApprovalsPath,
    {},
    enabled && caps.permissions.includes('accounting.ledger.read'),
    () => 30_000,
  );
}

export function ApprovalNotifications({ base }: { base: string }) {
  const inbox = useApprovalInbox();
  const alerts = inbox.data?.alertCount ?? 0;
  useInboxSound(
    inbox.error || !inbox.data
      ? undefined
      : inbox.data.items.filter((item) => item.needsDecision).length + alerts,
  );
  if (!inbox.data?.active && !inbox.data?.items.length && !inbox.data?.alertCount) return null;
  const count = inbox.data.items.filter((item) => item.needsDecision).length;
  const label =
    (count ? 'Approval notifications · ' + String(count) + ' waiting' : 'Approval notifications') +
    (alerts
      ? ' · ' +
        String(alerts) +
        (inbox.data.postingAlerts ? ' unread staff postings' : ' direct postings today')
      : '');
  return (
    <Button asChild variant="outline">
      <WorkspaceLink
        className="exception-bell"
        href={base + '/approvals'}
        aria-label={label}
        title={label}
      >
        <ClipboardCheck size={17} aria-hidden="true" />
        {count + alerts > 0 && <b aria-hidden="true">{count + alerts}</b>}
      </WorkspaceLink>
    </Button>
  );
}
