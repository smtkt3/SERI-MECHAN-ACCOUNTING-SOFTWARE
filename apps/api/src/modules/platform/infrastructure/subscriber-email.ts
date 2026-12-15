import { z } from 'zod';
import type { SubscriptionResult } from '@erp/contracts';

function publicOrigin(value: string) {
  return /^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.up\.railway\.app$/.test(value);
}

export const mailSettings = z.object({
  origin: z.string().refine(publicOrigin),
  from: z.email().refine((address) => !address.toLowerCase().endsWith('@resend.dev')),
  key: z.string().regex(/^re_[a-zA-Z0-9_-]{12,}$/),
});
type Settings = z.output<typeof mailSettings>;
interface Message {
  recipient: string;
  login: string;
  token: string;
  requestId: string;
}
export function invitationMessage(
  { origin, from }: Settings,
  { recipient, login, token }: Message,
) {
  // No free-form profile data in mail headers, text or HTML.
  const username = z
    .string()
    .regex(/^[a-z0-9-]{3,40}-admin$/)
    .parse(login);
  const signIn = origin + '/sign-in';
  const activation = origin + '/reset-password#type=invite&token_hash=' + encodeURIComponent(token);
  const subject = 'Activate your Seri Mechan Accounting workspace';
  const expiry =
    'This link works once and expires in one hour. If you did not expect this invitation, ignore this email.';
  return {
    from: 'Seri Mechan Accounting <' + from + '>',
    to: [z.email().parse(recipient)],
    subject,
    text: [
      subject,
      'Username: ' + username,
      'Set your password: ' + activation,
      'Sign in: ' + signIn,
      expiry,
    ].join('\n\n'),
    html:
      '<div style="max-width:520px;font-family:Arial,sans-serif;color:#142f4d;line-height:1.6;margin:auto;padding:24px">' +
      '<strong style="color:#137263">SERI MECHAN · MALAYSIA</strong><h1 style="font-size:24px">Welcome to Seri Mechan Accounting</h1>' +
      '<p>Your business workspace is ready. Set your own password to sign in.</p>' +
      '<p>Administrator username<br><strong>' +
      username +
      '</strong></p>' +
      '<p><a style="display:inline-block;padding:12px 20px;background:#175bc7;color:white;text-decoration:none;border-radius:8px" href="' +
      activation.replaceAll('&', '&amp;') +
      '">Set your password</a></p>' +
      '<p>Save your sign-in address<br><a href="' +
      signIn +
      '">' +
      signIn +
      '</a></p>' +
      '<p style="font-size:13px;color:#52647a">' +
      expiry +
      '</p></div>',
  };
}
export async function deliverInvitation(
  settings: Settings,
  message: Message,
  send = fetch,
): Promise<NonNullable<SubscriptionResult['invitation']>> {
  const body = JSON.stringify(invitationMessage(settings, message));
  try {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + settings.key,
        'Idempotency-Key': 'subscriber-invite/' + message.requestId,
      },
      body,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status >= 500 || response.status === 408 ? 'unknown' : 'failed' };
    }
    if (!z.object({ id: z.string().min(1) }).safeParse(await response.json()).success)
      return { status: 'unknown' };
    return { status: 'accepted', recipient: message.recipient };
  } catch {
    return { status: 'unknown' };
  }
}
