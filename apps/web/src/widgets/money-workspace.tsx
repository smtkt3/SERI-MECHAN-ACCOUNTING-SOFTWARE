'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useTransition } from 'react';
import { Landmark, List, Plus, History } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { MoneyHistory } from '@/features/receive-money/money-history';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { PageHeading } from '@/shared/ui';
import { companyRecords, isBangladesh } from '@/shared/edition';
import {
  ledgerEntry,
  ledgerHistory,
  ledgerType,
  ledgerTypes,
  moneyOptions,
  ticketEntry,
  ticketHistory,
} from '@/features/receive-money/options';
import { navigationDestinations } from './workspace-destinations';
import './money-workspace.css';

export function MoneyWorkspace({
  base,
  path,
  children,
}: {
  base: string;
  path: string;
  children: ReactNode;
}) {
  const { company, caps, generation, dirty } = useCompany();
  const params = useSearchParams();
  const router = useRouter();
  const [loading, transition] = useTransition();
  const key = params.get('receive');
  const history =
    path === ledgerHistory ||
    path === ticketHistory ||
    (key === 'history' && (path === '/cheque-receive' || path === '/credits'));
  if (!history && path !== ledgerEntry && path !== ticketEntry && !key) return children;
  const rights = {
    permissions: caps.permissions,
    roles: caps.roles,
    access: caps.sectionAccess,
    bangladesh: isBangladesh,
    records: companyRecords(generation),
  };
  const menu = navigationDestinations(rights).groups.flatMap((g) => g.items);
  const visible = (p: string) => menu.some((i) => i.path === p);
  const credits = visible('/credits');
  const choices = moneyOptions(caps.permissions, caps.sectionAccess, credits);
  const selected =
    choices.types.find((t) => t.path === path && t.key === key) ??
    choices.types.find((t) => t.path === path);
  if (!history && !selected) return children;
  const ledger = path === ledgerEntry;
  const list = ledger
    ? ledgerHistory
    : path === ticketEntry
      ? ticketHistory
      : path + '?receive=history';
  const first =
    choices.types.find(
      (x) =>
        x.path ===
        (path === ledgerHistory ? ledgerEntry : path === ticketHistory ? ticketEntry : path),
    ) ?? choices.types[0];
  const entryUrl = (x: { path: string; key: string }) =>
    base + x.path + (['collection', 'general'].includes(x.key) ? '' : '?receive=' + x.key);
  const tip = ledger
    ? ledgerTypes[ledgerType(key)].hint
    : selected?.key === 'advance'
      ? 'Keep funds available for a future receipt or return.'
      : 'Find an open receipt by number, PNR or payer.';
  const switchTo = (url: string) => {
    if (!confirmWorkspaceNavigation()) return;
    dirty(false);
    transition(() => {
      router.push(url);
    });
  };
  const filter = path === ticketEntry && caps.permissions.includes('travel.master.read');
  const payer = filter && (key === 'agent' || key === 'direct') ? key : 'collection';
  const purpose = ledgerType(key);
  return (
    <div
      className={'money-workspace stack ' + (history ? 'money-history' : 'money-create')}
      aria-busy={loading}
    >
      <PageHeading
        title={history ? 'Receive Register' : 'Receive Voucher'}
        icon={<Landmark size={22} aria-hidden />}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          history ? (
            first && (
              <Button asChild>
                <WorkspaceLink href={entryUrl(first)}>
                  <Plus size={15} />
                  Receive Voucher
                </WorkspaceLink>
              </Button>
            )
          ) : (
            <>
              {path === ticketEntry && (
                <WorkspaceLink className="text-link" href={base + ticketHistory + '?drafts=me'}>
                  <History size={15} /> Saved drafts
                </WorkspaceLink>
              )}
              <Button asChild variant="outline">
                <WorkspaceLink href={base + list}>
                  <List size={15} />
                  Receive Register
                </WorkspaceLink>
              </Button>
            </>
          )
        }
      />
      {history ? (
        <nav className="money-tabs" aria-label="Receive register">
          {choices.history.map((item) => (
            <WorkspaceLink
              key={item.path}
              aria-current={item.path === path ? 'page' : undefined}
              href={
                base +
                item.path +
                (item.path === '/credits' || item.path === '/cheque-receive'
                  ? '?receive=history'
                  : '')
              }
            >
              {item.title}
            </WorkspaceLink>
          ))}
        </nav>
      ) : (
        <div className="money-types">
          <label>
            Receive type
            <select
              value={selected?.key}
              disabled={loading}
              onChange={(e) => {
                const dest = choices.types.find((t) => t.key === e.target.value);
                if (dest) switchTo(entryUrl(dest));
              }}
            >
              {choices.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          {filter && (
            <label>
              Payer
              <select
                value={payer}
                disabled={loading}
                onChange={(e) => {
                  switchTo(entryUrl({ path: ticketEntry, key: e.target.value }));
                }}
              >
                <option value="collection">All payers</option>
                <option value="agent">Agents</option>
                <option value="direct">Customers</option>
              </select>
            </label>
          )}
          {ledger && (
            <label>
              Receipt purpose
              <select
                value={purpose}
                disabled={loading}
                onChange={(e) => {
                  switchTo(entryUrl({ path: ledgerEntry, key: e.target.value }));
                }}
              >
                {Object.entries(ledgerTypes).map(([id, option]) => (
                  <option key={id} value={id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span>{tip}</span>
          {choices.history.some((x) => x.path === '/credits') && path === ticketEntry && (
            <WorkspaceLink className="text-link" href={base + '/credits'}>
              Customer &amp; agent credits
            </WorkspaceLink>
          )}
        </div>
      )}
      {history && visible('/receipts-and-payments') && visible('/posted') && (
        <MoneyHistory base={base} />
      )}
      <div
        key={history ? path + '-history' : ledger ? purpose : path === ticketEntry ? payer : path}
        className="money-body"
      >
        {children}
      </div>
    </div>
  );
}
