import type { PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import {
  hasMinimumScope,
  hasWorkspaceAssurance,
} from '../../../../core/tenancy/authenticated-context';

export interface ResolvedCompanyAccountingContext {
  readonly tenantId: string;
  readonly companyId: string;
  readonly actorUserId: string;
  readonly actorSubject: string;
  readonly correlationId: string;
  readonly mfaLevel: 'aal1' | 'aal2' | 'unknown';
  readonly workspaceAuthenticator?: AuthenticatedRequestContext['workspaceAuthenticator'];
  readonly roleCodes: readonly string[];
  readonly mayReadTicketCost?: boolean;
}

export function requireJournalCompany(
  ctx: AuthenticatedRequestContext,
  permission: PermissionCode,
  requireMfa = false,
) {
  if (ctx.scopeLevel !== 'company' || ctx.branchId !== null) {
    throw new DomainRuleViolationError({
      code: 'INSUFFICIENT_SCOPE',
      statusCode: 403,
      slug: 'insufficient-scope',
      message: 'An explicitly verified company scope is required.',
    });
  }
  return assertCompanyAccountingAccess(ctx, { requiredPermission: permission, requireMfa });
}

/**
 * In-use-case defense-in-depth scope, permission & MFA enforcement (Phase 04 Section 26).
 * Guarantees:
 * - Company-scoped financial operations ALWAYS carry an explicit `tenantId` AND `companyId`.
 * - Branch-restricted users (`scopeLevel === 'branch'`) are ALWAYS denied company-wide mutations.
 * - Permissions and MFA (`aal2`) are enforced inside application services as well as HTTP guards.
 */
export function assertCompanyAccountingAccess(
  ctx: AuthenticatedRequestContext,
  options: {
    readonly requiredPermission: PermissionCode;
    readonly requireMfa?: boolean;
    readonly allowBranchRead?: boolean;
    readonly ordinaryDraft?: boolean;
  },
): ResolvedCompanyAccountingContext {
  if (!ctx.tenantId) {
    throw new DomainRuleViolationError({
      statusCode: 400,
      slug: 'tenant-scope-required',
      code: 'TENANT_SCOPE_REQUIRED',
      message: 'An authorised tenant scope is required for financial configuration operations.',
    });
  }

  if (!ctx.companyId) {
    throw new DomainRuleViolationError({
      statusCode: 400,
      slug: 'company-scope-required',
      code: 'COMPANY_SCOPE_REQUIRED',
      message:
        'An explicit legal company header (x-company-id) is required for financial operations.',
    });
  }

  if (!options.allowBranchRead && !hasMinimumScope(ctx.scopeLevel, 'company')) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'insufficient-scope',
      code: 'INSUFFICIENT_SCOPE',
      message:
        'Branch-restricted users cannot perform company-wide financial configuration operations.',
    });
  }

  if (!ctx.effectivePermissions.has(options.requiredPermission)) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'insufficient-permissions',
      code: 'INSUFFICIENT_PERMISSIONS',
      message: `Missing required permission "${options.requiredPermission}" for this legal company.`,
    });
  }

  if (options.requireMfa && !hasWorkspaceAssurance(ctx, options.ordinaryDraft)) {
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'mfa-assurance-required',
      code: 'MFA_ASSURANCE_REQUIRED',
      message: 'Verified MFA (AAL2) is required for this sensitive financial configuration action.',
    });
  }

  return {
    tenantId: ctx.tenantId,
    companyId: ctx.companyId,
    actorUserId: ctx.userId,
    actorSubject: ctx.externalSubject,
    correlationId: ctx.correlationId,
    mfaLevel: ctx.mfaLevel,
    workspaceAuthenticator: ctx.workspaceAuthenticator,
    roleCodes: ctx.roleCodes,
    mayReadTicketCost: ctx.effectivePermissions.has('travel.ticketing.cost'),
  };
}
