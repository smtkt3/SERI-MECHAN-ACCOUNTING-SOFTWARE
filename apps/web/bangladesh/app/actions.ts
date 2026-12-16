'use server';
import { z } from 'zod';
import {
  ticketMasterCreateSchema,
  ticketMasterEditSchema,
  ticketPartySchema,
} from '@erp/contracts';
import { signIn, logout, authenticator } from '../../src/shared/server/session';
import { ApiFailure, checkLocal, workspace, save } from './backend';

export async function login(username: string, password: string) {
  await checkLocal(true);
  if (username !== 'bd-admin' || typeof password !== 'string' || !password || password.length > 128)
    return false;
  const result = await signIn('bd-admin@bd.serimechan.localhost', password);
  if (!result) return false;
  try {
    const ctx = await workspace(result.generation);
    if (ctx) return true;
  } catch {
    await logout(result.generation);
    throw new Error('Company access unavailable');
  }
  return false;
}
export async function signOut(generation: string) {
  await checkLocal(true);
  return logout(generation);
}
async function operator(generation: string) {
  const ctx = await workspace(z.string().min(1).parse(generation));
  if (!ctx?.canEdit) throw new ApiFailure(403, 'READ_ONLY');
  return ctx;
}
export async function factor(generation: string) {
  const { session } = await operator(generation);
  const current = await authenticator(session, 'factors');
  if (!current || !('factors' in current)) return null;
  const id = current.factors?.[0]?.id;
  if (id) return { factorId: id, secret: '' };
  const result = await authenticator(session, 'enrol');
  if (!result?.factorId || !result.secret) return null;
  return { factorId: result.factorId, secret: result.secret };
}
export async function verify(generation: string, id: string, code: string) {
  const { session } = await operator(generation);
  const result = await authenticator(session, 'verify', {
    factorId: z.uuid().parse(id),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .parse(code),
  });
  return !!result?.verified;
}
const partyCommand = ticketPartySchema
  .omit({ profile: true, expectedProfileVersion: true })
  .extend({ kind: z.enum(['agent', 'direct']) });
export async function submitRecord(generation: string, raw: unknown) {
  const ctx = await operator(generation);
  if (!ctx.verified) return 'Verify your authenticator to save changes.';
  const parsed = z
    .strictObject({ id: z.uuid().optional(), input: z.record(z.string(), z.unknown()) })
    .safeParse(raw);
  if (!parsed.success) return 'Check the record and try again.';
  const { id, input } = parsed.data;
  const party = input.kind === 'agent' || input.kind === 'direct';
  if (!party && !['sector', 'carrier', 'route', 'hotel'].includes(String(input.kind)))
    return 'Unsupported record.';
  const command = party
    ? partyCommand.safeParse(input)
    : id
      ? ticketMasterEditSchema.safeParse({ ...input, id })
      : ticketMasterCreateSchema.safeParse(input);
  if (!command.success)
    return 'Check ' + (command.error.issues[0]?.path.join(' · ') ?? 'the entered values') + '.';
  if (
    command.data.kind === 'route' &&
    (!command.data.details?.carrierId || !command.data.details.sectorId)
  )
    return 'Select an airline and a sector.';
  try {
    await save(ctx.session, party ? 'parties' : 'masters', id, command.data);
    return null;
  } catch (error) {
    if (error instanceof ApiFailure && error.status < 500) {
      if (error.code.includes('EXISTS')) return 'That code already exists.';
      if (error.status === 403) return 'Access denied. Verify your account and try again.';
      if (error.status === 409) return 'This record changed. Refresh the list before editing.';
      return 'The record was rejected. Review your entries.';
    }
    return 'Save could not be confirmed. Check the list before submitting again.';
  }
}
