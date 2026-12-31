'use client';
import { controlAreas, controlTitles, type ControlArea, type ControlResult } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { localDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { Banknote, HandCoins, Boxes, ChartNoAxesCombined } from 'lucide-react';
import { allowed, needsReview } from './model';
import './controls.css';
const glyph = {
  'daily-cash': Banknote,
  collections: HandCoins,
  'fixed-assets': Boxes,
  'profit-leakage': ChartNoAxesCombined,
};
function LinkItem({ base, area, inbox }: { base: string; area: ControlArea; inbox: boolean }) {
  const Icon = glyph[area];
  const { timezone } = useCompany();
  const asOf = localDay(timezone);
  const { data, error } = useCompanyQuery<ControlResult>(
    'business/controls/' + area,
    area === 'profit-leakage'
      ? { from: asOf.slice(0, 8) + '01', asOf }
      : area === 'daily-cash'
        ? { asOf }
        : {},
    inbox,
  );
  const count = data?.rows.filter((x) => needsReview(x, data.today)).length;
  return (
    <WorkspaceLink href={base + '/' + area + (inbox ? '?review=1' : '')}>
      <Icon size={16} />
      {controlTitles[area]}
      {inbox && <b>{error ? 'Unavailable' : (count ?? '…')}</b>}
    </WorkspaceLink>
  );
}
export function ControlLinks({ base, inbox = false }: { base: string; inbox?: boolean }) {
  const { caps, generation } = useCompany();
  const areas = controlAreas.filter((area) => allowed(caps, area));
  if (!areas.length || (isBangladesh && !companyRecords(generation))) return null;
  return (
    <nav className="control-links" aria-label="Finance controls">
      {inbox && <strong>Needs review</strong>}
      {areas.map((area) => (
        <LinkItem key={area} base={base} area={area} inbox={inbox} />
      ))}
    </nav>
  );
}
