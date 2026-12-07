import { Client, type SFTPWrapper, type Stats, type FileEntry, type ConnectConfig } from 'ssh2';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { BSP_MAX_BYTES, bspFileName, type BspFeed, type bspAttempt } from '@erp/contracts';
type Outcome = ReturnType<typeof bspAttempt.parse>['outcome'];
type Observe = (status: Outcome, name?: string) => Promise<void>;
interface Delivery {
  name: string;
  bytes: string;
  modified: number;
  marker: string | null;
}
export type ApprovedDestination = Pick<
  BspFeed,
  | 'publisher'
  | 'agency'
  | 'feed'
  | 'host'
  | 'port'
  | 'directory'
  | 'fingerprint'
  | 'secretRef'
  | 'authMode'
>;
export function approvedBspEndpoint(feed: BspFeed, binding: ApprovedDestination) {
  const keys = [
    'publisher',
    'agency',
    'feed',
    'host',
    'port',
    'directory',
    'fingerprint',
    'secretRef',
    'authMode',
  ] as const;
  return keys.every((key) => typeof binding[key] !== 'undefined' && binding[key] === feed[key]);
}
function call<T>(
  signal: AbortSignal,
  invoke: (cb: (err: Error | undefined | null, value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Transfer ended'));
      return;
    }
    const fail = () => {
      cleanup();
      reject(new Error('Transfer ended'));
    };
    const timer = setTimeout(fail, 4000);
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
    };
    signal.addEventListener('abort', fail, { once: true });
    try {
      invoke((err, value) => {
        cleanup();
        if (err) reject(err);
        else resolve(value);
      });
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : new Error('SFTP operation failed'));
    }
  });
}
class FileProblem extends Error {
  constructor(readonly outcome: Outcome) {
    super(outcome);
  }
}
async function read(s: SFTPWrapper, path: string, limit: number, transfer: AbortSignal) {
  if (
    (await call<string>(transfer, (cb) => {
      s.realpath(path, cb);
    })) !== path
  )
    throw new FileProblem('unsafe-file');
  const stat = () =>
    call<Stats>(transfer, (cb) => {
      s.lstat(path, cb);
    });
  const before = await stat();
  if (!before.isFile()) throw new FileProblem('unsafe-file');
  if (before.size > limit) throw new FileProblem('too-large');
  const handle = await call<Buffer>(transfer, (cb) => {
    s.open(path, 'r', cb);
  });
  try {
    const current = await call<Stats>(transfer, (cb) => {
      s.fstat(handle, cb);
    });
    if (!current.isFile() || current.size !== before.size || current.mtime !== before.mtime)
      throw new FileProblem('file-changing');
    const data = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < data.length) {
      const n = await call<number>(transfer, (cb) => {
        s.read(handle, data, offset, Math.min(16384, data.length - offset), offset, cb);
      });
      if (!n) throw new FileProblem('file-changing');
      offset += n;
    }
    const after = await stat();
    if (!after.isFile() || after.size !== before.size || after.mtime !== before.mtime)
      throw new FileProblem('file-changing');
    return { data, mtime: after.mtime };
  } finally {
    await call<undefined>(transfer, (cb) => {
      s.close(handle, (err) => {
        cb(err, undefined);
      });
    });
  }
}

interface Poll {
  cursor: string;
  session: 'healthy' | 'interrupted' | 'blocked' | 'cancelled';
}

export async function receiveBsp(
  feed: BspFeed,
  approved: ApprovedDestination,
  auth: Pick<ConnectConfig, 'username' | 'privateKey' | 'passphrase' | 'password'>,
  observe: Observe,
  deliver: (file: Delivery) => Promise<void>,
  cursor = '',
  signal?: AbortSignal,
) {
  const poll = (session: Poll['session']): Poll => ({ cursor, session });
  if (!feed.enabled) return poll('cancelled');
  if (!approvedBspEndpoint(feed, approved) || !auth.username || !feed.fingerprint) {
    await observe('config-invalid');
    return poll('blocked');
  }
  const client = new Client();
  let wrongKey = false;

  const lifetime = new AbortController();
  const transfer = lifetime.signal;
  client.once('close', () => {
    lifetime.abort();
  });
  const stop = () => {
    lifetime.abort();
    client.destroy();
  };
  const timer = setTimeout(stop, 30000);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (signal?.aborted) return poll('cancelled');
    const s = await new Promise<SFTPWrapper>((resolve, reject) => {
      client.on('error', (e: Error & { level?: string }) => {
        lifetime.abort();
        reject(
          new FileProblem(
            wrongKey
              ? 'host-key-failed'
              : e.level === 'client-authentication'
                ? 'auth-failed'
                : 'interrupted',
          ),
        );
      });
      client.once('close', () => {
        reject(new FileProblem(wrongKey ? 'host-key-failed' : 'interrupted'));
      });
      client.once('ready', () =>
        client.sftp((e, sftp) => {
          if (e) reject(e);
          else resolve(sftp);
        }),
      );
      client.connect({
        ...auth,
        host: feed.host,
        port: feed.port,
        readyTimeout: 5000,
        hostVerifier: (key: Buffer) => {
          const actual =
            'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
          wrongKey = actual !== feed.fingerprint;
          return !wrongKey;
        },
      });
    });
    await observe('connected');
    if (
      (await call<string>(transfer, (cb) => {
        s.realpath(feed.directory, cb);
      })) !== feed.directory
    )
      throw new FileProblem('unsafe-file');
    const handle = await call<Buffer>(transfer, (cb) => {
      s.opendir(feed.directory, cb);
    });
    const names: string[] = [];
    let seen = 0;
    try {
      for (;;) {
        const chunk = await call<FileEntry[] | false>(transfer, (cb) => {
          s.readdir(handle, (err, entries) => {
            if ((err as { code?: number } | undefined)?.code === 1) cb(null, false);
            else cb(err, entries);
          });
        });
        if (!chunk) break;
        seen += Math.max(1, chunk.length);
        if (seen > 4096) throw new FileProblem('directory-limit');
        for (const entry of chunk)
          if (
            entry.filename.endsWith(feed.suffix) &&
            bspFileName.safeParse(entry.filename).success &&
            entry.attrs.mtime >= Date.now() / 1000 - feed.overlapDays * 86400
          )
            names.push(entry.filename);
      }
    } finally {
      await call<undefined>(transfer, (cb) => {
        s.close(handle, (err) => {
          cb(err, undefined);
        });
      });
    }
    names.sort();
    const batch = [...names.filter((n) => n > cursor), ...names.filter((n) => n <= cursor)].slice(
      0,
      8,
    );
    for (const name of batch) {
      const path = posix.join(feed.directory, name);
      try {
        const { data, mtime } = await read(s, path, BSP_MAX_BYTES, transfer);
        if (!data.length) throw new FileProblem('incomplete');
        let marker: string | null = null;
        if (feed.completion === 'sha256-marker') {
          try {
            marker = (await read(s, path + '.sha256', 96, transfer)).data.toString('ascii').trim();
          } catch (e) {
            if ((e as { code?: number }).code !== 2) throw e;
          }
          if (marker !== null && marker !== createHash('sha256').update(data).digest('hex'))
            throw new FileProblem('file-changing');
        }
        try {
          await deliver({ name, bytes: data.toString('base64'), modified: mtime, marker });
        } catch {
          throw new FileProblem('storage-unavailable');
        }
      } catch (e) {
        if (e instanceof FileProblem) await observe(e.outcome, name);
        else if ([2, 3].includes((e as { code?: number }).code ?? -1))
          await observe('unsafe-file', name);
        else {
          cursor = name;
          await observe('interrupted', name);
          return poll('interrupted');
        }
      }
      cursor = name;
      if (transfer.aborted) {
        await observe('interrupted', name);
        return poll('interrupted');
      }
    }
    return poll('healthy');
  } catch (e) {
    const outcome = e instanceof FileProblem ? e.outcome : 'interrupted';
    await observe(outcome);
    return poll(outcome === 'interrupted' ? 'interrupted' : 'blocked');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    client.destroy();
  }
}
