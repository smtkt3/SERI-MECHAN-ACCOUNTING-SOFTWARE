import { allowsSection, type SectionAccess } from '@erp/contracts';
import WorkspaceLink from '@/shared/workspace-link';
import { inboxPermissions, settingsAccess } from '@/features/workspace/permissions';
import { useUrlFragment } from '@/shared/use-url-fragment';
import {
  Banknote,
  CalendarDays,
  Check,
  CodeXml,
  ChevronDown,
  ClipboardList,
  FileCheck2,
  Inbox,
  LayoutDashboard,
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
const calendar: NavigationItem = {
  title: 'Calendar',
  path: '/calendar',
  permissions: ['platform.company.read'],
};
const dashboard: NavigationItem = { title: 'Dashboard', path: '' };
const settings = {
  title: 'Settings',
  path: '/settings',
  permissions: ['platform.company.read'],
} satisfies NavigationItem;
const settingsOverview: NavigationItem = { ...settings, title: 'Overview' };
const currencySettings = {
  title: 'Currencies',
  path: '/settings/currencies',
  permissions: ['platform.company.read', 'accounting.currency.read'],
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
  permissions?: readonly string[];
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
      { title: 'Cash Flow', path: '/cash-flow', permissions: ['accounting.ledger.read'] },
      { title: 'Cash Book', path: '/cash-book', permissions: ['accounting.ledger.read'] },
      { title: 'Cash Customer', path: '/cash-customer', permissions: ['travel.reporting.read'] },
      {
        title: 'Income & Expense',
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
      {
        title: 'Ticket reporting',
        path: '/ticket-dashboard',
        permissions: ['travel.reporting.read'],
      },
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
    items: [
      {
        title: 'Users',
        path: '/user-access/register',
        permissions: ['identity.role.read', 'identity.invitation.read'],
      },
      { title: 'Roles', path: '/user-access/roles', permissions: ['identity.role.read'] },
      {
        title: 'Permissions',
        path: '/user-access/accessibility',
        permissions: [
          'identity.user.read',
          'identity.role.read',
          'identity.permission.read',
          'identity.role.assign',
        ],
      },
      {
        title: 'Activity log',
        path: '/user-access/history',
        permissions: ['identity.user.read', 'identity.role.assign', 'identity.role.read'],
      },
      { title: 'Events', path: '/user-access/events', permissions: ['identity.permission.read'] },
    ],
  },
  {
    title: settings.title,
    icon: Settings2,
    permissions: settings.permissions,
    items: [
      settingsOverview,
      currencySettings,
      { title: 'Staff', path: '/settings#staff' },
      { title: 'Account and sign-in', path: '/settings#sign-in' },
      {
        title: 'Refund posting policy',
        path: '/settings#refund-posting-policy',
        permissions: ['accounting.configuration.read'],
      },
      { title: 'Refund rules', path: '/settings#refund-rules' },
      accountingSettings,
      { title: 'MyInvois', path: '/settings#myinvois' },
      { title: 'BSPlink', path: '/settings#bsplink' },
      { title: 'Sabre', path: '/settings#sabre' },
      { title: 'Client walkthrough', path: '/settings#client-demo' },
    ],
  },
];

const items: NavigationItem[] = groups.flatMap((group) => group.items);

export function workspaceNavigationItem(route: string, id?: string): NavigationItem | undefined {
  if (route === 'payment-vouchers' && id?.startsWith('supplier')) return supplierPayments;
  if (route === 'settings') return id === 'currencies' ? currencySettings : settings;
  if (route === 'report-settings') return accountingSettings;
  if (route === 'exceptions') return exceptionInbox;
  if (route === 'calendar') return calendar;
  if (route === 'ticketing' && id === 'developer-hub') return developerHub;
  if (!route) return dashboard;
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
  access,
  roles,
  companyScoped,
  onExpandRail,
  onSectionNavigate,
}: {
  base: string;
  route: string;
  id?: string;
  permissions: readonly string[];
  access?: SectionAccess;
  roles: readonly string[];
  companyScoped: boolean;
  onExpandRail: () => void;
  onSectionNavigate: () => void;
}) {
  const current = workspaceNavigationItem(route, id);
  const fragment = useUrlFragment();
  const onSettingsOverview = current === settings;
  const { staffAdmin, canReadRefundRules } = settingsAccess(permissions, roles);
  return (
    <nav aria-label="Accounting navigation" className="workspace-navigation">
      {allowsSection(access, '/') && (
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
      )}
      {companyScoped &&
        allowsSection(access, calendar.path) &&
        permissions.includes('platform.company.read') && (
          <WorkspaceLink
            href={base + calendar.path}
            aria-label="Calendar"
            title="Calendar"
            className="workspace-nav-dashboard"
            aria-current={current === calendar ? 'page' : undefined}
          >
            <CalendarDays size={17} aria-hidden="true" /> <span>Calendar</span>
          </WorkspaceLink>
        )}
      {companyScoped &&
        allowsSection(access, exceptionInbox.path) &&
        inboxPermissions.some((permission) => permissions.includes(permission)) && (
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
          if (group.permissions?.some((code) => !permissions.includes(code))) return null;
          const entries =
            access && group.title === 'Voucher' ? [...group.items, supplierPayments] : group.items;
          const visible = entries
            .filter((item) => {
              if (item.path === '/settings#staff') return staffAdmin;
              if (item.path === '/settings#refund-rules') return canReadRefundRules;
              return true;
            })
            .map((item) =>
              !access &&
              item.path === '/payment-vouchers' &&
              !permissions.includes('accounting.ledger.read')
                ? supplierPayments
                : item,
            )
            .filter(
              (item) =>
                allowsSection(access, item.path) &&
                !item.permissions?.some((code) => !permissions.includes(code)),
            )
            .map((item) => ({ item }));
          if (visible.length === 0) return null;
          const activeItem =
            current === supplierPayments && permissions.includes('accounting.ledger.read')
              ? visible.find(({ item }) => item.path === '/payment-vouchers')?.item
              : onSettingsOverview && group.title === settings.title
                ? (visible.find(({ item }) => item.path === settings.path + fragment)?.item ??
                  settingsOverview)
                : current;
          const selected =
            visible.some(({ item }) => item === activeItem) ||
            (group.title === 'Reports' && route === 'ticket-dashboard' && Boolean(id));
          return (
            <details key={group.title} className="workspace-nav-group" open={selected}>
              <summary onClick={onExpandRail} title={group.title} aria-label={group.title}>
                <group.icon size={17} aria-hidden="true" />
                <span>{group.title}</span>
                <ChevronDown size={14} className="workspace-nav-chevron" aria-hidden="true" />
              </summary>
              <ul>
                {visible.map(({ item }) => {
                  const hash = item.path.split('#')[1];
                  const section =
                    hash ?? (item === settingsOverview ? 'settings-overview' : undefined);
                  const active = item === activeItem ? (hash ? 'location' : 'page') : undefined;
                  return (
                    <li key={item.title}>
                      {onSettingsOverview && section ? (
                        <a href={'#' + section} aria-current={active} onClick={onSectionNavigate}>
                          {item.title}
                        </a>
                      ) : (
                        <WorkspaceLink
                          warmOnIntent
                          href={
                            base +
                            (item.path === '/ticketing/new-receipt' &&
                            !allowsSection(access, item.path, 'create')
                              ? '/ticketing/receipt-vouchers'
                              : item.path)
                          }
                          aria-current={active}
                        >
                          {item.title}
                        </WorkspaceLink>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          );
        })}
      {companyScoped &&
        allowsSection(access, developerHub.path) &&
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
