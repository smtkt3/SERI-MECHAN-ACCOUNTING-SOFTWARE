'use client';
import WorkspaceLink from '@/shared/workspace-link';

import { useRef, useState } from 'react';
import { z } from 'zod';
import {
  transactionAssured,
  type AccountingPeriodDto,
  type CloseReviewDraft,
  type CloseReviewEvidence,
  type CloseReviewSnapshot,
  type FinancialYearDto,
  type TrialBalanceReport,
} from '@erp/contracts';
import { decimalsEqual } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { EvidenceExport } from './review-controls';
import { OpeningBalanceReview } from './opening-balance-review';
import { evidenceScope, readEvidence } from './statement-files';

const attachmentSchema = evidenceScope.extend({
  type: z.enum(['airline-review', 'bank-review']),
  outstanding: z.number().int().nonnegative(),
  reviewId: z.uuid().optional(),
  revision: z.number().int().positive().optional(),
  control: z.object({ state: z.enum(['partial', 'reconciled']) }).nullish(),
  ledgerVersion: z
    .string()
    .regex(/^(0|[1-9]\d{0,18})$/)
    .optional(),
});
type LocalEvidence = Map<
  string,
  { name: string; bytes: number; envelope: Awaited<ReturnType<typeof readEvidence>> }
>;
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
  ['tax', 'Tax review', 'Reference the period’s tax review and any open corrections.'],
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
      <OpeningBalanceReview />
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
  const localEvidence = useRef<LocalEvidence>(new Map());
  const record = useCompanyQuery<{ review: CloseReviewSnapshot | null }>(
    'accounting/close-reviews/' + period.id,
  );
  if (record.error) return <Failure error={record.error} />;
  if (!record.data) return <Notice title="Loading the saved close review" />;
  return (
    <CloseReviewForm
      key={record.data.review?.revision ?? 0}
      base={base}
      period={period}
      canAttest={canAttest}
      saved={record.data.review}
      refresh={record.refetch}
      localEvidence={localEvidence.current}
    />
  );
}

function CloseReviewForm({
  base,
  period,
  canAttest,
  saved,
  refresh,
  localEvidence,
}: {
  base: string;
  period: AccountingPeriodDto;
  canAttest: boolean;
  saved: CloseReviewSnapshot | null;
  refresh: () => Promise<unknown>;
  localEvidence: LocalEvidence;
}) {
  const { company, profile, caps, generation, scope, dirty } = useCompany();
  const [attachments, setAttachments] = useState<readonly CloseReviewEvidence[]>(
    saved?.evidence ?? [],
  );
  const [references, setReferences] = useState<CloseReviewDraft['checklist']>(
    saved?.checklist ?? { coverage: '', timing: '', tax: '' },
  );
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const [requestError, setRequestError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [writing, setWriting] = useState(false);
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
  const missing = checklist.filter(([key]) => !references[key].trim()).length;
  const stale = (attachment: CloseReviewEvidence) =>
    attachment.kind === 'bank-review' && attachment.ledgerVersion !== report?.ledgerVersion;
  const canSave =
    caps.permissions.includes('accounting.period.manage') && caps.mfaLevel !== 'unknown';
  const readyToSave =
    balanced && !trial.isFetching && !trial.error && attachments.every((file) => !stale(file));
  const reviewedLedger =
    saved?.current &&
    saved.ledgerVersion === report?.ledgerVersion &&
    saved.periodVersion === period.version;
  const currentSignOff = reviewedLedger && saved.reviewedBy ? saved : null;
  const canSign =
    canAttest &&
    transactionAssured(caps.mfaLevel, caps.authenticator) &&
    !changed &&
    !!reviewedLedger &&
    !saved.reviewedBy &&
    saved.preparedBy !== profile.id &&
    !missing &&
    readyToSave;

  function markChanged() {
    setChanged(true);
    dirty(true);
  }

  async function writeReview(approve: boolean) {
    if (writing || !report || (approve ? !canSign : !canSave || !readyToSave)) return;
    setWriting(true);
    setRequestError(null);
    try {
      const path = 'accounting/close-reviews/' + period.id;
      const expectedRevision = saved?.revision ?? 0;
      await erp<CloseReviewSnapshot>(
        generation,
        path + (approve ? '/approve' : ''),
        scope,
        {},
        {
          method: 'POST',
          body: approve
            ? { expectedRevision }
            : {
                expectedRevision,
                periodVersion: period.version,
                ledgerVersion: report.ledgerVersion,
                checklist: references,
                evidence: attachments,
              },
        },
      );
      dirty(false);
      await refresh();
    } catch (failure) {
      setRequestError(failure);
    } finally {
      setWriting(false);
    }
  }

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
        (data.type === 'bank-review' &&
          (!data.ledgerVersion || !!data.reviewId !== !!data.revision))
      ) {
        throw new Error(
          'The evidence must belong to this company and fall within the selected accounting period.',
        );
      }
      if (!attachments.some((item) => item.sha256 === envelope.sha256)) {
        if (attachments.length >= 100)
          throw new Error('The close pack supports up to 100 evidence files.');
        const totalBytes = [...localEvidence.values()].reduce(
          (total, item) => total + item.bytes,
          file.size,
        );
        if (totalBytes > 25_000_000)
          throw new Error('The close pack supports up to 25 MB of loaded reconciliation evidence.');
        localEvidence.set(envelope.sha256, { name: file.name, bytes: file.size, envelope });
        setAttachments([
          ...attachments,
          {
            kind: data.type,
            sha256: envelope.sha256,
            from: data.period.from,
            to: data.period.to,
            outstanding: data.outstanding,
            ledgerVersion: data.ledgerVersion ?? null,
            ...(data.type === 'bank-review' && data.reviewId && data.revision
              ? {
                  bankReview: {
                    id: data.reviewId,
                    revision: data.revision,
                    state: data.control?.state ?? ('legacy' as const),
                  },
                }
              : {}),
          },
        ]);
        markChanged();
      } else if (!localEvidence.has(envelope.sha256)) {
        const totalBytes = [...localEvidence.values()].reduce(
          (total, item) => total + item.bytes,
          file.size,
        );
        if (totalBytes > 25_000_000)
          throw new Error('The close pack supports up to 25 MB of loaded reconciliation evidence.');
        localEvidence.set(envelope.sha256, { name: file.name, bytes: file.size, envelope });
        setAttachments([...attachments]);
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
        {saved &&
          !saved.current &&
          saved.periodVersion === period.version &&
          saved.ledgerVersion === report?.ledgerVersion &&
          !changed && (
            <Notice title="A bank review changed" tone="warning">
              Replace outdated evidence with the latest saved bank review before resubmitting.
            </Notice>
          )}
        <div className="panel-body stack">
          <label>
            Add bank or airline review exports
            <input
              type="file"
              accept=".json,application/json"
              disabled={loading || writing}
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
            <div className="actions" key={file.sha256}>
              <span>
                {file.kind === 'bank-review' ? 'Bank' : 'Airline'} · {file.from} – {file.to}
                {' · '}
                {file.outstanding} open items · File {file.sha256.slice(0, 12)}
                {file.kind === 'bank-review' &&
                  (file.bankReview
                    ? ' · Review ' +
                      String(file.bankReview.revision) +
                      (file.bankReview.state === 'partial'
                        ? ' · Partial reconciliation. Check outstanding differences.'
                        : file.bankReview.state === 'legacy'
                          ? ' · Legacy review. No balance controls.'
                          : ' · Reconciled')
                    : ' · Legacy evidence. Bank revision unverified.')}
                {stale(file) && ' · Ledger version changed'}
              </span>
              <button
                type="button"
                className="link-button"
                disabled={writing || loading}
                onClick={() => {
                  setAttachments(attachments.filter((item) => item.sha256 !== file.sha256));
                  localEvidence.delete(file.sha256);
                  markChanged();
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
                disabled={writing}
                value={references[key]}
                onChange={(event) => {
                  setReferences({ ...references, [key]: event.target.value });
                  markChanged();
                }}
              />
            </label>
          ))}
          {missing > 0 && <p>{missing} checklist references pending.</p>}
          {saved && (
            <p role="status">
              Review {saved.revision} ·{' '}
              {currentSignOff
                ? 'Signed off'
                : reviewedLedger
                  ? 'Ready for finance review'
                  : 'Period or ledger changed'}
            </p>
          )}
          {canAttest && saved && !saved.reviewedBy && saved.preparedBy === profile.id && (
            <p>An independent finance reviewer signs off the saved checklist.</p>
          )}
          {requestError !== null && <Failure error={requestError} />}
          <div className="actions">
            {canSave && (
              <button
                type="button"
                disabled={writing || loading || !readyToSave || (!changed && !!reviewedLedger)}
                onClick={() => void writeReview(false)}
              >
                Save close review
              </button>
            )}
            {canAttest && (
              <button
                type="button"
                disabled={writing || loading || !canSign}
                onClick={() => void writeReview(true)}
              >
                Finance sign-off
              </button>
            )}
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
                evidenceFiles: attachments.flatMap((attachment) => {
                  const evidence = localEvidence.get(attachment.sha256);
                  return evidence ? [{ filename: evidence.name, ...evidence.envelope }] : [];
                }),
                checklist: references,
                attestation: changed ? null : currentSignOff,
                unverifiedItems: attachments.reduce((total, file) => total + file.outstanding, 0),
              }}
            />
          </div>
        </div>
      </Panel>
    </>
  );
}
