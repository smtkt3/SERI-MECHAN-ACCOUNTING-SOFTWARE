import 'server-only';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Redis, type RedisOptions } from 'ioredis';
import { z } from 'zod';
import { AuthDependencyFailure } from './request-trace';
import { webSettings } from './settings';

export const sessionLifetimeSeconds = 8 * 60 * 60;
export const sessionLimit = 1000;

const record = z.strictObject({
  auth: z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_at: z.int().optional(),
  }),
  generation: z.string().min(1),
  subject: z.string().min(1),
  end: z.int().positive(),
});
export type SessionRecord = z.output<typeof record>;

// All keys share one hash slot. Each Redis operation is atomic. A crashed refresh
// leaves a fenced entry that expires instead of reusing a possibly rotated token.
// Keep the subject scan bounded by the same cap as the in-process session store.
const script = `
local data, subjects, ends, writers, reset = unpack(KEYS)
local op, id, arg, value = unpack(ARGV)
local clock = redis.call('TIME')
local now = tonumber(clock[1])*1000 + math.floor(tonumber(clock[2])/1000)
local function remove(k)
  redis.call('HDEL', data, k)
  redis.call('HDEL', subjects, k)
  redis.call('HDEL', writers, k)
  redis.call('ZREM', ends, k)
end
if op == 'start' then return now end
if op == 'reset' then
  redis.call('SET', reset, now, 'PX', 120000)
  local entries = redis.call('HGETALL', subjects)
  for i=1,#entries,2 do
    if entries[i+1] == id then remove(entries[i]) end
  end
  return 1
end
if op == 'create' then
  local started = tonumber(ARGV[5])
  local expiry = tonumber(ARGV[6])
  if started <= tonumber(redis.call('GET', reset) or 0) or started < now-60000 or
     started > now or expiry <= now or expiry > now+${String(sessionLifetimeSeconds * 1000)} then return 0 end
  for _,k in ipairs(redis.call('ZRANGEBYSCORE', ends, '-inf', now)) do remove(k) end
  if ARGV[7] ~= '' then remove(ARGV[7]) end
  if redis.call('ZCARD', ends) >= ${String(sessionLimit)} then return -1 end
  if redis.call('HSETNX', data, id, value) == 0 then return 0 end
  redis.call('HSET', subjects, id, arg)
  redis.call('ZADD', ends, expiry, id)
  for _,k in ipairs({data, subjects, ends}) do redis.call('EXPIRE',k,${String(sessionLifetimeSeconds)}) end
  return 1
end
local current = redis.call('HGET', data, id)
if not current then return false end
local writer = redis.call('HGET', writers, id)
if tonumber(redis.call('ZSCORE', ends, id) or 0) <= now or
   (writer and tonumber(string.match(writer, "^%d+")) <= now) then
  remove(id)
  return false
end
if op == 'take' then remove(id) return current end
if op == 'peek' then return current end
if op == 'active' then return 1 end
if op == 'commit' then
  if not writer or string.match(writer, ":(.+)$") ~= arg then return false end
  redis.call('HSET',data,id,value)
  redis.call('HDEL',writers,id)
  return 1
end
if writer then return 'busy' end
if op == 'claim' then
  redis.call('HSET',writers,id,tostring(now+35000)..":"..arg)
  redis.call('EXPIRE',writers,${String(sessionLifetimeSeconds)})
end
return current
`;

function connection(raw: string, local: boolean): RedisOptions {
  const url = new URL(raw);
  const secure = url.protocol === 'rediss:';
  if (
    !url.hostname ||
    url.search ||
    url.hash ||
    !/^\/?\d*$/.test(url.pathname) ||
    (local ? url.hostname !== '127.0.0.1' : !secure || !url.password) ||
    (!secure && url.protocol !== 'redis:')
  ) {
    throw new Error('Invalid web session transport');
  }
  return {
    host: url.hostname,
    port: Number(url.port || '6379'),
    db: Number(url.pathname.slice(1) || '0'),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    ...(secure && { tls: { servername: url.hostname, rejectUnauthorized: true } }),
    lazyConnect: true,
    connectTimeout: 2000,
    commandTimeout: 2000,
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  };
}

function failure() {
  return new AuthDependencyFailure('sessions');
}

class SessionConnection extends Redis {
  // ioredis sends the script once per connection and then uses EVALSHA.
  declare webSession: (...args: (string | number)[]) => Promise<unknown>;

  constructor(options: RedisOptions) {
    super({ ...options, replyMapping: 'legacy' });
    this.defineCommand('webSession', { numberOfKeys: 5, lua: script });
  }
}

export class RedisSessions {
  private readonly options: RedisOptions;
  private readonly prefix: string;
  private readonly encryptionKey: Buffer;
  private readonly indexKey: Buffer;
  private client?: SessionConnection;
  private connecting?: Promise<void>;

  constructor(
    url: string,
    secret: string,
    settings: Pick<ReturnType<typeof webSettings>, 'app' | 'auth' | 'synthetic' | 'desktop'>,
  ) {
    try {
      const key = Buffer.from(secret, 'base64url');
      if (settings.desktop || key.length !== 32 || key.toString('base64url') !== secret) {
        throw failure();
      }
      this.options = connection(url, settings.synthetic);
      const derive = (purpose: string) => createHmac('sha256', key).update(purpose).digest();
      this.encryptionKey = derive('cipher:' + settings.auth + ':' + settings.app);
      this.indexKey = derive('index:' + settings.auth);
      this.prefix = 'erp:sessions:{' + this.digest('v1:' + settings.app) + '}:';
    } catch {
      throw failure();
    }
  }

  private digest(input: string) {
    return createHmac('sha256', this.indexKey).update(input).digest('hex');
  }

  private seal(id: string, data: SessionRecord) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, nonce);
    cipher.setAAD(Buffer.from(this.prefix + id));
    const encoded = cipher.update(
      JSON.stringify(
        record.parse({
          auth: data.auth,
          generation: data.generation,
          subject: data.subject,
          end: data.end,
        }),
      ),
    );
    return Buffer.concat([nonce, encoded, cipher.final(), cipher.getAuthTag()]).toString(
      'base64url',
    );
  }

  private open(id: string, result: unknown) {
    if (result === null) {
      return null;
    }
    try {
      if (typeof result !== 'string') {
        throw failure();
      }
      const data = Buffer.from(result, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(this.prefix + id));
      decipher.setAuthTag(data.subarray(-16));
      const decoded = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
      return record.parse(JSON.parse(decoded.toString()));
    } catch {
      throw failure();
    }
  }

  disconnect() {
    this.client?.disconnect();
    this.client = undefined;
  }

  private async run(op: string, id = '', arg = '', value = '', ...extra: (number | string)[]) {
    try {
      if (!this.client || this.client.status === 'end') {
        const client = new SessionConnection(this.options);
        client.on('error', () => {
          /* Returned commands surface a sanitized error. */
        });
        this.client = client;
        this.connecting = client.connect();
      }
      await this.connecting;
      const subject = op === 'create' ? arg : id;
      const keys = ['data', 'subjects', 'ends', 'writers', 'reset:' + subject].map(
        (key) => this.prefix + key,
      );
      return await this.client.webSession(...keys, op, id, arg, value, ...extra);
    } catch {
      throw failure();
    }
  }

  async startLogin() {
    const started = await this.run('start');
    if (typeof started !== 'number') {
      throw failure();
    }
    return started;
  }

  async create(handle: string, entry: SessionRecord, started: number, old?: string) {
    const id = this.digest(handle);
    const result = await this.run(
      'create',
      id,
      this.digest('user:' + entry.subject),
      this.seal(id, entry),
      started,
      entry.end,
      old ? this.digest(old) : '',
    );
    if (result === -1) {
      throw new AuthDependencyFailure('capacity');
    }
    return result === 1;
  }

  async revokeSubject(subject: string) {
    await this.run('reset', this.digest('user:' + subject));
  }

  async active(handle: string) {
    return (await this.run('active', this.digest(handle))) === 1;
  }

  async take(handle: string) {
    const id = this.digest(handle);
    return this.open(id, await this.run('take', id));
  }

  // Sign-out invalidates the handle immediately even during provider rotation.
  // Generations never change in place. Handles are random and never reused.
  async logout(handle: string, generation: string) {
    const id = this.digest(handle);
    const entry = this.open(id, await this.run('peek', id));
    return entry?.generation === generation ? this.take(handle) : null;
  }

  async read(handle: string, claim?: string) {
    const id = this.digest(handle);
    const until = performance.now() + 8500;
    for (;;) {
      const result = await this.run(claim ? 'claim' : 'read', id, claim);
      if (result !== 'busy') {
        return this.open(id, result);
      }
      if (performance.now() >= until) {
        throw failure();
      }
      await delay(75);
    }
  }

  async commit(handle: string, claim: string, entry: SessionRecord) {
    const id = this.digest(handle);
    return (await this.run('commit', id, claim, this.seal(id, entry))) === 1;
  }
}

// Configuration is immutable for the running process. Missing or invalid Redis
// settings must never switch an existing shared profile to in-process sessions.
let activeStore: RedisSessions | undefined;
export function sessionStore() {
  if (activeStore) {
    return activeStore;
  }
  const mode = process.env.ERP_WEB_SESSION_STORE;
  const url = process.env.ERP_WEB_SESSION_REDIS_URL;
  const key = process.env.ERP_WEB_SESSION_ENCRYPTION_KEY;
  if ((mode === undefined || mode === 'memory') && url === undefined && key === undefined) {
    return;
  }
  if (mode !== 'redis' || !url || !key) {
    throw failure();
  }
  activeStore = new RedisSessions(url, key, webSettings());
  return activeStore;
}
