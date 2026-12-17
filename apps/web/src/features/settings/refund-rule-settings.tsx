'use client';
import { edition } from '@/shared/edition';

import { companyPath, workspaceAssuranceSatisfied } from '@/entities/workspace';
import WorkspaceLink from '@/shared/workspace-link';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { useState } from 'react';
import {
  refundRuleProposalSchema,
  type RefundRuleProposal,
  type RefundRuleDraft,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice, Panel } from '@/shared/ui';

const path = 'travel/ticketing/refunds/rule';
const template: RefundRuleProposal = {
  penaltyBearer: 'review',
  agencyFee: 'review',
  fixedFee: null,
  creditHandling: 'review',
  supplierEvidence:
    'Attach the airline or BSP authority for each coupon. Record eligible fare and taxes, the actual penalty, commission recall, currency, supplier credit reference and recovery date.',
  customerEvidence:
    "Record the customer's eligible fare and taxes, each permitted deduction, previous collections, the unpaid balance and evidence for each cash or bank payout.",
  partialAndFull:
    'Identify the original sale, issuing branch, tickets and coupons. For partial and full claims, reconcile previous refunds and remaining entitlement before authorising another claim.',
  taxAndFx:
    'Finance to confirm refundable taxes, fee tax treatment, FX source and rate date, rounding and the applicable ' +
    edition.taxReview +
    ' document for each case.',
  approvals:
    'The preparer attaches the fare rule, customer agreement and calculation. An independent reviewer checks amounts, account mappings and recognition dates. Finance to set approval limits.',
  correction:
    'Link corrections to the original refund and journal. Reconcile the customer credit, cash or bank payout, supplier recovery and open items to the branch ledger.',
  effectiveFrom: null,
};
const evidenceFields = [
  ['partialAndFull', 'Partial and full refunds'],
  ['supplierEvidence', 'Airline penalty and supplier recovery'],
  ['customerEvidence', 'Customer credit and payout'],
  ['taxAndFx', 'Taxes, ' + edition.taxReview + ' and exchange rates'],
  ['approvals', 'Approvals and recognition dates'],
  ['correction', 'Corrections and reconciliation'],
] as const;

export function RefundRuleSettings({
  onStepUp,
  financeReview,
}: {
  onStepUp: () => void;
  financeReview: boolean;
}) {
  const { generation, scope, caps, company } = useCompany();
  const query = useCompanyQuery<RefundRuleDraft>(financeReview ? path + '/finance-review' : path);
  const canWrite = caps.permissions.includes('accounting.posting_config.manage');
  const [edit, setEdit] = useState<{ proposal: RefundRuleProposal; version: number; id: string }>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const data = query.data;
  const form = edit?.proposal ?? data?.proposal ?? template;
  const stale = !!edit && data?.version !== edit.version;
  function modify(patch: Partial<RefundRuleProposal>) {
    if (!data || saving) return;
    setSaved(false);
    setError(undefined);
    setEdit({
      version: edit?.version ?? data.version,
      id: crypto.randomUUID(),
      proposal: { ...form, ...patch },
    });
  }
  async function save() {
    if (!data || !canWrite || saving || stale) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onStepUp();
      return;
    }
    const pending = edit ?? { proposal: form, version: data.version, id: crypto.randomUUID() };
    const validated = refundRuleProposalSchema.safeParse(pending.proposal);
    if (!validated.success) {
      setError(new Error(validated.error.issues[0]?.message ?? 'Check the proposal.'));
      return;
    }
    setEdit(pending);
    setSaving(true);
    setError(undefined);
    try {
      await erp(
        generation,
        path,
        scope,
        {},
        {
          method: 'PATCH',
          body: {
            expectedVersion: pending.version,
            operationId: pending.id,
            proposal: validated.data,
          },
        },
      );
      await query.refetch();
      setEdit(undefined);
      setSaved(true);
    } catch (issue) {
      if (issue instanceof ApiError && issue.code === 'MFA_ASSURANCE_REQUIRED') onStepUp();
      else {
        setError(issue);
        if (issue instanceof ApiError && issue.status === 409) await query.refetch();
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <section id="refund-rules">
      <Panel title="Penalties, fees and evidence">
        <div className="panel-body stack">
          {query.isPending && <Notice title="Loading refund rules" />}
          {query.error && <Failure error={query.error} />}
          {data && !data.proposal && !canWrite && (
            <Notice title="No refund proposal has been saved" />
          )}
          {data && (data.proposal ?? canWrite) && (
            <>
              <p>
                <strong>
                  {data.version ? 'Draft revision ' + String(data.version) : 'Proposed rule'}
                </strong>{' '}
                · For finance review. Saving records the proposal for this company.{' '}
                {caps.permissions.includes('accounting.configuration.read') && (
                  <WorkspaceLink href={companyPath(company) + '/settings/refund-posting-policy'}>
                    Review the refund posting policy
                  </WorkspaceLink>
                )}
              </p>
              <fieldset className="ticket-fields" disabled={!canWrite || saving}>
                <legend>Commercial terms</legend>
                <label>
                  Who bears the airline penalty?
                  <select
                    aria-label="Who bears the airline penalty?"
                    value={form.penaltyBearer}
                    onChange={(e) => {
                      modify({
                        penaltyBearer: e.target.value as RefundRuleProposal['penaltyBearer'],
                      });
                    }}
                  >
                    <option value="review">Finance to decide</option>
                    <option value="per_contract">Per fare rule and customer agreement</option>
                    <option value="customer">Customer</option>
                    <option value="agency">Agency</option>
                  </select>
                </label>
                <label>
                  Agency service fee
                  <select
                    aria-label="Agency service fee"
                    value={form.agencyFee}
                    onChange={(e) => {
                      modify({
                        agencyFee: e.target.value as RefundRuleProposal['agencyFee'],
                        fixedFee: e.target.value === 'fixed' ? (form.fixedFee ?? '') : null,
                      });
                    }}
                  >
                    <option value="review">Finance to decide</option>
                    <option value="documented">Agreed amount per claim</option>
                    <option value="none">No agency fee</option>
                    <option value="fixed">Fixed fee per claim</option>
                  </select>
                </label>
                {form.agencyFee === 'fixed' && (
                  <label>
                    Fixed fee ({company.baseCurrency})
                    <DecimalInput
                      value={form.fixedFee ?? ''}
                      onChange={(e) => {
                        modify({ fixedFee: e.target.value });
                      }}
                    />
                  </label>
                )}
                <label>
                  Outstanding customer balance
                  <select
                    aria-label="Outstanding customer balance"
                    value={form.creditHandling}
                    onChange={(e) => {
                      modify({
                        creditHandling: e.target.value as RefundRuleProposal['creditHandling'],
                      });
                    }}
                  >
                    <option value="review">Finance to decide</option>
                    <option value="outstanding_first">Offset outstanding first</option>
                    <option value="case_by_case">Specify allocation per claim</option>
                  </select>
                </label>
                <label>
                  Proposed effective date
                  <DateInput
                    type="date"
                    value={form.effectiveFrom ?? ''}
                    onChange={(e) => {
                      modify({ effectiveFrom: e.target.value || null });
                    }}
                  />
                </label>
              </fieldset>
              <fieldset className="ticket-fields" disabled={!canWrite || saving}>
                <legend>Evidence and controls</legend>
                {evidenceFields.map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <textarea
                      rows={3}
                      maxLength={500}
                      value={form[key]}
                      onChange={(e) => {
                        modify({ [key]: e.target.value });
                      }}
                    />
                  </label>
                ))}
              </fieldset>
              {stale && (
                <p role="alert">
                  Another revision was saved. Your edits are still visible. Copy any changes you
                  need before loading the latest revision.
                </p>
              )}
              {canWrite && (
                <div className="actions">
                  <Button
                    type="button"
                    disabled={saving || stale || (!!data.version && !edit)}
                    onClick={() => void save()}
                  >
                    {saving ? 'Saving…' : 'Save proposal'}
                  </Button>
                  {edit && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={() => {
                        setEdit(undefined);
                        setError(undefined);
                        setSaved(false);
                      }}
                    >
                      {' '}
                      {stale ? 'Load latest revision' : 'Discard edits'}{' '}
                    </Button>
                  )}
                </div>
              )}
              {saved && <Notice title="Refund rule proposal saved" />}
              {error instanceof Error && <p role="alert">{error.message}</p>}
            </>
          )}
        </div>
      </Panel>
    </section>
  );
}
