import type { CompanyEdition } from '@erp/contracts';
import { subscriptionsEnabled } from './subscription-mode';

// This installation binding is server-only. Hostnames, request headers and
// currency fields are not a source of authority for selecting an edition.
export const developmentDhaka = {
  tenantId: '019b4a00-0faa-7000-8000-000000004868',
  companyId: '019b4a00-0faa-7000-8001-000000004868',
} as const;

export function deploymentEdition(
  env: NodeJS.ProcessEnv,
  subscriberInstallation: boolean,
): CompanyEdition | undefined {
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
