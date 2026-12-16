// ADR-043. This configuration only prepares the API. PostgreSQL still verifies
// the installation and the operator on each subscription transaction.
export const rehearsalIdentity = 'https://127.0.0.1:54897';
export const rehearsalOperator = '019b4a00-0faa-7000-8000-000000000068';
export function resolveEditionRehearsal(env: NodeJS.ProcessEnv) {
  let db: URL | undefined;
  try {
    if (env.DATABASE_URL) db = new URL(env.DATABASE_URL);
  } catch {
    if (env.ERP_EDITION_REHEARSAL) throw new Error('Invalid edition rehearsal database.');
  }
  const database = '/seri_edition_rehearsal';
  if (
    !env.ERP_EDITION_REHEARSAL &&
    env.SUPABASE_URL !== rehearsalIdentity &&
    db?.pathname !== database
  )
    return false;
  if (
    env.ERP_EDITION_REHEARSAL !== '1' ||
    env.NODE_ENV !== 'development' ||
    env.HOST !== '127.0.0.1' ||
    env.ERP_SUBSCRIPTIONS_LOCAL !== '1' ||
    env.ERP_COMPANY_EDITION ||
    env.ERP_SUBSCRIPTIONS_HOSTED ||
    env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
    env.ERP_SUBSCRIBER_RESEND_KEY ||
    env.ERP_SUBSCRIBER_ORIGIN ||
    env.PLATFORM_TEST_PROFILE ||
    env.PLATFORM_TEST_UNTIL ||
    env.MFA_ENFORCEMENT_MODE !== 'enforced' ||
    env.SUPABASE_URL !== rehearsalIdentity ||
    env.SUPABASE_AUTH_ISSUER !== rehearsalIdentity + '/auth/v1' ||
    env.SUPABASE_AUTH_JWKS_URL !== rehearsalIdentity + '/auth/v1/.well-known/jwks.json' ||
    !db ||
    !['postgres:', 'postgresql:'].includes(db.protocol) ||
    db.host !== '127.0.0.1:5432' ||
    db.pathname !== database ||
    db.username !== 'erp_app_runtime' ||
    db.search ||
    db.hash
  )
    throw new Error('Edition rehearsal requires its dedicated local installation.');
  return true;
}
export const editionRehearsal = resolveEditionRehearsal(process.env);
