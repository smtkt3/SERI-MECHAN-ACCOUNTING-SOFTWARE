import { redirect } from 'next/navigation';
import { safeReturn } from '@/shared/server/http';
import { readWorkspaceSession } from '@/shared/server/workspace-session';
import { Notice } from '@/shared/ui';
import { WorkspaceContent } from '@/widgets/workspace-content';

export default async function Page({ params }: { params: Promise<{ segments?: string[] }> }) {
  const segments = (await params).segments ?? [];
  const path = safeReturn('/workspace/' + segments.join('/'));
  const session = await readWorkspaceSession();
  if (!session) redirect('/sign-in?returnTo=' + encodeURIComponent(path));
  if (session === 'unavailable')
    return (
      <section className="offline">
        <Notice title="Sign-in service is temporarily unavailable" tone="error">
          <a href={path}>Try again</a>
        </Notice>
      </section>
    );
  return <WorkspaceContent segments={segments} verifiedGeneration={session.generation} />;
}
