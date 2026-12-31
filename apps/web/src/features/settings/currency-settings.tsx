'use client';

import { useLayoutEffect, useState, type SubmitEvent } from 'react';
import { confirmDiscardEdits } from '@/shared/use-editor-changes';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@erp/ui/button';
import {
  ApproveExchangeRateRequestSchema,
  CreateExchangeRateRequestSchema,
  CreateReceiptExchangeRateRequestSchema,
  IsoDateStringSchema,
  type CompanyCurrencyDto,
  type ExchangeRateDto,
  type OffsetPaginatedResult,
  type ReceiptExchangeRateDto,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { permissionKey } from '@/entities/company-queries';
import {
  companyCurrenciesPath,
  receiptCurrencies as priority,
  exchangeRatesPath,
  receiptExchangeRatesPath,
  useApprovedSpotRate,
  useEffectiveReceiptRate,
} from '@/entities/company-exchange-rates';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { Authenticator } from '@/features/auth/authenticator';
import { ApiError, erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, eventTime, groupedDigits, localDay } from '@/shared/format';
import { unmatchedSchemaMessage } from '@/shared/form-validation';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

const currencyNames: Record<string, string> = {
  MYR: 'Malaysian Ringgit',
  BDT: 'Bangladeshi Taka',
  USD: 'US Dollar',
};
const historySize = '20';

export function CurrencySettings({ base }: { base: string }) {
  const { caps, company, generation, profile, scope, timezone, refreshAfterChange, dirty } =
    useCompany();
  const queryClient = useQueryClient();
  const parameters = useSearchParams();
  const today = localDay(timezone);
  const initialDate = IsoDateStringSchema.safeParse(parameters.get('date')).data ?? today;
  const [sourceCode, setSourceCode] = useState(parameters.get('from') ?? company.baseCurrency);
  const [targetCode, setTargetCode] = useState(
    parameters.get('to') ?? (company.baseCurrency === 'BDT' ? 'MYR' : 'BDT'),
  );
  const [effective, setEffective] = useState(initialDate);
  const [rate, setRate] = useState('');
  const [ledger, setLedger] = useState(false);
  const [approvalId, setApprovalId] = useState('');
  const [approvalReason, setApprovalReason] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [message, setMessage] = useState('');
  const [validation, setValidation] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState(false);

  const may = (permission: string) => caps.permissions.includes(permission);
  const mayRead = may('accounting.currency.read');
  const writable = !caps.roles.includes('external_auditor');
  const mayEnable = writable && may('accounting.currency.manage');
  const mayCreate = writable && may('accounting.exchange_rate.manage');
  const mayApprove = writable && may('accounting.exchange_rate.approve');
  const currencies = useCompanyQuery<{ items: CompanyCurrencyDto[] }>(
    companyCurrenciesPath,
    {},
    mayRead,
  );
  const configured = new Map(currencies.data?.items.map((item) => [item.currencyCode, item]));
  const codes = [
    ...priority,
    ...[...new Set([company.baseCurrency, ...configured.keys()])]
      .filter((code) => !priority.includes(code))
      .sort(),
  ];
  const source = codes.includes(sourceCode) ? sourceCode : company.baseCurrency;
  const target = codes.includes(targetCode)
    ? targetCode
    : company.baseCurrency === 'BDT'
      ? 'MYR'
      : 'BDT';
  const pair = source + ' → ' + target;
  const sameCurrency = source === target;
  const pairParameters = {
    sourceCurrencyCode: source,
    targetCurrencyCode: target,
  };
  const isEnabled = (code: string) =>
    code === company.baseCurrency || configured.get(code)?.status === 'active';
  const missing =
    sameCurrency || !currencies.data ? [] : [source, target].filter((code) => !isEnabled(code));
  const approved = useApprovedSpotRate(source, target, effective, mayRead && ledger);
  const receipt = useEffectiveReceiptRate(source, target, effective, mayRead && !ledger);
  const current = ledger ? approved.data?.items[0] : receipt.rate;
  const currentQuery = ledger ? approved : receipt;
  const historyParameters = { ...pairParameters, limit: historySize, page: String(historyPage) };
  const ledgerHistory = useCompanyQuery<OffsetPaginatedResult<ExchangeRateDto>>(
    exchangeRatesPath,
    historyParameters,
    mayRead && !sameCurrency && ledger,
  );
  const receiptHistory = useCompanyQuery<OffsetPaginatedResult<ReceiptExchangeRateDto>>(
    receiptExchangeRatesPath,
    historyParameters,
    mayRead && !sameCurrency && !ledger,
  );
  const history = ledger ? ledgerHistory : receiptHistory;
  const availableForApproval =
    ledgerHistory.data?.items.filter(
      (entry) => entry.status === 'draft' && entry.createdByUserId !== profile.id,
    ) ?? [];

  const edited = Boolean(rate || approvalReason);
  useLayoutEffect(() => {
    dirty(edited);
    return () => {
      dirty(false);
    };
  }, [dirty, edited]);

  function choosePair(next: string, fromField: boolean, switchMode = false) {
    if (!switchMode && next === (fromField ? source : target)) return;
    if (!confirmDiscardEdits(edited)) return;
    if (switchMode) setLedger(!ledger);
    if (fromField) setSourceCode(next);
    else setTargetCode(next);
    setHistoryPage(1);
    setApprovalId('');
    setApprovalReason('');
    setRate('');
    setMessage('');
    setValidation('');
    setFailure(undefined);
  }

  async function update(
    path: string,
    input: object,
    feedback: string,
    secured: boolean,
    refreshCurrencies = false,
  ) {
    if (busy) return false;
    setValidation('');
    setMessage('');
    setFailure(undefined);
    if (secured && !workspaceAssuranceSatisfied(caps)) {
      setStepUp(true);
      return false;
    }
    setBusy(true);
    try {
      await erp(generation, path, scope, {}, { method: 'POST', body: input });
      await Promise.all([
        refreshAfterChange(path),
        ...(refreshCurrencies ? [refreshAfterChange(companyCurrenciesPath)] : []),
      ]);
      setMessage(feedback);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MFA_ASSURANCE_REQUIRED') setStepUp(true);
      else setFailure(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveRate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const enableReporting = ledger && missing.length > 0;
    if (
      !mayCreate ||
      sameCurrency ||
      (ledger && !currencies.data) ||
      (enableReporting && !mayEnable)
    )
      return;
    const entry = { ...pairParameters, rate, effectiveDate: effective };
    const parsed = ledger
      ? CreateExchangeRateRequestSchema.safeParse({
          ...entry,
          ...(enableReporting && { enableReportingCurrencies: true }),
        })
      : CreateReceiptExchangeRateRequestSchema.safeParse(entry);
    if (!parsed.success) {
      setValidation(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    if (
      await update(
        ledger ? exchangeRatesPath : receiptExchangeRatesPath,
        parsed.data,
        ledger ? 'Rate saved for approval' : 'Receipt rate saved',
        enableReporting,
        enableReporting,
      )
    ) {
      setHistoryPage(1);
      setRate('');
    }
  }

  async function approveRate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = availableForApproval.find((entry) => entry.id === approvalId);
    if (!chosen) {
      setValidation('Choose a draft rate awaiting approval.');
      return;
    }
    const parsed = ApproveExchangeRateRequestSchema.safeParse({
      version: chosen.version,
      reason: approvalReason,
    });
    if (!parsed.success) {
      setValidation(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    if (
      await update(
        exchangeRatesPath + '/' + chosen.id + '/approve',
        parsed.data,
        'Exchange rate approved',
        true,
      )
    ) {
      setApprovalId('');
      setApprovalReason('');
    }
  }

  const issue = failure ?? currencies.error ?? currentQuery.error ?? history.error;
  const option = (code: string) => (
    <option key={code} value={code}>
      {code}
    </option>
  );

  return (
    <div className="stack">
      <PageHeading
        title="Currencies"
        subtitle={company.legalName}
        actions={<WorkspaceLink href={base + '/settings'}>Back to Settings</WorkspaceLink>}
      />
      {!mayRead && (
        <Notice title="Access restricted" tone="error">
          Your role cannot view company currencies.
        </Notice>
      )}
      {issue && <Failure error={issue} />}
      {message && <Notice title={message} tone="success" />}
      {validation && <Notice title={validation} tone="error" />}
      <Panel title="Company currencies">
        <Grid
          label="Company currencies"
          rowId={(code) => code}
          rows={codes}
          columns={[
            { key: 'code', label: 'Code', render: (code) => code },
            {
              key: 'name',
              label: 'Currency',
              render: (code) => configured.get(code)?.currencyName ?? currencyNames[code] ?? code,
            },
            {
              key: 'status',
              label: 'Status',
              render: (code) =>
                code === company.baseCurrency
                  ? 'Base currency'
                  : !currencies.data
                    ? '—'
                    : isEnabled(code)
                      ? 'Enabled'
                      : 'Not enabled',
            },
            {
              key: 'action',
              label: 'Rates',
              render: (code) => (
                <Button
                  type="button"
                  variant="outline"
                  aria-pressed={code === target}
                  aria-label={'View ' + code + ' rates'}
                  disabled={busy}
                  onClick={() => {
                    choosePair(code, false);
                  }}
                >
                  View rates
                </Button>
              ),
            },
          ]}
        />
      </Panel>
      <Panel
        title={ledger ? 'Ledger exchange rates' : 'Receipt exchange rates'}
        aside={
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              choosePair(target, false, true);
            }}
          >
            {ledger ? 'Receipt rates' : 'Ledger rates'}
          </Button>
        }
      >
        <form
          className="settings-form"
          onSubmit={(event) => {
            void saveRate(event);
          }}
        >
          <label>
            From currency
            <select
              name="sourceCurrencyCode"
              value={source}
              disabled={busy}
              onChange={(event) => {
                choosePair(event.target.value, true);
              }}
            >
              {codes.map(option)}
            </select>
          </label>
          <label>
            To currency
            <select
              name="targetCurrencyCode"
              value={target}
              disabled={busy}
              onChange={(event) => {
                choosePair(event.target.value, false);
              }}
            >
              {codes.map(option)}
            </select>
          </label>
          <label>
            {mayCreate ? 'Effective date' : 'Rate as of'}
            <DateInput
              name="effectiveDate"
              required={mayCreate}
              disabled={busy}
              value={effective}
              onChange={(event) => {
                setEffective(event.target.value);
              }}
            />
          </label>
          {mayCreate && !sameCurrency && (
            <>
              <label>
                {target} per {source}
                <DecimalInput
                  name="rate"
                  required
                  maxLength={22}
                  disabled={busy}
                  value={rate}
                  onChange={(event) => {
                    setRate(event.target.value);
                  }}
                />
              </label>
              <Button
                type="submit"
                disabled={
                  busy || (ledger && (!currencies.data || (missing.length > 0 && !mayEnable)))
                }
              >
                {ledger && missing.length
                  ? 'Enable ' + missing.join(' and ') + ' & save rate'
                  : 'Save rate'}
              </Button>
            </>
          )}
        </form>
        {ledger && mayCreate && missing.length > 0 && !mayEnable && (
          <div className="panel-body muted">
            Currency management access is required to enable {missing.join(' and ')}.
          </div>
        )}
        <div className="panel-body" aria-live="polite">
          {sameCurrency
            ? '1 ' + source + ' = 1 ' + target
            : currentQuery.isFetching
              ? 'Loading rate…'
              : currentQuery.error
                ? 'Rate unavailable.'
                : current
                  ? '1 ' +
                    source +
                    ' = ' +
                    groupedDigits(current.rate) +
                    ' ' +
                    target +
                    ' · Effective ' +
                    accountingDay(current.effectiveDate)
                  : effective
                    ? 'No rate on or before this date.'
                    : 'Choose a date to see the rate.'}
        </div>
      </Panel>
      {!sameCurrency && (
        <Panel title={pair + ' rate history'}>
          <Grid<ReceiptExchangeRateDto | ExchangeRateDto>
            label={pair + ' rate history'}
            rowId={(entry) => entry.id}
            rows={history.data?.items ?? []}
            columns={[
              {
                key: 'date',
                label: 'Effective date',
                render: (entry) => accountingDay(entry.effectiveDate),
              },
              {
                key: 'rate',
                label: target + ' per ' + source,
                amount: true,
                render: (entry) => groupedDigits(entry.rate),
              },
              {
                key: 'status',
                label: ledger ? 'Status' : 'Saved',
                render: (entry) =>
                  'status' in entry ? entry.status : eventTime(entry.createdAt, timezone),
              },
            ]}
          />
          {(history.data?.pagination.totalPages ?? 0) > 1 && (
            <div className="panel-body actions">
              <Button
                type="button"
                variant="outline"
                disabled={busy || historyPage <= 1}
                onClick={() => {
                  if (!confirmDiscardEdits(Boolean(approvalReason))) return;
                  setApprovalId('');
                  setApprovalReason('');
                  setHistoryPage(historyPage - 1);
                }}
              >
                Previous
              </Button>
              <span>
                Page {historyPage} of {history.data?.pagination.totalPages}
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={busy || historyPage >= (history.data?.pagination.totalPages ?? 0)}
                onClick={() => {
                  if (!confirmDiscardEdits(Boolean(approvalReason))) return;
                  setApprovalId('');
                  setApprovalReason('');
                  setHistoryPage(historyPage + 1);
                }}
              >
                Next
              </Button>
            </div>
          )}
          {ledger && mayApprove && availableForApproval.length > 0 && (
            <form
              className="settings-form"
              onSubmit={(event) => {
                void approveRate(event);
              }}
            >
              <label>
                Rate awaiting approval
                <select
                  required
                  value={approvalId}
                  onChange={(event) => {
                    if (!confirmDiscardEdits(Boolean(approvalReason))) return;
                    setApprovalReason('');
                    setApprovalId(event.target.value);
                  }}
                >
                  <option value="">Select a rate</option>
                  {availableForApproval.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {accountingDay(entry.effectiveDate)} · {groupedDigits(entry.rate)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Approval reason
                <input
                  name="reason"
                  value={approvalReason}
                  required
                  minLength={5}
                  maxLength={500}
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
            await queryClient.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
            });
            setMessage('Authenticator verified. Confirm the update again.');
          }}
        />
      )}
    </div>
  );
}
