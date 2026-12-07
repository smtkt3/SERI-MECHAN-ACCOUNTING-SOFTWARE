'use client';
import { permissionKey } from '@/entities/company-queries';

import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import type { AccountDto, OffsetPaginatedResult } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

export const label = (value: string) => value.replaceAll('_', ' ');

export function useMasterSave() {
  const { caps, generation, scope, profile, refreshAfterChange } = useCompany();
  const query = useQueryClient();
  const running = useRef(false);
  const [working, setWorking] = useState(false);
  const [mfa, setMfa] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');

  async function save(path: string, body: object, method = 'POST') {
    if (running.current) return false;
    if (caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return false;
    }
    running.current = true;
    setWorking(true);
    setError(undefined);
    setMessage('');
    try {
      await erp(generation, path, scope, {}, { method, body });
      await refreshAfterChange(path);
      setMessage('Changes saved.');
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return {
    save,
    working,
    feedback: (
      <>
        {Boolean(error) && <Failure error={error} />}
        {message && <Notice title={message} />}
        {mfa && (
          <Authenticator
            generation={generation}
            onClose={() => {
              setMfa(false);
            }}
            onVerified={async () => {
              await query.invalidateQueries({
                queryKey: permissionKey(generation, profile.id, scope),
              });
              setMfa(false);
            }}
          />
        )}
      </>
    ),
  };
}

export function AccountPicker({
  title,
  value,
  onChange,
  selectedLabel,
  classification,
  disabled = false,
}: {
  title: string;
  value: string;
  onChange: (id: string) => void;
  selectedLabel?: string;
  classification?: 'asset';
  disabled?: boolean;
}) {
  const [search, setSearch] = useState('');
  const accountQuery = useDebouncedValue(search.trim());
  const list = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    status: 'active',
    isPostingAccount: 'true',
    isControlAccount: 'false',
    ...(accountQuery && { search: accountQuery }),
    ...(classification && { classification }),
  });
  return (
    <div className="master-account-picker">
      <label>
        Find {title.toLowerCase()}
        <input disabled={disabled}
          type="search"
          value={search}
          maxLength={100}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
      </label>
      <label>
        {title}
        <select disabled={disabled}
          required
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="">Choose account</option>
          {value && !list.data?.items.some((item) => item.id === value) && (
            <option value={value}>{selectedLabel ?? 'Selected account'}</option>
          )}
          {list.data?.items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.code} · {item.name}
            </option>
          ))}
        </select>
      </label>
      {list.error && <Failure error={list.error} />}
    </div>
  );
}

export function PrintRegister() {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => {
        window.print();
      }}
    >
      <Printer size={15} /> Print displayed records
    </Button>
  );
}

export function RegisterTable({
  title,
  headings,
  children,
}: {
  title: string;
  headings: string[];
  children: ReactNode;
}) {
  return (
    <div className="table-region" tabIndex={0} aria-label={title}>
      <table>
        <thead>
          <tr>
            {headings.map((heading) => (
              <th key={heading}>{heading}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
