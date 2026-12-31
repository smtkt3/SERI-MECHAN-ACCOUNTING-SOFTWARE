// Read the standalone Next build without executing it or trusting a runtime edition flag.
export function builtCountry(server) {
  const config = /^const nextConfig = (\{[^\r\n]*\});?\r?$/m.exec(server);
  try {
    const env = JSON.parse(config[1]).env;
    if (env.NEXT_PUBLIC_WORKSPACE_EDITION === 'BD' && env.NEXT_PUBLIC_PRIVATE_BD === '1')
      return 'BD';
    if (
      env.NEXT_PUBLIC_WORKSPACE_EDITION === 'MY' &&
      [undefined, '0'].includes(env.NEXT_PUBLIC_PRIVATE_BD)
    )
      return 'MY';
  } catch {
    // Never include source or JSON parser errors in runtime logs.
  }
  throw new Error('Expected a supported private country build.');
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The Worker and profile validate the inputs. Independently bind the installed image
// to its child processes before any database connection or listener can be opened.
export function countryRuntime(edition, { api, web }) {
  const origin =
    edition === 'BD' ? 'https://bd-private.seritrip.com' : 'https://my-private.seritrip.com';
  const auth = 'https://' + api.SUPABASE_PROJECT_REF + '.supabase.co';
  const scoped = ['ERP_PRIVATE_TENANT_ID', 'ERP_PRIVATE_COMPANY_ID'];
  const validScope =
    edition === 'BD'
      ? api.ERP_PRIVATE_STAGING === 'BD' &&
        web.ERP_PRIVATE_STAGING === 'BD' &&
        web.SUPABASE_PROJECT_REF === api.SUPABASE_PROJECT_REF &&
        api.ERP_PRIVATE_TENANT_ID !== api.ERP_PRIVATE_COMPANY_ID &&
        scoped.every((key) => uuid.test(api[key]) && api[key] === web[key])
      : api.ERP_PRIVATE_STAGING === 'MY' &&
        web.ERP_PRIVATE_STAGING === undefined &&
        [api, web].every((env) => scoped.every((key) => env[key] === undefined));
  if (
    !['MY', 'BD'].includes(edition) ||
    api.ERP_COMPANY_EDITION !== edition ||
    api.CORS_ALLOWED_ORIGINS !== origin ||
    web.ERP_WEB_ORIGIN !== origin ||
    api.SUPABASE_URL !== auth ||
    web.ERP_WEB_AUTH_ORIGIN !== auth ||
    !validScope ||
    api.NODE_ENV !== 'staging' ||
    api.HOST !== '127.0.0.1' ||
    api.PORT !== '3001' ||
    web.ERP_WEB_API_ORIGIN !== 'http://127.0.0.1:3001' ||
    web.NODE_ENV !== 'production' ||
    web.HOSTNAME !== '0.0.0.0' ||
    web.PORT !== '3000' ||
    web.ERP_WEB_SYNTHETIC !== '0' ||
    web.ERP_WEB_SESSION_STORE !== 'redis' ||
    api.MFA_ENFORCEMENT_MODE !== 'enforced'
  ) {
    throw new Error('Staging profile does not match the installed country image.');
  }
  return { api, web };
}
