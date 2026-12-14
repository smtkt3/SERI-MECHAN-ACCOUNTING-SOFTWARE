import { requestRoute } from '../../common/request-route';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ActiveDatabaseScopeTier } from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { SecurityAuditWriterService } from '../security/security-audit-writer.service';
import {
  hasMinimumScope,
  type AuthenticatedFastifyRequest,
} from '../tenancy/authenticated-context';
import {
  ALLOW_PROVISIONING_AUTH_KEY,
  ALLOW_UNSCOPED_AUTH_KEY,
  IS_PUBLIC_KEY,
  REQUIRED_MIN_SCOPE_KEY,
  REQUIRED_PERMISSION_KEY,
} from './decorators';

/**
 * Global Guard #3: Deny-By-Default Permission & Minimum Scope Enforcement (Phase 03 Sections 14 & 17).
 * Any non-public, non-unscoped route missing `@RequirePermission(...)` FAILS CLOSED automatically.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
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

    const allowUnscoped = this.reflector.getAllAndOverride<boolean>(ALLOW_UNSCOPED_AUTH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const allowProvisioning = this.reflector.getAllAndOverride<boolean>(
      ALLOW_PROVISIONING_AUTH_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowUnscoped || allowProvisioning) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const auth = request.authContext;
    if (!auth) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'authorisation-context-missing',
        code: 'AUTHORISATION_CONTEXT_MISSING',
        message: 'Authorised workspace context is required.',
      });
    }

    const requiredPermission = this.reflector.getAllAndOverride<PermissionCode | undefined>(
      REQUIRED_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredPermission) {
      await this.securityAudit.recordStandalone({
        tenantId: auth.tenantId,
        companyId: auth.companyId,
        branchId: auth.branchId,
        actorUserId: auth.userId,
        actorSubject: auth.externalSubject,
        targetType: 'http_route',
        targetId: requestRoute(request),
        action: 'authz.undeclared_route.denied',
        outcome: 'denied',
        correlationId: auth.correlationId,
        reason: 'ENDPOINT_PERMISSION_NOT_DECLARED',
        metadata: { method: request.method, path: requestRoute(request) },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'forbidden',
        code: 'ENDPOINT_PERMISSION_NOT_DECLARED',
        message: 'Access denied by default security policy.',
      });
    }

    const requiredMinScope = this.reflector.getAllAndOverride<ActiveDatabaseScopeTier | undefined>(
      REQUIRED_MIN_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredMinScope && !hasMinimumScope(auth.scopeLevel, requiredMinScope)) {
      await this.securityAudit.recordStandalone({
        tenantId: auth.tenantId,
        companyId: auth.companyId,
        branchId: auth.branchId,
        actorUserId: auth.userId,
        actorSubject: auth.externalSubject,
        targetType: 'http_route',
        targetId: requestRoute(request),
        action: 'authz.scope.denied',
        outcome: 'denied',
        correlationId: auth.correlationId,
        reason: `REQUIRES_${requiredMinScope.toUpperCase()}_SCOPE`,
        metadata: {
          requiredMinScope,
          actualScope: auth.scopeLevel,
          permission: requiredPermission,
        },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'insufficient-scope',
        code: 'INSUFFICIENT_SCOPE',
        message: `This operation requires at least "${requiredMinScope}" level scope.`,
      });
    }

    if (!auth.effectivePermissions.has(requiredPermission)) {
      await this.securityAudit.recordStandalone({
        tenantId: auth.tenantId,
        companyId: auth.companyId,
        branchId: auth.branchId,
        actorUserId: auth.userId,
        actorSubject: auth.externalSubject,
        targetType: 'permission',
        targetId: requiredPermission,
        action: 'authz.permission.denied',
        outcome: 'denied',
        correlationId: auth.correlationId,
        reason: 'MISSING_REQUIRED_PERMISSION',
        metadata: {
          requiredPermission,
          scopeLevel: auth.scopeLevel,
          method: request.method,
          path: requestRoute(request),
        },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'insufficient-permissions',
        code: 'INSUFFICIENT_PERMISSIONS',
        message: `Missing required permission "${requiredPermission}" in the active scope.`,
      });
    }

    return true;
  }
}
