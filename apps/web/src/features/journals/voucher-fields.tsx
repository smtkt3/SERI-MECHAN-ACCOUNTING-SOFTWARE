'use client';

import { useMemo } from 'react';
import type { AccountTreeNodeDto, FinancialYearDto, JournalWorkflowSummary } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay } from '@/shared/format';
import type { FormIssue } from '@/shared/form-validation';

export function voucherDateIssues(date: string, backdated: boolean, reason: string): FormIssue[] {
  if (!date) return [{ field: 'accountingDate', message: 'Choose the voucher date.' }];
  if (backdated && reason.trim().length < 10)
    return [
      { field: 'backdateReason', message: 'Explain the earlier date in at least 10 characters.' },
    ];
  return [];
}

export const amountHint =
  'Enter a positive amount with up to 16 whole digits and 4 decimal places.';

// Fetch labels only for saved lines outside the current choices. The tree never supplies selectable accounts.
export function useVoucherAccountNames(needed: boolean) {
  const { caps } = useCompany();
  const enabled = needed && caps.permissions.includes('accounting.account.read');
  const accounts = useCompanyQuery<{ items: readonly AccountTreeNodeDto[] }>(
    'accounting/accounts/tree',
    {},
    enabled,
  );
  const labels = useMemo(() => {
    const result = new Map<string, string>();
    const pending = [...(accounts.data?.items ?? [])];
    for (const account of pending) {
      result.set(account.id, account.code + ' · ' + account.name);
      pending.push(...account.children);
    }
    return result;
  }, [accounts.data]);
  return { labels, pending: enabled && accounts.isLoading };
}

export function useSavedAccountLabels(needed: boolean) {
  const { labels, pending } = useVoucherAccountNames(needed);
  return (id: string) => labels.get(id) ?? (pending ? 'Loading account…' : 'Account unavailable');
}

export function VoucherIdentity({
  workflow,
  date,
}: {
  workflow?: JournalWorkflowSummary;
  date: string;
}) {
  const { caps } = useCompany();
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find((item) => item.startDate <= date && date <= item.endDate);
  return (
    <div className="voucher-identity">
      <label>
        Voucher ID
        <input readOnly title={workflow?.id} value={workflow?.id ?? 'Assigned on save'} />
      </label>
      <label>
        Voucher no.
        <input readOnly value={workflow?.journalNumber ?? 'Assigned on posting'} />
      </label>
      <label>
        Fiscal year
        <input
          readOnly
          value={
            year
              ? year.code +
                ' · ' +
                accountingDay(year.startDate) +
                ' – ' +
                accountingDay(year.endDate)
              : !date
                ? 'Choose a date'
                : years.data
                  ? 'No fiscal year for this date'
                  : 'Resolved from accounting date'
          }
        />
      </label>
    </div>
  );
}
