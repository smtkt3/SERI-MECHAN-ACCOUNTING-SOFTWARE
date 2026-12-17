import { describe, expect, it } from 'vitest';
import {
  accessSections,
  accessPolicySchema,
  accessPath,
  allowsPage,
  allowsSection,
  emptyAccess,
  expiredAccess,
  type AccessPolicy,
} from '@erp/contracts';

describe('employee section permissions', () => {
  it('gives every page a distinct key and validates action combinations', () => {
    expect(new Set(accessSections.map((s) => s.path)).size).toBe(accessSections.length);
    for (const row of accessSections) {
      expect(
        accessPolicySchema.safeParse({ ...emptyAccess(), sections: { [row.path]: row.actions } })
          .success,
      ).toBe(true);
      expect(accessPath(row.path)[0]).toBe(row.path);
    }
    for (const sections of [
      { '/calendar': ['create'] },
      { '/calendar': ['view', 'post'] },
      { '/unknown': ['view'] },
      { '/': ['view', 'view'] },
    ]) {
      expect(accessPolicySchema.safeParse({ ...emptyAccess(), sections }).success).toBe(false);
    }
  });
  it('keeps the original roles until a policy is set, then hides anything not selected', () => {
    expect(allowsSection(undefined, '/trial-balance')).toBe(true);
    const policy = emptyAccess();
    for (const row of accessSections) expect(allowsSection(policy, row.path)).toBe(false);
    policy.sections['/contra-vouchers'] = ['view'];
    expect(allowsSection(policy, '/contra-vouchers')).toBe(true);
    expect(allowsSection(policy, '/contra-vouchers', 'post')).toBe(false);
    expect(allowsSection(policy, '/payment-vouchers')).toBe(false);
    expect(allowsSection(policy, '/contra-vouchers', 'print')).toBe(false);
  });
  it('checks actions on nested links, filters and settings fragments', () => {
    expect(accessPath('/ticketing/new-sale')).toEqual(['/ticketing', 'create']);
    expect(accessPath('/ticketing/receipt-vouchers?drafts=me')).toEqual([
      '/ticketing/new-receipt',
      'view',
    ]);
    expect(accessPath('/ticketing/refund-new-123')).toEqual(['/ticketing/refund', 'create']);
    expect(accessPath('/settings#staff')).toEqual(['/settings#staff', 'view']);
    expect(accessPath('/payment-vouchers/supplier-new')).toEqual([
      '/payment-vouchers/supplier',
      'create',
    ]);
    expect(accessPath('/journals/new')).toEqual(['/journals', 'create']);
  });
  it('keeps payroll configuration grants separate from payroll runs', () => {
    const policy = emptyAccess();
    policy.sections['/payroll'] = ['view'];
    expect(allowsPage(policy, ...accessPath('/payroll/employees'))).toBe(true);
    expect(allowsPage(policy, ...accessPath('/payroll/settings'))).toBe(false);
    policy.sections['/settings#payroll'] = ['view'];
    expect(allowsPage(policy, ...accessPath('/payroll/settings'))).toBe(true);
    expect(allowsPage(policy, ...accessPath('/payroll/new'))).toBe(false);
  });
  it('withholds financial pages and unsupported scopes even when checked', () => {
    const p: AccessPolicy = {
      ...emptyAccess(),
      sections: { '/cash-book': ['view'], '/ticketing': ['view', 'create'], '/calendar': ['view'] },
    };
    expect(allowsSection(p, '/cash-book')).toBe(false);
    expect(allowsSection(p, '/ticketing', 'create')).toBe(false);
    p.privateFields = ['bankBalance', 'cost'];
    expect(allowsSection(p, '/cash-book')).toBe(true);
    expect(allowsSection(p, '/ticketing', 'create')).toBe(true);
    expect(allowsPage(p, ...accessPath('/ticketing/new-sale'))).toBe(false);
    p.sections['/ticketing'] = ['view', 'create', 'post'];
    expect(allowsPage(p, ...accessPath('/ticketing/new-sale'))).toBe(true);
    const voucherOnly: AccessPolicy = { ...p, sections: { '/ticketing/new-receipt': ['view'] } };
    expect(accessPath('/ticketing/01937000-0000-7000-8001-000000000001', voucherOnly)).toEqual([
      '/ticketing/new-receipt',
      'view',
    ]);
    p.scope = 'assigned';
    expect(allowsSection(p, '/cash-book')).toBe(false);
    expect(allowsSection(p, '/ticketing', 'create')).toBe(false);
    expect(allowsSection(p, '/calendar')).toBe(true);
    p.scope = 'branch';
    expect(allowsSection(p, '/calendar')).toBe(false);
  });
  it('ends access at the exact expiry instant without reverting to broader roles', () => {
    const p = { ...emptyAccess(), expiresAt: '2026-12-14T01:00:00.000Z' };
    const end = Date.parse(p.expiresAt);
    expect(expiredAccess(p, end - 1)).toBe(false);
    expect(expiredAccess(p, end)).toBe(true);
    expect(expiredAccess(p, end + 1)).toBe(true);
  });
});
