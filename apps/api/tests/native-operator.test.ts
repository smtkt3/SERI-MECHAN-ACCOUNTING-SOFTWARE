import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { privateOperator, subscriptionRequestSchema } from '@erp/contracts';
import type { AuthorizationPolicyService } from '../src/core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../src/core/tenancy/authenticated-context';
import {
  SubscriptionService,
  type SubscriptionPort,
} from '../src/modules/platform/application/subscription.service';
import { resolvePrivateOperator } from '../src/config/subscription-mode';

const env = vi.hoisted(() => {
  const project = 'abcdefghijklmnopqrst';
  const auth = 'https://' + project + '.supabase.co';
  const env = {
    ERP_PRIVATE_OPERATOR: '1',
    ERP_COMPANY_EDITION: 'MY',
    NODE_ENV: 'staging',
    HOST: '127.0.0.1',
    PORT: '3001',
    CORS_ALLOWED_ORIGINS: 'https://admin-private.seritrip.com',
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

describe('ADR-073 private operator', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it('requires the explicit isolated profile', () => {
    expect(resolvePrivateOperator({})).toBe(false);
    expect(resolvePrivateOperator(env)).toBe(true);
    for (const change of [
      { ERP_PRIVATE_OPERATOR: undefined },
      { NODE_ENV: 'production' },
      { HOST: '0.0.0.0' },
      { MFA_ENFORCEMENT_MODE: 'disabled' },
      { SUPABASE_SERVICE_ROLE_KEY: 'not-allowed' },
      { PLATFORM_TEST_UNTIL: '2099' },
      { ERP_SUBSCRIPTIONS_HOSTED: '1' },
      { ERP_SUBSCRIBER_RESEND_KEY: 'not-allowed' },
      { SUPABASE_URL: 'https://puwoukgphqxbwalfsseq.supabase.co' },
      { DATABASE_URL: env.DATABASE_URL.replace(env.SUPABASE_PROJECT_REF, 'puwoukgphqxbwalfsseq') },
      { DATABASE_URL: env.DATABASE_URL.replace('erp_app_runtime', 'erp_migrator') },
    ])
      expect(() => resolvePrivateOperator({ ...env, ...change })).toThrow('Private operator');
  });
  it('only allows scoped administrative edits by the verified staging operator', async () => {
    const execute = vi.fn().mockResolvedValue({ id: randomUUID() });
    const assertAuthorized = vi.fn();
    const service = new SubscriptionService(
      {
        execute,
        delivery: { mode: 'pending', signIn: privateOperator.signIn },
      } as unknown as SubscriptionPort,
      { assertAuthorized } as unknown as AuthorizationPolicyService,
    );
    const ctx = {
      mfaLevel: 'aal2',
      isPlatformAdmin: true,
      roleCodes: ['platform_super_admin'],
      scopeLevel: 'tenant',
      tenantId: privateOperator.tenant,
      memberships: { user: { primaryEmail: privateOperator.email } },
    } as unknown as AuthenticatedRequestContext;
    const req = (action: string) =>
      subscriptionRequestSchema.parse({
        requestId: randomUUID(),
        command: { action, id: randomUUID(), version: 1 },
      });
    await expect(service.run(ctx, req('invite'))).rejects.toThrow('unavailable');
    await expect(service.run({ ...ctx, tenantId: randomUUID() }, req('resume'))).rejects.toThrow();
    await expect(service.run({ ...ctx, mfaLevel: 'aal1' }, req('resume'))).rejects.toThrow();
    await expect(service.run({ ...ctx, isPlatformAdmin: false }, req('resume'))).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    await service.run(ctx, req('resume'));
    expect(assertAuthorized).toHaveBeenLastCalledWith(ctx, {
      permission: 'platform.tenant.manage',
      isWrite: true,
      requireMfa: true,
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
