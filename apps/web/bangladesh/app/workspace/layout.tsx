import { readWorkspaceSession } from '@/shared/server/workspace-session';
import type { ReactNode } from 'react';
import { SessionRoot } from '@/widgets/workspace-session';
import { Workspace } from '@/widgets/workspace';
import { scenario } from '../../ui-test/scenario';
import { requireSession } from '../../ui-test/require-session';
import { recordsStartup } from '../../records/mode';
import { RecordsSwitch } from '../../records/switch';
import { ApiFailure } from '../backend';
export const dynamic = 'force-dynamic';
export default async function Layout({ children }: { children: ReactNode }) {
  const generation = await requireSession();
  if (!generation) return children;
  const session = await readWorkspaceSession();
  const startup = generation.startsWith('records.')
    ? await recordsStartup(generation).catch((error: unknown) =>
        error instanceof ApiFailure && error.status === 429 ? ('busy' as const) : null,
      )
    : scenario;
  if (!startup || startup === 'busy')
    return (
      <main className="panel panel-body">
        <h1>Company records unavailable</h1>
        <p role="alert">
          {startup === 'busy'
            ? 'Too many requests. Wait a minute, then refresh this page.'
            : 'Refresh to check the local accounting service or return to the walkthrough.'}
        </p>
        <RecordsSwitch generation={generation} />
      </main>
    );
  return (
    <SessionRoot
      key={generation}
      generation={generation}
      synthetic={true}
      expires={session && session !== 'unavailable' ? session.entry.end : undefined}
      startup={startup}
    >
      <Workspace editionSwitch={<RecordsSwitch generation={generation} />}>{children}</Workspace>
    </SessionRoot>
  );
}
