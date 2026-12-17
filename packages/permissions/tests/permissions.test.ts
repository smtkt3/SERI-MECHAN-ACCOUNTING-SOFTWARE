import { describe, expect, it } from 'vitest';
import {
  evaluateAuditorReadOnlyPolicy,
  evaluateLastAdminProtectionPolicy,
  evaluateMakerCheckerPolicy,
  evaluatePaymentReleaseSeparationPolicy,
  evaluatePayrollApprovalSeparationPolicy,
  evaluatePeriodReopenIndependencePolicy,
  evaluateRoleAssignmentPolicy,
  evaluateRoleCreationPolicy,
  evaluateRoleModificationPolicy,
  getImplementedPermissions,
  getPermissionDefinition,
  getReservedPermissions,
  getSystemRoleTemplate,
  isRegisteredPermissionCode,
  isRoleAssignableAtScope,
  PERMISSION_REGISTRY,
  permissionRequiresMfa,
  SYSTEM_ROLE_TEMPLATES,
} from '../src/index';

const TENANT_A = '01937000-0000-7000-8000-000000000001';
const TENANT_B = '01937000-0000-7000-8000-000000000002';
const COMPANY_A1 = '01937000-0000-7000-8001-000000000001';
const COMPANY_A2 = '01937000-0000-7000-8001-000000000002';
const BRANCH_A1_1 = '01937000-0000-7000-8002-000000000001';
const BRANCH_A1_2 = '01937000-0000-7000-8002-000000000002';
const USER_ADMIN = '01937000-0000-7300-8000-000000000001';
const USER_TARGET = '01937000-0000-7300-8000-000000000002';
const USER_THIRD = '01937000-0000-7300-8000-000000000003';

describe('@erp/permissions Registry, Roles, Delegation & Segregation of Duties', () => {
  it('maintains a unique, version-controlled registry distinguishing implemented vs reserved permissions', () => {
    expect(PERMISSION_REGISTRY).toHaveLength(92);
    expect(getImplementedPermissions()).toHaveLength(83);
    expect(getPermissionDefinition('accounting.refund_policy.approve')).toMatchObject({
      scopeLevel: 'company',
      sensitivity: 'critical',
      status: 'implemented',
      requiresMfa: true,
      requiresSod: true,
    });
    expect(
      SYSTEM_ROLE_TEMPLATES.some((role) =>
        role.permissions.includes('accounting.refund_policy.approve'),
      ),
    ).toBe(false);
    expect(getReservedPermissions()).toHaveLength(9);
    expect(getPermissionDefinition('travel.ticketing.pay')).toMatchObject({
      scopeLevel: 'company',
      status: 'implemented',
      requiresSod: true,
      requiresMfa: false,
    });

    const uniqueCodes = new Set(PERMISSION_REGISTRY.map((p) => p.code));
    expect(uniqueCodes.size).toBe(PERMISSION_REGISTRY.length);
    expect(isRegisteredPermissionCode('identity.role.assign')).toBe(true);
    expect(isRegisteredPermissionCode('accounting.configuration.approve')).toBe(true);
    expect(isRegisteredPermissionCode('made.up.permission')).toBe(false);
    expect(permissionRequiresMfa('identity.role.assign')).toBe(true);
    expect(permissionRequiresMfa('accounting.period.reopen')).toBe(true);
    expect(permissionRequiresMfa('accounting.configuration.approve')).toBe(true);
    expect(permissionRequiresMfa('platform.company.read')).toBe(false);
    expect(getPermissionDefinition('finance.payment.release')?.requiresSod).toBe(true);
    expect(getPermissionDefinition('accounting.configuration.approve')?.requiresSod).toBe(true);
    for (const code of [
      'accounting.journal.approve',
      'accounting.journal.post',
      'accounting.journal.reverse',
      'accounting.journal.backdate',
      'travel.ticketing.approve',
      'travel.ticketing.post',
    ] as const) {
      expect(getPermissionDefinition(code)).toMatchObject({
        status: 'implemented',
        requiresMfa: true,
        requiresSod: true,
      });
    }
    expect(getPermissionDefinition('accounting.ledger.read')).toMatchObject({
      scopeLevel: 'company',
      requiresMfa: false,
    });

    // Phase 04 Section 26 SoD check: Tenant Admin, Accountant & Finance Controller do NOT hold self-approval
    expect(getSystemRoleTemplate('tenant_admin')?.permissions).not.toContain(
      'accounting.configuration.approve',
    );
    expect(getSystemRoleTemplate('accountant')?.permissions).not.toContain(
      'accounting.configuration.approve',
    );
    expect(getSystemRoleTemplate('finance_controller')?.permissions).not.toContain(
      'accounting.configuration.approve',
    );
    expect(getSystemRoleTemplate('approving_officer')?.permissions).toContain(
      'accounting.configuration.approve',
    );
    expect(getSystemRoleTemplate('approving_officer')?.permissions).not.toContain(
      'accounting.configuration.manage',
    );
  });

  it('keeps payroll preparation, approval and release in separate company roles', () => {
    const capabilities = [
      ['payroll.run.approve', 'approving_officer', 'critical', true],
      ['payroll.run.prepare', 'hr_payroll_officer', 'high', false],
      ['payroll.run.release', 'treasury_officer', 'critical', true],
    ] as const;
    expect(
      PERMISSION_REGISTRY.filter((permission) => permission.module === 'payroll')
        .map((permission) => permission.code)
        .sort(),
    ).toEqual(capabilities.map(([code]) => code));
    for (const [code, roleCode, sensitivity, requiresMfa] of capabilities) {
      expect(getPermissionDefinition(code)).toMatchObject({
        scopeLevel: 'company',
        status: 'implemented',
        sensitivity,
        requiresMfa,
        requiresSod: true,
      });
      expect(
        SYSTEM_ROLE_TEMPLATES.filter((role) => role.permissions.includes(code)).map(
          (role) => role.code,
        ),
      ).toEqual([roleCode]);
    }
  });

  it('registers the exact Exception Inbox capabilities without granting them to system roles', () => {
    const capabilities = [
      ['operations.exceptions.assign', 'high', true],
      ['operations.exceptions.configure', 'high', true],
      ['operations.exceptions.export', 'high', false],
      ['operations.exceptions.read', 'medium', false],
      ['operations.exceptions.scan', 'medium', false],
      ['operations.exceptions.verify', 'high', true],
      ['operations.exceptions.work', 'medium', false],
    ] as const;

    expect(
      PERMISSION_REGISTRY.filter((permission) =>
        permission.code.startsWith('operations.exceptions.'),
      )
        .map((permission) => permission.code)
        .sort(),
    ).toEqual(capabilities.map(([code]) => code));
    for (const [code, sensitivity, requiresMfa] of capabilities) {
      expect(getPermissionDefinition(code)).toMatchObject({
        module: 'operations',
        scopeLevel: 'company',
        sensitivity,
        requiresMfa,
        requiresSod: false,
        status: 'implemented',
      });
      expect(SYSTEM_ROLE_TEMPLATES.some((role) => role.permissions.includes(code))).toBe(false);
    }
  });

  it('defines all 15 reconciled protected system role templates with valid registered permissions and strict SoD separation', () => {
    expect(SYSTEM_ROLE_TEMPLATES).toHaveLength(15);

    for (const role of SYSTEM_ROLE_TEMPLATES) {
      expect(role.isSystem).toBe(true);
      for (const perm of role.permissions) {
        expect(isRegisteredPermissionCode(perm)).toBe(true);
      }
    }

    // Platform Super Admin MUST NOT have subscriber financial posting permissions
    const platformAdmin = getSystemRoleTemplate('platform_super_admin');
    expect(platformAdmin?.permissions).not.toContain('accounting.journal.post');
    expect(platformAdmin?.permissions).not.toContain('finance.payment.release');

    // External Auditor MUST be strictly read-only
    const auditor = getSystemRoleTemplate('external_auditor');
    expect(auditor?.permissions.every((p) => p.endsWith('.read'))).toBe(true);

    // HR/Payroll Officer prepares runs but NEVER approves or releases them
    const hr = getSystemRoleTemplate('hr_payroll_officer');
    expect(hr?.permissions).toContain('payroll.run.prepare');
    expect(hr?.permissions).not.toContain('payroll.run.approve');
    expect(hr?.permissions).not.toContain('payroll.run.release');

    // Treasury Officer releases payments but NEVER creates them
    const treasury = getSystemRoleTemplate('treasury_officer');
    expect(treasury?.permissions).toContain('finance.payment.release');
    expect(treasury?.permissions).not.toContain('finance.payment.create');
  });

  it('enforces scope compatibility for role assignments', () => {
    expect(isRoleAssignableAtScope('platform', 'platform')).toBe(true);
    expect(isRoleAssignableAtScope('platform', 'tenant')).toBe(false);
    expect(isRoleAssignableAtScope('tenant', 'tenant')).toBe(true);
    expect(isRoleAssignableAtScope('tenant', 'company')).toBe(false);
    expect(isRoleAssignableAtScope('company', 'company')).toBe(true);
    expect(isRoleAssignableAtScope('company', 'branch')).toBe(true);
    expect(isRoleAssignableAtScope('company', 'tenant')).toBe(false);
    expect(isRoleAssignableAtScope('branch', 'branch')).toBe(true);
    expect(isRoleAssignableAtScope('branch', 'company')).toBe(false);
  });

  it('blocks privilege escalation during custom role creation and protected role modification (Section 18)', () => {
    const tenantAdminPerms = new Set(getSystemRoleTemplate('tenant_admin')?.permissions ?? []);

    // Tenant admin can create a company-scoped custom role with subset of own permissions
    expect(
      evaluateRoleCreationPolicy({
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetScopeLevel: 'company',
        requestedPermissionCodes: ['platform.company.read', 'platform.branch.read'],
      }).allowed,
    ).toBe(true);

    // Cannot create platform role
    expect(
      evaluateRoleCreationPolicy({
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetScopeLevel: 'platform',
        requestedPermissionCodes: ['platform.tenant.read'],
      }),
    ).toMatchObject({ allowed: false, code: 'PLATFORM_ROLE_PROHIBITED' });

    // Cannot delegate permissions not held by actor
    expect(
      evaluateRoleCreationPolicy({
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetScopeLevel: 'company',
        requestedPermissionCodes: ['finance.payment.release'],
      }),
    ).toMatchObject({ allowed: false, code: 'UNAUTHORIZED_DELEGATION' });

    // Cannot register arbitrary unknown permission
    expect(
      evaluateRoleCreationPolicy({
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetScopeLevel: 'company',
        requestedPermissionCodes: ['custom.fake.admin'],
      }),
    ).toMatchObject({ allowed: false, code: 'UNKNOWN_PERMISSION' });

    // Cannot modify protected system role
    expect(
      evaluateRoleModificationPolicy({
        actorTenantId: TENANT_A,
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
      }),
    ).toMatchObject({ allowed: false, code: 'PROTECTED_SYSTEM_ROLE' });

    // Cannot modify another tenant's custom role
    expect(
      evaluateRoleModificationPolicy({
        actorTenantId: TENANT_A,
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetRoleIsSystem: false,
        targetRoleTenantId: TENANT_B,
      }),
    ).toMatchObject({ allowed: false, code: 'CROSS_TENANT_ROLE_DENIED' });
  });

  it('blocks all Section 18 role-assignment escalation vectors and last-admin lockout', () => {
    const tenantAdminPerms = new Set(getSystemRoleTemplate('tenant_admin')?.permissions ?? []);
    const companyAdminPerms = new Set(getSystemRoleTemplate('company_admin')?.permissions ?? []);
    const branchPerms = new Set(['identity.role.assign', 'platform.branch.read']);

    // 1. Self-escalation denied
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_ADMIN,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_A,
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'company',
        targetRolePermissions: ['platform.company.read'],
        assignmentScopeLevel: 'company',
        assignmentCompanyId: COMPANY_A1,
      }),
    ).toMatchObject({ allowed: false, code: 'SELF_PRIVILEGE_MODIFICATION_DENIED' });

    // 2. Tenant admin cannot grant platform_super_admin
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_TARGET,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_A,
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'platform',
        targetRolePermissions: ['platform.tenant.manage'],
        assignmentScopeLevel: 'platform',
      }),
    ).toMatchObject({ allowed: false, code: 'PLATFORM_PRIVILEGE_ESCALATION' });

    // 3. Company A1 admin cannot assign roles in Company A2
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_TARGET,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_A,
        actorScopeLevel: 'company',
        actorCompanyId: COMPANY_A1,
        actorPermissions: companyAdminPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'company',
        targetRolePermissions: ['platform.company.read'],
        assignmentScopeLevel: 'company',
        assignmentCompanyId: COMPANY_A2,
      }),
    ).toMatchObject({ allowed: false, code: 'CROSS_COMPANY_ASSIGNMENT_DENIED' });

    // 4. Branch admin cannot grant company-wide access
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_TARGET,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_A,
        actorScopeLevel: 'branch',
        actorCompanyId: COMPANY_A1,
        actorBranchId: BRANCH_A1_1,
        actorPermissions: branchPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'company',
        targetRolePermissions: ['platform.branch.read'],
        assignmentScopeLevel: 'company',
        assignmentCompanyId: COMPANY_A1,
      }),
    ).toMatchObject({ allowed: false, code: 'SCOPE_ESCALATION_DENIED' });

    // 5. Branch admin cannot assign across branches
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_TARGET,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_A,
        actorScopeLevel: 'branch',
        actorCompanyId: COMPANY_A1,
        actorBranchId: BRANCH_A1_1,
        actorPermissions: branchPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'branch',
        targetRolePermissions: ['platform.branch.read'],
        assignmentScopeLevel: 'branch',
        assignmentCompanyId: COMPANY_A1,
        assignmentBranchId: BRANCH_A1_2,
      }),
    ).toMatchObject({ allowed: false, code: 'CROSS_BRANCH_ASSIGNMENT_DENIED' });

    // 6. Cross-tenant assignment denied
    expect(
      evaluateRoleAssignmentPolicy({
        actorUserId: USER_ADMIN,
        targetUserId: USER_TARGET,
        actorIsPlatformAdmin: false,
        actorTenantId: TENANT_A,
        targetTenantId: TENANT_B,
        actorScopeLevel: 'tenant',
        actorPermissions: tenantAdminPerms,
        targetRoleIsSystem: true,
        targetRoleTenantId: null,
        targetRoleScopeLevel: 'company',
        targetRolePermissions: ['platform.company.read'],
        assignmentScopeLevel: 'company',
        assignmentCompanyId: COMPANY_A1,
      }),
    ).toMatchObject({ allowed: false, code: 'CROSS_TENANT_ASSIGNMENT_DENIED' });

    // 7. Last active tenant admin protection prevents accidental lockout
    expect(
      evaluateLastAdminProtectionPolicy({
        targetIsActiveTenantAdmin: true,
        remainingActiveTenantAdminsCount: 0,
      }),
    ).toMatchObject({ allowed: false, code: 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED' });

    expect(
      evaluateLastAdminProtectionPolicy({
        targetIsActiveTenantAdmin: true,
        remainingActiveTenantAdminsCount: 1,
      }).allowed,
    ).toBe(true);
  });

  it('enforces Segregation of Duties (SoD) foundational policy contracts (Section 19)', () => {
    expect(
      evaluateMakerCheckerPolicy({
        makerUserId: USER_ADMIN,
        checkerUserId: USER_ADMIN,
        operation: 'journal_approval',
      }),
    ).toMatchObject({ allowed: false, code: 'SOD_SELF_APPROVAL_PROHIBITED' });

    expect(
      evaluateMakerCheckerPolicy({
        makerUserId: USER_ADMIN,
        checkerUserId: USER_TARGET,
        operation: 'journal_approval',
      }).allowed,
    ).toBe(true);

    expect(
      evaluatePaymentReleaseSeparationPolicy({
        preparerUserId: USER_ADMIN,
        approverUserId: USER_TARGET,
        releaserUserId: USER_ADMIN,
      }),
    ).toMatchObject({ allowed: false, code: 'SOD_PAYMENT_PREPARER_RELEASE' });

    expect(
      evaluatePayrollApprovalSeparationPolicy({
        preparerUserId: USER_ADMIN,
        approverUserId: USER_TARGET,
        releaserUserId: USER_TARGET,
      }),
    ).toMatchObject({ allowed: false, code: 'SOD_PAYROLL_APPROVER_RELEASE' });

    expect(
      evaluatePayrollApprovalSeparationPolicy({
        preparerUserId: USER_ADMIN,
        approverUserId: USER_TARGET,
        releaserUserId: USER_THIRD,
      }).allowed,
    ).toBe(true);

    expect(
      evaluatePeriodReopenIndependencePolicy({
        requesterUserId: USER_ADMIN,
        approverUserId: USER_TARGET,
        auditReason: 'Year-end external auditor adjusting entry',
        mfaVerified: false,
      }),
    ).toMatchObject({ allowed: false, code: 'MFA_REQUIRED' });

    expect(
      evaluatePeriodReopenIndependencePolicy({
        requesterUserId: USER_ADMIN,
        approverUserId: USER_TARGET,
        auditReason: 'Year-end external auditor adjusting entry',
        mfaVerified: true,
      }).allowed,
    ).toBe(true);

    expect(
      evaluateAuditorReadOnlyPolicy({
        roleCodes: ['external_auditor'],
        isWriteOperation: true,
      }),
    ).toMatchObject({ allowed: false, code: 'SOD_AUDITOR_READ_ONLY' });

    expect(
      evaluateAuditorReadOnlyPolicy({
        roleCodes: ['external_auditor'],
        isWriteOperation: false,
      }).allowed,
    ).toBe(true);
  });
});
