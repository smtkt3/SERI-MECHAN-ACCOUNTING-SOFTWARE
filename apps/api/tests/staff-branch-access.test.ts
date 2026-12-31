import { UserManagementService } from '../src/modules/identity/application/user-management.service';
import type { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { limitToBranches } from '@erp/contracts';
import { SectionAccessInterceptor } from '../src/core/authorization/section-access.interceptor';
import type { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';

const branchId = '01937000-0000-7000-8000-00000000000a';
const other = '01937000-0000-7000-8000-00000000000b';
const recordId = '01937000-0000-7000-8000-00000000000c';
function fixture(allowed: string[] | null, inBranch = false) {
  const db = {
    runInTenantTransaction: vi
      .fn()
      .mockResolvedValue([{ id: recordId, kind: 'sale', in_branch: inBranch }]),
  };
  const interceptor = new SectionAccessInterceptor(db as unknown as DatabaseLifecycleService);
  const ctx = {
    scopeLevel: 'company',
    userId: 'employee',
    companyId: 'company',
    tenantId: 'tenant',
    sectionAccess: limitToBranches(undefined, allowed),
    effectivePermissions: new Set(['travel.ticketing.collect']),
    memberships: {
      branchMemberships: (allowed ?? []).map((id) => ({
        tenantId: 'tenant',
        companyId: 'company',
        branchId: id,
        branchStatus: 'active',
        membershipStatus: 'active',
      })),
    },
  };
  const handle = vi.fn(() => of({ entered: true }));
  const invoke = async (url: string, method = 'GET', body?: object) => {
    const request = {
      routeOptions: { url: '/api/v1/' + url },
      method,
      params: { id: recordId },
      authContext: ctx,
      body,
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return lastValueFrom(await interceptor.intercept(context, { handle }));
  };
  return { invoke, handle };
}
describe('staff branch ceiling', () => {
  it('checks the recorded branch even for a direct document URL', async () => {
    const path = 'travel/ticketing/documents/:id';
    const denied = fixture([branchId]);
    await expect(denied.invoke(path)).rejects.toMatchObject({ statusCode: 403 });
    expect(denied.handle).not.toHaveBeenCalled();
    await expect(fixture([branchId], true).invoke(path)).resolves.toEqual({ entered: true });
  });
  it('requires a permitted branch for every receipt creation', async () => {
    const path = 'travel/ticketing/documents';
    const { invoke, handle } = fixture([branchId]);
    for (const id of [undefined, other])
      await expect(
        invoke(path, 'POST', { draft: { kind: 'sale', branchId: id }, recordReceipt: true }),
      ).rejects.toMatchObject({ statusCode: 403 });
    expect(handle).not.toHaveBeenCalled();
    await expect(
      invoke(path, 'POST', { draft: { kind: 'sale', branchId }, recordReceipt: true }),
    ).resolves.toEqual({ entered: true });
  });
  it.each(['users/branch-access', 'branches'])(
    'withholds branch administration %s',
    async (path) => {
      await expect(fixture([branchId]).invoke(path)).rejects.toMatchObject({ statusCode: 403 });
    },
  );
  it.each([
    'accounting/ledger/trial-balance',
    'travel/ticketing/open-items',
    'travel/ticketing/documents',
    'operations/calendar',
    'travel/ticketing/reports/dashboard',
    'accounting/ledger/financial-statements',
  ])('supports branch-filtered %s', async (path) => {
    await expect(fixture([branchId]).invoke(path)).resolves.toEqual({ entered: true });
    await expect(fixture(null).invoke(path)).resolves.toEqual({ entered: true });
  });
  it('allows staff chat only while the assigned branch is available', async () => {
    const send = { channel: 'staff', action: 'send', target: { peer: recordId, branchId } };
    await expect(fixture([branchId]).invoke('operations/chat', 'POST', send)).resolves.toEqual({
      entered: true,
    });
    await expect(fixture([]).invoke('operations/chat', 'POST', send)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
  it('blocks the register after the final branch is removed', async () => {
    await expect(
      fixture([]).invoke('travel/ticketing/sales-register', 'POST'),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('Branch Info directory assurance', () => {
  it('retains all four permission checks and distinguishes reading from assigning', async () => {
    const read = vi.fn().mockResolvedValue([]);
    const authorize = vi.fn();
    const service = new UserManagementService(
      { branchAccess: read } as unknown as ConstructorParameters<typeof UserManagementService>[0],
      { assertAuthorized: authorize } as unknown as ConstructorParameters<
        typeof UserManagementService
      >[1],
      {} as never,
      {} as never,
    );
    const ctx = { scopeLevel: 'company', roleCodes: [] } as unknown as Parameters<
      typeof service.branchAccess
    >[0];
    await service.branchAccess(ctx);
    expect(authorize.mock.calls.map((call) => call[1].permission)).toEqual([
      'identity.role.assign',
      'identity.user.read',
      'identity.membership.manage',
      'platform.branch.read',
    ]);
    for (const permission of ['identity.role.assign', 'identity.membership.manage']) {
      expect(authorize).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({ permission, requireMfa: false, isWrite: false }),
      );
    }
    authorize.mockClear();
    await service.branchAccess(ctx, { userId: recordId, branchIds: [branchId] } as NonNullable<
      Parameters<typeof service.branchAccess>[1]
    >);
    for (const permission of ['identity.role.assign', 'identity.membership.manage']) {
      expect(authorize).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({ permission, requireMfa: true, isWrite: true }),
      );
    }
    await expect(service.branchAccess({ ...ctx, scopeLevel: 'branch' })).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
