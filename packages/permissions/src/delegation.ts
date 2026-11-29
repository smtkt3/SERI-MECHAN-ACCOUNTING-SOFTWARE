import { isRegisteredPermissionCode, type PermissionScopeLevel } from './registry';
import { isRoleAssignableAtScope, isScopeBroadEnough } from './roles';

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly code?: string;
  readonly reason?: string;
}

const ALLOW: PolicyDecision = { allowed: true };

function deny(code: string, reason: string): PolicyDecision {
  return { allowed: false, code, reason };
}

export interface RoleCreationPolicyInput {
  readonly actorScopeLevel: PermissionScopeLevel;
  readonly actorPermissions: ReadonlySet<string>;
  readonly targetScopeLevel: PermissionScopeLevel;
  readonly requestedPermissionCodes: readonly string[];
}

/**
 * Enforces delegation and privilege-escalation rules when creating a custom tenant role (Section 18).
 */
export function evaluateRoleCreationPolicy(input: RoleCreationPolicyInput): PolicyDecision {
  if (!input.actorPermissions.has('identity.role.create')) {
    return deny('MISSING_PERMISSION', 'Actor lacks identity.role.create authority.');
  }

  if (input.actorScopeLevel !== 'tenant' && input.actorScopeLevel !== 'platform') {
    return deny(
      'SCOPE_ESCALATION_DENIED',
      'Only tenant-scoped administrators may define custom tenant roles.',
    );
  }

  if (input.targetScopeLevel === 'platform') {
    return deny(
      'PLATFORM_ROLE_PROHIBITED',
      'Tenant administrators cannot create platform-level roles.',
    );
  }

  if (!isScopeBroadEnough(input.actorScopeLevel, input.targetScopeLevel)) {
    return deny(
      'SCOPE_ESCALATION_DENIED',
      `Actor at ${input.actorScopeLevel} scope cannot create a ${input.targetScopeLevel}-scoped role.`,
    );
  }

  for (const perm of input.requestedPermissionCodes) {
    if (!isRegisteredPermissionCode(perm)) {
      return deny('UNKNOWN_PERMISSION', `Permission "${perm}" is not in the approved registry.`);
    }
    if (perm === 'platform.tenant.manage') {
      return deny(
        'PLATFORM_PRIVILEGE_ESCALATION',
        'Platform governance permission cannot be attached to tenant custom roles.',
      );
    }
    if (!input.actorPermissions.has(perm)) {
      return deny(
        'UNAUTHORIZED_DELEGATION',
        `Actor cannot delegate permission "${perm}" that they do not hold.`,
      );
    }
  }

  return ALLOW;
}

export interface RoleModificationPolicyInput {
  readonly actorTenantId: string;
  readonly actorScopeLevel: PermissionScopeLevel;
  readonly actorPermissions: ReadonlySet<string>;
  readonly targetRoleIsSystem: boolean;
  readonly targetRoleTenantId: string | null;
  readonly requestedPermissionCodes?: readonly string[];
}

/**
 * Enforces protection against modifying protected system roles, cross-tenant roles, or escalating permissions.
 */
export function evaluateRoleModificationPolicy(input: RoleModificationPolicyInput): PolicyDecision {
  if (!input.actorPermissions.has('identity.role.update')) {
    return deny('MISSING_PERMISSION', 'Actor lacks identity.role.update authority.');
  }

  if (input.targetRoleIsSystem) {
    return deny(
      'PROTECTED_SYSTEM_ROLE',
      'Protected system role templates cannot be modified through ordinary administration.',
    );
  }

  if (input.targetRoleTenantId === null || input.targetRoleTenantId !== input.actorTenantId) {
    return deny(
      'CROSS_TENANT_ROLE_DENIED',
      'Administrators cannot modify roles belonging to another tenant.',
    );
  }

  if (input.actorScopeLevel !== 'tenant' && input.actorScopeLevel !== 'platform') {
    return deny(
      'SCOPE_ESCALATION_DENIED',
      'Only tenant-scoped administrators may modify custom tenant roles.',
    );
  }

  if (input.requestedPermissionCodes !== undefined) {
    for (const perm of input.requestedPermissionCodes) {
      if (!isRegisteredPermissionCode(perm)) {
        return deny('UNKNOWN_PERMISSION', `Permission "${perm}" is not in the approved registry.`);
      }
      if (perm === 'platform.tenant.manage') {
        return deny(
          'PLATFORM_PRIVILEGE_ESCALATION',
          'Platform governance permission cannot be attached to tenant custom roles.',
        );
      }
      if (!input.actorPermissions.has(perm)) {
        return deny(
          'UNAUTHORIZED_DELEGATION',
          `Actor cannot delegate permission "${perm}" that they do not hold.`,
        );
      }
    }
  }

  return ALLOW;
}

export interface RoleAssignmentPolicyInput {
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly actorIsPlatformAdmin: boolean;
  readonly actorTenantId: string;
  readonly targetTenantId: string;
  readonly actorScopeLevel: PermissionScopeLevel;
  readonly actorCompanyId?: string;
  readonly actorBranchId?: string;
  readonly actorPermissions: ReadonlySet<string>;
  readonly targetRoleIsSystem: boolean;
  readonly targetRoleTenantId: string | null;
  readonly targetRoleScopeLevel: PermissionScopeLevel;
  readonly targetRolePermissions: readonly string[];
  readonly assignmentScopeLevel: PermissionScopeLevel;
  readonly assignmentCompanyId?: string;
  readonly assignmentBranchId?: string;
  /**
   * The actor permission required to execute this delegation check.
   * Defaults to `'identity.role.assign'`; invitation workflows pass `'identity.user.invite'`
   * WITHOUT fabricating `'identity.role.assign'` into `actorPermissions` (Phase 03A FINDING-03).
   */
  readonly requiredActorPermission?: 'identity.role.assign' | 'identity.user.invite';
}

/**
 * Enforces all Phase 03 Section 18 privilege-escalation and scope-delegation invariants:
 * - No self-escalation / self-granting of roles
 * - No cross-tenant assignment or cross-tenant custom role usage
 * - No tenant admin granting protected platform roles
 * - No company admin operating outside their company or assigning tenant-wide roles
 * - No branch admin granting company-wide or cross-branch roles
 * - No delegating permissions the actor does not hold
 */
export function evaluateRoleAssignmentPolicy(input: RoleAssignmentPolicyInput): PolicyDecision {
  const requiredPerm = input.requiredActorPermission ?? 'identity.role.assign';
  if (!input.actorPermissions.has(requiredPerm)) {
    return deny('MISSING_PERMISSION', `Actor lacks ${requiredPerm} authority.`);
  }

  if (input.actorUserId === input.targetUserId) {
    return deny(
      'SELF_PRIVILEGE_MODIFICATION_DENIED',
      'Users cannot assign or escalate roles for themselves.',
    );
  }

  if (input.actorTenantId !== input.targetTenantId) {
    return deny(
      'CROSS_TENANT_ASSIGNMENT_DENIED',
      'Cross-tenant role assignment is strictly prohibited.',
    );
  }

  if (
    !input.targetRoleIsSystem &&
    (input.targetRoleTenantId === null || input.targetRoleTenantId !== input.actorTenantId)
  ) {
    return deny(
      'CROSS_TENANT_ROLE_DENIED',
      'Cannot assign a custom role defined in another tenant.',
    );
  }

  if (
    (input.targetRoleScopeLevel === 'platform' || input.assignmentScopeLevel === 'platform') &&
    !input.actorIsPlatformAdmin
  ) {
    return deny(
      'PLATFORM_PRIVILEGE_ESCALATION',
      'Tenant or company administrators cannot assign protected platform roles.',
    );
  }

  if (!isRoleAssignableAtScope(input.targetRoleScopeLevel, input.assignmentScopeLevel)) {
    return deny(
      'INCOMPATIBLE_ROLE_SCOPE',
      `Role of tier "${input.targetRoleScopeLevel}" cannot be assigned at "${input.assignmentScopeLevel}" scope.`,
    );
  }

  if (!isScopeBroadEnough(input.actorScopeLevel, input.assignmentScopeLevel)) {
    return deny(
      'SCOPE_ESCALATION_DENIED',
      `Actor at "${input.actorScopeLevel}" scope cannot grant "${input.assignmentScopeLevel}" scope access.`,
    );
  }

  if (input.actorScopeLevel === 'company') {
    if (!input.actorCompanyId || input.assignmentCompanyId !== input.actorCompanyId) {
      return deny(
        'CROSS_COMPANY_ASSIGNMENT_DENIED',
        'Company administrators can only assign roles within their authorised legal company.',
      );
    }
  }

  if (input.actorScopeLevel === 'branch') {
    if (
      !input.actorCompanyId ||
      !input.actorBranchId ||
      input.assignmentCompanyId !== input.actorCompanyId ||
      input.assignmentBranchId !== input.actorBranchId
    ) {
      return deny(
        'CROSS_BRANCH_ASSIGNMENT_DENIED',
        'Branch administrators can only assign roles within their authorised branch.',
      );
    }
  }

  if (!input.actorIsPlatformAdmin) {
    for (const perm of input.targetRolePermissions) {
      if (!input.actorPermissions.has(perm)) {
        return deny(
          'UNAUTHORIZED_DELEGATION',
          `Actor cannot delegate role containing unheld permission "${perm}".`,
        );
      }
    }
  }

  return ALLOW;
}

export interface LastAdminProtectionInput {
  readonly targetIsActiveTenantAdmin: boolean;
  readonly remainingActiveTenantAdminsCount: number;
}

/**
 * Prevents accidental tenant lockout by blocking suspension or role revocation of the last active Tenant Admin.
 */
export function evaluateLastAdminProtectionPolicy(input: LastAdminProtectionInput): PolicyDecision {
  if (input.targetIsActiveTenantAdmin && input.remainingActiveTenantAdminsCount < 1) {
    return deny(
      'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
      'Cannot suspend or revoke the last active Tenant Administrator for this tenant.',
    );
  }
  return ALLOW;
}
