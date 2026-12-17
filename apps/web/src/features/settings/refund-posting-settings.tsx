'use client';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { DateInput } from '@/shared/date-input';
import { useState } from 'react';
import { type RefundPolicySettings, type RefundPolicyVersion } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError, erp } from '@/shared/api';
import { localDay } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';

const path = 'accounting/configuration/refund-policy';
interface Form {
  version: number;
  effective: string;
  tax: string;
  fee: string;
  penalty: string;
  reference: string;
  reason: string;
}

function ReviewedTerms({
  record,
  data,
}: {
  record: RefundPolicyVersion;
  data: RefundPolicySettings;
}) {
  const name = (id: string | null | undefined) =>
    data.accounts.find((a) => a.id === id)?.label ?? 'Unavailable';
  return (
    <dl className="refund-policy-facts">
      <div>
        <dt>Effective from</dt>
        <dd>
          {record.from}
          {record.to && ' through ' + record.to}
        </dd>
      </div>
      <div>
        <dt>Agency fee income</dt>
        <dd>{name(record.terms?.feeAccountId)}</dd>
      </div>
      <div>
        <dt>Airline penalty recovery</dt>
        <dd>{name(record.terms?.penaltyRecoveryAccountId)}</dd>
      </div>
      <div>
        <dt>Original sale revenue</dt>
        <dd>{name(record.revenue)}</dd>
      </div>
      <div>
        <dt>Original sale cost</dt>
        <dd>{name(record.cost)}</dd>
      </div>
      <div>
        <dt>Tax treatment</dt>
        <dd>No separate tax adjustment</dd>
      </div>
      <div>
        <dt>Policy evidence</dt>
        <dd>{record.terms?.approvalReference}</dd>
      </div>
      {record.reason && (
        <div>
          <dt>Reason</dt>
          <dd>{record.reason}</dd>
        </div>
      )}
      {record.approvalRef && (
        <div>
          <dt>Finance sign-off</dt>
          <dd>{record.approvalRef}</dd>
        </div>
      )}
    </dl>
  );
}

export function RefundPostingSettings({ onStepUp }: { onStepUp: () => void }) {
  const { generation, scope, profile, caps, timezone } = useCompany();
  const query = useCompanyQuery<RefundPolicySettings>(path);
  const data = query.data;
  const [editing, setEditing] = useState<Form>();
  const [signOff, setSignOff] = useState({ id: '', ref: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState('');
  const today = localDay(timezone);
  const published = data?.versions.filter((v) => v.status !== 'pending_approval') ?? [];
  const active = published.find((v) => v.from <= today && (!v.to || today <= v.to));
  const base = published.find((v) => v.status === 'approved');
  const pending = data?.versions.find((v) => v.status === 'pending_approval');
  const mayEdit = caps.permissions.includes('accounting.configuration.manage');
  const refundOfficer = caps.permissions.includes('accounting.refund_policy.approve');
  const mayApprove = refundOfficer || caps.permissions.includes('accounting.configuration.approve');
  const initial = pending?.refundSubmission ? pending : base;
  const form: Form = editing ?? {
    version: data?.version ?? 0,
    effective: pending?.refundSubmission ? pending.from : '',
    tax: initial?.terms?.taxTreatment ?? '',
    fee: initial?.terms?.feeAccountId ?? '',
    penalty: initial?.terms?.penaltyRecoveryAccountId ?? '',
    reference: initial?.terms?.approvalReference ?? '',
    reason: pending?.refundSubmission ? (pending.reason ?? '') : '',
  };
  const validAccounts =
    data?.accounts.filter(
      (a) =>
        a.eligible &&
        (!form.effective ||
          ((!a.from || a.from <= form.effective) && (!a.to || a.to >= form.effective))),
    ) ?? [];
  const change = (patch: Partial<Form>) => {
    setEditing({ ...form, ...patch });
    setError(undefined);
    setMessage('');
  };
  const signingRef = signOff.id === pending?.id ? signOff.ref : '';
  async function send(action: 'submit' | 'approve') {
    if (!data || busy) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onStepUp();
      return;
    }
    if (action === 'approve' && (!pending || signingRef.trim().length < 3)) return;
    const body =
      action === 'submit'
        ? {
            expectedVersion: form.version,
            effectiveFrom: form.effective,
            changeReason: form.reason,
            terms: {
              feeAccountId: form.fee,
              penaltyRecoveryAccountId: form.penalty,
              approvalReference: form.reference,
              recognition: 'evidenced_base_currency_settlement',
              taxTreatment: form.tax,
            },
          }
        : {
            policyVersionId: pending?.id,
            expectedVersion: data.version,
            professionalApprovalRef: signingRef,
          };
    setBusy(true);
    setError(undefined);
    setMessage('');
    try {
      const operation = action === 'approve' && refundOfficer ? 'officer-approval' : action;
      await erp(generation, path + '/' + operation, scope, {}, { method: 'POST', body });
      setEditing(undefined);
      setSignOff({ id: '', ref: '' });
      setMessage(
        action === 'submit'
          ? 'Submitted for independent finance approval.'
          : 'Approved. The effective date controls which refunds can post.',
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MFA_ASSURANCE_REQUIRED') onStepUp();
      else
        setError(
          e instanceof Error
            ? e.message
            : 'The request failed. Reload the policy to check its status.',
        );
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }
  const ready = !!(
    editing &&
    form.version === data?.version &&
    form.effective &&
    (!base || base.from < form.effective) &&
    form.tax === 'no_separate_tax_adjustment' &&
    validAccounts.some((a) => a.id === form.fee) &&
    validAccounts.some((a) => a.id === form.penalty) &&
    form.reason.trim().length >= 5 &&
    form.reference.trim().length >= 3
  );
  return (
    <section id="refund-posting-policy">
      <Panel title="Accounts and tax treatment">
        <div className="panel-body stack">
          {query.isPending && <Notice title="Loading refund posting policy" />}
          {query.error && <Failure error={query.error} />}
          {data && (
            <>
              <p>
                Partial and full refunds use the policy effective on their entry date. Customer
                credit clears the original receipt’s due first. Any remainder is the evidenced cash
                or bank payout.
              </p>
              <div>
                <strong>
                  {active?.terms
                    ? `Effective policy · version ${String(active.number)}`
                    : 'No effective refund posting policy'}
                </strong>
                {active?.terms && <ReviewedTerms record={active} data={data} />}
              </div>
              {published
                .filter((v) => v.from > today && v.terms)
                .map((v) => (
                  <div key={v.id}>
                    <strong>Scheduled policy · version {v.number}</strong>
                    <ReviewedTerms record={v} data={data} />
                  </div>
                ))}
              {pending?.refundSubmission && pending.terms && (
                <div className="stack">
                  <strong>Awaiting independent approval · version {pending.number}</strong>
                  <ReviewedTerms record={pending} data={data} />
                  {pending.preparer === profile.id ? (
                    <p>A different finance approver must sign off this submission.</p>
                  ) : (
                    mayApprove && (
                      <form
                        className="stack"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void send('approve');
                        }}
                      >
                        <label>
                          Finance sign-off reference
                          <input
                            required
                            minLength={3}
                            maxLength={150}
                            value={signingRef}
                            onChange={(e) => {
                              setSignOff({ id: pending.id, ref: e.target.value });
                            }}
                          />
                        </label>
                        <div className="actions">
                          <Button type="submit" disabled={busy || signingRef.trim().length < 3}>
                            Approve refund policy
                          </Button>
                        </div>
                      </form>
                    )
                  )}
                </div>
              )}
              {mayEdit && data.canPrepare && (
                <details open={!!editing || (!active?.terms && !pending)}>
                  <summary>{pending ? 'Revise submission' : 'Prepare refund policy'}</summary>
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void send('submit');
                    }}
                  >
                    <p>
                      Use the original sale’s revenue, cost and control accounts for the reversal.
                      Choose the income accounts for the agency fee and any customer-borne airline
                      penalty. The airline credit is recorded at its confirmed net amount in{' '}
                      {data.currency}.
                    </p>
                    <fieldset className="ticket-fields" disabled={busy}>
                      <legend>Posting terms</legend>
                      <label>
                        Effective date
                        <DateInput
                          type="date"
                          required
                          value={form.effective}
                          onChange={(e) => {
                            change({ effective: e.target.value });
                          }}
                        />
                      </label>
                      <label>
                        Refund tax treatment
                        <select
                          value={form.tax}
                          required
                          onChange={(e) => {
                            change({ tax: e.target.value });
                          }}
                        >
                          <option value="">Select treatment</option>
                          <option value="no_separate_tax_adjustment">
                            No separate tax adjustment
                          </option>
                        </select>
                      </label>
                      {(['fee', 'penalty'] as const).map((key) => (
                        <label key={key}>
                          {key === 'fee'
                            ? 'Agency fee income account'
                            : 'Airline penalty recovery account'}
                          <select
                            required
                            value={form[key]}
                            onChange={(e) => {
                              change({ [key]: e.target.value });
                            }}
                          >
                            <option value="">Select income account</option>
                            {validAccounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                      <label>
                        Policy evidence reference
                        <input
                          required
                          minLength={3}
                          maxLength={150}
                          value={form.reference}
                          onChange={(e) => {
                            change({ reference: e.target.value });
                          }}
                        />
                      </label>
                      <label>
                        Reason for change
                        <input
                          required
                          minLength={5}
                          maxLength={500}
                          value={form.reason}
                          onChange={(e) => {
                            change({ reason: e.target.value });
                          }}
                        />
                      </label>
                    </fieldset>
                    {base && (
                      <p>
                        Choose a date after {base.from}. Finance should confirm this treatment
                        covers the taxes on these refunds.
                      </p>
                    )}
                    {editing && editing.version !== data.version && (
                      <p role="alert">
                        The policy has changed. Reload the latest terms before submitting.
                      </p>
                    )}
                    <div className="actions">
                      <Button type="submit" disabled={busy || !ready}>
                        Submit refund policy
                      </Button>
                      {editing && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setEditing(undefined);
                          }}
                        >
                          Reload terms
                        </Button>
                      )}
                    </div>
                  </form>
                </details>
              )}
              {mayEdit && !data.canPrepare && !pending?.refundSubmission && (
                <p>
                  Complete the outstanding company financial configuration and confirm its approved
                  ticket-sale policy before preparing refund terms.
                </p>
              )}
              {message && <p role="status">{message}</p>}
              {error && <p role="alert">{error}</p>}
            </>
          )}
        </div>
      </Panel>
    </section>
  );
}
