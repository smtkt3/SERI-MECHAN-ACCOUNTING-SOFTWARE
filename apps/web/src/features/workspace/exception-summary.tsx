'use client';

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
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Notice, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { exceptionPath, exceptionPermission, exceptionRefreshInterval } from './exception-shared';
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
  dashboard = false,
  select,
}: {
  summary: ExceptionSummary;
  base: string;
  dashboard?: boolean;
  select?: (criteria: URLSearchParams) => void;
}) {
  const shown = dashboard ? metrics.filter((metric) => metric.key !== 'open') : metrics;
  return (
    <div className="exception-metrics" role="group" aria-label="Exception summary">
      {shown.map(({ key, title, icon: Icon, params }) => {
        const criteria = new URLSearchParams(params);
        const content = (
          <>
            <span className={'exception-metric-icon' + (key === 'critical' ? ' is-critical' : '')}>
              <Icon size={17} aria-hidden="true" />
            </span>
            <div>
              <span className="exception-metric-count">{summary[key].toLocaleString('en-MY')}</span>
              <span className="muted">
                {dashboard && key === 'assignedToMe' ? 'My open tasks' : title}
              </span>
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

export function ExceptionDashboardSummary({ base }: { base: string }) {
  const { caps } = useCompany();
  const authorized = caps.permissions.includes(exceptionPermission);
  const summary = useCompanyQuery<ExceptionSummary>(
    exceptionPath + '/summary',
    {},
    authorized,
    () => exceptionRefreshInterval,
  );
  if (!authorized) return null;
  return (
    <Panel
      title="Exception Inbox"
      aside={
        <WorkspaceLink className="text-link" href={base + '/exceptions'}>
          View inbox
        </WorkspaceLink>
      }
    >
      {summary.error ? (
        <div className="panel-body">
          <Notice title="Exception counts unavailable" tone="warning" />
        </div>
      ) : summary.data ? (
        <>
          <div className="panel-body exception-coverage-notice">
            <ExceptionCoverageNotice summary={summary.data} />
          </div>
          <ExceptionSummaryCards base={base} summary={summary.data} dashboard />
        </>
      ) : (
        <p className="panel-body muted" role="status">
          Loading exception counts…
        </p>
      )}
    </Panel>
  );
}
