'use server';
import { setClientDemo } from '../../src/shared/server/client-demo';
import { checkLocal, workspace } from '../app/backend';
import { signIn, logout, currentSession, isCurrentSession } from '../../src/shared/server/session';
import { displayGeneration, showCompanyRecords } from '../records/mode';
import { staffDomain, staffUsername } from '../records/usernames';
// Authentication is the only private service used by the isolated UI.
export async function enter(login: string, password: string) {
  await checkLocal(true);
  const username = staffUsername(login);
  if (!username || typeof password !== 'string' || !password || password.length > 128) return false;
  const result = await signIn(username + staffDomain, password);
  if (!result) return false;
  try {
    const context = await workspace(result.generation);
    if (context?.session.generation === result.generation) {
      // The landing view is session-specific. All record access still uses verified company grants.
      if (username === 'bd-admin') await showCompanyRecords(result.generation);
      return true;
    }
  } catch {
    await logout(result.generation);
    return false;
  }
  await logout(result.generation);
  return false;
}
export async function sessionGeneration() {
  await checkLocal();
  const current = await currentSession();
  return current && (await isCurrentSession(current))
    ? displayGeneration(current.generation)
    : null;
}
export async function exitTest(generation: string, demo = false) {
  await checkLocal(true);
  const current = await currentSession();
  if (
    !current ||
    !(await isCurrentSession(current)) ||
    (await displayGeneration(current.generation)) !== generation
  )
    return false;
  const ended = await logout(current.generation);
  if (ended) await setClientDemo(typeof demo === 'boolean' && demo);
  return ended;
}
