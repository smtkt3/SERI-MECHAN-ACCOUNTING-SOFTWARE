import { afterEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  finishRecovery,
  requestRecovery,
  reserveRecovery,
  recoveryAddress,
  resetRequest,
} from '../../src/shared/server/account-recovery';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('maps the configured staging mailbox only on the two owner portals', () => {
  const owner = 'example@example.invalid';
  vi.stubEnv('ERP_RECOVERY_OWNER', owner);
  expect(recoveryAddress('ADMIN', owner)).toBe('super-admin@platform.serimechan.localhost');
  expect(recoveryAddress('BD', owner)).toBe('bd-admin@bd.serimechan.localhost');
  expect(recoveryAddress('MY', owner)).toBeNull();
  expect(recoveryAddress('MY', 'x', 'super-admin@platform.serimechan.localhost')).toBeNull();
  expect(recoveryAddress('ADMIN', 'guest', 'guest@example.invalid')).toBeNull();
  expect(recoveryAddress('BD', 'other', 'other@bd.serimechan.localhost')).toBe(
    'other@bd.serimechan.localhost',
  );
});
it('keeps replies uniform, throttles equivalent requests and ignores user-supplied destinations', () => {
  vi.stubEnv('ERP_ACCESS_MAIL', 'MY');
  const resetPasswordForEmail = vi.fn().mockResolvedValue({});
  const auth = { resetPasswordForEmail } as unknown as SupabaseClient['auth'];
  const address = 'test@subscriber.serimechan.localhost';
  expect(requestRecovery('MY', auth, 'missing')).toEqual(
    requestRecovery('MY', auth, 'test', address),
  );
  requestRecovery('MY', auth, address, address);
  expect(resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(resetPasswordForEmail).toHaveBeenCalledWith(address, {
    redirectTo: 'https://my-staging.seritrip.com/reset-password',
  });
  expect(requestRecovery('BD', auth, 'bd-admin')).toEqual({ offline: true });
  expect(reserveRecovery('BD', 'BD-ADMIN', 100)).toBe(true);
  expect(reserveRecovery('BD', 'bd-admin', 110)).toBe(false);
  expect(reserveRecovery('BD', 'bd-admin', 60101)).toBe(true);
});
it('does not remove or bypass MFA after a valid one-time proof', async () => {
  vi.stubEnv('ERP_ACCESS_MAIL', 'ADMIN');
  vi.stubEnv('ERP_MAIL_AUTH', 'test-only');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ id: 'sample', kind: 'recovery', proof: 'a'.repeat(60) })),
  );
  const user = {
    id: 'subject',
    email: 'super-admin@platform.serimechan.localhost',
    factors: [{ status: 'verified', id: 'factor', factor_type: 'totp' }],
  };
  const fake = {
    verifyOtp: vi.fn().mockResolvedValue({ data: { session: {}, user } }),
    updateUser: vi.fn().mockResolvedValue({ data: { user } }),
    signOut: vi.fn().mockResolvedValue({}),
    mfa: { challengeAndVerify: vi.fn().mockResolvedValue({ error: {} }) },
  };
  const auth = fake as unknown as SupabaseClient['auth'];
  const ticket = resetRequest.parse({
    action: 'finishRecovery',
    password: 'test-only-value',
    tokenHash: 'b'.repeat(43),
  });
  const revoke = vi.fn().mockResolvedValue(undefined);
  expect(await finishRecovery('ADMIN', auth, ticket, revoke)).toHaveProperty('error');
  expect(await finishRecovery('ADMIN', auth, { ...ticket, code: '123456' }, revoke)).toHaveProperty(
    'error',
  );
  expect(fake.updateUser).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  fake.mfa.challengeAndVerify.mockResolvedValue({});
  expect(await finishRecovery('ADMIN', auth, { ...ticket, code: '123456' }, revoke)).toHaveProperty(
    'updated',
    true,
  );
  expect(revoke).toHaveBeenCalledWith(user.id);
  expect(fake.signOut).toHaveBeenCalledWith({ scope: 'global' });
});
