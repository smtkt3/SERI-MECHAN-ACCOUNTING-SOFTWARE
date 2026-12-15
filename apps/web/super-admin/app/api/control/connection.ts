import 'server-only';
// Never select a hosted profile via browser parameters or request headers.
export function connection() {
  const site = process.env.PLATFORM_SUBSCRIBER_SITE;
  const auth = process.env.PLATFORM_SUBSCRIBER_AUTH;
  if (!site && !auth) {
    const root = 'https://127.0.0.1:54877';
    return { site: root, auth: root, hosted: false, signIn: 'https://localhost:54877/sign-in' };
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
  return { site, auth, hosted: true, signIn: site + '/sign-in' };
}
