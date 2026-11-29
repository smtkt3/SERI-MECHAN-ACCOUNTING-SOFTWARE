import { redirect } from 'next/navigation';
import { safeReturn } from '@/shared/server/http';
import { currentSession } from '@/shared/server/session';
import { webSettings } from '@/shared/server/settings';
import { Notice } from '@/shared/ui';
import { Workspace } from '@/widgets/workspace';
import { SessionRoot } from '@/widgets/workspace-session';

export default async function Page({ params }: { params: Promise<{ segments?: string[] }> }) {
  const segments = (await params).segments ?? [];
  const path = safeReturn('/workspace/' + segments.join('/'));
  const session = await currentSession().catch(() => 'unavailable' as const);
  if (!session) redirect('/sign-in?returnTo=' + encodeURIComponent(path));
  if (session === 'unavailable')
    return (
      <main className="offline">
        <Notice title="Sign-in service is temporarily unavailable" tone="error">
          <a href={path}>Try again</a>
        </Notice>
      </main>
    );
  return (
    <SessionRoot generation={session.generation} synthetic={webSettings().synthetic}>
      <Workspace segments={segments} />
    </SessionRoot>
  );
}
