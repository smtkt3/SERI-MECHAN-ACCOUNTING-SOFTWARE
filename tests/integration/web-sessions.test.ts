import '../../apps/web/src/shared/ambient.d.ts';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { assertDisposableTestEnvironment } from './disposable-postgres';

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('../../apps/web/node_modules/next/headers.js', () => ({
  headers: async () => new Headers({ 'user-agent': 'Mozilla/5.0 Firefox/130.0' }),
  cookies: () => ({
    get: (name: string) => ({ value: jar.get(name) }),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const account = { id: randomUUID(), email: 'reader@example.invalid', who: 'reader', factors: [] };
const app = 'http://127.0.0.1:3100';
const secret = randomBytes(32).toString('base64url');
const fixtureModule = '../browser/auth-fixture.mjs';
let fixture: {
  startAuthFixture: (
    users: (typeof account)[],
    storage: undefined,
    mailbox: {
      origin: string;
      deliver: (email: string, link: string) => void;
    },
  ) => Promise<{
    origin: string;
    hold: (operation: string) => boolean;
    pending: () => boolean;
    release: () => void;
    close: () => Promise<void>;
  }>;
  password: string;
  verificationCode: string;
};
let provider: Awaited<ReturnType<typeof fixture.startAuthFixture>>;
let started = false;
let recovery: string;
let url: string;
let ownedId: string;
let attempted = false;
const instance = 'erp-web-session-test-' + randomUUID();
const connections = new Set<{ disconnect(): void }>();
function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
}
function cli(...args: string[]) {
  return docker('exec', ownedId, 'redis-cli', '--raw', ...args);
}

beforeAll(async () => {
  assertDisposableTestEnvironment(process.env);
  fixture = await import(fixtureModule);
  attempted = true;
  ownedId = docker(
    'run',
    '--name',
    instance,
    '--rm',
    '--detach',
    '--publish',
    '127.0.0.1::6379',
    'redis:7-alpine',
  );
  if (!/^[a-f0-9]{64}$/.test(ownedId)) {
    throw new Error('Disposable Redis did not start');
  }
  await vi.waitFor(
    () => {
      expect(cli('ping')).toBe('PONG');
    },
    { timeout: 10000 },
  );
  const port = /^127\.0\.0\.1:(\d+)$/.exec(docker('port', ownedId, '6379/tcp'))?.[1];
  if (!port) {
    throw new Error('Redis must bind only on loopback');
  }
  url = 'redis://127.0.0.1:' + port;
  provider = await fixture.startAuthFixture([account], undefined, {
    origin: app,
    deliver: (_email, link) => {
      recovery = new URLSearchParams(new URL(link).hash.slice(1)).get('token_hash') ?? '';
    },
  });
  started = true;
  vi.stubEnv('ERP_WEB_ORIGIN', app);
  vi.stubEnv('ERP_WEB_AUTH_ORIGIN', provider.origin);
  vi.stubEnv('ERP_WEB_API_ORIGIN', provider.origin);
  vi.stubEnv('ERP_WEB_AUTH_PUBLISHABLE_KEY', 'synthetic');
  vi.stubEnv('ERP_WEB_SYNTHETIC', '1');
  vi.stubEnv('ERP_WEB_SESSION_STORE', 'redis');
  vi.stubEnv('ERP_WEB_SESSION_REDIS_URL', url);
  vi.stubEnv('ERP_WEB_SESSION_ENCRYPTION_KEY', secret);
}, 120000);
afterEach(() => {
  jar.clear();
  if (started) {
    provider.release();
  }
  for (const c of connections) {
    c.disconnect();
  }
  connections.clear();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (ownedId && /^[a-f0-9]{64}$/.test(ownedId)) {
    docker('stop', '--time', '2', ownedId);
  } else if (
    attempted &&
    docker('ps', '--filter', 'name=^/' + instance + '$', '--format', '{{.Names}}') === instance
  ) {
    // If the Docker CLI timed out after the daemon started the container,
    // target only the unique name generated for this test invocation.
    docker('stop', '--time', '2', instance);
  }
  if (started) {
    await provider.close();
  }
});

async function replica() {
  vi.resetModules();
  const sessions = await import('../../apps/web/src/shared/server/session.js');
  const { sessionStore } = await import('../../apps/web/src/shared/server/redis-sessions.js');
  const store = sessionStore();
  if (store) {
    connections.add(store);
  }
  return { ...sessions, store };
}

describe('Replica-independent web sessions with disposable Redis and local Auth', () => {
  it('keeps the single-process profile when Redis settings are absent', async () => {
    vi.stubEnv('ERP_WEB_SESSION_STORE', undefined);
    vi.stubEnv('ERP_WEB_SESSION_REDIS_URL', undefined);
    vi.stubEnv('ERP_WEB_SESSION_ENCRYPTION_KEY', undefined);
    try {
      const local = await replica();
      expect(local.store).toBeUndefined();
      const login = await local.signIn(account.email, fixture.password);
      expect(login).toBeTruthy();
      const session = await local.currentSession();
      expect(session?.generation).toBe(login?.generation);
      expect(await local.logout(login?.generation ?? null)).toBe(true);
      expect(await local.currentSession()).toBeNull();
    } finally {
      vi.stubEnv('ERP_WEB_SESSION_STORE', 'redis');
      vi.stubEnv('ERP_WEB_SESSION_REDIS_URL', url);
      vi.stubEnv('ERP_WEB_SESSION_ENCRYPTION_KEY', secret);
    }
  });

  it('resumes after restart, coordinates concurrent refresh and invalidates on remote logout', async () => {
    const first = await replica();
    const login = await first.signIn(account.email, fixture.password);
    expect(login).toBeTruthy();
    first.store?.disconnect();
    const a = await replica();
    const b = await replica();
    expect(provider.hold('refresh')).toBe(true);
    const refreshing = a.currentSession();
    await vi.waitFor(
      () => {
        expect(provider.pending()).toBe(true);
      },
      { timeout: 4000 },
    );
    const pending = b.currentSession();
    await delay(120);
    provider.release();
    const [one, two] = await Promise.all([refreshing, pending]);
    if (!one || !two) {
      throw new Error('Session lost on replica change');
    }
    expect(one.generation).toBe(login?.generation);
    expect(one.token === two.token).toBe(true);
    const keys = cli('keys', '*:data').split('\n');
    expect(keys).toHaveLength(1);
    const dump = cli('hgetall', keys[0] ?? '');
    for (const value of [
      one.handle,
      one.token,
      one.entry.auth.refresh_token,
      account.id,
      account.email,
      one.generation,
    ]) {
      expect(dump.includes(value)).toBe(false);
    }
    expect(await b.logout('stale-generation')).toBe(false);
    expect(await b.logout(two.generation)).toBe(true);
    expect(await a.isCurrentSession(one)).toBe(false);
    expect(await a.currentSession()).toBeNull();
  });

  it.each(['refresh', 'verify'])('logout wins against delayed %s', async (kind) => {
    const a = await replica(),
      b = await replica();
    const login = await a.signIn(account.email, fixture.password);
    if (!login) {
      throw new Error('Sign-in failed');
    }
    expect(provider.hold(kind)).toBe(true);
    const delayed =
      kind === 'refresh'
        ? a.currentSession()
        : (async () => {
            const session = await a.currentSession();
            if (!session) {
              throw new Error('No session');
            }
            const enrolled = await a.authenticator(session, 'enrol');
            if (!enrolled?.factorId) {
              throw new Error('No factor');
            }
            return a.authenticator(session, 'verify', {
              factorId: enrolled.factorId,
              code: fixture.verificationCode,
            });
          })();
    await vi.waitFor(
      () => {
        expect(provider.pending()).toBe(true);
      },
      { timeout: 4000 },
    );
    const handle = jar.get('erp-loopback-workspace');
    expect(await b.logout(login.generation)).toBe(true);
    provider.release();
    expect((await delayed) === null).toBe(true);
    if (handle) {
      jar.set('erp-loopback-workspace', handle);
    }
    expect(await b.currentSession()).toBeNull();
  });

  it('enforces isolation, expiry, and fail-closed writer fencing with two separate clients', async () => {
    const a = await replica(),
      b = await replica();
    const { RedisSessions } = await import('../../apps/web/src/shared/server/redis-sessions.js');
    const settings = { app: app + '1', auth: provider.origin, synthetic: true, desktop: false };
    const foreign = new RedisSessions(url, secret, settings);
    connections.add(foreign);
    if (!a.store || !b.store) {
      throw new Error('Missing Redis');
    }
    const start = await a.store.startLogin();
    const data = {
      generation: randomUUID(),
      subject: randomUUID(),
      end: start + 700,
      auth: { access_token: randomUUID(), refresh_token: randomUUID() },
    };
    const handle = randomUUID();
    expect(await a.store.create(handle, data, start)).toBe(true);
    expect(await foreign.read(handle)).toBeNull();
    expect(await b.store.read(handle, 'owner')).toEqual(data);
    expect(await a.store.commit(handle, 'other', data)).toBe(false);
    // The VM clock that controls expiry may diverge from the host timer.
    // Check the same Redis clock used by the script before exercising commit.
    const clock = a.store;
    await vi.waitFor(
      async () => {
        expect(await clock.startLogin()).toBeGreaterThanOrEqual(data.end);
      },
      { timeout: 5000, interval: 80 },
    );
    expect(await b.store.commit(handle, 'owner', data)).toBe(false);
    expect(await a.store.read(handle)).toBeNull();
    expect(() => new RedisSessions('redis://example.invalid', secret, settings)).toThrow(
      'Authentication service unavailable',
    );
    expect(() => new RedisSessions(url, secret, { ...settings, synthetic: false })).toThrow(
      'Authentication service unavailable',
    );
    expect(() => new RedisSessions(url, 'bad', settings)).toThrow(
      'Authentication service unavailable',
    );
    const unavailable = new RedisSessions('redis://127.0.0.1:1', secret, settings);
    connections.add(unavailable);
    await expect(unavailable.read('bogus')).rejects.toThrow('Authentication service unavailable');
  });

  it('rejects a modified encrypted record and partial settings without a memory fallback', async () => {
    const a = await replica();
    const login = await a.signIn(account.email, fixture.password);
    expect(!!login).toBe(true);
    const key = cli('keys', '*:data');
    const id = cli('hkeys', key);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    cli('hset', key, id, randomBytes(96).toString('base64url'));
    await expect(a.currentSession()).rejects.toThrow('Authentication service unavailable');
    vi.stubEnv('ERP_WEB_SESSION_STORE', 'memory');
    try {
      await expect(replica()).rejects.toThrow('Authentication service unavailable');
    } finally {
      vi.stubEnv('ERP_WEB_SESSION_STORE', 'redis');
    }
  });

  it('shares the admission limit across replicas without evicting active sessions', async () => {
    const { RedisSessions, sessionLimit } =
      await import('../../apps/web/src/shared/server/redis-sessions.js');
    const options = {
      app: 'http://127.0.0.1:3171',
      auth: provider.origin,
      synthetic: true,
      desktop: false,
    };
    const a = new RedisSessions(url, secret, options);
    const b = new RedisSessions(url, secret, options);
    connections.add(a);
    connections.add(b);
    const timestamp = await a.startLogin();
    const data = {
      generation: randomUUID(),
      subject: randomUUID(),
      end: timestamp + 60000,
      auth: { access_token: randomUUID(), refresh_token: randomUUID() },
    };
    const handles = Array.from({ length: sessionLimit }, () => randomUUID());
    for (let i = 0; i < sessionLimit; i += 50) {
      const batch = await Promise.all(
        handles.slice(i, i + 50).map((handle) => a.create(handle, data, timestamp)),
      );
      expect(batch.every(Boolean)).toBe(true);
    }
    const first = handles[0];
    if (!first) {
      throw new Error('No sessions');
    }
    await expect(b.create(randomUUID(), data, timestamp)).rejects.toMatchObject({
      stage: 'capacity',
    });
    expect(await b.active(first)).toBe(true);
    expect(await b.create(randomUUID(), data, timestamp, first)).toBe(true);
    expect(await a.active(first)).toBe(false);
    await a.revokeSubject(data.subject);
  });

  it('invalidates every active browser for the recovered identity and fences delayed sign-ins', async () => {
    const a = await replica(),
      b = await replica();
    const login = await a.signIn(account.email, fixture.password);
    const one = await a.currentSession();
    jar.clear();
    const second = await b.signIn(account.email, fixture.password);
    const two = await b.currentSession();
    if (!login || !second || !one || !two || !a.store) {
      throw new Error('Missing session');
    }
    const started = await a.store.startLogin();
    await a
      .authClient()
      .auth.resetPasswordForEmail(account.email, { redirectTo: app + '/reset-password' });
    expect(!!recovery).toBe(true);
    const input = { tokenHash: recovery, password: randomBytes(32).toString('base64url') };
    expect(await b.completeRecovery(input)).toBeNull();
    expect(await b.completeRecovery(input)).toBe('PASSWORD_LINK_INVALID');
    expect(await a.isCurrentSession(one)).toBe(false);
    expect(await b.isCurrentSession(two)).toBe(false);
    expect(await a.store.create(randomUUID(), one.entry, started)).toBe(false);
  });
});
