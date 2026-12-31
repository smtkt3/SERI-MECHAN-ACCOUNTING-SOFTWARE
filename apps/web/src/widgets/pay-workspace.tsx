'use client';
import { type ReactNode, useTransition } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { List, Plus, Wallet } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { allowsSection, accessSections } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { MoneyHistory } from '@/features/receive-money/money-history';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import { companyRecords, isBangladesh } from '@/shared/edition';
import WorkspaceLink from '@/shared/workspace-link';
import { PageHeading } from '@/shared/ui';
import { navigationDestinations } from './workspace-destinations';
import './money-workspace.css';

const general = '/payment-vouchers',
  supplier = general + '/supplier';
interface Option {
  key: string;
  path: string;
  title: string;
  hint: string;
}
export function PayWorkspace({
  base,
  path,
  children,
}: {
  base: string;
  path: string;
  children: ReactNode;
}) {
  const { company, caps, generation, dirty } = useCompany();
  const router = useRouter();
  const key = useSearchParams().get('pay');
  const [loading, transition] = useTransition();
  if (!path.startsWith(general) && !key) return children;
  const { permissions, sectionAccess: access } = caps;
  const menu = navigationDestinations({
    permissions,
    roles: caps.roles,
    access,
    bangladesh: isBangladesh,
    records: companyRecords(generation),
  }).groups.flatMap((g) => g.items);
  const visible = (p: string) => menu.some((i) => i.path === p);
  const can = (p: string) => {
    const entry = accessSections.find((s) => s.path === p);
    return (
      !!entry && entry.requires.every((k) => permissions.includes(k)) && allowsSection(access, p)
    );
  };
  const types: Option[] = [];
  const tabs: { title: string; path: string }[] = [];
  if (can(general)) {
    tabs.push({ title: 'General payments', path: general });
    if (
      allowsSection(access, general, 'create') &&
      permissions.includes('accounting.journal.create') &&
      permissions.includes('accounting.account.read')
    ) {
      types.push({
        key: 'general',
        title: 'General payment',
        path: general + '/new',
        hint: 'Choose a funding account and enter one or more payments.',
      });
    }
  }
  if (can(supplier)) {
    tabs.push({ title: 'Supplier payments', path: supplier });
    if (allowsSection(access, supplier, 'create') && permissions.includes('travel.master.read'))
      types.splice(1, 0, {
        key: 'supplier',
        title: 'Supplier payment',
        path: supplier + '-new',
        hint: 'Select a supplier to settle posted bills in full or in part.',
      });
  }
  if (visible('/cheque-payment')) {
    tabs.push({ title: 'Cheques', path: '/cheque-payment' });
    if (
      allowsSection(access, '/cheque-payment', 'create') &&
      permissions.includes('accounting.journal.create')
    )
      types.push({
        key: 'cheque',
        title: 'Cheque payment',
        path: '/cheque-payment',
        hint: 'Record an issued cheque and track its status.',
      });
  }
  if (visible('/credits')) {
    tabs.push({ title: 'Credit returns', path: '/credits' });
    if (permissions.includes('travel.ticketing.collect'))
      for (const kind of ['Customer', 'Agent'])
        types.push({
          key: kind.toLowerCase(),
          title: kind + ' credit return',
          path: '/credits',
          hint: 'Choose available credit and request a payback for review.',
        });
  }
  const history = path === general || path === supplier || key === 'history';
  const selected =
    types.find((t) => t.path === path && t.key === key) ?? types.find((t) => t.path === path);
  const tab = path === supplier + '-new' ? supplier : path === general + '/new' ? general : path;
  const target = tabs.find((t) => t.path === tab);
  if (!target || (!history && !selected)) return children;
  const first =
    types.find(
      (t) =>
        t.path === path ||
        (path === general && t.key === 'general') ||
        (path === supplier && t.key === 'supplier'),
    ) ?? types[0];
  const entry = (t: Option) =>
    base + t.path + (['general', 'supplier'].includes(t.key) ? '' : '?pay=' + t.key);
  const url = (p: string) => base + p + (p.startsWith(general) ? '' : '?pay=history');
  return (
    <div
      className={
        'money-workspace pay-workspace stack ' + (history ? 'money-history' : 'money-create')
      }
      aria-busy={loading}
    >
      <PageHeading
        title={history ? 'Payment Register' : 'Payment Voucher'}
        icon={<Wallet size={22} aria-hidden />}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          history ? (
            first && (
              <Button asChild>
                <WorkspaceLink href={entry(first)}>
                  <Plus size={15} />
                  Payment Voucher
                </WorkspaceLink>
              </Button>
            )
          ) : (
            <Button variant="outline" asChild>
              <WorkspaceLink href={url(target.path)}>
                <List size={15} />
                Payment Register
              </WorkspaceLink>
            </Button>
          )
        }
      />
      {history ? (
        <nav className="money-tabs" aria-label="Payment register">
          {tabs.map((t) => (
            <WorkspaceLink
              key={t.path}
              href={url(t.path)}
              aria-current={path === t.path ? 'page' : undefined}
            >
              {t.title}
            </WorkspaceLink>
          ))}
        </nav>
      ) : (
        <div className="money-types">
          <label>
            Payment type
            <select
              value={selected?.key}
              disabled={loading}
              onChange={(e) => {
                const dest = types.find((t) => t.key === e.target.value);
                if (!dest || !confirmWorkspaceNavigation()) return;
                dirty(false);
                transition(() => {
                  router.push(entry(dest));
                });
              }}
            >
              {types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          <span>
            {key === 'expense' && path === general + '/new'
              ? 'Expense accounts only. Use Outstanding bills for an existing expense.'
              : selected?.hint}
          </span>
          {selected?.key === 'general' && visible('/expenses') && (
            <>
              {!caps.roles.includes('external_auditor') && (
                <WorkspaceLink href={base + '/expenses?new=once'} className="text-link">
                  <Plus size={15} /> Quick Expense
                </WorkspaceLink>
              )}
              <WorkspaceLink href={base + '/expenses?view=Outstanding'} className="text-link">
                Outstanding bills
              </WorkspaceLink>
            </>
          )}
        </div>
      )}
      {history && visible('/receipts-and-payments') && visible('/posted') && (
        <MoneyHistory base={base} />
      )}
      <div className="money-body" key={history ? path + '-history' : selected?.key}>
        {children}
      </div>
    </div>
  );
}
