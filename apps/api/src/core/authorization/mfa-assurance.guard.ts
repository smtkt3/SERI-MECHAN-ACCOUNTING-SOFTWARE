import { requestRoute } from '../../common/request-route';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { permissionRequiresMfa, type PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { ApiConfigService } from '../../config/api-config.service';
import { SecurityAuditWriterService } from '../security/security-audit-writer.service';
import {
  hasWorkspaceAssurance,
  type AuthenticatedFastifyRequest,
} from '../tenancy/authenticated-context';
import { IS_PUBLIC_KEY, REQUIRE_MFA_KEY, REQUIRED_PERMISSION_KEY } from './decorators';

/**
 * Global Guard #4: Verified MFA Assurance-Level Enforcement (`aal2`) (Phase 03 Section 24).
 * Evaluates strictly the cryptographically verified JWT `aal` claim — NEVER trusts
 * any client-supplied MFA boolean.
 */
@Injectable()
export class MfaAssuranceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ApiConfigService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const explicitMfa = this.reflector.getAllAndOverride<boolean | undefined>(REQUIRE_MFA_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredPermission = this.reflector.getAllAndOverride<PermissionCode | undefined>(
      REQUIRED_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    const requiresMfa =
      explicitMfa ??
      (requiredPermission !== undefined && permissionRequiresMfa(requiredPermission));

    if (!requiresMfa || this.config.mfaEnforcementMode !== 'enforced') {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const auth = request.authContext;
    const observedAal = auth?.mfaLevel ?? request.verifiedJwt?.aal ?? 'unknown';

    const workspaceAuthority =
      requiredPermission &&
      requiredPermission !== 'platform.tenant.manage' &&
      auth &&
      hasWorkspaceAssurance(auth);
    if (observedAal !== 'aal2' && !workspaceAuthority) {
      await this.securityAudit.recordStandalone({
        tenantId: auth?.tenantId ?? null,
        companyId: auth?.companyId ?? null,
        branchId: auth?.branchId ?? null,
        actorUserId: auth?.userId ?? null,
        actorSubject: auth?.externalSubject ?? request.verifiedJwt?.authUserId ?? null,
        targetType: 'mfa_policy',
        targetId: requiredPermission ?? requestRoute(request),
        action: 'authz.mfa.denied',
        outcome: 'denied',
        correlationId: auth?.correlationId,
        reason: `INSUFFICIENT_AAL_${observedAal.toUpperCase()}`,
        metadata: { requiredAal: 'aal2', observedAal, path: requestRoute(request) },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'mfa-assurance-required',
        code: 'MFA_ASSURANCE_REQUIRED',
        message: 'This sensitive operation requires verified multi-factor authentication (AAL2).',
      });
    }

    return true;
  }
}
