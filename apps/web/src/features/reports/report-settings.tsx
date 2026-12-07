'use client';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { permissionKey } from '@/entities/company-queries';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@erp/ui/button';
import {
  ConfigureCompanyCurrencyRequestSchema,
  CreateExchangeRateRequestSchema,
  UpsertControlAccountsRequestSchema,
  UpsertPostingMappingsRequestSchema,
  type AccountDto,
  type CompanyCurrencyDto,
  type ControlAccountMappingDto,
  type ExchangeRateDto,
  type OffsetPaginatedResult,
  type PostingAccountMappingDto,
  type TicketReportDefaults,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { ApiError, erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';

const controlsPath = 'accounting/control-accounts';
const mappingsPath = 'accounting/posting-configuration';
const fxPath = 'accounting/exchange-rates';
const currenciesPath = 'accounting/currencies';
const display = (value: string) => value.replaceAll('_', ' ');
const controls = [
  { purpose: 'retained_earnings', label: 'Retained earnings', classification: 'equity' },
  { purpose: 'tax_payable', label: 'Tax liability', classification: 'liability' },
] as const;

function AccountChoice({
  label,
  value,
  fallback,
  options,
  onChange,
}: {
  label: string;
  value: string;
  fallback?: string;
  options: readonly AccountDto[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">Select an account</option>
        {value && !options.some(({ id }) => id === value) && (
          <option value={value}>{fallback ?? 'Selected account'}</option>
        )}
        {options.map((account) => (
          <option key={account.id} value={account.id}>
            {account.code} · {account.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ReportSettings() {
  const { caps, company, generation, profile, scope, timezone, refreshAfterChange } = useCompany();
  const query = useQueryClient();
  const today = localDay(timezone);
  const [accountSearch, setAccountSearch] = useState('');
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [controlReason, setControlReason] = useState('');
  const [mappingId, setMappingId] = useState('');
  const [replacement, setReplacement] = useState('');
  const [mappingReason, setMappingReason] = useState('');
  const [rate, setRate] = useState('');
  const [effective, setEffective] = useState(today);
  const [approval, setApproval] = useState('');
  const [approvalReason, setApprovalReason] = useState('');
  const [currencyReason, setCurrencyReason] = useState('');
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
  const showFx = company.baseCurrency !== 'BDT' && may('accounting.currency.read');
  const editFx = showFx && writable && may('accounting.exchange_rate.manage');
  const approveFx = showFx && writable && may('accounting.exchange_rate.approve');
  const manageCurrencies = showFx && writable && may('accounting.currency.manage');
  const ledgerControls = useCompanyQuery<{ items: ControlAccountMappingDto[] }>(controlsPath);
  const mappings = useCompanyQuery<{ items: PostingAccountMappingDto[] }>(mappingsPath);
  const approved = useCompanyQuery<TicketReportDefaults>('travel/ticketing/report-defaults');
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    {
      limit: '100',
      isPostingAccount: 'true',
      status: 'active',
      ...(accountSearch.trim() && { search: accountSearch.trim() }),
    },
    editControls || editMappings,
  );
  const rates = useCompanyQuery<OffsetPaginatedResult<ExchangeRateDto>>(
    fxPath,
    {
      sourceCurrencyCode: company.baseCurrency,
      targetCurrencyCode: 'BDT',
      limit: '50',
    },
    showFx,
  );
  const currencies = useCompanyQuery<{ items: CompanyCurrencyDto[] }>(currenciesPath, {}, showFx);
  const bdt = currencies.data?.items.find((item) => item.currencyCode === 'BDT');
  const bdtEnabled = bdt?.status === 'active';
  const activeRate = rates.data?.items.find(
    (item) => item.status === 'approved' && item.effectiveDate <= today && item.rateType === 'spot',
  );
  const pendingRates = rates.data?.items.filter(
    (item) => item.status === 'draft' && item.createdByUserId !== profile.id,
  );
  const mapping = mappings.data?.items.find((item) => item.id === mappingId);
  const options = accounts.data?.items ?? [];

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
    if (secured && caps.mfaLevel !== 'aal2') {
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
  async function saveFx() {
    const input = CreateExchangeRateRequestSchema.safeParse({
      sourceCurrencyCode: company.baseCurrency,
      targetCurrencyCode: 'BDT',
      rate,
      effectiveDate: effective,
      source: 'manual',
    });
    if (!input.success) {
      setValidation('Enter a positive decimal rate and valid effective date.');
      return;
    }
    if (await update(fxPath, 'POST', input.data, 'BDT rate saved for independent approval', false))
      setRate('');
  }
  async function enableCurrency() {
    const input = ConfigureCompanyCurrencyRequestSchema.safeParse({
      currencyCode: 'BDT',
      isTransactionEnabled: bdt?.isTransactionEnabled ?? false,
      isSettlementEnabled: bdt?.isSettlementEnabled ?? false,
      isReportingEnabled: true,
      reason: currencyReason,
    });
    if (!input.success) {
      setValidation('Provide a reason for enabling BDT reporting.');
      return;
    }
    if (await update(currenciesPath, 'PUT', input.data, 'BDT reporting currency enabled', true)) {
      setCurrencyReason('');
    }
  }
  async function approveRate() {
    const selected = pendingRates?.find((item) => item.id === approval);
    if (!selected || approvalReason.trim().length < 5) {
      setValidation('Choose a draft rate and provide an approval reason.');
      return;
    }
    if (
      await update(
        fxPath + '/' + selected.id + '/approve',
        'POST',
        { version: selected.version, reason: approvalReason.trim() },
        'BDT rate approved',
        true,
      )
    ) {
      setApproval('');
      setApprovalReason('');
    }
  }

  return (
    <div className="stack">
      <PageHeading title="Setting" subtitle={company.legalName + ' · Accounting defaults'} />
      {message && <Notice title={message} tone="success" />}
      {validation && <Notice title={validation} tone="error" />}
      {[
        error,
        ledgerControls.error,
        mappings.error,
        approved.error,
        accounts.error,
        rates.error,
        currencies.error,
      ]
        .filter(Boolean)
        .slice(0, 1)
        .map((issue) => (
          <Failure key="settings-error" error={issue} />
        ))}
      <Panel title="Default account transactions">
        {(editControls || editMappings) && (
          <div className="report-filters">
            <label>
              Find posting accounts
              <input
                type="search"
                maxLength={100}
                value={accountSearch}
                placeholder="Account code or name"
                onChange={(event) => {
                  setAccountSearch(event.target.value);
                }}
              />
            </label>
          </div>
        )}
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
                options={options.filter(
                  (account) => account.classification === control.classification,
                )}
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
              options={options}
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
      {showFx && (
        <Panel title="BDT exchange rate">
          <div className="panel-body">
            {activeRate
              ? '1 ' +
                company.baseCurrency +
                ' = ' +
                exact(activeRate.rate) +
                ' BDT from ' +
                accountingDay(activeRate.effectiveDate)
              : 'No approved spot rate for ' + company.baseCurrency + ' to BDT.'}
          </div>
          <Grid
            label="BDT rate history"
            rows={rates.data?.items ?? []}
            rowId={(row) => row.id}
            columns={[
              {
                key: 'date',
                label: 'Effective date',
                render: (row) => accountingDay(row.effectiveDate),
              },
              { key: 'rate', label: 'Rate', amount: true, render: (row) => exact(row.rate) },
              { key: 'quote', label: 'Quotation', render: (row) => row.quotationConvention },
              { key: 'status', label: 'Status', render: (row) => row.status },
            ]}
          />
          {currencies.data && !bdtEnabled && (
            <div className="panel-body muted">
              Enable BDT for this company to enter a BDT exchange rate.
            </div>
          )}
          {manageCurrencies && currencies.data && !bdtEnabled && (
            <form
              className="settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                void enableCurrency();
              }}
            >
              <label>
                Reason for enabling BDT
                <input
                  value={currencyReason}
                  required
                  maxLength={500}
                  onChange={(event) => {
                    setCurrencyReason(event.target.value);
                  }}
                />
              </label>
              <Button type="submit" disabled={busy}>
                Enable BDT reporting
              </Button>
            </form>
          )}
          {editFx && bdtEnabled && (
            <form
              className="settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveFx();
              }}
            >
              <label>
                BDT per {company.baseCurrency}
                <DecimalInput
                  required
                  maxLength={22}
                  value={rate}
                  onChange={(event) => {
                    setRate(event.target.value);
                  }}
                />
              </label>
              <label>
                Effective date
                <DateInput
                  required
                  type="date"
                  value={effective}
                  onChange={(event) => {
                    setEffective(event.target.value);
                  }}
                />
              </label>
              <Button type="submit" disabled={busy}>
                Save draft rate
              </Button>
            </form>
          )}
          {approveFx && Boolean(pendingRates?.length) && (
            <form
              className="settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                void approveRate();
              }}
            >
              <label>
                Rate awaiting approval
                <select
                  required
                  value={approval}
                  onChange={(event) => {
                    setApproval(event.target.value);
                  }}
                >
                  <option value="">Select a rate</option>
                  {pendingRates?.map((item) => (
                    <option key={item.id} value={item.id}>
                      {accountingDay(item.effectiveDate)} · {exact(item.rate)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Approval reason
                <input
                  maxLength={500}
                  value={approvalReason}
                  onChange={(event) => {
                    setApprovalReason(event.target.value);
                  }}
                />
              </label>
              <Button type="submit" disabled={busy}>
                Approve rate
              </Button>
            </form>
          )}
        </Panel>
      )}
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
