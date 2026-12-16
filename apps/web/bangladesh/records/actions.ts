'use server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { dhakaRecordOperation } from '@erp/contracts';
import { ApiFailure, checkLocal, company, request, tenant, workspace } from '../app/backend';
import { authenticator, currentSession, isCurrentSession } from '../../src/shared/server/session';
import { displayGeneration, recordsSession, viewCookie } from './mode';

export async function changeView(generation: string) {
  await checkLocal(true);
  const session = await currentSession();
  if (
    !session ||
    !(await isCurrentSession(session)) ||
    generation !== (await displayGeneration(session.generation))
  )
    return false;
  const jar = await cookies();
  if (generation === session.generation) {
    if (!(await workspace(generation))) return false;
    jar.set(viewCookie, session.generation, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: 28800,
    });
  } else {
    jar.delete(viewCookie);
  }
  return true;
}

const input = z.strictObject({
  path: z.string().min(1).max(140),
  scope: z.strictObject({ tenantId: z.literal(tenant), companyId: z.literal(company) }).optional(),
  method: z.enum(['GET', 'PATCH', 'POST']),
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
    const operation = dhakaRecordOperation(method, path, company);
    if (
      !operation ||
      (!scope && path !== 'me' && path !== 'me/companies') ||
      (method === 'GET' ? !!body : !body || Object.keys(parameters).length > 0)
    )
      throw new ApiFailure(403, 'BD_OPERATION_UNAVAILABLE');
    const query = new URLSearchParams(parameters).toString();
    return {
      ok: true as const,
      data: await request(session, query ? path + '?' + query : path, method, body, true),
    };
  } catch (error) {
    if (error instanceof ApiFailure)
      return { ok: false as const, status: error.status, code: error.code };
    return { ok: false as const, status: 503, code: 'ERP_UNAVAILABLE' };
  }
}
