import 'server-only';
import { cookies } from 'next/headers';
import { CurrentUserProfileDtoSchema } from '@erp/contracts';
import { company, request, tenant, ApiFailure, workspaceForSession } from '../app/backend';
import { readWorkspaceSession } from '../../src/shared/server/workspace-session';
import { currentSession, isCurrentSession } from '../../src/shared/server/session';
import type { WorkspaceStartup } from '../../src/entities/workspace';

export const viewCookie = 'erp-bd-local-records';
export async function showCompanyRecords(generation: string) {
  (await cookies()).set(viewCookie, generation, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge: 28800,
  });
}
export async function displayGeneration(generation: string) {
  return (await cookies()).get(viewCookie)?.value === generation
    ? 'records.' + generation
    : generation;
}
export async function recordsSession(
  generation: string,
): Promise<NonNullable<Awaited<ReturnType<typeof currentSession>>>> {
  return validateRecordsSession(generation, await currentSession());
}

async function validateRecordsSession(
  generation: string,
  session: Awaited<ReturnType<typeof currentSession>>,
) {
  if (
    !session ||
    generation !== 'records.' + session.generation ||
    generation !== (await displayGeneration(session.generation)) ||
    !(await isCurrentSession(session))
  )
    throw new ApiFailure(401, 'SESSION_CHANGED');
  return session;
}

export async function recordsStartup(generation: string): Promise<WorkspaceStartup> {
  // Layout and page share one React render only. Mutations and subsequent
  // navigations must still authenticate independently.
  const rendered = await readWorkspaceSession();
  if (rendered === 'unavailable') throw new ApiFailure(503, 'AUTH_UNAVAILABLE');
  const session = await validateRecordsSession(generation, rendered);
  const [user, context] = await Promise.all([
    request(session, 'me', 'GET', undefined, true, undefined, true),
    workspaceForSession(session),
  ]);
  if (!context) throw new ApiFailure(403, 'COMPANY_SCOPE_REQUIRED');
  const profile = CurrentUserProfileDtoSchema.parse(user);
  if (
    profile.status !== 'active' ||
    profile.activeScope.scopeLevel !== 'company' ||
    profile.activeScope.companyId !== company ||
    profile.activeScope.tenantId !== tenant
  )
    throw new ApiFailure(403, 'COMPANY_SCOPE_REQUIRED');
  // Only verified company grants reach this workspace, with the normal recheck on mount.
  if (context.session.generation !== session.generation || !(await isCurrentSession(session)))
    throw new ApiFailure(401, 'SESSION_CHANGED');
  return { profile, companies: { items: [context.company] }, capabilities: context.capabilities };
}
