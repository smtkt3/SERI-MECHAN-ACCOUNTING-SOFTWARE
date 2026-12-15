import { requestRoute } from '../../common/request-route';
import { subscriptionsEnabled } from '../../config/subscription-mode';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BRANCH_ID_HEADER, COMPANY_ID_HEADER, TENANT_ID_HEADER } from '@erp/contracts';
import {
  ALLOW_PROVISIONING_AUTH_KEY,
  ALLOW_UNSCOPED_AUTH_KEY,
  IS_PUBLIC_KEY,
} from '../authorization/decorators';
import type { AuthenticatedFastifyRequest } from './authenticated-context';
import { WorkspaceAuthenticatorService } from '../authorization/workspace-authenticator.service';
import { TenantScopeResolutionService } from './tenant-scope-resolution.service';

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const val = headers[name];
  return Array.isArray(val) ? val[0] : val;
}

/**
 * Global Guard #2: Authoritative User, Membership & Organisational Scope Resolution (Phase 03 Section 13).
 */
@Injectable()
export class ScopeResolutionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly scopeResolver: TenantScopeResolutionService,
    private readonly workspaceAuthenticator: WorkspaceAuthenticatorService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    if (!request.verifiedJwt) {
      return false;
    }

    const allowUnscoped =
      this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_UNSCOPED_AUTH_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? false;
    const allowUnprovisioned =
      this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_PROVISIONING_AUTH_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? false;

    const authContext = await this.scopeResolver.resolveContext(
      request.verifiedJwt,
      {
        tenantId: readHeader(request.headers, TENANT_ID_HEADER),
        companyId: readHeader(request.headers, COMPANY_ID_HEADER),
        branchId: readHeader(request.headers, BRANCH_ID_HEADER),
      },
      {
        allowUnscoped: allowUnscoped || allowUnprovisioned,
        allowUnprovisioned,
        requestPath: requestRoute(request),
      },
    );

    if (authContext) {
      const policies = await this.workspaceAuthenticator.resolve(authContext);
      if (
        subscriptionsEnabled &&
        authContext.scopeLevel &&
        policies.subscriptionAccess !== 'active' &&
        !(policies.subscriptionAccess === 'read' && ['GET', 'HEAD'].includes(request.method))
      ) {
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'subscription-inactive',
          code: 'SUBSCRIPTION_INACTIVE',
          message:
            policies.subscriptionAccess === 'read'
              ? 'This subscription has expired. Only viewing is available.'
              : 'Subscription access is inactive.',
        });
      }
      const effectivePermissions = new Set(authContext.effectivePermissions);
      if (policies.sectionAccess && !policies.sectionAccess.privateFields.includes('cost'))
        effectivePermissions.delete('travel.ticketing.cost');
      request.authContext = { ...authContext, ...policies, effectivePermissions };
    }
    return true;
  }
}
