import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { handle } from '../gateway.ts';
import { children, containerEnv, site } from '../profile.mjs';
import { MalaysiaStaging } from '../worker.mjs';
import template from '../wrangler.template.json';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const project = 'a'.repeat(20);
const db = 'postgres://erp_app_runtime:test@db.' + project + '.supabase.co:5432/postgres';
const env = {
  STAGING_PROJECT: project,
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  DATABASE_URL: db,
  ERP_SUPABASE_CA_B64: btoa('synthetic certificate for environment checks'),
  MASTER_ENTRY_PROFILE_KEY: 'c'.repeat(64),
  ERP_WEB_SESSION_REDIS_URL: 'rediss://:test@session.example.invalid:6380',
  ERP_WEB_SESSION_ENCRYPTION_KEY: 'A'.repeat(43),
  ACCESS_ISSUER: 'https://test.cloudflareaccess.com',
  ACCESS_AUDIENCE: 'd'.repeat(64),
  RELEASE: 'b'.repeat(64),
};
const image = 'registry.cloudflare.com/unit/seri-my-private-staging@sha256:' + env.RELEASE;
const headers = { origin: site, 'x-erp-action': 'same-origin', 'content-type': 'application/json' };
let assertion;
let keypair;
function token(claims = {}) {
  return new SignJWT({
    iss: env.ACCESS_ISSUER,
    aud: [env.ACCESS_AUDIENCE],
    type: 'app',
    sub: 'tester',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .sign(keypair.privateKey);
}
function request(path, init = {}) {
  return new Request(new URL(path, site), {
    ...init,
    headers: { 'cf-access-jwt-assertion': assertion, ...init.headers },
  });
}
function binding(fn) {
  const fetch = vi.fn(fn ?? (async () => Response.json({ ok: true })));
  const getByName = vi.fn(() => ({ fetch }));
  return { fetch, getByName, opts: { ...env, MALAYSIA: { getByName } } };
}
beforeAll(async () => {
  keypair = await generateKeyPair('RS256');
  const key = await exportJWK(keypair.publicKey);
  assertion = await token();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      expect(String(url)).toBe(env.ACCESS_ISSUER + '/cdn-cgi/access/certs');
      return Response.json({ keys: [{ ...key, kid: 'test' }] });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());

describe('private MY rehearsal', () => {
  it('leaves all publishing disabled and binds only the Malaysia application', () => {
    expect(template).toMatchObject({
      workers_dev: false,
      preview_urls: false,
      routes: [],
      observability: { enabled: false },
    });
    expect(template.durable_objects.bindings).toEqual([
      { name: 'MALAYSIA', class_name: 'MalaysiaStaging' },
    ]);
    expect(template.containers).toHaveLength(1);
    expect(template.containers[0].images.base.image).toContain('@sha256:');
  });
  it.each([
    '/',
    '/sign-in',
    '/reset-password',
    '/client-demo',
    '/workspace',
    '/workspace/tenant-id/co/ticketing/compare',
    '/_next/static/chunks/main-test.js',
    '/_next/static/chunks/app/workspace/%5B%5B...segments%5D%5D/page.js',
    '/api/session',
    '/api/erp/me/companies',
    '/api/erp/travel/ticketing?tenant=test&company=123',
  ])('serves the same-origin route %s for an Access user', async (path) => {
    const { opts, getByName, fetch } = binding();
    const response = await handle(request(path), opts);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(getByName).toHaveBeenCalledWith('my-staging-' + env.RELEASE);
    expect(fetch.mock.calls[0][0].url).toBe(site + path);
  });
  it.each([
    'https://admin.smaccounting.com/',
    'https://bd.smaccounting.com/',
    'https://my.smaccounting.com/',
    'https://admin-staging.smaccounting.com/',
    'https://bd-staging.smaccounting.com/',
    'https://my-staging.smaccounting.com/',
    'https://seritrip.com/',
    'https://admin.seritrip.com/',
    'https://bd.seritrip.com/',
    'https://my.seritrip.com/',
    'http://my-staging.seritrip.com/',
    'https://my-staging.seritrip.com:3001/',
    '/api/v1/subscriptions',
    '/api/v1/health/ready',
    '/api/subscriber',
    '/api/sabre/ens/private',
    '/api/erp/%2f%2flocalhost',
    '/api/erp//api/v1',
    '/admin',
    '/_next/image?url=private',
  ])('refuses %s before starting compute', async (path) => {
    const { opts, getByName } = binding();
    expect((await handle(request(path), opts)).status).toBe(404);
    expect(getByName).not.toHaveBeenCalled();
  });
  it('requires a verified application token with audience, issuer, lifetime and subject', async () => {
    const { opts, getByName } = binding();
    const bad = [
      null,
      assertion.slice(0, -8) + 'invalid',
      await token({ type: 'org' }),
      await token({ sub: '' }),
      await token({ iss: 'https://other.cloudflareaccess.com' }),
      await token({ aud: ['other'] }),
      await token({ exp: 1 }),
    ];
    for (const value of bad) {
      const req = value
        ? request('/', { headers: { 'cf-access-jwt-assertion': value } })
        : new Request(site);
      expect((await handle(req, opts)).status).toBe(403);
    }
    expect((await handle(request('/'), { ...opts, ACCESS_AUDIENCE: undefined })).status).toBe(403);
    expect(getByName).not.toHaveBeenCalled();
  });
  it('keeps real same-origin mutation fields and removes edge cookies, identity and proxy hints', async () => {
    const { opts, fetch } = binding();
    const req = request('/api/session', {
      method: 'POST',
      body: '{}',
      headers: {
        ...headers,
        'x-workspace-session': 'sample',
        'x-forwarded-host': 'other',
        'x-forwarded-for': 'test',
        'cf-access-authenticated-user-email': 'private',
        cookie: 'CF_Authorization=private; __Host-erp-workspace=test_handle; auth=private',
      },
    });
    expect((await handle(req, opts)).status).toBe(200);
    const forwarded = fetch.mock.calls[0][0];
    expect(await forwarded.text()).toBe('{}');
    expect(forwarded.method).toBe('POST');
    expect(forwarded.headers.get('x-forwarded-host')).toBe(new URL(site).host);
    expect(forwarded.headers.get('x-workspace-session')).toBe('sample');
    expect(forwarded.headers.get('cookie')).toBe('__Host-erp-workspace=test_handle');
    for (const key of [
      'cf-access-jwt-assertion',
      'cf-access-authenticated-user-email',
      'x-forwarded-for',
    ]) {
      expect(forwarded.headers.has(key)).toBe(false);
    }
  });
  it.each([
    { origin: 'https://other.test' },
    { 'sec-fetch-site': 'same-site' },
    { 'x-erp-action': '' },
    { authorization: 'Bearer x' },
  ])('denies untrusted writes %j', async (extra) => {
    const { opts, getByName } = binding();
    expect(
      (
        await handle(
          request('/api/erp/accounts', { method: 'PATCH', headers: { ...headers, ...extra } }),
          opts,
        )
      ).status,
    ).toBe(404);
    expect(getByName).not.toHaveBeenCalled();
  });
  it('does not follow unexpected redirects or retry a failed write', async () => {
    const first = binding(async () => Response.redirect('http://container:3001/api/v1'));
    expect((await handle(request('/'), first.opts)).status).toBe(502);
    const second = binding(async () => {
      throw new Error('private origin error');
    });
    const res = await handle(request('/api/erp/accounts', { method: 'PUT', headers }), second.opts);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('');
    expect(second.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('private container', () => {
  it('splits process variables and excludes operator, test and migrator configuration', () => {
    const raw = {
      ...env,
      ERP_COMPANY_EDITION: 'BD',
      ERP_SUBSCRIPTIONS_HOSTED: '1',
      DIRECT_DATABASE_URL: 'bad',
      PLATFORM_TEST_UNTIL: 'bad',
      ERP_SUBSCRIBER_RELAY: '1',
      SUPABASE_SERVICE_ROLE_KEY: 'bad',
      TRUST_PROXY: 'true',
    };
    const { api, web } = children(raw);
    expect(api).toMatchObject({
      ERP_COMPANY_EDITION: 'MY',
      NODE_ENV: 'staging',
      HOST: '127.0.0.1',
      PORT: '3001',
      MFA_ENFORCEMENT_MODE: 'enforced',
      TRUST_PROXY: 'false',
      SWAGGER_ENABLED: 'false',
      DATABASE_URL: db,
    });
    expect(web).toMatchObject({
      ERP_WEB_ORIGIN: site,
      ERP_WEB_API_ORIGIN: 'http://127.0.0.1:3001',
      ERP_WEB_SESSION_STORE: 'redis',
    });
    expect(web).not.toHaveProperty('DATABASE_URL');
    expect(api).not.toHaveProperty('ERP_WEB_SESSION_ENCRYPTION_KEY');
    for (const key of [
      'ERP_SUBSCRIPTIONS_HOSTED',
      'DIRECT_DATABASE_URL',
      'PLATFORM_TEST_UNTIL',
      'ERP_SUBSCRIBER_RELAY',
      'SUPABASE_SERVICE_ROLE_KEY',
    ]) {
      expect(containerEnv(raw)).not.toHaveProperty(key);
    }
  });
  it.each([
    { STAGING_PROJECT: 'z'.repeat(20) },
    { DATABASE_URL: 'invalid' },
    { DATABASE_URL: db + '?sslmode=disable' },
    { DATABASE_URL: db.replace('5432', '6543') },
    { DATABASE_URL: db.replace('erp_app_runtime', 'postgres') },
    { ERP_WEB_SESSION_REDIS_URL: 'redis://:x@test.invalid' },
    { ERP_WEB_SESSION_ENCRYPTION_KEY: '' },
    { ERP_SUPABASE_CA_B64: '' },
    {
      STAGING_PROJECT: 'puwoukgphqxbwalfsseq',
      DATABASE_URL: db.replace(project, 'puwoukgphqxbwalfsseq'),
    },
  ])('rejects an incomplete or unsafe runtime', (values) => {
    expect(() => children({ ...env, ...values })).toThrow('Invalid staging configuration.');
  });
  it('shares one boot, checks readiness and forwards to the web port only', async () => {
    const forwarded = [];
    const port = {
      fetch: vi.fn(async (req) => {
        if (typeof req === 'string') return new Response('ready');
        forwarded.push(req);
        return new Response('ok');
      }),
    };
    const container = {
      running: false,
      images: { base: image },
      start: vi.fn(() => {
        container.running = true;
      }),
      setInactivityTimeout: vi.fn(),
      getTcpPort: vi.fn(() => port),
    };
    const app = new MalaysiaStaging({ container }, env);
    const { opts } = binding((req) => app.fetch(req));
    const responses = await Promise.all([
      handle(request('/sign-in'), opts),
      handle(request('/api/session', { method: 'POST', headers, body: '{}' }), opts),
    ]);
    expect(responses.map((res) => res.status)).toEqual([200, 200]);
    expect(container.start).toHaveBeenCalledTimes(1);
    expect(port.fetch).toHaveBeenCalledTimes(3);
    expect(container.getTcpPort.mock.calls.every(([port]) => port === 3000)).toBe(true);
    expect(forwarded.map((req) => req.url).sort()).toEqual([
      'http://container/api/session',
      'http://container/sign-in',
    ]);
    expect(await forwarded.find((req) => req.method === 'POST').text()).toBe('{}');
    const broken = new MalaysiaStaging({ container }, { ...env, RELEASE: 'fake' });
    expect((await broken.fetch(request('/'))).status).toBe(503);
  });
});

describe('native owner-only staging', () => {
  const tenant = '019b4a00-0faa-7000-8000-000000000001';
  const company = '019b4a00-0faa-7000-8000-000000000002';
  const bd = {
    ...env,
    NATIVE_SITE: 'BD',
    ERP_PRIVATE_TENANT_ID: tenant,
    ERP_PRIVATE_COMPANY_ID: company,
  };
  it('binds country, scope and private origin together and excludes operator secrets', () => {
    const { api, web } = children(bd);
    for (const child of [api, web])
      expect(child).toMatchObject({
        ERP_PRIVATE_STAGING: 'BD',
        ERP_PRIVATE_TENANT_ID: tenant,
        ERP_PRIVATE_COMPANY_ID: company,
        SUPABASE_PROJECT_REF: project,
        TZ: 'Asia/Dhaka',
      });
    expect(api.ERP_COMPANY_EDITION).toBe('BD');
    expect(api.CORS_ALLOWED_ORIGINS).toBe('https://bd-private.seritrip.com');
    expect(web.ERP_WEB_ORIGIN).toBe(api.CORS_ALLOWED_ORIGINS);
    expect(children({ ...bd, NATIVE_SITE: 'MY' }).web.ERP_WEB_ORIGIN).toBe(
      'https://my-private.seritrip.com',
    );
    expect(children({ ...bd, NATIVE_SITE: 'MY' }).api).not.toHaveProperty('ERP_PRIVATE_COMPANY_ID');
    for (const change of [
      { ERP_PRIVATE_TENANT_ID: company },
      { ERP_PRIVATE_COMPANY_ID: undefined },
      { NATIVE_SITE: 'ADMIN' },
      { NATIVE_SITE: 'X' },
    ])
      expect(() => children({ ...bd, ...change })).toThrow();
  });
  it.each(['MY', 'BD', 'ADMIN'])('isolates %s before compute', async (kind) => {
    const { opts, fetch, getByName } = binding();
    const ctx = { ...opts, NATIVE_SITE: kind, PRIVATE_APP: { getByName } };
    const origin = 'https://' + kind.toLowerCase() + '-private.seritrip.com';
    const send = (path, tokenValue = assertion, init = {}) =>
      handle(
        new Request(origin + path, {
          ...init,
          headers: { 'cf-access-jwt-assertion': tokenValue, ...init.headers },
        }),
        ctx,
      );
    expect((await handle(request('/'), ctx)).status).toBe(404);
    expect((await send('/', await token({ aud: ['1'.repeat(64)] }))).status).toBe(403);
    expect((await send(kind === 'ADMIN' ? '/api/session' : '/api/control')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    expect((await send('/')).status).toBe(200);
    expect(getByName).toHaveBeenCalledWith('private-' + kind + '-' + env.RELEASE);
    if (kind === 'ADMIN') {
      const post = { method: 'POST', headers: { origin, 'content-type': 'application/json' } };
      expect((await send('/api/control', assertion, post)).status).toBe(404);
      post.headers['x-platform-action'] = '1';
      post.headers.cookie =
        'sm_platform_staging=operator; __Host-erp-workspace=user; CF_Authorization=secret';
      expect((await send('/api/control', assertion, post)).status).toBe(200);
      expect(fetch.mock.calls[1][0].headers.get('cookie')).toBe('sm_platform_staging=operator');
    }
  });
});
