import 'server-only';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { z } from 'zod';
import {
  seriChat,
  seriShortcut,
  seriCommand,
  type SeriResult,
  type SeriChat,
} from '@erp/contracts';
import { hasAssistantAccess } from './seri-grant';
import { normalizeTitle, titleOf } from '../conversation-library';

type Portal = 'MY' | 'BD' | 'ADMIN';
const grant = z.object({
  activeScope: z.object({
    tenantId: z.uuid(),
    companyId: z.uuid(),
    branchId: z.uuid().nullable(),
    scopeLevel: z.enum(['company', 'branch']),
  }),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  branchView: z
    .object({
      id: z.uuid().nullable(),
      companyWide: z.boolean(),
      choices: z.array(z.object({ id: z.uuid() })),
    })
    .optional(),
  sectionAccess: z.record(z.string(), z.unknown()).optional(),
});
export function verifiedHistory(subject: string, raw: unknown) {
  if (!hasAssistantAccess(raw)) throw Error('No report access');
  const g = grant.parse(raw);
  if (g.activeScope.scopeLevel === 'branch' && !g.activeScope.branchId)
    throw Error('Invalid scope');
  return JSON.stringify([
    z.uuid().parse(subject),
    g.activeScope,
    g.roles.sort(),
    g.permissions.sort(),
    g.branchView?.id ?? null,
    g.branchView?.companyWide ?? false,
    g.branchView?.choices.map((i) => i.id).sort(),
    g.sectionAccess,
  ]);
}
const login = z.strictObject({
  portal: z.enum(['MY', 'BD', 'ADMIN']),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().regex(/^[a-f0-9]{64}$/),
});
const record = z.object({ chat: z.uuid(), revision: z.int().positive(), payload: z.string() });
function uuid7() {
  const b = randomBytes(16);
  b.writeUIntBE(Date.now(), 0, 6);
  b[6] = 0x70 | (b.readUInt8(6) & 15);
  b[8] = 128 | (b.readUInt8(8) & 63);
  return b.toString('hex').replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
}
export type InvokeHistory = (args: readonly unknown[]) => Promise<unknown>;
export async function historyOperation(
  portal: Portal,
  identity: string,
  secret: string,
  raw: unknown,
  invoke: InvokeHistory,
): Promise<SeriResult> {
  const cmd = seriCommand.parse(raw);
  const key = Buffer.from(secret, 'hex');
  const ns = createHmac('sha256', key)
    .update(JSON.stringify([cmd.op === 'shortcut' ? 'shortcut-v1' : 'seri-v1', portal, identity]))
    .digest('hex');
  const aead = createHmac('sha256', key)
    .update('history:' + ns)
    .digest();
  const aad = (id: string, revision: number) =>
    Buffer.from(JSON.stringify([portal, ns, id, revision]));
  function seal(chat: SeriChat) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', aead, iv);
    cipher.setAAD(aad(chat.id, chat.revision));
    return Buffer.concat([
      iv,
      cipher.update(JSON.stringify(chat), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
  }
  function open({ chat, revision, payload }: z.infer<typeof record>) {
    const blob = Buffer.from(payload, 'base64');
    const d = createDecipheriv('aes-256-gcm', aead, blob.subarray(0, 12));
    d.setAAD(aad(chat, revision));
    d.setAuthTag(blob.subarray(-16));
    const value = seriChat.parse(
      JSON.parse(Buffer.concat([d.update(blob.subarray(12, -16)), d.final()]).toString()),
    );
    if (value.id !== chat || value.revision !== revision) throw Error('Invalid chat');
    return value;
  }
  if (cmd.op === 'shortcut') {
    const current = record
      .array()
      .max(1)
      .parse(await invoke([ns, 'list', null, null, null, null]))
      .map(open)[0];
    const revision = current?.revision ?? 0;
    if (!cmd.change)
      return {
        status: 'shortcut',
        revision,
        name: seriShortcut.parse(
          current?.turns[0]?.answer === 'auto' ? '' : (current?.turns[0]?.answer ?? ''),
        ),
      };
    if (cmd.change.revision !== revision) return { status: 'conflict' };
    // All concurrent first saves in this private namespace target the same slot.
    const id = '01937000-0000-7000-8000-000000000039';
    const next = seriChat.parse({
      id,
      revision: revision + 1,
      title: 'Shortcut',
      archived: false,
      pinned: false,
      updated: new Date().toISOString(),
      turns: [{ question: 'First shortcut', answer: cmd.change.name || 'auto' }],
    });
    if ((await invoke([ns, 'write', id, revision, seal(next), uuid7()])) !== true)
      return { status: 'conflict' };
    return { status: 'shortcut', name: cmd.change.name, revision: next.revision };
  }
  if (cmd.op === 'list') {
    const rows = record
      .array()
      .max(16)
      .parse(await invoke([ns, 'list', cmd.after ?? null, null, null, null]));
    return {
      status: 'ok',
      chats: rows.map(open),
      ...(rows.length === 16 ? { next: rows[15]?.chat } : {}),
    };
  }
  if (
    cmd.op === 'append' &&
    /(?:\b(?:otp|password|passcode|api[ _-]?key|secret|bearer|verification code)\s*[:=]?\s+\S{4}|\b\d{10,}\b|[\w-]{32,})/i.test(
      cmd.turn.question,
    )
  )
    return { status: 'private' };
  const id = cmd.id;
  const old = cmd.revision
    ? record
        .array()
        .max(1)
        .parse(await invoke([ns, 'read', id, null, null, null]))
        .map(open)[0]
    : undefined;
  if ((old?.revision ?? 0) !== cmd.revision) return { status: 'conflict' };
  let updated: SeriChat | undefined;
  if (cmd.op !== 'delete') {
    const next =
      old ??
      (cmd.op === 'append'
        ? {
            id,
            revision: 0,
            updated: '',
            title: titleOf(cmd.turn),
            turns: [],
            archived: false,
            pinned: false,
          }
        : undefined);
    if (!next) return { status: 'conflict' };
    switch (cmd.op) {
      case 'append':
        if (next.turns.length >= 1000) return { status: 'full' };
        next.turns.push(cmd.turn);
        next.updated = new Date().toISOString();
        next.archived = false;
        break;
      case 'rename':
        next.title = normalizeTitle(cmd.title);
        break;
      case 'archive':
        next.archived = !next.archived;
        break;
      case 'pin':
        next.pinned = !next.pinned;
        break;
    }
    next.revision++;
    updated = seriChat.parse(next);
  }
  const data = updated ? seal(updated) : null;
  if (data && data.length > 1900000) return { status: 'full' };
  if ((await invoke([ns, updated ? 'write' : 'erase', id, cmd.revision, data, uuid7()])) !== true)
    return { status: 'conflict' };
  return { status: 'ok', chats: updated ? [updated] : [] };
}
export async function localHistory(
  portal: Portal,
  identity: string,
  command: unknown,
): Promise<SeriResult> {
  try {
    if (!identity || process.env.PLATFORM_TEST_PROFILE === '1') return { status: 'unavailable' };
    const win = process.platform === 'win32' && process.env.LOCALAPPDATA;
    const path = win
      ? join(win, 'Seri Mechan Accounting', 'History-058', portal + '.json')
      : portal === 'MY'
        ? '/run/secrets/seri-history.json'
        : '';
    if (!path) return { status: 'unavailable' };
    const cfg = login.parse(JSON.parse(await readFile(path, 'utf8')));
    if (cfg.portal !== portal) return { status: 'unavailable' };
    const client = new Client({
      host: '127.0.0.1',
      port: !win ? 5432 : portal === 'BD' ? 54886 : 54899,
      user: 'erp_history_' + portal.toLowerCase(),
      database: portal === 'BD' ? 'seri_bd_development' : 'erp_phase07_browser',
      password: cfg.password,
      ssl: false,
      application_name: 'seri_history',
      connectionTimeoutMillis: 3500,
      statement_timeout: 4000,
      query_timeout: 5500,
    });
    let closed = false;
    client.on('error', () => {
      closed = true;
    });
    try {
      await client.connect();
      return await historyOperation(portal, identity, cfg.key, command, async (args) => {
        if (closed) throw Error('Connection closed');
        const result = await client.query<{ value: unknown }>(
          'SELECT business.local_history($1::text,$2::text,$3::uuid,$4::integer,$5::text,$6::uuid) AS value',
          [...args],
        );
        return result.rows[0]?.value;
      });
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch {
    return { status: 'unavailable' };
  }
}
