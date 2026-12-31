import { z } from 'zod';
import { clientWorkspace, clientRequest, subscriberPortalSchema } from '@erp/contracts';
import { currentSession, isCurrentSession, authClient } from '@/shared/server/session';
import { problem, protectsMutation, requestJson } from '@/shared/server/http';
import { webSettings } from '@/shared/server/settings';

const scope = { tenantId: z.uuid(), companyId: z.uuid() };
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), ...scope }),
  z.strictObject({ action: z.literal('workspace'), ...scope, request: clientRequest }),
  z.strictObject({
    action: z.literal('confirm'),
    ...scope,
    email: z.email(),
    password: z.string().min(1).max(256),
  }),
]);

export async function POST(req: Request) {
  const settings = webSettings();
  if (!settings.desktop || !protectsMutation(req)) return problem(403, 'REQUEST_ORIGIN_DENIED');
  const parsed = input.safeParse(await requestJson(req));
  if (!parsed.success) return problem(400, 'VALIDATION_ERROR');
  const command = parsed.data;
  const session = await currentSession();
  if (
    !session?.generation ||
    req.headers.get('x-workspace-session') !== session.generation ||
    !(await isCurrentSession(session))
  )
    return problem(401, 'SESSION_EXPIRED');
  const headers = { 'Cache-Control': 'private, no-store' };
  const authorization = 'Bearer ' + session.token;
  try {
    if (command.action === 'workspace') {
      if (command.request.id !== command.tenantId) return problem(403, 'SUBSCRIBER_ACCESS_DENIED');
      const response = await fetch(settings.api + '/api/v1/subscriptions/client-portal', {
        method: 'POST',
        headers: {
          authorization,
          'x-tenant-id': command.tenantId,
          'x-company-id': command.companyId,
          'content-type': 'application/json',
        },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify(command.request),
      });
      if (!response.ok || !(await isCurrentSession(session)))
        return problem(response.status === 409 ? 409 : 403, 'SUBSCRIBER_ACCESS_DENIED');
      return Response.json(clientWorkspace.parse(await response.json()), { headers });
    }
    const r = await fetch(settings.api + '/api/v1/subscriptions/portal', {
      headers: {
        authorization,
        'x-tenant-id': command.tenantId,
        'x-company-id': command.companyId,
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok || !(await isCurrentSession(session)))
      return problem(403, 'SUBSCRIBER_ACCESS_DENIED');
    const portal = subscriberPortalSchema.parse(await r.json());
    if (command.action === 'read') return Response.json(portal, { headers });
    if (
      !portal.owner ||
      !portal.loginEmail ||
      !portal.pendingEmail ||
      command.email !== portal.pendingEmail
    )
      return problem(409, 'EMAIL_CHANGE_UNAVAILABLE');
    const provider = authClient().auth;
    const current = await provider.getUser(session.token);
    if (
      !current.data.user ||
      current.data.user.email?.toLowerCase() !== portal.loginEmail.toLowerCase()
    )
      return problem(403, 'EMAIL_CHANGE_UNAVAILABLE');
    const login = await provider.signInWithPassword({
      email: portal.loginEmail,
      password: command.password,
    });
    if (!login.data.session) return problem(403, 'VERIFICATION_FAILED');
    await provider.admin.signOut(login.data.session.access_token, 'local');
    if (login.data.user.id !== current.data.user.id || !(await isCurrentSession(session)))
      return problem(403, 'VERIFICATION_FAILED');
    const url = new URL(settings.auth + '/auth/v1/user');
    url.searchParams.set('redirect_to', settings.app + '/reset-password');
    const update = await fetch(url, {
      method: 'PUT',
      headers: { authorization, apikey: settings.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: portal.pendingEmail }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    return update.ok
      ? Response.json({ requested: true }, { headers })
      : problem(409, 'EMAIL_CHANGE_UNAVAILABLE');
  } catch {
    return problem(503, 'SUBSCRIBER_UNAVAILABLE');
  }
}
