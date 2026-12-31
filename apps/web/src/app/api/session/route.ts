import { setClientDemo } from '@/shared/server/client-demo';
import { resolveLogin } from '@/shared/server/staff-login';
import { webSettings } from '@/shared/server/settings';
import { z } from 'zod';
import { problem, protectsMutation, requestJson } from '@/shared/server/http';
import {
  currentSession,
  accountActions,
  accountAction,
  isCurrentSession,
  signIn,
  completeRecovery,
  logout,
  authenticator,
} from '@/shared/server/session';

import { AuthDependencyFailure, traced, traceOperation } from '@/shared/server/request-trace';

const action = z.union([
  z.strictObject({
    action: z.literal('signin'),
    email: z.email().max(254),
    password: z.string().min(1).max(1000),
  }),
  z.strictObject({
    action: z.literal('signin'),
    username: z.string().trim().min(1).max(254),
    password: z.string().min(1).max(1000),
  }),
  z.strictObject({
    action: z.literal('recover'),
    tokenHash: z.string().min(20).max(512),
    invite: z.literal(true).optional(),
    password: z.string().min(8).max(128),
  }),
  z.strictObject({
    action: z.literal('recover'),
    accessToken: z.string().min(20).max(8192),
    password: z.string().min(8).max(128),
  }),
  z.strictObject({ action: z.literal('logout') }),
  z.strictObject({ action: z.literal('start-client-demo') }),
  z.strictObject({ action: z.literal('factors') }),
  z.strictObject({ action: z.literal('enrol') }),
  z.strictObject({
    action: z.literal('verify'),
    factorId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
  }),
]);

async function getSession() {
  try {
    const session = await currentSession();
    return session && (await isCurrentSession(session))
      ? Response.json({ generation: session.generation })
      : problem(401, 'SESSION_EXPIRED');
  } catch (error) {
    if (error instanceof AuthDependencyFailure && error.providerStatus === 429)
      return problem(429, 'RATE_LIMITED', error);
    return problem(503, 'AUTH_UNAVAILABLE', error);
  }
}

async function sessionAction(request: Request) {
  if (!protectsMutation(request)) return problem(403, 'REQUEST_ORIGIN_DENIED');
  const raw = await requestJson(request);
  const account = accountActions.safeParse(raw);
  if (account.success) {
    try {
      const result = await accountAction(
        account.data,
        request.headers.get('x-workspace-session'),
        account.data.action === 'requestRecovery' ? resolveLogin(account.data.login) : null,
      );
      return result ? Response.json(result) : problem(401, 'SESSION_CHANGED');
    } catch (error) {
      return problem(503, 'AUTH_UNAVAILABLE', error);
    }
  }
  const input = action.safeParse(raw);
  if (!input.success) return problem(400, 'VALIDATION_ERROR');
  try {
    const value = input.data;
    traceOperation('session.' + value.action);
    if (value.action === 'signin') {
      const email = 'email' in value ? value.email : resolveLogin(value.username);
      const result = email ? await signIn(email.toLowerCase(), value.password) : null;
      if (!result) return problem(401, 'SIGNIN_FAILED');
      await setClientDemo(false);
      // The MY build also serves other installations. Only this server-bound
      // private origin requests verification before opening the workspace.
      if (webSettings().app === 'https://my-private.seritrip.com')
        return Response.json({ generation: result.generation, requireMfa: true });
      return Response.json(result);
    }
    if (value.action === 'recover') {
      const issue = await completeRecovery(value);
      return issue ? problem(422, issue) : Response.json({ updated: true });
    }
    const generation = request.headers.get('x-workspace-session');
    if (value.action === 'start-client-demo') {
      if (!(await logout(generation))) return problem(401, 'SESSION_CHANGED');
      await setClientDemo(true);
      return Response.json({ started: true });
    }
    if (value.action === 'logout') {
      return (await logout(generation))
        ? Response.json({ signedOut: true })
        : problem(401, 'SESSION_CHANGED');
    }
    const session = await currentSession();
    if (!session) return problem(401, 'SESSION_EXPIRED');
    if (generation !== session.generation) return problem(401, 'SESSION_CHANGED');
    const result = await authenticator(
      session,
      value.action,
      value.action === 'verify' ? value : undefined,
    );
    if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
    return result ? Response.json(result) : problem(422, 'AUTHENTICATOR_ACTION_FAILED');
  } catch (error) {
    if (error instanceof AuthDependencyFailure && error.providerStatus === 429)
      return problem(429, 'RATE_LIMITED', error);
    return problem(503, 'AUTH_UNAVAILABLE', error);
  }
}

export const GET = traced('session.bootstrap', getSession);
export const POST = traced('session.action', sessionAction);
