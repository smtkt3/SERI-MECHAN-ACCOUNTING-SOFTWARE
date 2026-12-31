import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { z } from 'zod';
import { mailCommand, type MailResult } from '@erp/contracts';

const permission = z.object({
  activeScope: z.object({
    tenantId: z.uuid(),
    companyId: z.uuid(),
    scopeLevel: z.literal('company'),
    branchId: z.null(),
  }),
  permissions: z.array(z.string()),
  sectionAccess: z.unknown().optional(),
  branchView: z.object({ id: z.uuid().nullable(), companyWide: z.boolean() }).optional(),
});
// Use the authenticated local adapters on both installations. Never accept a scope,
// mailbox owner, access flag or sender credential from a browser as authority.
export async function localMail(
  portal: 'MY' | 'BD',
  subject: string,
  grant: unknown,
  body: unknown,
): Promise<MailResult> {
  const g = permission.safeParse(grant);
  const input = mailCommand.safeParse(body);
  const flight = input.success && input.data.action === 'flight';
  if (
    !g.success ||
    !g.data.permissions.includes('travel.reporting.read') ||
    g.data.sectionAccess ||
    (!flight && g.data.branchView?.id) ||
    g.data.branchView?.companyWide === false
  )
    return { error: 'Mail requires unrestricted company reporting access. Select All branches.' };
  const parsed = input;
  if (!parsed.success)
    return { error: 'Check the address, subject, document and schedule fields.' };
  const id = randomUUID();
  const b = portal === 'BD';
  const path = b
    ? join(
        process.env.LOCALAPPDATA ?? '',
        'Seri Mechan Accounting',
        'Mail-26-Keys',
        'BD-relay.json',
      )
    : '/run/secrets/erp-mail.json';
  try {
    const cfg = z
      .object({
        portal: z.literal(portal),
        key: z.string().regex(/^[a-f0-9]{64}$/),
        password: z.string(),
      })
      .parse(JSON.parse(await readFile(path, 'utf8')));
    const key = Buffer.from(cfg.key, 'hex');
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(portal + ':input:' + id));
    const clear = JSON.stringify({
      subject: z.uuid().parse(subject),
      tenant: g.data.activeScope.tenantId,
      company: g.data.activeScope.companyId,
      command: parsed.data,
      branch: flight ? (g.data.branchView?.id ?? undefined) : undefined,
      time: Date.now(),
    });
    const packet = Buffer.concat([
      iv,
      cipher.update(clear),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
    const client = new Client({
      user: 'erp_mail_relay',
      password: cfg.password,
      host: '127.0.0.1',
      database: b ? 'seri_bd_development' : 'erp_phase07_browser',
      port: b ? 54886 : 5432,
      ssl: false,
      connectionTimeoutMillis: 3000,
      query_timeout: 4000,
      statement_timeout: 3000,
    });
    const connection = { closed: false };
    client.on('error', () => {
      connection.closed = true;
    });
    try {
      await client.connect();
      const bus = async (op: string, data?: string) =>
        (
          await client.query<{ item: string | null }>(
            'SELECT integration.mail_bus($1,$2::uuid,$3) AS item',
            [op, id, data ?? null],
          )
        ).rows[0]?.item;
      await bus('send', packet);
      const end = Date.now() + 18000;
      for (
        let delay = 55;
        !connection.closed && Date.now() < end;
        delay = Math.min(delay + 55, 450)
      ) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        const v = await bus('poll');
        if (!v) continue;
        const buf = Buffer.from(v, 'base64'),
          decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
        decipher.setAAD(Buffer.from(portal + ':reply:' + id));
        decipher.setAuthTag(buf.subarray(-16));
        return JSON.parse(
          Buffer.concat([decipher.update(buf.subarray(12, -16)), decipher.final()]).toString(
            'utf8',
          ),
        ) as MailResult;
      }
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch {
    return {
      error: flight
        ? 'Flight report unavailable. Check the local reporting worker.'
        : 'Mail service unavailable. Check the local mail worker and refresh before retrying.',
    };
  }
  return {
    error: flight
      ? 'Refresh the statement and check the latest status before retrying.'
      : 'Mail processing is taking longer than expected. Check the outbox before retrying.',
  };
}
