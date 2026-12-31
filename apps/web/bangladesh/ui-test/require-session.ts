import 'server-only';
import { redirect } from 'next/navigation';
import { isCurrentSession } from '../../src/shared/server/session';
import { readWorkspaceSession } from '../../src/shared/server/workspace-session';
import { checkLocal } from '../app/backend';
import { displayGeneration } from '../records/mode';
export async function requireSession() {
  await checkLocal();
  const current = await readWorkspaceSession();
  if (current === 'unavailable') return null;
  if (!current || !(await isCurrentSession(current))) redirect('/sign-in');
  return displayGeneration(current.generation);
}
