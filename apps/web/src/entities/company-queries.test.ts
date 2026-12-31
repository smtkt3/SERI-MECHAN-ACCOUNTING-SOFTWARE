import { beforeEach, describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { WorkspaceScope } from './workspace';
import {
  changedReads,
  companyReadKey,
  entitlementKey,
  isMasterChange,
  isReferenceRead,
  postingChange,
  masterChange,
  refreshMasterReads,
  invalidateResources,
  permissionKey,
  refreshAuthorization,
  sameEditorAfterVerification,
} from './company-queries';

const scope = { tenantId: 'tenant-a', companyId: 'company-a' };
const activeScope = { ...scope, branchId: null, scopeLevel: 'company' } as const;
const workspace: WorkspaceScope = {
  generation: 'session-a',
  scope,
  timezone: 'Asia/Kuala_Lumpur',
  company: {
    tenantId: scope.tenantId,
    id: scope.companyId,
    legalName: 'Synthetic company',
    code: 'A',
    status: 'active',
    baseCurrency: 'MYR',
  },
  profile: {
    id: 'user-a',
    displayName: 'Synthetic user',
    email: null,
    locale: 'en',
    timezone: 'Asia/Kuala_Lumpur',
    status: 'active',
    mfaLevel: 'aal2',
    activeScope,
  },
  caps: { activeScope, roles: ['maker'], permissions: ['a.read', 'b.read'], mfaLevel: 'aal2' },
};

describe('private workspace reads', () => {
  let client: QueryClient;
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  });
  it('marks a departing editor stale without blocking a posted journal on another read', async () => {
    const path = 'accounting/journal-workflows/direct';
    const queryKey = companyReadKey(workspace, path, {}, true);
    let reads = 0;
    client.setQueryData(queryKey, 'initial');
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: async () => {
        reads++;
        return 'fresh';
      },
      staleTime: Infinity,
    });
    const leave = observer.subscribe(() => undefined);
    await invalidateResources(client, workspace, changedReads(path, true), scope, 'none');
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(reads).toBe(0);
    leave();
    const revisit = observer.subscribe(() => undefined);
    await observer.refetch({ cancelRefetch: false });
    expect(client.getQueryData(queryKey)).toBe('fresh');
    expect(reads).toBe(1);
    revisit();
  });

  it('retains only the same editor across verification, never permissions or different records', () => {
    const prior = { ...workspace, caps: { ...workspace.caps, mfaLevel: 'aal1' as const } };
    const path = 'travel/ticketing/vouchers/01937000-0000-7000-8001-000000000001';
    const key = companyReadKey(prior, path, {}, true);
    expect(sameEditorAfterVerification(key, workspace, path, {}, true)).toBe(true);
    expect(sameEditorAfterVerification(key, prior, path, {}, true)).toBe(false);
    expect(sameEditorAfterVerification(key, workspace, path, {}, false)).toBe(false);
    expect(sameEditorAfterVerification(key, workspace, path, { view: 'other' }, true)).toBe(false);
    expect(sameEditorAfterVerification(key, workspace, path, {}, true, { page: 1 })).toBe(false);
    const scopes = [
      { ...workspace, generation: 'other-session' },
      { ...workspace, scope: { ...scope, companyId: 'other-company' } },
      { ...workspace, profile: { ...workspace.profile, id: 'other-user' } },
      { ...workspace, caps: { ...workspace.caps, permissions: ['a.read'] } },
    ];
    for (const other of scopes)
      expect(sameEditorAfterVerification(key, other, path, {}, true)).toBe(false);
    const direct = 'accounting/journal-workflows/direct';
    expect(
      sameEditorAfterVerification(
        companyReadKey(prior, direct, {}, true),
        workspace,
        direct,
        {},
        true,
      ),
    ).toBe(false);
  });
  it('isolates identities, session changes, tenants, companies, branches, grants and disabled observers', () => {
    const lookup = 'travel/ticketing/lookups';
    const key = companyReadKey(workspace, lookup, {}, true);
    client.setQueryData(key, 'authorized result');
    const others: WorkspaceScope[] = [
      { ...workspace, profile: { ...workspace.profile, id: 'user-b' } },
      { ...workspace, generation: 'session-b' },
      { ...workspace, scope: { ...scope, tenantId: 'tenant-b' } },
      { ...workspace, scope: { ...scope, companyId: 'company-b' } },
      {
        ...workspace,
        caps: {
          ...workspace.caps,
          activeScope: { ...activeScope, branchId: 'branch-b', scopeLevel: 'branch' },
        },
      },
      { ...workspace, caps: { ...workspace.caps, permissions: ['a.read'] } },
      { ...workspace, caps: { ...workspace.caps, roles: ['auditor'] } },
      { ...workspace, caps: { ...workspace.caps, mfaLevel: 'aal1' } },
    ];
    for (const other of others)
      expect(client.getQueryData(companyReadKey(other, lookup, {}, true))).toBeUndefined();
    expect(client.getQueryData(companyReadKey(workspace, lookup, {}, false))).toBeUndefined();
    expect(entitlementKey({ ...workspace.caps, permissions: ['b.read', 'a.read'] })).toBe(
      entitlementKey(workspace.caps),
    );
  });
  it('refreshes service menus, invoices, approvals and balances only in the current company', async () => {
    const services = 'accounting/service-vouchers';
    const approvals = 'accounting/payment-approvals';
    const other = { ...workspace, scope: { ...scope, companyId: 'other' } };
    const foreign = companyReadKey(other, services, { view: 'menu' }, true);
    const keys = [
      ...['setup', 'menu', 'register', 'detail', 'report'].map((view) =>
        companyReadKey(workspace, services, { view }, true),
      ),
      companyReadKey(workspace, approvals, {}, true),
      companyReadKey(workspace, 'accounting/ledger', {}, true),
    ];
    for (const path of [
      services + '/template',
      services + '/activity',
      approvals + '/example/decision',
    ]) {
      expect(masterChange(path)).toBe('services');
      for (const key of [...keys, foreign]) client.setQueryData(key, []);
      await refreshMasterReads(client, workspace, 'services');
      for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(client.getQueryState(foreign)?.isInvalidated).toBe(false);
    }
  });
  it('refreshes payroll, balances and reporting tabs together within the active company', async () => {
    const path = 'business/payroll';
    const other = { ...workspace, scope: { ...scope, companyId: 'other' } };
    const foreign = companyReadKey(other, path, { tab: 'reports' }, true);
    const keys = [
      ...['overview', 'employees', 'advances', 'reports', 'batch'].map((tab) =>
        companyReadKey(workspace, path, { tab }, true),
      ),
      companyReadKey(workspace, path + '/runs/example', {}, true),
      companyReadKey(workspace, 'accounting/accounts', {}, true),
      companyReadKey(workspace, 'accounting/ledger/management', { view: 'cash-book' }, true),
      companyReadKey(workspace, 'accounting/ledger/trial-balance', {}, true),
      companyReadKey(workspace, 'operations/calendar', {}, true),
    ];
    for (const route of [path, path + '/advances/example/release', path + '/runs/example/review']) {
      const event = postingChange(route, true);
      expect(event).toBe('voucherPosting');
      for (const key of [...keys, foreign]) client.setQueryData(key, []);
      if (event) await refreshMasterReads(client, workspace, event);
      for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(client.getQueryState(foreign)?.isInvalidated).toBe(false);
    }
    expect(changedReads('travel/ticketing/documents', true)).toContain(path);
  });
  it('refreshes the ledger, registers and calendar after a confirmed voucher', () => {
    expect(changedReads('business/expenses')).toContain('operations/calendar');
    expect(changedReads('accounting/journal-workflows/direct', true)).toContain(
      'business/expenses',
    );
    const path = 'accounting/journal-workflows/direct';
    expect(postingChange(path)).toBeUndefined();
    expect(postingChange(path, true)).toBe('voucherPosting');
    expect(changedReads(path, true)).toEqual(
      expect.arrayContaining([
        'accounting/ledger',
        'accounting/journal-workflows',
        'travel/ticketing/vouchers',
        'operations/calendar',
      ]),
    );
  });
  it('keys reports by cutoff and continuation, and POST reads by their full criteria', () => {
    const key = (date: string, cursor: string, body: object) =>
      companyReadKey(workspace, 'finance/cheques/search', { date, cursor }, true, body);
    client.setQueryData(key('2026-11-30', 'first', { search: 'one' }), 'result');
    expect(client.getQueryData(key('2026-12-01', 'first', { search: 'one' }))).toBeUndefined();
    expect(client.getQueryData(key('2026-11-30', 'next', { search: 'one' }))).toBeUndefined();
    expect(client.getQueryData(key('2026-11-30', 'first', { search: 'two' }))).toBeUndefined();
  });
  it('refreshes catalog lists without refetching the owner-controlled rehearsal status', async () => {
    const catalog = companyReadKey(workspace, 'travel/ticketing/masters', { kind: 'route' }, true);
    const status = companyReadKey(workspace, 'travel/ticketing/masters/routine', {}, true);
    client.setQueryData(catalog, []);
    client.setQueryData(status, { expiresAt: '2026-12-14T10:46:54.032Z' });
    await refreshMasterReads(client, workspace, 'ticketMasters');
    expect(client.getQueryState(catalog)?.isInvalidated).toBe(true);
    expect(client.getQueryState(status)?.isInvalidated).toBe(false);
  });
  it('a receiving-account mapping refreshes relevant lookup variants only inside the correct company', async () => {
    const other = { ...workspace, scope: { ...scope, companyId: 'company-b' } };
    const lookup = 'travel/ticketing/lookups';
    const resources = [
      companyReadKey(workspace, lookup, {}, true),
      companyReadKey(workspace, lookup, { search: 'bank' }, true),
      companyReadKey(workspace, 'accounting/journal-workflows/receive-options', {}, true),
      companyReadKey(workspace, 'accounting/ledger/account', {}, true),
      companyReadKey(other, lookup, {}, true),
    ];
    for (const key of resources) client.setQueryData(key, 'result');
    expect(masterChange('travel/ticketing/receiving-accounts')).toBe('accounts');
    await refreshMasterReads(client, workspace, 'accounts');
    expect(resources.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(isMasterChange({ path: lookup })).toBe(false);
    expect(masterChange('accounting/accounts/groups')).toBe('chartOfAccounts');
    await refreshMasterReads(client, workspace, 'chartOfAccounts');
    expect(resources.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });
  it('refreshes user assignments and audit in the affected company and scopes tenant role edits across only that tenant', async () => {
    const other = { ...workspace, scope: { ...scope, companyId: 'company-b' } };
    const unrelated = { ...workspace, scope: { ...scope, tenantId: 'tenant-b' } };
    const workspaces = [workspace, other, unrelated];
    const userReads = workspaces.map((w) =>
      companyReadKey(w, 'users/user-b/company-access', {}, true),
    );
    const grants = workspaces.map((w) => permissionKey(w.generation, w.profile.id, w.scope));
    for (const key of [...userReads, ...grants]) client.setQueryData(key, 'result');
    expect(changedReads('role-assignments')).toEqual(changedReads('role-assignments/one/revoke'));
    await invalidateResources(client, workspace, changedReads('role-assignments/one/revoke'));
    expect(userReads.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      false,
      false,
    ]);
    const tenant = { tenantId: scope.tenantId };
    await invalidateResources(client, workspace, changedReads('roles/one'), tenant);
    await refreshAuthorization(client, workspace, tenant);
    expect(userReads.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      false,
    ]);
    expect(grants.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      false,
    ]);
  });
  it('keeps only static reference data fresh between views', () => {
    expect(isReferenceRead('travel/ticketing/masters/receipt-options')).toBe(true);
    expect(isReferenceRead('accounting/financial-years')).toBe(true);
    expect(isReferenceRead('accounting/currencies')).toBe(true);
    for (const path of [
      'travel/ticketing/lookups',
      'travel/ticketing/parties',
      'operations/calendar/accounts',
      'accounting/ledger/account',
      'permissions',
    ])
      expect(isReferenceRead(path)).toBe(false);
  });
  it('refreshes live customer and supplier credit on posting in the same workspace only', async () => {
    const path = 'travel/ticketing/documents';
    const event = postingChange(path, true);
    if (!event || !isMasterChange(event)) throw Error('Missing ticket posting notification');
    expect(postingChange(path + '/one/post')).toBe(event);
    expect(postingChange(path + '/one/draft')).toBeUndefined();
    expect(changedReads(path)).not.toContain('travel/ticketing/lookups');
    const affected = [
      'travel/ticketing/lookups',
      'travel/ticketing/parties',
      'travel/ticketing/reports/dashboard',
      'travel/ticketing/statements/one',
      'travel/ticketing/supplier-items/one',
      'accounting/accounts',
      'accounting/journal-workflows',
      'accounting/ledger/management',
      'travel/ticketing/sales-register',
      'accounting/ledger/account',
      'operations/calendar/accounts',
    ];
    const reads = changedReads(path, true);
    expect(new Set(reads).size).toBe(reads.length);
    const keys = affected.map((name) => companyReadKey(workspace, name, { search: 'abc' }, true));
    const untouched = [
      companyReadKey(workspace, 'travel/ticketing/masters/receipt-options', {}, true),
      companyReadKey({ ...workspace, generation: 'other' }, affected[0] ?? '', {}, true),
      companyReadKey(
        { ...workspace, scope: { ...scope, companyId: 'other' } },
        'travel/ticketing/lookups',
        {},
        true,
      ),
      permissionKey(workspace.generation, workspace.profile.id, workspace.scope),
    ];
    for (const key of [...keys, ...untouched]) client.setQueryData(key, 'result');
    await refreshMasterReads(client, workspace, event);
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    for (const family of ['operations/calendar', 'accounting/ledger', 'travel/ticketing/lookups'])
      expect(reads).toContain(family);
  });
  it('propagates currency enablement without invalidating other companies', async () => {
    const path = 'accounting/currencies';
    expect(masterChange(path)).toBe('currencies');
    const other = { ...workspace, scope: { ...scope, companyId: 'other' } };
    const keys = [workspace, other].map((w) => companyReadKey(w, path, {}, true));
    for (const key of keys) client.setQueryData(key, []);
    await refreshMasterReads(client, workspace, 'currencies', other.scope);
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([false, true]);
  });
  it('refreshes posted statements after a financial posting and leaves them alone for draft edits', () => {
    expect(changedReads('travel/ticketing/documents/one/draft')).not.toContain('accounting/ledger');
    expect(changedReads('travel/ticketing/documents/one/post')).toContain('accounting/ledger');
    expect(changedReads('travel/ticketing/documents', true)).toContain(
      'travel/ticketing/cash-customers',
    );
  });
  it('reloads receipt reports, comparison and allocation sources after a correction', () => {
    const resources = changedReads('travel/ticketing/documents/posted-sale', true);
    expect(resources).toEqual(
      expect.arrayContaining([
        'travel/ticketing/documents',
        'travel/ticketing/sales-register',
        'travel/ticketing/compare',
        'travel/ticketing/refunds',
        'travel/ticketing/cash-customers',
        'travel/ticketing/reports',
        'travel/ticketing/statements',
        'travel/ticketing/collection-source',
        'travel/ticketing/open-items',
        'travel/ticketing/supplier-items',
        'operations/calendar',
        'accounting/ledger',
      ]),
    );
  });
  it('refreshes financial reports when receipt posting is recovered from the operation lookup', async () => {
    const path = 'travel/ticketing';
    expect(postingChange(path)).toBeUndefined();
    expect(changedReads(path)).toEqual([path]);
    expect(postingChange(path, true)).toBe('ticketPosting');
    const keys = [
      'travel/ticketing/reports/dashboard',
      'travel/ticketing/sales-register',
      'accounting/ledger/management',
      'operations/calendar/accounts',
    ].map((name) => companyReadKey(workspace, name, {}, true));
    for (const key of keys) client.setQueryData(key, []);
    await invalidateResources(client, workspace, changedReads(path, true));
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
