import { isBangladesh } from '../edition';
import 'server-only';
import { AuthDependencyFailure } from './request-trace';
import { localPasswordGrant, localUserRead } from './local-read-limit';
import { readSessionUser } from './session-user';
import { randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import {
  finishRecovery,
  privateMail,
  forgotRequest,
  requestRecovery,
  resetRequest,
} from './account-recovery';
import { createClient } from '@supabase/supabase-js';
import { passwordMinimumLength, webSettings } from './settings';
import {
  sessionLifetimeSeconds as lifetime,
  sessionLimit,
  sessionStore,
  type SessionRecord,
} from './redis-sessions';

interface Entry extends SessionRecord {
  device?: string;
  sharedHandle?: string;
  queue: Promise<void>;
  verifying?: { queue: Promise<void>; result: Promise<ActiveSession | null> };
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
async function activeEntry(handle: string, entry: Entry) {
  const store = sessionStore();
  if (store) return entry.sharedHandle === handle && store.active(handle);
  if (sessions.get(handle) !== entry) return false;
  if (entry.end > Date.now()) return true;
  sessions.delete(handle);
  return false;
}

export function isCurrentSession(session: ActiveSession) {
  return activeEntry(session.handle, session.entry);
}

const random = () => randomBytes(32).toString('base64url');
const name = () => {
  const { desktop, secure } = webSettings();
  return desktop
    ? 'erp-local-subscriber'
    : secure
      ? '__Host-erp-workspace'
      : isBangladesh
        ? 'erp-bd-ui-workspace'
        : 'erp-loopback-workspace';
};
const cookieOptions = () => ({
  httpOnly: true,
  secure: webSettings().secure,
  path: '/',
  sameSite: 'strict' as const,
  maxAge: lifetime,
});

export function authClient(token?: string) {
  const { auth, key, synthetic } = webSettings();
  return createClient(auth, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      ...(token && { headers: { Authorization: 'Bearer ' + token } }),
      fetch: (input, init) => {
        // Local password verification shares CPU with the two test editions.
        // Give that single non-repeatable exchange more room, never replay it.
        const url = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
        const passwordGrant =
          synthetic &&
          init?.method === 'POST' &&
          url.startsWith(auth + '/auth/v1/token?grant_type=password');
        const userRead =
          synthetic && (init?.method ?? 'GET') === 'GET' && url === auth + '/auth/v1/user';
        const deadline = AbortSignal.timeout(passwordGrant ? 15000 : userRead ? 12000 : 8000);
        const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
        const send = () => fetch(input, { ...init, cache: 'no-store', signal });
        if (passwordGrant) return localPasswordGrant(signal, send);
        return userRead ? localUserRead(signal, send) : send();
      },
    },
  });
}

async function exclusive<T>(
  entry: Entry,
  job: () => Promise<T>,
  rotating = true,
): Promise<T | null> {
  const store = sessionStore();
  if (store) {
    const handle = entry.sharedHandle;
    if (!handle) return null;
    if (!rotating) return job();
    const claim = random();
    const latest = await store.read(handle, claim);
    if (latest?.generation !== entry.generation) return null;
    entry.auth = latest.auth;
    let published = false;
    try {
      const result = await job();
      published = await store.commit(handle, claim, entry);
      return published ? result : null;
    } catch (error) {
      // An interrupted provider request may already have consumed the refresh
      // token. Require a fresh sign-in instead of retrying an uncertain rotation.
      await store.take(handle);
      throw error;
    } finally {
      if (!published && entry.auth !== latest.auth) {
        await authClient().auth.admin.signOut(entry.auth.access_token, 'local');
      }
    }
  }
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

export async function completeRecovery(
  input: ({ tokenHash: string; invite?: true } | { accessToken: string }) & { password: string },
) {
  if (process.env.ERP_ACCESS_MAIL) return 'PASSWORD_LINK_INVALID';
  if (Array.from(input.password).length < passwordMinimumLength()) return 'PASSWORD_TOO_SHORT';
  const settings = webSettings();
  const store = sessionStore();
  let token: string | undefined;
  let subject: string | undefined;
  if ('tokenHash' in input) {
    const invited = input.invite === true;
    if (
      invited &&
      !isBangladesh &&
      process.env.ERP_WEB_USERNAME_DOMAIN !== 'subscriber.serimechan.localhost'
    )
      return 'PASSWORD_LINK_INVALID';
    const verified = await authClient().auth.verifyOtp({
      token_hash: input.tokenHash,
      type: invited ? 'invite' : 'recovery',
    });
    if (
      verified.error ||
      (invited &&
        !verified.data.user?.email?.endsWith(
          isBangladesh ? '@bd.serimechan.localhost' : '-admin@subscriber.serimechan.localhost',
        ))
    )
      return 'PASSWORD_LINK_INVALID';
    token = verified.data.session?.access_token;
    subject = verified.data.user?.id;
  } else token = input.accessToken;
  if (!token) return 'PASSWORD_LINK_INVALID';
  if ('accessToken' in input) {
    const verified = await authClient().auth.getUser(token);
    if (verified.error && (!verified.error.status || verified.error.status >= 500))
      throw new AuthDependencyFailure('user', verified.error.status);
    if (verified.error || !verified.data.user.id) return 'PASSWORD_LINK_INVALID';
    subject = verified.data.user.id;
    const payload = token.split('.')[1];
    if (!payload) return 'PASSWORD_LINK_INVALID';
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      amr?: { method?: string }[];
    };
    if (!claims.amr?.some((factor) => factor.method === 'otp' || factor.method === 'recovery'))
      return 'PASSWORD_LINK_INVALID';
  }

  if (store) {
    if (!subject) return 'PASSWORD_LINK_INVALID';
    await store.revokeSubject(subject);
  }
  const result = await fetch(new URL('/auth/v1/user', settings.auth), {
    method: 'PUT',
    headers: {
      apikey: settings.key,
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ password: input.password }),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) {
    const issue = (await result.json().catch(() => null)) as {
      code?: string;
      error_code?: string;
    } | null;
    const code = issue?.error_code ?? issue?.code;
    if (code === 'weak_password') return 'PASSWORD_TOO_WEAK';
    if (code === 'same_password') return 'PASSWORD_UNCHANGED';
    if (result.status === 401 || result.status === 403) return 'PASSWORD_LINK_INVALID';
    if (result.status >= 500) throw new AuthDependencyFailure('user', result.status);
    return 'PASSWORD_RECOVERY_FAILED';
  }
  const identity = (await result.json()) as { id?: string };
  if (!identity.id || identity.id !== subject)
    throw new Error('Invalid password recovery response.');
  try {
    if (store) await store.revokeSubject(identity.id);
    else
      for (const [key, entry] of sessions) {
        if (entry.subject === identity.id) sessions.delete(key);
      }
  } finally {
    await authClient().auth.admin.signOut(token, 'global');
  }
  return null;
}

export async function signIn(email: string, password: string) {
  const verified = await beginVerifiedSignIn(email, password);
  return verified ? { generation: verified.generation } : null;
}

// Server-only. A company lookup within this same login can use the identity
// just verified by Auth. Never include this session in a browser response.
export async function beginVerifiedSignIn(
  email: string,
  password: string,
): Promise<ActiveSession | null> {
  const store = sessionStore();
  const started = await store?.startLogin();
  const auth = authClient().auth;
  const { data, error } = await auth.signInWithPassword({ email, password });
  if (error && (!error.status || error.status === 429 || error.status >= 500))
    throw new AuthDependencyFailure('password', error.status);
  if (error) return null;
  // No handle exists yet. Recheck only this token and only while still valid.
  const identity = await readSessionUser(
    () => auth.getUser(data.session.access_token),
    () => Promise.resolve((data.session.expires_at ?? 0) > Math.floor(Date.now() / 1000)),
  );
  if (!identity) return null;
  if (
    identity.error &&
    (!identity.error.status || identity.error.status === 429 || identity.error.status >= 500)
  )
    throw new AuthDependencyFailure('user', identity.error.status);
  if (identity.error || identity.data.user.id !== data.session.user.id) return null;
  const now = started ?? Date.now();
  const jar = await cookies();
  const old = jar.get(name())?.value;
  const handle = random();
  const generation = random();
  const device = deviceName((await headers()).get('user-agent') ?? '');
  const entry: Entry = {
    ...(!store && { device }),
    auth: data.session,
    subject: identity.data.user.id,
    generation,
    end: now + lifetime * 1000,
    queue: Promise.resolve(),
  };
  if (store) {
    if (!(await store.create(handle, entry, now, old))) {
      await auth.admin.signOut(data.session.access_token, 'local');
      return null;
    }
  } else {
    for (const [key, other] of sessions) {
      if (other.end <= now) sessions.delete(key);
    }
    if (old) sessions.delete(old);
    if (sessions.size >= sessionLimit) throw new AuthDependencyFailure('capacity');
    sessions.set(handle, entry);
  }
  if (!activity.get(entry.subject)?.some((v) => v.device === device)) {
    void privateMail(isBangladesh ? 'BD' : 'MY', 'notice', {
      kind: 'new_device',
      subject: entry.subject,
      email: identity.data.user.email,
    }).catch(() => null);
  }
  signedIn(entry.subject, { at: now, device });
  jar.set(name(), handle, cookieOptions());
  if (store) entry.sharedHandle = handle;
  return { generation, token: entry.auth.access_token, handle, entry };
}

export async function currentSession(): Promise<ActiveSession | null> {
  const handle = (await cookies()).get(name())?.value;
  if (!handle) return null;
  const store = sessionStore();
  if (store) {
    const entry = await store.read(handle);
    if (!entry) return null;
    return verifyEntry(handle, { ...entry, sharedHandle: handle, queue: Promise.resolve() });
  }
  const entry = sessions.get(handle);
  if (!entry || !(await activeEntry(handle, entry))) return null;
  // Concurrent reads may share the same in-flight provider check. An intervening MFA
  // or refresh operation changes the queue and requires a new verification.
  let check = entry.verifying;
  if (check?.queue !== entry.queue) {
    const result = verifyEntry(handle, entry);
    check = { queue: entry.queue, result };
    entry.verifying = check;
  }
  try {
    const verified = await check.result;
    return verified && (await isCurrentSession(verified)) ? verified : null;
  } finally {
    if (entry.verifying === check) delete entry.verifying;
  }
}

function verifyEntry(handle: string, entry: Entry) {
  const shouldRefresh = () => (entry.auth.expires_at ?? 0) <= Math.floor(Date.now() / 1000) + 20;
  const rotate = shouldRefresh();
  const store = sessionStore();
  const discard = async () => {
    if (store) await store.take(handle);
    else sessions.delete(handle);
  };
  return exclusive(
    entry,
    async () => {
      if (!(await activeEntry(handle, entry))) return null;
      const auth = authClient().auth;
      if ((!store || rotate) && shouldRefresh()) {
        const refreshed = await auth.refreshSession({ refresh_token: entry.auth.refresh_token });
        if (
          refreshed.error &&
          (!refreshed.error.status ||
            refreshed.error.status === 429 ||
            refreshed.error.status >= 500)
        )
          throw new AuthDependencyFailure('refresh', refreshed.error.status);
        if (!refreshed.data.session) {
          await discard();
          return null;
        }
        // Logout drains this queue and must revoke the latest provider session.
        entry.auth = refreshed.data.session;
        if (!(await activeEntry(handle, entry))) return null;
      }
      const token = entry.auth.access_token;
      const verified = await readSessionUser(
        () => auth.getUser(token),
        async () => entry.auth.access_token === token && (await activeEntry(handle, entry)),
      );
      if (!verified) return null;
      if (
        verified.error &&
        (!verified.error.status || verified.error.status === 429 || verified.error.status >= 500)
      )
        throw new AuthDependencyFailure('user', verified.error.status);
      if (verified.data.user?.id !== entry.subject) {
        await discard();
        return null;
      }
      if (!(await activeEntry(handle, entry))) return null;
      return { token: entry.auth.access_token, generation: entry.generation, handle, entry };
    },
    rotate,
  );
}

export const accountActions = z.discriminatedUnion('action', [
  forgotRequest,
  resetRequest,
  z.strictObject({ action: z.literal('securityOverview') }),
  z.strictObject({ action: z.literal('logoutEverywhere') }),
  z.strictObject({
    action: z.literal('changeMyPassword'),
    current: z.string().min(1).max(1000),
    password: z.string().min(12).max(128),
  }),
]);
export interface Visit {
  device: string;
  at: number;
}
const activity = ((
  globalThis as typeof globalThis & { erpActivity?: Map<string, Visit[]> }
).erpActivity ??= new Map<string, Visit[]>());
function deviceName(agent: string) {
  const browser = agent.includes('Edg/')
    ? 'Edge'
    : agent.includes('Firefox/')
      ? 'Firefox'
      : agent.includes('Chrome/')
        ? 'Chrome'
        : agent.includes('Safari/')
          ? 'Safari'
          : 'Browser';
  const os = agent.includes('Android')
    ? 'Android'
    : /iPhone|iPad/.test(agent)
      ? 'iOS'
      : agent.includes('Windows')
        ? 'Windows'
        : agent.includes('Mac')
          ? 'macOS'
          : agent.includes('Linux')
            ? 'Linux'
            : '';
  return browser + (os ? ' · ' + os : '');
}
function signedIn(subject: string, visit: Visit) {
  if (!activity.has(subject) && activity.size >= sessionLimit) {
    const first = activity.keys().next().value;
    if (first) activity.delete(first);
  }
  activity.set(subject, [visit, ...(activity.get(subject) ?? [])].slice(0, 12));
}
async function revokeAccount(subject: string) {
  for (const [handle, entry] of sessions) if (entry.subject === subject) sessions.delete(handle);
  await sessionStore()?.revokeSubject(subject);
}
export async function accountAction(
  body: z.infer<typeof accountActions>,
  generation: string | null,
  login: string | null = null,
) {
  const portal = isBangladesh ? 'BD' : 'MY';
  if (body.action === 'requestRecovery')
    return requestRecovery(portal, authClient().auth, body.login, login);
  if (body.action === 'finishRecovery')
    return finishRecovery(portal, authClient().auth, body, revokeAccount);
  const active = await currentSession();
  if (active?.generation !== generation || !(await isCurrentSession(active))) return null;
  const subject = active.entry.subject;
  if (body.action === 'securityOverview') {
    const devices = [...sessions.entries()]
      .filter(([, entry]) => entry.subject === subject && entry.end > Date.now())
      .map(([k, entry]) => ({
        device: entry.device ?? 'Browser',
        at: entry.end - lifetime * 1000,
        current: k === active.handle,
      }));
    return { devices, history: activity.get(subject) ?? [], distributed: !!sessionStore() };
  }
  const auth = authClient().auth;
  if (body.action === 'changeMyPassword') {
    if (
      body.current === body.password ||
      Array.from(body.password).length < Math.max(12, passwordMinimumLength())
    )
      return {
        error:
          'Choose a different password with at least ' +
          String(Math.max(12, passwordMinimumLength())) +
          ' characters.',
      };
    const identity = await auth.getUser(active.token);
    if (identity.error || identity.data.user.id !== subject || !identity.data.user.email)
      return null;
    const fresh = await auth.signInWithPassword({
      email: identity.data.user.email,
      password: body.current,
    });
    if (fresh.error || fresh.data.user.id !== subject)
      return { error: 'Check your current password.' };
    try {
      if (!(await isCurrentSession(active))) return null;
      const settings = webSettings();
      const changed = await fetch(new URL('/auth/v1/user', settings.auth), {
        method: 'PUT',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
        headers: {
          apikey: settings.key,
          authorization: 'Bearer ' + active.token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: body.password, current_password: body.current }),
      });
      if (!changed.ok)
        return {
          error:
            changed.status === 403
              ? 'Verify your authenticator and try again.'
              : 'Password declined. Check your current password and choose a different new password.',
        };
      if (((await changed.json()) as { id?: string }).id !== subject)
        throw Error('Identity mismatch');
      void privateMail(portal, 'notice', {
        kind: 'password_changed',
        subject,
        email: identity.data.user.email,
      }).catch(() => null);
    } finally {
      await auth.signOut({ scope: 'local' }).catch(() => undefined);
    }
  }
  await revokeAccount(subject);
  (await cookies()).set(name(), '', { ...cookieOptions(), maxAge: 0 });
  const result = await authClient()
    .auth.admin.signOut(active.token, 'global')
    .catch(() => null);
  return { signedOut: true, revocationPending: !result || !!result.error };
}
export async function logout(generation: string | null) {
  const jar = await cookies();
  const handle = jar.get(name())?.value;
  const store = sessionStore();
  if (store) {
    if (!handle || !generation) return false;
    const removed = await store.logout(handle, generation);
    if (!removed) return false;
    jar.set(name(), '', { ...cookieOptions(), maxAge: 0 });
    await authClient().auth.admin.signOut(removed.auth.access_token, 'local');
    return true;
  }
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
    if (!(await isCurrentSession(session))) return null;
    if (action === 'factors') {
      const { data, error } = await auth.mfa.listFactors();
      return error || !(await isCurrentSession(session))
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
      return error || !(await isCurrentSession(session))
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
      expires_at: Math.floor(Date.now() / 1000) + data.expires_in,
    };
    return (await isCurrentSession(session)) ? { verified: true } : null;
  });
}
