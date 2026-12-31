import type { ReactNode } from 'react';
import { readWorkspaceSession, readWorkspaceStartup } from '@/shared/server/workspace-session';
import { webSettings } from '@/shared/server/settings';
import { Workspace } from '@/widgets/workspace';
import { SessionRoot } from '@/widgets/workspace-session';

export const dynamic = 'force-dynamic';
export default async function Layout({ children }: { children: ReactNode }) {
  const session = await readWorkspaceSession();
  if (!session || session === 'unavailable') return children;
  const startup = await readWorkspaceStartup(session);
  return (
    <SessionRoot
      generation={session.generation}
      expires={session.entry.end}
      synthetic={webSettings().synthetic}
      startup={startup}
    >
      <Workspace>{children}</Workspace>
    </SessionRoot>
  );
}
