import { describe, expect, it } from 'vitest';
import {
  accessSections,
  emptyAccess,
  limitToBranches,
  branchAccessUpdateSchema,
  payrollPermissions,
  privacyKeys,
  type SectionAccess,
} from '@erp/contracts';
import {
  favoritePaths,
  favoriteStorageKey,
  navigationDestinations,
  quickCreate,
  resolveShortcuts,
  workspaceNavigationItem,
  type NavigationRights,
} from './workspace-destinations';

it.each([true, false])(
  'places payroll settings and operational pages in separate groups, BD %s',
  (bangladesh) => {
    const { groups } = menu({ bangladesh });
    expect(groups.find((g) => g.title === 'Payroll')?.items.map((i) => i.path)).toEqual([
      '/payroll',
      '/payroll/employees',
      '/payroll/attendance',
      '/payroll/advances',
      '/payroll/new',
      '/payroll/payments',
      '/payroll/payslips',
      '/payroll/reports',
    ]);
    expect(
      groups.find((g) => g.title === 'Settings')?.items.some((i) => i.path === '/payroll/settings'),
    ).toBe(true);
    expect(menu({ bangladesh, permissions: ['payroll.run.release'] }).paths).not.toContain(
      '/payroll/settings',
    );
  },
);
const all = [
  ...accessSections.flatMap((section) => section.requires),
  ...payrollPermissions,
  'travel.ticketing.draft',
  'operations.exceptions.configure',
  'accounting.journal.create',
];
it.each([false, true])(
  'only offers Action Centre Settings to a configurator, BD %s',
  (bangladesh) => {
    const rights = { bangladesh, records: bangladesh };
    const permissions = ['platform.company.read', 'operations.exceptions.read'];
    const reader = menu({ ...rights, permissions });
    expect(reader.paths).toContain('/exceptions');
    expect(reader.paths).not.toContain('/settings/action-centre');
    expect(
      menu({
        ...rights,
        permissions: [...permissions, 'operations.exceptions.configure'],
      }).paths,
    ).toContain('/settings/action-centre');
  },
);
function menu(options: Partial<NavigationRights> = {}) {
  const rights = {
    permissions: all,
    roles: ['company_admin'],
    bangladesh: false,
    records: false,
    ...options,
  };
  const { primary, groups } = navigationDestinations(rights);
  const pages = [...primary, ...groups.flatMap((group) => group.items)];
  return {
    pages,
    paths: pages.map((item) => item.path),
    groups,
    create: quickCreate(pages, rights.permissions, rights.access).map((item) => item.path),
  };
}

describe('workspace navigation', () => {
  it.each([false, true])(
    'allows reports under the assigned branch ceiling, BD=%s',
    (bangladesh) => {
      const company = menu({ bangladesh, records: true });
      expect(
        company.groups.find((g) => g.title === 'Master Entry')?.items.map((i) => i.path),
      ).toContain('/master-entry/branch');
      expect(company.paths).toContain('/trial-balance');
      expect(limitToBranches(undefined, null)).toBeUndefined();
      const staff = menu({ bangladesh, records: true, access: limitToBranches(undefined, ['hq']) });
      expect(staff.paths).toContain('/ticketing');
      expect(staff.paths).not.toContain('/master-entry/branch');
      expect(staff.paths).toContain('/trial-balance');
      expect(staff.paths).toContain('/cash-book');
      expect(staff.paths).toContain('/calendar');
      expect(staff.paths).not.toContain('/mail');
      expect(staff.paths).not.toContain('/settings/email');
      expect(menu({ access: limitToBranches(undefined, []) }).paths).not.toContain('/ticketing');
    },
  );

  it('intersects existing record scope and field privacy without granting new actions', () => {
    const original: SectionAccess = {
      ...emptyAccess(),
      scope: 'own',
      version: 8,
      sections: { '/ticketing': ['view'], '/cash-book': ['view'] },
    };
    const limited = limitToBranches(original, ['hq']);
    expect(limited?.scope).toBe('own');
    expect(limited?.privateFields).toEqual([]);
    expect(limited?.sections).toEqual({ '/ticketing': ['view'] });
    expect(limited?.receiptCollection).toBe(false);
    expect(limitToBranches(original, null)).toBe(original);
    const id = '01937000-0000-7000-8000-00000000000a';
    expect(
      branchAccessUpdateSchema.safeParse({
        version: 1,
        userId: id,
        branchIds: [id, id.toUpperCase()],
      }).success,
    ).toBe(false);
    expect(
      branchAccessUpdateSchema.safeParse({ version: 1, userId: id, branchIds: [id], companyId: id })
        .success,
    ).toBe(false);
  });
  it.each(['MY', 'BD'])(
    'keeps one destination per sidebar page and Staff Chat floating in %s',
    (edition) => {
      const bangladesh = edition === 'BD';
      const { paths, create } = menu({ bangladesh, records: bangladesh });
      // Chat has a section grant so access can be revoked independently of navigation.
      expect(accessSections.filter(({ path }) => path === '/chat')).toEqual([
        expect.objectContaining({ title: 'Staff chat', requires: ['platform.company.read'] }),
      ]);
      expect(paths).not.toContain('/chat');
      expect(create).not.toContain('/chat');
      // Both receipt permissions remain distinct even though there is one entry point.
      expect(paths).toContain('/ticketing/new-receipt');
      expect(paths).toContain('/ticketing/receipt-vouchers');
      expect(paths).not.toContain('/receive-vouchers');
      expect(workspaceNavigationItem('receive-vouchers', 'new')?.title).toBe('Receive Voucher');
      expect(paths.filter((p) => p.startsWith('/payment-vouchers'))).toEqual([
        '/payment-vouchers/new',
        '/payment-vouchers',
      ]);
      expect(create.filter((p) => p.startsWith('/payment-vouchers'))).toEqual([
        '/payment-vouchers/new',
      ]);
      expect(workspaceNavigationItem('payment-vouchers', 'supplier')?.title).toBe(
        'Payment Voucher',
      );
      expect(
        resolveShortcuts(
          ['/payment-vouchers/supplier', '/payment-vouchers'],
          menu({ bangladesh, records: bangladesh }).pages,
        ).map((i) => i.path),
      ).toEqual(['/payment-vouchers/new', '/payment-vouchers']);
      const expected = accessSections
        .filter(
          ({ path }) =>
            path !== '/chat' &&
            path !== '/receive-vouchers' &&
            path !== '/master-entry/source' &&
            path !== '/payment-vouchers/supplier',
        )
        .map(({ path }) => {
          if (path === '/payment-vouchers') return '/payment-vouchers/new';
          if (path === '/') return '';
          if (path === '/settings#payroll') return '/payroll/settings';
          if (bangladesh && path === '/settings#myinvois') return '/settings/bd-vat';
          return path.replace('/settings#', '/settings/');
        });
      expect(paths.sort()).toEqual(
        [
          ...expected,
          '/settings/integrations',
          '/settings/action-centre',
          '/settings/sounds',
          '/payment-vouchers',
          '/ticketing/receipt-vouchers',
          '/expense-dashboard',
          '/expenses',
          '/expense-templates',
          '/expense-analysis',
          '/banking',
          '/daily-cash',
          '/collections',
          '/credits',
          '/card-settlements',
          '/fixed-assets',
          '/profit-leakage',
          '/flown-statement',
          '/mail',
          ...[
            'compose',
            'drafts',
            'scheduled',
            'sent',
            'failed',
            'contacts',
            'bulk',
            'templates',
            'test-mailbox',
          ].map((folder) => '/mail/' + folder),
          '/settings/email',
          ...['employees', 'attendance', 'advances', 'new', 'payments', 'payslips', 'reports'].map(
            (id) => '/payroll/' + id,
          ),
        ].sort(),
      );
      expect(new Set(paths).size).toBe(paths.length);
    },
  );

  it.each([
    ['/master-entry/source', 'Sources Info'],
    ['/master-entry/supplier', 'Supplier Management'],
    ['/master-entry/customer', 'Customer Management'],
  ] as const)('shows %s only under Contacts with its own section grant', (path, title) => {
    const access: SectionAccess = {
      ...emptyAccess(),
      version: 1,
      privateFields:
        path === '/master-entry/supplier'
          ? ['supplierBalance']
          : path === '/master-entry/customer'
            ? ['customerBalance']
            : [],
      sections: { [path]: ['view'] },
    };
    const { groups, pages } = menu({ access });
    expect(groups.map((group) => group.title)).toEqual(['Contacts']);
    expect(resolveShortcuts([path], pages)).toMatchObject([{ path, title }]);
    expect(menu({ access, permissions: [] }).paths).not.toContain(path);
  });

  it('keeps the same business workflows in both editions with their own tax page', () => {
    const malaysia = menu();
    const bangladesh = menu({ bangladesh: true });
    const records = menu({ bangladesh: true, records: true });
    expect(records.paths).toEqual(
      malaysia.paths.map((path) => (path === '/settings/myinvois' ? '/settings/bd-vat' : path)),
    );
    expect(bangladesh.create).toEqual(malaysia.create);
    expect(records.paths).toContain('/credits');
    expect(bangladesh.paths).toEqual(
      records.paths.filter((path) => path !== '/credits' && path !== '/card-settlements'),
    );
    expect(records.create).toEqual(malaysia.create);
    expect(records.paths).toContain('/services');
    expect(records.paths).toContain('/payroll/employees');
    expect(records.paths).toContain('/payroll/settings');
    expect(
      menu({ bangladesh: true, records: true, permissions: ['accounting.ledger.read'] }).paths,
    ).not.toContain('/ledger');
  });

  it('does not offer unauthorised entry points or approvals to view-only staff', () => {
    const limited = menu({
      permissions: ['travel.ticketing.read', 'travel.reporting.read', 'accounting.ledger.read'],
    });
    expect(limited.paths).toContain('/ticketing');
    expect(limited.paths).not.toContain('/ticketing/refund');
    expect(limited.paths).not.toContain('/approvals');
    expect(limited.paths).not.toContain('/payroll');
    expect(limited.paths).not.toContain('/services');
    expect(limited.create).toEqual([]);
    expect(menu({ roles: [] }).paths).not.toContain('/settings/staff');
    expect(menu({ permissions: [] }).paths).toEqual(['']);
  });

  it('resolves individual settings destinations for the page title and recent pages', () => {
    expect(workspaceNavigationItem('settings')?.path).toBe('/settings');
    expect(workspaceNavigationItem('settings', 'bsplink')).toMatchObject({
      path: '/settings/bsplink',
      title: 'BSPlink',
    });
    expect(workspaceNavigationItem('settings', 'bd-vat')).toMatchObject({
      path: '/settings/bd-vat',
      title: 'Tax & VAT',
    });
    expect(workspaceNavigationItem('settings', 'unknown')).toBeUndefined();
  });

  it('preserves individual section grants without requiring or inheriting overview access', () => {
    const access: SectionAccess = {
      ...emptyAccess(),
      version: 1,
      sections: { '/settings#bsplink': ['view'], '/settings#myinvois': ['view'] },
    };
    expect(menu({ access }).paths).toEqual(['/settings/myinvois', '/settings/bsplink']);
    expect(menu({ access, bangladesh: true }).paths).toEqual([
      '/settings/bd-vat',
      '/settings/bsplink',
    ]);
    access.sections = { '/settings': ['view'] };
    expect(menu({ access }).paths).toEqual(['/settings', '/settings/integrations']);
    expect(menu({ access }).paths).not.toContain('/settings/myinvois');
    access.scope = 'own';
    access.sections = { '/settings#sign-in': ['view'], '/settings#staff': ['view'] };
    expect(menu({ access }).paths).toEqual(['/settings/sign-in', '/settings/sounds']);
  });

  it('migrates pinned settings and resolves them against current permissions', () => {
    expect(favoritePaths(JSON.stringify(['/settings#bd-vat', '/settings/bd-vat']))).toEqual([
      '/settings/bd-vat',
    ]);
    const paths = favoritePaths(
      JSON.stringify([
        '/settings#bsplink',
        '/settings/bsplink',
        '/settings#staff',
        '/settings#payroll',
        '/settings#unknown',
      ]),
    );
    expect(paths).toEqual(['/settings/bsplink', '/settings/staff', '/payroll/settings']);
    expect(resolveShortcuts(paths, menu({ roles: [] }).pages).map((item) => item.path)).toEqual([
      '/settings/bsplink',
      '/payroll/settings',
    ]);
  });

  it.each([false, true])(
    'merges only authorised receipt links and old pins, BD=%s',
    (bangladesh) => {
      const access: SectionAccess = {
        ...emptyAccess(),
        version: 1,
        privateFields: [...privacyKeys],
        sections: { '/receive-vouchers': ['view'] },
      };
      const ledger = menu({ access, bangladesh });
      expect(ledger.paths).toContain('/receive-vouchers');
      expect(ledger.create).toEqual([]);
      access.sections['/receive-vouchers']?.push('create');
      expect(menu({ access, bangladesh }).create).toEqual(['/receive-vouchers/new']);
      access.sections['/ticketing/new-receipt'] = ['view', 'create'];
      const both = menu({ access, bangladesh });
      expect(both.create).toEqual(['/ticketing/new-receipt']);
      expect(
        resolveShortcuts(['/receive-vouchers', '/ticketing/new-receipt'], both.pages).map(
          (item) => item.path,
        ),
      ).toEqual(['/ticketing/new-receipt']);
      expect(resolveShortcuts(['/receive-vouchers'], [])).toEqual([]);
    },
  );

  it('honours create, cost and direct-post scope and a voucher-only cashier', () => {
    const access: SectionAccess = {
      ...emptyAccess(),
      version: 1,
      privateFields: [...privacyKeys],
      sections: {
        '/ticketing': ['view', 'create'],
        '/ticketing/new-receipt': ['view'],
        '/payment-vouchers/supplier': ['view', 'create'],
      },
    };
    const scoped = menu({ access });
    expect(scoped.paths).toEqual([
      '/ticketing',
      '/ticketing/receipt-vouchers',
      '/credits',
      '/payment-vouchers/supplier-new',
      '/payment-vouchers/supplier',
      '/card-settlements',
    ]);
    expect(scoped.create).toEqual(['/payment-vouchers/supplier-new']);
    access.sections['/ticketing']?.push('post');
    access.sections['/ticketing/new-receipt']?.push('create');
    expect(menu({ access }).create).toEqual([
      '/ticketing/new-sale',
      '/ticketing/new-receipt',
      '/payment-vouchers/supplier-new',
    ]);
    access.privateFields = [];
    expect(menu({ access }).paths).not.toContain('/credits');
    expect(menu({ access }).create).toEqual(['/ticketing/new-receipt']);
    access.expiresAt = '2000-01-01T00:00:00Z';
    expect(menu({ access }).paths).toEqual([]);
    expect(menu({ access }).create).toEqual([]);
  });

  it('never turns document details or raw preference data into destinations', () => {
    const id = '01937000-0000-7000-8001-000000000001';
    expect(workspaceNavigationItem('ticketing', 'refund-' + id)?.path).toBe('/ticketing/refund');
    expect(workspaceNavigationItem('services', id)?.path).toBe('/services');
    expect(workspaceNavigationItem('journals', id)?.path).toBe('/journals');
    const raw = JSON.stringify([
      '/ticketing',
      '/payroll',
      '/ticketing/' + id,
      '/services/' + id + '/new',
      '/ledger?customer=name',
      '//bad',
      '/ticketing',
      22,
    ]);
    const paths = favoritePaths(raw);
    expect(paths).toEqual(['/ticketing', '/payroll']);
    expect(favoritePaths('{invalid')).toEqual([]);
    expect(
      resolveShortcuts(paths, menu({ permissions: ['travel.ticketing.read'] }).pages).map(
        (item) => item.path,
      ),
    ).toEqual(['/ticketing']);
    expect(favoriteStorageKey('a', '/workspace/one')).not.toBe(
      favoriteStorageKey('b', '/workspace/one'),
    );
    expect(favoriteStorageKey('a', '/workspace/one')).not.toBe(
      favoriteStorageKey('a', '/workspace/two'),
    );
  });
});
