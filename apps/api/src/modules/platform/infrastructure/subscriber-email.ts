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
    html: [
      '<!doctype html><html lang="en"><body style="margin:0;background:#f0f5fb">',
      '<div style="display:none;max-height:0;overflow:hidden">Your workspace is ready. Set a password to activate your administrator account.</div>',
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f0f5fb;font-family:Arial,sans-serif;color:#122b47;line-height:1.55"><tr><td align="center" style="padding:28px 12px">',
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:white;border-radius:16px;border:1px solid #d9e6f3">',
      '<tr><td style="padding:26px 30px;background:#102747;color:white;border-radius:16px 16px 0 0"><strong style="font-size:21px">Seri Mechan</strong><br><span style="font-size:11px;letter-spacing:2px;color:#90d8ff">ACCOUNTING &nbsp; / &nbsp; MALAYSIA</span></td></tr>',
      '<tr><td style="padding:30px"><h1 style="font-size:25px;line-height:1.25;margin:0 0 12px">Your workspace is ready</h1>',
      '<p style="margin:0 0 22px">Welcome to Seri Mechan Accounting. Set a password to activate your administrator account.</p>',
      '<div style="background:#eff6ff;border-left:3px solid #2161be;padding:16px 18px;margin-bottom:22px"><small>Administrator username</small><br><strong style="font-size:18px;overflow-wrap:anywhere">' +
        username +
        '</strong></div>',
      '<a style="display:inline-block;background:#175bc7;color:white;text-decoration:none;padding:14px 24px;font-weight:bold;border-radius:8px" href="' +
        activation.replaceAll('&', '&amp;') +
        '">Set your password &rarr;</a>',
      '<p style="font-size:13px;color:#506680;margin:16px 0 24px">' + expiry + '</p>',
      '<p style="border-top:1px solid #dce6ef;padding-top:20px;font-size:14px;margin:0">After activation, bookmark your sign-in page<br><a style="color:#1457ad;overflow-wrap:anywhere" href="' +
        signIn +
        '">' +
        signIn +
        '</a></p></td></tr></table>',
      '<p style="font-size:12px;color:#52647a">Keep your setup link private. We will never ask for your password by email.</p>',
      '</td></tr></table></body></html>',
    ].join(''),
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
