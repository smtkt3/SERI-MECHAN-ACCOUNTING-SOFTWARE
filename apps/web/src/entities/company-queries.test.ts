import { beforeEach, describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { WorkspaceScope } from './workspace';
import {
  changedReads,
  companyReadKey,
  entitlementKey,
  isMasterChange,
  masterChange,
  refreshMasterReads,
  invalidateResources,
  permissionKey,
  refreshAuthorization,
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
  it('refreshes posted statements after a financial posting and leaves them alone for draft edits', () => {
    expect(changedReads('travel/ticketing/documents/one/draft')).not.toContain('accounting/ledger');
    expect(changedReads('travel/ticketing/documents/one/post')).toContain('accounting/ledger');
    expect(changedReads('travel/ticketing/documents', true)).toContain(
      'travel/ticketing/cash-customers',
    );
  });
});
