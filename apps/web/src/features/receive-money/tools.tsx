'use client';
import { useId, useState } from 'react';
import {
  allowsSection,
  type AccountDto,
  type ContraAccount,
  type TicketLookups,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { z } from 'zod';

export function MoneyPayer({
  value,
  update,
  label = 'Received from',
}: {
  label?: string;
  value: string;
  update: (v: string) => void;
}) {
  const { caps } = useCompany();
  const list = useId();
  const query = useDebouncedValue(value.trim()).slice(0, 80);
  const read =
    caps.permissions.includes('travel.master.read') &&
    caps.permissions.includes('travel.ticketing.read');
  const permitted = (kind: string) =>
    allowsSection(caps.sectionAccess, '/master-entry/' + (kind === 'direct' ? 'customer' : kind));
  const data = useCompanyQuery<TicketLookups>(
    'travel/ticketing/lookups',
    query ? { search: query } : {},
    read && ['agent', 'direct', 'supplier'].some(permitted),
  );
  return (
    <label>
      <span className="voucher-required">{label}</span>
      <input
        name="party"
        autoComplete="off"
        aria-required="true"
        maxLength={160}
        value={value}
        placeholder="Search contacts or type a name"
        list={list}
        onChange={(e) => {
          update(e.target.value);
        }}
      />
      <datalist id={list}>
        {[...(data.data?.customers ?? []), ...(data.data?.suppliers ?? [])]
          .filter((p) => permitted(p.kind))
          .map((p) => (
            <option key={p.id} value={p.name}>
              {p.code} · {p.kind === 'direct' ? 'Customer' : p.kind}
            </option>
          ))}
      </datalist>
    </label>
  );
}

const template = z.object({ funding: z.uuid(), account: z.uuid() });
export function ReceiptTemplates({
  purpose,
  funding,
  account,
  disabled,
  onPick,
  fundingAccounts,
  choices,
}: {
  purpose: string;
  funding: string;
  account: string;
  disabled: boolean;
  onPick: (funding: string, account: AccountDto) => void;
  fundingAccounts: readonly ContraAccount[];
  choices: readonly AccountDto[];
}) {
  const { profile, scope, generation } = useCompany();
  const key = [
    'money-template-v1',
    profile.id,
    scope.tenantId,
    scope.companyId,
    scope.viewBranch,
    generation,
    purpose,
  ].join(':');
  const [status, announce] = useState('');
  const [saved, remember] = useState(() => {
    try {
      return template.safeParse(JSON.parse(sessionStorage.getItem(key) ?? 'null')).data;
    } catch {
      return undefined;
    }
  });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        title="Remember the two account choices in this tab"
        disabled={disabled || !funding || !account}
        onClick={() => {
          try {
            const pair = template.parse({ funding, account });
            sessionStorage.setItem(key, JSON.stringify(pair));
            remember(pair);
            announce('Account pair saved for this type in this tab.');
          } catch {
            announce('Could not save the account pair.');
          }
        }}
      >
        Save account template
      </Button>
      {saved && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            const selected = choices.find((row) => row.id === saved.account);
            if (selected && fundingAccounts.some((row) => row.id === saved.funding)) {
              onPick(saved.funding, selected);
              announce('Account pair applied.');
            } else announce('Search for the saved credit account or select an eligible pair.');
          }}
        >
          Use template
        </Button>
      )}
      {status && <span role="status">{status}</span>}
    </>
  );
}

// A proof reference can be compared later without sending a private bank document to an unrelated storage bucket.
export async function proofId(file: File) {
  if (!file.size || file.size > 10 * 1024 * 1024) throw Error('Size');
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return (
    'SHA256-' +
    Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
  );
}
export function ProofReference({
  value,
  change,
  busy,
  disabled,
}: {
  value: string;
  change: (v: string) => void;
  busy: (flag: boolean) => void;
  disabled: boolean;
}) {
  const [status, announce] = useState('');
  const [pending, loading] = useState(false);
  return (
    <details className="money-proof">
      <summary>Payment evidence{value ? ' · linked' : ''}</summary>
      <small>
        Keep the original privately. Only its verification code is saved with the voucher.
      </small>
      <input
        type="file"
        aria-label="Payment evidence file"
        accept="application/pdf,image/jpeg,image/png"
        disabled={disabled || pending}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          e.target.value = '';
          busy(true);
          loading(true);
          void proofId(file)
            .then((code) => {
              change(code);
              announce('Verification code ready.');
            })
            .catch(() => {
              announce('Choose a nonempty file up to 10 MB.');
            })
            .finally(() => {
              busy(false);
              loading(false);
            });
        }}
      />
      {value && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || pending}
          onClick={() => {
            change('');
            announce('');
          }}
        >
          Remove
        </Button>
      )}
      <span role="status">{pending ? 'Checking…' : status}</span>
    </details>
  );
}
export function VerifyEvidence({ reference }: { reference: string }) {
  const id = /SHA256-[a-f0-9]{64}/.exec(reference)?.[0];
  const [result, show] = useState('');
  if (!id) return null;
  return (
    <label>
      Verify original evidence
      <input
        type="file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          void proofId(file)
            .then((code) => {
              show(code === id ? 'Matches recorded proof' : 'File does not match');
            })
            .catch(() => {
              show('Check the file size.');
            });
        }}
      />
      <span role="status">{result}</span>
    </label>
  );
}
let printIntent: { base: string; id: string } | undefined;
export function requestPrint(base: string, id: string) {
  printIntent = { base, id };
}
export function consumePrint(base: string, id: string) {
  if (printIntent?.base !== base || printIntent.id !== id) return false;
  printIntent = undefined;
  return true;
}
