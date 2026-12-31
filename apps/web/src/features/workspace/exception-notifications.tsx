'use client';
import { useEffect, useState } from 'react';
import { useInboxSound } from '@/shared/use-sounds';
import type { ExceptionSummary } from '@erp/contracts';
import { Bell } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { exceptionPath } from './exception-shared';

export function ExceptionNotifications({
  base,
  enabled = true,
}: {
  base: string;
  enabled?: boolean;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(
      () => {
        setReady(true);
      },
      1200 + Math.random() * 3300,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [enabled]);
  const summary = useCompanyQuery<ExceptionSummary>(
    exceptionPath + '/summary',
    {},
    enabled && ready,
    () => 60000 + Math.floor(Math.random() * 6000),
    undefined,
    () => 15000,
  );
  const open = summary.error ? undefined : summary.data?.open;
  useInboxSound(open);
  const label = open === undefined ? 'Action Centre' : 'Action Centre · ' + String(open) + ' open';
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
