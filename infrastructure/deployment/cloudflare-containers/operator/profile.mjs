import { stagingProject, stagingSite } from '../profile.mjs';

// ADR-073. A single restart-invalidated operator process receives no persistent
// session store, invitation, email, migration or Supabase Admin credentials.
export function containerEnv(env) {
  try {
    const project = env.STAGING_PROJECT;
    const db = new URL(env.DATABASE_URL);
    const direct =
      db.hostname === 'db.' + project + '.supabase.co' && db.username === 'erp_app_runtime';
    const pooled =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname) &&
      db.username === 'erp_app_runtime.' + project;
    if (
      env.NATIVE_SITE === 'ADMIN' &&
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
      typeof env.ERP_SUPABASE_CA_B64 === 'string' &&
      /^[A-Za-z0-9+/]+=*$/.test(env.ERP_SUPABASE_CA_B64)
    ) {
      return {
        NATIVE_SITE: 'ADMIN',
        STAGING_PROJECT: project,
        SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
        DATABASE_URL: env.DATABASE_URL,
        MASTER_ENTRY_PROFILE_KEY: env.MASTER_ENTRY_PROFILE_KEY,
        ERP_SUPABASE_CA_B64: env.ERP_SUPABASE_CA_B64,
      };
    }
  } catch {
    // URL parsing errors may contain credentials.
  }
  throw new Error('Invalid private operator configuration.');
}

export function children(input) {
  const env = containerEnv(input);
  const auth = 'https://' + env.STAGING_PROJECT + '.supabase.co';
  const shared = {
    TZ: 'Asia/Kuala_Lumpur',
    ERP_PRIVATE_OPERATOR: '1',
    SUPABASE_PROJECT_REF: env.STAGING_PROJECT,
  };
  return {
    api: {
      ...shared,
      ERP_COMPANY_EDITION: 'MY',
      NODE_ENV: 'staging',
      HOST: '127.0.0.1',
      PORT: '3001',
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_POOL_MAX: '5',
      DATABASE_SSL_ROOT_CERT_PATH: '/tmp/erp-staging-ca.crt',
      SUPABASE_URL: auth,
      SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
      SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
      SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
      MASTER_ENTRY_PROFILE_KEY: env.MASTER_ENTRY_PROFILE_KEY,
      CORS_ALLOWED_ORIGINS: stagingSite('ADMIN'),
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
      ERP_WEB_API_ORIGIN: 'http://127.0.0.1:3001',
      PLATFORM_PUBLIC_KEY: env.SUPABASE_PUBLISHABLE_KEY,
    },
  };
}
