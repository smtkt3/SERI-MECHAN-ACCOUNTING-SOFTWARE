import { describe, expect, it } from 'vitest';
import {
  accessSections,
  emptyAccess,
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

const all = [
  ...accessSections.flatMap((section) => section.requires),
  ...payrollPermissions,
  'travel.ticketing.draft',
  'accounting.journal.create',
];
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
  it('keeps every active section and only one destination per page', () => {
    const { paths } = menu();
    const expected = accessSections.map(({ path }) => {
      if (path === '/') return '';
      if (path === '/settings#payroll') return '/payroll/settings';
      return path.replace('/settings#', '/settings/');
    });
    expect(paths.sort()).toEqual([...expected, '/payroll/employees'].sort());
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('keeps the same business workflows in both editions with their own tax page', () => {
    const malaysia = menu();
    const bangladesh = menu({ bangladesh: true });
    expect(bangladesh.paths).toEqual(
      malaysia.paths.map((path) => (path === '/settings/myinvois' ? '/settings/bd-vat' : path)),
    );
    expect(bangladesh.create).toEqual(malaysia.create);
    const records = menu({ bangladesh: true, records: true });
    expect(records.paths).toEqual(bangladesh.paths);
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
    expect(menu({ access }).paths).toEqual(['/settings']);
    access.scope = 'own';
    access.sections = { '/settings#sign-in': ['view'], '/settings#staff': ['view'] };
    expect(menu({ access }).paths).toEqual(['/settings/sign-in']);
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
      '/payment-vouchers/supplier',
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
