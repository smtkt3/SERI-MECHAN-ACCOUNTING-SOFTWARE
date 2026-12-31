import { describe, expect, it } from 'vitest';
import { children } from '../profile.mjs';
import { builtCountry, countryRuntime } from '../start-country.mjs';

function profile(country) {
  const project = 'p'.repeat(20);
  return children({
    NATIVE_SITE: country,
    STAGING_PROJECT: project,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    DATABASE_URL: 'postgres://erp_app_runtime:test@db.' + project + '.supabase.co:5432/postgres',
    ERP_SUPABASE_CA_B64: btoa('synthetic staging CA'),
    MASTER_ENTRY_PROFILE_KEY: 'e'.repeat(64),
    ERP_WEB_SESSION_REDIS_URL: 'rediss://:test@session.example.invalid:6380',
    ERP_WEB_SESSION_ENCRYPTION_KEY: 'A'.repeat(43),
    ERP_PRIVATE_TENANT_ID: '019b4a00-0faa-7000-8000-000000001111',
    ERP_PRIVATE_COMPANY_ID: '019b4a00-0faa-7000-8001-000000002222',
  });
}

function server(edition, flag) {
  const env = { NEXT_PUBLIC_WORKSPACE_EDITION: edition, NEXT_PUBLIC_PRIVATE_BD: flag };
  return 'const nextConfig = ' + JSON.stringify({ env }) + '\r\n';
}

describe('private country launcher', () => {
  it.each([
    ['MY', undefined, 'https://my-private.seritrip.com', 'Asia/Kuala_Lumpur'],
    ['MY', '0', 'https://my-private.seritrip.com', 'Asia/Kuala_Lumpur'],
    ['BD', '1', 'https://bd-private.seritrip.com', 'Asia/Dhaka'],
  ])('binds a %s build to its own origin and isolated API', (edition, flag, origin, zone) => {
    const { api, web } = countryRuntime(builtCountry(server(edition, flag)), profile(edition));
    expect(api.CORS_ALLOWED_ORIGINS).toBe(origin);
    expect(web.ERP_WEB_ORIGIN).toBe(origin);
    expect(api.TZ).toBe(zone);
    expect(web.TZ).toBe(zone);
    expect(api).not.toHaveProperty('ERP_WEB_SESSION_ENCRYPTION_KEY');
    expect(web).not.toHaveProperty('DATABASE_URL');
    expect(web).not.toHaveProperty('MASTER_ENTRY_PROFILE_KEY');
    if (edition === 'MY') {
      expect(api.ERP_PRIVATE_STAGING).toBe('MY');
      expect(() =>
        countryRuntime('MY', { api: { ...api, ERP_PRIVATE_STAGING: undefined }, web }),
      ).toThrow();
      expect(api).not.toHaveProperty('ERP_PRIVATE_TENANT_ID');
      expect(web).not.toHaveProperty('ERP_PRIVATE_COMPANY_ID');
    } else {
      expect(api.ERP_PRIVATE_STAGING).toBe('BD');
      expect(web.ERP_PRIVATE_STAGING).toBe('BD');
      expect(web.ERP_PRIVATE_COMPANY_ID).toBe(api.ERP_PRIVATE_COMPANY_ID);
      expect(web.ERP_PRIVATE_TENANT_ID).toBe(api.ERP_PRIVATE_TENANT_ID);
    }
  });

  it('rejects mismatched applications, local BD builds and missing private routing', () => {
    for (const source of [
      '',
      'const nextConfig = {bad}',
      server('BD'),
      server('MY', '1'),
      server('ADMIN'),
    ]) {
      expect(() => builtCountry(source)).toThrow('Expected a supported private country build.');
    }
    expect(() => countryRuntime('BD', profile('MY'))).toThrow('Staging profile');
    expect(() => countryRuntime('MY', profile('BD'))).toThrow('Staging profile');
    expect(() => countryRuntime('MY', profile(undefined))).toThrow('Staging profile');
  });

  it.each([
    ['api', 'CORS_ALLOWED_ORIGINS', 'https://my-private.seritrip.com'],
    ['web', 'ERP_WEB_ORIGIN', 'https://bd-private.seritrip.com.example.invalid'],
    ['api', 'ERP_PRIVATE_TENANT_ID', '019b4a00-0faa-7000-8000-000000003333'],
    ['web', 'ERP_PRIVATE_COMPANY_ID', undefined],
    ['web', 'SUPABASE_PROJECT_REF', 'x'.repeat(20)],
    ['web', 'ERP_PRIVATE_STAGING', undefined],
    ['api', 'HOST', '0.0.0.0'],
    ['api', 'MFA_ENFORCEMENT_MODE', 'disabled'],
    ['web', 'ERP_WEB_SESSION_STORE', 'memory'],
    ['web', 'ERP_WEB_API_ORIGIN', 'https://api.example.invalid'],
    ['web', 'ERP_WEB_SYNTHETIC', '1'],
  ])('rejects unexpected %s %s before starting a child', (child, key, value) => {
    const input = profile('BD');
    input[child][key] = value;
    expect(() => countryRuntime('BD', input)).toThrow(
      'Staging profile does not match the installed country image.',
    );
  });
});
