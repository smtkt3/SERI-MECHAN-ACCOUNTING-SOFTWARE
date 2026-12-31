import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const mock = vi.hoisted(() => ({
  sign: vi.fn(),
  verify: vi.fn(),
  update: vi.fn(),
  enroll: vi.fn(),
  remove: vi.fn(),
  logout: vi.fn(),
  session: vi.fn(),
  factors: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: mock.sign,
      signOut: mock.logout,
      updateUser: mock.update,
      getSession: mock.session,
      mfa: {
        challengeAndVerify: mock.verify,
        enroll: mock.enroll,
        unenroll: mock.remove,
        listFactors: mock.factors,
      },
    },
  }),
}));
async function client() {
  const { POST } = await import('../app/api/control/route');
  let cookie = '';
  return async (body: unknown) => {
    const host = '127.0.0.1:4867';
    const response = await POST(
      new NextRequest('http://' + host + '/api/control', {
        method: 'POST',
        headers: {
          host,
          origin: 'http://' + host,
          cookie,
          'content-type': 'application/json',
          'x-platform-action': '1',
        },
        body: JSON.stringify(body),
      }),
    );
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return response;
  };
}

const email = 'super-admin@platform.serimechan.localhost';
const user = { id: randomUUID(), email };
const session = { access_token: randomUUID() };
const panel = {
  role: 'Owner',
  idleMinutes: 5,
  name: 'Test',
  checkedAt: new Date().toISOString(),
  team: [],
  records: [],
  clients: [],
  history: [],
  tickets: [],
  methods: [],
  more: false,
};
const verify = { action: 'verify', code: '000000' };
const login = { action: 'login', username: 'super-admin', password: randomUUID() };
const status = { action: 'securityStatus' };
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('PLATFORM_SUBSCRIBER_SITE', 'http://127.0.0.1:54877');
  vi.stubEnv('PLATFORM_SUBSCRIBER_AUTH', 'https://puwoukgphqxbwalfsseq.supabase.co');
  vi.stubEnv('PLATFORM_PUBLIC_KEY', 'synthetic');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => Response.json(panel)),
  );
  mock.sign.mockResolvedValue({ data: { user, session } });
  mock.logout.mockResolvedValue({ error: null });
  mock.verify.mockResolvedValue({ data: { user } });
  mock.session.mockResolvedValue({ data: { session } });
  mock.factors.mockResolvedValue({ data: { totp: [{ id: 'old' }] } });
  mock.update.mockResolvedValue({ error: null });
  mock.enroll.mockResolvedValue({ data: { id: 'new', totp: { qr_code: 'sample' } } });
  mock.remove.mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
async function signed() {
  const post = await client();
  expect((await post(login)).status).toBe(200);
  expect((await post(verify)).status).toBe(200);
  return post;
}
it('limits the local support inbox to verified operators and refuses caller-supplied roles or destinations', async () => {
  const input = { action: 'countrySupport', country: 'BD', command: { mode: 'list' } };
  const unverified = await client();
  expect((await unverified(input)).status).toBe(401);
  expect((await unverified(login)).status).toBe(200);
  expect((await unverified(input)).status).toBe(401);
  const post = await signed();
  expect(await (await post(input)).json()).toEqual({ connected: false });
  expect(await (await post({ ...input, country: 'MY' })).json()).toEqual({ connected: false });
  expect((await post({ ...input, role: 'Owner' })).status).toBe(400);
  expect((await post({ ...input, country: 'other' })).status).toBe(400);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...panel, role: 'Auditor' }));
  expect((await post(input)).status).toBe(403);
});
it('revokes another local session with opaque handles and enforces inactivity', async () => {
  const one = await signed();
  const two = await signed();
  const sessions = (await (await one(status)).json()) as {
    active: { current: boolean; id: string }[];
  };
  expect(sessions.active).toHaveLength(2);
  expect(JSON.stringify(sessions)).not.toContain(session.access_token);
  const id = sessions.active.find((x) => !x.current)?.id;
  expect((await one({ action: 'closeSession', id })).status).toBe(200);
  expect((await two(status)).status).toBe(401);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 241000);
  expect((await one({ action: 'sessionStatus' })).status).toBe(200);
  vi.setSystemTime(Date.now() + 60000);
  expect((await one(status)).status).toBe(401);
});
it('denies monitoring before MFA and never extends idle time from passive monitoring', async () => {
  const post = await client();
  const request = { action: 'monitor', passive: true };
  expect((await post(request)).status).toBe(401);
  expect((await post(login)).status).toBe(200);
  expect((await post(request)).status).toBe(401);
  expect((await post(verify)).status).toBe(401);
  expect((await post(login)).status).toBe(200);
  expect((await post(verify)).status).toBe(200);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 241000);
  expect((await post(request)).status).toBe(200);
  vi.setSystemTime(Date.now() + 60000);
  expect((await post(request)).status).toBe(401);
});
it('requires fresh MFA and the correct current password and closes sessions', async () => {
  const post = await signed();
  const change = {
    action: 'changePassword',
    current: randomUUID(),
    password: randomUUID(),
    code: '000001',
  };
  mock.verify.mockResolvedValueOnce({ error: true });
  expect((await post(change)).status).toBe(400);
  mock.sign.mockResolvedValueOnce({ error: true });
  expect((await post(change)).status).toBe(400);
  expect(mock.update).not.toHaveBeenCalled();
  expect((await post(change)).status).toBe(200);
  expect(mock.update).toHaveBeenCalledOnce();
  expect((await post(status)).status).toBe(401);
});
it('never removes a verified authenticator until its replacement is confirmed', async () => {
  const post = await signed();
  const confirm = { action: 'confirmFactor', code: '000003' };
  expect((await post({ action: 'replaceFactor', code: '000002' })).status).toBe(200);
  mock.verify.mockResolvedValueOnce({ error: true });
  expect((await post(confirm)).status).toBe(400);
  expect(mock.remove).not.toHaveBeenCalled();
  expect((await post(confirm)).status).toBe(200);
  expect(mock.remove).toHaveBeenCalledWith({ factorId: 'old' });
  expect((await post(status)).status).toBe(401);
});
it('blocks unrelated accounts before factor setup and confines invited email sessions to the delegated route', async () => {
  const post = await client();
  const username = 'team@example.invalid';
  mock.sign.mockResolvedValue({ data: { session, user: { ...user, email: username } } });
  const network = vi.mocked(fetch);
  network.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await post({ ...login, username })).status).toBe(400);
  expect(mock.factors).not.toHaveBeenCalled();
  network
    .mockResolvedValueOnce(Response.json({ eligible: true }))
    .mockResolvedValueOnce(Response.json({ ...panel, role: 'Auditor' }));
  expect((await post({ ...login, username })).status).toBe(200);
  expect((await post(verify)).status).toBe(200);
  expect((await post({ action: 'overview' })).status).toBe(200);
  expect(network.mock.calls.at(-1)?.[0]).toBe(
    'http://127.0.0.1:54877/api/v1/subscriptions?channel=delegated',
  );
});
it('withholds worker and provider metadata from delegated support sessions', async () => {
  const post = await client();
  const username = 'support@example.invalid';
  mock.sign.mockResolvedValue({ data: { session, user: { ...user, email: username } } });
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ eligible: true }))
    .mockResolvedValueOnce(Response.json({ ...panel, role: 'Support executive' }));
  expect((await post({ ...login, username })).status).toBe(200);
  expect((await post(verify)).status).toBe(200);
  const response = await post({ action: 'monitor', health: true });
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty('snapshot');
  const inbox = { action: 'countrySupport', country: 'BD', command: { mode: 'list' } };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...panel, role: 'Support executive' }));
  expect(await (await post(inbox)).json()).toEqual({ connected: false });
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...panel, role: 'Auditor' }));
  expect((await post(inbox)).status).toBe(403);
});
