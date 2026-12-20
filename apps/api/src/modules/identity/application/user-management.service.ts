import type { AccessUpdate, BranchAccessUpdate } from '@erp/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { GrantMembershipRequest, OffsetPaginatedResult, UserSummaryDto } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import {
  IDENTITY_REPOSITORY,
  STAFF_RECOVERY,
  type StaffRecoveryPort,
  type GlobalUserStatusResult,
  type IdentityRepositoryPort,
} from './identity-repository.port';

@Injectable()
export class UserManagementService {
  constructor(
    @Inject(IDENTITY_REPOSITORY)
    private readonly repo: IdentityRepositoryPort,
    private readonly authz: AuthorizationPolicyService,
    private readonly securityAudit: SecurityAuditWriterService,
    @Inject(STAFF_RECOVERY) private readonly recovery: StaffRecoveryPort,
  ) {}

  async requestPasswordReset(ctx: AuthenticatedRequestContext, userId: string, origin: string) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.user.invite',
      minScope: 'company',
      isWrite: true,
      requireMfa: true,
    });
    if (
      ctx.scopeLevel !== 'company' ||
      !ctx.companyId ||
      ctx.branchId ||
      !ctx.roleCodes.some((role) =>
        ['platform_super_admin', 'tenant_admin', 'company_admin'].includes(role),
      )
    )
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'admin-required',
        code: 'INSUFFICIENT_PERMISSIONS',
        message: 'Company administrator access is required.',
      });
    const [user, access] = await Promise.all([
      this.repo.findUserById(ctx, userId),
      this.repo.findCompanyUserAccess(ctx, userId),
    ]);
    if (
      user?.status !== 'active' ||
      user.tenantMembershipStatus !== 'active' ||
      !user.primaryEmail ||
      access?.membershipStatus !== 'active'
    )
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'staff-unavailable',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Active staff account unavailable in this company.',
      });
    const event = {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      targetType: 'user',
      targetId: userId,
      correlationId: ctx.correlationId,
    };
    await this.securityAudit.recordStandalone({
      ...event,
      action: 'staff.password_reset.requested',
      outcome: 'success',
    });
    try {
      await this.recovery.sendRecovery(user.primaryEmail, origin);
    } catch (error) {
      await this.securityAudit.recordStandalone({
        ...event,
        action: 'staff.password_reset.delivery',
        outcome: 'failure',
      });
      throw error;
    }
    return { requested: true };
  }

  async listUsers(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<UserSummaryDto>> {
    this.authz.assertAuthorized(ctx, { permission: 'identity.user.read', minScope: 'company' });
    return this.repo.listUsers(ctx, page, limit);
  }

  async getUserById(ctx: AuthenticatedRequestContext, userId: string): Promise<UserSummaryDto> {
    this.authz.assertAuthorized(ctx, { permission: 'identity.user.read', minScope: 'company' });
    const user = await this.repo.findUserById(ctx, userId);
    if (!user) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'user-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested user was not found in your authorised tenant scope.',
      });
    }
    return user;
  }

  async branchAccess(ctx: AuthenticatedRequestContext, input?: BranchAccessUpdate) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.assign',
      minScope: 'company',
      isWrite: !!input,
      requireMfa: !!input,
    });
    this.authz.assertAuthorized(ctx, { permission: 'identity.user.read', minScope: 'company' });
    if (
      ctx.scopeLevel !== 'company' ||
      ctx.roleCodes.includes('external_auditor') ||
      ctx.sectionAccess
    )
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'restricted-operator',
        code: 'INSUFFICIENT_PERMISSIONS',
        message: 'Company administrator access required.',
      });
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.membership.manage',
      minScope: 'company',
      // Preserve the directory's administrator permissions. Only an assignment is a mutation.
      isWrite: !!input,
      requireMfa: !!input,
    });
    this.authz.assertAuthorized(ctx, { permission: 'platform.branch.read', minScope: 'company' });
    return this.repo.branchAccess(ctx, input);
  }

  async sectionAccess(ctx: AuthenticatedRequestContext, userId?: string, input?: AccessUpdate) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.role.assign',
      minScope: 'company',
      isWrite: !!input,
      requireMfa: !!input,
    });
    this.authz.assertAuthorized(ctx, { permission: 'identity.user.read', minScope: 'company' });
    if (
      ctx.scopeLevel !== 'company' ||
      ctx.roleCodes.includes('external_auditor') ||
      ctx.sectionAccess
    )
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'restricted-operator',
        code: 'INSUFFICIENT_PERMISSIONS',
        message: 'Company administrator access required.',
      });
    if (userId) await this.getCompanyUserAccess(ctx, userId);
    return this.repo.sectionAccess(ctx, userId, input);
  }

  async getCompanyUserAccess(ctx: AuthenticatedRequestContext, userId: string) {
    this.authz.assertAuthorized(ctx, { permission: 'identity.user.read', minScope: 'company' });
    this.authz.assertAuthorized(ctx, { permission: 'identity.role.read', minScope: 'company' });
    if (ctx.scopeLevel !== 'company' || !ctx.companyId || ctx.branchId) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'insufficient-scope',
        code: 'INSUFFICIENT_SCOPE',
        message: 'Choose a legal company to review company role assignments.',
      });
    }
    const access = await this.repo.findCompanyUserAccess(ctx, userId);
    if (!access) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'user-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'This user is unavailable in the selected company.',
      });
    }
    return access;
  }

  /**
   * Tenant-scoped user suspension (Phase 03A FINDING-01 & FINDING-04):
   * Suspends ONLY the target user's membership in `ctx.tenantId` — NEVER mutates global
   * `platform.users.status` or affects the user's memberships in unrelated tenants.
   * Last-admin check and actor re-verification execute atomically under a PostgreSQL tenant row lock.
   */
  async suspendUser(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    reason: string,
  ): Promise<UserSummaryDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.user.suspend',
      minScope: 'tenant',
      isWrite: true,
    });

    if (targetUserId === ctx.userId) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'tenant_membership',
        targetId: targetUserId,
        action: 'tenant_member.suspend.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: 'SELF_SUSPENSION_PROHIBITED',
      });
      throw new DomainRuleViolationError({
        statusCode: 409,
        slug: 'self-suspension-prohibited',
        code: 'SELF_SUSPENSION_PROHIBITED',
        message: 'Administrators cannot suspend their own tenant access.',
      });
    }

    return this.repo.updateTenantMembershipStatus(ctx, targetUserId, 'suspended', reason);
  }

  async activateUser(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    reason: string,
  ): Promise<UserSummaryDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.user.suspend',
      minScope: 'tenant',
      isWrite: true,
    });
    return this.repo.updateTenantMembershipStatus(ctx, targetUserId, 'active', reason);
  }

  /**
   * Global platform-level user suspension (Phase 03A FINDING-01):
   * Strictly restricted to verified active `isPlatformAdmin === true` actors with
   * `platform.tenant.manage` and MFA `aal2`. Ordinary Tenant Admins are always rejected.
   */
  async suspendGlobalUser(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    reason: string,
  ): Promise<GlobalUserStatusResult> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.tenant.manage',
      isWrite: true,
      requireMfa: true,
    });

    if (!ctx.isPlatformAdmin) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user',
        targetId: targetUserId,
        action: 'user.global_suspend.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: 'PLATFORM_ADMIN_REQUIRED',
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'platform-admin-required',
        code: 'PLATFORM_ADMIN_REQUIRED',
        message: 'Global user suspension is restricted strictly to Platform Super Administrators.',
      });
    }

    return this.repo.updateGlobalUserStatus(ctx, targetUserId, 'suspended', reason);
  }

  async activateGlobalUser(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    reason: string,
  ): Promise<GlobalUserStatusResult> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.tenant.manage',
      isWrite: true,
      requireMfa: true,
    });

    if (!ctx.isPlatformAdmin) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'platform-admin-required',
        code: 'PLATFORM_ADMIN_REQUIRED',
        message:
          'Global user reactivation is restricted strictly to Platform Super Administrators.',
      });
    }

    return this.repo.updateGlobalUserStatus(ctx, targetUserId, 'active', reason);
  }

  async grantMembership(ctx: AuthenticatedRequestContext, input: GrantMembershipRequest) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.membership.manage',
      minScope: 'company',
      isWrite: true,
    });
    if (ctx.companyId && ctx.companyId !== input.companyId) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'cross-company-membership-denied',
        code: 'CROSS_COMPANY_MEMBERSHIP_DENIED',
        message: 'Cannot grant membership for another legal company.',
      });
    }
    return this.repo.grantMembership(ctx, input);
  }

  async revokeTenantMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.membership.manage',
      minScope: 'tenant',
      isWrite: true,
    });
    return this.repo.revokeTenantMembership(ctx, membershipId, reason);
  }

  async revokeCompanyMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.membership.manage',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.revokeCompanyMembership(ctx, membershipId, reason);
  }

  async revokeBranchMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ) {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.membership.manage',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.revokeBranchMembership(ctx, membershipId, reason);
  }
}
