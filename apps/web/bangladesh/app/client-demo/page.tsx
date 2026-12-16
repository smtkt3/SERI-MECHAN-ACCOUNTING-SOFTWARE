import { redirect } from 'next/navigation';
import { clientDemoActive, setClientDemo } from '@/shared/server/client-demo';
import { ClientWalkthrough } from '@/features/client-demo/client-walkthrough';
import { checkLocal } from '../backend';
export default async function Walkthrough() {
  await checkLocal();
  if (!(await clientDemoActive())) redirect('/sign-in');
  async function endWalkthrough() {
    'use server';
    await checkLocal(true);
    await setClientDemo(false);
    redirect('/sign-in');
  }
  return <ClientWalkthrough endWalkthrough={endWalkthrough} />;
}
