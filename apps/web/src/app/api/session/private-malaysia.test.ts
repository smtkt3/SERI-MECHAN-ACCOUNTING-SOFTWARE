import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentSession } from '@/shared/server/session';
import { POST } from './route';

const cookies = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: cookies.get(name) }),
    set: (name: string, value: string) => cookies.set(name, value),
  }),
  headers: async () => new Headers(),
}));

const site = 'https://my-private.seritrip.com';
const auth = 'https://auth.example.invalid';
const email = 'owner@example.invalid';
const factorId = '019b4a00-0faa-7000-8000-000000000123';

// Run the normal Supabase SDK and session handlers against an in-process
// synthetic provider. No deployment, real Auth identity or mail is involved.
function setup(origin: string) {
  vi.stubEnv('ERP_WEB_ORIGIN', origin);
  vi.stubEnv('ERP_WEB_AUTH_ORIGIN', auth);
  vi.stubEnv('ERP_WEB_API_ORIGIN', 'http://127.0.0.1:3001');
  vi.stubEnv('ERP_WEB_AUTH_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('ERP_WEB_SYNTHETIC', '0');
  vi.stubEnv('ERP_WEB_SESSION_STORE', 'memory');
  vi.stubEnv('ERP_WEB_SESSION_REDIS_URL', undefined);
  vi.stubEnv('ERP_WEB_SESSION_ENCRYPTION_KEY', undefined);
  vi.stubEnv('ERP_ACCESS_MAIL', undefined);
  const user = { id: '019b4a00-0faa-7000-8000-000000000111', email, factors: [] };
  const grant = (level: string) =>
    Response.json({
      user,
      access_token: level,
      refresh_token: 'test',
      token_type: 'bearer',
      expires_in: 3600,
    });
  const send = vi.fn<typeof fetch>(async (url, init) => {
    const target = new Request(url, init);
    if (new URL(target.url).origin !== auth) throw new Error('Unexpected test provider');
    const path = new URL(target.url).pathname;
    if (path === '/auth/v1/token') return grant('test-aal1');
    if (path === '/auth/v1/user') return Response.json(user);
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 });
    if (target.headers.get('authorization') !== 'Bearer test-aal1')
      return Response.json({ message: 'Session missing' }, { status: 401 });
    if (path === '/auth/v1/factors')
      return Response.json({
        id: factorId,
        type: 'totp',
        totp: { secret: 'fixture', qr_code: 'fixture' },
      });
    if (path === '/auth/v1/factors/' + factorId + '/challenge')
      return Response.json({ id: 'challenge' });
    if (path === '/auth/v1/factors/' + factorId + '/verify') return grant('test-aal2');
    throw new Error('Unexpected authentication request');
  });
  vi.stubGlobal('fetch', send);
  return async (body: object, generation = '') => {
    const response = await POST(
      new Request(origin + '/api/session', {
        method: 'POST',
        headers: {
          origin,
          'x-erp-action': 'same-origin',
          'content-type': 'application/json',
          'x-workspace-session': generation,
        },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  };
}

afterEach(() => {
  cookies.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('Private MY workspace authentication', () => {
  it('can list, enroll and verify a factor before any accounting API access', async () => {
    const post = setup(site);
    const result = await post({ action: 'signin', email, password: 'fixture' });
    expect(result).toEqual({ generation: expect.any(String), requireMfa: true });
    const generation = String(result.generation);
    expect((await currentSession())?.token).toBe('test-aal1');
    expect(await post({ action: 'factors' }, generation)).toEqual({ factors: [] });
    expect(await post({ action: 'enrol' }, generation)).toMatchObject({ factorId });
    expect(await post({ action: 'verify', factorId, code: '123456' }, generation)).toEqual({
      verified: true,
    });
    expect((await currentSession())?.token).toBe('test-aal2');
    await post({ action: 'logout' }, generation);
    expect(await currentSession()).toBeNull();
  });
  it.each(['https://127.0.0.1:4866', 'https://my-staging.seritrip.com'])(
    'keeps the existing sign-in response on %s',
    async (origin) => {
      const post = setup(origin);
      const result = await post({ action: 'signin', email, password: 'fixture' });
      expect(result).toEqual({ generation: expect.any(String) });
      await post({ action: 'logout' }, String(result.generation));
    },
  );
});
