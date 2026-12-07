import type { ReactNode } from 'react';
import { readWorkspaceSession } from '@/shared/server/workspace-session';
import { webSettings } from '@/shared/server/settings';
import { Workspace } from '@/widgets/workspace';
import { SessionRoot } from '@/widgets/workspace-session';

export const dynamic = 'force-dynamic';
export default async function Layout({ children }: { children: ReactNode }) {
  const session = await readWorkspaceSession();
  if (!session || session === 'unavailable') return children;
  return (
    <SessionRoot generation={session.generation} synthetic={webSettings().synthetic}>
      <Workspace>{children}</Workspace>
    </SessionRoot>
  );
}
