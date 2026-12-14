import { Injectable } from '@nestjs/common';
import type { ActiveDatabaseScopeTier } from '@erp/contracts';
import {
  evaluateAuditorReadOnlyPolicy,
  permissionRequiresMfa,
  type PermissionCode,
} from '@erp/permissions';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { ApiConfigService } from '../../config/api-config.service';
import {
  hasMinimumScope,
  hasWorkspaceAssurance,
  type AuthenticatedRequestContext,
} from '../tenancy/authenticated-context';

/**
 * Application-Layer Authorisation Policy Service (Phase 03 Section 17).
 * Invoked inside business use cases so controller decorators are NEVER the sole
 * authorisation boundary (protects internal callers and future workers).
 */
@Injectable()
export class AuthorizationPolicyService {
  constructor(private readonly config: ApiConfigService) {}

  assertAuthorized(
    ctx: AuthenticatedRequestContext,
    requirements: {
      readonly permission: PermissionCode;
      readonly minScope?: ActiveDatabaseScopeTier;
      readonly isWrite?: boolean;
      readonly requireMfa?: boolean;
    },
  ): void {
    if (!ctx.tenantId || !ctx.scopeLevel) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'scope-required',
        code: 'SCOPE_REQUIRED',
        message: 'Active tenant and organisational scope is required.',
      });
    }

    if (requirements.minScope && !hasMinimumScope(ctx.scopeLevel, requirements.minScope)) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'insufficient-scope',
        code: 'INSUFFICIENT_SCOPE',
        message: `Operation requires at least "${requirements.minScope}" scope.`,
      });
    }

    if (!ctx.effectivePermissions.has(requirements.permission)) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'insufficient-permissions',
        code: 'INSUFFICIENT_PERMISSIONS',
        message: `Missing required permission "${requirements.permission}".`,
      });
    }

    if (requirements.isWrite) {
      const auditorDecision = evaluateAuditorReadOnlyPolicy({
        roleCodes: ctx.roleCodes,
        isWriteOperation: true,
      });
      if (!auditorDecision.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'auditor-read-only',
          code: auditorDecision.code ?? 'SOD_AUDITOR_READ_ONLY',
          message: auditorDecision.reason ?? 'External auditors are strictly read-only.',
        });
      }
    }

    const mustEnforceMfa =
      (requirements.requireMfa ?? permissionRequiresMfa(requirements.permission)) &&
      this.config.mfaEnforcementMode === 'enforced';

    const sufficientAssurance =
      requirements.permission === 'platform.tenant.manage'
        ? ctx.mfaLevel === 'aal2'
        : hasWorkspaceAssurance(ctx);
    if (mustEnforceMfa && !sufficientAssurance) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'mfa-assurance-required',
        code: 'MFA_ASSURANCE_REQUIRED',
        message: 'This sensitive operation requires verified multi-factor authentication (AAL2).',
      });
    }
  }
}
