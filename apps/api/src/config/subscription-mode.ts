// The platform switch is independent of the HQ API and ADR-037's test realm.
export const hostedSubscribers = process.env.ERP_SUBSCRIPTIONS_HOSTED === '1';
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
