import 'server-only';
import { cookies } from 'next/headers';
import { CurrentUserProfileDtoSchema } from '@erp/contracts';
import { company, request, tenant, ApiFailure, workspace } from '../app/backend';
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
  const session = await currentSession();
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
  const session = await recordsSession(generation);
  const [user, context] = await Promise.all([
    request(session, 'me', 'GET', undefined, true),
    workspace(),
  ]);
  const profile = CurrentUserProfileDtoSchema.parse(user);
  if (
    profile.status !== 'active' ||
    profile.activeScope.scopeLevel !== 'company' ||
    profile.activeScope.companyId !== company ||
    profile.activeScope.tenantId !== tenant
  )
    throw new ApiFailure(403, 'COMPANY_SCOPE_REQUIRED');
  // Only verified company grants reach this workspace, with the normal recheck on mount.
  if (context?.session.generation !== session.generation)
    throw new ApiFailure(401, 'SESSION_CHANGED');
  return { profile, companies: { items: [context.company] }, capabilities: context.capabilities };
}
