import { companyLocaleSchema, dhakaRecordOperation, type CompanyEdition } from '@erp/contracts';
import { developmentDhaka } from '../../config/company-edition';
import type { AuthenticatedRequestContext } from './authenticated-context';

export function verifyCompanyLocale(expected: CompanyEdition, candidate: unknown) {
  const parsed = companyLocaleSchema.safeParse(candidate);
  return parsed.success && parsed.data.edition === expected ? parsed.data : null;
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

// Separate from the original walkthrough. Only a verified member of the one
// local company can use this surface. All ordinary guards still apply.
export function allowsDhakaRecords(
  ctx: Parameters<typeof allowsDhakaRead>[0],
  method: string,
  route: string,
  params: { id?: unknown; view?: unknown } | undefined,
  mfa: string | undefined,
) {
  if (
    !ctx ||
    !allowsDhakaRead(ctx, 'GET', '/api/v1/me/permissions', undefined) ||
    !route.startsWith('/api/v1/')
  )
    return false;
  const path = route.slice('/api/v1/'.length).replace(/:(id|view)\b/g, (_, key: 'id' | 'view') => {
    const value = params?.[key];
    return typeof value === 'string' && /^[a-zA-Z0-9-]+$/.test(value) ? value : ':invalid';
  });
  const operation = dhakaRecordOperation(method, path, developmentDhaka.companyId);
  return operation !== null && (operation !== 'directory' || mfa === 'aal2');
}
