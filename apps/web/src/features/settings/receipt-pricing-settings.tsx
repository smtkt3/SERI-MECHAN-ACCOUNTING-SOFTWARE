'use client';
import { ReferencePreferences } from './receipt-currency';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Calculator, PenLine, Check, Save } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { type ReceiptPricing, saveReceiptPricingSchema } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { erp, ApiError } from '@/shared/api';
import { Notice, Failure } from '@/shared/ui';
import { DecimalInput } from '@/shared/decimal-input';
import s from './receipt-pricing.module.css';
const path = 'travel/ticketing/receipt-pricing';
export function ReceiptPricingSettings({ onVerify }: { onVerify: () => void }) {
  const { scope, generation, caps, company } = useCompany();
  const client = useQueryClient();
  const query = useCompanyQuery<ReceiptPricing>(path);
  const [draft, set] = useState<ReceiptPricing>();
  const [saving, pending] = useState(false);
  const [saved, confirm] = useState(false);
  const [error, fail] = useState<unknown>();
  const value = draft ?? query.data;
  if (query.error) return <Failure error={query.error} />;
  if (!value) return <Notice title="Loading receipt configuration" />;
  function change(ch: Partial<ReceiptPricing>) {
    if (value) set({ ...value, ...ch });
    confirm(false);
    fail(undefined);
  }
  async function save() {
    if (!draft || saving) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onVerify();
      return;
    }
    pending(true);
    fail(undefined);
    try {
      const result = saveReceiptPricingSchema.safeParse({
        ...draft,
        operationId: crypto.randomUUID(),
      });
      if (!result.success) {
        fail('Enter an AIT rate between 0 and 100%.');
        return;
      }
      await erp(generation, path, scope, {}, { method: 'POST', body: result.data });
      await client.invalidateQueries({
        predicate: (q) =>
          q.queryKey.includes(path) ||
          q.queryKey.includes('travel/ticketing/masters/receipt-options'),
      });
      set(undefined);
      confirm(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MFA_ASSURANCE_REQUIRED') onVerify();
      else fail(e);
    } finally {
      pending(false);
    }
  }
  return (
    <div className="stack">
      <div className={s.box}>
        <div className={s.header}>
          <div>
            <h2>Ticket pricing method</h2>
            <span>Applies to new receipts in {company.legalName}</span>
          </div>
          <strong>{query.data?.mode === 'calculator' ? 'Calculator' : 'Manual'} active</strong>
        </div>
        <fieldset disabled={saving} className={s.choices} aria-label="Ticket pricing method">
          {(['manual', 'calculator'] as const).map((mode) => {
            const Icon = mode === 'manual' ? PenLine : Calculator;
            return (
              <label key={mode} data-active={mode === value.mode}>
                <div>
                  <Icon size={20} />
                  <b>{mode === 'manual' ? 'Manual pricing' : 'Calculator pricing'}</b>
                  <input
                    type="radio"
                    name="method"
                    checked={mode === value.mode}
                    onChange={() => {
                      change({ mode });
                    }}
                  />
                </div>
                <span>
                  {mode === 'manual'
                    ? 'Enter cost, selling price or a custom agency fee on each ticket. The route calculator remains optional.'
                    : 'Enter the airline fare including tax, commission, ticket tax and selling price in the calculator. Ticket prices are read-only.'}
                </span>
              </label>
            );
          })}
        </fieldset>
        {company.baseCurrency === 'BDT' && value.mode === 'calculator' && (
          <div className={s.ait}>
            <label>
              Estimated AIT basis
              <select
                value={value.aitBasis}
                onChange={(e) => {
                  const basis = e.target.value as ReceiptPricing['aitBasis'];
                  change({ aitBasis: basis, ...(basis === 'off' && { aitRate: '0' }) });
                }}
              >
                <option value="off">Off</option>
                <option value="commission">Commission</option>
                <option value="eligible">Eligible ticket value</option>
              </select>
            </label>
            {value.aitBasis !== 'off' && (
              <label>
                Default AIT %
                <DecimalInput
                  aria-label="Default AIT %"
                  value={value.aitRate}
                  onChange={(e) => {
                    change({ aitRate: e.target.value });
                  }}
                />
              </label>
            )}
            <small>
              Estimates appear in the statement only. This setting does not post withholding or
              change the supplier balance.
            </small>
          </div>
        )}
        <p>
          Existing receipts retain their original pricing method. Approval rules and ledger mappings
          stay unchanged.
        </p>
        {typeof error === 'string' ? (
          <Notice title={error} tone="error" />
        ) : error ? (
          <Failure error={error} />
        ) : null}
        <div className={s.foot}>
          {saved && (
            <strong role="status">
              <Check size={15} /> Configuration saved
            </strong>
          )}
          <Button
            type="button"
            disabled={!draft || saving}
            onClick={() => {
              void save();
            }}
          >
            <Save size={15} />
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </div>
      <ReferencePreferences onVerify={onVerify} />
    </div>
  );
}
