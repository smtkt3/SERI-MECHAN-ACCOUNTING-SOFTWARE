import { describe, expect, it } from 'vitest';
import { developmentDhaka } from '../src/config/company-edition';
import { dhakaStaffDecision } from '../src/core/tenancy/company-edition';

const { tenantId, companyId } = developmentDhaka;
const assigned = {
  assignmentId: 'test',
  roleId: 'test',
  roleName: 'Test',
  tenantId,
  roleCode: 'bd_workspace_administrator',
  roleScopeLevel: 'tenant' as const,
  scopeLevel: 'tenant' as const,
  isSystemRole: false,
  status: 'active' as const,
  companyId: null,
  branchId: null,
  permissions: ['identity.role.update', 'identity.role.create', 'identity.user.invite'],
};
const administrator = {
  ...assigned,
  companyId,
  roleCode: 'company_admin',
  scopeLevel: 'company' as const,
  roleScopeLevel: 'company' as const,
  isSystemRole: true,
};
type Context = Parameters<typeof dhakaStaffDecision>[0];
const ctx: Context = {
  tenantId,
  companyId: null,
  branchId: null,
  scopeLevel: 'tenant',
  isPlatformAdmin: false,
  mfaLevel: 'aal2',
  effectivePermissions: new Set(assigned.permissions),
  memberships: {
    user: {
      id: 'test',
      displayName: 'Test',
      primaryEmail: 'bd-admin@bd.serimechan.localhost',
      status: 'active',
      identityStatus: 'active',
      locale: 'en-BD',
      timezone: 'Asia/Dhaka',
      isPlatformAdmin: false,
    },
    tenantMemberships: [
      {
        tenantId,
        membershipId: 'test',
        tenantCode: 'BD',
        tenantName: 'Test',
        tenantStatus: 'active',
        membershipStatus: 'active',
      },
    ],
    companyMemberships: [
      {
        tenantId,
        companyId,
        membershipId: 'test',
        companyCode: 'DAC',
        companyLegalName: 'Test',
        companyStatus: 'active',
        membershipStatus: 'active',
        baseCurrency: 'BDT',
      },
    ],
    branchMemberships: [],
    roleAssignments: [assigned, administrator],
  },
};
const tenant = { 'x-tenant-id': tenantId };
const company = { ...tenant, 'x-company-id': companyId };
const edit = {
  method: 'PATCH',
  route: '/api/v1/roles/:id',
  headers: tenant,
  params: { id: tenantId },
  body: { version: 1, name: 'Directory reader' },
};

describe('Local Bangladesh staff operations', () => {
  it('limits tenant calls to the verified administrator and the selected operation', () => {
    expect(dhakaStaffDecision(ctx, edit, false)).toBe('allow');
    expect(dhakaStaffDecision({ ...ctx, mfaLevel: 'aal1' }, edit, false)).toBe('step-up');
    expect(dhakaStaffDecision({ ...ctx, mfaLevel: 'unknown' }, edit, false)).toBe('deny');
    for (const headers of [
      {},
      company,
      { ...tenant, 'x-branch-id': '' },
      { 'x-tenant-id': [tenantId] },
    ])
      expect(dhakaStaffDecision(ctx, { ...edit, headers }, true)).toBe('deny');
    for (const change of [
      { params: { id: '../roles' } },
      { body: { ...edit.body, scopeLevel: 'company' } },
      { query: { companyId } },
      { route: '/api/v1/roles/:id/suspend' },
    ])
      expect(dhakaStaffDecision(ctx, { ...edit, ...change }, true)).toBe('deny');
    for (const change of [
      { tenantMemberships: [] },
      { companyMemberships: [] },
      {
        companyMemberships: ctx.memberships.companyMemberships.concat(
          ctx.memberships.companyMemberships,
        ),
      },
      { user: { ...ctx.memberships.user, primaryEmail: 'other@example.invalid' } },
      { roleAssignments: [assigned] },
      { roleAssignments: [administrator] },
      { roleAssignments: [assigned, { ...administrator, companyId: 'other' }] },
      { roleAssignments: [{ ...assigned, status: 'revoked' as const }, administrator] },
    ])
      expect(
        dhakaStaffDecision({ ...ctx, memberships: { ...ctx.memberships, ...change } }, edit, true),
      ).toBe('deny');
    expect(dhakaStaffDecision({ ...ctx, effectivePermissions: new Set() }, edit, false)).toBe(
      'deny',
    );
  });
  it('requires explicit company scope and local capture, including for cancellation', () => {
    const operator: Context = {
      ...ctx,
      scopeLevel: 'company',
      companyId,
      effectivePermissions: new Set(['identity.user.invite', 'identity.invitation.cancel']),
    };
    const invite = {
      method: 'POST',
      route: '/api/v1/invitations',
      headers: company,
      body: { roleId: tenantId, email: 'local@example.invalid', scopeLevel: 'company', companyId },
    };
    const cancel = {
      ...invite,
      route: invite.route + '/:id/cancel',
      params: { id: tenantId },
      body: {},
    };
    for (const command of [invite, cancel]) {
      expect(dhakaStaffDecision(operator, command, false)).toBe('deny');
      expect(dhakaStaffDecision(operator, command, true)).toBe('allow');
      expect(dhakaStaffDecision(operator, { ...command, headers: tenant }, true)).toBe('deny');
      expect(dhakaStaffDecision(ctx, command, true)).toBe('deny');
      expect(dhakaStaffDecision({ ...operator, mfaLevel: 'aal1' }, command, true)).toBe('step-up');
    }
  });
});
