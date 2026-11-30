import 'server-only';
import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { createClient, type Session } from '@supabase/supabase-js';
import { webSettings } from './settings';

const lifetime = 8 * 60 * 60;
const sessionLimit = 1000;

interface Entry {
  auth: Session;
  generation: string;
  subject: string;
  end: number;
  queue: Promise<void>;
}
const processState = globalThis as typeof globalThis & {
  erpWorkspaceSessions?: Map<string, Entry>;
};
const sessions = (processState.erpWorkspaceSessions ??= new Map<string, Entry>());
interface ActiveSession {
  token: string;
  generation: string;
  handle: string;
  entry: Entry;
}
function activeEntry(handle: string, entry: Entry) {
  if (sessions.get(handle) !== entry) return false;
  if (entry.end > Date.now()) return true;
  sessions.delete(handle);
  return false;
}

export function isCurrentSession(session: ActiveSession) {
  return activeEntry(session.handle, session.entry);
}

const random = () => randomBytes(32).toString('base64url');
const name = () => (webSettings().secure ? '__Host-erp-workspace' : 'erp-loopback-workspace');
const cookieOptions = () => ({
  httpOnly: true,
  secure: webSettings().secure,
  path: '/',
  sameSite: 'strict' as const,
  maxAge: lifetime,
});

export function authClient(token?: string) {
  const { auth, key } = webSettings();
  return createClient(auth, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      ...(token && { headers: { Authorization: 'Bearer ' + token } }),
      fetch: (input, init) =>
        fetch(input, { ...init, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
    },
  });
}

async function exclusive<T>(entry: Entry, job: () => Promise<T>): Promise<T> {
  const previous = entry.queue;
  let release: () => void = () => undefined;
  entry.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await job();
  } finally {
    release();
  }
}

export async function signIn(email: string, password: string) {
  const auth = authClient().auth;
  const { data, error } = await auth.signInWithPassword({ email, password });
  if (error && (!error.status || error.status >= 500))
    throw new Error('Authentication unavailable');
  if (error) return null;
  const identity = await auth.getUser(data.session.access_token);
  if (identity.error && (!identity.error.status || identity.error.status >= 500))
    throw new Error('Authentication unavailable');
  if (identity.error) return null;
  const now = Date.now();
  for (const [key, entry] of sessions) {
    if (entry.end <= now) sessions.delete(key);
  }
  const jar = await cookies();
  const old = jar.get(name())?.value;
  if (old) sessions.delete(old);
  if (sessions.size >= sessionLimit) return null;
  const handle = random();
  const generation = random();
  sessions.set(handle, {
    auth: data.session,
    subject: identity.data.user.id,
    generation,
    end: now + lifetime * 1000,
    queue: Promise.resolve(),
  });
  jar.set(name(), handle, cookieOptions());
  return { generation };
}

export async function currentSession(): Promise<ActiveSession | null> {
  const handle = (await cookies()).get(name())?.value;
  const entry = handle ? sessions.get(handle) : undefined;
  if (!handle || !entry) return null;
  return exclusive(entry, async () => {
    if (!activeEntry(handle, entry)) return null;
    const auth = authClient().auth;
    if ((entry.auth.expires_at ?? 0) <= Math.floor(Date.now() / 1000) + 20) {
      const refreshed = await auth.refreshSession({ refresh_token: entry.auth.refresh_token });
      if (refreshed.error && (!refreshed.error.status || refreshed.error.status >= 500))
        throw new Error('Authentication unavailable');
      if (!refreshed.data.session) {
        sessions.delete(handle);
        return null;
      }
      // Logout drains this queue and must revoke the latest provider session.
      entry.auth = refreshed.data.session;
      if (!activeEntry(handle, entry)) return null;
    }
    const verified = await auth.getUser(entry.auth.access_token);
    if (verified.error && (!verified.error.status || verified.error.status >= 500))
      throw new Error('Authentication unavailable');
    if (verified.data.user?.id !== entry.subject) {
      sessions.delete(handle);
      return null;
    }
    if (!activeEntry(handle, entry)) return null;
    return { token: entry.auth.access_token, generation: entry.generation, handle, entry };
  });
}

export async function logout(generation: string | null) {
  const jar = await cookies();
  const handle = jar.get(name())?.value;
  const entry = handle ? sessions.get(handle) : undefined;
  if (!handle || entry?.generation !== generation) return false;
  sessions.delete(handle);
  jar.set(name(), '', { ...cookieOptions(), maxAge: 0 });
  await exclusive(entry, async () => {
    await authClient().auth.admin.signOut(entry.auth.access_token, 'local');
  });
  return true;
}

export async function authenticator(
  session: ActiveSession,
  action: 'factors' | 'enrol' | 'verify',
  values?: { factorId: string; code: string },
) {
  return exclusive(session.entry, async () => {
    const entry = session.entry;
    const auth = authClient(entry.auth.access_token).auth;
    if (!isCurrentSession(session)) return null;
    if (action === 'factors') {
      const { data, error } = await auth.mfa.listFactors();
      return error || !isCurrentSession(session)
        ? null
        : {
            factors: data.totp.map(({ id, friendly_name }) => ({
              id,
              label: friendly_name ?? 'Authenticator',
            })),
          };
    }
    if (action === 'enrol') {
      const { data, error } = await auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'Seri Mechan Accounting',
      });
      return error || !isCurrentSession(session)
        ? null
        : { factorId: data.id, secret: data.totp.secret };
    }
    if (!values) return null;
    const { data, error } = await auth.mfa.challengeAndVerify(values);
    if (error) return null;
    const verified = await auth.getUser(data.access_token);
    if (verified.data.user?.id !== entry.subject) return null;
    entry.auth = {
      ...entry.auth,
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_in: data.expires_in,
      expires_at: Math.floor(Date.now() / 1000) + data.expires_in,
    };
    return isCurrentSession(session) ? { verified: true } : null;
  });
}
