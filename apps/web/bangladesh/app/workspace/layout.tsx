import type { ReactNode } from 'react';
import { SessionRoot } from '@/widgets/workspace-session';
import { Workspace } from '@/widgets/workspace';
import { scenario } from '../../ui-test/scenario';
import { requireSession } from '../../ui-test/require-session';
import { recordsStartup } from '../../records/mode';
import { RecordsSwitch } from '../../records/switch';
export const dynamic = 'force-dynamic';
export default async function Layout({ children }: { children: ReactNode }) {
  const generation = await requireSession();
  const startup = generation.startsWith('records.')
    ? await recordsStartup(generation).catch(() => null)
    : scenario;
  if (!startup)
    return (
      <main className="panel panel-body">
        <h1>Company records unavailable</h1>
        <p role="alert">
          Refresh to check the local accounting service or return to the walkthrough.
        </p>
        <RecordsSwitch generation={generation} />
      </main>
    );
  return (
    <SessionRoot key={generation} generation={generation} synthetic={true} startup={startup}>
      <Workspace>{children}</Workspace>
    </SessionRoot>
  );
}
