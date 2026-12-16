import { z } from 'zod';
import type { NativeInvitation } from '../application/subscription.service';

const invited = z.object({ id: z.uuid(), email: z.email() });
const issue = z.object({ error_code: z.string().optional() });

// The default template verifies at Supabase, then redirects with a one-time
// invitation session in the fragment. No activation proof goes to the console.
export async function sendSupabaseInvite(
  key: string,
  email: string,
  request: typeof fetch = fetch,
): Promise<NativeInvitation> {
  const endpoint = new URL('https://puwoukgphqxbwalfsseq.supabase.co/auth/v1/invite');
  endpoint.searchParams.set('redirect_to', 'http://127.0.0.1:54877/reset-password');
  try {
    const response = await request(endpoint, {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ email }),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = issue.safeParse(body).data?.error_code;
      if (response.status === 429 || code === 'over_email_send_rate_limit')
        return { status: 'failed', reason: 'rate-limit' };
      if (code === 'email_address_not_authorized') return { status: 'failed', reason: 'team-only' };
      if (code === 'email_exists' || code === 'user_already_exists')
        return { status: 'failed', reason: 'registered' };
      if (response.status >= 500 || response.status === 408) return { status: 'unknown' };
      return { status: 'failed', reason: 'unavailable' };
    }
    const identity = invited.safeParse(body);
    if (!identity.success || identity.data.email.toLowerCase() !== email.toLowerCase())
      return { status: 'unknown' };
    return { status: 'accepted', subject: identity.data.id };
  } catch {
    return { status: 'unknown' };
  }
}
