import { Injectable, Logger } from '@nestjs/common';
import type { ActiveDatabaseScopeTier, VerifiedJwtIdentity } from '@erp/contracts';
import { getCurrentCorrelationId } from '@erp/observability';
import { randomUUID } from 'node:crypto';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../security/security-audit-writer.service';
import {
  ResolvedUserMembershipsSchema,
  type AuthenticatedRequestContext,
  type ResolvedUserMemberships,
} from './authenticated-context';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RequestedScopeHeaders {
  readonly tenantId?: string;
  readonly companyId?: string;
  readonly branchId?: string;
}

export interface ScopeResolutionOptions {
  readonly allowUnscoped: boolean;
  readonly allowUnprovisioned: boolean;
  readonly requestPath: string;
}

function parseOptionalHeaderUuid(raw: string | undefined, headerName: string): string | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const value = raw.trim();
  if (!UUID_REGEX.test(value)) {
    throw new DomainRuleViolationError({
      statusCode: 400,
      slug: 'invalid-scope-header',
      code: 'INVALID_SCOPE_HEADER',
      message: `Header "${headerName}" must be a valid UUID.`,
    });
  }
  return value;
}

/**
 * Authoritative PostgreSQL Identity & Scope Resolution Service (Phase 03 Sections 12, 13, 23).
 *
 * - Resolves verified external `(provider, subject)` via non-recursive `platform.resolve_user_memberships`.
 * - Enforces active user & active identity lifecycle (suspended/deactivated/revoked immediately denied).
 * - Never trusts client-supplied tenant/company/branch headers without validating active memberships
 *   and ownership hierarchy directly against PostgreSQL.
 * - Strictly prevents absent company or branch headers from silently widening scope.
 */
@Injectable()
export class TenantScopeResolutionService {
  private readonly logger = new Logger(TenantScopeResolutionService.name);
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  resolveWithPolicies(
    verifiedJwt: VerifiedJwtIdentity,
    rawHeaders: RequestedScopeHeaders,
    options: ScopeResolutionOptions,
    applyPolicies: (ctx: AuthenticatedRequestContext | null) => Promise<boolean>,
  ): Promise<boolean> {
    // Hold the same admission slot through the workspace policy transaction.
    // Releasing it after only the first query lets the second checkout queue
    // grow outside the limit. No connection is reserved while waiting.
    return this.db.lookups.run(verifiedJwt.authUserId, async () => {
      const ctx = await this.resolveContext(verifiedJwt, rawHeaders, options);
      return applyPolicies(ctx);
    });
  }

  private async resolveContext(
    verifiedJwt: VerifiedJwtIdentity,
    rawHeaders: RequestedScopeHeaders,
    options: ScopeResolutionOptions,
  ): Promise<AuthenticatedRequestContext | null> {
    const correlationId = getCurrentCorrelationId() ?? randomUUID();
    const pool = this.db.getPool();
    if (!pool) {
      throw new DomainRuleViolationError({
        statusCode: 503,
        slug: 'database-unavailable',
        code: 'DATABASE_UNAVAILABLE',
        message: 'Authoritative identity database is unavailable.',
      });
    }

    const lookupRes = await pool
      .query<{ payload: unknown }>(`SELECT platform.resolve_user_memberships($1, $2) AS payload`, [
        verifiedJwt.provider,
        verifiedJwt.authUserId,
      ])
      .catch((error: unknown) => {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        // pg-pool rejects a queued checkout with a plain Error and no SQLSTATE.
        const checkoutTimeout =
          error instanceof Error && error.message === 'timeout exceeded when trying to connect';
        if (
          !checkoutTimeout &&
          (typeof code !== 'string' ||
            !(
              /^(08[A-Z0-9]{3}|57P0[123]|53300|57014)$/.test(code) ||
              [
                'ECONNREFUSED',
                'ECONNRESET',
                'ETIMEDOUT',
                'EPIPE',
                'ENOTFOUND',
                'EHOSTUNREACH',
              ].includes(code)
            ))
        )
          throw error;
        this.logger.warn(
          {
            event: 'identity.lookup.unavailable',
            status: 503,
            code: 'DATABASE_UNAVAILABLE',
            databaseCode: checkoutTimeout ? undefined : code,
            stage: checkoutTimeout ? 'pool.checkout' : 'membership.query',
            poolWaiting: pool.waitingCount,
            correlationId,
            pid: process.pid,
          },
          'Membership lookup unavailable',
        );
        throw new DomainRuleViolationError({
          statusCode: 503,
          code: 'DATABASE_UNAVAILABLE',
          slug: 'database-unavailable',
          message: 'Authoritative identity database is unavailable.',
        });
      });

    const rawPayload = lookupRes.rows[0]?.payload;
    if (rawPayload === null || rawPayload === undefined) {
      if (options.allowUnprovisioned) {
        return null;
      }
      await this.securityAudit.recordStandalone({
        actorSubject: verifiedJwt.authUserId,
        targetType: 'identity',
        targetId: verifiedJwt.authUserId,
        action: 'auth.identity.unmapped',
        outcome: 'denied',
        correlationId,
        reason: 'NO_APPLICATION_USER_LINKED',
        metadata: { path: options.requestPath },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'identity-not-provisioned',
        code: 'IDENTITY_NOT_PROVISIONED',
        message: 'Authenticated identity is not linked to an active ERP user account.',
      });
    }

    const memberships: ResolvedUserMemberships = ResolvedUserMembershipsSchema.parse(rawPayload);

    if (memberships.user.identityStatus !== 'active') {
      await this.securityAudit.recordStandalone({
        actorUserId: memberships.user.id,
        actorSubject: verifiedJwt.authUserId,
        targetType: 'user',
        targetId: memberships.user.id,
        action: 'auth.identity.revoked',
        outcome: 'denied',
        correlationId,
        reason: 'EXTERNAL_IDENTITY_REVOKED',
        metadata: { path: options.requestPath },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'identity-revoked',
        code: 'EXTERNAL_IDENTITY_REVOKED',
        message: 'External identity link has been revoked.',
      });
    }

    if (memberships.user.status !== 'active') {
      await this.securityAudit.recordStandalone({
        actorUserId: memberships.user.id,
        actorSubject: verifiedJwt.authUserId,
        targetType: 'user',
        targetId: memberships.user.id,
        action: 'auth.account.inactive',
        outcome: 'denied',
        correlationId,
        reason: `USER_STATUS_${memberships.user.status.toUpperCase()}`,
        metadata: { path: options.requestPath, status: memberships.user.status },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'account-inactive',
        code: 'USER_ACCOUNT_INACTIVE',
        message: `User account is ${memberships.user.status} and cannot access protected resources.`,
      });
    }

    const requestedTenantId = parseOptionalHeaderUuid(rawHeaders.tenantId, 'x-tenant-id');
    const requestedCompanyId = parseOptionalHeaderUuid(rawHeaders.companyId, 'x-company-id');
    const requestedBranchId = parseOptionalHeaderUuid(rawHeaders.branchId, 'x-branch-id');

    const activeTenants = memberships.tenantMemberships.filter(
      (tm) => tm.membershipStatus === 'active' && tm.tenantStatus === 'active',
    );

    // Resolve tenantId
    let selectedTenantId: string | null = null;
    if (requestedTenantId) {
      const matchedTenant = activeTenants.find((tm) => tm.tenantId === requestedTenantId);
      if (!matchedTenant) {
        const inactiveMatch = memberships.tenantMemberships.find(
          (tm) => tm.tenantId === requestedTenantId,
        );
        const reasonCode =
          inactiveMatch?.membershipStatus === 'suspended'
            ? 'TENANT_MEMBERSHIP_SUSPENDED'
            : inactiveMatch?.membershipStatus === 'revoked'
              ? 'TENANT_MEMBERSHIP_REVOKED'
              : inactiveMatch && inactiveMatch.tenantStatus !== 'active'
                ? 'TENANT_INACTIVE'
                : 'UNAUTHORISED_TENANT_SCOPE';
        await this.securityAudit.recordStandalone({
          tenantId: inactiveMatch ? requestedTenantId : null,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'tenant',
          targetId: requestedTenantId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: reasonCode,
          metadata: { path: options.requestPath },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug:
            reasonCode === 'TENANT_MEMBERSHIP_SUSPENDED'
              ? 'tenant-membership-suspended'
              : 'unauthorised-tenant-scope',
          code: reasonCode,
          message:
            reasonCode === 'TENANT_MEMBERSHIP_SUSPENDED'
              ? 'Your membership in the requested tenant is suspended.'
              : 'You are not authorised to access the requested tenant.',
        });
      }
      selectedTenantId = matchedTenant.tenantId;
    } else if (activeTenants.length === 1) {
      selectedTenantId = activeTenants[0]?.tenantId ?? null;
    } else if (!options.allowUnscoped) {
      const hasSuspendedMembership = memberships.tenantMemberships.some(
        (tm) => tm.membershipStatus === 'suspended',
      );
      throw new DomainRuleViolationError({
        statusCode: activeTenants.length === 0 ? 403 : 400,
        slug:
          activeTenants.length === 0
            ? hasSuspendedMembership
              ? 'tenant-membership-suspended'
              : 'no-active-tenant'
            : 'tenant-selection-required',
        code:
          activeTenants.length === 0
            ? hasSuspendedMembership
              ? 'TENANT_MEMBERSHIP_SUSPENDED'
              : 'NO_ACTIVE_TENANT_MEMBERSHIP'
            : 'TENANT_SELECTION_REQUIRED',
        message:
          activeTenants.length === 0
            ? hasSuspendedMembership
              ? 'Your tenant membership is suspended and cannot access protected resources.'
              : 'No active tenant membership found for this user.'
            : 'Multiple tenant memberships exist; specify an authorised x-tenant-id header.',
      });
    }

    // If unscoped route and no tenant selected yet, return unscoped user context cleanly
    if (!selectedTenantId) {
      return this.buildContext({
        verifiedJwt,
        memberships,
        correlationId,
        tenantId: null,
        companyId: null,
        branchId: null,
        scopeLevel: null,
        roleCodes: [],
        permissions: new Set<string>(),
      });
    }

    const tenantRoleAssignments = memberships.roleAssignments.filter(
      (ra) => ra.tenantId === selectedTenantId && ra.status === 'active',
    );
    const hasPlatformRole =
      memberships.user.isPlatformAdmin &&
      tenantRoleAssignments.some((ra) => ra.scopeLevel === 'platform');
    const hasTenantWideRole =
      hasPlatformRole || tenantRoleAssignments.some((ra) => ra.scopeLevel === 'tenant');

    const activeCompanyMemberships = memberships.companyMemberships.filter(
      (cm) =>
        cm.tenantId === selectedTenantId &&
        cm.membershipStatus === 'active' &&
        cm.companyStatus === 'active',
    );
    const activeBranchMemberships = memberships.branchMemberships.filter(
      (bm) =>
        bm.tenantId === selectedTenantId &&
        bm.membershipStatus === 'active' &&
        bm.branchStatus === 'active',
    );

    let selectedCompanyId: string | null = null;
    let selectedBranchId: string | null = null;
    let resolvedScopeLevel: ActiveDatabaseScopeTier | null = null;

    if (requestedBranchId) {
      // Branch scope explicitly requested: verify company alignment & membership/hierarchy!
      let candidateCompanyId = requestedCompanyId;
      if (!candidateCompanyId) {
        const directBranchMem = activeBranchMemberships.find(
          (bm) => bm.branchId === requestedBranchId,
        );
        if (directBranchMem) {
          candidateCompanyId = directBranchMem.companyId;
        } else {
          throw new DomainRuleViolationError({
            statusCode: 400,
            slug: 'company-header-required',
            code: 'COMPANY_SCOPE_REQUIRED',
            message: 'Header "x-company-id" is required when requesting a branch scope.',
          });
        }
      }

      const hasCompanyWideAuthority =
        hasTenantWideRole ||
        (activeCompanyMemberships.some((cm) => cm.companyId === candidateCompanyId) &&
          tenantRoleAssignments.some(
            (ra) => ra.scopeLevel === 'company' && ra.companyId === candidateCompanyId,
          ));

      const hasExplicitBranchMembership = activeBranchMemberships.some(
        (bm) => bm.companyId === candidateCompanyId && bm.branchId === requestedBranchId,
      );

      if (!hasCompanyWideAuthority && !hasExplicitBranchMembership) {
        await this.securityAudit.recordStandalone({
          tenantId: selectedTenantId,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'branch',
          targetId: requestedBranchId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: 'UNAUTHORISED_BRANCH_SCOPE',
          metadata: { path: options.requestPath, requestedCompanyId: candidateCompanyId },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'unauthorised-branch-scope',
          code: 'UNAUTHORISED_BRANCH_SCOPE',
          message: 'You are not authorised to access the requested branch.',
        });
      }

      // Always verify branch actually belongs to (selectedTenantId, candidateCompanyId) in PostgreSQL
      const branchValid = await this.verifyBranchOwnership(
        selectedTenantId,
        candidateCompanyId,
        requestedBranchId,
        memberships.user.id,
      );
      if (!branchValid) {
        await this.securityAudit.recordStandalone({
          tenantId: selectedTenantId,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'branch',
          targetId: requestedBranchId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: 'BRANCH_COMPANY_MISMATCH',
          metadata: { path: options.requestPath, requestedCompanyId: candidateCompanyId },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'branch-company-mismatch',
          code: 'BRANCH_COMPANY_MISMATCH',
          message: 'The requested branch does not belong to the specified legal company.',
        });
      }

      selectedCompanyId = candidateCompanyId;
      selectedBranchId = requestedBranchId;
      resolvedScopeLevel = 'branch';
    } else if (requestedCompanyId) {
      // Company scope explicitly requested (no branch header)
      const hasCompanyMembership = activeCompanyMemberships.some(
        (cm) => cm.companyId === requestedCompanyId,
      );
      const hasCompanyLevelRole = tenantRoleAssignments.some(
        (ra) => ra.scopeLevel === 'company' && ra.companyId === requestedCompanyId,
      );

      if (!hasTenantWideRole && !hasCompanyMembership) {
        await this.securityAudit.recordStandalone({
          tenantId: selectedTenantId,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'company',
          targetId: requestedCompanyId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: 'UNAUTHORISED_COMPANY_SCOPE',
          metadata: { path: options.requestPath },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'unauthorised-company-scope',
          code: 'UNAUTHORISED_COMPANY_SCOPE',
          message: 'You are not authorised to access the requested legal company.',
        });
      }

      // The membership resolver joins the active company on both tenant and company ID.
      // Tenant-wide staff without a direct membership still need an ownership lookup.
      const companyValid =
        hasCompanyMembership ||
        (await this.verifyCompanyOwnership(selectedTenantId, requestedCompanyId));
      if (!companyValid) {
        await this.securityAudit.recordStandalone({
          tenantId: selectedTenantId,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'company',
          targetId: requestedCompanyId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: 'UNAUTHORISED_COMPANY_SCOPE',
          metadata: { path: options.requestPath },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'unauthorised-company-scope',
          code: 'UNAUTHORISED_COMPANY_SCOPE',
          message: 'You are not authorised to access the requested legal company.',
        });
      }

      // CRITICAL (Section 13 & 31): A branch-only user omitting x-branch-id MUST NOT silently expand to company-wide scope!
      if (!hasTenantWideRole && !hasCompanyLevelRole && !options.allowUnscoped) {
        await this.securityAudit.recordStandalone({
          tenantId: selectedTenantId,
          companyId: requestedCompanyId,
          actorUserId: memberships.user.id,
          actorSubject: verifiedJwt.authUserId,
          targetType: 'company',
          targetId: requestedCompanyId,
          action: 'auth.scope.denied',
          outcome: 'denied',
          correlationId,
          reason: 'BRANCH_SCOPE_REQUIRED',
          metadata: { path: options.requestPath },
        });
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'branch-scope-required',
          code: 'BRANCH_SCOPE_REQUIRED',
          message:
            'Your access in this legal company is branch-restricted. Specify an authorised x-branch-id header.',
        });
      }

      selectedCompanyId = requestedCompanyId;
      resolvedScopeLevel = hasTenantWideRole || hasCompanyLevelRole ? 'company' : null;
    } else if (hasTenantWideRole) {
      // Explicitly authorised tenant-wide role operating at tenant scope
      resolvedScopeLevel = 'tenant';
    } else if (!options.allowUnscoped) {
      // CRITICAL (Section 13 & 31): Absent company header NEVER grants tenant-wide access to company/branch users!
      await this.securityAudit.recordStandalone({
        tenantId: selectedTenantId,
        actorUserId: memberships.user.id,
        actorSubject: verifiedJwt.authUserId,
        targetType: 'tenant',
        targetId: selectedTenantId,
        action: 'auth.scope.denied',
        outcome: 'denied',
        correlationId,
        reason: 'COMPANY_SCOPE_REQUIRED',
        metadata: { path: options.requestPath },
      });
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'company-scope-required',
        code: 'COMPANY_SCOPE_REQUIRED',
        message:
          'Absent company identifier cannot grant tenant-wide access. Specify an authorised x-company-id header.',
      });
    }

    const { roleCodes, permissions } = this.computeEffectivePermissions(
      tenantRoleAssignments,
      resolvedScopeLevel,
      selectedCompanyId,
      selectedBranchId,
      memberships.user.isPlatformAdmin,
    );

    return this.buildContext({
      verifiedJwt,
      memberships,
      correlationId,
      tenantId: selectedTenantId,
      companyId: selectedCompanyId,
      branchId: selectedBranchId,
      scopeLevel: resolvedScopeLevel,
      roleCodes,
      permissions,
    });
  }

  private computeEffectivePermissions(
    tenantRoleAssignments: ResolvedUserMemberships['roleAssignments'],
    scopeLevel: ActiveDatabaseScopeTier | null,
    companyId: string | null,
    branchId: string | null,
    isPlatformAdmin: boolean,
  ): { roleCodes: string[]; permissions: Set<string> } {
    const roleSet = new Set<string>();
    const permissions = new Set<string>();

    if (!scopeLevel) {
      return { roleCodes: [], permissions };
    }

    for (const ra of tenantRoleAssignments) {
      const applies =
        (ra.scopeLevel === 'platform' && isPlatformAdmin) ||
        ra.scopeLevel === 'tenant' ||
        (ra.scopeLevel === 'company' &&
          (scopeLevel === 'company' || scopeLevel === 'branch') &&
          companyId !== null &&
          ra.companyId === companyId) ||
        (ra.scopeLevel === 'branch' &&
          scopeLevel === 'branch' &&
          companyId !== null &&
          branchId !== null &&
          ra.companyId === companyId &&
          ra.branchId === branchId);

      if (applies) {
        roleSet.add(ra.roleCode);
        for (const perm of ra.permissions) {
          permissions.add(perm);
        }
      }
    }

    return {
      roleCodes: [...roleSet].sort(),
      permissions,
    };
  }

  private async verifyCompanyOwnership(tenantId: string, companyId: string): Promise<boolean> {
    const company = await this.db.runInTenantTransaction({ tenantId, scopeLevel: 'tenant' }, (tx) =>
      tx.company.findFirst({
        where: { id: companyId, tenantId, status: 'active' },
        select: { id: true },
      }),
    );
    return company !== null;
  }

  private async verifyBranchOwnership(
    tenantId: string,
    companyId: string,
    branchId: string,
    userId: string,
  ): Promise<boolean> {
    const branch = await this.db.runInTenantTransaction(
      { tenantId, companyId, scopeLevel: 'company' },
      async (tx) => {
        const assigned = await tx.branchMembership.findMany({
          where: { tenantId, companyId, userId },
          select: { branchId: true, status: true },
        });
        if (
          assigned.length &&
          !assigned.some((m) => m.branchId === branchId && m.status === 'active')
        )
          return null;
        return tx.branch.findFirst({
          where: { id: branchId, tenantId, companyId, status: 'active' },
          select: { id: true },
        });
      },
    );
    return branch !== null;
  }

  private buildContext(params: {
    verifiedJwt: VerifiedJwtIdentity;
    memberships: ResolvedUserMemberships;
    correlationId: string;
    tenantId: string | null;
    companyId: string | null;
    branchId: string | null;
    scopeLevel: ActiveDatabaseScopeTier | null;
    roleCodes: string[];
    permissions: Set<string>;
  }): AuthenticatedRequestContext {
    return {
      userId: params.memberships.user.id,
      externalSubject: params.verifiedJwt.authUserId,
      provider: params.verifiedJwt.provider,
      displayName: params.memberships.user.displayName,
      email: params.memberships.user.primaryEmail ?? params.verifiedJwt.email ?? null,
      locale: params.memberships.user.locale,
      timezone: params.memberships.user.timezone,
      userStatus: params.memberships.user.status,
      isPlatformAdmin: params.memberships.user.isPlatformAdmin,
      tenantId: params.tenantId,
      companyId: params.companyId,
      branchId: params.branchId,
      scopeLevel: params.scopeLevel,
      roleCodes: params.roleCodes,
      effectivePermissions: params.permissions,
      mfaLevel: params.verifiedJwt.aal,
      correlationId: params.correlationId,
      memberships: params.memberships,
      verifiedJwt: params.verifiedJwt,
    };
  }
}
