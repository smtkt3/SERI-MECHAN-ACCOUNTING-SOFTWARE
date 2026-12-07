import WorkspaceLink from '@/shared/workspace-link';
import { inboxPermissions } from '@/features/workspace/permissions';
import {
  Banknote,
  Check,
  CodeXml,
  ChevronDown,
  ClipboardList,
  FileCheck2,
  Inbox,
  LayoutDashboard,
  LockKeyhole,
  Settings2,
  SquarePen,
  Ticket,
} from 'lucide-react';

interface NavigationItem {
  title: string;
  path: string;
  permissions?: readonly string[];
}

const supplierPayments: NavigationItem = {
  title: 'Supplier payments',
  path: '/payment-vouchers/supplier',
  permissions: ['travel.ticketing.read', 'travel.ticketing.cost', 'travel.ticketing.pay'],
};
const dashboard: NavigationItem = { title: 'Dashboard', path: '' };
const settings = {
  title: 'Settings',
  path: '/settings',
  permissions: ['platform.company.read'],
} satisfies NavigationItem;
const accountingSettings = {
  title: 'Accounting settings',
  path: '/report-settings',
  permissions: ['accounting.configuration.read'],
} satisfies NavigationItem;
const exceptionInbox = { title: 'Exception Inbox', path: '/exceptions' } satisfies NavigationItem;
const developerHub = {
  title: 'Developer Hub',
  path: '/ticketing/developer-hub',
  permissions: ['travel.ticketing.read', 'travel.ticketing.draft', 'travel.ticketing.cost'],
} satisfies NavigationItem;

const groups: readonly {
  title: string;
  icon: typeof Ticket;
  items: readonly NavigationItem[];
  showRestricted?: boolean;
}[] = [
  {
    title: 'Ticketing',
    icon: Ticket,
    items: [
      {
        title: 'Compare',
        path: '/ticketing/compare',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      { title: 'Receipt', path: '/ticketing', permissions: ['travel.ticketing.read'] },
      {
        title: 'Receipt Voucher',
        path: '/ticketing/new-receipt',
        permissions: ['travel.ticketing.read', 'travel.ticketing.collect'],
      },
      {
        title: 'Refund',
        path: '/ticketing/refund',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      {
        title: 'Refund Compare',
        path: '/ticketing/refund-compare',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      {
        title: 'Sabre Imports',
        path: '/ticketing/sabre',
        permissions: ['travel.ticketing.read'],
      },
    ],
  },
  {
    title: 'Voucher',
    icon: Banknote,
    items: [
      {
        title: 'Contra Voucher',
        path: '/contra-vouchers',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Hotel Invoice',
        path: '/hotel-invoices',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      {
        title: 'Incentive Invoice',
        path: '/incentive-invoices',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      { title: 'Journal Voucher', path: '/journals', permissions: ['accounting.ledger.read'] },
      {
        title: 'Payment Voucher',
        path: '/payment-vouchers',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Quotation',
        path: '/quotations',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      {
        title: 'Receive Voucher',
        path: '/receive-vouchers',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Tax Invoice',
        path: '/tax-invoices',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
    ],
  },
  {
    title: 'Cheque',
    icon: Check,
    items: [
      {
        title: 'Cheque Deposit',
        path: '/cheque-deposit',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Cheque Payment',
        path: '/cheque-payment',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Cheque Receive',
        path: '/cheque-receive',
        permissions: ['accounting.ledger.read'],
      },
    ],
  },
  {
    title: 'Reports',
    icon: ClipboardList,
    items: [
      {
        title: 'General Statement',
        path: '/general-statement',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Agent Statement',
        path: '/agent-statement',
        permissions: ['travel.reporting.read'],
      },
      { title: 'Balance Sheet', path: '/balance-sheet', permissions: ['accounting.ledger.read'] },
      { title: 'Cash Book', path: '/cash-book', permissions: ['accounting.ledger.read'] },
      { title: 'Cash Customer', path: '/cash-customer', permissions: ['travel.reporting.read'] },
      {
        title: 'Profit & Loss Statement',
        path: '/profit-loss',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Receipts and Payments',
        path: '/receipts-and-payments',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Source Statement',
        path: '/source-statement',
        permissions: ['travel.reporting.read'],
      },
      { title: 'Posted journals', path: '/posted', permissions: ['accounting.ledger.read'] },
      { title: 'General Ledger', path: '/ledger', permissions: ['accounting.ledger.read'] },
      { title: 'Trial Balance', path: '/trial-balance', permissions: ['accounting.ledger.read'] },
    ],
  },
  {
    title: 'Finance review',
    icon: FileCheck2,
    items: [
      { title: 'Approvals', path: '/approvals', permissions: ['accounting.journal.approve'] },
      {
        title: 'Accounting readiness',
        path: '/readiness',
        permissions: ['accounting.configuration.read'],
      },
      {
        title: 'BSP and airline reconciliation',
        path: '/airline-review',
        permissions: ['travel.ticketing.read', 'travel.ticketing.cost'],
      },
      {
        title: 'Bank and gateway matching',
        path: '/bank-review',
        permissions: ['accounting.ledger.read', 'accounting.account.read'],
      },
      {
        title: 'Month-end close',
        path: '/close-review',
        permissions: [
          'accounting.financial_year.read',
          'accounting.period.read',
          'accounting.ledger.read',
        ],
      },
    ],
  },
  {
    title: 'Master Entry',
    icon: SquarePen,
    items: [
      {
        title: 'Account',
        path: '/master-entry/account',
        permissions: ['accounting.account.read'],
      },
      { title: 'Agent Info', path: '/master-entry/agent', permissions: ['travel.master.read'] },
      {
        title: 'Asset Info',
        path: '/master-entry/asset',
        permissions: ['accounting.ledger.read'],
      },
      {
        title: 'Carriers Info',
        path: '/master-entry/carrier',
        permissions: ['travel.master.read'],
      },
      {
        title: 'Customer Info',
        path: '/master-entry/customer',
        permissions: ['travel.master.read'],
      },
      {
        title: 'Fiscal Year',
        path: '/master-entry/fiscal-year',
        permissions: ['accounting.financial_year.read'],
      },
      { title: 'Hotel Info', path: '/master-entry/hotel', permissions: ['travel.master.read'] },
      { title: 'Route Info', path: '/master-entry/route', permissions: ['travel.master.read'] },
      {
        title: 'Sectors Info',
        path: '/master-entry/sector',
        permissions: ['travel.master.read'],
      },
      {
        title: 'Sources Info',
        path: '/master-entry/source',
        permissions: ['travel.master.read'],
      },
    ],
  },
  {
    title: 'User Accessibility',
    icon: Settings2,
    showRestricted: true,
    items: [
      { title: 'Events', path: '/user-access/events', permissions: ['identity.permission.read'] },
      {
        title: 'Register',
        path: '/user-access/register',
        permissions: ['identity.role.read', 'identity.invitation.read'],
      },
      {
        title: 'Accessibility',
        path: '/user-access/accessibility',
        permissions: ['identity.user.read', 'identity.role.read', 'identity.permission.read'],
      },
    ],
  },
];

const items: NavigationItem[] = groups.flatMap((group) => group.items);

export function workspaceNavigationItem(route: string, id?: string): NavigationItem | undefined {
  if (route === 'payment-vouchers' && id?.startsWith('supplier')) return supplierPayments;
  if (route === 'settings') return settings;
  if (route === 'report-settings') return accountingSettings;
  if (route === 'exceptions') return exceptionInbox;
  if (route === 'ticketing' && id === 'developer-hub') return developerHub;
  if (!route || (route === 'ticket-dashboard' && !id)) return dashboard;
  const section = '/' + route;
  const selected =
    route === 'ticketing' && /^refund-(?:new(?:-[a-f0-9-]{36})?|[a-f0-9-]{36})$/.test(id ?? '')
      ? 'refund'
      : route === 'ticketing' && id === 'receipt-vouchers'
        ? 'new-receipt'
        : id;
  return (
    items.find((item) => item.path === section + (selected ? '/' + selected : '')) ??
    items.find((item) => item.path === section)
  );
}

export function WorkspaceNavigation({
  base,
  route,
  id,
  permissions,
  companyScoped,
  onExpandRail,
}: {
  base: string;
  route: string;
  id?: string;
  permissions: readonly string[];
  companyScoped: boolean;
  onExpandRail: () => void;
}) {
  const current = workspaceNavigationItem(route, id);
  return (
    <nav aria-label="Accounting navigation" className="workspace-navigation">
      <WorkspaceLink
        warmOnIntent={companyScoped}
        href={base}
        aria-label="Dashboard"
        title="Dashboard"
        className="workspace-nav-dashboard"
        aria-current={current === dashboard ? 'page' : undefined}
      >
        <LayoutDashboard size={17} aria-hidden="true" />
        <span>Dashboard</span>
      </WorkspaceLink>
      {companyScoped && inboxPermissions.some((permission) => permissions.includes(permission)) && (
        <WorkspaceLink
          warmOnIntent
          href={base + exceptionInbox.path}
          aria-label="Exception Inbox"
          title="Exception Inbox"
          className="workspace-nav-dashboard"
          aria-current={current === exceptionInbox ? 'page' : undefined}
        >
          <Inbox size={17} aria-hidden="true" /> <span>Exception Inbox</span>
        </WorkspaceLink>
      )}
      {companyScoped &&
        groups.map((group) => {
          const visible = group.items
            .map((item) =>
              item.path === '/payment-vouchers' && !permissions.includes('accounting.ledger.read')
                ? supplierPayments
                : item,
            )
            .map((item) => ({
              item,
              restricted: item.permissions?.some((code) => !permissions.includes(code)) ?? false,
            }))
            .filter(({ restricted }) => !restricted || group.showRestricted === true);
          if (visible.length === 0) return null;
          const selected =
            visible.some(({ item }) => item === current) ||
            (group.title === 'Reports' && route === 'ticket-dashboard' && Boolean(id));
          return (
            <details key={group.title} className="workspace-nav-group" open={selected}>
              <summary onClick={onExpandRail} title={group.title} aria-label={group.title}>
                <group.icon size={17} aria-hidden="true" />
                <span>{group.title}</span>
                <ChevronDown size={14} className="workspace-nav-chevron" aria-hidden="true" />
              </summary>
              <ul>
                {visible.map(({ item, restricted }) => (
                  <li key={item.title}>
                    <WorkspaceLink
                      warmOnIntent={!restricted}
                      href={base + item.path}
                      aria-current={item === current ? 'page' : undefined}
                      title={restricted ? 'Requires company user-management access' : undefined}
                    >
                      {item.title}
                      {restricted && (
                        <LockKeyhole className="workspace-nav-lock" size={13} aria-hidden="true" />
                      )}
                    </WorkspaceLink>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      {companyScoped &&
        settings.permissions.every((permission) => permissions.includes(permission)) && (
          <WorkspaceLink
            warmOnIntent
            href={base + settings.path}
            aria-label="Settings"
            title="Settings"
            className="workspace-nav-dashboard"
            aria-current={current === settings ? 'page' : undefined}
          >
            <Settings2 size={17} aria-hidden="true" /> <span>{settings.title}</span>
          </WorkspaceLink>
        )}
      {companyScoped &&
        developerHub.permissions.every((permission) => permissions.includes(permission)) && (
          <WorkspaceLink
            warmOnIntent
            href={base + developerHub.path}
            aria-label="Developer Hub"
            title="Developer Hub"
            className="workspace-nav-dashboard"
            aria-current={current === developerHub ? 'page' : undefined}
          >
            <CodeXml size={17} aria-hidden="true" /> <span>Developer Hub</span>
          </WorkspaceLink>
        )}
    </nav>
  );
}
