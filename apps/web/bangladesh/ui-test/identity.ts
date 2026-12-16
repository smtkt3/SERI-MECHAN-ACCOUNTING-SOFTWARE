'use server';
import { setClientDemo } from '../../src/shared/server/client-demo';
import { checkLocal, workspace } from '../app/backend';
import { signIn, logout, currentSession, isCurrentSession } from '../../src/shared/server/session';
import { displayGeneration } from '../records/mode';
// Authentication is the only private service used by the isolated UI.
export async function enter(login: string, password: string) {
  await checkLocal(true);
  const email = 'bd-admin@bd.serimechan.localhost';
  if (
    typeof login !== 'string' ||
    !['bd-admin', email].includes(login.trim().toLowerCase()) ||
    typeof password !== 'string' ||
    !password ||
    password.length > 128
  )
    return false;
  const result = await signIn(email, password);
  if (!result) return false;
  try {
    if (await workspace(result.generation)) return true;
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
