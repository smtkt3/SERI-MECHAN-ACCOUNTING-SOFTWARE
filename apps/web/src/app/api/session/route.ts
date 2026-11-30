import { z } from 'zod';
import { problem, protectsMutation, requestJson } from '@/shared/server/http';
import {
  currentSession,
  isCurrentSession,
  signIn,
  logout,
  authenticator,
} from '@/shared/server/session';

const action = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('signin'),
    email: z.email().max(254),
    password: z.string().min(1).max(1000),
  }),
  z.strictObject({ action: z.literal('logout') }),
  z.strictObject({ action: z.literal('factors') }),
  z.strictObject({ action: z.literal('enrol') }),
  z.strictObject({
    action: z.literal('verify'),
    factorId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
  }),
]);

export async function GET() {
  try {
    const session = await currentSession();
    return session && isCurrentSession(session)
      ? Response.json({ generation: session.generation })
      : problem(401, 'SESSION_EXPIRED');
  } catch {
    return problem(503, 'AUTH_UNAVAILABLE');
  }
}

export async function POST(request: Request) {
  if (!protectsMutation(request)) return problem(403, 'REQUEST_ORIGIN_DENIED');
  const input = action.safeParse(await requestJson(request));
  if (!input.success) return problem(400, 'VALIDATION_ERROR');
  try {
    const value = input.data;
    if (value.action === 'signin') {
      const result = await signIn(value.email, value.password);
      return result ? Response.json(result) : problem(401, 'SIGNIN_FAILED');
    }
    const generation = request.headers.get('x-workspace-session');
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
    if (!isCurrentSession(session)) return problem(401, 'SESSION_EXPIRED');
    return result ? Response.json(result) : problem(422, 'AUTHENTICATOR_ACTION_FAILED');
  } catch {
    return problem(503, 'AUTH_UNAVAILABLE');
  }
}
