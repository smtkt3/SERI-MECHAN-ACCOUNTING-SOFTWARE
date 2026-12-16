import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { connection } from '../app/api/control/connection';
import { POST } from '../app/api/control/route';

// Vitest runs outside Next's server component loader. Auth and HTTP are real.
vi.mock('server-only', () => ({}));

const root = 'https://127.0.0.1:54897';
const ownerKey = process.env.HQ_SERVICE_KEY;
const publicKey = process.env.PLATFORM_PUBLIC_KEY;
const network = globalThis.fetch;

beforeAll(() => {
  const profile = connection();
  if (
    process.env.PLATFORM_LOCAL_EDITIONS !== '1' ||
    !profile.rehearsal ||
    profile.hosted ||
    profile.site !== root ||
    profile.auth !== root ||
    !process.env.NODE_EXTRA_CA_CERTS ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    !ownerKey ||
    !publicKey ||
    ownerKey === publicKey
  ) {
    throw Error('Dedicated loopback Auth, trusted local CA and distinct local keys required.');
  }
  const localFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== root || !url.pathname.startsWith('/auth/v1/')) {
      throw Error('Blocked a request outside the local Auth instance.');
    }
    return network(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  };
  vi.stubGlobal('fetch', localFetch);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

async function invite(email: string, key: string) {
  // Same generate_link contract as SubscriptionRepository. No email is sent.
  const response = await fetch(root + '/auth/v1/admin/generate_link', {
    method: 'POST',
    headers: {
      apikey: key,
      ...(!key.startsWith('sb_secret_') && { Authorization: 'Bearer ' + key }),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ type: 'invite', email }),
  });
  if (!response.ok) throw Error('Local invitation failed with HTTP ' + String(response.status));
  const result = z
    .object({ id: z.uuid(), email: z.literal(email), hashed_token: z.string().min(20).max(512) })
    .safeParse(await response.json());
  if (!result.success) throw Error('Local Auth returned an invalid invitation.');
  return result.data;
}

async function activate(token: string, password: string) {
  // Invoke the real route in memory. No connection is made to the installed console.
  const host = '127.0.0.1:4867';
  return POST(
    new NextRequest('http://' + host + '/api/control', {
      method: 'POST',
      headers: {
        host,
        origin: 'http://' + host,
        'content-type': 'application/json',
        'x-platform-action': '1',
      },
      body: JSON.stringify({ action: 'activate', token, password }),
    }),
  );
}

const password = () => randomBytes(24).toString('hex') + 'Az9!';

it.each(['MY', 'BD'])(
  'activates the %s alias once and verifies its original password',
  async (edition) => {
    if (!ownerKey || !publicKey) throw Error('Missing local Auth configuration.');
    const login =
      'local-' + edition.toLowerCase() + '-' + randomBytes(8).toString('hex') + '-admin';
    const email = login + '@subscriber.serimechan.localhost';
    const identity = await invite(email, ownerKey);
    const original = password();
    const accepted = await activate(identity.hashed_token, original);
    expect(accepted.status).toBe(200);
    expect(
      z.strictObject({ login: z.literal(login) }).safeParse(await accepted.json()).success,
    ).toBe(true);
    const replay = await activate(identity.hashed_token, password());
    expect(replay.status).toBe(400);
    expect(
      z
        .strictObject({ error: z.literal('This invitation has expired or was already used.') })
        .safeParse(await replay.json()).success,
    ).toBe(true);

    const { auth } = createClient(root, publicKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const signedIn = await auth.signInWithPassword({ email, password: original });
    if (signedIn.error) throw Error('Local sign-in failed.');
    try {
      // Verify the issued session against the provider rather than trusting cached client state.
      const verified = await auth.getUser();
      expect(verified.error === null).toBe(true);
      expect(verified.data.user?.id === identity.id && verified.data.user.email === email).toBe(
        true,
      );
    } finally {
      const signedOut = await auth.signOut({ scope: 'local' });
      expect(signedOut.error === null).toBe(true);
    }
  },
);
