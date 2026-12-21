import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionOverview } from '@erp/contracts';
import { connection } from '../app/api/control/connection';
import { Auth } from '../app/auth';
import { Editor } from '../app/editor';
import { businessToday, day, localEditions, termEnd } from '../app/utils';

vi.mock('server-only', () => ({}));
const { signIn, verifyOtp, updateUser } = vi.hoisted(() => ({
  signIn: vi.fn(),
  verifyOtp: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (url: string) => {
    if (url !== 'https://127.0.0.1:54897') throw Error('Unexpected identity service');
    return {
      auth: {
        signInWithPassword: signIn,
        verifyOtp,
        updateUser,
        signOut: async () => ({}),
        mfa: {
          listFactors: async () => ({ data: { totp: [{ id: 'synthetic-factor' }] } }),
          challengeAndVerify: async () => ({
            data: { user: { email: 'operator@edition.example.invalid' } },
            error: null,
          }),
        },
        getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }),
      },
    };
  },
}));
const rehearsal: SubscriptionOverview = {
  rehearsal: true,
  dhakaToday: '2026-12-31',
  today: '2027-01-01',
  delivery: { mode: 'local', signIn: 'https://localhost:54897/sign-in' },
  plans: [],
  businesses: [],
  events: [],
  monthlyRevenue: '0',
  outstanding: '0',
  collected: '0',
};
const command = {
  action: 'create',
  edition: 'BD',
  name: 'Synthetic BD',
  code: 'synthetic-bd',
  registration: '',
  owner: 'Test',
  email: 'local@example.invalid',
  address: '',
  phone: '',
  plan: 'Starter',
  trial: true,
  cycle: 'Monthly',
  price: '10.00',
  seats: 1,
  branches: 1,
  start: '2026-12-31',
  end: '2027-01-13',
};
const create = { action: 'commit', request: { requestId: randomUUID(), command } };

function renderEditor(data: SubscriptionOverview) {
  return renderToStaticMarkup(
    createElement(Editor, {
      data,
      state: { mode: 'create' },
      notify: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
      refresh: async () => data,
    }),
  );
}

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

describe('Super Admin edition rehearsal', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    for (const key of [
      'PLATFORM_LOCAL_EDITIONS',
      'PLATFORM_SUBSCRIBER_AUTH',
      'PLATFORM_SUBSCRIBER_SITE',
      'PLATFORM_TEST_PROFILE',
      'PLATFORM_TEST_UNTIL',
      'ERP_SUBSCRIPTIONS_HOSTED',
      'ERP_SUBSCRIBER_LOCAL_SUPABASE',
      'ERP_SUBSCRIBER_RESEND_KEY',
      'ERP_SUBSCRIBER_ORIGIN',
      'SUPABASE_URL',
    ])
      vi.stubEnv(key, undefined);
    vi.stubEnv('PLATFORM_PUBLIC_KEY', 'synthetic');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('Network disabled')));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it('rejects BD before forwarding a standard console request', async () => {
    expect(connection().site).toBe('https://127.0.0.1:54877');
    const post = await client();
    expect((await post(create)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    'PLATFORM_TEST_PROFILE',
    'PLATFORM_TEST_UNTIL',
    'PLATFORM_SUBSCRIBER_SITE',
    'PLATFORM_SUBSCRIBER_AUTH',
    'ERP_SUBSCRIPTIONS_HOSTED',
    'ERP_SUBSCRIBER_LOCAL_SUPABASE',
    'SUPABASE_URL',
  ])('rejects rehearsal combined with %s', (key) => {
    vi.stubEnv('PLATFORM_LOCAL_EDITIONS', '1');
    vi.stubEnv(key, 'other');
    expect(() => connection()).toThrow('isolated console');
  });
  it('keeps BD disabled until the isolated service supplies its calendar', () => {
    const standard = { ...rehearsal, rehearsal: undefined };
    expect(localEditions(standard)).toBe(false);
    expect(() => businessToday(standard, 'BD')).toThrow('Dhaka calendar unavailable');
    expect(renderEditor(standard)).toMatch(/<input(?=[^>]*value="BD")(?=[^>]*disabled)[^>]+>/);
    const html = renderEditor(rehearsal);
    expect(html).toMatch(/<input(?![^>]*disabled)[^>]*value="BD"/);
    expect(html).toContain('name@example.invalid');
    expect(day('2026-12-31T17:30:00Z', 'BD')).toBe('31 Dec 2026');
    expect(day('2026-12-31T17:30:00Z', 'MY')).toBe('1 Jan 2027');
    expect(termEnd(businessToday(rehearsal, 'BD'), 'Monthly', true)).toBe('2027-01-13');
    expect(termEnd(businessToday(rehearsal, 'MY'), 'Monthly', true)).toBe('2027-01-14');
  });
  it('requires the operator challenge and a matching overview, then forwards the original edition', async () => {
    vi.stubEnv('PLATFORM_LOCAL_EDITIONS', '1');
    signIn.mockResolvedValue({ data: { user: { email: 'operator@edition.example.invalid' } } });
    const post = await client();
    const login = await post({ action: 'login', username: 'super-admin', password: randomUUID() });
    expect(login.headers.get('set-cookie')).toContain('sm_platform_rehearsal=');
    expect(await login.json()).toEqual({ challenge: true });
    expect(signIn).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'operator@edition.example.invalid' }),
    );
    expect((await post({ action: 'verify', code: '000000' })).status).toBe(200);
    expect((await post({ action: 'mailStatus', query: { limit: 25 } })).status).toBe(403);
    expect((await post({ action: 'mailStatus', query: { limit: 500 } })).status).toBe(400);
    expect((await post(create)).status).toBe(403);
    const network = vi.mocked(fetch);
    network.mockResolvedValueOnce(Response.json({ ...rehearsal, rehearsal: undefined }));
    expect((await post({ action: 'overview' })).status).toBe(503);
    expect((await post(create)).status).toBe(403);
    network.mockResolvedValueOnce(Response.json(rehearsal));
    expect((await post({ action: 'overview' })).status).toBe(200);
    expect(
      (
        await post({
          action: 'commit',
          request: { ...create.request, command: { ...command, email: 'invalid@example.com' } },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post({
          action: 'commit',
          request: {
            requestId: randomUUID(),
            command: { action: 'reset', id: randomUUID(), version: 1, reason: 'test' },
          },
        })
      ).status,
    ).toBe(403);
    network.mockResolvedValueOnce(Response.json({ id: randomUUID() }));
    expect((await post(create)).status).toBe(200);
    expect(network).toHaveBeenCalledTimes(3);
    expect(network.mock.calls[2]?.[0]).toBe('https://127.0.0.1:54897/api/v1/subscriptions');
    const payload = network.mock.calls[2]?.[1]?.body;
    if (typeof payload !== 'string') throw Error('Missing request body');
    expect(JSON.parse(payload)).toEqual(create.request);
  });
  it('accepts a local activation without offering a workspace URL', async () => {
    vi.stubEnv('PLATFORM_LOCAL_EDITIONS', '1');
    const markup = renderToStaticMarkup(
      createElement(Auth, { activate: true, rehearsal: true, signIn: connection().signIn }),
    );
    expect(markup).not.toContain('/sign-in');
    verifyOtp.mockResolvedValue({
      data: { user: { email: 'synthetic-bd-admin@subscriber.serimechan.localhost' } },
    });
    updateUser.mockResolvedValue({ error: null });
    const post = await client();
    const result = await post({ action: 'activate', token: randomUUID(), password: randomUUID() });
    expect(await result.json()).toEqual({ login: 'synthetic-bd-admin' });
    expect(updateUser).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});
