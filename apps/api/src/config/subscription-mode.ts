import { privateOperator, privateOperatorProject } from '@erp/contracts';

export function resolvePrivateOperator(env: NodeJS.ProcessEnv) {
  if (env.ERP_PRIVATE_OPERATOR === undefined && env.CORS_ALLOWED_ORIGINS !== privateOperator.origin)
    return false;
  if (
    env.ERP_PRIVATE_OPERATOR !== '1' ||
    env.ERP_PRIVATE_STAGING !== undefined ||
    !isolatedSubscriberInstallation(env, privateOperator.origin)
  )
    throw new Error('Private operator requires an isolated staging installation.');
  return true;
}

export function resolvePrivateMalaysia(env: NodeJS.ProcessEnv) {
  const origin = 'https://my-private.seritrip.com';
  if (env.ERP_PRIVATE_STAGING !== 'MY' && env.CORS_ALLOWED_ORIGINS !== origin) return false;
  if (
    env.ERP_PRIVATE_STAGING !== 'MY' ||
    env.ERP_PRIVATE_OPERATOR !== undefined ||
    !isolatedSubscriberInstallation(env, origin)
  )
    throw new Error('Private Malaysia requires an isolated subscriber installation.');
  return true;
}

function isolatedSubscriberInstallation(env: NodeJS.ProcessEnv, origin: string) {
  const project = env.SUPABASE_PROJECT_REF ?? '';
  const auth = 'https://' + project + '.supabase.co';
  let db: URL | undefined;
  try {
    db = new URL(env.DATABASE_URL ?? '');
  } catch {
    // Connection strings must never be included in configuration errors.
  }
  if (
    env.ERP_PRIVATE_TENANT_ID !== undefined ||
    env.ERP_PRIVATE_COMPANY_ID !== undefined ||
    env.ERP_STAGING_RECOVERY ||
    env.NODE_ENV !== 'staging' ||
    env.ERP_COMPANY_EDITION !== 'MY' ||
    env.HOST !== '127.0.0.1' ||
    env.PORT !== '3001' ||
    env.CORS_ALLOWED_ORIGINS !== origin ||
    env.MFA_ENFORCEMENT_MODE !== 'enforced' ||
    env.INVITATION_DELIVERY_MODE !== 'supabase_admin' ||
    env.TRUST_PROXY !== 'false' ||
    env.SWAGGER_ENABLED !== 'false' ||
    env.ERP_SUBSCRIPTIONS_HOSTED ||
    env.ERP_SUBSCRIPTIONS_LOCAL ||
    env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
    env.ERP_SUBSCRIBER_RESEND_KEY ||
    env.ERP_SUBSCRIBER_ORIGIN ||
    env.ERP_EDITION_REHEARSAL ||
    env.PLATFORM_TEST_PROFILE ||
    env.PLATFORM_TEST_UNTIL ||
    env.ERP_STAGING_INVITES ||
    env.ERP_MAIL_AUTH ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    !privateOperatorProject.safeParse(project).success ||
    env.SUPABASE_URL !== auth ||
    env.SUPABASE_AUTH_ISSUER !== auth + '/auth/v1' ||
    env.SUPABASE_AUTH_JWKS_URL !== auth + '/auth/v1/.well-known/jwks.json' ||
    !env.DATABASE_SSL_ROOT_CERT_PATH ||
    !db ||
    !['postgres:', 'postgresql:'].includes(db.protocol) ||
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
    return false;
  return true;
}
export const privateOperatorProfile = resolvePrivateOperator(process.env);
export const privateMalaysia = resolvePrivateMalaysia(process.env);

// The platform switch is independent of the HQ API and ADR-037's test realm.
export const hostedSubscribers = process.env.ERP_SUBSCRIPTIONS_HOSTED === '1';
export const localSupabaseSubscribers = process.env.ERP_SUBSCRIBER_LOCAL_SUPABASE === '1';
if (
  localSupabaseSubscribers &&
  (!hostedSubscribers ||
    process.env.NODE_ENV !== 'production' ||
    process.env.HOST !== '127.0.0.1' ||
    process.env.ERP_SUBSCRIBER_ORIGIN !== 'http://127.0.0.1:54877' ||
    process.env.SUPABASE_URL !== 'https://puwoukgphqxbwalfsseq.supabase.co' ||
    process.env.ERP_SUBSCRIBER_RESEND_KEY)
)
  throw new Error('Local subscriber mode requires the dedicated live project and loopback API.');
export const subscriptionControllersEnabled =
  privateOperatorProfile ||
  hostedSubscribers ||
  (process.env.ERP_SUBSCRIPTIONS_LOCAL === '1' && process.env.NODE_ENV === 'development');
// Access, sign-in cutoff, staff and upload restrictions must remain active on
// the subscriber process even though the operator endpoints are not mounted.
export const subscriptionsEnabled = privateMalaysia || subscriptionControllersEnabled;
if (
  hostedSubscribers &&
  (!['production', 'staging'].includes(process.env.NODE_ENV ?? '') ||
    process.env.ERP_SUBSCRIPTIONS_LOCAL ||
    process.env.PLATFORM_TEST_UNTIL ||
    process.env.PLATFORM_TEST_PROFILE === '1')
)
  throw new Error('Hosted subscriptions require a separate, hardened installation.');
