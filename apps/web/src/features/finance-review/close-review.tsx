'use client';
import WorkspaceLink from '@/shared/workspace-link';

import { useState } from 'react';
import { z } from 'zod';
import type { AccountingPeriodDto, FinancialYearDto, TrialBalanceReport } from '@erp/contracts';
import { decimalsEqual } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied, ledgerPath } from '@/entities/workspace';
import { accountingDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { EvidenceExport } from './review-controls';
import { evidenceScope, readEvidence } from './statement-files';

const attachmentSchema = evidenceScope.extend({
  type: z.enum(['airline-review', 'bank-review']),
  outstanding: z.number().int().nonnegative(),
  ledgerVersion: z.string().optional(),
});
type Attachment = z.output<typeof attachmentSchema> & {
  filename: string;
  bytes: number;
  envelope: Awaited<ReturnType<typeof readEvidence>>;
};
const checklist = [
  [
    'coverage',
    'Statement coverage',
    'Reference the list of all BSP cycles, direct airline bills and bank accounts in scope. Include any approved exclusions.',
  ],
  [
    'timing',
    'Outstanding reconciliations',
    'Reference the reviewed timing differences and unresolved items, with an owner and follow-up date.',
  ],
  [
    'tax',
    'MyInvois validation and corrections',
    'Reference the portal status report and open document corrections for the period.',
  ],
  [
    'reviewer',
    'Independent finance sign-off',
    'Reference the dated sign-off from the authorized reviewer.',
  ],
] as const;

export function CloseReview({ base }: { base: string }) {
  const { caps } = useCompany();
  const [year, setYear] = useState('');
  const [period, setPeriod] = useState('');
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>('accounting/financial-years');
  const periods = useCompanyQuery<{ items: AccountingPeriodDto[] }>(
    `accounting/financial-years/${year}/periods`,
    {},
    Boolean(year),
  );
  const active = periods.data?.items.find(
    (item) => item.id === period && item.periodType === 'ordinary',
  );
  return (
    <div className="stack">
      <PageHeading
        title="Month-end close"
        subtitle="Prepare the period checklist and attach reconciliation and approval evidence."
      />
      <Panel title="Accounting period">
        <div className="panel-body finance-review-filters">
          <label>
            Fiscal year
            <select
              value={year}
              onChange={(event) => {
                setYear(event.target.value);
                setPeriod('');
              }}
            >
              <option value="">Choose fiscal year</option>
              {years.data?.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Accounting period
            <select
              value={period}
              disabled={!year || periods.isFetching}
              onChange={(event) => {
                setPeriod(event.target.value);
              }}
            >
              <option value="">Choose period</option>
              {periods.data?.items
                .filter((item) => item.periodType === 'ordinary')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.status}
                  </option>
                ))}
            </select>
          </label>
          <WorkspaceLink href={base + '/master-entry/fiscal-year'}>
            Fiscal year and period controls
          </WorkspaceLink>
        </div>
        {(years.error ?? periods.error) && <Failure error={years.error ?? periods.error} />}
        {periods.isSuccess &&
          !periods.data.items.some((item) => item.periodType === 'ordinary') && (
            <Notice title="No accounting periods available" />
          )}
      </Panel>
      {active && (
        <CloseChecklist
          key={active.id}
          base={base}
          period={active}
          canAttest={caps.permissions.includes('accounting.period.lock')}
        />
      )}
    </div>
  );
}

function CloseChecklist({
  base,
  period,
  canAttest,
}: {
  base: string;
  period: AccountingPeriodDto;
  canAttest: boolean;
}) {
  const { company, profile, caps } = useCompany();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [references, setReferences] = useState<Record<string, string>>({});
  const [attestation, setAttestation] = useState<{
    actor: string;
    at: string;
    ledgerVersion: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const dates = { from: period.startDate, to: period.endDate };
  const trial = useCompanyQuery<TrialBalanceReport>(ledgerPath + '/trial-balance', {
    ...dates,
    limit: '1',
  });
  const report = trial.data;
  const balanced = Boolean(
    report &&
    decimalsEqual(report.totals.openingDebit, report.totals.openingCredit) &&
    decimalsEqual(report.totals.periodDebit, report.totals.periodCredit) &&
    decimalsEqual(report.totals.closingDebit, report.totals.closingCredit),
  );
  const missing = checklist.filter(([key]) => !references[key]?.trim()).length;
  const stale = (attachment: Attachment) =>
    attachment.type === 'bank-review' && attachment.ledgerVersion !== report?.ledgerVersion;
  const ready =
    balanced &&
    !trial.isFetching &&
    !trial.error &&
    !missing &&
    attachments.every((file) => !stale(file));
  const currentAttestation =
    ready && attestation?.ledgerVersion === report?.ledgerVersion ? attestation : null;

  async function loadAttachment(file: File) {
    setLoading(true);
    setError('');
    try {
      const envelope = await readEvidence(file);
      const data = attachmentSchema.parse(envelope.payload);
      if (
        data.companyId !== company.id ||
        data.tenantId !== company.tenantId ||
        data.period.from > data.period.to ||
        data.period.from < dates.from ||
        data.period.to > dates.to ||
        (data.type === 'bank-review' && !data.ledgerVersion)
      ) {
        throw new Error(
          'The evidence must belong to this company and fall within the selected accounting period.',
        );
      }
      if (!attachments.some((item) => item.envelope.sha256 === envelope.sha256)) {
        if (attachments.length >= 100)
          throw new Error('The close pack supports up to 100 evidence files.');
        if (attachments.reduce((total, item) => total + item.bytes, file.size) > 25_000_000)
          throw new Error(
            'The close pack supports up to 25 MB of combined reconciliation evidence.',
          );
        setAttachments([
          ...attachments,
          { ...data, filename: file.name, bytes: file.size, envelope },
        ]);
        setAttestation(null);
      }
    } catch (failure) {
      setError(
        failure instanceof z.ZodError || failure instanceof SyntaxError
          ? 'Choose a valid finance review export.'
          : failure instanceof Error
            ? failure.message
            : 'Evidence could not be loaded.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Panel
        title="Ledger check"
        aside={
          <button
            type="button"
            className="link-button"
            disabled={trial.isFetching}
            onClick={() => void trial.refetch()}
          >
            Refresh trial balance
          </button>
        }
      >
        <div className="panel-body stack">
          <p>
            {accountingDay(period.startDate)} – {accountingDay(period.endDate)} · {period.status}
          </p>
          {trial.error && <Failure error={trial.error} />}
          {trial.isFetching && <p role="status">Checking trial balance</p>}
          {report && (
            <p>
              {balanced
                ? 'Opening, period and closing debits and credits agree'
                : 'Trial balance is out of balance'}{' '}
              · {report.baseCurrency} · Ledger version {report.ledgerVersion}
            </p>
          )}
          <WorkspaceLink href={base + `/trial-balance?from=${dates.from}&to=${dates.to}`}>
            View trial balance
          </WorkspaceLink>
        </div>
      </Panel>
      <Panel title="Reconciliation evidence">
        <div className="panel-body stack">
          <label>
            Add bank or airline review exports
            <input
              type="file"
              accept=".json,application/json"
              disabled={loading}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void loadAttachment(file);
              }}
            />
          </label>
          {error && (
            <Notice title="Evidence rejected" tone="error">
              {error}
            </Notice>
          )}
          {!attachments.length && (
            <p className="muted">
              Attach exported bank and airline reviews for the period. List any coverage gaps in the
              checklist.
            </p>
          )}
          {attachments.map((file) => (
            <div className="actions" key={file.envelope.sha256}>
              <span>
                {file.filename} · {file.outstanding} open items
                {stale(file) && ' · Ledger version changed'}
              </span>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setAttachments(
                    attachments.filter((item) => item.envelope.sha256 !== file.envelope.sha256),
                  );
                  setAttestation(null);
                }}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Checklist and sign-offs">
        <div className="panel-body stack">
          {checklist.map(([key, title, detail]) => (
            <label key={key}>
              {title}
              <small className="muted">{detail}</small>
              <input
                maxLength={300}
                value={references[key] ?? ''}
                onChange={(event) => {
                  setReferences({ ...references, [key]: event.target.value });
                  setAttestation(null);
                }}
              />
            </label>
          ))}
          {missing > 0 && <p>{missing} checklist references pending.</p>}
          {canAttest && (
            <label className="finance-review-check">
              <input
                type="checkbox"
                disabled={!workspaceAssuranceSatisfied(caps) || !ready || !report}
                checked={Boolean(currentAttestation)}
                onChange={(event) => {
                  setAttestation(
                    event.target.checked && report
                      ? {
                          actor: profile.id,
                          at: new Date().toISOString(),
                          ledgerVersion: report.ledgerVersion,
                        }
                      : null,
                  );
                }}
              />{' '}
              Attest to the referenced close review
            </label>
          )}
          <div className="actions">
            <EvidenceExport
              name="month-end-close"
              label="Export close evidence pack"
              period={dates}
              payload={{
                accountingPeriod: { id: period.id, version: period.version, status: period.status },
                trialBalance: report
                  ? {
                      totals: report.totals,
                      currency: report.baseCurrency,
                      ledgerVersion: report.ledgerVersion,
                      balanced,
                      readAt: new Date(trial.dataUpdatedAt).toISOString(),
                    }
                  : null,
                attachments,
                checklist: references,
                attestation: currentAttestation,
                unverifiedItems: attachments.reduce((total, file) => total + file.outstanding, 0),
              }}
            />
          </div>
        </div>
      </Panel>
    </>
  );
}
