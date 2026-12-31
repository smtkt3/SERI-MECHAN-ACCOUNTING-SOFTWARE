'use client';
import { allowsSection, type CardRegister } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { accountingDay } from '@/shared/format';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { ticketPath } from './ticketing-data';
import './cards.css';
export function CardNotice({
  base,
  date,
  calendar = false,
}: {
  base: string;
  date?: string | null;
  calendar?: boolean;
}) {
  const { caps, generation, company } = useCompany();
  const access = caps.sectionAccess;
  const allowed =
    (!isBangladesh || companyRecords(generation)) &&
    caps.permissions.includes('accounting.ledger.read') &&
    caps.permissions.includes('travel.ticketing.collect') &&
    (!access ||
      (access.scope !== 'own' &&
        access.privateFields.includes('bankBalance') &&
        allowsSection(access, '/ticketing/new-receipt')));
  const { data } = useCompanyQuery<CardRegister>(ticketPath + '/cards', {}, allowed, () => 60000);
  if (!allowed || !data) return null;
  const items = data.items.filter(
    (x) => x.status === 'pending' && !x.payoutId && (!date || x.expectedDate === date),
  );
  const exceptions = data.items.filter((x) => x.status === 'dispute' || x.status === 'chargeback');
  if (!items.length && (calendar || !exceptions.length)) return null;
  const overdue = items.filter((x) => x.expectedDate < data.today).length;
  const days = Array.from(new Set(items.map((x) => x.expectedDate))).sort();
  const amount = (day?: string) =>
    company.baseCurrency +
    ' ' +
    items
      .filter((x) => !day || x.expectedDate === day)
      .reduce((v, x) => v.plus(x.net), dec('0'))
      .toFixed(2);
  const link = base + '/card-settlements';
  return (
    <section
      aria-label="Expected card settlements"
      className={'card-due' + (calendar ? ' in-agenda' : '')}
    >
      <WorkspaceLink className="text-link" href={link + (date ? '?date=' + date : '')}>
        Card settlements
      </WorkspaceLink>
      {items.length > 0 && (
        <span>
          {items.length} pending · Expected net <strong>{amount()}</strong>
        </span>
      )}
      {!!overdue && <strong className="card-late">{overdue} overdue</strong>}
      {!calendar && exceptions.length > 0 && <span>{exceptions.length} open cases</span>}
      {calendar &&
        days.slice(0, 6).map((day) => (
          <WorkspaceLink
            key={day}
            href={link + '?date=' + day}
            className={'card-day' + (day < data.today ? ' card-late' : '')}
          >
            <span>{accountingDay(day)}</span>
            <strong>{amount(day)}</strong>
          </WorkspaceLink>
        ))}
    </section>
  );
}
