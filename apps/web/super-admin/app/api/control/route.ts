import { randomBytes, randomUUID } from 'node:crypto';
import { type NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  clientRequest,
  clientWorkspace,
  privateOperator,
  privateOperatorCommand,
  operatorPanelSchema,
  editionRehearsalOverviewSchema,
  editionRehearsalRequestSchema,
  subscriptionRequestSchema,
  subscriberBrowseSchema,
} from '@erp/contracts';
import { connection } from './connection';
import { localHistory } from '../../../../src/shared/server/seri-history';
import { seriCommand } from '@erp/contracts';
import { infer } from '../../../../src/shared/server/seri-qwen';
import { turnSchema } from '../../../../src/shared/seri-conversation';
import { countrySupport } from './country-support';
import { localBriefing } from './local-briefing';
import { mailRequest } from '../../mail-contract';
import { deskRequest } from '../../desk-contract';
import { measured, performanceSummary } from './performance-summary';
import { readMonitor } from './read-monitor';

import {
  privateMail,
  forgotRequest,
  resetRequest,
  requestRecovery,
  finishRecovery,
} from '../../../../src/shared/server/account-recovery';
const code = z.string().regex(/^\d{6}$/);
const securityRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('securityStatus') }),
  z.strictObject({ action: z.literal('closeSession'), id: z.uuid() }),
  z.strictObject({
    action: z.literal('changePassword'),
    current: z.string().min(1).max(128),
    password: z.string().min(12).max(128),
    code,
  }),
  z.strictObject({ action: z.literal('replaceFactor'), code }),
  z.strictObject({ action: z.literal('confirmFactor'), code }),
  z.strictObject({ action: z.literal('cancelFactor') }),
]);
const input = (rehearsal: boolean) =>
  z.discriminatedUnion('action', [
    ...securityRequest.options,
    z.strictObject({ action: z.literal('workspace'), request: clientRequest }),
    deskRequest,
    mailRequest,
    z.strictObject({ action: z.literal('localHistory'), command: seriCommand }),
    z.strictObject({ action: z.literal('localConversation'), turn: turnSchema }),
    z.strictObject({
      action: z.literal('mailStatus'),
      query: z
        .strictObject({
          site: z.enum(['MY', 'BD', 'ADMIN']).optional(),
          state: z
            .enum(['Pending', 'Sent', 'Unknown', 'Failed', 'Delivered', 'Bounced'])
            .optional(),
          q: z.string().max(100).optional(),
          company: z.string().max(80).optional(),
          from: z.iso.date().optional(),
          to: z.iso.date().optional(),
          limit: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(50),
          cursor: z.strictObject({ at: z.iso.datetime(), id: z.uuid() }).optional(),
        })
        .optional(),
    }),
    z.strictObject({
      action: z.literal('mailAction'),
      operation: z.enum(['revoke', 'resend']),
      id: z.uuid(),
    }),
    forgotRequest,
    resetRequest,
    z.strictObject({
      action: z.literal('monitor'),
      page: z.int().min(1).max(100000).default(1),
      search: z.string().max(80).default(''),
      health: z.boolean().optional(),
      passive: z.boolean().optional(),
    }),
    z.strictObject({
      action: z.literal('login'),
      username: z.union([z.literal('super-admin'), z.email().max(254).toLowerCase()]),
      password: z.string().min(1).max(128),
    }),
    z.strictObject({ action: z.literal('verify'), code: z.string().regex(/^\d{6}$/) }),
    z.strictObject({
      action: z.literal('activate'),
      token: z.string().min(20).max(512),
      password: z.string().min(12).max(128),
    }),
    z.strictObject({ action: z.literal('overview'), query: subscriberBrowseSchema.optional() }),
    z.strictObject({ action: z.literal('logout') }),
    z.strictObject({ action: z.literal('sessionStatus') }),
    z.strictObject({
      action: z.literal('commit'),
      request: rehearsal ? editionRehearsalRequestSchema : subscriptionRequestSchema,
    }),
  ]);
const standardInput = input(false);
const rehearsalInput = input(true);
const native = process.env.ERP_PRIVATE_OPERATOR === '1';
const cookie = native
  ? 'sm_platform_staging'
  : process.env.PLATFORM_LOCAL_EDITIONS === '1'
    ? 'sm_platform_rehearsal'
    : 'sm_platform_local';
const testProfile = process.env.PLATFORM_TEST_PROFILE === '1';
const testUntil = Date.parse(process.env.PLATFORM_TEST_UNTIL ?? '');
const operator = testProfile
  ? 'super-admin@test.platform.serimechan.localhost'
  : 'super-admin@platform.serimechan.localhost';
interface Session {
  subject: string;
  delegate: boolean;
  handle: string;
  started: number;
  last: number;
  pending?: string;
  client: SupabaseClient;
  expires: number;
  factor?: string;
  verified: boolean;
  busy: boolean;
  rehearsalReady?: boolean;
}
const sessions = new Map<string, Session>();
const failures: number[] = [];
const client = () => {
  const key = process.env.PLATFORM_PUBLIC_KEY;
  if (!key) throw Error('Missing platform configuration.');
  return createClient(connection().auth, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
};
function respond(data: unknown, status = 200, key?: string) {
  const r = NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (key !== undefined)
    r.cookies.set(cookie, key, {
      httpOnly: true,
      secure: native,
      sameSite: 'strict',
      path: '/api/control',
      maxAge: key ? 28800 : 0,
    });
  return r;
}
const fail = (error: string, status = 400) => respond({ error }, status);
const invalid = () => respond({ error: 'Sign in to continue.' }, 401, '');
const logins: { time: number; event: string; subject?: string }[] = [];
let idle = 30;
let outages = 0;
const record = (event: string, subject?: string) => {
  logins.unshift({ time: Date.now(), event, subject });
  if (logins.length > 100) logins.pop();
};
function newSession(subject: string, delegate: boolean) {
  return { subject, delegate, started: Date.now(), last: Date.now(), handle: randomUUID() };
}
function closeSession(key: string, s: Session, event: string) {
  sessions.delete(key);
  if (s.verified) record(event, s.subject);
  void s.client.auth.signOut({ scope: 'local' }).catch(() => undefined);
}
function expireOthers(subject: string) {
  for (const [key, s] of sessions)
    if (s.subject === subject) closeSession(key, s, 'Security sign-out');
}
const activity = (current: Session) => ({
  active: [...sessions.values()]
    .filter((s) => s.verified && s.subject === current.subject)
    .map((s) => ({ id: s.handle, started: s.started, last: s.last, current: s === current })),
  log: logins
    .filter((row) => row.subject === current.subject || (!current.delegate && !row.subject))
    .slice(0, 20)
    .map(({ time, event }) => ({ time, event })),
  idle,
});
async function secure(current: Session, body: z.infer<typeof securityRequest>, key: string) {
  const auth = current.client.auth;
  if (current.busy) return fail('A security check is in progress.');
  current.busy = true;
  try {
    if (body.action === 'securityStatus') {
      const all = await auth.mfa.listFactors();
      if (all.error) return fail('Could not check your authenticator.');
      return respond({
        ...activity(current),
        factors: all.data.totp.length,
        pending: !!current.pending,
      });
    }
    if (body.action === 'closeSession') {
      const other = [...sessions.entries()].find(
        ([, s]) =>
          s !== current && s.verified && s.subject === current.subject && s.handle === body.id,
      );
      if (!other) return fail('This console session has already ended.');
      closeSession(other[0], other[1], 'Session revoked');
      return respond({ ok: true });
    }
    if (body.action === 'cancelFactor') {
      if (current.pending) {
        const result = await auth.mfa.unenroll({ factorId: current.pending });
        if (result.error) return fail('Could not cancel setup. Try again.');
        delete current.pending;
      }
      return respond({ ok: true });
    }
    if (!current.factor || failures.length >= 15)
      return fail('Please wait a minute before retrying.', 429);
    failures.push(Date.now());
    if (body.action === 'confirmFactor') {
      if (!current.pending) return fail('Start authenticator replacement again.');
      const next = current.pending;
      const check = await auth.mfa.challengeAndVerify({ factorId: next, code: body.code });
      if (check.error) return fail('Use the six digits from the new authenticator.');
      if (sessions.get(key) !== current) return invalid();
      const previous = current.factor;
      current.factor = next;
      delete current.pending;
      const removal = await auth.mfa.unenroll({ factorId: previous });
      record(
        removal.error ? 'Second factor added · old factor still active' : 'Authenticator replaced',
        current.subject,
      );
      await auth.signOut({ scope: 'global' }).catch(() => undefined);
      expireOthers(current.subject);
      return respond(
        {
          signedOut: true,
          warning: removal.error
            ? 'New factor verified. Old factor removal failed. Keep both devices.'
            : undefined,
        },
        200,
        '',
      );
    }
    const verified = await auth.mfa.challengeAndVerify({
      factorId: current.factor,
      code: body.code,
    });
    if (verified.error) return fail('Use a fresh code from your current authenticator.');
    if (sessions.get(key) !== current) return invalid();
    if (body.action === 'changePassword') {
      const fresh = client();
      const email = verified.data.user.email;
      if (!email) return invalid();
      const check = await fresh.auth.signInWithPassword({ email, password: body.current });
      if (check.error || check.data.user.id !== current.subject)
        return fail('Check the current password.');
      await fresh.auth.signOut({ scope: 'local' });
      if (sessions.get(key) !== current) return invalid();
      const changed = await auth.updateUser({
        password: body.password,
        current_password: body.current,
      });
      if (changed.error)
        return fail('Password was declined. Check the password and use a fresh code.');
      record('Password changed', current.subject);
      void privateMail('ADMIN', 'notice', {
        kind: 'password_changed',
        subject: current.subject,
        email,
      }).catch(() => null);
      const global = await auth.signOut({ scope: 'global' }).catch(() => null);
      expireOthers(current.subject);
      return respond(
        {
          signedOut: true,
          warning:
            !global || global.error
              ? 'Password updated. Remote session revocation is unconfirmed.'
              : undefined,
        },
        200,
        '',
      );
    }
    if (current.pending) return fail('Finish or cancel the pending replacement first.');
    const setup = await auth.mfa.enroll({
      factorType: 'totp',
      issuer: 'Seri Mechan Platform',
      friendlyName: 'Console ' + new Date().toISOString(),
    });
    if (setup.error) return fail('Could not start replacement. Your current factor stays active.');
    current.pending = setup.data.id;
    return respond({ qr: setup.data.totp.qr_code });
  } finally {
    current.busy = false;
  }
}
function permittedLocalModel(desktop: boolean, rehearsal: boolean) {
  if (
    !desktop ||
    rehearsal ||
    testProfile ||
    process.env.PLATFORM_SUBSCRIBER_SITE !== 'http://127.0.0.1:54877'
  )
    return false;
  return process.platform === 'win32' && !process.env.ERP_SUBSCRIPTIONS_HOSTED;
}
async function handle(req: NextRequest) {
  const host = req.headers.get('host');
  if (
    !host ||
    (native
      ? 'https://' + host !== privateOperator.origin ||
        req.headers.get('origin') !== privateOperator.origin
      : !['localhost:4867', '127.0.0.1:4867'].includes(host) ||
        req.headers.get('origin') !== 'http://' + host) ||
    req.headers.get('x-platform-action') !== '1' ||
    !req.headers.get('content-type')?.startsWith('application/json')
  )
    return fail('Invalid origin.', 403);
  if (Number(req.headers.get('content-length') ?? 0) > 24576)
    return fail('Request too large.', 413);
  const profile = connection();
  const desktop = profile.site === 'http://127.0.0.1:54877';
  const parsed = (profile.rehearsal ? rehearsalInput : standardInput).safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) return fail('Check the fields and try again.');
  const body = parsed.data;
  if (
    native &&
    !['login', 'verify', 'overview', 'sessionStatus', 'logout'].includes(body.action) &&
    !(
      body.action === 'commit' &&
      privateOperatorCommand.safeParse(body.request.command.action).success
    )
  )
    return fail('This action is unavailable in private operator staging.', 403);
  const now = Date.now();
  while ((failures[0] ?? now) < now - 60000) failures.shift();
  for (const [k, v] of sessions)
    if (v.expires <= now || ((desktop || native) && v.verified && v.last + idle * 60000 <= now))
      closeSession(k, v, 'Session expired');
  const id = req.cookies.get(cookie)?.value ?? '';
  const current = sessions.get(id);
  if (body.action === 'logout') {
    sessions.delete(id);
    if (current?.verified) record('Signed out', current.subject);
    await current?.client.auth.signOut({ scope: 'local' });
    return respond({}, 200, '');
  }
  if (testProfile && !(testUntil > now && testUntil - now <= 168 * 3600000)) {
    sessions.delete(id);
    return respond(
      {
        error:
          'The local test has ended. Run Restore Super Admin.cmd to return to your normal account.',
      },
      401,
      '',
    );
  }
  if (['login', 'verify', 'activate', 'finishRecovery', 'requestRecovery'].includes(body.action)) {
    if (failures.length >= 15) return fail('Please wait one minute before trying again.', 429);
    failures.push(now);
  }
  if (body.action === 'requestRecovery')
    return respond(requestRecovery('ADMIN', client().auth, body.login));
  if (body.action === 'finishRecovery')
    return respond(
      await finishRecovery('ADMIN', client().auth, body, (subject) => {
        for (const [key, entry] of sessions)
          if (entry.subject === subject) closeSession(key, entry, 'Password reset');
        record('Password reset', subject);
        return Promise.resolve();
      }),
    );
  if (body.action === 'activate') {
    if (profile.hosted || process.env.ERP_ACCESS_MAIL)
      return fail('Use the activation link from your email.');
    const auth = client().auth;
    const verified = await auth.verifyOtp({ type: 'invite', token_hash: body.token });
    if (verified.error || !verified.data.user?.email?.endsWith('@subscriber.serimechan.localhost'))
      return fail('This invitation has expired or was already used.');
    const updated = await auth.updateUser({ password: body.password });
    await auth.signOut({ scope: 'local' });
    if (updated.error)
      return fail('Password could not be applied. Contact the local administrator.');
    return respond({ login: verified.data.user.email.split('@')[0] });
  }
  if (body.action === 'login') {
    if (sessions.size >= 1000) return fail('Too many sessions. Try again later.', 429);
    const supa = client();
    const delegate = body.username !== 'super-admin';
    if (delegate && (!desktop || /(?:@|\.)localhost$/.test(body.username)))
      return fail('Check your username and password.');
    const email = delegate
      ? body.username
      : profile.rehearsal
        ? 'operator@edition.example.invalid'
        : operator;
    const { data, error } = await supa.auth.signInWithPassword({ email, password: body.password });
    if (error || data.user.email !== email) {
      record('Failed sign-in');
      return fail('Check your username and password.');
    }
    if (delegate) {
      const entitled = await fetch(profile.site + '/api/v1/subscriptions?channel=eligibility', {
        headers: { Authorization: 'Bearer ' + data.session.access_token },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
      if (
        !entitled.ok ||
        !z.strictObject({ eligible: z.literal(true) }).safeParse(await entitled.json()).success
      ) {
        await supa.auth.signOut({ scope: 'local' });
        record('Team access denied');
        return fail('Active operator access required.');
      }
    }
    if (testProfile) {
      const key = randomBytes(32).toString('base64url');
      sessions.delete(id);
      sessions.set(key, {
        ...newSession(data.user.id, delegate),
        client: supa,
        expires: Math.min(testUntil, now + 28800000),
        verified: true,
        busy: false,
      });
      return respond({ signedIn: true }, 200, key);
    }
    const factors = await supa.auth.mfa.listFactors();
    if (factors.error) return fail('Could not check your authenticator.');
    let factor = factors.data.totp[0]?.id;
    let qr: string | undefined, secret: string | undefined;
    if (!factor) {
      for (const f of factors.data.all)
        if (f.status === 'unverified' && (!delegate || f.friendly_name === 'Local Super Admin'))
          await supa.auth.mfa.unenroll({ factorId: f.id });
      const setup = await supa.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'Seri Mechan Platform',
        friendlyName: native ? 'Private staging operator' : 'Local Super Admin',
      });
      if (setup.error) return fail('Unable to start authenticator setup. Try signing in again.');
      qr = setup.data.totp.qr_code;
      secret = setup.data.totp.secret;
      factor = setup.data.id;
    }
    const key = randomBytes(32).toString('base64url');
    sessions.delete(id);
    sessions.set(key, {
      ...newSession(data.user.id, delegate),
      client: supa,
      expires: now + 300000,
      verified: false,
      busy: false,
      factor,
    });
    return respond({ challenge: true, qr, secret }, 200, key);
  }
  if (!current && body.action === 'overview')
    return respond({
      signedOut: true,
      signIn: profile.signIn,
      hosted: profile.hosted,
      rehearsal: profile.rehearsal,
    });
  if (!current) return invalid();
  if (body.action === 'verify') {
    if (current.verified || current.busy || !current.factor)
      return fail('Start a new verification.');
    current.busy = true;
    try {
      const checked = await current.client.auth.mfa.challengeAndVerify({
        factorId: current.factor,
        code: body.code,
      });
      if (checked.error) {
        record('Failed MFA verification', current.subject);
        return fail('Use the latest six-digit code.');
      }
      if (native) {
        // Do not promote the challenge cookie until Nest has verified the JWT,
        // current membership, platform role and synthetic tenant with AAL2.
        const session = await current.client.auth.getSession();
        const token = session.data.session?.access_token;
        const check =
          token &&
          checked.data.user.id === current.subject &&
          checked.data.user.email === privateOperator.email
            ? await fetch(privateOperator.api + '/api/v1/subscriptions', {
                headers: {
                  Authorization: 'Bearer ' + token,
                  'x-tenant-id': privateOperator.tenant,
                },
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(8000),
              }).catch(() => undefined)
            : undefined;
        await check?.body?.cancel();
        if (!check?.ok || current.expires <= Date.now()) {
          closeSession(id, current, 'Operator access denied');
          return fail('Private staging operator access required.', 403);
        }
      }
      if (!sessions.delete(id)) return invalid();
      const key = randomBytes(32).toString('base64url');
      record('Signed in with MFA', current.subject);
      if (!current.delegate && !native)
        void privateMail('ADMIN', 'notice', {
          kind: 'new_device',
          subject: current.subject,
          email: checked.data.user.email,
        }).catch(() => null);
      sessions.set(key, {
        ...current,
        last: now,
        started: now,
        verified: true,
        expires: now + 28800000,
        busy: false,
      });
      return respond({ verified: true }, 200, key);
    } finally {
      current.busy = false;
    }
  }
  if (!current.verified) return invalid();
  // A visible tab can discard stale data without extending a session or contacting Supabase.
  if (body.action === 'sessionStatus')
    return respond({ remainingMs: Math.min(current.expires, current.last + idle * 60000) - now });
  const { data } = await current.client.auth.getSession();
  if (!data.session || sessions.get(id) !== current) return invalid();
  const priorActivity = current.last;
  if (
    body.action !== 'mailStatus' &&
    (body.action !== 'countrySupport' || body.command.mode !== 'list') &&
    (body.action !== 'monitor' || !body.passive)
  )
    current.last = now;
  if (body.action === 'mailStatus' || body.action === 'mailAction') {
    if (
      current.delegate ||
      process.env.ERP_ACCESS_MAIL !== 'ADMIN' ||
      profile.site !== 'https://127.0.0.1:54877'
    )
      return fail('Staging owner only.', 403);
    const check = await fetch(profile.site + '/api/v1/subscriptions', {
      headers: { Authorization: 'Bearer ' + data.session.access_token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    await check.body?.cancel();
    if (!check.ok || sessions.get(id) !== current) return fail('Operator access required.', 403);
    const result = await (
      body.action === 'mailStatus'
        ? privateMail('ADMIN', 'status', body.query ?? {})
        : privateMail('ADMIN', body.operation, { id: body.id })
    ).catch(() => null);
    return result
      ? respond(result)
      : fail('Mail service unavailable or link no longer active. Refresh and try again.', 409);
  }
  const security = securityRequest.safeParse(body);
  if (
    security.success ||
    body.action === 'localHistory' ||
    body.action === 'localConversation' ||
    body.action === 'localBriefing' ||
    body.action === 'countrySupport' ||
    body.action === 'monitor' ||
    (body.action === 'overview' && current.delegate)
  ) {
    if (!desktop) return fail('Requires the local subscriber console.', 403);
    const began = performance.now();
    const monitor = body.action === 'monitor' ? body : undefined;
    const check = await fetch(
      profile.site + '/api/v1/subscriptions' + (current.delegate ? '?channel=delegated' : ''),
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + data.session.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requestId: randomUUID(),
          command: {
            action: 'operatorPanel',
            page: monitor?.page ?? 1,
            search: monitor?.search ?? '',
          },
        }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      },
    );
    if (sessions.get(id) !== current) return invalid();
    if (check.status === 401 || check.status === 403) {
      closeSession(id, current, 'Access ended');
      return invalid();
    }
    if (!check.ok) {
      outages++;
      return fail('Operator service unavailable. Retry the check.', 503);
    }
    const panel = operatorPanelSchema.parse(await check.json());
    if ((panel.role === 'Owner') === current.delegate) return fail('Operator mismatch.', 403);
    idle = panel.idleMinutes;
    if (priorActivity + idle * 60000 <= now) {
      closeSession(id, current, 'Session expired');
      return invalid();
    }
    if (body.action === 'localHistory') {
      if (
        !permittedLocalModel(desktop, profile.rehearsal) ||
        panel.role !== 'Owner' ||
        current.delegate ||
        current.expires <= Date.now() ||
        sessions.get(id) !== current
      )
        return fail('Local owner required.', 403);
      const result = await localHistory('ADMIN', z.uuid().parse(current.subject), body.command);
      return sessions.get(id) === current && current.expires > Date.now()
        ? respond(result)
        : invalid();
    }
    if (body.action === 'localConversation') {
      if (
        !permittedLocalModel(desktop, profile.rehearsal) ||
        panel.role !== 'Owner' ||
        current.delegate ||
        current.expires <= Date.now()
      )
        return fail('Local owner required.', 403);
      const result = await infer(body.turn, 'ADMIN', req.signal);
      return sessions.get(id) === current && current.expires > Date.now()
        ? respond({ result })
        : invalid();
    }
    if (body.action === 'localBriefing') {
      if (
        panel.role !== 'Owner' ||
        current.delegate ||
        sessions.get(id) !== current ||
        current.expires <= Date.now()
      )
        return fail('Owner required.', 403);
      try {
        const view = await localBriefing(body.schedule);
        return sessions.get(id) === current ? respond(view) : invalid();
      } catch {
        return fail('Check the local briefing service.', 503);
      }
    }
    if (body.action === 'countrySupport') {
      if (panel.role !== 'Owner' && panel.role !== 'Support executive')
        return fail('Support access required.', 403);
      if (sessions.get(id) !== current || current.expires <= Date.now()) return invalid();
      try {
        const inbox = await countrySupport(current.subject, body);
        if (sessions.get(id) !== current || current.expires <= Date.now()) return invalid();
        return inbox
          ? respond(inbox)
          : fail('Check the current ticket status before retrying.', 409);
      } catch {
        return fail(
          'The local support desk could not confirm this request. Refresh before retrying.',
          503,
        );
      }
    }
    if (security.success) return secure(current, security.data, id);
    const latency = Math.round(performance.now() - began);
    let authMs: number | null = null;
    const authorized = panel.role === 'Owner' || panel.role === 'Technical administrator';
    if (monitor?.health && authorized) {
      const authStart = performance.now();
      const who = await current.client.auth.getUser().catch(() => null);
      if (who?.data.user?.id === current.subject)
        authMs = Math.round(performance.now() - authStart);
      if (sessions.get(id) !== current) return invalid();
    }
    const snapshot = authorized || panel.role === 'Auditor' ? await readMonitor() : undefined;
    const load =
      monitor?.health && panel.role === 'Owner' && !current.delegate
        ? await performanceSummary(sessions.values())
        : undefined;
    if (sessions.get(id) !== current || current.expires <= Date.now()) return invalid();
    return respond({
      panel,
      ...(load && { performance: load }),
      latency,
      authMs,
      outages,
      uptime: Math.floor(process.uptime()),
      snapshot,
    });
  }
  if (body.action === 'workspace') {
    if (!desktop || current.delegate) return fail('Verified desktop operator required.', 403);
    const response = await fetch(profile.site + '/api/v1/subscriptions?channel=workspace', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + data.session.access_token,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      redirect: 'error',
      body: JSON.stringify(body.request),
      signal: AbortSignal.timeout(25000),
    });
    if (sessions.get(id) !== current || response.status === 401) return invalid();
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok)
      return fail(
        response.status === 409
          ? (z.object({ detail: z.string().max(200) }).safeParse(value).data?.detail ??
              'Refresh before continuing.')
          : response.status === 403
            ? 'Owner verification required.'
            : 'Client workspace unavailable. Check the subscriber service.',
        response.status === 403 ? 403 : 409,
      );
    return respond(clientWorkspace.parse(value));
  }
  const write = body.action === 'commit';
  if (write && body.request.command.action === 'browse') return fail('Use the overview action.');
  if (
    profile.rehearsal &&
    write &&
    (!current.rehearsalReady ||
      ['reset', 'changeEmail', 'syncEmail', 'cancelEmail', 'revoke'].includes(
        body.request.command.action,
      ))
  ) {
    return fail('This action is unavailable for the local rehearsal.', 403);
  }
  const payload =
    body.action === 'overview' && body.query
      ? { requestId: randomUUID(), command: { action: 'browse', query: body.query } }
      : write
        ? body.request
        : undefined;
  const r = await fetch(
    profile.site + '/api/v1/subscriptions' + (current.delegate ? '?channel=delegated' : ''),
    {
      method: payload ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + data.session.access_token,
        ...(connection().rehearsal && { 'x-tenant-id': '019b4a00-0faa-7000-8000-000000000068' }),
        ...(native && { 'x-tenant-id': privateOperator.tenant }),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(35000),
    },
  );
  if (sessions.get(id) !== current || r.status === 401) return invalid();
  const result: unknown = await r.json();
  if (r.status >= 500) outages++;
  if (current.delegate && r.status === 403) {
    closeSession(id, current, 'Access ended');
    return invalid();
  }
  if (!r.ok)
    return fail(
      r.status === 409
        ? (z.object({ detail: z.string() }).safeParse(result).data?.detail ??
            'Check your changes and refresh.')
        : r.status === 403
          ? 'Platform administrator access required.'
          : 'The service could not complete this request. Refresh before retrying.',
      r.status,
    );
  if (!write) {
    const mismatch = () => fail('The subscriber service does not match this console.', 503);
    if (profile.rehearsal) {
      const matched = editionRehearsalOverviewSchema
        .extend({
          rehearsal: z.literal(true),
          dhakaToday: z.iso.date(),
          delivery: z.object({ mode: z.literal('local'), signIn: z.literal(profile.signIn) }),
        })
        .safeParse(result);
      current.rehearsalReady = matched.success;
      return matched.success ? respond(matched.data) : mismatch();
    }
    const standard = z
      .object({
        rehearsal: z.never().optional(),
        dhakaToday: z.never().optional(),
        businesses: z.array(z.object({ edition: z.literal('MY').optional() })),
      })
      .safeParse(result);
    if (!standard.success) return mismatch();
  }
  if (desktop && !write) {
    const preferences = z
      .object({
        preferences: z
          .object({ security: z.object({ idleMinutes: z.int().min(5).max(120) }).optional() })
          .optional(),
      })
      .parse(result);
    idle = preferences.preferences?.security?.idleMinutes ?? 30;
    if (priorActivity + idle * 60000 <= now) {
      closeSession(id, current, 'Session expired');
      return invalid();
    }
  }
  if (desktop && write && body.request.command.action === 'settings')
    idle = body.request.command.preferences.security?.idleMinutes ?? 30;
  if (desktop && write && body.request.command.action === 'teamChange') {
    for (const [key, s] of sessions) if (s.delegate) closeSession(key, s, 'Team access updated');
  }
  if (profile.hosted && !write) {
    const hosted = z
      .object({
        delivery: z.object({
          mode: native
            ? z.literal('pending')
            : profile.site === 'http://127.0.0.1:54877'
              ? z.literal('supabase')
              : z.enum(['resend', 'pending']),
          signIn: z.literal(profile.signIn),
        }),
      })
      .safeParse(result);
    if (!hosted.success) return fail('The subscriber service does not match this console.', 503);
  }
  if (testProfile && !write && result && typeof result === 'object') {
    return respond({ ...result, testUntil: new Date(testUntil).toISOString() });
  }
  return respond(result);
}
export async function POST(req: NextRequest) {
  try {
    return await measured(() => handle(req));
  } catch {
    outages++;
    return fail('Service unavailable. Refresh to check the result before retrying.', 503);
  }
}
