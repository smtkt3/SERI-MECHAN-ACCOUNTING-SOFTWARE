import { watch } from 'node:fs';
import { mkdir, opendir, open, readFile, realpath, stat, lstat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseIur } from './parse.mjs';

// Run on the computer that can read the Sabre spool. Credentials belong to a
// dedicated ERP relay identity. Only the bounded, parsed summary leaves it.
const env = process.env;
if (!env.SABRE_IUR_FOLDER || !env.SABRE_IUR_STATE || !env.SABRE_IUR_RELAY)
  throw new Error('Set SABRE_IUR_FOLDER, SABRE_IUR_STATE and SABRE_IUR_RELAY.');
let relay;
try {
  relay = JSON.parse(env.SABRE_IUR_RELAY);
} catch {
  throw new Error('Invalid ERP relay settings.');
}
for (const key of ['authOrigin', 'apiOrigin']) {
  const url = new URL(relay[key]);
  if (
    url.origin !== relay[key] ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    throw new Error('Use an exact HTTPS origin or local loopback during testing.');
}
for (const key of ['tenantId', 'companyId', 'email', 'password', 'publishableKey'])
  if (typeof relay[key] !== 'string' || !relay[key])
    throw new Error('Incomplete ERP relay settings.');
const root = await realpath(env.SABRE_IUR_FOLDER);
const inside = (parent, file) => {
  const relative = path.relative(parent, file);
  return (
    !relative ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
};
const stateBase = path.resolve(env.SABRE_IUR_STATE);
if (inside(root, stateBase)) throw new Error('Store bridge checkpoints outside the Sabre folder.');
await mkdir(stateBase, { recursive: true, mode: 0o700 });
if (inside(root, await realpath(stateBase)))
  throw new Error('Store bridge checkpoints outside the Sabre folder.');
const streamKey = createHash('sha256')
  .update(
    JSON.stringify([
      root,
      relay.apiOrigin,
      relay.authOrigin,
      relay.tenantId,
      relay.companyId,
      relay.email,
    ]),
  )
  .digest('hex');
const state = path.join(stateBase, streamKey);
await mkdir(state, { recursive: true, mode: 0o700 });
const cutoffFile = path.join(state, 'start');
const configuredStart = env.SABRE_IUR_FROM;
if (configuredStart && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(configuredStart))
  throw new Error('Use a UTC ISO timestamp for SABRE_IUR_FROM.');
try {
  await writeFile(cutoffFile, new Date().toISOString(), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const cutoff = Date.parse(configuredStart || (await readFile(cutoffFile, 'utf8')));
if (!Number.isFinite(cutoff)) throw new Error('Invalid IUR import start time.');
let bearer;
const request = (url, headers, body) =>
  fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers,
    body: JSON.stringify(body),
  });
async function deliver(record) {
  if (!bearer || bearer.until <= Date.now()) {
    const auth = await request(
      relay.authOrigin + '/auth/v1/token?grant_type=password',
      { apikey: relay.publishableKey, 'content-type': 'application/json' },
      { email: relay.email, password: relay.password },
    );
    if (!auth.ok) throw new Error('auth ' + auth.status);
    const token = await auth.json();
    if (typeof token.access_token !== 'string' || !Number.isFinite(token.expires_in))
      throw new Error('Invalid session');
    bearer = { value: token.access_token, until: Date.now() + (token.expires_in - 20) * 1000 };
  }
  const response = await request(
    relay.apiOrigin + '/api/v1/travel/ticketing/iur/receive',
    {
      authorization: 'Bearer ' + bearer.value,
      'content-type': 'application/json',
      'x-tenant-id': relay.tenantId,
      'x-company-id': relay.companyId,
    },
    record,
  );
  if (response.status === 401) bearer = undefined;
  if (!response.ok) throw new Error('intake ' + response.status);
  const ack = await response.json();
  if (!/^[0-9a-f-]{36}$/i.test(ack.id ?? '')) throw new Error('Invalid acknowledgement');
}
const seen = new Map();
const due = new Map();
const allowed = (name) => /\.(?:txt|iur)$/i.test(name);
function schedule(file) {
  if (inside(root, file) && allowed(file)) due.set(file, Date.now() + 450);
}
async function scan(directory = root) {
  for await (const entry of await opendir(directory)) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await scan(file);
    else if (entry.isFile() && allowed(file) && !due.has(file)) due.set(file, Date.now());
  }
}
async function consume(file) {
  if ((await lstat(file)).isSymbolicLink() || !inside(root, await realpath(file))) return;
  const snapshot = await stat(file);
  const stamp = snapshot.size + '/' + snapshot.mtimeMs + '/' + snapshot.ctimeMs;
  if (!snapshot.isFile() || snapshot.mtimeMs < cutoff || seen.get(file) === stamp) return;
  if (!snapshot.size || snapshot.size > 1048576) throw new Error('size');
  if (Date.now() - snapshot.mtimeMs < 450) {
    schedule(file);
    return;
  }
  const handle = await open(file, 'r');
  const bytes = Buffer.alloc(snapshot.size);
  try {
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    const after = await handle.stat();
    if (
      count !== bytes.length ||
      snapshot.size !== after.size ||
      snapshot.mtimeMs !== after.mtimeMs ||
      snapshot.ctimeMs !== after.ctimeMs
    ) {
      schedule(file);
      return;
    }
  } finally {
    await handle.close();
  }
  const record = parseIur(bytes);
  const mark = path.join(state, record.digest + '.ok');
  try {
    await stat(mark);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await deliver(record);
    await writeFile(mark, '', { mode: 0o600 });
    process.stdout.write('IUR acknowledged ' + record.digest.slice(0, 12) + '\n');
  }
  seen.set(file, stamp);
}
let watcher;
function attach() {
  watcher = watch(root, { recursive: true }, (_event, name) => {
    if (name) schedule(path.resolve(root, name.toString()));
  });
  watcher.on('error', () => {
    watcher.close();
    watcher = undefined;
  });
}
let nextScan = 0;
process.stdout.write('Watching for Sabre IUR files.\n');
for (;;) {
  if (Date.now() >= nextScan) {
    nextScan = Date.now() + 60000;
    if (!watcher) {
      try {
        attach();
      } catch {
        process.stderr.write('IUR file notifications unavailable. Using directory scans.\n');
      }
    }
    try {
      await scan();
    } catch {
      process.stderr.write('IUR folder unavailable. Retrying.\n');
    }
  }
  for (const [file, time] of due) {
    if (time > Date.now()) continue;
    due.delete(file);
    try {
      await consume(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      const reason = /^(?:auth|intake) \d{3}$/.test(error.message)
        ? error.message
        : 'file or connection unavailable';
      process.stderr.write('IUR delivery pending (' + reason + ').\n');
      due.set(file, Date.now() + 10000);
    }
  }
  await delay(100);
}
