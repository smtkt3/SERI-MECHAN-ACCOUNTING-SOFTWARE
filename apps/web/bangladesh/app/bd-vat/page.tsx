import { redirect } from 'next/navigation';
import { companyPath } from '@/entities/workspace';
import { testCompany } from '../../ui-test/scenario';
import { requireSession } from '../../ui-test/require-session';
export default async function Tax() {
  await requireSession();
  redirect(companyPath(testCompany) + '/settings/bd-vat');
}
