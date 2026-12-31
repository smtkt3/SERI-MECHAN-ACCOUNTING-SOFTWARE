import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { SMTPServer } from 'smtp-server';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { MailAccount } from '@erp/contracts';
import { check, escapeHtml, MailIssue } from './documents.mts';

export type Provider = 'google' | 'microsoft';
const MS = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const providers = {
  google: {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://www.googleapis.com/auth/gmail.send',
    profile: 'https://openidconnect.googleapis.com/v1/userinfo',
    send: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
  },
  microsoft: {
    auth: MS + '/authorize',
    token: MS + '/token',
    scope:
      'openid email offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read',
    profile: 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',
    send: 'https://graph.microsoft.com/v1.0/me/sendMail',
  },
};
interface WebClient {
  id: string;
  secret: string;
  callback: string;
  provider: Provider;
}
type Http = (url: string, init: RequestInit) => Promise<Response>;
const nonce = () => randomBytes(32).toString('base64url');
export function authorize(c: WebClient, subject: string) {
  const p = providers[c.provider],
    state = nonce(),
    verifier = nonce();
  const params = new URLSearchParams({
    client_id: c.id,
    response_type: 'code',
    scope: p.scope,
    redirect_uri: c.callback,
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(c.provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : {}),
  });
  return {
    url: p.auth + '?' + params.toString(),
    subject,
    state,
    verifier,
    expires: Date.now() + 300000,
    provider: c.provider,
  };
}
async function call(http: Http, url: string, request: RequestInit) {
  const res = await http(url, {
    ...request,
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error('PROVIDER_' + String(res.status));
  return res;
}
async function tokens(c: WebClient, http: Http, params: Record<string, string>) {
  const response = await call(http, providers[c.provider].token, {
    method: 'POST',
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }),
  });
  return z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive(),
    })
    .parse(await response.json());
}
export async function complete(
  c: WebClient,
  http: Http,
  pending: ReturnType<typeof authorize>,
  state: string,
  code: string,
  subject: string,
) {
  check(
    pending.subject === subject &&
      pending.provider === c.provider &&
      pending.expires > Date.now() &&
      Buffer.byteLength(state) === Buffer.byteLength(pending.state) &&
      timingSafeEqual(Buffer.from(state), Buffer.from(pending.state)),
    'Connection request expired. Start again.',
  );
  pending.expires = 0;
  const t = await tokens(c, http, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: c.callback,
    code_verifier: pending.verifier,
  });
  const profile = await call(http, providers[c.provider].profile, {
    headers: { Authorization: 'Bearer ' + t.access_token },
  });
  const data = z
    .object({
      email: z.string().optional(),
      email_verified: z.boolean().optional(),
      mail: z.string().nullable().optional(),
      userPrincipalName: z.string().optional(),
    })
    .parse(await profile.json());
  check(
    t.refresh_token && (c.provider !== 'google' || data.email_verified),
    'Mailbox verification failed.',
  );
  return {
    address: z
      .email()
      .parse(c.provider === 'google' ? data.email : (data.mail ?? data.userPrincipalName)),
    tokens: t,
  };
}
export const refresh = (c: WebClient, http: Http, token: string) =>
  tokens(c, http, { grant_type: 'refresh_token', refresh_token: token });
export async function domainOperation(
  http: Http,
  key: string,
  domain: string,
  id?: string,
  verify = false,
) {
  const path = id ? '/' + z.uuid().parse(id) + (verify ? '/verify' : '') : '';
  const response = await call(http, 'https://api.resend.com/domains' + path, {
    method: id && !verify ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: id ? undefined : JSON.stringify({ name: z.hostname().parse(domain) }),
  });
  return z
    .object({
      id: z.string(),
      name: z.string().optional(),
      status: z.string().optional(),
      records: z
        .array(z.object({ name: z.string(), type: z.string(), value: z.string() }))
        .optional(),
    })
    .parse(await response.json());
}
interface Letter {
  id: string;
  account: MailAccount;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  pdf?: Buffer;
  files?: { filename: string; content: Buffer }[];
}
function parts(m: Letter) {
  return m.files ?? (m.pdf ? [{ filename: 'document.pdf', content: m.pdf }] : []);
}
function message(m: Letter) {
  return {
    from: { name: m.account.name, address: m.account.address },
    replyTo: m.account.replyTo,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    text: m.body,
    html: '<div style="font:15px/1.6 Arial;white-space:pre-wrap">' + escapeHtml(m.body) + '</div>',
    messageId: '<' + m.id + '@mail.localhost>',
    attachments: parts(m).map((part) => ({ ...part, contentType: 'application/pdf' })),
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}
export async function submitProvider(
  m: Letter,
  secrets: { token: string; verified: string; allowedSmtp?: string[] },
  http: Http,
) {
  const a = m.account;
  check(secrets.verified.toLowerCase() === a.address.toLowerCase(), 'Unverified sender');
  if (a.provider === 'smtp') {
    check(
      a.host && secrets.allowedSmtp?.includes(a.host) && (a.port === 465 || a.port === 587),
      'SMTP endpoint not approved',
    );
    const smtp = nodemailer.createTransport({
      host: a.host,
      port: a.port,
      secure: a.port === 465,
      requireTLS: true,
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, servername: a.host },
      auth: { user: a.username?.trim() ? a.username : a.address, pass: secrets.token },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const info = await smtp.sendMail(message(m));
    check(!info.rejected.length, 'Some recipients were refused. Review before resending.');
    return;
  }
  const auth = { Authorization: 'Bearer ' + secrets.token };
  if (a.provider === 'domain') {
    check(a.domain === a.address.split('@')[1], 'Sending domain mismatch');
    await call(http, 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': m.id },
      body: JSON.stringify({
        from: a.address,
        to: m.to,
        cc: m.cc,
        bcc: m.bcc,
        reply_to: a.replyTo,
        subject: m.subject,
        text: m.body,
        attachments: parts(m).map((part) => ({
          filename: part.filename,
          content: part.content.toString('base64'),
        })),
      }),
    });
    return;
  }
  const out = await nodemailer
    .createTransport({ streamTransport: true, buffer: true, newline: 'windows' })
    .sendMail(message(m));
  const google = a.provider === 'google';
  check(Buffer.isBuffer(out.message), 'Could not encode message.');
  await call(http, providers[a.provider].send, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': google ? 'application/json' : 'text/plain' },
    body: google
      ? JSON.stringify({ raw: out.message.toString('base64url') })
      : out.message.toString('base64'),
  });
}
// The local installer constructs only this transport. It never opens a user-supplied
// host or submits a request to an external identity, SMTP, or domain service.
// Exercise the provider-specific request encoders locally. There is no fetch
// fallback. The loopback SMTP sink is the only network destination.
async function isolatedLetter(letter: Letter) {
  const { account: a } = letter;
  if (a.provider === 'smtp') return message(letter);
  const testToken = nonce();
  const id = 'a08ef960-e4fe-4415-915d-01f684099c01';
  const localClient: Http = (url, request) => Promise.resolve(localResponse(url, request));
  function localResponse(url: string, request: RequestInit) {
    if (a.provider === 'domain') {
      const path = 'https://api.resend.com/domains';
      if (url === path || url === path + '/' + id + '/verify') return Response.json({ id });
      if (url === path + '/' + id) return Response.json({ id, name: a.domain, status: 'verified' });
    } else if (a.provider !== 'smtp') {
      const provider = providers[a.provider];
      if (url === provider.token && request.body instanceof URLSearchParams)
        return Response.json({ access_token: testToken, expires_in: 3600, refresh_token: nonce() });
      if (url === provider.profile)
        return Response.json(
          a.provider === 'google'
            ? { email_verified: true, email: a.address }
            : { mail: a.address },
        );
    }
    throw new MailIssue('Unknown local mailbox operation.');
  }
  let verified: string;
  if (a.provider === 'domain') {
    check(a.domain, 'Enter a sending domain.');
    const domain = await domainOperation(localClient, testToken, a.domain);
    await domainOperation(localClient, testToken, a.domain, domain.id, true);
    const status = await domainOperation(localClient, testToken, a.domain, domain.id);
    check(status.status === 'verified' && status.name === a.domain, 'Test domain mismatch.');
    verified = a.address;
  } else {
    const client = {
      provider: a.provider,
      id: 'local',
      secret: nonce(),
      callback: 'https://localhost/mail-test',
    };
    const pending = authorize(client, a.owner);
    const grant = await complete(client, localClient, pending, pending.state, nonce(), a.owner);
    check(grant.tokens.refresh_token, 'Refresh grant missing.');
    const rotated = await refresh(client, localClient, grant.tokens.refresh_token);
    check(rotated.access_token === testToken, 'Mailbox connection failed.');
    verified = grant.address;
  }
  let raw: Buffer | undefined;
  await submitProvider(letter, { token: testToken, verified }, (url, request) => {
    check(request.method === 'POST' && typeof request.body === 'string', 'Invalid test envelope.');
    if (a.provider === 'domain') {
      check(url === 'https://api.resend.com/emails', 'Unexpected delivery target.');
      const payload = z
        .object({
          from: z.string(),
          to: z.array(z.string()),
          attachments: z.array(z.object({ content: z.string() })).optional(),
        })
        .parse(JSON.parse(request.body));
      check(
        payload.from === a.address &&
          payload.to.join(',') === letter.to.join(',') &&
          (payload.attachments?.length ?? 0) === parts(letter).length &&
          parts(letter).every(
            (p, i) => payload.attachments?.[i]?.content === p.content.toString('base64'),
          ),
        'Invalid domain message.',
      );
    } else {
      check(
        a.provider !== 'smtp' && url === providers[a.provider].send,
        'Unexpected delivery target.',
      );
      const mime =
        a.provider === 'google'
          ? z.object({ raw: z.string() }).parse(JSON.parse(request.body)).raw
          : request.body;
      const bytes = Buffer.from(mime, 'base64');
      const end = bytes.indexOf('\r\n\r\n');
      check(end > 0, 'Invalid provider message.');
      // Providers remove Bcc after resolving the envelope.
      const headers = bytes
        .subarray(0, end)
        .toString('utf8')
        .replace(/\r\nBcc:[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/gi, '');
      raw = Buffer.concat([Buffer.from(headers), bytes.subarray(end)]);
    }
    return Promise.resolve(Response.json({ id }));
  });
  return raw
    ? { raw, envelope: { from: a.address, to: [...letter.to, ...letter.cc, ...letter.bcc] } }
    : message(letter);
}
export async function captureMailbox() {
  const secret = nonce();
  const received = new Map<string, Buffer>();
  const server = new SMTPServer({
    name: 'mail.localhost',
    size: 8500000,
    disabledCommands: ['STARTTLS'],
    disableReverseLookup: true,
    allowInsecureAuth: true,
    authMethods: ['PLAIN'],
    onAuth(auth, _session, cb) {
      if (auth.username === 'capture' && auth.password === secret) cb(null, { user: 'capture' });
      else cb(Error('Unauthorised'));
    },
    onData(stream, _session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (data: Buffer) => {
        if (!stream.sizeExceeded) chunks.push(data);
      });
      stream.once('end', () => {
        const raw = Buffer.concat(chunks),
          id = /Message-ID: <([a-f0-9-]+)@mail\.localhost>/i.exec(
            raw.toString('ascii', 0, 8192),
          )?.[1];
        if (!id || stream.sizeExceeded) {
          cb(Error('Invalid local envelope'));
          return;
        }
        received.set(id, raw);
        cb(null, 'Captured locally');
      });
    },
  });
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ok);
  });
  const addr = (server as unknown as { server: { address(): { port: number } } }).server.address();
  const transport = nodemailer.createTransport({
    host: '127.0.0.1',
    port: addr.port,
    ignoreTLS: true,
    auth: { user: 'capture', pass: secret },
    connectionTimeout: 5000,
    socketTimeout: 10000,
  });
  return {
    close: () => {
      server.close();
    },
    async send(letter: Letter) {
      const envelope = [...letter.to, ...letter.cc, ...letter.bcc];
      if (envelope.some((x) => x.endsWith('@bounce.test'))) return 'Bounced' as const;
      if (envelope.some((x) => x.endsWith('@fail.test'))) return 'Failed' as const;
      const sent = await transport.sendMail(await isolatedLetter(letter));
      const raw = received.get(letter.id);
      received.delete(letter.id);
      check(
        raw &&
          sent.accepted.length === envelope.length &&
          !sent.rejected.length &&
          !/^Bcc:/im.test(raw.toString('utf8', 0, raw.indexOf('\r\n\r\n'))) &&
          parts(letter).every((p) => raw.includes(p.filename) && raw.includes('application/pdf')),
        'Local delivery could not be confirmed',
      );
      return { raw };
    },
  };
}
