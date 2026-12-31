import { describe, it, expect } from 'vitest';
import { privateBangladeshScope } from './settings';

const project = 'abcdefghijklmnopqrst';
const scope = {
  tenantId: '019b4a00-0faa-7000-8000-000000000071',
  companyId: '019b4a00-0faa-7000-8001-000000000071',
};
const origins = {
  app: 'https://bd-private.seritrip.com',
  auth: 'https://' + project + '.supabase.co',
  api: 'http://127.0.0.1:3001',
};
const staging: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  ERP_WEB_SYNTHETIC: '0',
  ERP_PRIVATE_STAGING: 'BD',
  ERP_PRIVATE_TENANT_ID: scope.tenantId,
  ERP_PRIVATE_COMPANY_ID: scope.companyId,
  SUPABASE_PROJECT_REF: project,
  ERP_WEB_SESSION_STORE: 'redis',
  ERP_WEB_SESSION_ENCRYPTION_KEY: 'test-value',
  ERP_WEB_SESSION_REDIS_URL: 'rediss://cache.example.invalid',
};
describe('Native Bangladesh web profile', () => {
  it('requires matching build and runtime markers, TLS sessions and fixed service origins', () => {
    expect(privateBangladeshScope(staging, true, origins)).toEqual(scope);
    expect(() => privateBangladeshScope(staging, false, origins)).toThrow();
    for (const key of Object.keys(staging))
      expect(() =>
        privateBangladeshScope({ ...staging, [key]: undefined }, true, origins),
      ).toThrow();
    for (const change of [
      { ERP_WEB_SESSION_STORE: 'memory' },
      { ERP_WEB_SESSION_REDIS_URL: 'redis://local' },
      { ERP_PRIVATE_TENANT_ID: scope.companyId },
      { ERP_WEB_SYNTHETIC: '1' },
      { ERP_WEB_USERNAME_DOMAIN: 'bd.serimechan.localhost' },
      { BD_RELAY: '1' },
    ])
      expect(() => privateBangladeshScope({ ...staging, ...change }, true, origins)).toThrow();
    for (const change of [
      { api: 'https://127.0.0.1:54887' },
      { auth: 'https://other.supabase.co' },
      { app: 'https://my-private.seritrip.com' },
    ])
      expect(() => privateBangladeshScope(staging, true, { ...origins, ...change })).toThrow();
  });
  it('keeps the local walkthrough and the Malaysian profile independent', () => {
    for (const app of ['http://127.0.0.1:4868', 'https://my-private.seritrip.com'])
      expect(
        privateBangladeshScope({ NODE_ENV: 'test' }, false, { ...origins, app }),
      ).toBeUndefined();
  });
});
