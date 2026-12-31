// The API listens only on the container's loopback.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const env = process.env;
const site = env.ERP_SUBSCRIBER_ORIGIN;
const auth = env.SUPABASE_URL;
const api = 'http://127.0.0.1:3001';
const desktop = env.ERP_SUBSCRIBER_LOCAL_SUPABASE === '1';
if (
  (desktop
    ? site !== 'http://127.0.0.1:54877' ||
      auth !== 'https://puwoukgphqxbwalfsseq.supabase.co' ||
      env.RAILWAY_ENVIRONMENT ||
      env.ERP_SUBSCRIBER_RESEND_KEY ||
      !env.ERP_SUPABASE_CA_B64
    : !/^https:\/\/[a-z0-9-]+\.up\.railway\.app$/.test(site ?? '')) ||
  !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(auth ?? '') ||
  !env.SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_') ||
  !env.SUPABASE_SERVICE_ROLE_KEY ||
  (!desktop && !env.ERP_SUBSCRIBER_EMAIL_FROM) ||
  !env.MASTER_ENTRY_PROFILE_KEY ||
  !env.DATABASE_URL ||
  env.PLATFORM_TEST_UNTIL ||
  env.ERP_SUBSCRIPTIONS_LOCAL ||
  env.PLATFORM_TEST_PROFILE ||
  env.NODE_ENV !== 'production'
)
  throw Error('Incomplete or invalid subscriber deployment.');
const project = new URL(auth).hostname.split('.')[0];
const db = new URL(env.DATABASE_URL);
if (
  ['pnipvspmywinnbnwzhkf', 'pkfvrkrfwrmtxeeaxzsg'].includes(project) ||
  db.port !== '5432' ||
  !(
    (db.hostname === 'db.' + project + '.supabase.co' && db.username === 'erp_app_runtime') ||
    (db.hostname.endsWith('.pooler.supabase.com') && db.username === 'erp_app_runtime.' + project)
  )
)
  throw Error('The dedicated subscriber database and Auth project must match.');
const shared = {
  ...(desktop && { ERP_SUBSCRIBER_LOCAL_SUPABASE: '1' }),
  PATH: env.PATH,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  TZ: 'Asia/Kuala_Lumpur',
};
const processes = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of processes) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of processes) child.kill('SIGKILL');
  }, 8000).unref();
}
function start(path, variables) {
  const child = spawn(process.execPath, [path], {
    stdio: 'inherit',
    env: { ...shared, ...variables },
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
const certificate = '/tmp/subscriber-root.crt';
if (env.ERP_SUPABASE_CA_B64)
  writeFileSync(certificate, Buffer.from(env.ERP_SUPABASE_CA_B64, 'base64'), { mode: 0o600 });
start('api/dist/main.js', {
  HOST: '127.0.0.1',
  PORT: '3001',
  DATABASE_URL: env.DATABASE_URL,
  DATABASE_POOL_MAX: '5',
  ...(desktop && env.ERP_CLIENT_CONNECTORS
    ? { ERP_CLIENT_CONNECTORS: env.ERP_CLIENT_CONNECTORS }
    : {}),
  ...(env.ERP_SUPABASE_CA_B64 ? { DATABASE_SSL_ROOT_CERT_PATH: certificate } : {}),
  SUPABASE_URL: auth,
  SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
  SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
  SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
  MFA_ENFORCEMENT_MODE: 'enforced',
  INVITATION_DELIVERY_MODE: 'supabase_admin',
  CORS_ALLOWED_ORIGINS: site,
  MASTER_ENTRY_PROFILE_KEY: env.MASTER_ENTRY_PROFILE_KEY,
  ERP_SUBSCRIPTIONS_HOSTED: '1',
  ERP_SUBSCRIBER_ORIGIN: site,
  ERP_SUBSCRIBER_RESEND_KEY: env.ERP_SUBSCRIBER_RESEND_KEY,
  ERP_SUBSCRIBER_EMAIL_FROM: env.ERP_SUBSCRIBER_EMAIL_FROM,
});
let ready = false;
for (let n = 0; n < 45 && !stopping; n++) {
  const response = await fetch(api + '/api/v1/health/ready', {
    signal: AbortSignal.timeout(4000),
  }).catch(() => undefined);
  await response?.body?.cancel();
  if (response?.ok) {
    ready = true;
    break;
  }
  await delay(1000);
}
if (!ready) stop(1);
else if (!stopping)
  start('web/apps/web/server.js', {
    HOSTNAME: '0.0.0.0',
    PORT: env.PORT || '3000',
    ERP_WEB_ORIGIN: site,
    ERP_WEB_AUTH_ORIGIN: auth,
    ERP_WEB_API_ORIGIN: api,
    ERP_WEB_AUTH_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
    ERP_WEB_USERNAME_DOMAIN: 'subscriber.serimechan.localhost',
    ERP_WEB_PASSWORD_MIN_LENGTH: '12',
    ERP_SUBSCRIBER_RELAY: '1',
  });
