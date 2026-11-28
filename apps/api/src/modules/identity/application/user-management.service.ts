import { Inject, Injectable } from '@nestjs/common';
import type { GrantMembershipRequest, OffsetPaginatedResult, UserSummaryDto } from '@erp/contracts';
import { evaluateLastAdminProtectionPolicy } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { IDENTITY_REPOSITORY, type IdentityRepositoryPort } from './identity-repository.port';

@Injectable()
export class UserManagementService {
  constructor(
    @Inject(IDENTITY_REPOSITORY)
    private readonly repo: IdentityRepositoryPort,
    private readonly authz: AuthorizationPolicyService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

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
        targetType: 'user',
        targetId: targetUserId,
        action: 'user.suspend.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: 'SELF_SUSPENSION_PROHIBITED',
      });
      throw new DomainRuleViolationError({
        statusCode: 409,
        slug: 'self-suspension-prohibited',
        code: 'SELF_SUSPENSION_PROHIBITED',
        message: 'Administrators cannot suspend their own account.',
      });
    }

    const [targetIsAdmin, otherAdminsCount] = await Promise.all([
      this.repo.isUserActiveTenantAdmin(ctx, targetUserId),
      this.repo.countOtherActiveTenantAdmins(ctx, targetUserId),
    ]);

    const lockoutCheck = evaluateLastAdminProtectionPolicy({
      targetIsActiveTenantAdmin: targetIsAdmin,
      remainingActiveTenantAdminsCount: otherAdminsCount,
    });
    if (!lockoutCheck.allowed) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user',
        targetId: targetUserId,
        action: 'user.suspend.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: lockoutCheck.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
      });
      throw new DomainRuleViolationError({
        statusCode: 409,
        slug: 'last-admin-lockout',
        code: lockoutCheck.code ?? 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED',
        message: lockoutCheck.reason ?? 'Cannot suspend the last active tenant administrator.',
      });
    }

    return this.repo.updateUserStatus(ctx, targetUserId, 'suspended', reason);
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
    return this.repo.updateUserStatus(ctx, targetUserId, 'active', reason);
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
}
