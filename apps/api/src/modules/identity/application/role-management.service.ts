import { Inject, Injectable } from '@nestjs/common';
import type {
  AssignRoleRequest,
  CreateRoleRequest,
  PermissionDto,
  RoleAssignmentDto,
  RoleDto,
  UpdateRoleRequest,
} from '@erp/contracts';
import {
  evaluateRoleAssignmentPolicy,
  evaluateRoleCreationPolicy,
  evaluateRoleModificationPolicy,
} from '@erp/permissions';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { IDENTITY_REPOSITORY, type IdentityRepositoryPort } from './identity-repository.port';

@Injectable()
export class RoleManagementService {
  constructor(
    @Inject(IDENTITY_REPOSITORY)
    private readonly repo: IdentityRepositoryPort,
    private readonly authz: AuthorizationPolicyService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  async listPermissions(ctx: AuthenticatedRequestContext): Promise<readonly PermissionDto[]> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.permission.read',
      minScope: 'company',
    });
    return this.repo.listPermissions(ctx);
  }

  async listRoles(ctx: AuthenticatedRequestContext): Promise<readonly RoleDto[]> {
    this.authz.assertAuthorized(ctx, { permission: 'identity.role.read', minScope: 'company' });
    return this.repo.listRoles(ctx);
  }

  async createRole(ctx: AuthenticatedRequestContext, input: CreateRoleRequest): Promise<RoleDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.create',
      minScope: 'tenant',
      isWrite: true,
    });

    const decision = evaluateRoleCreationPolicy({
      actorScopeLevel: ctx.scopeLevel ?? 'branch',
      actorPermissions: ctx.effectivePermissions,
      targetScopeLevel: input.scopeLevel,
      requestedPermissionCodes: input.permissionCodes,
    });

    if (!decision.allowed) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'role',
        targetId: input.code,
        action: 'role.create.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: decision.code ?? 'ROLE_CREATION_DENIED',
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'role-delegation-denied',
        code: decision.code ?? 'ROLE_CREATION_DENIED',
        message: decision.reason ?? 'Role creation rejected by delegation policy.',
      });
    }

    return this.repo.createRole(ctx, input);
  }

  async updateRole(
    ctx: AuthenticatedRequestContext,
    roleId: string,
    input: UpdateRoleRequest,
  ): Promise<RoleDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.update',
      minScope: 'tenant',
      isWrite: true,
    });

    const targetRole = await this.repo.findRoleById(ctx, roleId);
    if (!targetRole) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'role-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested role was not found in your authorised tenant scope.',
      });
    }

    const decision = evaluateRoleModificationPolicy({
      actorTenantId: ctx.tenantId ?? '',
      actorScopeLevel: ctx.scopeLevel ?? 'branch',
      actorPermissions: ctx.effectivePermissions,
      targetRoleIsSystem: targetRole.isSystem,
      targetRoleTenantId: targetRole.tenantId,
      requestedPermissionCodes: input.permissionCodes,
    });

    if (!decision.allowed) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'role',
        targetId: roleId,
        action: 'role.update.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: decision.code ?? 'ROLE_MODIFICATION_DENIED',
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'role-modification-denied',
        code: decision.code ?? 'ROLE_MODIFICATION_DENIED',
        message: decision.reason ?? 'Role modification rejected by security policy.',
      });
    }

    return this.repo.updateRole(ctx, roleId, input);
  }

  async assignRole(
    ctx: AuthenticatedRequestContext,
    input: AssignRoleRequest,
  ): Promise<RoleAssignmentDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.assign',
      minScope: 'company',
      isWrite: true,
    });

    const targetRole = await this.repo.findRoleById(ctx, input.roleId);
    if (targetRole?.status !== 'active') {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'role-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested active role was not found in your authorised scope.',
      });
    }

    const targetUser = await this.repo.findUserById(ctx, input.userId);
    if (!targetUser) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'user-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Target user was not found in your authorised tenant scope.',
      });
    }

    const decision = evaluateRoleAssignmentPolicy({
      actorUserId: ctx.userId,
      targetUserId: input.userId,
      actorIsPlatformAdmin: ctx.isPlatformAdmin,
      actorTenantId: ctx.tenantId ?? '',
      targetTenantId: ctx.tenantId ?? '',
      actorScopeLevel: ctx.scopeLevel ?? 'branch',
      actorCompanyId: ctx.companyId ?? undefined,
      actorBranchId: ctx.branchId ?? undefined,
      actorPermissions: ctx.effectivePermissions,
      targetRoleIsSystem: targetRole.isSystem,
      targetRoleTenantId: targetRole.tenantId,
      targetRoleScopeLevel: targetRole.scopeLevel,
      targetRolePermissions: targetRole.permissions,
      assignmentScopeLevel: input.scopeLevel,
      assignmentCompanyId: input.companyId,
      assignmentBranchId: input.branchId,
    });

    if (!decision.allowed) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        branchId: ctx.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'role_assignment',
        targetId: input.userId,
        action: 'role_assignment.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: decision.code ?? 'ROLE_ASSIGNMENT_DENIED',
        metadata: { roleId: input.roleId, requestedScope: input.scopeLevel },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'privilege-escalation-denied',
        code: decision.code ?? 'ROLE_ASSIGNMENT_DENIED',
        message: decision.reason ?? 'Role assignment rejected by privilege-escalation policy.',
      });
    }

    return this.repo.assignRole(ctx, input);
  }

  async revokeRoleAssignment(
    ctx: AuthenticatedRequestContext,
    assignmentId: string,
    reason: string,
  ): Promise<RoleAssignmentDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.assign',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.revokeRoleAssignment(ctx, assignmentId, reason);
  }
}
