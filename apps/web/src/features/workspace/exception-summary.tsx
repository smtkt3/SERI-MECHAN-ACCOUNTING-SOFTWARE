'use client';
import { edition } from '@/shared/edition';

import { AlertCircle, CheckCheck, Inbox, UserRound } from 'lucide-react';
import type { ExceptionSummary } from '@erp/contracts';
import { Notice } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import './exception-inbox.css';

const metrics = [
  {
    key: 'critical',
    title: 'Urgent',
    icon: AlertCircle,
    params: { view: 'all', severity: 'critical', openOnly: 'true' },
  },
  { key: 'open', title: 'Needs attention', icon: Inbox, params: { view: 'all', openOnly: 'true' } },
  { key: 'assignedToMe', title: 'Assigned to me', icon: UserRound, params: { view: 'my' } },
  {
    key: 'resolvedToday',
    title: 'Resolved today',
    icon: CheckCheck,
    params: { view: 'resolved', disposition: 'verified', closedToday: 'true' },
  },
] as const;

export function ExceptionSummaryCards({
  summary,
  base,
  select,
}: {
  summary: ExceptionSummary;
  base: string;
  select?: (criteria: URLSearchParams) => void;
}) {
  return (
    <div className="exception-metrics" role="group" aria-label="Exception summary">
      {metrics.map(({ key, title, icon: Icon, params }) => {
        const criteria = new URLSearchParams(params);
        const content = (
          <>
            <span className={'exception-metric-icon' + (key === 'critical' ? ' is-critical' : '')}>
              <Icon size={17} aria-hidden="true" />
            </span>
            <div>
              <span className="exception-metric-count">
                {summary[key].toLocaleString(edition.locale)}
              </span>
              <span className="muted">{title}</span>
            </div>
          </>
        );
        return select ? (
          <button
            key={key}
            className="exception-metric"
            data-metric={key}
            type="button"
            onClick={() => {
              select(criteria);
            }}
          >
            {content}
          </button>
        ) : (
          <WorkspaceLink
            key={key}
            className="exception-metric"
            href={base + '/exceptions?' + criteria.toString()}
          >
            {content}
          </WorkspaceLink>
        );
      })}
    </div>
  );
}

export function ExceptionCoverageNotice({ summary }: { summary: ExceptionSummary }) {
  const incomplete =
    summary.detectors.length === 0 || summary.detectors.some(({ state }) => state !== 'current');
  return incomplete ? (
    <Notice title="Source coverage is limited" tone="warning">
      Counts include currently recorded cases you can access. See source checks in the Action
      Centre.
    </Notice>
  ) : (
    <p className="muted">Counts include currently recorded cases you can access.</p>
  );
}
