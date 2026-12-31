'use client';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useRef, useState, type ReactNode } from 'react';
import { Printer } from 'lucide-react';
import type { AccountDto, OffsetPaginatedResult } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

export const label = (value: string) => value.replaceAll('_', ' ');

export function useMasterSave() {
  const { generation, scope, refreshAfterChange } = useCompany();
  const verification = useCommandVerification();
  const running = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');

  async function submit<Result>(
    path: string,
    send: () => Promise<Result>,
  ): Promise<false | { saved: Result }> {
    if (running.current || !verification.authorize()) return false;
    running.current = true;
    setWorking(true);
    setError(undefined);
    setMessage('');
    try {
      const result = await send();
      await refreshAfterChange(path);
      setMessage('Changes saved.');
      return { saved: result };
    } catch (cause) {
      if (!verification.promptFor(cause)) setError(cause);
      return false;
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return {
    save: (path: string, body: object, method = 'POST') =>
      submit(path, () => erp<unknown>(generation, path, scope, {}, { method, body })),
    saveAccount: (path: string, body: object, method: 'POST' | 'PATCH') =>
      submit(path, () => erp<AccountDto>(generation, path, scope, {}, { method, body })),
    working,
    feedback: (
      <>
        {verification.dialog}
        {Boolean(error) && <Failure error={error} />}
        {message && <Notice title={message} />}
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
  validationField,
}: {
  title: string;
  value: string;
  onChange: (id: string) => void;
  selectedLabel?: string;
  classification?: 'asset';
  disabled?: boolean;
  validationField?: string;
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
      <SearchSelect
        label={title}
        value={value}
        selectedLabel={selectedLabel ?? (value ? 'Selected account' : undefined)}
        placeholder="Choose account"
        searchHint="Account code or name"
        validationField={validationField}
        required
        disabled={disabled}
        pending={list.isFetching || search.trim() !== accountQuery}
        options={(list.data?.items ?? []).map(({ id, code, name }) => ({
          id,
          label: code + ' · ' + name,
        }))}
        onSearch={setSearch}
        onSelect={onChange}
      />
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
              <th data-print-action={heading === 'Actions' || undefined} key={heading}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
