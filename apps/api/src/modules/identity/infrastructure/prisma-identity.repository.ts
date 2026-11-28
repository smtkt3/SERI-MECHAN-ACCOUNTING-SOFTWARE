import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  AssignRoleRequest,
  CreateRoleRequest,
  GrantMembershipRequest,
  InvitationDto,
  OffsetPaginatedResult,
  PermissionDto,
  RoleAssignmentDto,
  RoleDto,
  UpdateRoleRequest,
  UserSummaryDto,
  VerifiedJwtIdentity,
} from '@erp/contracts';
import {
  AccessScopeLevel,
  InvitationStatus,
  MembershipStatus,
  Prisma,
  RoleAssignmentStatus,
  RoleStatus,
  UserStatus,
} from '@erp/database';
import { evaluateLastAdminProtectionPolicy } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type {
  AcceptedInvitationResult,
  IdentityRepositoryPort,
  RoleDetailRecord,
} from '../application/identity-repository.port';

function mapInvitationAcceptPgError(error: unknown): never {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('INVITATION_NOT_FOUND') || msg.includes('INVITATION_INVALID')) {
    throw new DomainRuleViolationError({
      statusCode: 404,
      slug: 'invitation-not-found',
      code: 'INVITATION_NOT_FOUND',
      message: 'Invitation token is invalid or does not exist.',
    });
  }
  if (msg.includes('INVITATION_ALREADY_USED')) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'invitation-already-used',
      code: 'INVITATION_ALREADY_USED',
      message: 'This invitation has already been accepted and cannot be reused.',
    });
  }
  if (msg.includes('INVITATION_CANCELLED')) {
    throw new DomainRuleViolationError({
      statusCode: 410,
      slug: 'invitation-cancelled',
      code: 'INVITATION_CANCELLED',
      message: 'This invitation has been cancelled by an administrator.',
    });
  }
  if (msg.includes('INVITATION_EXPIRED')) {
    throw new DomainRuleViolationError({
      statusCode: 410,
      slug: 'invitation-expired',
      code: 'INVITATION_EXPIRED',
      message: 'This invitation has expired.',
    });
  }
  if (msg.includes('INVITATION_IDENTITY_MISMATCH')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'invitation-identity-mismatch',
      code: 'INVITATION_IDENTITY_MISMATCH',
      message: 'Authenticated identity email does not match the intended invitation recipient.',
    });
  }
  if (msg.includes('USER_ACCOUNT_INACTIVE')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'account-inactive',
      code: 'USER_ACCOUNT_INACTIVE',
      message: 'Suspended or deactivated accounts cannot accept invitations.',
    });
  }
  throw error;
}

@Injectable()
export class PrismaIdentityRepository implements IdentityRepositoryPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  async listUsers(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<UserSummaryDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (page - 1) * limit;

    return this.db.runInTenantTransaction(scope, async (tx) => {
      const where: Prisma.TenantMembershipWhereInput = {
        tenantId: scope.tenantId,
        ...(scope.companyId
          ? {
              companyMemberships: {
                some: {
                  tenantId: scope.tenantId,
                  companyId: scope.companyId,
                },
              },
            }
          : {}),
      };

      const [rows, total] = await Promise.all([
        tx.tenantMembership.findMany({
          where,
          include: { user: true },
          orderBy: { createdAt: 'asc' },
          skip,
          take: limit,
        }),
        tx.tenantMembership.count({ where }),
      ]);

      return {
        items: rows.map((tm) => ({
          id: tm.user.id,
          displayName: tm.user.displayName,
          primaryEmail: tm.user.primaryEmail,
          locale: tm.user.locale,
          timezone: tm.user.timezone,
          status: tm.user.status,
          tenantMembershipStatus: tm.status,
          version: tm.user.version,
          createdAt: tm.user.createdAt.toISOString(),
          updatedAt: tm.user.updatedAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    });
  }

  async findUserById(
    ctx: AuthenticatedRequestContext,
    userId: string,
  ): Promise<UserSummaryDto | null> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const tm = await tx.tenantMembership.findFirst({
        where: {
          tenantId: scope.tenantId,
          userId,
          ...(scope.companyId
            ? {
                companyMemberships: {
                  some: { tenantId: scope.tenantId, companyId: scope.companyId },
                },
              }
            : {}),
        },
        include: { user: true },
      });
      if (!tm) {
        return null;
      }
      return {
        id: tm.user.id,
        displayName: tm.user.displayName,
        primaryEmail: tm.user.primaryEmail,
        locale: tm.user.locale,
        timezone: tm.user.timezone,
        status: tm.user.status,
        tenantMembershipStatus: tm.status,
        version: tm.user.version,
        createdAt: tm.user.createdAt.toISOString(),
        updatedAt: tm.user.updatedAt.toISOString(),
      };
    });
  }

  async countOtherActiveTenantAdmins(
    ctx: AuthenticatedRequestContext,
    excludeUserId: string,
  ): Promise<number> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      return tx.roleAssignment.count({
        where: {
          tenantId: scope.tenantId,
          status: RoleAssignmentStatus.active,
          scopeLevel: AccessScopeLevel.tenant,
          userId: { not: excludeUserId },
          role: { code: 'tenant_admin', isSystem: true, status: RoleStatus.active },
          user: { status: UserStatus.active },
        },
      });
    });
  }

  async isUserActiveTenantAdmin(
    ctx: AuthenticatedRequestContext,
    userId: string,
  ): Promise<boolean> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const count = await tx.roleAssignment.count({
        where: {
          tenantId: scope.tenantId,
          userId,
          status: RoleAssignmentStatus.active,
          scopeLevel: AccessScopeLevel.tenant,
          role: { code: 'tenant_admin', isSystem: true, status: RoleStatus.active },
        },
      });
      return count > 0;
    });
  }

  async updateUserStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<UserSummaryDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const tm = await tx.tenantMembership.findFirst({
        where: { tenantId: scope.tenantId, userId: targetUserId },
        include: { user: true },
      });
      if (!tm) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'user-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Target user was not found in your authorised tenant scope.',
        });
      }

      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: {
          status: nextStatus === 'suspended' ? UserStatus.suspended : UserStatus.active,
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user',
        targetId: targetUserId,
        action: nextStatus === 'suspended' ? 'user.suspended' : 'user.activated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { previousStatus: tm.user.status, newStatus: updated.status },
      });

      return {
        id: updated.id,
        displayName: updated.displayName,
        primaryEmail: updated.primaryEmail,
        locale: updated.locale,
        timezone: updated.timezone,
        status: updated.status,
        tenantMembershipStatus: tm.status,
        version: updated.version,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      };
    });
  }

  async grantMembership(
    ctx: AuthenticatedRequestContext,
    input: GrantMembershipRequest,
  ): Promise<{ membershipId: string; scopeLevel: 'company' | 'branch'; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const tm = await tx.tenantMembership.findFirst({
        where: {
          tenantId: scope.tenantId,
          userId: input.userId,
          status: MembershipStatus.active,
        },
      });
      if (!tm) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'tenant-membership-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Target user does not hold an active membership in this tenant.',
        });
      }

      const company = await tx.company.findFirst({
        where: { id: input.companyId, tenantId: scope.tenantId },
        select: { id: true },
      });
      if (!company) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'company-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Target legal company was not found in this tenant.',
        });
      }

      const companyMembership = await tx.companyMembership.upsert({
        where: {
          tenantId_companyId_userId: {
            tenantId: scope.tenantId,
            companyId: input.companyId,
            userId: input.userId,
          },
        },
        update: {
          status: MembershipStatus.active,
          version: { increment: 1 },
        },
        create: {
          tenantId: scope.tenantId,
          companyId: input.companyId,
          tenantMembershipId: tm.id,
          userId: input.userId,
          status: MembershipStatus.active,
        },
      });

      if (input.branchId) {
        const branch = await tx.branch.findFirst({
          where: { id: input.branchId, tenantId: scope.tenantId, companyId: input.companyId },
          select: { id: true },
        });
        if (!branch) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'branch-company-mismatch',
            code: 'BRANCH_COMPANY_MISMATCH',
            message: 'Specified branch does not belong to the specified legal company.',
          });
        }

        const branchMembership = await tx.branchMembership.upsert({
          where: {
            tenantId_companyId_branchId_userId: {
              tenantId: scope.tenantId,
              companyId: input.companyId,
              branchId: input.branchId,
              userId: input.userId,
            },
          },
          update: {
            status: MembershipStatus.active,
            version: { increment: 1 },
          },
          create: {
            tenantId: scope.tenantId,
            companyId: input.companyId,
            branchId: input.branchId,
            companyMembershipId: companyMembership.id,
            userId: input.userId,
            status: MembershipStatus.active,
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId: input.companyId,
          branchId: input.branchId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'branch_membership',
          targetId: branchMembership.id,
          action: 'membership.granted',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { targetUserId: input.userId, scopeLevel: 'branch' },
        });

        return {
          membershipId: branchMembership.id,
          scopeLevel: 'branch',
          status: branchMembership.status,
        };
      }

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: input.companyId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'company_membership',
        targetId: companyMembership.id,
        action: 'membership.granted',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: { targetUserId: input.userId, scopeLevel: 'company' },
      });

      return {
        membershipId: companyMembership.id,
        scopeLevel: 'company',
        status: companyMembership.status,
      };
    });
  }

  async revokeCompanyMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.companyMembership.findFirst({
        where: { id: membershipId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'membership-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Company membership was not found in your authorised scope.',
        });
      }

      const updated = await tx.companyMembership.update({
        where: { id: existing.id },
        data: {
          status: MembershipStatus.revoked,
          version: { increment: 1 },
        },
      });

      await tx.branchMembership.updateMany({
        where: { companyMembershipId: existing.id, status: MembershipStatus.active },
        data: { status: MembershipStatus.revoked },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: existing.companyId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'company_membership',
        targetId: existing.id,
        action: 'membership.revoked',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { targetUserId: existing.userId },
      });

      return { membershipId: updated.id, status: updated.status };
    });
  }

  async listPermissions(ctx: AuthenticatedRequestContext): Promise<readonly PermissionDto[]> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const rows = await tx.permission.findMany({ orderBy: { code: 'asc' } });
      return rows.map((p) => ({
        id: p.id,
        code: p.code,
        module: p.module,
        scopeLevel: p.scopeLevel,
        sensitivity: p.sensitivity,
        requiresMfa: p.requiresMfa,
        requiresSod: p.requiresSod,
        isImplemented: p.isImplemented,
        description: p.description,
      }));
    });
  }

  async listRoles(ctx: AuthenticatedRequestContext): Promise<readonly RoleDto[]> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const rows = await tx.role.findMany({
        include: {
          rolePermissions: {
            include: { permission: { select: { code: true } } },
          },
        },
        orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
      });

      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        code: r.code,
        name: r.name,
        description: r.description,
        scopeLevel: r.scopeLevel,
        isSystem: r.isSystem,
        status: r.status,
        version: r.version,
        permissions: r.rolePermissions.map((rp) => rp.permission.code).sort(),
      }));
    });
  }

  async findRoleById(
    ctx: AuthenticatedRequestContext,
    roleId: string,
  ): Promise<RoleDetailRecord | null> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const r = await tx.role.findFirst({
        where: { id: roleId },
        include: {
          rolePermissions: {
            include: { permission: { select: { code: true } } },
          },
        },
      });
      if (!r) {
        return null;
      }
      return {
        id: r.id,
        tenantId: r.tenantId,
        code: r.code,
        name: r.name,
        description: r.description,
        scopeLevel: r.scopeLevel,
        isSystem: r.isSystem,
        status: r.status,
        version: r.version,
        permissions: r.rolePermissions.map((rp) => rp.permission.code).sort(),
      };
    });
  }

  async createRole(ctx: AuthenticatedRequestContext, input: CreateRoleRequest): Promise<RoleDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const permRows = await tx.permission.findMany({
          where: { code: { in: [...input.permissionCodes] } },
          select: { id: true, code: true },
        });
        if (permRows.length !== new Set(input.permissionCodes).size) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'unknown-permission',
            code: 'UNKNOWN_PERMISSION',
            message: 'One or more permission codes are not registered in the permission registry.',
          });
        }

        const created = await tx.role.create({
          data: {
            tenantId: scope.tenantId,
            code: input.code,
            name: input.name,
            description: input.description ?? null,
            scopeLevel: AccessScopeLevel[input.scopeLevel],
            isSystem: false,
            status: RoleStatus.active,
            rolePermissions: {
              create: permRows.map((p) => ({ permissionId: p.id })),
            },
          },
        });

        const sortedPerms = permRows.map((p) => p.code).sort();
        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'role',
          targetId: created.id,
          action: 'role.created',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: {
            code: created.code,
            scopeLevel: created.scopeLevel,
            permissions: sortedPerms,
          },
        });

        return {
          id: created.id,
          tenantId: created.tenantId,
          code: created.code,
          name: created.name,
          description: created.description,
          scopeLevel: created.scopeLevel,
          isSystem: created.isSystem,
          status: created.status,
          version: created.version,
          permissions: sortedPerms,
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'duplicate-role-code',
          code: 'DUPLICATE_ROLE_CODE',
          message: 'A custom role with that code already exists in this tenant.',
        });
      }
      throw error;
    }
  }

  async updateRole(
    ctx: AuthenticatedRequestContext,
    roleId: string,
    input: UpdateRoleRequest,
  ): Promise<RoleDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.role.findFirst({
        where: { id: roleId, tenantId: scope.tenantId, isSystem: false },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'role-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested custom tenant role was not found.',
        });
      }

      if (existing.version !== input.version) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          message: `Role version conflict: expected ${String(input.version)} but found ${String(existing.version)}.`,
        });
      }

      if (input.permissionCodes !== undefined) {
        const permRows = await tx.permission.findMany({
          where: { code: { in: [...input.permissionCodes] } },
          select: { id: true, code: true },
        });
        if (permRows.length !== new Set(input.permissionCodes).size) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'unknown-permission',
            code: 'UNKNOWN_PERMISSION',
            message: 'One or more permission codes are not registered in the permission registry.',
          });
        }
        await tx.rolePermission.deleteMany({ where: { roleId: existing.id } });
        await tx.rolePermission.createMany({
          data: permRows.map((p) => ({ roleId: existing.id, permissionId: p.id })),
        });
      }

      const updated = await tx.role.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status !== undefined ? { status: RoleStatus[input.status] } : {}),
          version: { increment: 1 },
        },
        include: {
          rolePermissions: { include: { permission: { select: { code: true } } } },
        },
      });

      const permissions = updated.rolePermissions.map((rp) => rp.permission.code).sort();
      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'role',
        targetId: updated.id,
        action: 'role.updated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: { versionBefore: existing.version, versionAfter: updated.version, permissions },
      });

      return {
        id: updated.id,
        tenantId: updated.tenantId,
        code: updated.code,
        name: updated.name,
        description: updated.description,
        scopeLevel: updated.scopeLevel,
        isSystem: updated.isSystem,
        status: updated.status,
        version: updated.version,
        permissions,
      };
    });
  }

  async assignRole(
    ctx: AuthenticatedRequestContext,
    input: AssignRoleRequest,
  ): Promise<RoleAssignmentDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const assignment = await tx.roleAssignment.create({
          data: {
            tenantId: scope.tenantId,
            userId: input.userId,
            roleId: input.roleId,
            scopeLevel: AccessScopeLevel[input.scopeLevel],
            companyId: input.companyId ?? null,
            branchId: input.branchId ?? null,
            status: RoleAssignmentStatus.active,
            assignedByUserId: ctx.userId,
          },
          include: { role: { select: { code: true, name: true } } },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId: assignment.companyId,
          branchId: assignment.branchId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'role_assignment',
          targetId: assignment.id,
          action: 'role.assigned',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: {
            targetUserId: assignment.userId,
            roleCode: assignment.role.code,
            scopeLevel: assignment.scopeLevel,
          },
        });

        return {
          id: assignment.id,
          tenantId: assignment.tenantId,
          userId: assignment.userId,
          roleId: assignment.roleId,
          roleCode: assignment.role.code,
          roleName: assignment.role.name,
          scopeLevel: assignment.scopeLevel,
          companyId: assignment.companyId,
          branchId: assignment.branchId,
          status: assignment.status,
          createdAt: assignment.createdAt.toISOString(),
        };
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('Duplicate active role assignment')) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'duplicate-role-assignment',
          code: 'DUPLICATE_ROLE_ASSIGNMENT',
          message: 'User already holds this active role assignment in the specified scope.',
        });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new DomainRuleViolationError({
          statusCode: 422,
          slug: 'invalid-scope-reference',
          code: 'INVALID_SCOPE_REFERENCE',
          message: 'Target user, company, or branch does not belong to this tenant hierarchy.',
        });
      }
      throw error;
    }
  }

  async revokeRoleAssignment(
    ctx: AuthenticatedRequestContext,
    assignmentId: string,
    reason: string,
  ): Promise<RoleAssignmentDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.roleAssignment.findFirst({
        where: { id: assignmentId, tenantId: scope.tenantId },
        include: { role: { select: { code: true, name: true, isSystem: true } } },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'role-assignment-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Role assignment was not found in your authorised scope.',
        });
      }

      if (existing.status === RoleAssignmentStatus.revoked) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'role-assignment-already-revoked',
          code: 'ROLE_ASSIGNMENT_ALREADY_REVOKED',
          message: 'Role assignment has already been revoked.',
        });
      }

      const isTenantAdminRole =
        existing.role.isSystem &&
        existing.role.code === 'tenant_admin' &&
        existing.scopeLevel === AccessScopeLevel.tenant;

      if (isTenantAdminRole) {
        const remaining = await tx.roleAssignment.count({
          where: {
            tenantId: scope.tenantId,
            id: { not: existing.id },
            status: RoleAssignmentStatus.active,
            scopeLevel: AccessScopeLevel.tenant,
            role: { code: 'tenant_admin', isSystem: true, status: RoleStatus.active },
            user: { status: UserStatus.active },
          },
        });
        const guard = evaluateLastAdminProtectionPolicy({
          targetIsActiveTenantAdmin: true,
          remainingActiveTenantAdminsCount: remaining,
        });
        if (!guard.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'last-admin-lockout',
            code: guard.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
            message: guard.reason ?? 'Cannot revoke the last active tenant administrator.',
          });
        }
      }

      const updated = await tx.roleAssignment.update({
        where: { id: existing.id },
        data: {
          status: RoleAssignmentStatus.revoked,
          revokedByUserId: ctx.userId,
          revokedAt: new Date(),
        },
        include: { role: { select: { code: true, name: true } } },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.companyId,
        branchId: updated.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'role_assignment',
        targetId: updated.id,
        action: 'role.revoked',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { targetUserId: updated.userId, roleCode: updated.role.code },
      });

      return {
        id: updated.id,
        tenantId: updated.tenantId,
        userId: updated.userId,
        roleId: updated.roleId,
        roleCode: updated.role.code,
        roleName: updated.role.name,
        scopeLevel: updated.scopeLevel,
        companyId: updated.companyId,
        branchId: updated.branchId,
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
      };
    });
  }

  async createInvitation(
    ctx: AuthenticatedRequestContext,
    params: {
      readonly email: string;
      readonly roleId: string;
      readonly scopeLevel: 'tenant' | 'company' | 'branch';
      readonly companyId: string | null;
      readonly branchId: string | null;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
  ): Promise<InvitationDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const created = await tx.userInvitation.create({
        data: {
          tenantId: scope.tenantId,
          companyId: params.companyId,
          branchId: params.branchId,
          roleId: params.roleId,
          scopeLevel: AccessScopeLevel[params.scopeLevel],
          email: params.email,
          tokenHash: params.tokenHash,
          status: InvitationStatus.pending,
          providerSyncStatus: 'local_captured',
          expiresAt: params.expiresAt,
          invitedByUserId: ctx.userId,
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: created.companyId,
        branchId: created.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user_invitation',
        targetId: created.id,
        action: 'invitation.created',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: {
          roleId: created.roleId,
          scopeLevel: created.scopeLevel,
          providerSyncStatus: created.providerSyncStatus,
        },
      });

      return {
        id: created.id,
        tenantId: created.tenantId,
        companyId: created.companyId,
        branchId: created.branchId,
        roleId: created.roleId,
        scopeLevel: created.scopeLevel,
        email: created.email,
        status: created.status,
        providerSyncStatus: created.providerSyncStatus,
        expiresAt: created.expiresAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async listInvitations(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<InvitationDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (page - 1) * limit;
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const where: Prisma.UserInvitationWhereInput = { tenantId: scope.tenantId };
      const [rows, total] = await Promise.all([
        tx.userInvitation.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        tx.userInvitation.count({ where }),
      ]);

      return {
        items: rows.map((inv) => ({
          id: inv.id,
          tenantId: inv.tenantId,
          companyId: inv.companyId,
          branchId: inv.branchId,
          roleId: inv.roleId,
          scopeLevel: inv.scopeLevel,
          email: inv.email,
          status: inv.status,
          providerSyncStatus: inv.providerSyncStatus,
          expiresAt: inv.expiresAt.toISOString(),
          createdAt: inv.createdAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    });
  }

  async cancelInvitation(
    ctx: AuthenticatedRequestContext,
    invitationId: string,
  ): Promise<InvitationDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.userInvitation.findFirst({
        where: { id: invitationId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'invitation-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Invitation was not found in your authorised scope.',
        });
      }
      if (existing.status !== InvitationStatus.pending) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'invitation-not-pending',
          code: 'INVITATION_NOT_PENDING',
          message: `Cannot cancel invitation in "${existing.status}" state.`,
        });
      }

      const updated = await tx.userInvitation.update({
        where: { id: existing.id },
        data: {
          status: InvitationStatus.cancelled,
          cancelledByUserId: ctx.userId,
          cancelledAt: new Date(),
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.companyId,
        branchId: updated.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user_invitation',
        targetId: updated.id,
        action: 'invitation.cancelled',
        outcome: 'success',
        correlationId: ctx.correlationId,
      });

      return {
        id: updated.id,
        tenantId: updated.tenantId,
        companyId: updated.companyId,
        branchId: updated.branchId,
        roleId: updated.roleId,
        scopeLevel: updated.scopeLevel,
        email: updated.email,
        status: updated.status,
        providerSyncStatus: updated.providerSyncStatus,
        expiresAt: updated.expiresAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
      };
    });
  }

  async acceptInvitationAtomically(params: {
    readonly tokenHash: string;
    readonly verifiedJwt: VerifiedJwtIdentity;
    readonly displayName?: string;
    readonly correlationId: string;
  }): Promise<AcceptedInvitationResult> {
    const pool = this.db.requirePool();
    try {
      const res = await pool.query<{ result: AcceptedInvitationResult }>(
        `SELECT platform.accept_user_invitation(
          $1, $2, $3, $4, $5, $6,
          $7::uuid, $8::uuid, $9::uuid, $10::uuid, $11::uuid, $12::uuid, $13::uuid
        ) AS result`,
        [
          params.tokenHash,
          params.verifiedJwt.provider,
          params.verifiedJwt.authUserId,
          params.verifiedJwt.email ?? '',
          params.displayName ?? '',
          params.correlationId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      const row = res.rows[0]?.result;
      if (!row) {
        throw new Error('Unexpected empty result from platform.accept_user_invitation.');
      }
      return row;
    } catch (error) {
      await this.securityAudit.recordStandalone({
        actorSubject: params.verifiedJwt.authUserId,
        targetType: 'user_invitation',
        action: 'invitation.accept.denied',
        outcome: 'denied',
        correlationId: params.correlationId,
        reason: error instanceof Error ? error.message.slice(0, 120) : 'INVITATION_ACCEPT_FAILED',
      });
      mapInvitationAcceptPgError(error);
    }
  }
}
