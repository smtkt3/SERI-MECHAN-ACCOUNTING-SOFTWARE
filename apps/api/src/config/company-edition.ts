import type { CompanyEdition } from '@erp/contracts';
import { z } from 'zod';
import { resolvePrivateMalaysia, subscriptionsEnabled } from './subscription-mode';

// This installation binding is server-only. Hostnames, request headers and
// currency fields are not a source of authority for selecting an edition.
export const developmentDhaka = {
  tenantId: '019b4a00-0faa-7000-8000-000000004868',
  companyId: '019b4a00-0faa-7000-8001-000000004868',
} as const;

// ADR-073. Require the explicitly isolated installation tuple. Neither a
// matching hostname nor an edition header can opt a local API into staging.
const reservedProjects = new Set([
  'pnipvspmywinnbnwzhkf',
  'pkfvrkrfwrmtxeeaxzsg',
  'puwoukgphqxbwalfsseq',
]);
export function privateBangladeshBinding(env: NodeJS.ProcessEnv, subscriberInstallation: boolean) {
  if (resolvePrivateMalaysia(env)) {
    if (!subscriberInstallation)
      throw new Error('Private Malaysia requires subscriber enforcement.');
    return;
  }
  if (
    env.ERP_PRIVATE_STAGING === undefined &&
    env.ERP_PRIVATE_TENANT_ID === undefined &&
    env.ERP_PRIVATE_COMPANY_ID === undefined &&
    env.CORS_ALLOWED_ORIGINS !== 'https://bd-private.seritrip.com'
  )
    return;
  const project = env.SUPABASE_PROJECT_REF ?? '';
  const auth = 'https://' + project + '.supabase.co';
  const tenantId = z.uuid().safeParse(env.ERP_PRIVATE_TENANT_ID).data;
  const companyId = z.uuid().safeParse(env.ERP_PRIVATE_COMPANY_ID).data;
  const db = env.DATABASE_URL ? URL.parse(env.DATABASE_URL) : null;
  if (
    env.ERP_PRIVATE_STAGING !== 'BD' ||
    env.ERP_COMPANY_EDITION !== 'BD' ||
    subscriberInstallation ||
    env.ERP_PRIVATE_OPERATOR ||
    env.ERP_SUBSCRIPTIONS_HOSTED ||
    env.ERP_SUBSCRIPTIONS_LOCAL ||
    env.ERP_STAGING_INVITES ||
    env.ERP_MAIL_AUTH ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    env.PLATFORM_TEST_PROFILE ||
    env.PLATFORM_TEST_UNTIL ||
    env.ERP_EDITION_REHEARSAL ||
    env.ERP_BD_RECORDS ||
    env.ERP_BD_LOCAL_WORKSPACE ||
    env.ERP_BD_LOCAL_PAYROLL ||
    env.ERP_BD_LOCAL_SERVICES ||
    env.ERP_STAGING_RECOVERY ||
    env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
    env.NODE_ENV !== 'staging' ||
    env.HOST !== '127.0.0.1' ||
    env.PORT !== '3001' ||
    env.CORS_ALLOWED_ORIGINS !== 'https://bd-private.seritrip.com' ||
    env.MFA_ENFORCEMENT_MODE !== 'enforced' ||
    env.INVITATION_DELIVERY_MODE !== 'supabase_admin' ||
    env.TRUST_PROXY !== 'false' ||
    env.SWAGGER_ENABLED !== 'false' ||
    !project ||
    !/^[a-z]{20}$/.test(project) ||
    reservedProjects.has(project) ||
    !tenantId ||
    !companyId ||
    tenantId === companyId ||
    tenantId === developmentDhaka.tenantId ||
    companyId === developmentDhaka.companyId ||
    env.SUPABASE_URL !== auth ||
    env.SUPABASE_AUTH_ISSUER !== auth + '/auth/v1' ||
    env.SUPABASE_AUTH_JWKS_URL !== auth + '/auth/v1/.well-known/jwks.json' ||
    !env.DATABASE_SSL_ROOT_CERT_PATH ||
    !db ||
    !/^postgres(ql)?:$/.test(db.protocol) ||
    !db.password ||
    db.port !== '5432' ||
    db.pathname !== '/postgres' ||
    db.search ||
    db.hash ||
    !(
      (db.hostname === 'db.' + project + '.supabase.co' && db.username === 'erp_app_runtime') ||
      (/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname) &&
        db.username === 'erp_app_runtime.' + project)
    )
  )
    throw new Error('Invalid private Bangladesh staging installation.');
  return { tenantId, companyId };
}

export function deploymentEdition(
  env: NodeJS.ProcessEnv,
  subscriberInstallation: boolean,
): CompanyEdition | undefined {
  if (privateBangladeshBinding(env, subscriberInstallation)) return 'BD';
  const auth = 'https://127.0.0.1:54887';
  const dbName = '/seri_bd_development';
  const requested = env.ERP_COMPANY_EDITION;
  if (requested === 'BD' || env.SUPABASE_URL === auth || env.DATABASE_URL?.endsWith(dbName)) {
    const db = new URL(env.DATABASE_URL ?? 'about:blank');
    if (
      requested !== 'BD' ||
      subscriberInstallation ||
      env.NODE_ENV !== 'development' ||
      env.HOST !== '127.0.0.1' ||
      env.SUPABASE_URL !== auth ||
      env.SUPABASE_AUTH_ISSUER !== auth + '/auth/v1' ||
      env.SUPABASE_AUTH_JWKS_URL !== auth + '/auth/v1/.well-known/jwks.json' ||
      !['postgres:', 'postgresql:'].includes(db.protocol) ||
      db.username !== 'erp_app_runtime' ||
      db.host !== '127.0.0.1:5432' ||
      db.pathname !== dbName ||
      db.search ||
      db.hash
    )
      throw new Error('Bangladesh requires its isolated local development installation.');
    return 'BD';
  }
  if (requested !== undefined && requested !== 'MY')
    throw new Error('Unsupported accounting edition.');
  // Standalone HQ installations have no subscription or new binding requirement.
  return subscriberInstallation || requested === 'MY' ? 'MY' : undefined;
}

export const expectedEdition = deploymentEdition(process.env, subscriptionsEnabled);
export const privateBangladesh = privateBangladeshBinding(process.env, subscriptionsEnabled);
