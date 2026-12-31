import { type CashCustomerMatches, allowsSection } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { accountingDay, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { useCustomerSales, useCustomerAccess } from './customer-centre';
import { customerSummary, sum } from './customer-model';
import { useCredits } from './party-credits';

interface Props {
  matches: CashCustomerMatches['items'];
  selected: string;
  onSelect: (id: string) => void;
  base: string;
}
function Options({
  matches,
  selected,
  onSelect,
  details,
}: { details?: (id: string) => string } & Pick<Props, 'matches' | 'selected' | 'onSelect'>) {
  return (
    <>
      {matches.map((p) => (
        <button
          type="button"
          key={p.id}
          aria-pressed={selected === p.id}
          onClick={() => {
            onSelect(p.id);
          }}
        >
          <strong>
            {p.name} · {selected === p.id ? 'Selected payer' : 'Use as payer'}
          </strong>
          {details && <span>{details(p.id)}</span>}
        </button>
      ))}
    </>
  );
}
function WithSales(props: Props) {
  const { index, today, q } = useCustomerSales();
  const credits = useCredits();
  const money = !credits.isError && credits.data?.canManage ? credits.data : undefined;
  return (
    <Options
      {...props}
      details={(id) => {
        if (!q.data || q.error) return q.error ? 'History unavailable' : 'Checking history…';
        const s = customerSummary(index.get(id) ?? [], today);
        const credit = money
          ? sum(money.balances.filter((b) => b.partyId === id).map((b) => b.available))
          : undefined;
        return [
          String(s.bookings) + ' bookings',
          'Due ' + exact(s.outstanding),
          credit ? 'Credit ' + exact(credit) : '',
          s.previous ? 'Last travel ' + accountingDay(s.previous) : '',
        ]
          .filter(Boolean)
          .join(' · ');
      }}
    />
  );
}
export function CustomerRecognition(props: Props) {
  const { caps } = useCompany();
  const full = useCustomerAccess();
  return (
    <div className="customer-recognition">
      {full ? <WithSales {...props} /> : <Options {...props} />}
      {caps.permissions.includes('travel.master.manage') &&
        allowsSection(caps.sectionAccess, '/master-entry/customer', 'create') && (
          <WorkspaceLink
            className="text-link"
            target="_blank"
            rel="noreferrer"
            href={props.base + '/master-entry/customer?new=walk-in'}
          >
            Create separate customer ↗
          </WorkspaceLink>
        )}
    </div>
  );
}
