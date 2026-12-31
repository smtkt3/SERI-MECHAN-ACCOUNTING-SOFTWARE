import 'server-only';
import { privateOperator, privateOperatorProject } from '@erp/contracts';
// Never select a hosted profile via browser parameters or request headers.
export function connection() {
  const site = process.env.PLATFORM_SUBSCRIBER_SITE;
  const auth = process.env.PLATFORM_SUBSCRIBER_AUTH;
  const editions = process.env.PLATFORM_LOCAL_EDITIONS;
  if (process.env.ERP_PRIVATE_OPERATOR !== undefined) {
    const project = process.env.SUPABASE_PROJECT_REF ?? '';
    if (
      process.env.ERP_PRIVATE_OPERATOR !== '1' ||
      process.env.NODE_ENV !== 'production' ||
      !privateOperatorProject.safeParse(project).success ||
      process.env.ERP_WEB_API_ORIGIN !== privateOperator.api ||
      !/^sb_publishable_[\w-]+$/.test(process.env.PLATFORM_PUBLIC_KEY ?? '') ||
      site ||
      auth ||
      editions ||
      process.env.ERP_SUBSCRIPTIONS_HOSTED ||
      process.env.ERP_SUBSCRIPTIONS_LOCAL ||
      process.env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
      process.env.ERP_SUBSCRIBER_RESEND_KEY ||
      process.env.ERP_SUBSCRIBER_ORIGIN ||
      process.env.ERP_ACCESS_MAIL ||
      process.env.ERP_MAIL_AUTH ||
      process.env.SUPABASE_URL ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.PLATFORM_TEST_PROFILE ||
      process.env.PLATFORM_TEST_UNTIL
    )
      throw Error('Invalid private operator installation.');
    return {
      site: privateOperator.api,
      auth: 'https://' + project + '.supabase.co',
      hosted: true,
      rehearsal: false,
      signIn: privateOperator.signIn,
    };
  }
  if (editions !== undefined && editions !== '0') {
    if (
      editions !== '1' ||
      site ||
      auth ||
      process.env.ERP_SUBSCRIPTIONS_HOSTED ||
      process.env.ERP_SUBSCRIBER_LOCAL_SUPABASE ||
      process.env.ERP_SUBSCRIBER_RESEND_KEY ||
      process.env.ERP_SUBSCRIBER_ORIGIN ||
      (process.env.SUPABASE_URL && process.env.SUPABASE_URL !== 'https://127.0.0.1:54897') ||
      process.env.PLATFORM_TEST_PROFILE ||
      process.env.PLATFORM_TEST_UNTIL
    )
      throw Error('The local edition rehearsal requires an isolated console.');
    const root = 'https://127.0.0.1:54897';
    return {
      site: root,
      auth: root,
      hosted: false,
      rehearsal: true,
      signIn: 'https://localhost:54897/sign-in',
    };
  }
  if (!site && !auth) {
    const root = 'https://127.0.0.1:54877';
    return {
      site: root,
      auth: root,
      hosted: false,
      rehearsal: false,
      signIn: 'https://localhost:54877/sign-in',
    };
  }
  if (
    site === 'http://127.0.0.1:54877' &&
    auth === 'https://puwoukgphqxbwalfsseq.supabase.co' &&
    process.env.NODE_ENV === 'production' &&
    process.env.PLATFORM_TEST_PROFILE !== '1' &&
    !process.env.PLATFORM_TEST_UNTIL
  ) {
    return { site, auth, hosted: true, rehearsal: false, signIn: site + '/sign-in' };
  }
  if (
    process.env.PLATFORM_TEST_PROFILE === '1' ||
    process.env.PLATFORM_TEST_UNTIL ||
    !site ||
    !/^https:\/\/[a-z0-9][a-z0-9-]+\.up\.railway\.app$/.test(site) ||
    !auth ||
    !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(auth)
  )
    throw Error('Invalid hosted subscriber configuration.');
  return { site, auth, hosted: true, rehearsal: false, signIn: site + '/sign-in' };
}
