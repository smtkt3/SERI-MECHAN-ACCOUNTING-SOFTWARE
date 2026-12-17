'use client';

import { exceptionPolicyUpdateSchema, type ExceptionPolicy } from '@erp/contracts';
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
  const { caps } = useCompany();
  const authorized = caps.permissions.includes('operations.exceptions.configure');
  const policy = useCompanyQuery<ExceptionPolicy>(path, {}, authorized);
  if (!authorized) return null;
  if (policy.error) return <Failure error={policy.error} />;
  if (!policy.data) return <Notice title="Loading exception policy" />;
  return <PolicyForm key={policy.data.version} policy={policy.data} />;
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
      className="panel panel-body exception-action-form"
      onSubmit={(event) => {
        void save(event);
      }}
    >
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
