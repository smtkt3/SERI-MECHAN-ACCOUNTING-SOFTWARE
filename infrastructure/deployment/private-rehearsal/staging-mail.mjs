// Isolated rehearsal. Only the connector gateway can reach the internet.
// This private listener has no tunnel route, host port, DB credentials or Auth admin key.
import { dispatchId, mailHistory } from './mail-client.mjs';
import Fastify from 'fastify';
import {
  randomBytes,
  createHash,
  createHmac,
  createDecipheriv,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
const roots = {
  MY: 'https://my-staging.seritrip.com',
  BD: 'https://bd-staging.seritrip.com',
  ADMIN: 'https://admin.seritrip.com',
};
const ownerAlias = 'super-admin@platform.serimechan.localhost';
const sender = 'accounts@notify.seritrip.com';
const senderHeader = 'Seri Mechan <' + sender + '>';
const outcomes = new Map([
  ['email.delivered', 'Delivered'],
  ['email.bounced', 'Bounced'],
  ['email.failed', 'Failed'],
]);
const bdAlias = 'bd-admin@bd.serimechan.localhost';
const digest = (s) => createHash('sha256').update(s).digest('hex');
const equal = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  !!a &&
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
const nonce = () => randomBytes(32).toString('base64url');
export function validSignature(headers, payload, key, now = Date.now()) {
  const id = headers['webhook-id'] ?? headers['svix-id'],
    ts = headers['webhook-timestamp'] ?? headers['svix-timestamp'];
  const sig = headers['webhook-signature'] ?? headers['svix-signature'];
  if (
    !key ||
    typeof sig !== 'string' ||
    typeof id !== 'string' ||
    !/^\d{10}$/.test(ts) ||
    Math.abs(now / 1000 - Number(ts)) > 300
  )
    return false;
  const mac = createHmac('sha256', Buffer.from(key.replace(/^(?:v1,)?whsec_/, ''), 'base64'))
    .update(id + '.' + ts + '.' + payload)
    .digest('base64');
  return sig.split(' ').some((v) => equal(v, 'v1,' + mac));
}
const titles = {
  invite: 'Activate your account',
  recovery: 'Reset your password',
  password_changed: 'Password changed',
  new_device: 'New sign-in',
  suspended: 'Account suspended',
  resumed: 'Account restored',
  email_changed: 'Sign-in address changed',
  outage: 'Staging connection interrupted',
  restored: 'Staging connection restored',
};
const escape = (s) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export function renderMail(site, kind, token, login) {
  const portal = { MY: 'Malaysia', BD: 'Bangladesh', ADMIN: 'Super Admin' }[site];
  if (!portal || !Object.hasOwn(titles, kind)) throw Error('Unknown mail type');
  const title = titles[kind];
  const link = token
    ? roots[site] +
      (site === 'ADMIN' ? '/' : '/reset-password') +
      '#type=' +
      (site === 'ADMIN' ? 'recovery' : 'security') +
      '&token_hash=' +
      token
    : undefined;
  const detail =
    kind === 'invite'
      ? 'Your administrator invited you to the ' +
        portal +
        ' workspace. Set your own password to begin.'
      : kind === 'recovery'
        ? 'We received a request to reset your ' +
          portal +
          ' password. If this was you, continue below.'
        : kind === 'outage'
          ? 'An external availability check failed repeatedly. Check the staging PC and tunnel.'
          : kind === 'restored'
            ? 'The external staging checks have recovered.'
            : 'This security event occurred on your ' +
              portal +
              ' account. Contact your administrator if you did not expect it.';
  const hint = link
    ? 'This link works once and expires within 30 minutes. If you did not request it, you can ignore this message.'
    : 'We will never ask for your password by email.';
  const user = kind === 'invite' && login ? 'Username · ' + login : '';
  return {
    subject: '[Staging] ' + title + ' · Seri Mechan ' + portal,
    text: [title, detail, user, link, hint].filter(Boolean).join('\n\n'),
    html:
      '<div style="background:#eff4fa;padding:28px 10px;font:15px/1.6 Arial;color:#152e46"><div style="max-width:560px;margin:auto;border-radius:14px;overflow:hidden;background:white"><div style="background:#102942;color:white;padding:22px 30px"><b style="font-size:21px">Seri Mechan</b><br><span style="color:#82ebd1;font-size:12px;letter-spacing:1px">' +
      portal +
      ' · PRIVATE STAGING</span></div><div style="padding:26px 30px"><h1 style="font-size:24px;margin:0">' +
      title +
      '</h1><p>' +
      detail +
      '</p>' +
      (user ? '<p><b>' + escape(user) + '</b></p>' : '') +
      (link
        ? '<p style="margin:26px 0"><a href="' +
          escape(link) +
          '" style="background:#086d60;padding:14px 20px;display:inline-block;border-radius:8px;font-weight:bold;color:white;text-decoration:none">' +
          title +
          ' &rarr;</a></p>'
        : '') +
      '<p style="border-top:1px solid #dbe4f0;padding-top:16px;font-size:13px;color:#465972">' +
      hint +
      '</p></div></div></div>',
  };
}
function companyLabel(site, login) {
  if (site === 'ADMIN') return 'Super Admin';
  if (site === 'BD') return 'Bangladesh';
  // Only a server-validated business code may be used as the label.
  return /^[a-z0-9-]{3,40}-admin$/.test(login ?? '')
    ? login.slice(0, -6).toUpperCase()
    : 'Malaysia';
}
export async function restoreHistory(archive, rows) {
  for (const r of rows) {
    const kind = Object.keys(titles).find((k) => titles[k] === r.kind);
    if (
      !kind ||
      !Object.hasOwn(roots, r.site) ||
      !['Sent', 'Delivered', 'Bounced', 'Failed', 'Pending', 'Unknown'].includes(r.state)
    )
      throw Error('Unrecognised history');
    await archive.begin(
      {
        id: dispatchId(),
        site: r.site,
        kind: r.kind,
        at: r.at,
        company: companyLabel(r.site),
        subject: renderMail(r.site, kind).subject,
        state: r.state,
        action: r.action,
        imported: true,
      },
      'old/' + r.site + '/' + r.id,
    );
  }
  await archive.startup();
}
export function createMail(settings, send = fetch) {
  const { keys, inbox, provider } = settings;
  if (
    !inbox ||
    !provider ||
    !keys?.MY ||
    !keys.BD ||
    !keys.ADMIN ||
    new Set(Object.values(keys)).size !== 3
  )
    throw Error('Private mail profile incomplete');
  const api = Fastify({ logger: false, bodyLimit: 65536, requestTimeout: 10000 });
  api.removeAllContentTypeParsers();
  api.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, raw, done) =>
    done(null, raw),
  );
  const archive = settings.archive;
  // The active window is for short-lived proofs, provider races and rate limiting only.
  const history = [],
    tickets = new Map(),
    seen = new Map(),
    recipients = new Map();
  const mark = async (event, action) => {
    if (archive) await archive.change(event, action);
    event.action = action;
  };
  const expire = async () => {
    const now = Date.now();
    for (const [id, v] of seen) if (v <= now) seen.delete(id);
    for (const [key, item] of tickets)
      if (item.until <= now) {
        await mark(item.event, 'Expired');
        tickets.delete(key);
      }
  };
  const timer = setInterval(() => void expire().catch(() => {}), 30000);
  timer.unref();
  api.addHook('onClose', async () => clearInterval(timer));
  const record = (site, kind) => {
    const event = {
      id: dispatchId(),
      site,
      kind: titleFor(kind),
      at: new Date().toISOString(),
      state: 'Pending',
      action: '',
    };
    history.unshift(event);
    if (history.length > 200) history.length = 200;
    return event;
  };
  const titleFor = (kind) => titles[kind];
  async function deliver(
    site,
    kind,
    subject,
    proof,
    reference,
    login,
    until = Date.now() + 1800000,
    parent,
    notice,
  ) {
    await expire();
    const now = Date.now();
    if (
      !Object.hasOwn(roots, site) ||
      (!notice && !Object.hasOwn(titles, kind)) ||
      !reference ||
      seen.has(reference)
    )
      return false;
    if (history.filter((row) => Date.parse(row.at) > now - 3600000).length >= 36) return false;
    seen.set(reference, now + 3600000);
    const event = record(site, kind);
    if (notice) event.kind = notice.title;
    const key = proof ? nonce() : null;
    const content = notice?.content ?? renderMail(site, kind, key, login);
    event.subject = content.subject;
    event.company = notice?.company ?? companyLabel(site, login);
    event.parent = parent;
    if (key) event.action = 'Awaiting use';
    if (archive) {
      let saved;
      try {
        saved = await archive.begin(event, reference);
      } catch {
        seen.delete(reference);
        history.splice(history.indexOf(event), 1);
        throw Error('Mail history unavailable');
      }
      if (!saved.ok) {
        history.splice(history.indexOf(event), 1);
        return false;
      }
    }
    if (key) {
      for (const [k, item] of tickets)
        if (item.subject === subject && item.site === site && item.kind === kind) {
          await mark(item.event, 'Replaced');
          tickets.delete(k);
        }
      tickets.set(digest(key), { site, kind, subject, proof, login, until, event });
      event.action = 'Awaiting use';
    }
    try {
      const response = await send('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
        headers: {
          authorization: 'Bearer ' + provider,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'staging/' + digest(reference),
        },
        body: JSON.stringify({
          from: senderHeader,
          to: [inbox],
          ...(archive ? { tags: [{ name: 'mail_id', value: event.id }] } : {}),
          ...content,
        }),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && typeof body?.id === 'string' && /^[\w-]{1,180}$/.test(body.id)) {
        event.providerId = body.id;
        event.state = 'Sent';
      } else event.state = response.status >= 500 || response.ok ? 'Unknown' : 'Failed';
    } catch {
      event.state = 'Unknown';
    }
    if (key && event.state === 'Failed') {
      tickets.delete(digest(key));
      await mark(event, 'Unavailable');
    }
    const outcome = event.state;
    const detail = event.providerId
      ? { provider: event.providerId }
      : { reason: outcome === 'Unknown' ? 'Confirmation unavailable' : 'Provider declined' };
    if (archive) {
      // Retry only the idempotent local acknowledgement. Never replay the email.
      const persist = async () => archive.change(event, outcome, detail);
      try {
        await persist();
      } catch {
        const retry = setInterval(() => {
          void persist()
            .then(() => clearInterval(retry))
            .catch(() => {});
        }, 5000);
        retry.unref();
        return false;
      }
    }
    return outcome === 'Sent';
  }
  // Share one paced queue across both countries, including the operator tests.
  let nextSlot = 0;
  async function sendReminder(site, job) {
    if (
      !settings.notifications ||
      !settings.webhook ||
      !archive ||
      !equal(inbox, settings.allowedInbox) ||
      !['MY', 'BD'].includes(site) ||
      !job.ref?.startsWith('notification/' + site + '/') ||
      !/^[A-Za-z0-9 -]{1,70}$/.test(job.company) ||
      Object.hasOwn(job, 'recipient')
    )
      throw Error('Reminder disabled');
    const { notification } = await import('./notification-email.mjs');
    const at = Math.max(Date.now(), nextSlot);
    nextSlot = at + 1100;
    if (at > Date.now()) await new Promise((resolve) => setTimeout(resolve, at - Date.now()));
    const notice = notification(site, job);
    return deliver(site, job.kind, null, null, job.ref, undefined, undefined, undefined, {
      ...notice,
      company: job.company,
    });
  }
  async function processEvent(headers, raw) {
    if (!validSignature(headers, raw, settings.webhook)) return false;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return false;
    }
    // Acknowledge unrelated team events without retaining their data or logging them.
    const status = outcomes.get(event?.type);
    const data = event?.data;
    if (
      !status ||
      typeof data?.email_id !== 'string' ||
      ![sender, senderHeader].includes(data.from) ||
      !Array.isArray(data.to) ||
      data.to.length !== 1 ||
      typeof data.to[0] !== 'string' ||
      !equal(data.to[0].toLowerCase(), inbox) ||
      [data.cc, data.bcc].some(
        (list) => list != null && (!Array.isArray(list) || list.length !== 0),
      )
    )
      return true;
    const timestamp = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN;
    if (!Number.isFinite(timestamp)) return true;
    const message = history.find((row) => row.providerId === data.email_id);
    if (archive) {
      const reason =
        status === 'Bounced'
          ? data.bounce?.type === 'Temporary'
            ? 'Mailbox unavailable'
            : 'Recipient rejected'
          : status === 'Failed'
            ? 'Delivery failed'
            : undefined;
      const sourceId =
        typeof data.tags?.mail_id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          data.tags.mail_id,
        )
          ? data.tags.mail_id
          : undefined;
      const matched = await archive.webhook(
        data.email_id,
        status,
        new Date(timestamp).toISOString(),
        headers['svix-id'] ?? headers['webhook-id'],
        reason,
        sourceId,
      );
      if (!matched && (message || history.some((r) => r.state === 'Pending'))) return 'retry';
      if (!message) return true;
    }
    if (!message) {
      // If Resend beats its own send response, request a retry. Never buffer unknown payloads.
      return history.some((row) => row.state === 'Pending') ? 'retry' : true;
    }
    if (message.eventTime === undefined || timestamp > message.eventTime) {
      message.state = status;
      message.eventTime = timestamp;
    }
    return true;
  }
  api.post('/:site/:action', async (req, reply) => {
    await expire();
    const { site, action } = req.params;
    if (!Object.hasOwn(keys, site)) return reply.code(403).send({});
    const raw = req.body;
    if (typeof raw !== 'string' || raw.length > 65536) return reply.code(400).send({});
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return reply.code(400).send({});
    }
    const reject = () => reply.code(403).send({});
    if (action === 'hook') {
      if (site === 'ADMIN' || !validSignature(req.headers, raw, keys[site])) return reject();
      const email = input?.user?.email?.toLowerCase();
      const kind = input?.email_data?.email_action_type,
        proof = input?.email_data?.token_hash;
      if (!email || !['invite', 'recovery', 'password_changed'].includes(kind)) return reject();
      const target = site === 'MY' && email === ownerAlias ? 'ADMIN' : site;
      const owner = target === 'ADMIN' || (site === 'BD' && email === bdAlias);
      if (kind === 'invite' && owner) return reject();
      if (kind === 'recovery' && !input.user.email_confirmed_at && !input.user.confirmed_at)
        return reject();
      if (!owner && !equal(email, inbox) && !equal(recipients.get(digest(email)), input.user.id))
        return reject();
      if (kind !== 'password_changed' && !/^[A-Za-z0-9_-]{20,512}$/.test(proof ?? ''))
        return reject();
      const ref = req.headers['webhook-id'];
      if (seen.has(ref)) return {};
      const ok = await deliver(
        target,
        kind,
        input.user.id,
        kind === 'password_changed' ? null : proof,
        ref,
        email.split('@')[0],
      );
      return ok ? {} : reply.code(502).send({});
    }
    if (!equal(req.headers.authorization, 'Bearer ' + keys[site])) return reject();
    // Owner-only internal smoke test. No caller-controlled recipient, free text or URL.
    if (site === 'ADMIN' && action === 'test-notification' && settings.notifications && archive) {
      if (
        !input ||
        Object.keys(input).sort().join(',') !== 'kind,site' ||
        !['MY', 'BD'].includes(input.site) ||
        !['task', 'bill', 'term'].includes(input.kind) ||
        (input.kind === 'term' && input.site !== 'MY')
      )
        return reject();
      const state = await archive.notification(input.site, { op: 'notifications', preview: true });
      if (!state.eligible || state.unavailable || (input.kind === 'term' && !state.subscriptions))
        return reject();
      return {
        accepted: await sendReminder(input.site, {
          kind: input.kind,
          company: input.site + ' delivery test',
          sample: true,
          ref: 'notification/' + input.site + '/smoke-v1/' + input.kind,
        }),
      };
    }
    // A country worker can register a submission it has already made. This route
    // cannot send email, change the recipient, or assert final delivery.
    if (action === 'record' && archive && site !== 'ADMIN') {
      const categories = {
        calendar: 'Calendar reminder',
        billing: 'Billing notification',
        customer: 'Customer notification',
      };
      if (
        !Object.hasOwn(categories, input?.kind) ||
        !equal(input.recipient, inbox) ||
        !/^[\w-]{1,180}$/.test(input.providerId ?? '') ||
        !/^[A-Za-z0-9 -]{1,70}$/.test(input.company ?? '')
      )
        return reject();
      const kind = categories[input.kind];
      const row = {
        site,
        id: dispatchId(),
        at: new Date().toISOString(),
        company: input.company,
        subject: kind,
        kind,
        state: 'Sent',
      };
      const result = await archive.begin(
        row,
        'worker/' + site + '/' + input.providerId,
        input.providerId,
      );
      return { ok: result.ok || result.duplicate };
    }
    if (action === 'invite' && site === 'MY') {
      if (
        !equal(input.recipient?.toLowerCase(), inbox) ||
        !/^[-a-z0-9]{3,40}-admin$/.test(input.login) ||
        !/^[-a-zA-Z0-9_]{20,512}$/.test(input.token) ||
        !input.requestId
      )
        return reject();
      const ok = await deliver(
        site,
        'invite',
        input.login,
        input.token,
        input.requestId,
        input.login,
      );
      return { accepted: ok };
    }
    if (action === 'redeem') {
      const key = digest(String(input.token));
      const item = tickets.get(key);
      if (!item || item.site !== site || item.event.state === 'Pending') return reject();
      tickets.delete(key);
      await mark(item.event, 'Link opened');
      return { proof: item.proof, kind: item.kind, id: item.event.id, login: item.login };
    }
    if (action === 'complete') {
      const event = history.find(
        (e) => e.id === input.id && e.site === site && e.action === 'Link opened',
      );
      if (!event) return reject();
      await mark(event, event.kind === titles.invite ? 'Activated' : 'Password changed');
      if (
        site === 'MY' &&
        event.action === 'Activated' &&
        /^[a-z0-9-]{3,40}-admin@subscriber\.serimechan\.localhost$/.test(input.email)
      )
        recipients.set(digest(input.email), input.subject);
      await deliver(site, 'password_changed', input.subject, null, 'done-' + event.id);
      return {};
    }
    if (action === 'notice') {
      if (
        !['password_changed', 'new_device'].includes(input.kind) ||
        !input.subject ||
        !input.email
      )
        return reject();
      const owner =
        (site === 'ADMIN' && input.email === ownerAlias) ||
        (site === 'BD' && input.email === bdAlias);
      if (
        !owner &&
        !equal(input.email, inbox) &&
        !equal(recipients.get(digest(input.email)), input.subject)
      )
        return reject();
      const reference =
        site + '/' + input.kind + '/' + input.subject + '/' + Math.floor(Date.now() / 60000);
      return { accepted: await deliver(site, input.kind, input.subject, null, reference) };
    }
    if (action === 'status' && site === 'ADMIN' && archive) {
      const result = await archive.list(input);
      for (const row of result.events)
        row.active = Array.from(tickets.values()).some(
          (t) => t.event.id === row.id && t.until > Date.now(),
        );
      return {
        ...result,
        verifiedEvents: !!settings.webhook,
        health: [...(settings.health ?? []), ...(settings.schedule ?? [])],
      };
    }
    if (action === 'status' && site === 'ADMIN')
      return {
        events: history.map(({ id, site, kind, at, state, action }) => ({
          id,
          site,
          kind,
          at,
          state,
          action,
        })),
        verifiedEvents: !!settings.webhook,
        health: settings.health ?? [],
      };
    if (action === 'revoke' && site === 'ADMIN') {
      for (const [key, item] of tickets)
        if (item.event.id === input.id) {
          tickets.delete(key);
          await mark(item.event, 'Revoked');
          return { ok: true };
        }
    }
    if (action === 'resend' && site === 'ADMIN') {
      for (const item of tickets.values())
        if (
          item.event.id === input.id &&
          ['Sent', 'Delivered'].includes(item.event.state) &&
          item.until > Date.now() &&
          Date.now() - Date.parse(item.event.at) > 60000
        )
          return {
            ok: await deliver(
              item.site,
              item.kind,
              item.subject,
              item.proof,
              nonce(),
              item.login,
              item.until,
              item.event.id,
            ),
          };
    }
    return reject();
  });
  return { api, processEvent, deliver, sendReminder };
}
export function openProfile(sealed, wrappingKey) {
  if (sealed.length <= 28 || sealed.length > 65536) throw Error('Invalid staging mail file');
  const key = Buffer.from(wrappingKey ?? '', 'base64');
  let plaintext;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    cipher.setAuthTag(sealed.subarray(12, 28));
    plaintext = cipher.update(sealed.subarray(28));
    cipher.final();
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw Error('Cannot open staging mail profile');
  } finally {
    key.fill(0);
    plaintext?.fill(0);
  }
}
export async function startMail() {
  const config = openProfile(
    readFileSync('/run/secrets/staging-mail'),
    process.env.STAGING_MAIL_WRAP,
  );
  delete process.env.STAGING_MAIL_WRAP;
  if (!equal(config.inbox, process.env.OWNER_EMAIL?.trim().toLowerCase()))
    throw Error('Staging owner mismatch');
  config.allowedInbox = process.env.OWNER_EMAIL?.trim().toLowerCase();
  config.archive = mailHistory();
  await restoreHistory(config.archive, config.prior ?? []);
  delete config.prior;
  const relay = createMail(config);
  if (config.notifications) {
    const { notificationCycle } = await import('./notification-email.mjs');
    config.schedule = [];
    for (const site of ['MY', 'BD']) {
      let stopped = false,
        timer;
      const tick = async () => {
        let ok = false;
        try {
          ok = await notificationCycle(site, config.archive, relay.sendReminder);
        } catch {
          /* retry the country on next tick */
        }
        const name = site + ' reminders';
        config.schedule = [
          ...config.schedule.filter((x) => x.name !== name),
          { name, ok, at: new Date().toISOString() },
        ];
        if (!stopped) timer = setTimeout(tick, 60000 - (Date.now() % 60000)).unref();
      };
      relay.api.addHook('onClose', async () => {
        stopped = true;
        clearTimeout(timer);
      });
      void tick();
    }
  }
  let failures = 0,
    notified = false;
  const probe = async (name, url, redirect = false) => {
    let ok = false;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(8000),
        redirect: 'manual',
        cache: 'no-store',
      });
      ok = redirect
        ? [301, 302, 303, 307, 308].includes(response.status) &&
          /^https:\/\/gentle-recipe-d528\.cloudflareaccess\.com\//.test(
            response.headers.get('location') ?? '',
          )
        : response.status === 200;
      await response.body?.cancel();
    } catch {
      /* No response content, URLs or identity parameters in logs. */
    }
    return { name, ok, at: new Date().toISOString() };
  };
  const check = async () => {
    config.health = await Promise.all([
      probe('MY login', roots.MY + '/sign-in'),
      probe('BD login', roots.BD + '/sign-in'),
      probe('Admin Access', roots.ADMIN + '/', true),
      probe('MY API and database', 'http://seritrip-private-my-database-1:54880/api/private-mail'),
      probe('BD API and database', 'http://seritrip-private-bd-database-1:4868/api/private-mail'),
      probe('Tunnel 1', 'http://127.0.0.1:20241/ready'),
      probe('Tunnel 2', 'http://127.0.0.1:20242/ready'),
    ]);
    failures = config.health.every((h) => h.ok) ? 0 : failures + 1;
    if (failures >= 3 && !notified) {
      notified = await relay.deliver(
        'ADMIN',
        'outage',
        null,
        null,
        'outage-' + Math.floor(Date.now() / 3600000),
      );
    } else if (!failures && notified) {
      notified = false;
      await relay.deliver(
        'ADMIN',
        'restored',
        null,
        null,
        'restored-' + Math.floor(Date.now() / 3600000),
      );
    }
  };
  const timer = setInterval(() => void check().catch(() => {}), 60000);
  timer.unref();
  relay.api.addHook('onClose', async () => clearInterval(timer));
  void check().catch(() => {});
  await relay.api.listen({ host: '0.0.0.0', port: 8108 });
  return relay;
}
