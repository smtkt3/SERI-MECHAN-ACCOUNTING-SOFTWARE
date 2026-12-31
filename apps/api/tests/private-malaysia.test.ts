import { afterAll, describe, expect, it, vi } from 'vitest';
import { privateOperator } from '@erp/contracts';
import {
  resolvePrivateMalaysia,
  subscriptionsEnabled,
  subscriptionControllersEnabled,
} from '../src/config/subscription-mode';
import { ScopeResolutionGuard } from '../src/core/tenancy/scope-resolution.guard';
import { WorkspaceAuthenticatorService } from '../src/core/authorization/workspace-authenticator.service';
import { deploymentEdition } from '../src/config/company-edition';
import { privateMalaysiaCompany } from '../src/core/tenancy/company-edition';
import type { AuthenticatedRequestContext } from '../src/core/tenancy/authenticated-context';

const env = vi.hoisted(() => {
  const project = 'abcdefghijklmnopqrst';
  const auth = 'https://' + project + '.supabase.co';
  const env = {
    ERP_PRIVATE_STAGING: 'MY',
    ERP_COMPANY_EDITION: 'MY',
    NODE_ENV: 'staging',
    HOST: '127.0.0.1',
    PORT: '3001',
    CORS_ALLOWED_ORIGINS: 'https://my-private.seritrip.com',
    MFA_ENFORCEMENT_MODE: 'enforced',
    INVITATION_DELIVERY_MODE: 'supabase_admin',
    TRUST_PROXY: 'false',
    SWAGGER_ENABLED: 'false',
    DATABASE_URL:
      'postgresql://erp_app_runtime:fixture@db.' + project + '.supabase.co:5432/postgres',
    DATABASE_SSL_ROOT_CERT_PATH: '/tmp/fixture.crt',
    SUPABASE_URL: auth,
    SUPABASE_PROJECT_REF: project,
    SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
    SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return env;
});
const tenantId = '019b4a00-0faa-7000-8000-000000000091';
const companyId = '019b4a00-0faa-7000-8001-000000000091';
const ctx = {
  tenantId,
  companyId,
  branchId: null,
  scopeLevel: 'company',
  isPlatformAdmin: false,
  userId: '019b4a00-0faa-7000-8002-000000000091',
  externalSubject: 'synthetic-subject',
  effectivePermissions: new Set(),
  verifiedJwt: { loginAtEpochSec: 1000, aal: 'aal2' },
  mfaLevel: 'aal2',
  memberships: {
    user: { isPlatformAdmin: false, status: 'active', identityStatus: 'active' },
    tenantMemberships: [{ tenantId, tenantStatus: 'active', membershipStatus: 'active' }],
    companyMemberships: [
      {
        tenantId,
        companyId,
        companyStatus: 'active',
        membershipStatus: 'active',
        baseCurrency: 'MYR',
      },
    ],
    branchMemberships: [],
    roleAssignments: [{ tenantId, companyId, status: 'active', scopeLevel: 'company' }],
  },
} as unknown as AuthenticatedRequestContext;
const dashboard = '/api/v1/travel/ticketing/reports/:view';
const discovery = { ...ctx, scopeLevel: null, companyId: null };
describe('ADR-073 private Malaysia subscribers', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it('requires a dedicated staging API and never enables hosted invitations', () => {
    expect(deploymentEdition(env, true)).toBe('MY');
    expect(() => deploymentEdition(env, false)).toThrow();
    expect(resolvePrivateMalaysia({})).toBe(false);
    for (const key of Object.keys(env))
      expect(() => resolvePrivateMalaysia({ ...env, [key]: undefined }), key).toThrow();
    for (const change of [
      { ERP_PRIVATE_OPERATOR: '1' },
      { ERP_SUBSCRIPTIONS_HOSTED: '1' },
      { SUPABASE_SERVICE_ROLE_KEY: 'no' },
      { SUPABASE_PROJECT_REF: 'puwoukgphqxbwalfsseq' },
      { ERP_PRIVATE_TENANT_ID: tenantId },
      { MFA_ENFORCEMENT_MODE: 'disabled' },
      { HOST: '0.0.0.0' },
      { NODE_ENV: 'production' },
    ])
      expect(() => resolvePrivateMalaysia({ ...env, ...change })).toThrow();
  });
  it('restricts discovery, active company roles and operator paths', () => {
    expect(privateMalaysiaCompany(ctx, dashboard, 'GET')).toBe(companyId);
    expect(privateMalaysiaCompany(discovery, '/api/v1/me/companies', 'GET')).toBe(companyId);
    expect(privateMalaysiaCompany(discovery, dashboard, 'GET')).toBeUndefined();
    for (const path of [
      '/api/v1/subscriptions',
      '/api/v1/subscriptions/delegated',
      '/api/v1/invitations',
      '/api/v1/users/:id/password-reset',
    ])
      expect(privateMalaysiaCompany(ctx, path, 'POST')).toBeUndefined();
    for (const context of [
      null,
      { ...ctx, isPlatformAdmin: true },
      { ...ctx, tenantId: privateOperator.tenant },
      { ...ctx, companyId: 'other' },
      { ...ctx, memberships: { ...ctx.memberships, roleAssignments: [] } },
    ])
      expect(privateMalaysiaCompany(context, dashboard, 'GET')).toBeUndefined();
  });
  it('enforces linked subscription, cutoffs and read-only expiry without registering operator routes', async () => {
    expect(subscriptionsEnabled).toBe(true);
    expect(subscriptionControllersEnabled).toBe(false);
    const query = vi.fn();
    const checker = new WorkspaceAuthenticatorService(
      {
        readWorkspacePolicy: (_scope: unknown, read: (q: typeof query) => Promise<unknown>) =>
          read(query),
      } as never,
      { recordStandalone: vi.fn() } as never,
      {} as never,
    );
    let resolved = ctx;
    const guard = new ScopeResolutionGuard(
      { getAllAndOverride: () => false } as never,
      {
        resolveWithPolicies: (
          _identity: unknown,
          _headers: unknown,
          _options: unknown,
          apply: (c: AuthenticatedRequestContext) => Promise<boolean>,
        ) => apply(resolved),
      } as never,
      checker,
      {} as never,
    );
    const row = {
      locale: { edition: 'MY', baseCurrency: 'MYR', timezone: 'Asia/Kuala_Lumpur' },
      access: 'active',
      cutoff: null,
    };
    const run = (method: string, url = dashboard) =>
      guard.canActivate({
        getHandler: () => null,
        getClass: () => null,
        switchToHttp: () => ({
          getRequest: () => ({
            method,
            headers: {},
            routeOptions: { url },
            verifiedJwt: resolved.verifiedJwt,
          }),
        }),
      } as never);
    for (const [scope, method, path] of [
      [discovery, 'GET', '/api/v1/me'],
      [discovery, 'GET', '/api/v1/me/companies'],
      [ctx, 'GET', dashboard],
      [ctx, 'POST', '/api/v1/travel/ticketing/masters'],
    ] as const) {
      resolved = { ...scope, verifiedJwt: { ...ctx.verifiedJwt, aal: 'aal1' }, mfaLevel: 'aal1' };
      await expect(run(method, path)).rejects.toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
    }
    resolved = { ...ctx, verifiedJwt: { ...ctx.verifiedJwt, aal: 'unknown' }, mfaLevel: 'unknown' };
    await expect(run('GET')).rejects.toMatchObject({ code: 'EDITION_ACCESS_DENIED' });
    expect(query).not.toHaveBeenCalled();
    resolved = ctx;
    query.mockResolvedValueOnce([row]);
    await expect(run('GET')).resolves.toBe(true);
    const sql = query.mock.calls[0]?.[0] as { text: string; values: unknown[] };
    expect(sql.text).toContain('platform.subscription_access()');
    expect(sql.text).toContain('platform.subscription_cutoff()');
    expect(sql.text).toContain('platform.subscriber_portal(');
    expect(sql.values).toContain(ctx.externalSubject);
    query.mockResolvedValueOnce([{ ...row, access: 'read' }]);
    await expect(run('GET')).resolves.toBe(true);
    query.mockResolvedValueOnce([{ ...row, access: 'read' }]);
    await expect(run('POST')).rejects.toMatchObject({ code: 'SUBSCRIPTION_INACTIVE' });
    query.mockResolvedValueOnce([{ ...row, cutoff: '1000' }]);
    await expect(run('GET')).rejects.toMatchObject({ code: 'SUBSCRIBER_SIGN_IN_REQUIRED' });
    query.mockRejectedValueOnce(Object.assign(new Error('No subscription'), { code: 'P0002' }));
    await expect(run('GET')).rejects.toMatchObject({ code: 'SUBSCRIPTION_INACTIVE' });
    resolved = discovery;
    query.mockResolvedValueOnce([{ ...row, access: 'blocked' }]);
    await expect(run('GET', '/api/v1/me/companies')).rejects.toMatchObject({
      code: 'SUBSCRIPTION_INACTIVE',
    });
  });
});
