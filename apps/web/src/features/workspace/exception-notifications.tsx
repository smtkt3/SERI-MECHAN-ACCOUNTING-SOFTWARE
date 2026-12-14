'use client';
import type { ExceptionSummary } from '@erp/contracts';
import { Bell } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { exceptionPath } from './exception-shared';

export function ExceptionNotifications({ base }: { base: string }) {
  const summary = useCompanyQuery<ExceptionSummary>(
    exceptionPath + '/summary',
    {},
    true,
    () => 60000,
  );
  const open = summary.error ? undefined : summary.data?.open;
  const label =
    open === undefined
      ? 'Exception notifications'
      : 'Exception notifications · ' + String(open) + ' open';
  return (
    <Button asChild variant="outline">
      <WorkspaceLink
        className="exception-bell"
        aria-label={label}
        title={label}
        href={base + '/exceptions?view=all&openOnly=true'}
      >
        <Bell size={17} aria-hidden="true" />
        {open !== undefined && open > 0 && <b aria-hidden="true">{open > 99 ? '99+' : open}</b>}
      </WorkspaceLink>
    </Button>
  );
}
