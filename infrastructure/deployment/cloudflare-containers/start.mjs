import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { children } from './profile.mjs';

const { api, web } = children(process.env);
const certificate = new X509Certificate(Buffer.from(process.env.ERP_SUPABASE_CA_B64, 'base64'));
if (!certificate.ca) throw new Error('Expected a staging CA.');
writeFileSync(api.DATABASE_SSL_ROOT_CERT_PATH, certificate.toString(), { mode: 0o600, flag: 'wx' });
const processes = new Set();
let stopping = false;
function stop(status) {
  if (stopping) return;
  stopping = true;
  process.exitCode = status;
  for (const p of processes) p.kill('SIGTERM');
  setTimeout(() => {
    for (const p of processes) p.kill('SIGKILL');
  }, 8000).unref();
}
function start(path, env) {
  const child = spawn(process.execPath, [path], {
    env: { PATH: process.env.PATH, ...env },
    stdio: 'inherit',
  });
  processes.add(child);
  child.once('error', () => stop(1));
  child.once('exit', () => {
    processes.delete(child);
    stop(1);
  });
}

process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
start('api/dist/main.js', api);
const end = Date.now() + 24000;
while (!stopping) {
  const ready = await fetch(web.ERP_WEB_API_ORIGIN + '/api/v1/health/ready', {
    signal: AbortSignal.timeout(4000),
    redirect: 'error',
  }).catch(() => undefined);
  await ready?.body?.cancel();
  if (ready?.ok && !stopping) {
    start('web/apps/web/server.js', web);
    break;
  }
  if (Date.now() >= end) stop(1);
  else await delay(500);
}
