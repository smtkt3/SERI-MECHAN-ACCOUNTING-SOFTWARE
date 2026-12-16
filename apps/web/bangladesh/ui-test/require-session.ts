import 'server-only';
import { redirect } from 'next/navigation';
import { currentSession, isCurrentSession } from '../../src/shared/server/session';
import { checkLocal } from '../app/backend';
import { displayGeneration } from '../records/mode';
export async function requireSession() {
  await checkLocal();
  const current = await currentSession();
  if (!current || !(await isCurrentSession(current))) redirect('/sign-in');
  return displayGeneration(current.generation);
}
