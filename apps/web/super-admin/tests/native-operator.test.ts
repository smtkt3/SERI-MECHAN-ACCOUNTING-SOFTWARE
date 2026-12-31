import { randomUUID } from 'node:crypto';
import { privateOperator } from '@erp/contracts';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connection } from '../app/api/control/connection';

const { signIn, verify, signOut } = vi.hoisted(() => ({
  signIn: vi.fn(),
  verify: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (url: string) => {
    if (url !== 'https://abcdefghijklmnopqrst.supabase.co') throw Error('Incorrect Auth project');
    return {
      auth: {
        signInWithPassword: signIn,
        signOut,
        mfa: {
          listFactors: async () => ({ data: { totp: [{ id: 'synthetic-factor' }] } }),
          challengeAndVerify: verify,
        },
        getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }),
      },
    };
  },
}));

const origin = privateOperator.origin;
const host = new URL(origin).host;
const login = { action: 'login', username: 'super-admin', password: 'test-fixture-only' };
const challenge = { action: 'verify', code: '123456' };
const overview = { action: 'overview' };
const result = { businesses: [], delivery: { mode: 'pending', signIn: privateOperator.signIn } };
const commit = (action: string) => ({
  action: 'commit',
  request: { requestId: randomUUID(), command: { action, id: randomUUID(), version: 1 } },
});
async function request(body: unknown, cookie = '', headers: Record<string, string> = {}) {
  const { POST } = await import('../app/api/control/route');
  return POST(
    new NextRequest(origin + '/api/control', {
      method: 'POST',
      headers: {
        host,
        origin,
        cookie,
        'x-platform-action': '1',
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}
function cookie(response: Response) {
  const value = response.headers.get('set-cookie') ?? '';
  expect(value).toMatch(/^sm_platform_staging=[\w-]+;/);
  expect(value).toContain('Secure');
  expect(value).toContain('HttpOnly');
  expect(value).toContain('SameSite=strict');
  return value.split(';')[0] ?? '';
}
describe('native operator staging', () => {
  const fetchApi = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    for (const key of [
      'PLATFORM_LOCAL_EDITIONS',
      'PLATFORM_SUBSCRIBER_SITE',
      'PLATFORM_SUBSCRIBER_AUTH',
      'PLATFORM_TEST_PROFILE',
      'PLATFORM_TEST_UNTIL',
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'ERP_SUBSCRIPTIONS_HOSTED',
      'ERP_SUBSCRIPTIONS_LOCAL',
      'ERP_SUBSCRIBER_ORIGIN',
      'ERP_SUBSCRIBER_LOCAL_SUPABASE',
      'ERP_SUBSCRIBER_RESEND_KEY',
      'ERP_ACCESS_MAIL',
      'ERP_MAIL_AUTH',
    ])
      vi.stubEnv(key, undefined);
    vi.stubEnv('ERP_PRIVATE_OPERATOR', '1');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ERP_WEB_API_ORIGIN', privateOperator.api);
    vi.stubEnv('SUPABASE_PROJECT_REF', 'abcdefghijklmnopqrst');
    vi.stubEnv('PLATFORM_PUBLIC_KEY', 'sb_publishable_synthetic');
    vi.stubGlobal('fetch', fetchApi);
    const user = { id: randomUUID(), email: privateOperator.email };
    signIn.mockResolvedValue({ data: { user } });
    verify.mockResolvedValue({ data: { user } });
    signOut.mockResolvedValue({});
    fetchApi.mockImplementation(async () => Response.json(result));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it.each([
    ['PLATFORM_TEST_PROFILE', '1'],
    ['SUPABASE_PROJECT_REF', 'puwoukgphqxbwalfsseq'],
    ['ERP_SUBSCRIPTIONS_HOSTED', '1'],
    ['PLATFORM_SUBSCRIBER_SITE', 'https://other.invalid'],
    ['SUPABASE_SERVICE_ROLE_KEY', 'not-allowed'],
  ])('rejects conflicting %s', (key, value) => {
    vi.stubEnv(key, value);
    expect(() => connection()).toThrow('Invalid private operator');
  });
  it('rejects wrong origin, desktop, recovery and invitations without network calls', async () => {
    expect((await request(login, '', { origin: 'http://' + host })).status).toBe(403);
    expect((await request(login, '', { host: 'localhost:4867' })).status).toBe(403);
    expect((await request(commit('invite'))).status).toBe(403);
    expect((await request({ action: 'requestRecovery', login: 'super-admin' })).status).toBe(403);
    expect((await request({ action: 'mailStatus' })).status).toBe(403);
    expect(signIn).not.toHaveBeenCalled();
    expect(fetchApi).not.toHaveBeenCalled();
  });
  it('requires operator authorization before promoting the challenge cookie', async () => {
    fetchApi.mockResolvedValueOnce(new Response(null, { status: 403 }));
    const pre = cookie(await request(login));
    expect((await request(challenge, pre)).status).toBe(403);
    expect((await request(commit('resume'), pre)).status).toBe(401);
    expect(signOut).toHaveBeenCalled();
  });
  it('rotates after MFA, pins the synthetic tenant, and invalidates the process session on restart', async () => {
    const pre = cookie(await request(login));
    expect((await request(commit('resume'), pre)).status).toBe(401);
    const active = cookie(await request(challenge, pre));
    expect(active).not.toBe(pre);
    expect((await request(commit('resume'), pre)).status).toBe(401);
    expect(await (await request(overview, active)).json()).toEqual(result);
    expect((await request(commit('resume'), active)).status).toBe(200);
    expect(fetchApi).toHaveBeenCalledTimes(3);
    for (const [url, options] of fetchApi.mock.calls) {
      expect(url).toBe(privateOperator.api + '/api/v1/subscriptions');
      expect(options).toMatchObject({
        redirect: 'error',
        headers: { 'x-tenant-id': privateOperator.tenant },
      });
    }
    vi.resetModules();
    expect((await request(commit('resume'), active)).status).toBe(401);
  });
});
