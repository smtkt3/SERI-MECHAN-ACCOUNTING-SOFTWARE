import {
  accessPath,
  controlAreas,
  controlTitles,
  controlPermissions,
  controlAreaSchema,
  accessSections,
  allowsPage,
  allowsSection,
  type SectionAccess,
} from '@erp/contracts';
import { payrollAccess, settingsAccess } from '../features/workspace/permissions';
import { isBangladesh } from '../shared/edition';
import { mailPages } from '../shared/mail-folders';
import { settingsHref, settingsSectionKey } from '../shared/settings-routes';

export interface NavigationItem {
  title: string;
  path: string;
  permissions?: readonly string[];
}

type GroupTitle =
  | 'Mail Centre'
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
  { title: 'Mail Centre', paths: mailPages.map((f) => f.path) },
  {
    title: 'Ticketing',
    paths: ['/ticketing/compare', '/ticketing', '/ticketing/refund', '/ticketing/refund-compare'],
  },
  {
    title: 'Invoices',
    paths: ['/quotations', '/hotel-invoices', '/incentive-invoices', '/tax-invoices', '/services'],
  },
  {
    title: 'Collections',
    paths: ['/ticketing/new-receipt', '/receive-vouchers', '/collections', '/credits'],
  },
  {
    title: 'Expenses',
    paths: [
      '/expense-dashboard',
      '/expenses',
      '/payment-vouchers',
      '/payment-vouchers/supplier',
      '/expense-analysis',
      '/expense-templates',
    ],
  },
  {
    title: 'Banking',
    paths: [
      '/banking',
      '/card-settlements',
      '/contra-vouchers',
      '/cheque-deposit',
      '/cheque-payment',
      '/cheque-receive',
      '/bank-review',
      '/cash-book',
      '/daily-cash',
    ],
  },
  {
    title: 'Accounting',
    paths: ['/journals', '/posted', '/ledger', '/trial-balance', '/fixed-assets', '/close-review'],
  },
  {
    title: 'Payroll',
    paths: [
      '/payroll',
      '/payroll/employees',
      '/payroll/attendance',
      '/payroll/advances',
      '/payroll/new',
      '/payroll/payments',
      '/payroll/payslips',
      '/payroll/reports',
    ],
  },
  {
    title: 'Contacts',
    paths: [
      '/master-entry/agent',
      '/master-entry/supplier',
      '/master-entry/source',
      '/master-entry/customer',
      '/master-entry/hotel',
    ],
  },
  {
    title: 'Reports',
    paths: [
      '/ticket-dashboard',
      '/flown-statement',
      '/commission-tax',
      '/service-reports',
      '/general-statement',
      '/agent-statement',
      '/source-statement',
      '/balance-sheet',
      '/cash-flow',
      '/profit-leakage',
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
      '/settings/integrations',
      '/settings/action-centre',
      '/settings/sign-in',
      '/settings/sounds',
      '/settings/staff',
      '/settings/branding',
      '/settings/receipt-pricing',
      '/payroll/settings',
      '/settings/email',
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
  '/master-entry/agent': 'Agent Management',
  '/master-entry/customer': 'Customer Management',
  '/master-entry/supplier': 'Supplier Management',
  '/ticketing/new-receipt': 'Receive Voucher',
  '/receive-vouchers': 'Receive Voucher',
  '/payment-vouchers': 'Payment Voucher',
  '/payment-vouchers/supplier': 'Payment Voucher',
  '/services': 'Service Invoices',
  '/service-reports': 'Service Sales & Balances',
  '/voucher-builder': 'Voucher Management',
  '/settings': 'Settings',
};
const catalog = new Map<string, NavigationItem>();
catalog.set('/settings/action-centre', {
  title: 'Action Centre Settings',
  path: '/settings/action-centre',
  permissions: ['operations.exceptions.read', 'operations.exceptions.configure'],
});
catalog.set('/settings/integrations', {
  title: 'API & Integrations',
  path: '/settings/integrations',
  permissions: ['platform.company.read'],
});
catalog.set('/settings/sounds', { title: 'Sound & Notifications', path: '/settings/sounds' });
catalog.set('/banking', {
  title: 'Banking Overview',
  path: '/banking',
  permissions: ['accounting.ledger.read'],
});
catalog.set('/card-settlements', {
  title: 'Card Settlements',
  path: '/card-settlements',
  permissions: ['accounting.ledger.read', 'travel.ticketing.collect'],
});
catalog.set('/credits', {
  title: 'Customer & Agent Credits',
  path: '/credits',
  permissions: ['accounting.ledger.read'],
});
for (const area of controlAreas)
  catalog.set('/' + area, {
    title: controlTitles[area],
    path: '/' + area,
    permissions: controlPermissions(area),
  });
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
for (const [path, title] of [
  ['/expenses', 'Manage Expenses'],
  ['/expense-dashboard', 'Expense Dashboard'],
  ['/expense-templates', 'Categories & Templates'],
  ['/expense-analysis', 'Expense Analysis'],
] as const)
  catalog.set(path, {
    path,
    title,
    permissions: ['accounting.ledger.read', 'accounting.account.read'],
  });
catalog.set('/flown-statement', {
  title: 'Flown Statement',
  path: '/flown-statement',
  permissions: ['travel.reporting.read', 'travel.master.read', 'travel.ticketing.read'],
});
for (const { path, title, slug } of mailPages) {
  catalog.set(path, {
    path,
    title,
    permissions: [
      'travel.reporting.read',
      ...(['contacts', 'bulk'].includes(slug) ? ['travel.master.read'] : []),
    ],
  });
}
catalog.set('/settings/email', {
  path: '/settings/email',
  title: 'Email Management',
  permissions: ['travel.reporting.read'],
});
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
    if (path === '/banking') {
      const item = catalog.get(path);
      return item &&
        permissions.includes('accounting.ledger.read') &&
        allowsSection(access, '/cash-book') &&
        (!access || (access.scope !== 'own' && access.privateFields.includes('bankBalance')))
        ? [item]
        : [];
    }
    if (path === '/card-settlements') {
      const item = catalog.get(path);
      return item &&
        (!access ||
          (access.scope !== 'own' &&
            access.privateFields.includes('bankBalance') &&
            allowsSection(access, '/ticketing/new-receipt'))) &&
        (!bangladesh || records) &&
        permissions.includes('accounting.ledger.read') &&
        permissions.includes('travel.ticketing.collect')
        ? [item]
        : [];
    }
    if (path === '/credits') {
      const canSee =
        !access ||
        (access.scope === 'company' &&
          access.privateFields.includes('customerBalance') &&
          allowsSection(access, '/ticketing/new-receipt'));
      const item = catalog.get(path);
      return item &&
        canSee &&
        (!bangladesh || records) &&
        permissions.includes('accounting.ledger.read') &&
        (permissions.includes('travel.ticketing.collect') ||
          permissions.includes('accounting.journal.approve'))
        ? [item]
        : [];
    }
    const control = controlAreaSchema.safeParse(path.slice(1));
    if (control.success) {
      const item = catalog.get(path);
      if (
        access &&
        ((control.data === 'daily-cash'
          ? (access.scope !== 'company' && access.scope !== 'branch') ||
            !access.privateFields.includes('bankBalance')
          : access.scope !== 'company' || !!access.branchIds) ||
          !allowsSection(access, '/calendar') ||
          !(control.data === 'daily-cash'
            ? allowsSection(access, '/cash-book')
            : control.data === 'fixed-assets' && allowsSection(access, '/master-entry/asset')))
      )
        return [];
      return item?.permissions?.every((code) => permissions.includes(code)) ? [item] : [];
    }
    if (path === '/expenses' || path.startsWith('/expense-')) {
      if (
        access &&
        (access.scope !== 'company' ||
          !allowsSection(access, '/payment-vouchers') ||
          !allowsSection(access, '/calendar'))
      )
        return [];
      const expense = catalog.get(path);
      return expense?.permissions?.every((code) => permissions.includes(code)) ? [expense] : [];
    }
    if (path === '/flown-statement' && access) return [];
    if (access && (path === '/mail' || path.startsWith('/mail/') || path === '/settings/email'))
      return [];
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
    let items = group.paths
      .filter(
        (path) =>
          group.title !== 'Settings' ||
          permissions.includes('platform.company.read') ||
          path === '/payroll/settings',
      )
      .flatMap(visible);
    if (group.title === 'Contacts' && items.some((i) => i.path === '/master-entry/supplier'))
      items = items.filter((i) => i.path !== '/master-entry/source');
    if (group.title === 'Expenses') {
      const general = items.find((i) => i.path === '/payment-vouchers');
      const supplier = items.find((i) => i.path === '/payment-vouchers/supplier');
      const entry =
        general &&
        allowsSection(access, general.path, 'create') &&
        cash.every((p) => permissions.includes(p))
          ? { ...general, path: general.path + '/new' }
          : supplier &&
              permissions.includes('travel.master.read') &&
              allowsSection(access, supplier.path, 'create')
            ? { ...supplier, path: supplier.path + '-new' }
            : undefined;
      const register = general ?? supplier;
      items = items.flatMap((i) =>
        i === register
          ? [...(entry ? [entry] : []), { ...i, title: 'Payment Register' }]
          : i === supplier
            ? []
            : [i],
      );
    }
    if (group.title === 'Collections') {
      const collect = items.find(({ path }) => path === '/ticketing/new-receipt');
      const general = items.find(({ path }) => path === '/receive-vouchers');
      const canReceive =
        general &&
        cash.every((code) => permissions.includes(code)) &&
        allowsSection(access, general.path, 'create');
      const entry =
        collect ?? (canReceive ? { ...general, path: '/receive-vouchers/new' } : undefined);
      const register = collect
        ? { ...collect, path: '/ticketing/receipt-vouchers' }
        : (items.find(({ path }) => path === '/ticketing/receipt-vouchers') ?? general);
      items = [
        ...(entry ? [entry] : []),
        ...(register ? [{ ...register, title: 'Receive Register' }] : []),
        ...items.filter((item) => !isMoneyPage(item.path)),
      ];
    }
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
  ['Receive Voucher', '/ticketing/new-receipt', ['travel.ticketing.collect']],
  ['Refund', '/ticketing/refund-new', draft],
  ['Quotation', '/quotations/new', draft],
  ['Hotel Invoice', '/hotel-invoices/new', draft],
  ['Incentive Invoice', '/incentive-invoices/new', draft],
  ['Tax Invoice', '/tax-invoices/new', draft],
  ['Receive Voucher', '/receive-vouchers/new', cash],
  ['Payment Voucher', '/payment-vouchers/new', cash],
  [
    'Payment Voucher',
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
  const seen = new Set<string>();
  return createActions.flatMap(([title, path, needed]) => {
    const [section, action] = accessPath(path, access);
    if (
      !(paths.has(section) || paths.has(path)) ||
      !allowsPage(access, section, action) ||
      !needed.every((code) => permissions.includes(code)) ||
      seen.has(title)
    )
      return [];
    seen.add(title);
    return [{ title, path }];
  });
}

export function favoriteStorageKey(userId: string, base: string) {
  return ['erp-favorites-v1', userId, base].join(':');
}
export function isMoneyPage(path: string) {
  return [
    '/ticketing/new-receipt',
    '/ticketing/receipt-vouchers',
    '/receive-vouchers',
    '/receive-vouchers/new',
  ].includes(path);
}
function isFavoritePath(path: unknown): path is string {
  // Only a deliberately pinned type can retain its template key. Never retain a document ID.
  return (
    typeof path === 'string' &&
    (path === '' ||
      catalog.has(path) ||
      path === '/ticketing/receipt-vouchers' ||
      path === '/receive-vouchers/new' ||
      path === '/payment-vouchers/new' ||
      path === '/payment-vouchers/supplier-new' ||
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
  const home = items.find((item) => isMoneyPage(item.path));
  const payHome = items.find((item) => item.title === 'Payment Voucher');
  const resolved = new Set<string>();
  return paths.flatMap((path) => {
    const item =
      allowed.get(path) ??
      (isMoneyPage(path)
        ? home
        : ['/payment-vouchers', '/payment-vouchers/new', '/payment-vouchers/supplier'].includes(
              path,
            )
          ? payHome
          : undefined);
    if (!item || resolved.has(item.path)) return [];
    resolved.add(item.path);
    return [item];
  });
}
