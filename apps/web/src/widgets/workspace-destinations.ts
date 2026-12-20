import {
  accessPath,
  accessSections,
  allowsPage,
  allowsSection,
  type SectionAccess,
} from '@erp/contracts';
import { payrollAccess, settingsAccess } from '../features/workspace/permissions';
import { isBangladesh } from '../shared/edition';
import { settingsHref, settingsSectionKey } from '../shared/settings-routes';

export interface NavigationItem {
  title: string;
  path: string;
  permissions?: readonly string[];
}

type GroupTitle =
  | 'Ticketing'
  | 'Invoices'
  | 'Collections'
  | 'Expenses'
  | 'Banking'
  | 'Accounting'
  | 'Payroll'
  | 'Contacts'
  | 'Reports'
  | 'Master Entry'
  | 'User Accessibility'
  | 'Settings';
interface Group {
  title: GroupTitle;
  paths: string[];
}

// Shared route catalogue. Only the presentation order changes, never the server's access keys.
const groups: Group[] = [
  {
    title: 'Ticketing',
    paths: ['/ticketing/compare', '/ticketing', '/ticketing/refund', '/ticketing/refund-compare'],
  },
  {
    title: 'Invoices',
    paths: ['/quotations', '/hotel-invoices', '/incentive-invoices', '/tax-invoices', '/services'],
  },
  { title: 'Collections', paths: ['/ticketing/new-receipt', '/receive-vouchers'] },
  { title: 'Expenses', paths: ['/payment-vouchers', '/payment-vouchers/supplier'] },
  {
    title: 'Banking',
    paths: [
      '/contra-vouchers',
      '/cheque-deposit',
      '/cheque-payment',
      '/cheque-receive',
      '/bank-review',
      '/cash-book',
    ],
  },
  {
    title: 'Accounting',
    paths: ['/journals', '/posted', '/ledger', '/trial-balance', '/close-review'],
  },
  {
    title: 'Payroll',
    paths: [
      '/payroll',
      '/payroll/employees',
      '/payroll/attendance',
      '/payroll/advances',
      '/payroll/commission',
      '/payroll/new',
      '/payroll/payments',
      '/payroll/payslips',
      '/payroll/reports',
      '/payroll/settings',
    ],
  },
  {
    title: 'Contacts',
    paths: ['/master-entry/agent', '/master-entry/customer', '/master-entry/hotel'],
  },
  {
    title: 'Reports',
    paths: [
      '/ticket-dashboard',
      '/service-reports',
      '/general-statement',
      '/agent-statement',
      '/source-statement',
      '/balance-sheet',
      '/cash-flow',
      '/cash-customer',
      '/profit-loss',
      '/receipts-and-payments',
    ],
  },
  {
    title: 'Master Entry',
    paths: [
      '/master-entry/account',
      '/master-entry/asset',
      '/master-entry/branch',
      '/master-entry/carrier',
      '/master-entry/fiscal-year',
      '/master-entry/route',
      '/master-entry/sector',
      '/master-entry/source',
      '/master-entry/supplier',
    ],
  },
  {
    title: 'User Accessibility',
    paths: [
      '/user-access/register',
      '/user-access/roles',
      '/user-access/accessibility',
      '/user-access/history',
      '/user-access/events',
    ],
  },
  {
    title: 'Settings',
    paths: [
      '/settings',
      '/settings/sign-in',
      '/settings/staff',
      '/settings/client-demo',
      '/readiness',
      '/settings/currencies',
      '/report-settings',
      '/voucher-builder',
      '/settings/approval-rules',
      '/settings/refund-posting-policy',
      '/settings/refund-rules',
      '/settings/myinvois',
      '/settings/bsplink',
      '/settings/sabre',
    ],
  },
];
export interface NavigationGroup {
  title: GroupTitle;
  items: NavigationItem[];
}
const titles: Record<string, string> = {
  '/services': 'Service Invoices',
  '/service-reports': 'Service Sales & Balances',
  '/voucher-builder': 'Voucher Management',
  '/settings': 'Settings',
};
const catalog = new Map<string, NavigationItem>();
for (const { path, title, requires } of accessSections) {
  const href = settingsHref(path, false);
  catalog.set(href, {
    path: href === '/' ? '' : href,
    title: titles[path] ?? title,
    permissions: requires,
  });
  if (path === '/settings#myinvois') {
    const vat = settingsHref(path, true);
    catalog.set(vat, { path: vat, title: 'Tax & VAT', permissions: requires });
  }
}
// Payroll has independent rights. The employees page shares the payroll section.
catalog.set('/payroll', { title: 'Payroll Dashboard', path: '/payroll' });
for (const [slug, title] of Object.entries({
  employees: 'Employee Info',
  attendance: 'Attendance & Leave',
  advances: 'Salary Advance',
  commission: 'Commission',
  new: 'Process Payroll',
  payments: 'Salary Payment',
  payslips: 'Payslips',
  reports: 'Payroll Reports',
})) {
  const path = '/payroll/' + slug;
  catalog.set(path, { title, path });
}
catalog.set('/payroll/settings', { title: 'Payroll Settings', path: '/payroll/settings' });

export function workspaceNavigationItem(route: string, id?: string) {
  if (!route) return catalog.get('/');
  if (route === 'settings' && id) return catalog.get(settingsHref('/settings/' + id, isBangladesh));
  if (route === 'payment-vouchers' && id?.startsWith('supplier'))
    return catalog.get('/payment-vouchers/supplier');
  if (route === 'ticketing' && /^refund-(?:new(?:-[a-f0-9-]{36})?|[a-f0-9-]{36})$/.test(id ?? ''))
    return catalog.get('/ticketing/refund');
  if (route === 'ticketing' && id === 'receipt-vouchers')
    return catalog.get('/ticketing/new-receipt');
  const section = '/' + route;
  return (id ? catalog.get(section + '/' + id) : undefined) ?? catalog.get(section);
}

export interface NavigationRights {
  permissions: readonly string[];
  roles: readonly string[];
  access?: SectionAccess;
  bangladesh: boolean;
  records: boolean;
}

export function navigationDestinations({
  permissions,
  roles,
  access,
  bangladesh,
  records,
}: NavigationRights) {
  const { staffAdmin, canReadRefundRules } = settingsAccess(permissions, roles);
  const { canOpenPayroll, canConfigurePayroll } = payrollAccess(permissions);
  function visible(destination: string): NavigationItem[] {
    const path = settingsHref(destination, bangladesh);
    const item = catalog.get(path);
    if (!item || item.permissions?.some((code) => !permissions.includes(code))) return [];
    const section = path.startsWith('/payroll') ? accessPath(path)[0] : settingsSectionKey(path);
    if (!allowsSection(access, section)) return [];
    if (path === '/settings/staff' && !staffAdmin) return [];
    if (path === '/settings/refund-rules' && !canReadRefundRules) return [];
    if (
      path.startsWith('/payroll/') &&
      !canConfigurePayroll &&
      !['/payroll/advances', '/payroll/payments', '/payroll/reports'].includes(path)
    )
      return [];
    if (
      path === '/payroll/new' &&
      (!permissions.includes('payroll.run.prepare') || !allowsSection(access, '/payroll', 'create'))
    )
      return [];
    if (bangladesh && records) {
      if (path === '/ledger' && !permissions.includes('accounting.account.read')) return [];
    }
    if (path === '/settings/sign-in') return [{ ...item, title: 'Account & Security' }];
    if (path === '/settings') return [{ ...item, title: 'Overview' }];
    if (path === '/ticketing/new-receipt' && !allowsSection(access, path, 'create'))
      return [{ ...item, path: '/ticketing/receipt-vouchers' }];
    return [item];
  }
  const destinations: NavigationGroup[] = [];
  for (const group of groups) {
    if (group.title === 'Payroll' && !canOpenPayroll) continue;
    if (group.title === 'Settings' && !permissions.includes('platform.company.read')) continue;
    const items = group.paths.flatMap(visible);
    if (items.length) destinations.push({ title: group.title, items });
  }
  const primary = ['/', '/calendar', '/exceptions', '/approvals'].flatMap(visible);
  return { primary, groups: destinations };
}

// Intersect explicit form permissions with the authorised menu. Creation does not imply posting.
const draft = ['travel.ticketing.draft'];
const journal = ['accounting.journal.create'];
const cash = [...journal, 'accounting.account.read'];
const createActions: [string, string, string[]][] = [
  ['New Receipt', '/ticketing/new-sale', [...draft, 'travel.ticketing.cost']],
  ['Receipt Voucher', '/ticketing/new-receipt', ['travel.ticketing.collect']],
  ['Refund', '/ticketing/refund-new', draft],
  ['Quotation', '/quotations/new', draft],
  ['Hotel Invoice', '/hotel-invoices/new', draft],
  ['Incentive Invoice', '/incentive-invoices/new', draft],
  ['Tax Invoice', '/tax-invoices/new', draft],
  ['Receive Voucher', '/receive-vouchers/new', cash],
  ['Payment Voucher', '/payment-vouchers/new', cash],
  [
    'Supplier payment',
    '/payment-vouchers/supplier-new',
    ['travel.master.read', 'travel.ticketing.pay'],
  ],
  ['Contra Voucher', '/contra-vouchers/new', cash],
  ['Journal Voucher', '/journals/new', journal],
  ['Voucher type', '/voucher-builder/new', ['accounting.posting_config.manage']],
];
export function quickCreate(
  items: readonly NavigationItem[],
  permissions: readonly string[],
  access?: SectionAccess,
) {
  const paths = new Set(items.map(({ path }) => path));
  return createActions.flatMap(([title, path, needed]) => {
    const [section, action] = accessPath(path, access);
    if (
      !paths.has(section) ||
      !allowsPage(access, section, action) ||
      !needed.every((code) => permissions.includes(code))
    )
      return [];
    return [{ title, path }];
  });
}

export function favoriteStorageKey(userId: string, base: string) {
  return ['erp-favorites-v1', userId, base].join(':');
}
function isFavoritePath(path: unknown): path is string {
  // Only a deliberately pinned type can retain its template key. Never retain a document ID.
  return (
    typeof path === 'string' &&
    (path === '' ||
      catalog.has(path) ||
      path === '/ticketing/receipt-vouchers' ||
      /^\/services\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(path))
  );
}
export function favoritePaths(raw: string | null) {
  if (!raw || raw.length > 16384) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) {
      // Upgrade pinned settings from the previous single-page layout before deduplication.
      const paths = value
        .filter((path): path is string => typeof path === 'string')
        .map((path) => settingsHref(path, isBangladesh))
        .filter(isFavoritePath);
      return [...new Set(paths)];
    }
  } catch {
    // Ignore invalid or unsupported preference data.
  }
  return [];
}
export function resolveShortcuts(paths: readonly string[], items: readonly NavigationItem[]) {
  const allowed = new Map(items.map((item) => [item.path, item]));
  return paths.flatMap((path) => {
    const item = allowed.get(path);
    return item ? [item] : [];
  });
}
