import { Inject, Injectable } from '@nestjs/common';
import { IDENTITY_REPOSITORY, type IdentityRepositoryPort } from './identity-repository.port';
import type { CurrentUserProfileDto } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

@Injectable()
export class WorkspaceService {
  constructor(@Inject(IDENTITY_REPOSITORY) private readonly repo: IdentityRepositoryPort) {}
  getProfile(ctx: AuthenticatedRequestContext): CurrentUserProfileDto {
    return {
      id: ctx.userId,
      displayName: ctx.displayName,
      email: ctx.email,
      locale: ctx.locale,
      timezone: ctx.timezone,
      status: ctx.userStatus,
      mfaLevel: ctx.mfaLevel,
      activeScope: {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        branchId: ctx.branchId,
        scopeLevel: ctx.scopeLevel,
      },
    };
  }

  getAuthorisedTenants(ctx: AuthenticatedRequestContext) {
    return {
      items: ctx.memberships.tenantMemberships
        .filter((tm) => tm.membershipStatus === 'active' && tm.tenantStatus === 'active')
        .map((tm) => ({
          id: tm.tenantId,
          code: tm.tenantCode,
          name: tm.tenantName,
          status: tm.tenantStatus,
          membershipStatus: tm.membershipStatus,
        })),
    };
  }

  getAuthorisedCompanies(ctx: AuthenticatedRequestContext) {
    const tenantFilter = ctx.tenantId;
    return {
      items: ctx.memberships.companyMemberships
        .filter(
          (cm) =>
            cm.membershipStatus === 'active' &&
            cm.companyStatus === 'active' &&
            (!tenantFilter || cm.tenantId === tenantFilter),
        )
        .map((cm) => ({
          id: cm.companyId,
          tenantId: cm.tenantId,
          code: cm.companyCode,
          legalName: cm.companyLegalName,
          baseCurrency: cm.baseCurrency,
          status: cm.companyStatus,
          membershipStatus: cm.membershipStatus,
        })),
    };
  }

  getAuthorisedBranches(ctx: AuthenticatedRequestContext) {
    const tenantFilter = ctx.tenantId;
    const companyFilter = ctx.companyId;
    if (ctx.branchView?.id)
      return {
        items: ctx.branchView.choices
          .filter((b) => b.id === ctx.branchView?.id)
          .map((b) => ({
            ...b,
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            status: 'active',
            membershipStatus: 'active',
          })),
      };
    if (
      ctx.scopeLevel === 'company' &&
      !ctx.sectionAccess &&
      ctx.effectivePermissions.has('platform.branch.read') &&
      ctx.effectivePermissions.has('identity.role.assign')
    )
      return this.repo.companyBranchOptions(ctx);
    return {
      items: ctx.memberships.branchMemberships
        .filter(
          (bm) =>
            bm.membershipStatus === 'active' &&
            bm.branchStatus === 'active' &&
            (!tenantFilter || bm.tenantId === tenantFilter) &&
            (!companyFilter || bm.companyId === companyFilter),
        )
        .map((bm) => ({
          id: bm.branchId,
          tenantId: bm.tenantId,
          companyId: bm.companyId,
          code: bm.branchCode,
          name: bm.branchName,
          status: bm.branchStatus,
          membershipStatus: bm.membershipStatus,
        })),
    };
  }

  getEffectivePermissions(ctx: AuthenticatedRequestContext) {
    return {
      ...(ctx.companyLocale && { companyLocale: ctx.companyLocale }),
      activeScope: {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        branchId: ctx.branchId,
        scopeLevel: ctx.scopeLevel,
      },
      mfaLevel: ctx.mfaLevel,
      authenticator: ctx.workspaceAuthenticator,
      branchView: ctx.branchView,
      sectionAccess: ctx.sectionAccess,
      roles: [...ctx.roleCodes],
      permissions: [...ctx.effectivePermissions].sort(),
    };
  }
}
