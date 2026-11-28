import { Inject, Injectable } from '@nestjs/common';
import type {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  InvitationDto,
  OffsetPaginatedResult,
  VerifiedJwtIdentity,
} from '@erp/contracts';
import { evaluateRoleAssignmentPolicy } from '@erp/permissions';
import { getCurrentCorrelationId } from '@erp/observability';
import { randomUUID } from 'node:crypto';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import {
  computeInvitationExpiry,
  generateOpaqueInvitationToken,
  hashInvitationToken,
  normalizeInvitationEmail,
} from '../domain/invitation-token.policy';
import {
  IDENTITY_REPOSITORY,
  INVITATION_DELIVERY_PORT,
  type AcceptedInvitationResult,
  type IdentityRepositoryPort,
  type InvitationDeliveryPort,
} from './identity-repository.port';

@Injectable()
export class InvitationService {
  constructor(
    @Inject(IDENTITY_REPOSITORY)
    private readonly repo: IdentityRepositoryPort,
    @Inject(INVITATION_DELIVERY_PORT)
    private readonly delivery: InvitationDeliveryPort,
    private readonly authz: AuthorizationPolicyService,
    private readonly securityAudit: SecurityAuditWriterService,
    private readonly config: ApiConfigService,
  ) {}

  async createInvitation(
    ctx: AuthenticatedRequestContext,
    input: CreateInvitationRequest,
  ): Promise<InvitationDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.user.invite',
      minScope: 'company',
      isWrite: true,
    });

    const targetRole = await this.repo.findRoleById(ctx, input.roleId);
    if (targetRole?.status !== 'active') {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'role-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Target active role was not found in your authorised scope.',
      });
    }

    // Re-use delegation rules so invitations can NEVER grant privileges above the inviter's authority!
    const effectivePermsForInvite = new Set(ctx.effectivePermissions);
    effectivePermsForInvite.add('identity.role.assign');
    const delegationCheck = evaluateRoleAssignmentPolicy({
      actorUserId: ctx.userId,
      targetUserId: '00000000-0000-0000-0000-000000000000',
      actorIsPlatformAdmin: ctx.isPlatformAdmin,
      actorTenantId: ctx.tenantId ?? '',
      targetTenantId: ctx.tenantId ?? '',
      actorScopeLevel: ctx.scopeLevel ?? 'branch',
      actorCompanyId: ctx.companyId ?? undefined,
      actorBranchId: ctx.branchId ?? undefined,
      actorPermissions: effectivePermsForInvite,
      targetRoleIsSystem: targetRole.isSystem,
      targetRoleTenantId: targetRole.tenantId,
      targetRoleScopeLevel: targetRole.scopeLevel,
      targetRolePermissions: targetRole.permissions,
      assignmentScopeLevel: input.scopeLevel,
      assignmentCompanyId: input.companyId,
      assignmentBranchId: input.branchId,
    });

    if (!delegationCheck.allowed) {
      await this.securityAudit.recordStandalone({
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'user_invitation',
        targetId: input.roleId,
        action: 'invitation.create.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: delegationCheck.code ?? 'INVITATION_DELEGATION_DENIED',
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'invitation-delegation-denied',
        code: delegationCheck.code ?? 'INVITATION_DELEGATION_DENIED',
        message:
          delegationCheck.reason ??
          'Not authorised to invite users with the requested role or scope.',
      });
    }

    const rawToken = generateOpaqueInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = computeInvitationExpiry(
      input.expiresInHours ?? this.config.invitationExpiryHours,
    );
    const normalizedEmail = normalizeInvitationEmail(input.email);

    const created = await this.repo.createInvitation(ctx, {
      email: normalizedEmail,
      roleId: input.roleId,
      scopeLevel: input.scopeLevel,
      companyId: input.companyId ?? null,
      branchId: input.branchId ?? null,
      tokenHash,
      expiresAt,
    });

    // Local capture adapter — NEVER sends real outbound email in Phase 03
    await this.delivery.deliverLocalInvitation({
      invitationId: created.id,
      tenantId: created.tenantId,
      email: normalizedEmail,
      rawToken,
      expiresAt: expiresAt.toISOString(),
      capturedAt: new Date().toISOString(),
    });

    return created;
  }

  async listInvitations(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<InvitationDto>> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.invitation.read',
      minScope: 'company',
    });
    return this.repo.listInvitations(ctx, page, limit);
  }

  async cancelInvitation(
    ctx: AuthenticatedRequestContext,
    invitationId: string,
  ): Promise<InvitationDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'identity.invitation.cancel',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.cancelInvitation(ctx, invitationId);
  }

  async acceptInvitation(
    verifiedJwt: VerifiedJwtIdentity,
    input: AcceptInvitationRequest,
  ): Promise<AcceptedInvitationResult> {
    if (!verifiedJwt.email) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'verified-email-required',
        code: 'VERIFIED_EMAIL_REQUIRED',
        message: 'Verified identity email claim is required to accept an invitation.',
      });
    }

    const tokenHash = hashInvitationToken(input.token);
    const correlationId = getCurrentCorrelationId() ?? randomUUID();

    return this.repo.acceptInvitationAtomically({
      tokenHash,
      verifiedJwt,
      displayName: input.displayName,
      correlationId,
    });
  }
}
