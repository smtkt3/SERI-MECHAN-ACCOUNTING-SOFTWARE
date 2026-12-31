'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { companyCurrenciesPath, receiptCurrencies } from '@/entities/company-exchange-rates';
import { Button } from '@erp/ui/button';
import { usePrintBranding } from '@/shared/print-branding';
import {
  brandingPath,
  companyPrintingSchema,
  defaultReference,
  type ReferenceCurrency,
  type CompanyCurrencyDto,
  type CompanyPrinting,
  allowsSection,
} from '@erp/contracts';
import { erp, ApiError } from '@/shared/api';
import { Panel, Failure, Notice } from '@/shared/ui';
import './receipt-currency.css';

export function useReferenceCodes(enabled: boolean, selected: string) {
  const { company, caps } = useCompany();
  const list = useCompanyQuery<{ items: CompanyCurrencyDto[] }>(
    companyCurrenciesPath,
    {},
    enabled && caps.permissions.includes('accounting.currency.read'),
  );
  return [
    ...new Set([
      selected,
      company.baseCurrency,
      ...receiptCurrencies,
      ...(list.data?.items ?? []).filter((c) => c.status === 'active').map((c) => c.currencyCode),
    ]),
  ];
}
export function ReferencePreferences({ onVerify }: { onVerify: () => void }) {
  const { company, caps, generation, scope } = useCompany();
  const canEdit =
    caps.permissions.includes('platform.company.update') &&
    allowsSection(caps.sectionAccess, '/settings#branding', 'edit');
  const profile = usePrintBranding('settings', null, canEdit);
  const client = useQueryClient();
  const [draft, edit] = useState<CompanyPrinting>();
  const [error, fail] = useState<unknown>();
  const [saving, pending] = useState(false);
  const [saved, confirm] = useState(false);
  const base = draft ?? profile.data;
  const current = base?.referenceCurrency ?? defaultReference;
  const codes = useReferenceCodes(canEdit, current.code);
  if (!canEdit) return null;
  if (profile.error) return <Failure error={profile.error} />;
  if (!base) return <Notice title="Loading receipt display preferences" />;
  function change(patch: Partial<ReferenceCurrency>) {
    if (!base) return;
    edit({ ...base, referenceCurrency: { ...current, ...patch } });
    fail(undefined);
    confirm(false);
  }
  async function save() {
    if (!draft || saving) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onVerify();
      return;
    }
    pending(true);
    try {
      await erp(
        generation,
        brandingPath,
        scope,
        {},
        { method: 'PATCH', body: companyPrintingSchema.parse(draft) },
      );
      await client.invalidateQueries({ predicate: (q) => q.queryKey.includes(brandingPath) });
      await profile.refetch();
      edit(undefined);
      confirm(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MFA_ASSURANCE_REQUIRED') onVerify();
      else fail(e);
    } finally {
      pending(false);
    }
  }
  return (
    <Panel title="Receipt display currency">
      <fieldset className="quote-prefs" disabled={saving}>
        <label>
          <input
            type="checkbox"
            checked={current.enabled}
            onChange={(e) => {
              change({ enabled: e.target.checked });
            }}
          />
          Show secondary currency
        </label>
        <label>
          Display currency
          <select
            aria-label="Display currency"
            disabled={!current.enabled}
            value={current.code}
            onChange={(e) => {
              change({ code: e.target.value });
            }}
          >
            {codes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={current.manual}
            disabled={!current.enabled}
            onChange={(e) => {
              change({ manual: e.target.checked });
            }}
          />
          Allow manual rate
        </label>
        <label>
          <input
            type="checkbox"
            checked={current.print}
            disabled={!current.enabled}
            onChange={(e) => {
              change({ print: e.target.checked });
            }}
          />
          Show on printed receipts
        </label>
      </fieldset>
      <div className="quote-foot">
        <small>
          Uses the receipt rate for the entry date. The ledger stays in {company.baseCurrency}.
        </small>
        {saved && <strong role="status">Currency preferences saved</strong>}
        {draft && (
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              edit(undefined);
              fail(undefined);
              void profile.refetch();
            }}
          >
            Discard
          </Button>
        )}
        <Button disabled={!draft || saving} onClick={() => void save()}>
          Save display currency
        </Button>
      </div>
      {error !== undefined && <Failure error={error} />}
    </Panel>
  );
}
