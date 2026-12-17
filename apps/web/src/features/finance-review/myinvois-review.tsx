'use client';

import { useState } from 'react';
import { z } from 'zod';
import {
  myInvoisEnvironmentSchema,
  MyInvoisSandboxStatusQuerySchema,
  type CommercialRecord,
  type MyInvoisEnvironment,
  type MyInvoisSandboxStatus,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { useCompanyPortalSettings } from '@/entities/company-portal-settings';
import { companyPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { eventTime } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';
import { evidenceScope, readEvidence } from './statement-files';
import { EvidenceExport } from './review-controls';

const evidenceReference = z.string().trim().min(1).max(160);
const providerId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{8,100}$/);
const eventSchema = z
  .strictObject({
    state: z.enum(['submitted', 'valid', 'invalid', 'cancelled', 'correction']),
    submission: providerId.or(z.literal('')),
    document: providerId.or(z.literal('')),
    evidence: evidenceReference,
    reason: z.string().trim().max(300),
    correctionType: z.enum(['credit_note', 'debit_note', 'refund_note']).or(z.literal('')),
    actor: z.uuid(),
    at: z.iso.datetime(),
  })
  .superRefine((event, context) => {
    if (
      (!event.submission && !event.document) ||
      (['valid', 'cancelled', 'correction'].includes(event.state) && !event.document) ||
      (['invalid', 'cancelled', 'correction'].includes(event.state) && !event.reason) ||
      (event.state === 'correction' && !event.correctionType)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Provide the applicable portal IDs, evidence and reason.',
      });
    }
  });
type FilingEvent = z.output<typeof eventSchema>;
const transitions: Record<'ready' | FilingEvent['state'], FilingEvent['state'][]> = {
  ready: ['submitted'],
  submitted: ['valid', 'invalid'],
  invalid: [],
  valid: ['cancelled', 'correction'],
  correction: ['correction'],
  cancelled: [],
};
const filing = evidenceScope.extend({
  type: z.literal('myinvois-portal-review'),
  invoiceId: z.uuid(),
  revision: z.number().int().positive(),
  environment: myInvoisEnvironmentSchema,
  events: z.array(eventSchema).min(1).max(100),
});
const labels = {
  submitted: 'Submitted',
  valid: 'Validated',
  invalid: 'Invalid',
  cancelled: 'Cancelled',
  correction: 'Validated correction',
};

function canRecord(history: FilingEvent[], event: FilingEvent) {
  const previous = history.at(-1);
  if (!transitions[previous?.state ?? 'ready'].includes(event.state)) return false;
  const original = history.find(({ state }) => state === 'valid');
  if (event.state === 'correction')
    return (
      Boolean(original?.document) &&
      !history.some(({ document }) => document && document === event.document)
    );
  if (!previous) return true;
  const identifierAgrees = [
    [previous.submission, event.submission],
    [previous.document, event.document],
  ];
  return (
    identifierAgrees.some(([left, right]) => left && left === right) &&
    !identifierAgrees.some(([left, right]) => left && right && left !== right)
  );
}

export function MyInvoisReview({
  record,
  editable,
}: {
  record: CommercialRecord;
  editable: boolean;
}) {
  const { company, profile } = useCompany();
  const canLog = editable && record.status === 'ready_for_review';
  const settings = useCompanyPortalSettings(canLog);
  const [filingEnvironment, setFilingEnvironment] = useState<MyInvoisEnvironment>();
  const configuredEnvironment = settings.data?.myInvoisEnvironment;
  const environment = filingEnvironment ?? configuredEnvironment;
  const canRecordEnvironment = Boolean(
    environment && environment === configuredEnvironment && !settings.error,
  );
  const [events, setEvents] = useState<FilingEvent[]>([]);
  const [error, setError] = useState('');
  const [moving, setMoving] = useState(false);
  const [state, setState] = useState<FilingEvent['state'] | ''>('');
  const last = events.at(-1);
  const original = events.find((event) => event.state === 'valid');
  const next = transitions[last?.state ?? 'ready'];
  const first = record.date.slice(0, 7) + '-01';

  async function restore(file: File) {
    setMoving(true);
    setError('');
    try {
      const restored = filing.parse((await readEvidence(file)).payload);
      if (
        restored.companyId !== company.id ||
        restored.tenantId !== company.tenantId ||
        restored.invoiceId !== record.id ||
        restored.revision !== record.revision ||
        !restored.events.every((item, index) => canRecord(restored.events.slice(0, index), item))
      )
        throw new Error();
      setEvents(restored.events);
      setFilingEnvironment(restored.environment);
    } catch {
      setError(
        'Choose evidence exported for this company, invoice and revision with an intact event history.',
      );
    } finally {
      setMoving(false);
    }
  }

  return (
    <Panel
      title="MyInvois portal review"
      aside={
        events.length > 0 ? (
          <EvidenceExport
            name="myinvois-portal-review"
            period={{ from: first, to: record.date }}
            payload={{
              invoiceId: record.id,
              invoiceNumber: record.number,
              revision: record.revision,
              environment,
              events,
            }}
          />
        ) : undefined
      }
    >
      <div className="panel-body stack">
        <p>
          {record.number} · Revision {record.revision} · {record.currency} {record.totals.net}
        </p>
        {!canLog && (
          <Notice title="Saved invoice ready for review required">
            A user with Tax Invoice editing access can record portal evidence for the saved
            revision.
          </Notice>
        )}
        {canLog && (
          <>
            <p className="muted">
              Submit or correct the invoice in MyInvois, then record the status and official
              evidence reference here. Export the evidence to keep the history.
            </p>
            <div className="finance-review-filters">
              {environment && (
                <p>
                  Portal environment{' '}
                  <strong>{environment === 'production' ? 'Production' : 'Sandbox'}</strong>
                </p>
              )}
              <a
                href={companyPath(company) + '/settings/myinvois'}
                target="_blank"
                rel="noreferrer"
              >
                Open MyInvois settings
              </a>
              <label>
                Restore exported portal evidence
                <input
                  type="file"
                  accept=".json,application/json"
                  disabled={events.length > 0 || moving}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void restore(file);
                  }}
                />
              </label>
            </div>
            {settings.isPending && <Notice title="Loading company portal environment" />}
            {settings.error && <Failure error={settings.error} />}
            {canRecordEnvironment && environment === 'sandbox' && record.currency === 'MYR' && (
              <SandboxStatus key={`${record.id}/${String(record.revision)}`} record={record} />
            )}
            {filingEnvironment &&
              configuredEnvironment &&
              filingEnvironment !== configuredEnvironment && (
                <Notice title="Portal environment differs from this evidence" tone="warning">
                  Select the evidence environment in Settings to continue this history.
                </Notice>
              )}
            {canRecordEnvironment && next.length > 0 && events.length < 100 && (
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!environment) return;
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  const parsed = eventSchema.safeParse({
                    ...Object.fromEntries(data),
                    correctionType: data.get('correctionType') ?? '',
                    reason: data.get('reason') ?? '',
                    actor: profile.id,
                    at: new Date().toISOString(),
                  });
                  if (!parsed.success || !canRecord(events, parsed.data)) {
                    setError(
                      'Verify the portal status, IDs and evidence reference. Validation and cancellation must refer to the recorded submission or document.',
                    );
                    return;
                  }
                  setEvents([...events, parsed.data]);
                  setFilingEnvironment(environment);
                  setState('');
                  setError('');
                  form.reset();
                }}
              >
                <div className="finance-review-filters">
                  <label>
                    Reported portal status
                    <select
                      name="state"
                      required
                      value={state}
                      onChange={(event) => {
                        setState(event.target.value as typeof state);
                      }}
                    >
                      <option value="">Choose a status</option>
                      {next.map((item) => (
                        <option key={item} value={item}>
                          {labels[item]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Submission ID
                    <input name="submission" maxLength={100} />
                  </label>
                  <label>
                    {state === 'correction' ? 'Correction document UUID' : 'Document UUID'}
                    <input name="document" maxLength={100} />
                  </label>
                  <label>
                    Portal evidence reference
                    <input name="evidence" required maxLength={160} />
                  </label>
                  {state === 'correction' && (
                    <label>
                      Correction type
                      <select name="correctionType" required>
                        <option value="">Choose type</option>
                        <option value="credit_note">Credit note</option>
                        <option value="debit_note">Debit note</option>
                        <option value="refund_note">Refund note</option>
                      </select>
                    </label>
                  )}
                  {(state === 'invalid' || state === 'correction' || state === 'cancelled') && (
                    <label>
                      Reason
                      <input name="reason" maxLength={300} required />
                    </label>
                  )}
                  <Button type="submit" disabled={moving || !state}>
                    Record portal evidence
                  </Button>
                </div>
              </form>
            )}
            {last?.state === 'invalid' && (
              <p>
                Review the portal’s validation errors, then revise the Tax Invoice and record the
                new submission against its new revision.
              </p>
            )}
          </>
        )}
        {error && (
          <Notice title="Portal evidence could not be recorded" tone="error">
            {error}
          </Notice>
        )}
        {events.length > 0 && (
          <div className="table-region finance-review-table">
            <table aria-label="Reported MyInvois history">
              <thead>
                <tr>
                  <th scope="col">Reported status</th>
                  <th scope="col">Provider IDs</th>
                  <th scope="col">Evidence</th>
                  <th scope="col">Recorded</th>
                </tr>
              </thead>
              <tbody>
                {events.map((item, index) => (
                  <tr key={`${item.at}/${String(index)}`}>
                    <td>
                      {labels[item.state]}
                      {item.correctionType && ` · ${item.correctionType.replaceAll('_', ' ')}`}
                    </td>
                    <td>
                      {item.submission || '—'}
                      <br />
                      {item.document || '—'}
                      {item.state === 'correction' && (
                        <>
                          <br />
                          Original {original?.document}
                        </>
                      )}
                    </td>
                    <td>
                      {item.evidence}
                      {item.reason && (
                        <>
                          <br />
                          {item.reason}
                        </>
                      )}
                    </td>
                    <td>{item.at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}

function SandboxStatus({ record }: { record: CommercialRecord }) {
  const { generation, scope, timezone } = useCompany();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<MyInvoisSandboxStatus | null>(null);
  async function checkStatus(fields: FormData) {
    if (pending) return;
    const query = MyInvoisSandboxStatusQuerySchema.safeParse({
      submissionUid: fields.get('submissionUid'),
      documentUid: fields.get('documentUid'),
      revision: record.revision,
    });
    setResult(null);
    if (!query.success) {
      setError(new Error('Enter the submission ID and document UUID shown in MyInvois Sandbox.'));
      return;
    }
    setError(null);
    setPending(true);
    try {
      setResult(
        await erp<MyInvoisSandboxStatus>(
          generation,
          'travel/ticketing/vouchers/' + record.id + '/myinvois-sandbox-status',
          scope,
          {},
          { method: 'POST', body: query.data },
        ),
      );
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void checkStatus(new FormData(event.currentTarget));
      }}
    >
      <div className="finance-review-filters">
        <label>
          Sandbox submission ID
          <input name="submissionUid" minLength={8} maxLength={100} required disabled={pending} />
        </label>
        <label>
          Sandbox document UUID
          <input name="documentUid" minLength={8} maxLength={100} required disabled={pending} />
        </label>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? 'Checking sandbox' : 'Check document status'}
        </Button>
      </div>
      {error !== null && <Failure error={error} />}
      {result && (
        <Notice title={'MyInvois Sandbox · ' + result.status}>
          {result.documentUid} · Checked {eventTime(result.checkedAt, timezone)}
        </Notice>
      )}
    </form>
  );
}
