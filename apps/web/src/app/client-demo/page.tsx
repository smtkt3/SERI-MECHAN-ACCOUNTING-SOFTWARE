import { redirect } from 'next/navigation';
import { clientDemoActive, setClientDemo } from '@/shared/server/client-demo';
import { ClientWalkthrough } from '@/features/client-demo/client-walkthrough';

export const dynamic = 'force-dynamic';

export default async function Page() {
  if (!(await clientDemoActive())) redirect('/sign-in');
  async function endWalkthrough() {
    'use server';
    await setClientDemo(false);
    redirect('/sign-in');
  }
  return <ClientWalkthrough endWalkthrough={endWalkthrough} />;
}
