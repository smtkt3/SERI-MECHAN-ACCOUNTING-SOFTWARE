'use client';

import { DetectorCoverage } from './exception-inbox';
import {
  exceptionPolicyUpdateSchema,
  type ExceptionPolicy,
  type ActionRules,
  type ExceptionSummary,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { invalidateResources, refreshAuthorization } from '@/entities/company-queries';
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';
import { exceptionPath } from './exception-shared';

const path = exceptionPath + '/policy';

export function ExceptionPolicyPanel() {
  const { caps, timezone } = useCompany();
  const authorized = caps.permissions.includes('operations.exceptions.configure');
  const policy = useCompanyQuery<ExceptionPolicy>(path, {}, authorized);
  const summary = useCompanyQuery<ExceptionSummary>(exceptionPath + '/summary', {}, authorized);
  if (!authorized) return null;
  if (policy.error) return <Failure error={policy.error} />;
  if (!policy.data) return <Notice title="Loading exception policy" />;
  return (
    <div className="stack">
      <PolicyForm key={policy.data.version} policy={policy.data} />
      {summary.data && <DetectorCoverage summary={summary.data} timezone={timezone} />}{' '}
      {summary.error && <Failure error={summary.error} />}
    </div>
  );
}

function PolicyForm({ policy }: { policy: ExceptionPolicy }) {
  const workspace = useCompany();
  const verification = useCommandVerification();
  const { scope, generation } = workspace;
  const client = useQueryClient();
  const [followUp, setFollowUp] = useState(policy.followUpDays?.toString() ?? '');
  const [upcoming, setUpcoming] = useState(String(policy.upcomingDays));
  const [longRunning, setLongRunning] = useState(String(policy.longRunningDays));
  const [remindersEnabled, setReminders] = useState(policy.remindersEnabled);
  const [rules, configure] = useState<ActionRules>(
    policy.actionRules ?? { dailyEmail: false, hour: 9, escalateAfter: null, routes: [] },
  );
  const canAssign = workspace.caps.permissions.includes('operations.exceptions.assign');
  function route(
    category: ActionRules['routes'][number]['category'],
    patch: Partial<ActionRules['routes'][number]>,
  ) {
    const next = {
      category,
      staff: null,
      priority: null,
      ...rules.routes.find((r) => r.category === category),
      ...patch,
    };
    configure({
      ...rules,
      routes: rules.routes
        .filter((r) => r.category !== category)
        .concat(next.staff || next.priority ? [next] : []),
    });
  }
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      request.current?.abort();
    };
  }, []);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    setError(undefined);
    setMessage('');
    const parsed = exceptionPolicyUpdateSchema.safeParse({
      expectedVersion: policy.version,
      ...(policy.actionRules ? { actionRules: rules } : {}),
      followUpDays: followUp === '' ? null : Number(followUp),
      upcomingDays: Number(upcoming),
      longRunningDays: Number(longRunning),
      remindersEnabled,
    });
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? 'Check the reminder policy.');
      return;
    }
    if (!verification.authorize()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await erp(
        generation,
        path,
        scope,
        {},
        { method: 'PATCH', body: parsed.data, signal: controller.signal },
      );
      await invalidateResources(client, workspace, [exceptionPath]);
    } catch (issue) {
      if (!controller.signal.aborted) {
        if (verification.promptFor(issue)) return;
        setError(issue);
        if (issue instanceof ApiError && issue.status === 403) {
          await Promise.all([
            refreshAuthorization(client, workspace, scope),
            invalidateResources(client, workspace, [exceptionPath]),
          ]);
        }
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <form
      className="panel panel-body exception-action-form ac-policy"
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <h2>Follow-up rules</h2>
      <p className="muted">
        Set operational follow-up and internal reminder intervals. Source due dates follow the
        original records.
      </p>
      <label>
        Default follow-up days
        <input
          type="number"
          min={1}
          max={365}
          step={1}
          value={followUp}
          onChange={(event) => {
            setFollowUp(event.target.value);
          }}
        />
      </label>
      <label>
        Upcoming reminder days
        <input
          type="number"
          min={1}
          required
          step={1}
          value={upcoming}
          onChange={(event) => {
            setUpcoming(event.target.value);
          }}
        />
      </label>
      <label>
        Long-running reminder days
        <input
          type="number"
          min={1}
          required
          step={1}
          value={longRunning}
          onChange={(event) => {
            setLongRunning(event.target.value);
          }}
        />
      </label>
      <label className="actions exception-policy-check">
        <input
          type="checkbox"
          checked={remindersEnabled}
          onChange={(event) => {
            setReminders(event.target.checked);
          }}
        />
        Enable in-app reminders
      </label>
      {policy.actionRules && (
        <>
          <label>
            Escalate overdue cases to urgent after (days)
            <input
              type="number"
              min="1"
              max="365"
              placeholder="Off"
              value={rules.escalateAfter ?? ''}
              onChange={(e) => {
                configure({
                  ...rules,
                  escalateAfter: e.target.value ? Number(e.target.value) : null,
                });
              }}
            />
          </label>
          {canAssign && (
            <section>
              <h2>Priority and assignment</h2>
              <p className="muted">
                Priorities can only increase. Checks by authorised managers route unassigned cases
                to staff with access to the original record.
              </p>
              <div className="table-region">
                <table>
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Minimum priority</th>
                      <th>Assign to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ['ticketing', 'Tickets and refund drafts'],
                        ['receivables', 'Customer collections'],
                        ['payables', 'Supplier obligations'],
                        ['reconciliations', 'Reconciliation'],
                        ['approvals', 'Approvals'],
                        ['cheques', 'Cheques'],
                        ['integrations', 'Integrations'],
                        ['recovery', 'Recovery'],
                      ] as const
                    ).map(([key, label]) => {
                      const option = rules.routes.find((r) => r.category === key);
                      return (
                        <tr key={key}>
                          <td>{label}</td>
                          <td>
                            <select
                              aria-label={label + ' priority'}
                              value={option?.priority ?? ''}
                              onChange={(e) => {
                                route(key, {
                                  priority:
                                    e.target.value === 'critical'
                                      ? 'critical'
                                      : e.target.value === 'high'
                                        ? 'high'
                                        : null,
                                });
                              }}
                            >
                              <option value="">Source priority</option>
                              <option value="high">High</option>
                              <option value="critical">Urgent</option>
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={label + ' assignee'}
                              value={option?.staff ?? ''}
                              onChange={(e) => {
                                route(key, { staff: e.target.value || null });
                              }}
                            >
                              <option value="">Manual assignment</option>
                              {option?.staff &&
                                !policy.staff?.some((s) => s.id === option.staff) && (
                                  <option value={option.staff}>Access changed · reassign</option>
                                )}
                              {policy.staff?.map((member) => (
                                <option key={member.id} value={member.id}>
                                  {member.name}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {policy.owner && (
            <section>
              <h2>Owner briefing</h2>
              <label className="exception-policy-check">
                <input
                  type="checkbox"
                  checked={rules.dailyEmail}
                  onChange={(e) => {
                    configure({ ...rules, dailyEmail: e.target.checked });
                  }}
                />
                Daily email to my registered address
              </label>
              <p className="muted">
                Uses your verified shared Accounts mailbox. Local editions deliver only to the test
                mailbox.
              </p>
              {rules.dailyEmail && (
                <label>
                  Delivery hour · {workspace.timezone}
                  <select
                    value={rules.hour}
                    onChange={(e) => {
                      configure({ ...rules, hour: Number(e.target.value) });
                    }}
                  >
                    {Array.from({ length: 24 }, (_, i) => (
                      <option key={i} value={i}>
                        {String(i).padStart(2, '0') + ':00'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>
          )}
        </>
      )}
      {message && (
        <p className="field-error" role="alert">
          {message}
        </p>
      )}
      {verification.dialog}
      {!!error && <Failure error={error} />}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save policy'}
        </Button>
      </div>
    </form>
  );
}
