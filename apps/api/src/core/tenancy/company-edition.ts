import {
  BRANCH_ID_HEADER,
  COMPANY_ID_HEADER,
  TENANT_ID_HEADER,
  companyLocaleSchema,
  controlAreaSchema,
  dhakaRecordOperation,
  dhakaStaffOperation,
  privateOperator,
  type CompanyEdition,
} from '@erp/contracts';
import { z } from 'zod';
import { developmentDhaka } from '../../config/company-edition';
import type { AuthenticatedRequestContext, ResolvedUserMemberships } from './authenticated-context';

export function verifyCompanyLocale(expected: CompanyEdition, candidate: unknown) {
  const parsed = companyLocaleSchema.safeParse(candidate);
  return parsed.success && parsed.data.edition === expected ? parsed.data : null;
}

// MY and the dedicated operator share only an isolated project. A subscriber
// login needs its own direct MY membership, never a platform role. Navigation
// is allowed to check the sole active company before the UI has selected it.
export function privateMalaysiaCompany(
  ctx: Pick<
    AuthenticatedRequestContext,
    'tenantId' | 'companyId' | 'branchId' | 'scopeLevel' | 'isPlatformAdmin' | 'memberships'
  > | null,
  route: string,
  method: string,
) {
  if (
    !ctx ||
    ctx.isPlatformAdmin ||
    !ctx.tenantId ||
    ctx.tenantId === privateOperator.tenant ||
    ctx.branchId !== null ||
    !route.startsWith('/api/v1/') ||
    route.startsWith('/api/v1/subscriptions') ||
    route.startsWith('/api/v1/invitations') ||
    route.endsWith('/password-reset')
  )
    return;
  const { user, tenantMemberships, companyMemberships, roleAssignments, branchMemberships } =
    ctx.memberships;
  const [tenant] = tenantMemberships;
  const [company] = companyMemberships;
  if (
    user.isPlatformAdmin ||
    user.status !== 'active' ||
    user.identityStatus !== 'active' ||
    tenantMemberships.length !== 1 ||
    tenant?.tenantId !== ctx.tenantId ||
    tenant.tenantStatus !== 'active' ||
    tenant.membershipStatus !== 'active' ||
    companyMemberships.length !== 1 ||
    company?.tenantId !== ctx.tenantId ||
    company.companyStatus !== 'active' ||
    company.membershipStatus !== 'active' ||
    company.baseCurrency !== 'MYR' ||
    !roleAssignments.some(
      (r) =>
        r.status === 'active' &&
        r.scopeLevel === 'company' &&
        r.companyId === company.companyId &&
        r.tenantId === ctx.tenantId,
    ) ||
    roleAssignments.some(
      (r) =>
        r.scopeLevel === 'platform' ||
        r.tenantId !== ctx.tenantId ||
        (r.companyId !== null && r.companyId !== company.companyId),
    ) ||
    branchMemberships.some((b) => b.tenantId !== ctx.tenantId || b.companyId !== company.companyId)
  )
    return;
  if (
    (ctx.scopeLevel === null || ctx.scopeLevel === 'tenant') &&
    ctx.companyId === null &&
    method === 'GET' &&
    (route === '/api/v1/me' || route === '/api/v1/me/companies')
  )
    return company.companyId;
  if (ctx.scopeLevel === 'company' && ctx.companyId === company.companyId) return company.companyId;
  return undefined;
}

// ADR-042. This private API is for verifying live local membership and
// authorised directory/report reads. The test UI cannot issue commands.
const bdReads = new Set([
  '/api/v1/me/permissions',
  '/api/v1/travel/ticketing/masters',
  '/api/v1/travel/ticketing/lookups',
  '/api/v1/travel/ticketing/reports/ticket-issuance',
]);
export function allowsDhakaRead(
  ctx:
    | (Pick<
        AuthenticatedRequestContext,
        'isPlatformAdmin' | 'tenantId' | 'companyId' | 'scopeLevel'
      > & {
        memberships: Pick<AuthenticatedRequestContext['memberships'], 'companyMemberships'>;
      })
    | null,
  method: string,
  route: string,
  view: unknown,
) {
  if (!ctx || method !== 'GET' || ctx.isPlatformAdmin || ctx.tenantId !== developmentDhaka.tenantId)
    return false;
  const memberships = ctx.memberships.companyMemberships;
  const company = memberships[0];
  if (
    memberships.length !== 1 ||
    company?.tenantId !== ctx.tenantId ||
    company.companyId !== developmentDhaka.companyId ||
    company.membershipStatus !== 'active' ||
    company.companyStatus !== 'active'
  )
    return false;
  if (route === '/api/v1/me/companies' && !ctx.companyId) return true;
  if (ctx.companyId !== developmentDhaka.companyId || ctx.scopeLevel !== 'company') return false;
  return (
    bdReads.has(route) ||
    (route === '/api/v1/travel/ticketing/reports/:view' && view === 'dashboard')
  );
}

const id = z.uuid();

// A tenant grant alone is insufficient. Check the assigned local operator and
// both active grants against the database identity, including on locked writes.
export function isDhakaRoleManager(memberships: ResolvedUserMemberships) {
  const { user, roleAssignments, companyMemberships, tenantMemberships } = memberships;
  const [tenant] = tenantMemberships;
  const [company] = companyMemberships;
  return (
    !user.isPlatformAdmin &&
    user.status === 'active' &&
    user.identityStatus === 'active' &&
    user.primaryEmail === 'bd-admin@bd.serimechan.localhost' &&
    tenantMemberships.length === 1 &&
    tenant?.tenantId === developmentDhaka.tenantId &&
    tenant.membershipStatus === 'active' &&
    tenant.tenantStatus === 'active' &&
    companyMemberships.length === 1 &&
    company?.tenantId === tenant.tenantId &&
    company.companyId === developmentDhaka.companyId &&
    company.membershipStatus === 'active' &&
    company.companyStatus === 'active' &&
    company.baseCurrency === 'BDT' &&
    roleAssignments.some(
      (role) =>
        role.tenantId === tenant.tenantId &&
        role.status === 'active' &&
        !role.isSystemRole &&
        role.roleCode === 'bd_workspace_administrator' &&
        role.roleScopeLevel === 'tenant' &&
        role.scopeLevel === 'tenant' &&
        role.companyId === null &&
        role.branchId === null,
    ) &&
    roleAssignments.some(
      (role) =>
        role.tenantId === tenant.tenantId &&
        role.status === 'active' &&
        role.isSystemRole &&
        role.roleCode === 'company_admin' &&
        role.roleScopeLevel === 'company' &&
        role.scopeLevel === 'company' &&
        role.companyId === company.companyId &&
        role.branchId === null,
    )
  );
}

export function dhakaStaffDecision(
  ctx: Pick<
    AuthenticatedRequestContext,
    | 'isPlatformAdmin'
    | 'tenantId'
    | 'companyId'
    | 'branchId'
    | 'scopeLevel'
    | 'memberships'
    | 'effectivePermissions'
    | 'mfaLevel'
  >,
  request: {
    headers: Record<string, string | string[] | undefined>;
    method: string;
    route: string;
    params?: { id?: unknown };
    body?: unknown;
    query?: unknown;
  },
  localCapture: boolean,
  stagingRecovery = false,
): 'allow' | 'deny' | 'step-up' {
  const { headers, route, method, params, body, query } = request;
  const tenantScope = ctx.scopeLevel === 'tenant';
  const reset =
    stagingRecovery &&
    !tenantScope &&
    route === '/api/v1/users/:id/password-reset' &&
    method === 'POST' &&
    id.safeParse(params?.id).success &&
    z.strictObject({ origin: z.literal('http://127.0.0.1:4868') }).safeParse(body).success;
  if (
    !route.startsWith('/api/v1/') ||
    ctx.tenantId !== developmentDhaka.tenantId ||
    ctx.isPlatformAdmin ||
    !isDhakaRoleManager(ctx.memberships) ||
    headers[TENANT_ID_HEADER] !== ctx.tenantId ||
    headers[BRANCH_ID_HEADER] !== undefined ||
    ctx.branchId !== null ||
    (query !== undefined && !z.strictObject({}).safeParse(query).success) ||
    (tenantScope
      ? headers[COMPANY_ID_HEADER] !== undefined || ctx.companyId !== null
      : (!localCapture && !reset) ||
        ctx.scopeLevel !== 'company' ||
        ctx.companyId !== developmentDhaka.companyId ||
        headers[COMPANY_ID_HEADER] !== ctx.companyId)
  )
    return 'deny';
  const path = route
    .slice('/api/v1/'.length)
    .replace(':id', id.safeParse(params?.id).data ?? ':invalid');
  const operation = reset
    ? 'reset'
    : dhakaStaffOperation(method, path, body, tenantScope ? undefined : developmentDhaka.companyId);
  if (!operation) return 'deny';
  if (operation === 'permissions')
    return ctx.effectivePermissions.has('identity.role.create') ||
      ctx.effectivePermissions.has('identity.role.update')
      ? 'allow'
      : 'deny';
  const required = {
    create: 'identity.role.create',
    update: 'identity.role.update',
    reset: 'identity.user.invite',
    invite: 'identity.user.invite',
    cancel: 'identity.invitation.cancel',
  } as const;
  if (!ctx.effectivePermissions.has(required[operation])) return 'deny';
  return ctx.mfaLevel === 'aal2' ? 'allow' : ctx.mfaLevel === 'aal1' ? 'step-up' : 'deny';
}

const routeParameters = {
  area: controlAreaSchema,
  id,
  reviewId: id,
  revision: z.string().regex(/^[1-9][0-9]{0,9}$/),
  view: z.enum(['dashboard', 'receivables', 'payables']),
  action: z.enum(['check', 'submit', 'approve', 'post', 'cancel', 'withdraw']),
};

function recordPath(
  route: string,
  params: Partial<Record<keyof typeof routeParameters, unknown>> | undefined,
) {
  return route
    .slice('/api/v1/'.length)
    .replace(
      /:(id|view|action|revision|reviewId|area)\b/g,
      (_, key: keyof typeof routeParameters) =>
        routeParameters[key].safeParse(params?.[key]).data ?? ':invalid',
    );
}

// ADR-073. The standalone, company-only deployment reuses the approved
// operation list but never the local relay's identity or assurance exceptions.
// Even discovery must be made in the pinned company by a direct member.
export function privateBangladeshDecision(
  scope: { tenantId: string; companyId: string },
  ctx: Pick<
    AuthenticatedRequestContext,
    | 'tenantId'
    | 'companyId'
    | 'branchId'
    | 'scopeLevel'
    | 'isPlatformAdmin'
    | 'mfaLevel'
    | 'memberships'
  > | null,
  request: {
    headers: Record<string, string | string[] | undefined>;
    route: string;
    method: string;
    params?: Parameters<typeof recordPath>[1];
    body?: unknown;
  },
): 'allow' | 'deny' | 'step-up' {
  const { headers, route, method, body } = request;
  if (
    !ctx ||
    ctx.isPlatformAdmin ||
    ctx.scopeLevel !== 'company' ||
    ctx.branchId !== null ||
    ctx.tenantId !== scope.tenantId ||
    ctx.companyId !== scope.companyId ||
    headers[TENANT_ID_HEADER] !== scope.tenantId ||
    headers[COMPANY_ID_HEADER] !== scope.companyId ||
    headers[BRANCH_ID_HEADER] !== undefined ||
    headers['x-bd-mode'] !== undefined ||
    !route.startsWith('/api/v1/')
  )
    return 'deny';
  const { user, tenantMemberships, companyMemberships, branchMemberships, roleAssignments } =
    ctx.memberships;
  const [tenant] = tenantMemberships;
  const [company] = companyMemberships;
  if (
    user.isPlatformAdmin ||
    user.status !== 'active' ||
    user.identityStatus !== 'active' ||
    tenantMemberships.length !== 1 ||
    tenant?.tenantId !== scope.tenantId ||
    tenant.tenantStatus !== 'active' ||
    tenant.membershipStatus !== 'active' ||
    companyMemberships.length !== 1 ||
    company?.tenantId !== scope.tenantId ||
    company.companyId !== scope.companyId ||
    company.companyStatus !== 'active' ||
    company.membershipStatus !== 'active' ||
    company.baseCurrency !== 'BDT' ||
    branchMemberships.some(
      (b) => b.tenantId !== scope.tenantId || b.companyId !== scope.companyId,
    ) ||
    roleAssignments.some(
      (r) =>
        r.scopeLevel === 'platform' ||
        r.tenantId !== scope.tenantId ||
        (r.companyId !== null && r.companyId !== scope.companyId),
    )
  )
    return 'deny';
  const path = recordPath(route, request.params);
  if (
    path === 'workspace-authenticator' ||
    path.startsWith('integrations/') ||
    !dhakaRecordOperation(method, path, scope.companyId, body)
  )
    return 'deny';
  return ctx.mfaLevel === 'aal2' ? 'allow' : ctx.mfaLevel === 'aal1' ? 'step-up' : 'deny';
}

// Separate from the original walkthrough. Only a verified member of the one
// local company can use this surface. All ordinary guards still apply.
export function dhakaRecordsDecision(
  ctx: Parameters<typeof allowsDhakaRead>[0],
  method: string,
  route: string,
  params: Partial<Record<keyof typeof routeParameters, unknown>> | undefined,
  mfa: string | undefined,
  payrollEnabled = false,
  servicesEnabled = false,
  workspaceEnabled = false,
  body?: unknown,
): 'allow' | 'deny' | 'step-up' {
  if (
    !ctx ||
    !allowsDhakaRead(ctx, 'GET', '/api/v1/me/permissions', undefined) ||
    !route.startsWith('/api/v1/')
  )
    return 'deny';
  const path = recordPath(route, params);
  const operation = dhakaRecordOperation(method, path, developmentDhaka.companyId, body);
  switch (operation) {
    case 'read':
    case 'search':
      return 'allow';
    case 'workspace-read':
      return workspaceEnabled ? 'allow' : 'deny';
    case 'service-read':
      return servicesEnabled ? 'allow' : 'deny';
    case 'payroll-read':
      return payrollEnabled ? 'allow' : 'deny';
    case 'directory':
      break;
    case 'workspace-write':
      if (!workspaceEnabled) return 'deny';
      break;
    case 'service-write':
      if (!servicesEnabled) return 'deny';
      break;
    case 'payroll-write':
      if (!payrollEnabled) return 'deny';
      break;
    default:
      return 'deny';
  }
  if (mfa === 'aal2') return 'allow';
  return workspaceEnabled && mfa === 'aal1' ? 'step-up' : 'deny';
}

export function allowsDhakaRecords(...args: Parameters<typeof dhakaRecordsDecision>) {
  return dhakaRecordsDecision(...args) === 'allow';
}
