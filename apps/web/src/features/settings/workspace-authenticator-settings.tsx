'use client';

import { useState, type SubmitEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { UpdateWorkspaceAuthenticator, WorkspaceAuthenticatorState } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { permissionKey } from '@/entities/company-queries';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

const labels = { on: 'On', selected: 'Selected actions', off: 'Off' } as const;

export function WorkspaceAuthenticatorSettings({
  policy,
  onVerify,
}: {
  policy: WorkspaceAuthenticatorState;
  onVerify: () => void;
}) {
  const { caps, generation, profile, scope } = useCompany();
  const query = useQueryClient();
  const [mode, setMode] = useState(policy.mode);
  const [verifyDraftPeriods, setVerifyDraftPeriods] = useState(policy.verifyDraftPeriods);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const canManage =
    policy.installationAdministrator && caps.permissions.includes('identity.role.assign');
  const selectedVerification = mode === 'on' || (mode === 'selected' && verifyDraftPeriods);
  const dirty = policy.mode !== mode || policy.verifyDraftPeriods !== selectedVerification;

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || !dirty || saving || reason.trim().length < 5) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onVerify();
      return;
    }

    setSaving(true);
    setError(undefined);
    const queryKey = permissionKey(generation, profile.id, scope);
    try {
      const body: UpdateWorkspaceAuthenticator = {
        mode,
        version: policy.version,
        reason: reason.trim(),
        verifyDraftPeriods: selectedVerification,
      };
      await erp(generation, 'workspace-authenticator', scope, {}, { method: 'PATCH', body });
      setReason('');
      await query.invalidateQueries({ queryKey, exact: true });
    } catch (issue) {
      if (issue instanceof ApiError && issue.code === 'MFA_ASSURANCE_REQUIRED') onVerify();
      else {
        setError(issue);
        if (issue instanceof ApiError && issue.status === 409)
          await query.invalidateQueries({ queryKey, exact: true });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="stack" aria-label="Workspace authenticator">
      <p>
        <strong>Workspace authenticator</strong> · {labels[policy.mode]}
      </p>
      {policy.mode === 'off' && (
        <Notice title="Password-only access is active">
          Authorised actions proceed without authenticator verification.
        </Notice>
      )}
      {Boolean(error) && <Failure error={error} />}
      {canManage && (
        <form onSubmit={(event) => void save(event)} className="stack">
          <label>
            Authenticator mode
            <select
              value={mode}
              disabled={saving}
              onChange={(event) => {
                setMode(event.target.value as WorkspaceAuthenticatorState['mode']);
              }}
            >
              {Object.entries(labels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {mode === 'selected' && (
            <label>
              <input
                type="checkbox"
                checked={verifyDraftPeriods}
                disabled={saving}
                onChange={(event) => {
                  setVerifyDraftPeriods(event.target.checked);
                }}
              />
              Verify when generating ordinary draft fiscal periods
            </label>
          )}
          {mode === 'off' && policy.mode !== 'off' && (
            <p>After saving, staff use their passwords for all authorised workspace actions.</p>
          )}
          {dirty && (
            <label>
              Reason for the change
              <input
                value={reason}
                required
                minLength={5}
                maxLength={300}
                onChange={(event) => {
                  setReason(event.target.value);
                }}
              />
            </label>
          )}
          <div className="actions">
            <Button type="submit" disabled={!dirty || saving || reason.trim().length < 5}>
              {saving ? 'Saving…' : 'Save authenticator mode'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
