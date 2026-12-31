import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { dhakaCustomRolePrefix } from '@erp/contracts';
import type {
  AccessRevision,
  AccessUpdate,
  BranchAccessUpdate,
  BranchAccessDirectory,
  AssignRoleRequest,
  CompanyUserAccess,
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
  BranchStatus,
  CompanyStatus,
  InvitationStatus,
  MembershipStatus,
  Prisma,
  RoleAssignmentStatus,
  RoleStatus,
  UserStatus,
} from '@erp/database';
import { evaluateLastAdminProtectionPolicy, type PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import { isDhakaRoleManager } from '../../../core/tenancy/company-edition';
import {
  ResolvedUserMembershipsSchema,
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type {
  AcceptedInvitationResult,
  GlobalUserStatusResult,
  IdentityRepositoryPort,
  InvitationProviderSyncStatus,
  RoleDetailRecord,
} from '../application/identity-repository.port';

const TENANT_ADMIN_CORE_PERMISSIONS = [
  'identity.role.assign',
  'identity.user.suspend',
  'identity.membership.manage',
] as const;

function hasTenantAdminCorePermissions(permissions: readonly string[]): boolean {
  const set = new Set(permissions);
  return TENANT_ADMIN_CORE_PERMISSIONS.every((perm) => set.has(perm));
}

function checkOwnerGuard(error: unknown): void {
  const reason = error instanceof Error ? error.message : '';
  if (reason.includes('SUBSCRIPTION_STAFF_LIMIT'))
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'staff-limit',
      code: 'SUBSCRIPTION_STAFF_LIMIT',
      message:
        'All staff seats are in use. Release a seat or increase the allowance before continuing.',
    });
  if (reason.includes('COMPANY_OWNER_PROTECTED'))
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'company-owner',
      code: 'COMPANY_OWNER_PROTECTED',
      message: 'Transfer ownership before removing the company owner or their access.',
    });
}
function mapOwnerGuard(error: unknown): never {
  checkOwnerGuard(error);
  throw error;
}
function mapInvitationAcceptPgError(error: unknown): never {
  checkOwnerGuard(error);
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
  if (msg.includes('INVITATION_ORGANISATION_INACTIVE')) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'invitation-organisation-inactive',
      code: 'INVITATION_ORGANISATION_INACTIVE',
      message: 'Target organisation, company, or branch for this invitation is no longer active.',
    });
  }
  if (msg.includes('INVITATION_ROLE_INACTIVE')) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'invitation-role-inactive',
      code: 'INVITATION_ROLE_INACTIVE',
      message: 'Target role for this invitation is no longer active or valid.',
    });
  }
  if (msg.includes('INVITATION_INVITER_UNAUTHORIZED')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'invitation-inviter-unauthorized',
      code: 'INVITATION_INVITER_UNAUTHORIZED',
      message:
        'This invitation can no longer be accepted because the inviter is inactive or no longer authorised to delegate the requested role.',
    });
  }
  if (msg.includes('TENANT_MEMBERSHIP_SUSPENDED')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'tenant-membership-suspended',
      code: 'TENANT_MEMBERSHIP_SUSPENDED',
      message:
        'Your membership in this tenant is currently suspended and cannot be reactivated via invitation.',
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

function mapGlobalUserStatusPgError(error: unknown): never {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('PLATFORM_ADMIN_REQUIRED')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'platform-admin-required',
      code: 'PLATFORM_ADMIN_REQUIRED',
      message: 'Global user status changes are restricted strictly to Platform Super Admins.',
    });
  }
  if (msg.includes('SELF_SUSPENSION_PROHIBITED')) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'self-suspension-prohibited',
      code: 'SELF_SUSPENSION_PROHIBITED',
      message: 'Administrators cannot suspend their own account.',
    });
  }
  if (msg.includes('LAST_TENANT_ADMIN_LOCKOUT_PREVENTED')) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'last-admin-lockout',
      code: 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
      message: 'Cannot globally suspend the last active administrator of an active tenant.',
    });
  }
  if (msg.includes('USER_NOT_FOUND')) {
    throw new DomainRuleViolationError({
      statusCode: 404,
      slug: 'user-not-found',
      code: 'RESOURCE_NOT_FOUND',
      message: 'Target user was not found.',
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

  /**
   * Acquires an exclusive row lock on `platform.tenants` for the active transaction to serialize
   * concurrent tenant administration mutations (FINDING-04) AND re-verifies the actor's live
   * committed authorisation inside the locked snapshot so concurrently revoked admins cannot
   * execute administrative mutations (Section 9).
   */
  private async lockTenantAndVerifyActorAuthority(
    tx: Prisma.TransactionClient,
    ctx: AuthenticatedRequestContext,
    tenantId: string,
    requiredPermission: PermissionCode,
  ): Promise<void> {
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "platform"."tenants" WHERE "id" = ${tenantId}::uuid FOR UPDATE`,
    );

    const rows = await tx.$queryRaw<{ payload: unknown }[]>(
      Prisma.sql`SELECT "platform"."resolve_user_memberships"(${ctx.provider}, ${ctx.externalSubject}) AS payload`,
    );
    const rawPayload = rows[0]?.payload;
    if (!rawPayload) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'authorization-revoked-concurrently',
        code: 'AUTHORIZATION_REVOKED_CONCURRENTLY',
        message: 'Actor identity is no longer active.',
      });
    }

    const fresh = ResolvedUserMembershipsSchema.parse(rawPayload);
    if (fresh.user.status !== 'active' || fresh.user.identityStatus !== 'active') {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'authorization-revoked-concurrently',
        code: 'AUTHORIZATION_REVOKED_CONCURRENTLY',
        message: 'Actor account is no longer active.',
      });
    }

    const activeTm = fresh.tenantMemberships.find(
      (tm) =>
        tm.tenantId === tenantId &&
        tm.membershipStatus === 'active' &&
        tm.tenantStatus === 'active',
    );
    if (!activeTm) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'authorization-revoked-concurrently',
        code: 'AUTHORIZATION_REVOKED_CONCURRENTLY',
        message: 'Actor tenant membership was concurrently suspended or revoked.',
      });
    }

    const stillHoldsPermission = fresh.roleAssignments.some((ra) => {
      if (ra.tenantId !== tenantId || ra.status !== 'active') {
        return false;
      }
      const coversScope =
        ra.scopeLevel === 'tenant' ||
        (ra.scopeLevel === 'company' &&
          (ctx.scopeLevel === 'company' || ctx.scopeLevel === 'branch') &&
          ctx.companyId !== null &&
          ra.companyId === ctx.companyId) ||
        (ra.scopeLevel === 'branch' &&
          ctx.scopeLevel === 'branch' &&
          ctx.companyId !== null &&
          ctx.branchId !== null &&
          ra.companyId === ctx.companyId &&
          ra.branchId === ctx.branchId);
      return coversScope && ra.permissions.includes(requiredPermission);
    });

    if (
      !stillHoldsPermission ||
      (ctx.companyLocale?.edition === 'BD' &&
        [
          'identity.role.create',
          'identity.role.update',
          'identity.user.invite',
          'identity.invitation.cancel',
        ].includes(requiredPermission) &&
        (fresh.user.id !== ctx.userId || !isDhakaRoleManager(fresh)))
    ) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'authorization-revoked-concurrently',
        code: 'AUTHORIZATION_REVOKED_CONCURRENTLY',
        message: `Actor permission "${requiredPermission}" was concurrently revoked.`,
      });
    }
  }

  /**
   * Counts distinct active users in `tenantId` who hold active tenant-administration authority
   * inside the already-locked transaction (requiring active `user`, active `tenant_membership`,
   * active `role_assignment` at `tenant` scope, and active role granting either system `tenant_admin`
   * or the core tenant-admin permission triad).
   */
  private async countEffectiveTenantAdminsInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    exclude?: {
      readonly userId?: string;
      readonly roleAssignmentId?: string;
      readonly roleId?: string;
    },
  ): Promise<number> {
    const activeAssignments = await tx.roleAssignment.findMany({
      where: {
        tenantId,
        status: RoleAssignmentStatus.active,
        scopeLevel: AccessScopeLevel.tenant,
        ...(exclude?.userId ? { userId: { not: exclude.userId } } : {}),
        ...(exclude?.roleAssignmentId ? { id: { not: exclude.roleAssignmentId } } : {}),
        ...(exclude?.roleId ? { roleId: { not: exclude.roleId } } : {}),
        role: { status: RoleStatus.active },
        user: { status: UserStatus.active },
        tenantMembership: { status: MembershipStatus.active },
      },
      include: {
        role: {
          include: {
            rolePermissions: {
              include: { permission: { select: { code: true } } },
            },
          },
        },
      },
    });

    const adminUserIds = new Set<string>();
    for (const assignment of activeAssignments) {
      const isSystemTenantAdmin =
        assignment.role.isSystem && assignment.role.code === 'tenant_admin';
      const perms = assignment.role.rolePermissions.map((rp) => rp.permission.code);
      if (isSystemTenantAdmin || hasTenantAdminCorePermissions(perms)) {
        adminUserIds.add(assignment.userId);
      }
    }
    return adminUserIds.size;
  }

  private async isUserEffectiveTenantAdminInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    const assignments = await tx.roleAssignment.findMany({
      where: {
        tenantId,
        userId,
        status: RoleAssignmentStatus.active,
        scopeLevel: AccessScopeLevel.tenant,
        role: { status: RoleStatus.active },
        user: { status: UserStatus.active },
        tenantMembership: { status: MembershipStatus.active },
      },
      include: {
        role: {
          include: {
            rolePermissions: {
              include: { permission: { select: { code: true } } },
            },
          },
        },
      },
    });

    return assignments.some(
      (ra) =>
        (ra.role.isSystem && ra.role.code === 'tenant_admin') ||
        hasTenantAdminCorePermissions(ra.role.rolePermissions.map((rp) => rp.permission.code)),
    );
  }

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

  async updateTenantMembershipStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<UserSummaryDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db
      .runInTenantTransaction(scope, async (tx) => {
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.user.suspend',
        );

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

        if (nextStatus === 'suspended') {
          const targetIsAdmin = await this.isUserEffectiveTenantAdminInTx(
            tx,
            scope.tenantId,
            targetUserId,
          );
          const remainingAdmins = await this.countEffectiveTenantAdminsInTx(tx, scope.tenantId, {
            userId: targetUserId,
          });
          const lockoutCheck = evaluateLastAdminProtectionPolicy({
            targetIsActiveTenantAdmin: targetIsAdmin,
            remainingActiveTenantAdminsCount: remainingAdmins,
          });
          if (!lockoutCheck.allowed) {
            throw new DomainRuleViolationError({
              statusCode: 409,
              slug: 'last-admin-lockout',
              code: lockoutCheck.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
              message:
                lockoutCheck.reason ?? 'Cannot suspend the last active tenant administrator.',
            });
          }
        } else if (tm.user.status !== UserStatus.active) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'global-user-inactive',
            code: 'GLOBAL_USER_INACTIVE',
            message:
              'Cannot reactivate tenant membership while the global user account is suspended or deactivated.',
          });
        }

        const updatedTm = await tx.tenantMembership.update({
          where: { id: tm.id },
          data: {
            status:
              nextStatus === 'suspended' ? MembershipStatus.suspended : MembershipStatus.active,
            version: { increment: 1 },
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'tenant_membership',
          targetId: tm.id,
          action:
            nextStatus === 'suspended' ? 'tenant_member.suspended' : 'tenant_member.activated',
          outcome: 'success',
          correlationId: ctx.correlationId,
          reason,
          metadata: {
            targetUserId,
            previousStatus: tm.status,
            newStatus: updatedTm.status,
            scope: 'tenant',
          },
        });

        return {
          id: tm.user.id,
          displayName: tm.user.displayName,
          primaryEmail: tm.user.primaryEmail,
          locale: tm.user.locale,
          timezone: tm.user.timezone,
          status: tm.user.status,
          tenantMembershipStatus: updatedTm.status,
          version: tm.user.version,
          createdAt: tm.user.createdAt.toISOString(),
          updatedAt: updatedTm.updatedAt.toISOString(),
        };
      })
      .catch(mapOwnerGuard);
  }

  async updateGlobalUserStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<GlobalUserStatusResult> {
    const pool = this.db.requirePool();
    try {
      const res = await pool.query<{ result: GlobalUserStatusResult }>(
        `SELECT platform.set_global_user_status(
          $1::uuid, $2, $3::uuid, $4::platform.user_status, $5, $6, $7::uuid
        ) AS result`,
        [
          ctx.userId,
          ctx.externalSubject,
          targetUserId,
          nextStatus,
          reason,
          ctx.correlationId,
          randomUUID(),
        ],
      );
      const row = res.rows[0]?.result;
      if (!row) {
        throw new Error('Unexpected empty result from platform.set_global_user_status.');
      }
      return row;
    } catch (error) {
      mapGlobalUserStatusPgError(error);
    }
  }

  async grantMembership(
    ctx: AuthenticatedRequestContext,
    input: GrantMembershipRequest,
  ): Promise<{ membershipId: string; scopeLevel: 'company' | 'branch'; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      await this.lockTenantAndVerifyActorAuthority(
        tx,
        ctx,
        scope.tenantId,
        'identity.membership.manage',
      );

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
        where: { id: input.companyId, tenantId: scope.tenantId, status: CompanyStatus.active },
        select: { id: true },
      });
      if (!company) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'company-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Target active legal company was not found in this tenant.',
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
          where: {
            id: input.branchId,
            tenantId: scope.tenantId,
            companyId: input.companyId,
            status: BranchStatus.active,
          },
          select: { id: true },
        });
        if (!branch) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'branch-company-mismatch',
            code: 'BRANCH_COMPANY_MISMATCH',
            message: 'Specified active branch does not belong to the specified legal company.',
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

  async revokeTenantMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'tenant'; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db
      .runInTenantTransaction(scope, async (tx) => {
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.membership.manage',
        );

        const existing = await tx.tenantMembership.findFirst({
          where: { id: membershipId, tenantId: scope.tenantId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'membership-not-found',
            code: 'RESOURCE_NOT_FOUND',
            message: 'Tenant membership was not found in your authorised scope.',
          });
        }

        if (existing.userId === ctx.userId) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'self-revocation-prohibited',
            code: 'SELF_REVOCATION_PROHIBITED',
            message: 'Administrators cannot revoke their own tenant membership.',
          });
        }

        const targetIsAdmin = await this.isUserEffectiveTenantAdminInTx(
          tx,
          scope.tenantId,
          existing.userId,
        );
        const remainingAdmins = await this.countEffectiveTenantAdminsInTx(tx, scope.tenantId, {
          userId: existing.userId,
        });
        const guard = evaluateLastAdminProtectionPolicy({
          targetIsActiveTenantAdmin: targetIsAdmin,
          remainingActiveTenantAdminsCount: remainingAdmins,
        });
        if (!guard.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'last-admin-lockout',
            code: guard.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
            message: guard.reason ?? 'Cannot revoke membership of the last active tenant admin.',
          });
        }

        const updated = await tx.tenantMembership.update({
          where: { id: existing.id },
          data: { status: MembershipStatus.revoked, version: { increment: 1 } },
        });

        await tx.companyMembership.updateMany({
          where: { tenantMembershipId: existing.id, status: MembershipStatus.active },
          data: { status: MembershipStatus.revoked },
        });
        await tx.branchMembership.updateMany({
          where: {
            tenantId: scope.tenantId,
            userId: existing.userId,
            status: MembershipStatus.active,
          },
          data: { status: MembershipStatus.revoked },
        });
        await tx.roleAssignment.updateMany({
          where: {
            tenantId: scope.tenantId,
            userId: existing.userId,
            status: RoleAssignmentStatus.active,
          },
          data: {
            status: RoleAssignmentStatus.revoked,
            revokedByUserId: ctx.userId,
            revokedAt: new Date(),
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'tenant_membership',
          targetId: existing.id,
          action: 'tenant_membership.revoked',
          outcome: 'success',
          correlationId: ctx.correlationId,
          reason,
          metadata: { targetUserId: existing.userId },
        });

        return { membershipId: updated.id, scopeLevel: 'tenant', status: updated.status } as const;
      })
      .catch(mapOwnerGuard);
  }

  async revokeCompanyMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'company'; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db
      .runInTenantTransaction(scope, async (tx) => {
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.membership.manage',
        );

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

        // Cascade-revoke company- and branch-scoped role assignments for this company (FINDING-05)
        await tx.roleAssignment.updateMany({
          where: {
            tenantId: scope.tenantId,
            userId: existing.userId,
            companyId: existing.companyId,
            status: RoleAssignmentStatus.active,
          },
          data: {
            status: RoleAssignmentStatus.revoked,
            revokedByUserId: ctx.userId,
            revokedAt: new Date(),
          },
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
          metadata: { targetUserId: existing.userId, scopeLevel: 'company' },
        });

        return { membershipId: updated.id, scopeLevel: 'company', status: updated.status } as const;
      })
      .catch(mapOwnerGuard);
  }

  async revokeBranchMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'branch'; status: string }> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      await this.lockTenantAndVerifyActorAuthority(
        tx,
        ctx,
        scope.tenantId,
        'identity.membership.manage',
      );

      const existing = await tx.branchMembership.findFirst({
        where: { id: membershipId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'membership-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Branch membership was not found in your authorised scope.',
        });
      }

      const updated = await tx.branchMembership.update({
        where: { id: existing.id },
        data: {
          status: MembershipStatus.revoked,
          version: { increment: 1 },
        },
      });

      // Cascade-revoke branch-scoped role assignments for this branch ONLY
      await tx.roleAssignment.updateMany({
        where: {
          tenantId: scope.tenantId,
          userId: existing.userId,
          companyId: existing.companyId,
          branchId: existing.branchId,
          scopeLevel: AccessScopeLevel.branch,
          status: RoleAssignmentStatus.active,
        },
        data: {
          status: RoleAssignmentStatus.revoked,
          revokedByUserId: ctx.userId,
          revokedAt: new Date(),
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: existing.companyId,
        branchId: existing.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'branch_membership',
        targetId: existing.id,
        action: 'branch_membership.revoked',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { targetUserId: existing.userId, scopeLevel: 'branch' },
      });

      return { membershipId: updated.id, scopeLevel: 'branch', status: updated.status };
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

  async companyBranchOptions(ctx: AuthenticatedRequestContext) {
    const scope = toDatabaseTenantScope(ctx);
    const { tenantId, companyId } = scope;
    if (
      scope.scopeLevel !== 'company' ||
      !companyId ||
      ctx.sectionAccess ||
      !ctx.effectivePermissions.has('platform.branch.read') ||
      !ctx.effectivePermissions.has('identity.role.assign')
    )
      return { items: [] };
    return this.db.runInTenantTransaction(scope, async (tx) => ({
      items: await tx.branch.findMany({
        where: { tenantId, companyId, status: 'active' },
        select: { tenantId: true, companyId: true, id: true, code: true, name: true, status: true },
        orderBy: { code: 'asc' },
      }),
    }));
  }

  async branchAccess(
    ctx: AuthenticatedRequestContext,
    input?: BranchAccessUpdate,
  ): Promise<BranchAccessDirectory> {
    const scope = toDatabaseTenantScope(ctx);
    const { tenantId, companyId } = scope;
    const deny = () =>
      new DomainRuleViolationError({
        statusCode: 403,
        code: 'INSUFFICIENT_PERMISSIONS',
        slug: 'branch-access-denied',
        message: 'Choose an active staff member and active branches in this company.',
      });
    if (!companyId || scope.scopeLevel !== 'company' || ctx.sectionAccess) throw deny();
    const company = { tenantId, companyId };
    return this.db.runInTenantTransaction(scope, async (tx) => {
      if (input) {
        await this.lockTenantAndVerifyActorAuthority(tx, ctx, tenantId, 'identity.role.assign');
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          tenantId,
          'identity.membership.manage',
        );
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM platform.branches WHERE tenant_id=${tenantId}::uuid AND company_id=${companyId}::uuid ORDER BY id FOR SHARE`,
        );
      }
      const branches = await tx.branch.findMany({
        where: company,
        select: { id: true, code: true, name: true, status: true, version: true },
        orderBy: { code: 'asc' },
      });
      const roles = await tx.roleAssignment.findMany({
        where: { tenantId, status: 'active', OR: [{ scopeLevel: 'tenant' }, { companyId }] },
        select: {
          userId: true,
          branchId: true,
          scopeLevel: true,
          role: {
            select: {
              rolePermissions: {
                where: { permission: { code: 'identity.role.assign' } },
                select: { permissionId: true },
              },
            },
          },
        },
      });
      const protectedStaff = new Set(
        roles
          .filter(
            (r) =>
              r.scopeLevel === 'tenant' ||
              (r.scopeLevel === 'company' && r.role.rolePermissions.length > 0),
          )
          .map((r) => r.userId),
      );
      const getMembers = () =>
        tx.companyMembership.findMany({
          where: {
            ...company,
            status: 'active',
            tenantMembership: { status: 'active' },
            user: { status: 'active' },
          },
          select: {
            id: true,
            userId: true,
            user: { select: { displayName: true, isPlatformAdmin: true } },
            branchMemberships: {
              where: company,
              select: { id: true, branchId: true, version: true, status: true },
            },
          },
          orderBy: [{ user: { displayName: 'asc' } }, { userId: 'asc' }],
        });
      const versionOf = (rows: { version: number }[]) => rows.reduce((v, m) => v + m.version, 0);
      let members = await getMembers();
      if (input) {
        const { userId, branchIds } = input;
        const member = members.find((m) => m.userId === userId);
        if (
          !member ||
          userId === ctx.userId ||
          member.user.isPlatformAdmin ||
          protectedStaff.has(userId) ||
          branchIds.some((id) => !branches.some((b) => b.id === id && b.status === 'active'))
        )
          throw deny();
        const prior = member.branchMemberships;
        if (versionOf(prior) !== input.version)
          throw new DomainRuleViolationError({
            statusCode: 409,
            code: 'ACCESS_VERSION_CONFLICT',
            slug: 'branch-version-conflict',
            message: 'Branch assignments changed. Reload the staff list before saving.',
          });
        if (!branchIds.length && !prior.length) throw deny();
        for (const branch of branches) {
          const branchId = branch.id;
          const current = prior.find((m) => m.branchId === branchId);
          const add = branchIds.includes(branchId);
          if (add === (current?.status === 'active')) continue;
          const key = { ...company, userId, branchId };
          const membership = await tx.branchMembership.upsert({
            where: { tenantId_companyId_branchId_userId: key },
            create: { ...key, companyMembershipId: member.id, status: 'active' },
            update: { status: add ? 'active' : 'revoked', version: { increment: 1 } },
          });
          if (!add)
            await tx.roleAssignment.updateMany({
              where: { ...key, scopeLevel: 'branch', status: 'active' },
              data: { status: 'revoked', revokedByUserId: ctx.userId, revokedAt: new Date() },
            });
          await this.securityAudit.recordInTransaction(tx, {
            ...company,
            branchId,
            actorUserId: ctx.userId,
            actorSubject: ctx.externalSubject,
            targetType: 'branch_membership',
            targetId: membership.id,
            action: add ? 'membership.granted' : 'branch_membership.revoked',
            outcome: 'success',
            correlationId: ctx.correlationId,
            reason: 'Staff branch assignment updated in Branch Info',
            metadata: { targetUserId: userId, scopeLevel: 'branch' },
          });
        }
        members = await getMembers();
      }
      return {
        branches,
        items: members.map((m) => ({
          userId: m.userId,
          name: m.user.displayName || 'Unnamed user',
          protected:
            m.user.isPlatformAdmin || m.userId === ctx.userId || protectedStaff.has(m.userId),
          branchIds: m.branchMemberships
            .filter((b) => b.status === 'active')
            .map((b) => b.branchId),
          branchRoleIds: roles
            .filter(
              (r) =>
                r.userId === m.userId &&
                r.branchId &&
                m.branchMemberships.some((b) => b.status === 'active' && b.branchId === r.branchId),
            )
            .flatMap((r) => (r.branchId ? [r.branchId] : [])),
          version: versionOf(m.branchMemberships),
        })),
      };
    });
  }

  async sectionAccess(ctx: AuthenticatedRequestContext, userId?: string, input?: AccessUpdate) {
    const scope = toDatabaseTenantScope(ctx);
    const companyId = scope.companyId;
    const deny = () =>
      new DomainRuleViolationError({
        statusCode: 403,
        code: 'INSUFFICIENT_PERMISSIONS',
        slug: 'section-access-denied',
        message: 'Select another active, non-administrator member of this company.',
      });
    if (!companyId || scope.scopeLevel !== 'company') throw deny();
    return this.db.runInTenantTransaction(scope, async (tx) => {
      if (input) {
        if (!userId || userId === ctx.userId) throw deny();
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.role.assign',
        );
        const where = { tenantId: scope.tenantId, companyId, userId };
        const target = await tx.companyMembership.findFirst({
          where,
          select: { status: true, user: { select: { isPlatformAdmin: true, status: true } } },
        });
        const protectedRole = await tx.roleAssignment.findFirst({
          where: {
            tenantId: scope.tenantId,
            userId,
            status: 'active',
            OR: [{ scopeLevel: 'tenant' }, { scopeLevel: 'company', companyId }],
            role: { rolePermissions: { some: { permission: { code: 'identity.role.assign' } } } },
          },
          select: { id: true },
        });
        if (
          target?.status !== 'active' ||
          target.user.status !== 'active' ||
          target.user.isPlatformAdmin ||
          protectedRole
        )
          throw deny();
        const [last] = await tx.$queryRaw<{ version: number }[]>(Prisma.sql`
          SELECT version FROM platform.company_access_revisions WHERE user_id=${userId}::uuid
          AND company_id=${companyId}::uuid AND tenant_id=${scope.tenantId}::uuid ORDER BY version DESC LIMIT 1`);
        if ((last?.version ?? 0) !== input.version)
          throw new DomainRuleViolationError({
            statusCode: 409,
            code: 'ACCESS_VERSION_CONFLICT',
            slug: 'access-version-conflict',
            message: 'Access has changed. Reload before saving.',
          });
        await tx.$executeRaw(Prisma.sql`INSERT INTO platform.company_access_revisions
          (id,tenant_id,company_id,user_id,changed_by,version,policy)
          VALUES (${randomUUID()}::uuid,${scope.tenantId}::uuid,${companyId}::uuid,${userId}::uuid,
             ${ctx.userId}::uuid,${input.version + 1},${input.policy ? JSON.stringify(input.policy) : null}::jsonb)`);
        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'company_section_access',
          targetId: userId,
          action: 'identity.section_access.changed',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { version: input.version + 1, restricted: !!input.policy },
        });
      }
      const items = await tx.$queryRaw<AccessRevision[]>(Prisma.sql`
        SELECT r.user_id AS "userId",r.version,r.policy,r.changed_at AS "changedAt",a.display_name AS "changedBy",u.display_name AS name
          FROM platform.company_access_revisions r JOIN platform.users u ON u.id=r.user_id JOIN platform.users a ON a.id=r.changed_by
          WHERE r.tenant_id=${scope.tenantId}::uuid AND r.company_id=${companyId}::uuid
          ${userId ? Prisma.sql`AND r.user_id=${userId}::uuid` : Prisma.empty}
          ORDER BY r.changed_at DESC,r.version DESC LIMIT 100`);
      return { items };
    });
  }

  async findCompanyUserAccess(
    ctx: AuthenticatedRequestContext,
    userId: string,
  ): Promise<CompanyUserAccess | null> {
    const scope = toDatabaseTenantScope(ctx);
    if (scope.scopeLevel !== 'company' || !scope.companyId) return null;
    const where = { tenantId: scope.tenantId, companyId: scope.companyId, userId };
    return this.db.runInTenantTransaction(
      scope,
      async (tx) => {
        const membership = await tx.companyMembership.findFirst({
          where,
          select: { status: true },
        });
        if (!membership) return null;
        const activeGrant: Prisma.RoleAssignmentWhereInput = {
          status: 'active',
          role: { status: 'active' },
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
        };
        const roles = await tx.roleAssignment.findMany({
          where: { ...where, branchId: null, scopeLevel: 'company', ...activeGrant },
          include: { role: { select: { code: true, name: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        const assignments = roles.map((role): RoleAssignmentDto => ({
          id: role.id,
          tenantId: role.tenantId,
          userId: role.userId,
          roleId: role.roleId,
          roleCode: role.role.code,
          roleName: role.role.name,
          scopeLevel: role.scopeLevel,
          companyId: role.companyId,
          branchId: role.branchId,
          status: role.status,
          createdAt: role.createdAt.toISOString(),
        }));
        if (!ctx.effectivePermissions.has('identity.role.assign'))
          return { membershipStatus: membership.status, assignments };
        const effective = await tx.roleAssignment.findMany({
          where: {
            tenantId: scope.tenantId,
            userId,
            ...activeGrant,
            OR: [{ scopeLevel: 'tenant' }, { scopeLevel: 'company', companyId: scope.companyId }],
          },
          select: {
            role: {
              select: { rolePermissions: { select: { permission: { select: { code: true } } } } },
            },
          },
        });
        const permissions = [
          ...new Set(
            effective.flatMap((r) => r.role.rolePermissions.map((p) => p.permission.code)),
          ),
        ].sort();
        return { membershipStatus: membership.status, assignments, permissions };
      },
      { isolationLevel: 'RepeatableRead' },
    );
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
        where: {
          id: roleId,
          ...(ctx.companyLocale?.edition === 'BD' &&
            ctx.scopeLevel === 'tenant' && {
              tenantId: scope.tenantId,
              scopeLevel: AccessScopeLevel.company,
              isSystem: false,
              code: { startsWith: dhakaCustomRolePrefix },
            }),
        },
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
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.role.create',
        );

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

        let code = input.code;
        if (!code) {
          const slug = input.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 48)
            .replace(/^-|-$/g, '');
          const baseCode = 'custom-' + (slug || 'role');
          const existing = await tx.role.findMany({
            where: { tenantId: scope.tenantId, code: { startsWith: baseCode } },
            select: { code: true },
          });
          const usedCodes = new Set(existing.map((role) => role.code));
          code = baseCode;
          for (let suffix = 2; usedCodes.has(code); suffix++)
            code = baseCode + '-' + String(suffix);
        }
        const created = await tx.role.create({
          data: {
            tenantId: scope.tenantId,
            code,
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
      await this.lockTenantAndVerifyActorAuthority(tx, ctx, scope.tenantId, 'identity.role.update');

      const existing = await tx.role.findFirst({
        where: {
          id: roleId,
          tenantId: scope.tenantId,
          isSystem: false,
          ...(ctx.companyLocale?.edition === 'BD' && {
            scopeLevel: AccessScopeLevel.company,
            code: { startsWith: dhakaCustomRolePrefix },
          }),
        },
        include: {
          rolePermissions: { include: { permission: { select: { code: true } } } },
        },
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

      // Guard against deactivating or stripping admin permissions from a custom tenant role
      // that currently provides the last active Tenant Admin capacity (Section 9 / FINDING-04)
      const currentPerms = existing.rolePermissions.map((rp) => rp.permission.code);
      const nextStatus = input.status ?? existing.status;
      const nextPerms = input.permissionCodes ?? currentPerms;
      const removesAdminCapacity =
        existing.scopeLevel === AccessScopeLevel.tenant &&
        existing.status === RoleStatus.active &&
        hasTenantAdminCorePermissions(currentPerms) &&
        (nextStatus !== 'active' || !hasTenantAdminCorePermissions(nextPerms));

      if (removesAdminCapacity) {
        const remainingAdminsWithoutThisRole = await this.countEffectiveTenantAdminsInTx(
          tx,
          scope.tenantId,
          { roleId: existing.id },
        );
        const guard = evaluateLastAdminProtectionPolicy({
          targetIsActiveTenantAdmin: true,
          remainingActiveTenantAdminsCount: remainingAdminsWithoutThisRole,
        });
        if (!guard.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'last-admin-lockout',
            code: guard.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
            message:
              'Cannot deactivate or downgrade a custom role that provides the last active tenant administrator authority.',
          });
        }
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
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.role.assign',
        );

        // Enforce active matching company/branch memberships before assigning scoped roles (FINDING-05)
        if (input.companyId) {
          const activeCm = await tx.companyMembership.findFirst({
            where: {
              tenantId: scope.tenantId,
              companyId: input.companyId,
              userId: input.userId,
              status: MembershipStatus.active,
            },
            select: { id: true },
          });
          if (!activeCm) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'company-membership-required',
              code: 'COMPANY_MEMBERSHIP_REQUIRED',
              message:
                'Target user must hold an active company membership before receiving a company- or branch-scoped role.',
            });
          }
        }

        if (input.branchId && input.companyId) {
          const activeBm = await tx.branchMembership.findFirst({
            where: {
              tenantId: scope.tenantId,
              companyId: input.companyId,
              branchId: input.branchId,
              userId: input.userId,
              status: MembershipStatus.active,
            },
            select: { id: true },
          });
          if (!activeBm) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'branch-membership-required',
              code: 'BRANCH_MEMBERSHIP_REQUIRED',
              message:
                'Target user must hold an active branch membership before receiving a branch-scoped role.',
            });
          }
        }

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
    return this.db
      .runInTenantTransaction(scope, async (tx) => {
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.role.assign',
        );

        const existing = await tx.roleAssignment.findFirst({
          where: { id: assignmentId, tenantId: scope.tenantId },
          include: {
            role: {
              include: {
                rolePermissions: { include: { permission: { select: { code: true } } } },
              },
            },
          },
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

        const rolePerms = existing.role.rolePermissions.map((rp) => rp.permission.code);
        const isTenantAdminAssignment =
          existing.scopeLevel === AccessScopeLevel.tenant &&
          ((existing.role.isSystem && existing.role.code === 'tenant_admin') ||
            hasTenantAdminCorePermissions(rolePerms));

        if (isTenantAdminAssignment) {
          const remaining = await this.countEffectiveTenantAdminsInTx(tx, scope.tenantId, {
            roleAssignmentId: existing.id,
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
      })
      .catch(mapOwnerGuard);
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
      readonly initialProviderSyncStatus: InvitationProviderSyncStatus;
    },
  ): Promise<InvitationDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db
      .runInTenantTransaction(scope, async (tx) => {
        if (ctx.companyLocale?.edition === 'BD')
          await this.lockTenantAndVerifyActorAuthority(
            tx,
            ctx,
            scope.tenantId,
            'identity.user.invite',
          );
        // Validate target company and branch exist and are ACTIVE before creating invitation (Section 8)
        if (params.companyId !== null) {
          const company = await tx.company.findFirst({
            where: { id: params.companyId, tenantId: scope.tenantId, status: CompanyStatus.active },
            select: { id: true },
          });
          if (!company) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-organisation-scope',
              code: 'INVALID_ORGANISATION_SCOPE',
              message: 'Target legal company does not exist or is inactive in this tenant.',
            });
          }
        }

        if (params.branchId !== null) {
          const branch = await tx.branch.findFirst({
            where: {
              id: params.branchId,
              tenantId: scope.tenantId,
              companyId: params.companyId ?? '',
              status: BranchStatus.active,
            },
            select: { id: true },
          });
          if (!branch) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-organisation-scope',
              code: 'INVALID_ORGANISATION_SCOPE',
              message:
                'Target operational branch does not exist, is inactive, or does not belong to the specified company.',
            });
          }
        }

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
            providerSyncStatus: params.initialProviderSyncStatus,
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
      })
      .catch(mapOwnerGuard);
  }

  async updateInvitationProviderSyncStatus(
    ctx: AuthenticatedRequestContext,
    invitationId: string,
    providerSyncStatus: InvitationProviderSyncStatus,
    detail?: string,
  ): Promise<InvitationDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const updated = await tx.userInvitation.update({
        where: { id: invitationId },
        data: {
          providerSyncStatus,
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
        action: 'invitation.provider_sync.updated',
        outcome: providerSyncStatus === 'provider_failed' ? 'failure' : 'success',
        correlationId: ctx.correlationId,
        reason: detail ?? null,
        metadata: { providerSyncStatus },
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
      if (ctx.companyLocale?.edition === 'BD')
        await this.lockTenantAndVerifyActorAuthority(
          tx,
          ctx,
          scope.tenantId,
          'identity.invitation.cancel',
        );
      const existing = await tx.userInvitation.findFirst({
        where: {
          id: invitationId,
          tenantId: scope.tenantId,
          ...(ctx.companyLocale?.edition === 'BD' && {
            companyId: ctx.companyId,
            scopeLevel: AccessScopeLevel.company,
            branchId: null,
            providerSyncStatus: 'local_captured',
          }),
        },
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
    readonly authoritativeEmail: string;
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
          params.authoritativeEmail,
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
