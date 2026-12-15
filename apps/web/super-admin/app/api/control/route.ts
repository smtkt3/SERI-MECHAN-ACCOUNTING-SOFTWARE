import { randomBytes } from 'node:crypto';
import { type NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { subscriptionRequestSchema } from '@erp/contracts';
import { connection } from './connection';

const input = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('login'),
    username: z.literal('super-admin'),
    password: z.string().min(1).max(128),
  }),
  z.strictObject({ action: z.literal('verify'), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({
    action: z.literal('activate'),
    token: z.string().min(20).max(256),
    password: z.string().min(12).max(128),
  }),
  z.strictObject({ action: z.literal('overview') }),
  z.strictObject({ action: z.literal('logout') }),
  z.strictObject({ action: z.literal('commit'), request: subscriptionRequestSchema }),
]);
const cookie = 'sm_platform_local';
const testProfile = process.env.PLATFORM_TEST_PROFILE === '1';
const testUntil = Date.parse(process.env.PLATFORM_TEST_UNTIL ?? '');
const email = testProfile
  ? 'super-admin@test.platform.serimechan.localhost'
  : 'super-admin@platform.serimechan.localhost';
interface Session {
  client: SupabaseClient;
  expires: number;
  factor?: string;
  verified: boolean;
  busy: boolean;
}
const sessions = new Map<string, Session>();
const failures: number[] = [];
const client = () => {
  const key = process.env.PLATFORM_PUBLIC_KEY;
  if (!key) throw Error('Missing platform configuration.');
  return createClient(connection().auth, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
};
function respond(data: unknown, status = 200, key?: string) {
  const r = NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (key !== undefined)
    r.cookies.set(cookie, key, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/api/control',
      maxAge: key ? 28800 : 0,
    });
  return r;
}
const fail = (error: string, status = 400) => respond({ error }, status);
const invalid = () => respond({ error: 'Sign in to continue.' }, 401, '');
async function handle(req: NextRequest) {
  const host = req.headers.get('host');
  if (
    !host ||
    !['localhost:4867', '127.0.0.1:4867'].includes(host) ||
    req.headers.get('origin') !== 'http://' + host ||
    req.headers.get('x-platform-action') !== '1' ||
    !req.headers.get('content-type')?.startsWith('application/json')
  )
    return fail('Invalid origin.', 403);
  if (Number(req.headers.get('content-length') ?? 0) > 16384)
    return fail('Request too large.', 413);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail('Check the fields and try again.');
  const body = parsed.data;
  const now = Date.now();
  while ((failures[0] ?? now) < now - 60000) failures.shift();
  for (const [k, v] of sessions) if (v.expires < now) sessions.delete(k);
  const id = req.cookies.get(cookie)?.value ?? '';
  const current = sessions.get(id);
  if (body.action === 'logout') {
    sessions.delete(id);
    await current?.client.auth.signOut({ scope: 'local' });
    return respond({}, 200, '');
  }
  if (testProfile && !(testUntil > now && testUntil - now <= 168 * 3600000)) {
    sessions.delete(id);
    return respond(
      {
        error:
          'The local test has ended. Run Restore Super Admin.cmd to return to your normal account.',
      },
      401,
      '',
    );
  }
  if (['login', 'verify', 'activate'].includes(body.action)) {
    if (failures.length >= 15) return fail('Please wait one minute before trying again.', 429);
    failures.push(now);
  }
  if (body.action === 'activate') {
    if (connection().hosted) return fail('Use the activation link from your email.');
    const auth = client().auth;
    const verified = await auth.verifyOtp({ type: 'invite', token_hash: body.token });
    if (verified.error || !verified.data.user?.email?.endsWith('@subscriber.serimechan.localhost'))
      return fail('This invitation has expired or was already used.');
    const updated = await auth.updateUser({ password: body.password });
    await auth.signOut({ scope: 'local' });
    if (updated.error)
      return fail('Password could not be applied. Contact the local administrator.');
    return respond({ login: verified.data.user.email.split('@')[0] });
  }
  if (body.action === 'login') {
    if (sessions.size >= 1000) return fail('Too many sessions. Try again later.', 429);
    const supa = client();
    const { data, error } = await supa.auth.signInWithPassword({ email, password: body.password });
    if (error || data.user.email !== email) return fail('Check your username and password.');
    if (testProfile) {
      const key = randomBytes(32).toString('base64url');
      sessions.delete(id);
      sessions.set(key, {
        client: supa,
        expires: Math.min(testUntil, now + 28800000),
        verified: true,
        busy: false,
      });
      return respond({ signedIn: true }, 200, key);
    }
    const factors = await supa.auth.mfa.listFactors();
    if (factors.error) return fail('Could not check your authenticator.');
    let factor = factors.data.totp[0]?.id;
    let qr: string | undefined, secret: string | undefined;
    if (!factor) {
      for (const f of factors.data.all)
        if (f.status === 'unverified') await supa.auth.mfa.unenroll({ factorId: f.id });
      const setup = await supa.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'Seri Mechan Platform',
        friendlyName: 'Local Super Admin',
      });
      if (setup.error) return fail('Unable to start authenticator setup. Try signing in again.');
      qr = setup.data.totp.qr_code;
      secret = setup.data.totp.secret;
      factor = setup.data.id;
    }
    const key = randomBytes(32).toString('base64url');
    sessions.delete(id);
    sessions.set(key, {
      client: supa,
      expires: now + 300000,
      verified: false,
      busy: false,
      factor,
    });
    return respond({ challenge: true, qr, secret }, 200, key);
  }
  if (!current && body.action === 'overview')
    return respond({ signedOut: true, signIn: connection().signIn, hosted: connection().hosted });
  if (!current) return invalid();
  if (body.action === 'verify') {
    if (current.verified || current.busy || !current.factor)
      return fail('Start a new verification.');
    current.busy = true;
    try {
      const checked = await current.client.auth.mfa.challengeAndVerify({
        factorId: current.factor,
        code: body.code,
      });
      if (checked.error) return fail('Use the latest six-digit code.');
      if (!sessions.delete(id)) return invalid();
      const key = randomBytes(32).toString('base64url');
      sessions.set(key, { ...current, verified: true, expires: now + 28800000, busy: false });
      return respond({ verified: true }, 200, key);
    } finally {
      current.busy = false;
    }
  }
  if (!current.verified) return invalid();
  const { data } = await current.client.auth.getSession();
  if (!data.session || sessions.get(id) !== current) return invalid();
  const write = body.action === 'commit';
  const r = await fetch(connection().site + '/api/v1/subscriptions', {
    method: write ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + data.session.access_token,
      ...(write ? { 'Content-Type': 'application/json' } : {}),
    },
    body: write ? JSON.stringify(body.request) : undefined,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(35000),
  });
  if (sessions.get(id) !== current || r.status === 401) return invalid();
  const result: unknown = await r.json();
  if (!r.ok)
    return fail(
      r.status === 409
        ? (z.object({ detail: z.string() }).safeParse(result).data?.detail ??
            'Check your changes and refresh.')
        : r.status === 403
          ? 'Platform administrator access required.'
          : 'The service could not complete this request. Refresh before retrying.',
      r.status,
    );
  if (connection().hosted && !write) {
    const hosted = z
      .object({
        delivery: z.object({
          mode: z.enum(['resend', 'pending']),
          signIn: z.literal(connection().signIn),
        }),
      })
      .safeParse(result);
    if (!hosted.success) return fail('The subscriber service does not match this console.', 503);
  }
  if (testProfile && !write && result && typeof result === 'object') {
    return respond({ ...result, testUntil: new Date(testUntil).toISOString() });
  }
  return respond(result);
}
export async function POST(req: NextRequest) {
  try {
    return await handle(req);
  } catch {
    return fail('Service unavailable. Refresh to check the result before retrying.', 503);
  }
}
