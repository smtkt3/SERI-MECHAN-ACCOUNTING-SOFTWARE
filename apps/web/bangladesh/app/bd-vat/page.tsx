import { redirect } from 'next/navigation';
import { companyPath } from '@/entities/workspace';
import { testCompany } from '../../ui-test/scenario';
import { requireSession } from '../../ui-test/require-session';
import { company, tenant } from '../backend';
export default async function Tax() {
  const generation = await requireSession();
  if (!generation) redirect('/workspace');
  const base = generation.startsWith('records.')
    ? '/workspace/' + tenant + '/' + company
    : companyPath(testCompany);
  redirect(base + '/settings/bd-vat');
}
