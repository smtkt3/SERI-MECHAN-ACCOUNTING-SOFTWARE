import { testCompany } from '../../../ui-test/scenario';
import { dhakaToday } from '../../edition';
import { VatSheets } from '../../bd-vat/sheets';
import { WorkspaceContent } from '@/widgets/workspace-content';
import { requireSession } from '../../../ui-test/require-session';
export default async function Page({ params }: { params: Promise<{ segments?: string[] }> }) {
  const generation = await requireSession();
  const segments = (await params).segments ?? [];
  if (
    segments.length === 4 &&
    segments[0] === testCompany.tenantId &&
    segments[1] === testCompany.id &&
    segments[2] === 'settings' &&
    segments[3] === 'bd-vat'
  )
    return <VatSheets today={dhakaToday()} />;
  return <WorkspaceContent verifiedGeneration={generation} segments={segments} />;
}
