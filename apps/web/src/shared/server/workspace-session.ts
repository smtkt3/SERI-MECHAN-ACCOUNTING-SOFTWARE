import 'server-only';
import { cache } from 'react';
import { randomUUID } from 'node:crypto';
import type { Capabilities, Company, Profile, WorkspaceStartup } from '@/entities/workspace';
import { currentSession, isCurrentSession } from './session';
import { webSettings } from './settings';
import { workspaceFetch } from './local-read-limit';

export const readWorkspaceSession = cache(
  async (): Promise<Awaited<ReturnType<typeof currentSession>> | 'unavailable'> => {
    try {
      return await currentSession();
    } catch {
      return 'unavailable' as const;
    }
  },
);

// Only authorised display data crosses the server/client boundary. Each render reads
// the API with this session's token and never reuses a snapshot across requests.
export async function readWorkspaceStartup(
  session: NonNullable<Awaited<ReturnType<typeof currentSession>>>,
): Promise<WorkspaceStartup | undefined> {
  const { api, synthetic, privateScope } = webSettings();
  const signal = AbortSignal.timeout(synthetic ? 6500 : 4000);
  const read = async <T>(path: string, company?: Company): Promise<T> => {
    const headers = new Headers({
      authorization: 'Bearer ' + session.token,
      'x-correlation-id': randomUUID(),
    });
    if (privateScope) {
      if (
        company &&
        (company.tenantId !== privateScope.tenantId || company.id !== privateScope.companyId)
      )
        throw new Error('Workspace scope mismatch');
      headers.set('x-tenant-id', privateScope.tenantId);
      headers.set('x-company-id', privateScope.companyId);
    } else if (company) {
      headers.set('x-tenant-id', company.tenantId);
      headers.set('x-company-id', company.id);
    }
    const response = await workspaceFetch(
      new URL('/api/v1/' + path, api),
      {
        headers,
        signal,
        cache: 'no-store',
        redirect: 'error',
      },
      synthetic,
      () => isCurrentSession(session),
      true,
    );
    if (!response.ok) throw new Error('Workspace read unavailable');
    return (await response.json()) as T;
  };
  try {
    const [profile, companies] = await Promise.all([
      read<Profile>('me'),
      read<{ items: Company[] }>('me/companies'),
    ]);
    const defaultCompany = companies.items[0];
    const capabilities = defaultCompany
      ? await read<Capabilities>('me/permissions', defaultCompany).catch(() => undefined)
      : undefined;
    if (!(await isCurrentSession(session))) return undefined;
    return { profile, companies, capabilities };
  } catch {
    // The workspace's regular cancellable queries handle retry and error presentation.
    return undefined;
  }
}
