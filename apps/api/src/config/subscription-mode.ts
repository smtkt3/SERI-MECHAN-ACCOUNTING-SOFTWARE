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
export const subscriptionsEnabled =
  hostedSubscribers ||
  (process.env.ERP_SUBSCRIPTIONS_LOCAL === '1' && process.env.NODE_ENV === 'development');
if (
  hostedSubscribers &&
  (!['production', 'staging'].includes(process.env.NODE_ENV ?? '') ||
    process.env.ERP_SUBSCRIPTIONS_LOCAL ||
    process.env.PLATFORM_TEST_UNTIL ||
    process.env.PLATFORM_TEST_PROFILE === '1')
)
  throw new Error('Hosted subscriptions require a separate, hardened installation.');
