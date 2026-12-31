'use client';

import type { TicketSourcingData } from '@erp/contracts';
import { ArrowRight, ChartPie } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Failure } from '@/shared/ui';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { allowed } from '../business-controls/model';
import { Distribution } from './supplier-distribution';

export function useSourcingAccess() {
  const { caps, scope, generation } = useCompany();
  return (
    !scope.viewBranch &&
    allowed(caps, 'collections') &&
    [
      'travel.ticketing.cost',
      'travel.master.read',
      'travel.ticketing.read',
      'travel.reporting.read',
      'accounting.account.read',
      'accounting.ledger.read',
    ].every((p) => caps.permissions.includes(p)) &&
    (!isBangladesh || companyRecords(generation))
  );
}
export function SourcingShortcut({ open }: { open: () => void }) {
  return (
    <button type="button" onClick={open} className="td-preview agent-card">
      <ChartPie size={18} />
      <strong>Ticket Sourcing</strong>
      <span>Purchases by supplier and source</span>
      <ArrowRight size={16} />
    </button>
  );
}
export function TicketSourcing({
  buyer,
  name,
  base,
  kind,
}: {
  buyer: string;
  name: string;
  base: string;
  kind: 'agent' | 'direct';
}) {
  const { company } = useCompany();
  const allowedHere = useSourcingAccess();
  const query = useCompanyQuery<TicketSourcingData>(
    'business/controls/collections',
    { sourcing: buyer },
    allowedHere,
  );
  if (!allowedHere) return null;
  if (query.error) return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (query.data?.buyer !== buyer || query.data.kind !== kind)
    return <div role="status">Checking ticket sources…</div>;
  return (
    <div className="supplier-centre">
      <Distribution
        data={query.data}
        base={base}
        currency={company.baseCurrency}
        supplier={name}
        refresh={() => void query.refetch()}
        fetching={query.isFetching}
      />
    </div>
  );
}
