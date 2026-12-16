import { Injectable } from '@nestjs/common';
import type { CurrentUserProfileDto } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

@Injectable()
export class WorkspaceService {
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
      sectionAccess: ctx.sectionAccess,
      roles: [...ctx.roleCodes],
      permissions: [...ctx.effectivePermissions].sort(),
    };
  }
}
