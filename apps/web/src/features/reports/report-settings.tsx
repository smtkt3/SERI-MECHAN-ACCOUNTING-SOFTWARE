'use client';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { permissionKey } from '@/entities/company-queries';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@erp/ui/button';
import {
  UpsertControlAccountsRequestSchema,
  UpsertPostingMappingsRequestSchema,
  type AccountDto,
  type ControlAccountMappingDto,
  type OffsetPaginatedResult,
  type PostingAccountMappingDto,
  type TicketReportDefaults,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { ApiError, erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';

const controlsPath = 'accounting/control-accounts';
const mappingsPath = 'accounting/posting-configuration';
const display = (value: string) => value.replaceAll('_', ' ');
const controls = [
  { purpose: 'customer_advances', label: 'Customer advances', classification: 'liability' },
  { purpose: 'agent_wallet_liabilities', label: 'Agent credits', classification: 'liability' },
  { purpose: 'retained_earnings', label: 'Retained earnings', classification: 'equity' },
  { purpose: 'tax_payable', label: 'Tax liability', classification: 'liability' },
] as const;

function AccountChoice({
  label,
  value,
  fallback,
  classification,
  onChange,
}: {
  label: string;
  value: string;
  fallback?: string;
  classification?: AccountDto['classification'];
  onChange: (value: string) => void;
}) {
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    isPostingAccount: 'true',
    status: 'active',
    ...(classification && { classification }),
    ...(term && { search: term }),
  });
  return (
    <SearchSelect
      label={label}
      value={value}
      placeholder="Select an account"
      searchHint="Account code or name"
      selectedLabel={fallback ?? (value ? 'Selected account' : undefined)}
      emptyMessage={accounts.error ? 'Account search is unavailable.' : 'No matching accounts.'}
      options={(accounts.data?.items ?? []).map(({ id, code, name }) => ({
        id,
        label: code + ' · ' + name,
      }))}
      pending={accounts.isFetching || search.trim() !== term}
      onSearch={setSearch}
      onSelect={onChange}
    />
  );
}

export function ReportSettings({ base }: { base: string }) {
  const { caps, company, generation, profile, scope, refreshAfterChange } = useCompany();
  const query = useQueryClient();
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [controlReason, setControlReason] = useState('');
  const [mappingId, setMappingId] = useState('');
  const [replacement, setReplacement] = useState('');
  const [mappingReason, setMappingReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [message, setMessage] = useState('');
  const [validation, setValidation] = useState('');
  const [error, setError] = useState<unknown>();
  const may = (permission: string) => caps.permissions.includes(permission);
  const writable = !caps.roles.includes('external_auditor');
  const editControls =
    writable && may('accounting.control_account.manage') && may('accounting.account.read');
  const editMappings =
    writable && may('accounting.posting_config.manage') && may('accounting.account.read');
  const ledgerControls = useCompanyQuery<{ items: ControlAccountMappingDto[] }>(controlsPath);
  const mappings = useCompanyQuery<{ items: PostingAccountMappingDto[] }>(mappingsPath);
  const approved = useCompanyQuery<TicketReportDefaults>('travel/ticketing/report-defaults');
  const mapping = mappings.data?.items.find((item) => item.id === mappingId);

  async function update(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT',
    body: object,
    text: string,
    secured: boolean,
  ) {
    if (busy) return false;
    setMessage('');
    setValidation('');
    setError(undefined);
    if (secured && !workspaceAssuranceSatisfied(caps)) {
      setStepUp(true);
      return false;
    }
    setBusy(true);
    try {
      await erp(generation, path, scope, {}, { method, body });
      setMessage(text);
      await refreshAfterChange(path);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_ASSURANCE_REQUIRED') setStepUp(true);
      else setError(err);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveControls() {
    const input = UpsertControlAccountsRequestSchema.safeParse({
      reason: controlReason,
      mappings: controls.flatMap(({ purpose }) =>
        changes[purpose] ? [{ purpose, accountId: changes[purpose] }] : [],
      ),
    });
    if (!input.success) {
      setValidation('Choose a changed account and provide a reason.');
      return;
    }
    if (await update(controlsPath, 'PATCH', input.data, 'Control accounts updated', true)) {
      setChanges({});
      setControlReason('');
    }
  }
  async function saveMapping() {
    if (!mapping) return;
    const input = UpsertPostingMappingsRequestSchema.safeParse({
      reason: mappingReason,
      mappings: [{ ...mapping, accountId: replacement }],
    });
    if (!input.success) {
      setValidation('Choose a replacement account and provide a reason.');
      return;
    }
    if (await update(mappingsPath, 'PATCH', input.data, 'Posting mapping updated', true)) {
      setReplacement('');
      setMappingReason('');
    }
  }
  return (
    <div className="stack">
      <PageHeading
        title="Accounting settings"
        subtitle={company.legalName + ' · Accounting defaults'}
        actions={
          may('accounting.currency.read') && (
            <WorkspaceLink href={base + '/settings/currencies'}>Manage currencies</WorkspaceLink>
          )
        }
      />
      {message && <Notice title={message} tone="success" />}
      {validation && <Notice title={validation} tone="error" />}
      {[error, ledgerControls.error, mappings.error, approved.error]
        .filter(Boolean)
        .slice(0, 1)
        .map((issue) => (
          <Failure key="settings-error" error={issue} />
        ))}
      <Panel title="Default account transactions">
        <form
          className="settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveControls();
          }}
        >
          {controls.map((control) => {
            const current = ledgerControls.data?.items.find(
              (item) =>
                item.purpose === control.purpose &&
                item.scopeQualifier === 'default' &&
                item.status === 'active',
            );
            const value = current ? current.accountCode + ' · ' + current.accountName : undefined;
            return editControls ? (
              <AccountChoice
                key={control.purpose}
                label={control.label}
                value={changes[control.purpose] ?? current?.accountId ?? ''}
                fallback={changes[control.purpose] ? undefined : value}
                classification={control.classification}
                onChange={(id) => {
                  setChanges({ ...changes, [control.purpose]: id });
                }}
              />
            ) : (
              <label key={control.purpose}>
                {control.label}
                <input readOnly value={value ?? 'Unconfigured'} />
              </label>
            );
          })}
          <label>
            Ticket cost
            <input readOnly value={approved.data?.cost ?? 'Unconfigured in approved policy'} />
          </label>
          <label>
            Ticket income
            <input readOnly value={approved.data?.income ?? 'Unconfigured in approved policy'} />
          </label>
          {editControls && (
            <>
              <label>
                Reason for account change
                <input
                  value={controlReason}
                  maxLength={500}
                  onChange={(event) => {
                    setControlReason(event.target.value);
                  }}
                />
              </label>
              <Button type="submit" disabled={busy || !Object.values(changes).some(Boolean)}>
                Update control accounts
              </Button>
            </>
          )}
        </form>
        {approved.data?.effectiveFrom && (
          <p className="panel-body muted">
            Ticket policy effective {accountingDay(approved.data.effectiveFrom)}.
          </p>
        )}
      </Panel>
      <Panel title="Posting mappings">
        <Grid
          label="Posting mappings"
          rows={mappings.data?.items ?? []}
          rowId={(row) => row.id}
          columns={[
            { key: 'event', label: 'Event', render: (row) => display(row.eventCode) },
            { key: 'role', label: 'Role', render: (row) => display(row.mappingRole) },
            {
              key: 'account',
              label: 'Account',
              render: (row) => row.accountCode + ' · ' + row.accountName,
            },
            { key: 'status', label: 'Status', render: (row) => row.status },
          ]}
        />
        {!mappings.data?.items.length && (
          <p className="panel-body muted">No posting mappings are configured.</p>
        )}
        {editMappings && Boolean(mappings.data?.items.length) && (
          <form
            className="settings-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveMapping();
            }}
          >
            <label>
              Posting mapping
              <select
                required
                value={mappingId}
                onChange={(event) => {
                  setMappingId(event.target.value);
                  setReplacement('');
                }}
              >
                <option value="">Select a mapping</option>
                {mappings.data?.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {display(item.eventCode)} · {display(item.mappingRole)}
                  </option>
                ))}
              </select>
            </label>
            <AccountChoice
              label="Replacement account"
              value={replacement}
              onChange={setReplacement}
            />
            <label>
              Reason for mapping change
              <input
                value={mappingReason}
                maxLength={500}
                onChange={(event) => {
                  setMappingReason(event.target.value);
                }}
              />
            </label>
            <Button type="submit" disabled={busy || !mapping}>
              Update mapping
            </Button>
          </form>
        )}
      </Panel>
      {stepUp && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setStepUp(false);
          }}
          onVerified={async () => {
            await query.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
            });
            setMessage('Authenticator verified. Confirm the update again.');
          }}
        />
      )}
    </div>
  );
}
