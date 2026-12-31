import { requestRoute } from '../../common/request-route';
import {
  privateMalaysia,
  privateOperatorProfile,
  subscriptionsEnabled,
} from '../../config/subscription-mode';
import { developmentDhaka, expectedEdition, privateBangladesh } from '../../config/company-edition';
import { ApiConfigService } from '../../config/api-config.service';
import { editionRehearsal } from '../../config/edition-rehearsal';
import {
  allowsDhakaRead,
  dhakaRecordsDecision,
  dhakaStaffDecision,
  privateBangladeshDecision,
  privateMalaysiaCompany,
} from './company-edition';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  BRANCH_ID_HEADER,
  COMPANY_ID_HEADER,
  TENANT_ID_HEADER,
  transactionAssured,
} from '@erp/contracts';
import {
  ALLOW_PROVISIONING_AUTH_KEY,
  ALLOW_UNSCOPED_AUTH_KEY,
  IS_PUBLIC_KEY,
} from '../authorization/decorators';
import type {
  AuthenticatedFastifyRequest,
  AuthenticatedRequestContext,
} from './authenticated-context';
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
    private readonly config: ApiConfigService,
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
    if (
      (editionRehearsal || privateOperatorProfile) &&
      requestRoute(request) !== '/api/v1/subscriptions'
    ) {
      return this.workspaceAuthenticator.denyEditionAccess(null);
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

    return this.scopeResolver.resolveWithPolicies(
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
      (ctx) => this.applyPolicies(request, ctx),
    );
  }

  private async applyPolicies(
    request: AuthenticatedFastifyRequest,
    authContext: AuthenticatedRequestContext | null,
  ): Promise<boolean> {
    let requiresDhakaStepUp = false;
    let verifyDhakaCompany = false;
    let subscriberCompany: string | undefined;
    if (privateMalaysia) {
      subscriberCompany = privateMalaysiaCompany(
        authContext,
        requestRoute(request),
        request.method,
      );
      if (!subscriberCompany) return this.workspaceAuthenticator.denyEditionAccess(authContext);
      // ADR-073. Discovery and reads also require the verified Supabase AAL2
      // claim. Workspace policy and local test exceptions cannot satisfy this.
      if (authContext?.mfaLevel !== 'aal2')
        return this.workspaceAuthenticator.denyEditionAccess(
          authContext,
          authContext?.mfaLevel === 'aal1' ? 'step-up' : 'denied',
        );
    } else if (privateBangladesh) {
      const result = privateBangladeshDecision(privateBangladesh, authContext, {
        headers: request.headers,
        route: requestRoute(request),
        method: request.method,
        params: request.params as Parameters<typeof dhakaRecordsDecision>[3],
        body: request.body,
      });
      if (result !== 'allow')
        return this.workspaceAuthenticator.denyEditionAccess(
          authContext,
          result === 'step-up' ? 'step-up' : 'denied',
        );
    } else if (
      expectedEdition === 'BD' &&
      !allowsDhakaRead(
        authContext,
        request.method,
        requestRoute(request),
        (request.params as { view?: unknown } | undefined)?.view,
      )
    ) {
      if (
        !authContext ||
        process.env.ERP_BD_RECORDS !== '1' ||
        request.headers['x-bd-mode'] !== 'records'
      )
        return this.workspaceAuthenticator.denyEditionAccess(authContext);
      const workspace = process.env.ERP_BD_LOCAL_WORKSPACE === '1';
      const route = requestRoute(request);
      const recovery =
        process.env.ERP_STAGING_RECOVERY === 'BD' &&
        route === '/api/v1/users/:id/password-reset' &&
        request.method === 'POST';
      const staff =
        workspace &&
        (recovery ||
          authContext.scopeLevel === 'tenant' ||
          (request.method === 'POST' && route.startsWith('/api/v1/invitations')));
      const decision = staff
        ? dhakaStaffDecision(
            authContext,
            {
              method: request.method,
              headers: request.headers,
              params: request.params as { id?: unknown },
              query: request.query,
              body: request.body,
              route,
            },
            this.config.invitationDeliveryMode === 'local_capture',
            recovery,
          )
        : dhakaRecordsDecision(
            authContext,
            request.method,
            route,
            request.params as Parameters<typeof dhakaRecordsDecision>[3],
            authContext.mfaLevel,
            process.env.ERP_BD_LOCAL_PAYROLL === '1',
            process.env.ERP_BD_LOCAL_SERVICES === '1',
            workspace,
            request.body,
          );
      if (decision === 'deny') return this.workspaceAuthenticator.denyEditionAccess(authContext);
      requiresDhakaStepUp = decision === 'step-up';
      verifyDhakaCompany = staff && authContext.scopeLevel === 'tenant';
    }
    if (authContext) {
      // Verify the local edition under the separately checked direct company
      // membership. Keep the original tenant context for role authorisation.
      const policies = await this.workspaceAuthenticator.resolve(
        verifyDhakaCompany || subscriberCompany
          ? {
              ...authContext,
              scopeLevel: 'company',
              companyId: subscriberCompany ?? developmentDhaka.companyId,
            }
          : authContext,
        readHeader(request.headers, 'x-workspace-branch'),
      );
      // Only prompt after the persisted legal company and its locale were verified.
      if (
        requiresDhakaStepUp &&
        !transactionAssured(authContext.mfaLevel, policies.workspaceAuthenticator)
      )
        return this.workspaceAuthenticator.denyEditionAccess(authContext, 'step-up');
      if (
        subscriptionsEnabled &&
        policies.subscriptionCutoff &&
        (authContext.verifiedJwt.loginAtEpochSec ?? 0) <= parseInt(policies.subscriptionCutoff, 10)
      ) {
        throw new DomainRuleViolationError({
          statusCode: 401,
          slug: 'subscriber-sign-in-required',
          code: 'SUBSCRIBER_SIGN_IN_REQUIRED',
          message: 'Your administrator requires a fresh sign-in.',
        });
      }
      if (
        subscriptionsEnabled &&
        (authContext.scopeLevel || subscriberCompany) &&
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
