import 'server-only';
import { z } from 'zod';
import { isPrivateBangladesh } from '../edition';

function origin(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(name + ' is required.');
  const url = new URL(value);
  if (
    url.origin !== value ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  ) {
    throw new Error(name + ' must be a fixed HTTPS or IPv4 loopback origin.');
  }
  return value;
}

export function passwordMinimumLength() {
  const value = process.env.ERP_WEB_PASSWORD_MIN_LENGTH ?? '8';
  const length = Number(value);
  if (!Number.isInteger(length) || length < 8 || length > 128) {
    throw new Error('ERP_WEB_PASSWORD_MIN_LENGTH must be an integer between 8 and 128.');
  }
  return length;
}

export function webSettings() {
  const app = origin('ERP_WEB_ORIGIN');
  const auth = origin('ERP_WEB_AUTH_ORIGIN');
  // A synthetic workspace can attach one newer runtime to the same local Auth
  // fixture. Resolve it here so server startup and interactive requests agree.
  const attached =
    process.env.NODE_ENV === 'development' &&
    process.env.ERP_WEB_SYNTHETIC === '1' &&
    process.env.ERP_WEB_LOCAL_API_ORIGIN &&
    auth === process.env.ERP_WEB_LOCAL_AUTH_ORIGIN &&
    app === process.env.ERP_WEB_LOCAL_APP_ORIGIN;
  const api = origin(attached ? 'ERP_WEB_LOCAL_API_ORIGIN' : 'ERP_WEB_API_ORIGIN');
  const key = process.env.ERP_WEB_AUTH_PUBLISHABLE_KEY;
  const synthetic = process.env.ERP_WEB_SYNTHETIC === '1';
  if (!key || (!synthetic && !key.startsWith('sb_publishable_'))) {
    throw new Error('A publishable Auth key is required.');
  }
  if (synthetic && ![app, auth, api].every((value) => new URL(value).hostname === '127.0.0.1')) {
    throw new Error('Synthetic workspace requires loopback origins.');
  }
  const desktop = process.env.ERP_SUBSCRIBER_LOCAL_SUPABASE === '1';
  if (
    desktop &&
    (synthetic ||
      process.env.NODE_ENV !== 'production' ||
      process.env.ERP_SUBSCRIBER_RELAY !== '1' ||
      process.env.ERP_WEB_USERNAME_DOMAIN !== 'subscriber.serimechan.localhost' ||
      app !== 'http://127.0.0.1:54877' ||
      api !== 'http://127.0.0.1:3001' ||
      auth !== 'https://puwoukgphqxbwalfsseq.supabase.co')
  ) {
    throw new Error('Local subscriber settings are invalid.');
  }
  if (!synthetic && !desktop && [app, auth].some((value) => new URL(value).protocol !== 'https:')) {
    throw new Error('The workspace and Auth origins must use HTTPS.');
  }
  const privateScope = privateBangladeshScope(process.env, isPrivateBangladesh, { app, auth, api });
  return {
    app,
    auth,
    api,
    key,
    synthetic,
    desktop,
    privateScope,
    secure: new URL(app).protocol === 'https:',
  };
}

// Bind the compiled country to one runtime installation before accepting
// credentials or session cookies. The private API independently checks scope.
export function privateBangladeshScope(
  env: NodeJS.ProcessEnv,
  bdBuild: boolean,
  { app, auth, api }: { app: string; auth: string; api: string },
) {
  const origin = 'https://bd-private.seritrip.com';
  if (
    !bdBuild &&
    env.ERP_PRIVATE_STAGING === undefined &&
    app !== origin &&
    env.ERP_PRIVATE_TENANT_ID === undefined &&
    env.ERP_PRIVATE_COMPANY_ID === undefined
  )
    return;
  const project = env.SUPABASE_PROJECT_REF;
  const tenantId = z.uuid().safeParse(env.ERP_PRIVATE_TENANT_ID).data;
  const companyId = z.uuid().safeParse(env.ERP_PRIVATE_COMPANY_ID).data;
  if (
    !bdBuild ||
    env.ERP_PRIVATE_STAGING !== 'BD' ||
    env.NODE_ENV !== 'production' ||
    env.ERP_WEB_SYNTHETIC !== '0' ||
    env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
    env.ERP_ACCESS_MAIL ||
    env.ERP_WEB_HQ_ADMIN_EMAIL ||
    env.ERP_WEB_USERNAME_DOMAIN ||
    env.BD_RELAY ||
    !tenantId ||
    !companyId ||
    tenantId === companyId ||
    !project ||
    !/^[a-z]{20}$/.test(project) ||
    ['pnipvspmywinnbnwzhkf', 'pkfvrkrfwrmtxeeaxzsg', 'puwoukgphqxbwalfsseq'].includes(project) ||
    app !== origin ||
    auth !== 'https://' + project + '.supabase.co' ||
    api !== 'http://127.0.0.1:3001' ||
    env.ERP_WEB_SESSION_STORE !== 'redis' ||
    !env.ERP_WEB_SESSION_REDIS_URL?.startsWith('rediss://') ||
    !env.ERP_WEB_SESSION_ENCRYPTION_KEY
  )
    throw new Error('Invalid private Bangladesh workspace.');
  return { tenantId, companyId };
}
