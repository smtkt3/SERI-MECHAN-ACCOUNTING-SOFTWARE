'use client';
import { transactionLabel } from '@erp/contracts';
import { isBangladesh } from '@/shared/edition';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  brandingPath,
  companyPrintingSchema,
  printedBrand,
  type CompanyPrinting,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { erp, ApiError } from '@/shared/api';
import { Panel, Notice, Failure } from '@/shared/ui';
import { BrandLogo, BrandEnd, usePrintBranding } from '@/shared/print-branding';
import { DeviceIdentity } from '@/shared/company-identity';
import { ReceiptBranding } from '../ticketing/receipt-branding';
import './branding.css';

const kinds = ['receipt', 'voucher', 'invoice'] as const;
const previews = [...kinds, 'report'] as const;
const names = {
  report: 'Financial reports',
  receipt: 'Receipts & ticket copies',
  voucher: 'Vouchers & payment slips',
  invoice: 'Service invoices',
};
export function Branding({ onVerify }: { onVerify: () => void }) {
  const { company, scope, generation, caps } = useCompany();
  const client = useQueryClient();
  const query = usePrintBranding('settings');
  const [draft, edit] = useState<CompanyPrinting>();
  const [saving, pending] = useState(false);
  const [saved, confirm] = useState(false);
  const [error, fail] = useState<unknown>();
  const [preview, show] = useState<(typeof previews)[number]>('receipt');
  const [busy, upload] = useState(false);
  if (query.error) return <Failure error={query.error} />;
  const profile = draft ?? query.data;
  if (!profile) return <Notice title="Loading print settings" />;
  const sample = printedBrand(profile, { document: preview }, true);
  function change(values: Partial<CompanyPrinting>) {
    if (!profile) return;
    edit({ ...profile, ...values });
    confirm(false);
    fail(undefined);
  }
  async function save() {
    if (!draft || saving || busy || !caps.permissions.includes('platform.company.update')) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onVerify();
      return;
    }
    pending(true);
    fail(undefined);
    try {
      await erp(
        generation,
        brandingPath,
        scope,
        {},
        { method: 'PATCH', body: companyPrintingSchema.parse(draft) },
      );
      await client.invalidateQueries({ predicate: (q) => q.queryKey.includes(brandingPath) });
      await query.refetch();
      edit(undefined);
      confirm(true);
    } catch (issue) {
      if (issue instanceof ApiError && issue.code === 'MFA_ASSURANCE_REQUIRED') onVerify();
      else fail(issue);
    } finally {
      pending(false);
    }
  }
  return (
    <div className="brand-page">
      <div className="stack">
        <Panel title="Company artwork">
          <fieldset className="brand-edit" disabled={saving}>
            <ReceiptBranding marks={profile} change={change} progress={upload} />
            <div className="brand-fields">
              <label>
                Workspace name
                <input
                  placeholder={company.legalName}
                  maxLength={54}
                  value={profile.displayName ?? ''}
                  onChange={(e) => {
                    change({ displayName: e.target.value });
                  }}
                />
              </label>
              <label>
                Document accent
                <input
                  type="color"
                  value={profile.accent ?? (isBangladesh ? '#007465' : '#235da6')}
                  onChange={(e) => {
                    change({ accent: e.target.value });
                  }}
                />
              </label>
              {(
                [
                  ['signatory', 'Authorised signatory', 42],
                  ['designation', 'Designation', 42],
                  ['contact', 'Address or contact line', 96],
                  ['footer', 'Footer message', 78],
                ] as const
              ).map(([key, label, n]) => (
                <label key={key}>
                  {label}
                  <input
                    value={profile[key]}
                    maxLength={n}
                    onChange={(e) => {
                      change({ [key]: e.target.value });
                    }}
                  />
                </label>
              ))}
              <label>
                Logo position
                <select
                  value={profile.position}
                  onChange={(e) => {
                    change({ position: e.target.value === 'right' ? 'right' : 'left' });
                  }}
                >
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </label>
              <label>
                Image size
                <select
                  value={profile.size}
                  onChange={(e) => {
                    change({ size: companyPrintingSchema.shape.size.parse(e.target.value) });
                  }}
                >
                  <option value="compact">Compact</option>
                  <option value="standard">Standard</option>
                  <option value="large">Large</option>
                </select>
              </label>
            </div>
            <label className="brand-check">
              <input
                type="checkbox"
                checked={profile.workspaceIdentity ?? false}
                onChange={(e) => {
                  change({ workspaceIdentity: e.target.checked });
                }}
              />
              Use company name and logo in the workspace
            </label>
            <DeviceIdentity />
            <small>
              Signed-in staff see this identity in the sidebar. Documents always show the registered
              company name.
            </small>
          </fieldset>
        </Panel>
        <Panel title="Automatic printing">
          <div className="brand-edit">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Logo</th>
                  <th>Signature</th>
                  <th>Stamp</th>
                </tr>
              </thead>
              <tbody>
                {kinds.map((k) => (
                  <tr key={k}>
                    <td>{names[k]}</td>
                    {(['logo', 'signature', 'stamp'] as const).map((m) => (
                      <td key={m}>
                        <input
                          type="checkbox"
                          disabled={saving}
                          aria-label={names[k] + ' ' + m}
                          checked={profile[k][m]}
                          onChange={(e) => {
                            change({ [k]: { ...profile[k], [m]: e.target.checked } });
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td>Financial reports</td>
                  <td>
                    <input
                      aria-label="Report logo"
                      type="checkbox"
                      disabled={saving}
                      checked={profile.reportLogo}
                      onChange={(e) => {
                        change({ reportLogo: e.target.checked });
                      }}
                    />
                  </td>
                  <td>—</td>
                  <td>—</td>
                </tr>
              </tbody>
            </table>
            <small>
              Only posted documents carry signatures and stamps. Reprints use the version active at
              posting. Earlier records use the first saved design.
            </small>
          </div>
        </Panel>
        {error !== undefined && error !== null && <Failure error={error} />}
        {saved && <Notice title="Company branding saved" />}
        <div className="brand-actions">
          <Button disabled={saving || busy || !draft} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save branding'}
          </Button>
          <Button
            variant="outline"
            disabled={!draft || saving}
            onClick={() => {
              edit(undefined);
              fail(undefined);
              void query.refetch();
            }}
          >
            Discard changes
          </Button>
        </div>
      </div>
      <Panel title="Print preview">
        <div className="brand-edit">
          <select
            aria-label="Preview document"
            value={preview}
            onChange={(e) => {
              show(previews.find((k) => k === e.target.value) ?? 'receipt');
            }}
          >
            {previews.map((k) => (
              <option key={k} value={k}>
                {names[k]}
              </option>
            ))}
          </select>
          <div
            className="brand-sample"
            style={{ borderTop: '4px solid ' + (profile.accent ?? 'var(--primary)') }}
          >
            <BrandLogo profile={sample} />
            <strong>{company.legalName}</strong>
            <h3 style={{ borderColor: profile.accent }}>
              {preview === 'receipt'
                ? 'Receipt'
                : preview === 'voucher'
                  ? transactionLabel('receipt')
                  : preview === 'report'
                    ? 'Account statement'
                    : 'Invoice'}
            </h3>
            <table className="brand-example">
              <thead>
                <tr>
                  <th>{preview === 'report' ? 'Account' : 'Description'}</th>
                  <th>Amount · {company.baseCurrency}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    {preview === 'report'
                      ? 'Receivables'
                      : preview === 'voucher'
                        ? 'Payment'
                        : 'Travel services'}
                  </td>
                  <td>1,500.00</td>
                </tr>
                <tr>
                  <td>{preview === 'report' ? 'Closing balance' : 'Total'}</td>
                  <td>1,500.00</td>
                </tr>
              </tbody>
            </table>
            <BrandEnd profile={{ ...sample, version: 1 }} />
          </div>
          <small>
            Preview only ·{' '}
            {profile.version ? 'Saved version ' + String(profile.version) : 'No saved design'}
          </small>
        </div>
      </Panel>
    </div>
  );
}
