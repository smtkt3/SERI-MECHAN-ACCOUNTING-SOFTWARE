'use client';
import { edition } from '@/shared/edition';

import {
  AlertCircle,
  AlarmClock,
  CheckCheck,
  ClipboardCheck,
  Inbox,
  ShieldAlert,
  UserRound,
  XCircle,
} from 'lucide-react';
import type { ExceptionSummary } from '@erp/contracts';
import { Notice } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import './exception-inbox.css';

const metrics = [
  { key: 'open', title: 'Open exceptions', icon: Inbox, params: { view: 'all', openOnly: 'true' } },
  {
    key: 'critical',
    title: 'Critical exceptions',
    icon: AlertCircle,
    params: { view: 'all', severity: 'critical', openOnly: 'true' },
  },
  { key: 'assignedToMe', title: 'Assigned to me', icon: UserRound, params: { view: 'my' } },
  {
    key: 'overdue',
    title: 'Overdue tasks',
    icon: AlarmClock,
    params: { view: 'all', overdue: 'true' },
  },
  {
    key: 'awaitingVerification',
    title: 'Awaiting verification',
    icon: ClipboardCheck,
    params: { view: 'verification' },
  },
  {
    key: 'resolvedToday',
    title: 'Verified closures today',
    icon: CheckCheck,
    params: { view: 'resolved', disposition: 'verified', closedToday: 'true' },
  },
  {
    key: 'acceptedRiskToday',
    title: 'Accepted risks today',
    icon: ShieldAlert,
    params: { view: 'resolved', disposition: 'accepted_risk', closedToday: 'true' },
  },
  {
    key: 'cancelledToday',
    title: 'Cancelled cases today',
    icon: XCircle,
    params: { view: 'resolved', disposition: 'cancelled', closedToday: 'true' },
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
      Counts include currently recorded cases you can access. See Detector coverage in the Inbox.
    </Notice>
  ) : (
    <p className="muted">Counts include currently recorded cases you can access.</p>
  );
}
