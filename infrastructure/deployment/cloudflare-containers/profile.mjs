// The original (unbound) MY rehearsal still has its own host.
export const site = 'https://my-staging.seritrip.com';

export function stagingSite(kind) {
  switch (kind) {
    case undefined:
      return site;
    case 'MY':
      return 'https://my-private.seritrip.com';
    case 'BD':
      return 'https://bd-private.seritrip.com';
    case 'ADMIN':
      return 'https://admin-private.seritrip.com';
    default:
      return '';
  }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reserved = new Set(['pnipvspmywinnbnwzhkf', 'pkfvrkrfwrmtxeeaxzsg', 'puwoukgphqxbwalfsseq']);
export const stagingProject = (value) =>
  typeof value === 'string' && /^[a-z]{20}$/.test(value) && !reserved.has(value);
const required = [
  'STAGING_PROJECT',
  'SUPABASE_PUBLISHABLE_KEY',
  'DATABASE_URL',
  'ERP_SUPABASE_CA_B64',
  'MASTER_ENTRY_PROFILE_KEY',
  'ERP_WEB_SESSION_REDIS_URL',
  'ERP_WEB_SESSION_ENCRYPTION_KEY',
];

// Both the Worker and process launcher check the same allowlist. Do not leak URL parser errors.
export function containerEnv(env) {
  try {
    const project = env.STAGING_PROJECT;
    const db = new URL(env.DATABASE_URL);
    const redis = new URL(env.ERP_WEB_SESSION_REDIS_URL);
    const direct =
      db.hostname === 'db.' + project + '.supabase.co' && db.username === 'erp_app_runtime';
    const pooled =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname) &&
      db.username === 'erp_app_runtime.' + project;
    if (
      required.every((key) => typeof env[key] === 'string' && env[key].length > 0) &&
      stagingProject(project) &&
      /^sb_publishable_[\w-]+$/.test(env.SUPABASE_PUBLISHABLE_KEY) &&
      /^postgres(ql)?:$/.test(db.protocol) &&
      (direct || pooled) &&
      db.password &&
      db.port === '5432' &&
      db.pathname === '/postgres' &&
      !db.search &&
      !db.hash &&
      /^[0-9a-f]{64}$/i.test(env.MASTER_ENTRY_PROFILE_KEY) &&
      /^[A-Za-z0-9+/]+=*$/.test(env.ERP_SUPABASE_CA_B64) &&
      redis.protocol === 'rediss:' &&
      redis.hostname &&
      /^\/?\d*$/.test(redis.pathname) &&
      redis.password &&
      !redis.search &&
      !redis.hash &&
      /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(env.ERP_WEB_SESSION_ENCRYPTION_KEY)
    ) {
      const safe = Object.fromEntries(required.map((key) => [key, env[key]]));
      if (env.NATIVE_SITE === undefined) return safe;
      if (env.NATIVE_SITE === 'MY') return { ...safe, NATIVE_SITE: 'MY' };
      if (
        env.NATIVE_SITE === 'BD' &&
        uuid.test(env.ERP_PRIVATE_TENANT_ID) &&
        uuid.test(env.ERP_PRIVATE_COMPANY_ID) &&
        env.ERP_PRIVATE_TENANT_ID !== env.ERP_PRIVATE_COMPANY_ID
      ) {
        return {
          ...safe,
          NATIVE_SITE: 'BD',
          ERP_PRIVATE_TENANT_ID: env.ERP_PRIVATE_TENANT_ID,
          ERP_PRIVATE_COMPANY_ID: env.ERP_PRIVATE_COMPANY_ID,
        };
      }
    }
  } catch {
    // Invalid configuration is never echoed to Cloudflare logs.
  }
  throw new Error('Invalid staging configuration.');
}

export function children(input) {
  const env = containerEnv(input);
  const auth = 'https://' + env.STAGING_PROJECT + '.supabase.co';
  const origin = stagingSite(env.NATIVE_SITE);
  const bd = env.NATIVE_SITE === 'BD';
  const shared = bd
    ? {
        TZ: 'Asia/Dhaka',
        ERP_PRIVATE_STAGING: 'BD',
        ERP_PRIVATE_TENANT_ID: env.ERP_PRIVATE_TENANT_ID,
        ERP_PRIVATE_COMPANY_ID: env.ERP_PRIVATE_COMPANY_ID,
        SUPABASE_PROJECT_REF: env.STAGING_PROJECT,
      }
    : { TZ: 'Asia/Kuala_Lumpur' };
  return {
    api: {
      ...shared,
      ERP_COMPANY_EDITION: bd ? 'BD' : 'MY',
      ...(env.NATIVE_SITE === 'MY' ? { ERP_PRIVATE_STAGING: 'MY' } : {}),
      NODE_ENV: 'staging',
      HOST: '127.0.0.1',
      PORT: '3001',
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_POOL_MAX: '5',
      DATABASE_SSL_ROOT_CERT_PATH: '/tmp/erp-staging-ca.crt',
      SUPABASE_PROJECT_REF: env.STAGING_PROJECT,
      SUPABASE_URL: auth,
      SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
      SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
      SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
      MASTER_ENTRY_PROFILE_KEY: env.MASTER_ENTRY_PROFILE_KEY,
      CORS_ALLOWED_ORIGINS: origin,
      MFA_ENFORCEMENT_MODE: 'enforced',
      INVITATION_DELIVERY_MODE: 'supabase_admin',
      TRUST_PROXY: 'false',
      SWAGGER_ENABLED: 'false',
      LOG_PRETTY: 'false',
    },
    web: {
      ...shared,
      NODE_ENV: 'production',
      HOSTNAME: '0.0.0.0',
      PORT: '3000',
      NEXT_TELEMETRY_DISABLED: '1',
      ERP_WEB_ORIGIN: origin,
      ERP_WEB_AUTH_ORIGIN: auth,
      ERP_WEB_API_ORIGIN: 'http://127.0.0.1:3001',
      ERP_WEB_AUTH_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
      ERP_WEB_SYNTHETIC: '0',
      ERP_WEB_SESSION_STORE: 'redis',
      ERP_WEB_SESSION_REDIS_URL: env.ERP_WEB_SESSION_REDIS_URL,
      ERP_WEB_SESSION_ENCRYPTION_KEY: env.ERP_WEB_SESSION_ENCRYPTION_KEY,
    },
  };
}
