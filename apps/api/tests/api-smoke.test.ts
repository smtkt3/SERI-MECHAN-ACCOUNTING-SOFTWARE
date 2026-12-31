import 'reflect-metadata';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CORRELATION_ID_HEADER,
  MonetaryAmountStringSchema,
  PROBLEM_MEDIA_TYPE,
  ProblemDetailsSchema,
  type ReadinessResponse,
} from '@erp/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApiApplication } from '../src/app.factory';
import { DomainRuleViolationError } from '../src/common/errors/domain.exception';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { evaluateSystemReadiness } from '../src/modules/health/domain/health-policy';

describe('@erp/api Core Pipes & Domain Policies (MED-09)', () => {
  it('validates payloads cleanly via ZodValidationPipe and throws structured 422 DomainRuleViolationError on failure', () => {
    const schema = z.object({
      amount: MonetaryAmountStringSchema,
      currency: z.string().length(3),
    });
    const pipe = new ZodValidationPipe(schema);

    expect(pipe.transform({ amount: '1250.50', currency: 'MYR' })).toEqual({
      amount: '1250.50',
      currency: 'MYR',
    });

    let caught: unknown;
    try {
      pipe.transform({ amount: 1250.5, currency: 'MY' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DomainRuleViolationError);
    const domainError = caught as DomainRuleViolationError;
    expect(domainError.statusCode).toBe(422);
    expect(domainError.code).toBe('VALIDATION_ERROR');
    const fieldErrors = domainError.fieldErrors ?? [];
    expect(fieldErrors.length).toBeGreaterThanOrEqual(2);
    expect(fieldErrors.map((e) => e.field)).toContain('amount');
  });

  it('evaluates system readiness strictly: ready ONLY when every required dependency is strictly "up"', () => {
    const baseChecks: ReadinessResponse['checks'] = {
      database: { status: 'up', required: true },
      redis: { status: 'unconfigured', required: false },
      supabaseAuth: { status: 'configured', required: false },
      supabaseStorage: { status: 'configured', required: false },
      telemetry: { status: 'disabled', required: false },
    };

    expect(evaluateSystemReadiness(baseChecks)).toBe('ready');
    expect(
      evaluateSystemReadiness({
        ...baseChecks,
        database: { status: 'down', required: true },
      }),
    ).toBe('not_ready');
    expect(
      evaluateSystemReadiness({
        ...baseChecks,
        database: { status: 'configured', required: true },
      }),
    ).toBe('not_ready');
    expect(
      evaluateSystemReadiness({
        ...baseChecks,
        redis: { status: 'down', required: false },
      }),
    ).toBe('ready');
  });
});

describe('@erp/api Phase 01B Development/Test Smoke & Security Contracts (Fastify 5)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createApiApplication({
      envOverrides: {
        NODE_ENV: 'test',
        PORT: '3099',
        SWAGGER_ENABLED: 'true',
        CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
      },
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('uses Fastify as the active HTTP adapter', () => {
    expect(app.getHttpAdapter().getType()).toBe('fastify');
  });

  it('serves GET /api/v1/health/live with strict global CSP (no unsafe-inline) and unified correlation ID (HIGH-04, MED-05)', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: {
        [CORRELATION_ID_HEADER]: 'smoke-corr-001',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers[CORRELATION_ID_HEADER]).toBe('smoke-corr-001');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');

    const csp = response.headers['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toContain("'unsafe-inline'");

    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.httpAdapter).toBe('fastify');
    expect(body.service).toBe('travel-accounting-erp-api');

    // Malformed correlation ID is replaced cleanly by a single generated UUID
    const regenerated = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: {
        [CORRELATION_ID_HEADER]: 'invalid\r\nheader',
      },
    });
    expect(String(regenerated.headers[CORRELATION_ID_HEADER])).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('honestly returns 503 not_ready on GET /api/v1/health/ready when DATABASE_URL is unconfigured', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/ready',
    });

    expect(response.statusCode).toBe(503);
    const body = response.json();
    expect(body.status).toBe('not_ready');
    expect(body.checks.database.status).toBe('unconfigured');
    expect(body.checks.database.required).toBe(true);
    expect(body.checks.redis.status).toBe('unconfigured');
    expect(body.checks.supabaseAuth.status).toBe('unconfigured');
    expect(body.checks.telemetry.status).toBe('disabled');
  });

  it('exposes OpenAPI 3 JSON at /api/docs-json and scopes Swagger CSP strictly to /api/docs (HIGH-04)', async () => {
    const jsonResp = await app.inject({
      method: 'GET',
      url: '/api/docs-json',
    });
    expect(jsonResp.statusCode).toBe(200);
    const spec = jsonResp.json();
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe('Enterprise Travel Accounting ERP API');
    expect(spec.paths['/api/v1/health/live']).toBeDefined();
    expect(spec.paths['/api/v1/health/ready']).toBeDefined();

    // /api/docs-json itself retains strict CSP without unsafe-inline
    expect(jsonResp.headers['content-security-policy'] ?? '').not.toContain("'unsafe-inline'");

    const docsUiResp = await app.inject({
      method: 'GET',
      url: '/api/docs',
    });
    expect([200, 302]).toContain(docsUiResp.statusCode);
    expect(docsUiResp.headers['content-security-policy'] ?? '').toContain("'unsafe-inline'");
  });

  it('returns RFC 9457 Problem Details for unknown routes', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/non-existent-route?search=private-fixture-value',
      headers: {
        [CORRELATION_ID_HEADER]: 'smoke-404-corr',
      },
    });

    expect(response.statusCode).toBe(404);
    expect(String(response.headers['content-type'])).toContain(PROBLEM_MEDIA_TYPE);
    expect(response.headers[CORRELATION_ID_HEADER]).toBe('smoke-404-corr');

    const body = response.json();
    const parsed = ProblemDetailsSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(body.status).toBe(404);
    expect(body.instance).toBe('/unmatched');
    expect(response.body).not.toContain('private-fixture-value');
    expect(body.correlationId).toBe('smoke-404-corr');
  });

  it('enforces explicit CORS allowlist and rejects unapproved origins', async () => {
    const allowed = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: { origin: 'http://localhost:3000' },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: { origin: 'https://evil.untrusted.example' },
    });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('@erp/api Phase 01B Hardened Production Defaults (HIGH-04, MED-01, MED-03)', () => {
  let prodApp: NestFastifyApplication;

  beforeAll(async () => {
    prodApp = await createApiApplication({
      envOverrides: {
        NODE_ENV: 'production',
        PORT: '3098',
        // Local unreachable port: fast local ECONNREFUSED, zero external network access
        DATABASE_URL: 'postgresql://erp_app:localpw@127.0.0.1:59999/travel_erp_prod_test',
        DATABASE_CONNECT_TIMEOUT_MS: '500',
        DATABASE_HEALTH_TIMEOUT_MS: '500',
        SUPABASE_URL: 'https://example-project.supabase.co',
        SUPABASE_AUTH_ISSUER: 'https://example-project.supabase.co/auth/v1',
        CORS_ALLOWED_ORIGINS: 'https://erp.serimechan.com',
        TRUST_PROXY: '1',
        RATE_LIMIT_MAX: '2',
        RATE_LIMIT_WINDOW_MS: '60000',
      },
    });
    await prodApp.init();
    await prodApp.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await prodApp.close();
  });

  it('disables Swagger UI and OpenAPI JSON by default in production (HIGH-04)', async () => {
    const docsResp = await prodApp.inject({ method: 'GET', url: '/api/docs' });
    const jsonResp = await prodApp.inject({ method: 'GET', url: '/api/docs-json' });

    expect(docsResp.statusCode).toBe(404);
    expect(jsonResp.statusCode).toBe(404);
  });

  it('sanitizes unreachable database errors and reports Supabase Auth/Storage honestly as "configured" (MED-01)', async () => {
    const response = await prodApp.inject({
      method: 'GET',
      url: '/api/v1/health/ready',
    });

    expect(response.statusCode).toBe(503);
    const body = response.json();
    expect(body.status).toBe('not_ready');
    expect(body.checks.database.status).toBe('down');
    expect(body.checks.database.detail).toBe('PostgreSQL connectivity check failed.');
    expect(body.checks.database.detail).not.toContain('127.0.0.1');
    expect(body.checks.database.detail).not.toContain('59999');
    expect(body.checks.supabaseAuth.status).toBe('configured');
    expect(body.checks.supabaseStorage.status).toBe('configured');
  });

  it('limits reads by registered family without consuming the command budget', async () => {
    const send = async (method: 'GET' | 'POST', url: string) =>
      (await prodApp.inject({ method, url, remoteAddress: '192.0.2.41' })).statusCode;
    expect(await send('GET', '/api/v1/me')).toBe(401);
    expect(await send('GET', '/api/v1/me/companies')).toBe(401);
    expect(await send('GET', '/api/v1/me?different=1')).toBe(429);
    expect(await send('GET', '/api/v1/accounting/journal-workflows')).toBe(401);
    const post = '/api/v1/accounting/journal-workflows/direct';
    expect(await send('POST', post)).toBe(401);
    expect(await send('POST', post)).toBe(401);
    expect(await send('POST', post)).toBe(429);
  });

  it('exempts /api/v1/health/live from rate limits while enforcing rate limits on other routes (MED-03)', async () => {
    // 5 consecutive liveness checks succeed even with RATE_LIMIT_MAX=2
    for (let i = 0; i < 5; i += 1) {
      const liveResp = await prodApp.inject({
        method: 'GET',
        url: '/api/v1/health/live',
      });
      expect(liveResp.statusCode).toBe(200);
      expect(liveResp.headers['content-security-policy'] ?? '').not.toContain("'unsafe-inline'");
    }

    // Registered non-liveness routes (such as /health/ready) remain protected by rate limiting
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const resp = await prodApp.inject({
        method: 'GET',
        url: '/api/v1/health/ready',
      });
      statuses.push(resp.statusCode);
    }
    expect(statuses).toContain(429);
  });
});
