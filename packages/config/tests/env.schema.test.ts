import { describe, expect, it } from 'vitest';
import { parseEnv, redactConnectionUrl } from '../src/index';

describe('@erp/config environment validation', () => {
  it('parses minimal development defaults without requiring a remote database', () => {
    const config = parseEnv({
      NODE_ENV: 'development',
      CORS_ALLOWED_ORIGINS: 'http://localhost:3000, https://staging.example.com',
    });

    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3001);
    expect(config.APP_TIMEZONE).toBe('Asia/Kuala_Lumpur');
    expect(config.DEFAULT_BASE_CURRENCY).toBe('MYR');
    expect(config.DATABASE_URL).toBeUndefined();
    expect(config.SWAGGER_ENABLED).toBe(true);
    expect(config.TRUST_PROXY).toBe(false);
    expect(config.WORKER_MODE).toBe('standby');
    expect(config.DATABASE_STATEMENT_TIMEOUT_MS).toBe(15_000);
    expect(config.DATABASE_QUERY_TIMEOUT_MS).toBe(20_000);
    expect(config.DATABASE_HEALTH_TIMEOUT_MS).toBe(3_000);
    expect(config.CORS_ALLOWED_ORIGINS).toEqual([
      'http://localhost:3000',
      'https://staging.example.com',
    ]);
  });

  it('defaults SWAGGER_ENABLED to false in staging and production (HIGH-04)', () => {
    const baseProdEnv = {
      DATABASE_URL: 'postgresql://user:pass@db.example.com:6543/postgres?sslmode=verify-full',
      SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_AUTH_ISSUER: 'https://project.supabase.co/auth/v1',
      CORS_ALLOWED_ORIGINS: 'https://erp.serimechan.com',
    };

    expect(parseEnv({ ...baseProdEnv, NODE_ENV: 'production' }).SWAGGER_ENABLED).toBe(false);
    expect(parseEnv({ ...baseProdEnv, NODE_ENV: 'staging' }).SWAGGER_ENABLED).toBe(false);
    expect(
      parseEnv({ ...baseProdEnv, NODE_ENV: 'production', SWAGGER_ENABLED: 'true' }).SWAGGER_ENABLED,
    ).toBe(true);
  });

  it('rejects unrestricted TRUST_PROXY=true and accepts bounded proxy settings (MED-03)', () => {
    expect(() => parseEnv({ NODE_ENV: 'development', TRUST_PROXY: 'true' })).toThrow(
      /Unrestricted TRUST_PROXY=true is prohibited/,
    );
    expect(() => parseEnv({ NODE_ENV: 'development', TRUST_PROXY: true })).toThrow(
      /Unrestricted TRUST_PROXY=true is prohibited/,
    );

    expect(parseEnv({ NODE_ENV: 'development', TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ NODE_ENV: 'development', TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseEnv({ NODE_ENV: 'development', TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe(
      'loopback',
    );
    expect(
      parseEnv({ NODE_ENV: 'development', TRUST_PROXY: '127.0.0.1, 10.0.0.0/8' }).TRUST_PROXY,
    ).toEqual(['127.0.0.1', '10.0.0.0/8']);
  });

  it('rejects missing mandatory database and Supabase settings in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
      }),
    ).toThrow(/DATABASE_URL is mandatory/);
  });

  it('rejects disabled TLS verification for non-local databases in ALL environments (MED-02)', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/postgres?sslmode=no-verify',
      }),
    ).toThrow(/must not disable TLS certificate verification/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        DIRECT_DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/postgres?sslmode=disable',
      }),
    ).toThrow(/must not disable TLS certificate verification/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:6543/postgres?sslmode=no-verify',
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_AUTH_ISSUER: 'https://project.supabase.co/auth/v1',
        CORS_ALLOWED_ORIGINS: 'https://erp.serimechan.com',
      }),
    ).toThrow(/must not disable TLS certificate verification/);

    // Explicit local hosts remain permitted for disposable local dev/test PostgreSQL
    expect(
      parseEnv({
        NODE_ENV: 'development',
        DATABASE_URL:
          'postgresql://postgres:postgres@127.0.0.1:5432/travel_erp_dev?sslmode=disable',
      }).DATABASE_URL,
    ).toContain('127.0.0.1');
  });

  it('rejects Supavisor Transaction Pooler port 6543 on DIRECT_DATABASE_URL (MED-02)', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        DIRECT_DATABASE_URL:
          'postgresql://erp_migrator.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres',
      }),
    ).toThrow(/DIRECT_DATABASE_URL must not target the Supabase Supavisor Transaction Pooler/);
  });

  it('restricts SHADOW_DATABASE_URL strictly to disposable local hosts (Phase 02 Section 24)', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        SHADOW_DATABASE_URL:
          'postgresql://erp_migrator:pw@db.exampleproj.supabase.co:5432/postgres',
      }),
    ).toThrow(/SHADOW_DATABASE_URL must target a disposable local PostgreSQL host only/);

    expect(
      parseEnv({
        NODE_ENV: 'development',
        SHADOW_DATABASE_URL: 'postgresql://erp_migrator:pw@127.0.0.1:15432/travel_erp_shadow',
      }).SHADOW_DATABASE_URL,
    ).toContain('travel_erp_shadow');
  });

  it('rejects wildcard CORS origin in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:6543/postgres?sslmode=verify-full',
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_AUTH_ISSUER: 'https://project.supabase.co/auth/v1',
        CORS_ALLOWED_ORIGINS: '*',
      }),
    ).toThrow(/Wildcard "\*" CORS origin is prohibited/);
  });

  it('rejects relaxed MFA enforcement or non-HTTPS JWKS URL in staging and production (Phase 03)', () => {
    const baseProdEnv = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:6543/postgres?sslmode=verify-full',
      SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_AUTH_ISSUER: 'https://project.supabase.co/auth/v1',
      CORS_ALLOWED_ORIGINS: 'https://erp.serimechan.com',
    };

    expect(() => parseEnv({ ...baseProdEnv, MFA_ENFORCEMENT_MODE: 'advisory' })).toThrow(
      /MFA_ENFORCEMENT_MODE must remain "enforced"/,
    );

    expect(() =>
      parseEnv({ ...baseProdEnv, SUPABASE_AUTH_JWKS_URL: 'http://127.0.0.1:9999/jwks.json' }),
    ).toThrow(/SUPABASE_AUTH_JWKS_URL must use HTTPS/);

    const validProd = parseEnv(baseProdEnv);
    expect(validProd.MFA_ENFORCEMENT_MODE).toBe('enforced');
    expect(validProd.INVITATION_DELIVERY_MODE).toBe('supabase_admin');
    expect(validProd.SUPABASE_AUTH_JWKS_TIMEOUT_MS).toBe(5_000);

    // Phase 03A Section 6: local_capture test fixture is strictly prohibited in staging/production
    expect(() => parseEnv({ ...baseProdEnv, INVITATION_DELIVERY_MODE: 'local_capture' })).toThrow(
      /INVITATION_DELIVERY_MODE="local_capture" test fixture is prohibited/,
    );

    // Explicit project-ref mismatch against SUPABASE_URL fails fast (Section 11)
    expect(() =>
      parseEnv({
        ...baseProdEnv,
        SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst',
        SUPABASE_URL: 'https://zzzzzzzzzzzzzzzzzzzz.supabase.co',
      }),
    ).toThrow(/SUPABASE_URL host must match declared SUPABASE_PROJECT_REF/);
  });

  it('validates WORKER_MODE strictly', () => {
    expect(parseEnv({ NODE_ENV: 'test', WORKER_MODE: 'standby' }).WORKER_MODE).toBe('standby');
    expect(parseEnv({ NODE_ENV: 'test', WORKER_MODE: 'active' }).WORKER_MODE).toBe('active');
    expect(parseEnv({ NODE_ENV: 'test', WORKER_MODE: 'smoke' }).WORKER_MODE).toBe('smoke');
    expect(() => parseEnv({ NODE_ENV: 'test', WORKER_MODE: 'invalid' })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('redacts credentials from connection URLs safely', () => {
    const redacted = redactConnectionUrl(
      'postgresql://erp_app:superSecretPassword@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres',
    );
    expect(redacted).not.toContain('superSecretPassword');
    expect(redacted).not.toContain('erp_app');
    expect(redacted).toContain('aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres');
  });
});
