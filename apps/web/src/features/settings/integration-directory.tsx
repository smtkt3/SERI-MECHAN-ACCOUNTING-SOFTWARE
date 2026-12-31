'use client';
import { ArrowUpRight, Plane, Landmark, Globe2, Network, ScrollText } from 'lucide-react';
import WorkspaceLink from '@/shared/workspace-link';
import type { SettingLink } from './settings-directory';
import './integration-directory.css';

const partners = [
  ['Sabre', 'Reservations and ticket imports'],
  ['Amadeus', 'Reservations and ticketing'],
  ['Travelport · Galileo', 'Bookings and ticketing'],
  ['Worldspan', 'Distribution and reservations'],
  ['IATA BSPlink', 'Billing and settlement'],
  ['Airline Direct NDC', 'Direct airline offers and orders'],
  ['NDC Aggregators', 'Multi-airline offers and orders'],
] as const;
export function IntegrationDirectory({
  base,
  items,
  bd,
}: {
  base: string;
  items: readonly SettingLink[];
  bd: boolean;
}) {
  const can = (path: string) => items.some((i) => i.path === path);
  return (
    <div className="stack integration-shelf">
      {(bd || can('/settings/myinvois')) && (
        <section>
          <h2>
            <Landmark size={17} />
            Government &amp; compliance
          </h2>
          <div className="integration-grid">
            {bd ? (
              <article>
                <ScrollText />
                <div>
                  <strong>Bangladesh NBR</strong>
                  <small>Tax and VAT integration</small>
                </div>
                <span>Coming soon</span>
              </article>
            ) : (
              <WorkspaceLink href={base + '/settings/myinvois'}>
                <ScrollText />
                <div>
                  <strong>MyInvois</strong>
                  <small>Malaysia · Environment and LHDN portal</small>
                </div>
                <b>
                  Configure <ArrowUpRight size={14} />
                </b>
              </WorkspaceLink>
            )}
          </div>
        </section>
      )}
      <section>
        <h2>
          <Plane size={17} />
          Travel distribution &amp; settlement
        </h2>
        <div className="integration-grid">
          {partners.map(([name, description]) => (
            <article key={name}>
              {name.includes('NDC') ? <Network /> : <Globe2 />}
              <div>
                <strong>{name}</strong>
                <small>{description}</small>
              </div>
              <span>Coming soon</span>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
