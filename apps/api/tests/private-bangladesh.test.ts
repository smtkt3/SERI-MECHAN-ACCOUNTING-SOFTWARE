import { describe, expect, it } from 'vitest';
import {
  deploymentEdition,
  developmentDhaka,
  privateBangladeshBinding,
} from '../src/config/company-edition';
import { privateBangladeshDecision } from '../src/core/tenancy/company-edition';

const scope = {
  tenantId: '019b4a00-0faa-7000-8000-000000000071',
  companyId: '019b4a00-0faa-7000-8001-000000000071',
};
const project = 'abcdefghijklmnopqrst';
const auth = 'https://' + project + '.supabase.co';
const env = {
  ERP_PRIVATE_STAGING: 'BD',
  ERP_COMPANY_EDITION: 'BD',
  ERP_PRIVATE_TENANT_ID: scope.tenantId,
  ERP_PRIVATE_COMPANY_ID: scope.companyId,
  HOST: '127.0.0.1',
  PORT: '3001',
  NODE_ENV: 'staging',
  CORS_ALLOWED_ORIGINS: 'https://bd-private.seritrip.com',
  SUPABASE_PROJECT_REF: project,
  SUPABASE_URL: auth,
  SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
  SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
  DATABASE_SSL_ROOT_CERT_PATH: '/tmp/test.crt',
  DATABASE_URL: 'postgres://erp_app_runtime:example@db.' + project + '.supabase.co:5432/postgres',
  MFA_ENFORCEMENT_MODE: 'enforced',
  INVITATION_DELIVERY_MODE: 'supabase_admin',
  TRUST_PROXY: 'false',
  SWAGGER_ENABLED: 'false',
};
type Context = NonNullable<Parameters<typeof privateBangladeshDecision>[1]>;
const context: Context = {
  ...scope,
  branchId: null,
  isPlatformAdmin: false,
  scopeLevel: 'company',
  mfaLevel: 'aal2',
  memberships: {
    user: {
      id: 'test',
      displayName: 'Test',
      primaryEmail: 'test@example.invalid',
      status: 'active',
      identityStatus: 'active',
      locale: 'en-BD',
      timezone: 'Asia/Dhaka',
      isPlatformAdmin: false,
    },
    tenantMemberships: [
      {
        tenantId: scope.tenantId,
        membershipId: 'test',
        tenantCode: 'BD',
        tenantName: 'Test',
        tenantStatus: 'active',
        membershipStatus: 'active',
      },
    ],
    companyMemberships: [
      {
        ...scope,
        membershipId: 'test',
        companyCode: 'DAC',
        companyLegalName: 'Test',
        companyStatus: 'active',
        membershipStatus: 'active',
        baseCurrency: 'BDT',
      },
    ],
    branchMemberships: [],
    roleAssignments: [],
  },
};
const headers = { 'x-tenant-id': scope.tenantId, 'x-company-id': scope.companyId };
const request = { headers, route: '/api/v1/me/companies', method: 'GET' };
describe('ADR-073 standalone Bangladesh staging', () => {
  it('requires a separate project and an exact runtime profile without weakening local checks', () => {
    expect(privateBangladeshBinding(env, false)).toEqual(scope);
    expect(deploymentEdition(env, false)).toBe('BD');
    expect(() => deploymentEdition(env, true)).toThrow();
    for (const key of Object.keys(env))
      expect(() => deploymentEdition({ ...env, [key]: undefined }, false), key).toThrow();
    for (const change of [
      { ERP_COMPANY_EDITION: 'MY' },
      { NODE_ENV: 'production' },
      { ERP_BD_RECORDS: '1' },
      { ERP_SUBSCRIPTIONS_HOSTED: '1' },
      { ERP_PRIVATE_OPERATOR: '1' },
      { ERP_STAGING_INVITES: '1' },
      { PLATFORM_TEST_PROFILE: '1' },
      { ERP_PRIVATE_COMPANY_ID: developmentDhaka.companyId },
      { CORS_ALLOWED_ORIGINS: 'https://my-private.seritrip.com' },
      { SUPABASE_PROJECT_REF: 'puwoukgphqxbwalfsseq' },
      { MFA_ENFORCEMENT_MODE: 'disabled' },
      { DATABASE_URL: env.DATABASE_URL + '?sslmode=disable' },
      { DATABASE_URL: env.DATABASE_URL.replace('erp_app_runtime', 'erp_migrator') },
      { DATABASE_URL: env.DATABASE_URL.replace(project, 'other') },
    ])
      expect(() => deploymentEdition({ ...env, ...change }, false)).toThrow();
    expect(
      deploymentEdition(
        {
          ...env,
          DATABASE_URL:
            'postgres://erp_app_runtime.' +
            project +
            ':example@aws-1-local.pooler.supabase.com:5432/postgres',
        },
        false,
      ),
    ).toBe('BD');
  });
  it('requires explicit company discovery, verified membership and strong assurance even for reads', () => {
    const decide = (ctx: Context | null) => privateBangladeshDecision(scope, ctx, request);
    expect(decide(context)).toBe('allow');
    expect(decide(null)).toBe('deny');
    expect(decide({ ...context, mfaLevel: 'aal1' })).toBe('step-up');
    expect(decide({ ...context, mfaLevel: 'unknown' })).toBe('deny');
    expect(decide({ ...context, ...developmentDhaka })).toBe('deny');
    expect(decide({ ...context, isPlatformAdmin: true })).toBe('deny');
    expect(decide({ ...context, scopeLevel: 'tenant', companyId: null })).toBe('deny');
    const m = context.memberships;
    for (const change of [
      { tenantMemberships: [] },
      { companyMemberships: [] },
      { companyMemberships: [...m.companyMemberships, ...m.companyMemberships] },
      { companyMemberships: m.companyMemberships.map((c) => ({ ...c, baseCurrency: 'MYR' })) },
      {
        companyMemberships: m.companyMemberships.map((c) => ({
          ...c,
          companyStatus: 'suspended' as const,
        })),
      },
    ])
      expect(decide({ ...context, memberships: { ...m, ...change } })).toBe('deny');
  });
  it('preserves company workflows while excluding local relay and external operations', () => {
    for (const candidate of [
      {},
      { ...headers, 'x-bd-mode': 'records' },
      { ...headers, 'x-company-id': developmentDhaka.companyId },
    ])
      expect(privateBangladeshDecision(scope, context, { ...request, headers: candidate })).toBe(
        'deny',
      );
    for (const path of [
      'subscriptions',
      'invitations',
      'users/:id/password-reset',
      'workspace-authenticator',
      'unknown',
    ])
      expect(
        privateBangladeshDecision(scope, context, {
          ...request,
          route: '/api/v1/' + path,
          method: 'POST',
        }),
      ).toBe('deny');
    const post = { ...request, route: '/api/v1/travel/ticketing/masters', method: 'POST' };
    expect(privateBangladeshDecision(scope, context, post)).toBe('allow');
    expect(privateBangladeshDecision(scope, { ...context, mfaLevel: 'aal1' }, post)).toBe(
      'step-up',
    );
    expect(
      privateBangladeshDecision(scope, context, {
        ...request,
        route: '/api/v1/companies/:id',
        params: { id: developmentDhaka.companyId },
      }),
    ).toBe('deny');
  });
});
