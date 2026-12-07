'use client';

import type { FinancialYearDto, JournalWorkflowSummary } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay } from '@/shared/format';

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
    <>
      <label>
        Voucher ID
        <input readOnly value={workflow?.id ?? 'Assigned on save'} />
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
              : years.data && date
                ? 'No fiscal year for this date'
                : 'Resolved from accounting date'
          }
        />
      </label>
    </>
  );
}
