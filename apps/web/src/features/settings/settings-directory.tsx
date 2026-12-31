'use client';

import { useState, useSyncExternalStore } from 'react';
import {
  BadgeCheck,
  BookOpenCheck,
  Calculator,
  ChartNoAxesCombined,
  ChevronRight,
  CircleDollarSign,
  FileCheck2,
  FileSliders,
  Globe2,
  Mail,
  KeyRound,
  MonitorPlay,
  Plane,
  ReceiptText,
  Search,
  Settings2,
  TicketCheck,
  UsersRound,
  WalletCards,
  Volume2,
  type LucideIcon,
} from 'lucide-react';
import { PageHeading } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

export interface SettingLink {
  path: string;
  title: string;
}

const categories = [
  'Company',
  'Users & security',
  'Accounting',
  'Business rules',
  'Communication',
  'API & integrations',
] as const;
type Category = (typeof categories)[number];
const entries: Record<string, [Category, LucideIcon, string]> = {
  '/settings/action-centre': [
    'Business rules',
    TicketCheck,
    'Issue priorities, assignments, reminders, owner email and source checks',
  ],
  '/settings/sounds': ['Communication', Volume2, 'Personal sounds, volume and quiet mode'],
  '/settings/sign-in': [
    'Users & security',
    KeyRound,
    'Password, devices, sign-ins and authenticator',
  ],
  '/settings/staff': ['Users & security', UsersRound, 'Staff directory and password resets'],
  '/payroll/settings': [
    'Users & security',
    WalletCards,
    'Statutory groups, salary accounts and payroll contributions',
  ],
  '/settings/client-demo': ['Company', MonitorPlay, 'Read-only dashboard with sample activity'],
  '/settings/integrations': [
    'API & integrations',
    Globe2,
    'Travel distribution, NDC and government services',
  ],
  '/settings/myinvois': [
    'API & integrations',
    FileCheck2,
    'Sandbox, production and the LHDN portal',
  ],
  '/settings/bd-vat': ['Accounting', Calculator, 'Bangladesh tax and VAT worksheets'],
  '/settings/email': [
    'Communication',
    Mail,
    'Sender accounts, reminders, templates and delivery limits',
  ],
  '/settings/receipt-pricing': [
    'Accounting',
    Calculator,
    'Pricing mode, display currency and exchange rates',
  ],
  '/settings/branding': [
    'Company',
    FileSliders,
    'Company logo, authorised signature, stamp and document layout',
  ],
  '/settings/bsplink': ['API & integrations', Plane, 'IATA portal and billing file receiver'],
  '/settings/sabre': ['API & integrations', Globe2, 'Connection status and Sabre Central'],
  '/readiness': ['Accounting', BookOpenCheck, 'Review setup and posting readiness'],
  '/settings/currencies': [
    'Accounting',
    CircleDollarSign,
    'Currencies, exchange rates and rate history',
  ],
  '/report-settings': [
    'Accounting',
    ChartNoAxesCombined,
    'Transaction defaults and posting mappings',
  ],
  '/voucher-builder': ['Accounting', FileSliders, 'Custom voucher types and fields'],
  '/settings/approval-rules': [
    'Business rules',
    BadgeCheck,
    'Approvers, email requests and fallback',
  ],
  '/settings/refund-posting-policy': [
    'Business rules',
    ReceiptText,
    'Ledger accounts, tax treatment and effective dates',
  ],
  '/settings/refund-rules': [
    'Business rules',
    TicketCheck,
    'Airline penalties, agency fees and evidence',
  ],
};

export function settingInfo(path: string) {
  return entries[path] ?? (['Accounting', WalletCards, 'Company preferences'] as const);
}

// A direct link can paint the directory before React can handle a search.
const subscribeToHydration = () => () => undefined;
const clientReady = () => true;
const serverReady = () => false;

export function SettingsDirectory({
  base,
  company,
  items,
}: {
  base: string;
  company: string;
  items: readonly SettingLink[];
}) {
  const [search, setSearch] = useState('');
  const ready = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const terms = search
    .toLowerCase()
    .split(/[\s/-]+/)
    .filter(Boolean);
  const matches = items.filter(({ path, title }) => {
    if (
      path === '/settings' ||
      (items.some((i) => i.path === '/settings/integrations') &&
        ['/settings/sabre', '/settings/bsplink', '/settings/myinvois'].includes(path))
    )
      return false;
    const [group, , detail] = settingInfo(path);
    const words = [
      title,
      group,
      detail,
      path.split('/').at(-1),
      path === '/settings/integrations'
        ? 'sabre bsp bsplink galileo travelport worldspan amadeus ' +
          (items.some((i) => i.path === '/settings/myinvois') ? 'myinvois lhdn' : 'nbr')
        : '',
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => words.includes(term));
  });
  return (
    <div className="stack" id="settings-overview">
      <PageHeading
        title="Settings"
        subtitle={company}
        icon={<Settings2 aria-hidden="true" />}
        actions={
          <label className="settings-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              placeholder="Find a setting"
              aria-label="Find a setting"
              disabled={!ready}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
        }
      />
      <div className="settings-directory">
        {categories.map((category) => {
          const group = matches.filter(({ path }) => settingInfo(path)[0] === category);
          if (!group.length) return null;
          return (
            <section key={category} className="settings-group">
              <h2>{category}</h2>
              {group.map(({ path, title }) => {
                const [, Icon, detail] = settingInfo(path);
                return (
                  <WorkspaceLink key={path} href={base + path} className="settings-entry">
                    <span className="settings-symbol">
                      <Icon size={19} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{title}</strong>
                      <small>{detail}</small>
                    </span>
                    <ChevronRight size={17} aria-hidden="true" />
                  </WorkspaceLink>
                );
              })}
            </section>
          );
        })}
      </div>
      {!matches.length && (
        <p className="settings-empty" role="status">
          {terms.length ? 'No matching settings.' : 'No settings are available for your role.'}
        </p>
      )}
    </div>
  );
}
