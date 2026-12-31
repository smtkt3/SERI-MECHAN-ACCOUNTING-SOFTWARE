import { testCompany } from '../../../ui-test/scenario';
import { company, tenant } from '../../backend';
import { dhakaToday } from '../../edition';
import { VatSheets } from '../../bd-vat/sheets';
import { WorkspaceContent } from '@/widgets/workspace-content';
import { requireSession } from '../../../ui-test/require-session';
export default async function Page({ params }: { params: Promise<{ segments?: string[] }> }) {
  const generation = await requireSession();
  if (!generation)
    return (
      <main className="panel panel-body" role="alert">
        Sign-in service temporarily unavailable. Refresh to reconnect.
      </main>
    );
  const segments = (await params).segments ?? [];
  if (
    segments.length === 4 &&
    segments[0] === (generation.startsWith('records.') ? tenant : testCompany.tenantId) &&
    segments[1] === (generation.startsWith('records.') ? company : testCompany.id) &&
    segments[2] === 'settings' &&
    segments[3] === 'bd-vat'
  )
    return <VatSheets today={dhakaToday()} generation={generation} />;
  return <WorkspaceContent verifiedGeneration={generation} segments={segments} />;
}
