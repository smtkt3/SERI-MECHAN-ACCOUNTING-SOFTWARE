'use client';

import { allowsSection, type ReceiptLossReport } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { TrendingDown } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import type { Capabilities } from '@/entities/workspace';
import { useInboxSound } from '@/shared/use-sounds';
import WorkspaceLink from '@/shared/workspace-link';

export const receiptLossPath = 'travel/ticketing/receipt-losses';
const reportLink = '/ticket-dashboard?view=losses';

export function canCheckLosses(caps: Capabilities, branch?: string) {
  const access = caps.sectionAccess;
  return (
    !branch &&
    !caps.branchView?.id &&
    caps.branchView?.companyWide !== false &&
    ['travel.reporting.read', 'travel.ticketing.read', 'travel.ticketing.cost'].every((p) =>
      caps.permissions.includes(p),
    ) &&
    allowsSection(access, '/ticket-dashboard') &&
    (!access ||
      (access.scope === 'company' &&
        access.privateFields.includes('cost') &&
        access.privateFields.includes('margin') &&
        access.privateFields.includes('profit')))
  );
}

export function useReceiptLossInbox(poll = false) {
  const { caps, scope } = useCompany();
  const enabled = canCheckLosses(caps, scope.viewBranch);
  const query = useCompanyQuery<ReceiptLossReport>(
    receiptLossPath,
    {},
    enabled,
    poll ? (result) => (result?.eligible === false ? false : 30_000) : undefined,
    undefined,
    () => 10_000,
  );
  return { enabled, query, owner: enabled && query.data?.eligible === true };
}

export function lossHref(base: string, day?: string | null) {
  return base + reportLink + (day ? '&from=' + day.slice(0, 8) + '01&to=' + day : '');
}

export function ReceiptLossBell({ base }: { base: string }) {
  const { owner, query } = useReceiptLossInbox(true);
  const unread = owner ? query.data?.unread : undefined;
  useInboxSound(unread);
  if (!unread) return null;
  const label = 'Loss Sales Report · ' + String(unread) + ' unread';
  return (
    <Button asChild variant="outline">
      <WorkspaceLink
        className="exception-bell"
        href={lossHref(base, query.data?.newestDay)}
        aria-label={label}
        title={label}
      >
        <TrendingDown size={17} aria-hidden="true" />
        <b aria-hidden="true">{unread > 99 ? '99+' : unread}</b>
      </WorkspaceLink>
    </Button>
  );
}

export function ReceiptLossLink({ base }: { base: string }) {
  const { owner } = useReceiptLossInbox();
  return owner ? (
    <Button asChild variant="outline">
      <WorkspaceLink href={lossHref(base)}>
        <TrendingDown size={16} aria-hidden="true" /> Loss Sales Report
      </WorkspaceLink>
    </Button>
  ) : null;
}
