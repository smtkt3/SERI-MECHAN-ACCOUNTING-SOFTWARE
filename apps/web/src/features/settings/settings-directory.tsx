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
  KeyRound,
  MonitorPlay,
  Plane,
  ReceiptText,
  Search,
  Settings2,
  TicketCheck,
  UsersRound,
  WalletCards,
  type LucideIcon,
} from 'lucide-react';
import { PageHeading } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

export interface SettingLink {
  path: string;
  title: string;
}

const categories = [
  'People and access',
  'Connections and tax',
  'Accounting',
  'Approvals and refunds',
] as const;
type Category = (typeof categories)[number];
const entries: Record<string, [Category, LucideIcon, string]> = {
  '/settings/sign-in': [
    'People and access',
    KeyRound,
    'Password, devices, sign-ins and authenticator',
  ],
  '/settings/staff': ['People and access', UsersRound, 'Staff directory and password resets'],
  '/settings/client-demo': [
    'People and access',
    MonitorPlay,
    'Read-only dashboard with sample activity',
  ],
  '/settings/myinvois': [
    'Connections and tax',
    FileCheck2,
    'Sandbox, production and the LHDN portal',
  ],
  '/settings/bd-vat': ['Connections and tax', Calculator, 'Bangladesh tax and VAT worksheets'],
  '/settings/bsplink': ['Connections and tax', Plane, 'IATA portal and billing file receiver'],
  '/settings/sabre': ['Connections and tax', Globe2, 'Connection status and Sabre Central'],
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
    'Approvals and refunds',
    BadgeCheck,
    'Approvers, email requests and fallback',
  ],
  '/settings/refund-posting-policy': [
    'Approvals and refunds',
    ReceiptText,
    'Ledger accounts, tax treatment and effective dates',
  ],
  '/settings/refund-rules': [
    'Approvals and refunds',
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
  const term = search.trim().toLowerCase();
  const matches = items.filter(({ path, title }) => {
    if (path === '/settings') return false;
    const [group, , detail] = settingInfo(path);
    return [title, group, detail].join(' ').toLowerCase().includes(term);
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
          {term ? 'No matching settings.' : 'No settings are available for your role.'}
        </p>
      )}
    </div>
  );
}
