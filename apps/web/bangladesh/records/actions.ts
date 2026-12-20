'use server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { dhakaRecordOperation, dhakaStaffOperation, UserSummaryDtoSchema } from '@erp/contracts';
import { ApiFailure, checkLocal, company, request, tenant, workspace } from '../app/backend';
import { authenticator, currentSession, isCurrentSession } from '../../src/shared/server/session';
import { displayGeneration, recordsSession, showCompanyRecords, viewCookie } from './mode';
import { staffUsername } from './usernames';

export async function changeView(generation: string) {
  await checkLocal(true);
  const session = await currentSession();
  if (
    !session ||
    !(await isCurrentSession(session)) ||
    generation !== (await displayGeneration(session.generation))
  )
    return false;
  if (generation === session.generation) {
    if (!(await workspace(generation))) return false;
    await showCompanyRecords(session.generation);
  } else {
    (await cookies()).delete(viewCookie);
  }
  return true;
}

const input = z.strictObject({
  path: z.string().min(1).max(256),
  scope: z
    .strictObject({
      tenantId: z.literal(tenant),
      companyId: z.literal(company).optional(),
      viewBranch: z.uuid().optional(),
    })
    .optional(),
  method: z.enum(['GET', 'PATCH', 'POST', 'PUT']),
  parameters: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,40}$/), z.string().max(4096)),
  body: z.record(z.string(), z.unknown()).optional(),
});
const challenge = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('factors') }),
  z.strictObject({ action: z.literal('enrol') }),
  z.strictObject({
    action: z.literal('verify'),
    factorId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
  }),
]);
export async function recordsChallenge(generation: string, raw: unknown) {
  await checkLocal(true);
  const session = await recordsSession(generation);
  const value = challenge.parse(raw);
  return authenticator(session, value.action, value.action === 'verify' ? value : undefined);
}

export async function recordsRequest(generation: string, raw: unknown) {
  try {
    await checkLocal(true);
    const session = await recordsSession(generation);
    const parsed = input.safeParse(raw);
    if (!parsed.success) throw new ApiFailure(403, 'COMPANY_SCOPE_REQUIRED');
    const { path, scope, method, parameters, body } = parsed.data;
    const roleScope = scope !== undefined && scope.companyId === undefined;
    const reset =
      process.env.ERP_ACCESS_MAIL === 'BD' &&
      method === 'POST' &&
      scope?.companyId === company &&
      /^users\/[a-f0-9-]{36}\/password-reset$/.test(path) &&
      z.uuid().safeParse(path.split('/')[1]).success &&
      z.strictObject({ origin: z.literal('https://bd-staging.seritrip.com') }).safeParse(body)
        .success;
    const staff = reset
      ? 'reset'
      : scope && dhakaStaffOperation(method, path, body, scope.companyId);
    const operation = roleScope
      ? staff
      : (staff ?? dhakaRecordOperation(method, path, company, body));
    if (
      !operation ||
      ((staff || path === 'integrations/bsp/settings') && Object.keys(parameters).length > 0) ||
      (!scope && path !== 'me' && path !== 'me/companies') ||
      (method === 'GET' ? !!body : !body || Object.keys(parameters).length > 0)
    )
      throw new ApiFailure(403, 'BD_OPERATION_UNAVAILABLE');
    const query = new URLSearchParams(parameters).toString();
    const data = await request(
      session,
      query ? path + '?' + query : path,
      method,
      reset ? { origin: 'http://127.0.0.1:4868' } : body,
      roleScope ? 'tenant-role' : true,
      scope?.viewBranch,
    );
    if (path === 'users' && method === 'GET') {
      const users = z.looseObject({ items: z.array(UserSummaryDtoSchema) }).parse(data);
      const items = users.items.map((item) => ({
        ...item,
        username: staffUsername(item.primaryEmail, true),
      }));
      return { ok: true as const, data: { ...users, items } };
    }
    return { ok: true as const, data };
  } catch (error) {
    if (error instanceof ApiFailure)
      return { ok: false as const, status: error.status, code: error.code, issue: error.issue };
    return { ok: false as const, status: 503, code: 'ERP_UNAVAILABLE' };
  }
}
