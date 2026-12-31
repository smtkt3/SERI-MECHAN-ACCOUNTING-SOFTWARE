import { it, expect } from 'vitest';
import { containerEnv, children } from '../operator/profile.mjs';

const env = {
  NATIVE_SITE: 'ADMIN',
  STAGING_PROJECT: 'abcdefghijklmnopqrst',
  DATABASE_URL:
    'postgres://erp_app_runtime:fixture@db.abcdefghijklmnopqrst.supabase.co:5432/postgres',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  MASTER_ENTRY_PROFILE_KEY: 'b'.repeat(64),
  ERP_SUPABASE_CA_B64: 'ZmFrZQ==',
};

it('allows operator secrets only into the appropriate process', () => {
  const safe = containerEnv({
    ...env,
    SUPABASE_SERVICE_ROLE_KEY: 'not-allowed',
    ERP_MAIL_AUTH: 'not-allowed',
    PLATFORM_TEST_PROFILE: '1',
  });
  expect(safe).toEqual(env);
  const { api, web } = children(safe);
  expect(web).not.toHaveProperty('DATABASE_URL');
  expect(web).not.toHaveProperty('MASTER_ENTRY_PROFILE_KEY');
  expect(web).toMatchObject({
    ERP_PRIVATE_OPERATOR: '1',
    ERP_WEB_API_ORIGIN: 'http://127.0.0.1:3001',
  });
  expect(api).toMatchObject({
    HOST: '127.0.0.1',
    NODE_ENV: 'staging',
    ERP_PRIVATE_OPERATOR: '1',
    MFA_ENFORCEMENT_MODE: 'enforced',
    CORS_ALLOWED_ORIGINS: 'https://admin-private.seritrip.com',
  });
});
it('rejects other editions, production databases, unsafe roles and connection options', () => {
  for (const change of [
    { NATIVE_SITE: 'BD' },
    { NATIVE_SITE: 'MY' },
    { NATIVE_SITE: undefined },
    {
      STAGING_PROJECT: 'puwoukgphqxbwalfsseq',
      DATABASE_URL: env.DATABASE_URL.replace(env.STAGING_PROJECT, 'puwoukgphqxbwalfsseq'),
    },
    { DATABASE_URL: env.DATABASE_URL.replace('erp_app_runtime', 'erp_migrator') },
    { DATABASE_URL: env.DATABASE_URL + '?sslmode=disable' },
    { DATABASE_URL: env.DATABASE_URL.replace('5432', '6543') },
  ])
    expect(() => children({ ...env, ...change })).toThrow('Invalid private operator');
});
