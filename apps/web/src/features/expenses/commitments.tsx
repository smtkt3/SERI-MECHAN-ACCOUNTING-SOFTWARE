'use client';
import { allowsSection, type ExpenseList } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { localDay, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { forecasts, sum } from './model';
import './expenses.css';
export const path = 'business/expenses';
export type Register = ExpenseList & { storage: boolean };
export function useExpenses(requested = true) {
  const { caps, generation } = useCompany();
  const access = caps.sectionAccess;
  const enabled =
    requested &&
    (!isBangladesh || companyRecords(generation)) &&
    caps.branchView?.companyWide !== false &&
    (!access || access.scope === 'company') &&
    allowsSection(access, '/payment-vouchers') &&
    allowsSection(access, '/calendar') &&
    ['accounting.ledger.read', 'accounting.account.read'].every((p) =>
      caps.permissions.includes(p),
    );
  const query = useCompanyQuery<Register>(path, {}, enabled);
  return { ...query, enabled };
}
export function Commitments({ base }: { base: string }) {
  const { company, timezone } = useCompany();
  const { enabled, data, error } = useExpenses();
  if (!enabled || error || !data?.plans.length) return null;
  return (
    <section className="expense-widget">
      <div className="expense-heading">
        <strong>Upcoming financial commitments</strong>
        <small>{company.baseCurrency} · Includes estimates</small>
      </div>
      <div className="expense-kpis">
        {Object.entries(forecasts(data.items, localDay(timezone))).map(([label, items]) => (
          <WorkspaceLink key={label} href={base + '/expenses?view=' + encodeURIComponent(label)}>
            <span>{label}</span>
            <b>{exact(sum(items).toFixed())}</b>
          </WorkspaceLink>
        ))}
      </div>
    </section>
  );
}
