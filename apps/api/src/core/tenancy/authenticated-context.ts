import { AsyncLocalStorage } from 'node:async_hooks';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type {
  ActiveDatabaseScopeTier,
  CompanyLocale,
  SectionAccess,
  BranchView,
  AuthenticatedRequestContextContract,
  VerifiedJwtIdentity,
  WorkspaceAuthenticatorState,
} from '@erp/contracts';
import type { DatabaseTenantScope } from '@erp/database';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

export const ResolvedUserMembershipsSchema = z.object({
  user: z.object({
    id: z.uuid(),
    displayName: z.string(),
    primaryEmail: z.string().nullable(),
    locale: z.string(),
    timezone: z.string(),
    status: z.enum(['invited', 'active', 'suspended', 'deactivated']),
    isPlatformAdmin: z.boolean(),
    identityStatus: z.enum(['active', 'revoked']),
  }),
  tenantMemberships: z.array(
    z.object({
      membershipId: z.uuid(),
      tenantId: z.uuid(),
      tenantCode: z.string(),
      tenantName: z.string(),
      tenantStatus: z.enum(['active', 'suspended', 'inactive']),
      membershipStatus: z.enum(['invited', 'active', 'suspended', 'revoked']),
    }),
  ),
  companyMemberships: z.array(
    z.object({
      membershipId: z.uuid(),
      tenantId: z.uuid(),
      companyId: z.uuid(),
      companyCode: z.string(),
      companyLegalName: z.string(),
      companyStatus: z.enum(['active', 'suspended', 'inactive']),
      baseCurrency: z.string(),
      membershipStatus: z.enum(['invited', 'active', 'suspended', 'revoked']),
    }),
  ),
  branchMemberships: z.array(
    z.object({
      membershipId: z.uuid(),
      tenantId: z.uuid(),
      companyId: z.uuid(),
      branchId: z.uuid(),
      branchCode: z.string(),
      branchName: z.string(),
      branchStatus: z.enum(['active', 'inactive']),
      membershipStatus: z.enum(['invited', 'active', 'suspended', 'revoked']),
    }),
  ),
  roleAssignments: z.array(
    z.object({
      assignmentId: z.uuid(),
      tenantId: z.uuid(),
      roleId: z.uuid(),
      roleCode: z.string(),
      roleName: z.string(),
      roleScopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
      isSystemRole: z.boolean(),
      scopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
      companyId: z.uuid().nullable(),
      branchId: z.uuid().nullable(),
      status: z.enum(['active', 'revoked']),
      permissions: z.array(z.string()),
    }),
  ),
});

export type ResolvedUserMemberships = z.infer<typeof ResolvedUserMembershipsSchema>;

export interface AuthenticatedRequestContext extends AuthenticatedRequestContextContract {
  readonly companyLocale?: CompanyLocale;
  readonly branchView?: BranchView;
  readonly sectionAccess?: SectionAccess;
  readonly locale: string;
  readonly timezone: string;
  readonly userStatus: 'invited' | 'active' | 'suspended' | 'deactivated';
  readonly memberships: ResolvedUserMemberships;
  readonly verifiedJwt: VerifiedJwtIdentity;
  readonly workspaceAuthenticator?: WorkspaceAuthenticatorState;
}

export interface AuthenticatedFastifyRequest extends FastifyRequest {
  verifiedJwt?: VerifiedJwtIdentity;
  authContext?: AuthenticatedRequestContext;
}

const authContextStorage = new AsyncLocalStorage<AuthenticatedRequestContext>();

export function runWithAuthenticatedContext<T>(ctx: AuthenticatedRequestContext, fn: () => T): T {
  return authContextStorage.run(ctx, fn);
}

export function getCurrentAuthenticatedContext(): AuthenticatedRequestContext | undefined {
  return authContextStorage.getStore();
}

export function toDatabaseTenantScope(ctx: AuthenticatedRequestContext): DatabaseTenantScope {
  if (!ctx.tenantId || !ctx.scopeLevel) {
    throw new Error('Authenticated request context has no active tenant/scope boundary.');
  }
  return {
    tenantId: ctx.tenantId,
    scopeLevel: ctx.scopeLevel,
    companyId: ctx.companyId ?? undefined,
    branchId: ctx.branchId ?? undefined,
    actorId: ctx.userId,
  };
}

export function hasMinimumScope(
  actual: ActiveDatabaseScopeTier | null,
  required: ActiveDatabaseScopeTier,
): boolean {
  if (!actual) {
    return false;
  }
  const rank: Record<ActiveDatabaseScopeTier, number> = {
    branch: 1,
    company: 2,
    tenant: 3,
  };
  return rank[actual] >= rank[required];
}

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedRequestContext => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    if (!request.authContext) {
      throw new Error('Authenticated request context is unavailable on this route.');
    }
    return request.authContext;
  },
);

export const CurrentVerifiedJwt = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): VerifiedJwtIdentity => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    if (!request.verifiedJwt) {
      throw new Error('Verified JWT identity is unavailable on this route.');
    }
    return request.verifiedJwt;
  },
);

export function hasWorkspaceAssurance(
  ctx: Pick<AuthenticatedRequestContext, 'mfaLevel' | 'workspaceAuthenticator'>,
  ordinaryDraft = false,
) {
  const settings = ctx.workspaceAuthenticator;
  return (
    ctx.mfaLevel === 'aal2' ||
    (ctx.mfaLevel === 'aal1' &&
      (settings?.mode === 'off' ||
        (ordinaryDraft && settings?.mode === 'selected' && !settings.verifyDraftPeriods)))
  );
}
