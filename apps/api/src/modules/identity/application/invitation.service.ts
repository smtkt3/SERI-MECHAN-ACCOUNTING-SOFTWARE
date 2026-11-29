import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  InvitationDto,
  OffsetPaginatedResult,
  VerifiedJwtIdentity,
} from '@erp/contracts';
import { getCurrentCorrelationId } from '@erp/observability';
import { evaluateRoleAssignmentPolicy } from '@erp/permissions';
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
  AUTHORITATIVE_IDENTITY_VERIFIER,
  IDENTITY_REPOSITORY,
  INVITATION_DELIVERY_PORT,
  type AcceptedInvitationResult,
  type AuthoritativeIdentityVerifierPort,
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
    @Inject(AUTHORITATIVE_IDENTITY_VERIFIER)
    private readonly identityVerifier: AuthoritativeIdentityVerifierPort,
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

    if (
      this.config.invitationDeliveryMode === 'supabase_admin' &&
      (!this.config.supabaseUrl || !this.config.supabaseServiceRoleKey)
    ) {
      throw new DomainRuleViolationError({
        statusCode: 503,
        slug: 'invitation-provider-unconfigured',
        code: 'INVITATION_PROVIDER_UNCONFIGURED',
        message: 'Hosted Supabase invitation provider credentials are not configured.',
      });
    }

    const targetRole = await this.repo.findRoleById(ctx, input.roleId);
    if (targetRole?.status !== 'active') {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'role-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Target active role was not found in your authorised scope.',
      });
    }

    // Evaluate delegation strictly against the inviter's ACTUAL held permissions without
    // fabricating `identity.role.assign` (Phase 03A FINDING-03).
    const delegationCheck = evaluateRoleAssignmentPolicy({
      actorUserId: ctx.userId,
      targetUserId: '00000000-0000-0000-0000-000000000000',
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
      requiredActorPermission: 'identity.user.invite',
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

    const initialProviderSyncStatus =
      this.config.invitationDeliveryMode === 'local_capture'
        ? 'local_captured'
        : 'provider_pending';

    // Commit ERP invitation record FIRST (never claim single-tx atomicity with external HTTP provider!)
    const created = await this.repo.createInvitation(ctx, {
      email: normalizedEmail,
      roleId: input.roleId,
      scopeLevel: input.scopeLevel,
      companyId: input.companyId ?? null,
      branchId: input.branchId ?? null,
      tokenHash,
      expiresAt,
      initialProviderSyncStatus,
    });

    const outcome = await this.delivery.deliverInvitation({
      invitationId: created.id,
      tenantId: created.tenantId,
      email: normalizedEmail,
      rawToken,
      expiresAt: expiresAt.toISOString(),
      capturedAt: new Date().toISOString(),
    });

    if (outcome.providerSyncStatus !== created.providerSyncStatus) {
      return this.repo.updateInvitationProviderSyncStatus(
        ctx,
        created.id,
        outcome.providerSyncStatus,
        outcome.detail,
      );
    }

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
    const correlationId = getCurrentCorrelationId() ?? randomUUID();

    // Establish authoritative verified email ownership (Phase 03A FINDING-02 / Section 8)
    const emailOwnership = await this.identityVerifier.verifyEmailOwnership(verifiedJwt);
    if (!emailOwnership.verified || !emailOwnership.email) {
      const code = emailOwnership.reasonCode ?? 'EMAIL_NOT_VERIFIED';
      await this.securityAudit.recordStandalone({
        actorSubject: verifiedJwt.authUserId,
        targetType: 'user_invitation',
        action: 'invitation.accept.denied',
        outcome: 'denied',
        correlationId,
        reason: code,
        metadata: { verificationSource: emailOwnership.source },
      });
      throw new DomainRuleViolationError({
        statusCode: code === 'PROVIDER_VERIFICATION_UNAVAILABLE' ? 503 : 403,
        slug:
          code === 'EMAIL_CHANGED_SINCE_TOKEN'
            ? 'email-changed-since-token'
            : 'verified-email-required',
        code,
        message:
          code === 'EMAIL_CHANGED_SINCE_TOKEN'
            ? 'Account email has changed since token issuance. Refresh your session and try again.'
            : code === 'PROVIDER_USER_BANNED'
              ? 'Identity provider account is suspended and cannot accept invitations.'
              : 'Authoritative verified email ownership is required to accept an invitation.',
      });
    }

    const tokenHash = hashInvitationToken(input.token);

    return this.repo.acceptInvitationAtomically({
      tokenHash,
      verifiedJwt,
      authoritativeEmail: emailOwnership.email,
      displayName: input.displayName,
      correlationId,
    });
  }
}
