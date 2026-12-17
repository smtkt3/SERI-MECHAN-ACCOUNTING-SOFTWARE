'use client';

import type { PaymentApprovalTask } from '@erp/contracts';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';

export const paymentApprovalsPath = 'accounting/payment-approvals';

export function useApprovalInbox(enabled = true) {
  const { caps } = useCompany();
  return useCompanyQuery<{ active: boolean; items: PaymentApprovalTask[] }>(
    paymentApprovalsPath,
    {},
    enabled && caps.permissions.includes('accounting.ledger.read'),
    () => 30_000,
  );
}

export function ApprovalNotifications({ base }: { base: string }) {
  const inbox = useApprovalInbox();
  if (!inbox.data?.active && !inbox.data?.items.length) return null;
  const count = inbox.data.items.filter((item) => item.needsDecision).length;
  const label = count
    ? 'Approval notifications · ' + String(count) + ' waiting'
    : 'Approval notifications';
  return (
    <Button asChild variant="outline">
      <WorkspaceLink
        className="exception-bell"
        href={base + '/approvals'}
        aria-label={label}
        title={label}
      >
        <ClipboardCheck size={17} aria-hidden="true" />
        {count > 0 && <b aria-hidden="true">{count}</b>}
      </WorkspaceLink>
    </Button>
  );
}
