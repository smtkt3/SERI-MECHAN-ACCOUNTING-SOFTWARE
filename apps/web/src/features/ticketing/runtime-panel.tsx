'use client';
import { edition } from '@/shared/edition';

import type { CalendarList, RuntimeDiagnostics } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Activity, RefreshCw } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { eventTime, localDay } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import './runtime-panel.css';

const fmt = (ms: number | null) => (ms === null ? 'No sample' : String(ms) + ' ms');
const refresh = () => 60_000;
const reminderDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: edition.timezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function RuntimePanel({ base, sabre }: { base: string; sabre: string }) {
  const { caps, timezone } = useCompany();
  const permitted =
    caps.permissions.includes('security.audit.read') &&
    caps.permissions.includes('travel.ticketing.read') &&
    caps.permissions.includes('travel.ticketing.cost') &&
    caps.permissions.includes('travel.ticketing.draft') &&
    caps.activeScope.scopeLevel === 'company';
  const report = useCompanyQuery<RuntimeDiagnostics>(
    'operations/diagnostics',
    {},
    permitted,
    refresh,
  );
  const day = localDay(edition.timezone);
  const since = new Date(day + 'T00:00:00Z');
  since.setUTCDate(since.getUTCDate() - 7);
  const through = new Date(day + 'T00:00:00Z');
  through.setUTCDate(through.getUTCDate() + 7);
  const from = since.toISOString().slice(0, 10);
  const calendarEnabled = permitted && caps.permissions.includes('platform.company.read');
  const calendar = useCompanyQuery<CalendarList>(
    'operations/calendar',
    { from, to: through.toISOString().slice(0, 10) },
    calendarEnabled,
    refresh,
  );
  if (!permitted) return null;
  const d = report.data;
  if (report.error) return <Failure error={report.error} retry={() => void report.refetch()} />;
  if (!d) return <Notice title="Checking services" />;
  const reminders = calendar.data?.items.filter(
    (e) => e.remind && e.state === 'open' && !e.bill?.settled,
  );
  const attention = reminders?.reduce((total, entry) => {
    const slots =
      entry.reminders ??
      (entry.reminderAt ? [{ status: entry.delivery, scheduledAt: entry.reminderAt }] : []);
    return (
      total +
      slots.filter(({ scheduledAt, status }) => {
        const scheduledDay = reminderDay.format(Date.parse(scheduledAt));
        return (
          scheduledDay >= from &&
          scheduledDay <= day &&
          (status === 'missed' || status === 'failed')
        );
      }).length
    );
  }, 0);
  const sample = d.journalSample;
  const backedUp = d.capacity === 'waiting';
  const lastPollFailed = Boolean(
    d.lastReminderFailure && (!d.lastReminderPoll || d.lastReminderFailure > d.lastReminderPoll),
  );
  const lastPoll = lastPollFailed ? d.lastReminderFailure : d.lastReminderPoll;
  const outsideWindow =
    lastPoll && Date.parse(d.asOf) - Date.parse(lastPoll) > d.windowMinutes * 60_000;
  const at = (time: string) => eventTime(time, timezone);
  const problems = d.recentErrors;
  const results = (events: RuntimeDiagnostics['recentErrors']) => (
    <div className="table-region">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Operation</th>
            <th>HTTP</th>
            <th className="amount">Duration</th>
            <th>Support ID</th>
          </tr>
        </thead>
        <tbody>
          {events.map((item, index) => (
            <tr key={index}>
              <td>{at(item.at)}</td>
              <td className="mono">{item.operation}</td>
              <td>{item.status}</td>
              <td className="amount">{fmt(item.ms)}</td>
              <td className="mono">{item.correlationId ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <Panel
      title="System health"
      icon={<Activity size={16} aria-hidden="true" />}
      aside={
        <Button
          variant="outline"
          type="button"
          disabled={report.isFetching || calendar.isFetching}
          onClick={() => {
            void report.refetch();
            if (calendarEnabled) void calendar.refetch();
          }}
        >
          <RefreshCw size={14} aria-hidden="true" /> Refresh status
        </Button>
      }
    >
      <div className="panel-body runtime-hub">
        <div className="muted">
          Updated {at(d.asOf)} · This company · Last {d.windowMinutes} minutes · Up to{' '}
          {d.sampleLimit} samples per service on this API process
        </div>
        <dl>
          <div data-alert={!d.ready}>
            <dt>API</dt>
            <dd>{d.ready ? 'Ready' : 'Needs attention'}</dd>
            <small>
              {d.requests.count} requests · {d.requests.failed} errors
            </small>
          </div>
          <div data-alert={d.database !== 'up' || backedUp}>
            <dt>PostgreSQL</dt>
            <dd>{d.database === 'up' ? 'Connected' : d.database}</dd>
            <small>
              Probe {fmt(d.databaseProbeMs)} · Pool {d.capacity}
            </small>
          </div>
          <div>
            <dt>API response · 95th percentile</dt>
            <dd>{fmt(d.requests.p95Ms)}</dd>
            <small>
              {d.requests.slow} took {d.slowMs} ms or longer
            </small>
          </div>
          <div>
            <dt>DB transaction · 95th percentile</dt>
            <dd>{fmt(d.transactions.p95Ms)}</dd>
            <small>
              {d.transactions.count} transactions · {d.transactions.failed} unsuccessful
            </small>
          </div>
          {sample && (
            <div data-alert={sample.inconsistent > 0}>
              <dt>Journal balance check</dt>
              <dd>{sample.checked ? String(sample.inconsistent) + ' flagged' : 'No journals'}</dd>
              <small>{sample.checked} checked · Latest 50 by accounting date</small>
            </div>
          )}
          <div data-alert={lastPollFailed || Boolean(outsideWindow)}>
            <dt>Reminder worker</dt>
            <dd>
              {lastPollFailed
                ? 'Last poll failed'
                : outsideWindow
                  ? 'No recent poll'
                  : lastPoll
                    ? 'Last successful poll'
                    : 'No poll observed'}
            </dd>
            <small>{lastPoll ? at(lastPoll) : 'Waiting for a worker request'}</small>
          </div>
          {calendarEnabled && (
            <div data-alert={!!attention || !!calendar.error}>
              <dt>Email reminders</dt>
              <dd>
                {attention === undefined
                  ? calendar.error
                    ? 'Unavailable'
                    : 'Loading…'
                  : String(attention) + ' missed or failed'}
              </dd>
              <small>
                <WorkspaceLink className="text-link" href={base + '/calendar'}>
                  Calendar
                </WorkspaceLink>{' '}
                · Reminders scheduled in the last 7 days
                {calendar.data?.hasMore ? ' · Partial results' : ''}
              </small>
            </div>
          )}
          <div>
            <dt>Sabre</dt>
            <dd>{sabre}</dd>
            <small>Delivery and import details below</small>
          </div>
        </dl>
        <details open={problems.length > 0}>
          <summary>Recent request errors · {problems.length}</summary>
          {problems.length ? results(problems) : <p>No HTTP errors in this sample.</p>}
        </details>
        <details>
          <summary>Slowest requests · {d.slowest.length}</summary>
          {d.slowest.length ? results(d.slowest) : <p>No requests recorded in this sample.</p>}
        </details>
        <small className="muted">
          Redis {d.redis} · Telemetry {d.telemetry} · Refreshes every minute
        </small>
      </div>
    </Panel>
  );
}
