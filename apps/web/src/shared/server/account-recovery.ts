import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export type Portal = 'MY' | 'BD' | 'ADMIN';
export const forgotRequest = z.strictObject({
  action: z.literal('requestRecovery'),
  login: z.string().trim().min(1).max(254).toLowerCase(),
});
export const resetRequest = z.strictObject({
  action: z.literal('finishRecovery'),
  tokenHash: z.string().regex(/^[a-zA-Z0-9_-]{20,512}$/),
  password: z.string().min(12).max(128),
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});
const portals = {
  MY: 'https://my-staging.seritrip.com',
  BD: 'https://bd-staging.seritrip.com',
  ADMIN: 'https://admin.seritrip.com',
};
const requests = new Map<string, number>();
export function reserveRecovery(portal: Portal, identity: string, now = Date.now()) {
  for (const [key, until] of requests) if (until <= now) requests.delete(key);
  const id = createHash('sha256')
    .update(portal + ':' + identity.toLowerCase())
    .digest('hex');
  if (requests.size >= 1000 || requests.has(id)) return false;
  requests.set(id, now + 60_000);
  return true;
}

export function recoveryAddress(portal: Portal, login: string, resolved?: string | null) {
  const owner = process.env.ERP_RECOVERY_OWNER?.trim().toLowerCase();
  const alias =
    portal === 'ADMIN'
      ? 'super-admin@platform.serimechan.localhost'
      : portal === 'BD'
        ? 'bd-admin@bd.serimechan.localhost'
        : '';
  if (alias && (login === owner || login === alias || login === alias.split('@')[0])) return alias;
  if (portal === 'ADMIN') return null;
  if (!resolved || !z.email().max(254).safeParse(resolved).success) return null;
  if (portal === 'BD' && !resolved.endsWith('@bd.serimechan.localhost')) return null;
  if (portal === 'MY' && /@(?:test\.)?(?:platform|bd)\.serimechan\.localhost$/i.test(resolved))
    return null;
  return resolved;
}

// The queue is short-lived and local. The provider, not this endpoint, issues and validates proofs.
// The HTTP response is identical even if the account is missing, throttled or suppressed.
export function requestRecovery(
  portal: Portal,
  auth: SupabaseClient['auth'],
  login: string,
  resolved?: string | null,
) {
  if (process.env.ERP_ACCESS_MAIL !== portal) return { offline: true };
  const email = recoveryAddress(portal, login, resolved);
  if (email && reserveRecovery(portal, email)) {
    const redirectTo = portals[portal] + (portal === 'ADMIN' ? '/' : '/reset-password');
    void auth.resetPasswordForEmail(email, { redirectTo }).catch(() => undefined);
  }
  return { requested: true };
}

// Verify with the issuing Auth service and bind the actual subject to the right portal.
// A verified factor must survive recovery. Never unenrol a factor to reset a password.
export async function privateMail(
  portal: Portal,
  action: 'redeem' | 'complete' | 'status' | 'revoke' | 'resend' | 'notice',
  payload: object,
) {
  const secret = process.env.ERP_MAIL_AUTH;
  if (!secret || process.env.ERP_ACCESS_MAIL !== portal) return null;
  const response = await fetch(
    'http://seritrip-private-edge-gate-1:8108/' + portal + '/' + action,
    {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(6500),
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify(payload),
    },
  );
  return response.ok ? ((await response.json()) as unknown) : null;
}
export async function finishRecovery(
  portal: Portal,
  auth: SupabaseClient['auth'],
  input: z.infer<typeof resetRequest>,
  revoke: (subject: string) => Promise<void>,
) {
  if (process.env.ERP_ACCESS_MAIL !== portal)
    return { error: 'Recovery is unavailable on this installation.' };
  const invalid = { error: 'This link is expired or invalid. Request a fresh link.' };
  const ticket = z
    .object({ id: z.string(), kind: z.enum(['invite', 'recovery']), proof: z.string().min(20) })
    .safeParse(await privateMail(portal, 'redeem', { token: input.tokenHash }));
  if (!ticket.success || (portal === 'ADMIN' && ticket.data.kind !== 'recovery')) return invalid;
  const { data, error } = await auth.verifyOtp({
    token_hash: ticket.data.proof,
    type: ticket.data.kind,
  });
  if (error || !data.session || !data.user?.email) return invalid;
  try {
    const { email, id } = data.user;
    if (recoveryAddress(portal, email, email) !== email) return invalid;
    const factor = data.user.factors?.find((f) => f.status === 'verified');
    if (factor) {
      if (!input.code || factor.factor_type !== 'totp')
        return {
          error:
            'Your authenticator is required. Request a fresh link and enter your current code.',
        };
      const checked = await auth.mfa.challengeAndVerify({ factorId: factor.id, code: input.code });
      if (checked.error)
        return { error: 'Invalid authenticator code. Request a fresh link and try again.' };
    }
    const changed = await auth.updateUser({ password: input.password });
    if (changed.error || changed.data.user.id !== id)
      return { error: 'Password declined. Request a fresh link and choose a different password.' };
    await revoke(id);
    await privateMail(portal, 'complete', { id: ticket.data.id, subject: id, email }).catch(
      () => null,
    );
    const signedOut = await auth.signOut({ scope: 'global' });
    return { updated: true, revocationPending: !!signedOut.error };
  } finally {
    await auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}
