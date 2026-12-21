// Private deployment adapter. The only listener is a Unix socket on a shared Docker
// volume. Each country runs in its own local database namespace. No public ports.
import { createRequire } from 'node:module';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { open, rename, unlink, chmod, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { bindings, requests, runNotifications } from './notification-source.mjs';
import Fastify from 'fastify';
import { z } from 'zod';
const require = createRequire(import.meta.url);
const { Pool } = createRequire(require.resolve('@erp/database'))('pg');
import { digest as hash, dispatchId as uuid } from './mail-client.mjs';
const delivery = ['Pending', 'Sent', 'Unknown', 'Delivered', 'Bounced', 'Failed'];
const links = [
  'Awaiting use',
  'Replaced',
  'Expired',
  'Link opened',
  'Activated',
  'Password changed',
  'Revoked',
  'Unavailable',
];
const safe = z
  .string()
  .min(1)
  .max(220)
  .regex(/^[^\r\n<>#]*$/);
const instant = z.iso.datetime();
const pid = z.string().regex(/^[\w-]{1,180}$/);
const portal = z.enum(['ADMIN', 'MY', 'BD']);
const reason = z.enum([
  'Recipient rejected',
  'Mailbox unavailable',
  'Delivery failed',
  'Provider declined',
  'Provider unavailable',
  'Confirmation unavailable',
  'Recovered snapshot',
  'Prior gateway session',
  'Request interrupted',
]);
const event = z.strictObject({
  status: z.enum([...delivery, ...links]),
  key: z.hash('sha256'),
  at: instant,
  reason: reason.optional(),
  provider: pid.optional(),
});
const query = z.strictObject({
  site: portal.optional(),
  state: z.enum(delivery).optional(),
  q: z.string().max(100).optional(),
  company: z.string().max(80).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(50),
  cursor: z.strictObject({ at: instant, id: z.uuid() }).optional(),
});
const schema = z.discriminatedUnion('op', [
  ...requests,
  z.strictObject({
    op: z.literal('begin'),
    id: z.uuid(),
    site: portal,
    company: safe.max(80),
    kind: safe.max(40),
    subject: safe,
    at: instant,
    ref: z.hash('sha256'),
    parent: z.uuid().optional(),
    initial: z.array(event).min(1).max(3),
  }),
  z.strictObject({ op: z.literal('append'), id: z.uuid(), event }),
  z.strictObject({
    op: z.literal('provider'),
    provider: pid,
    event,
    sourceId: z.uuid().optional(),
  }),
  z.strictObject({ op: z.literal('list'), query }),
  z.strictObject({ op: z.literal('recover') }),
  z.strictObject({ op: z.literal('ready') }),
]);
const messages = 'integration.mail_dispatches',
  outcomes = 'integration.mail_outcomes';
const deliverySQL = "('Pending','Sent','Unknown','Delivered','Bounced','Failed')";
export function archive({
  country,
  database,
  password,
  installation,
  inbox,
  backupDir,
  backupKey,
  notifications,
}) {
  const registration = notifications ? bindings.parse(notifications) : null;
  if (
    !['MY', 'BD'].includes(country) ||
    !z.uuid().safeParse(installation).success ||
    !z.email().safeParse(inbox).success ||
    !password
  )
    throw Error('Invalid archive configuration');
  const pool = new Pool({
    host: '127.0.0.1',
    port: 5432,
    user: 'erp_app_runtime',
    password,
    database,
    max: 4,
    connectionTimeoutMillis: 2500,
    statement_timeout: 4000,
    query_timeout: 5000,
    idleTimeoutMillis: 10000,
  });
  pool.on('error', () => {});
  let backupAt = null,
    backupFailed = false;
  async function tx(fn, read = false, preview = false) {
    const db = await pool.connect();
    try {
      await db.query(read ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      await db.query("SELECT set_config('app.mail_installation',$1,true)", [installation]);
      const value = await fn(db);
      await db.query(preview ? 'ROLLBACK' : 'COMMIT');
      return value;
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
  async function append(db, id, e) {
    const insert = await db.query(
      `INSERT INTO ${outcomes}(id,installation,dispatch_id,event_key,provider_id,status,reason,occurred_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(installation,event_key) DO NOTHING`,
      [uuid(), installation, id, e.key, e.provider ?? null, e.status, e.reason ?? null, e.at],
    );
    return { ok: true, inserted: !!insert.rowCount };
  }
  async function run(payload) {
    const v = schema.parse(payload);
    if (v.op === 'notifications' || v.op === 'settle')
      return runNotifications(tx, country, installation, registration, v);
    if (v.op === 'list') return tx((db) => list(db, v.query), true);
    return tx(async (db) => {
      if (v.op === 'ready') {
        await db.query(`SELECT id FROM ${messages} LIMIT 1`);
        return { ok: true };
      }
      if (v.op === 'recover') {
        // No new link can be issued from an historical proof. Preserve the previous
        // state and record the end of its in-memory session as a separate event.
        const stale = await db.query(`SELECT d.id, s.status FROM ${messages} d
      CROSS JOIN LATERAL(SELECT DISTINCT ON ((status IN ${deliverySQL})) status
        FROM ${outcomes} WHERE dispatch_id=d.id AND installation=d.installation
        ORDER BY (status IN ${deliverySQL}),occurred_at DESC, recorded_at DESC,id DESC) s
      WHERE s.status IN ('Pending','Awaiting use')`);
        for (const row of stale.rows)
          await append(db, row.id, {
            key: hash('end/' + row.status + '/' + row.id),
            status: row.status === 'Pending' ? 'Unknown' : 'Unavailable',
            reason: 'Prior gateway session',
            at: new Date().toISOString(),
          });
        return { ok: true };
      }
      if (v.op === 'begin') {
        if ((v.site === 'BD') !== (country === 'BD')) throw Error('Scope');
        const r = await db.query(
          `INSERT INTO ${messages}(id,installation,portal,reference_hash,parent_id,category,company,recipient,subject,sent_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(installation,reference_hash) DO NOTHING`,
          [
            v.id,
            installation,
            v.site,
            v.ref,
            v.parent ?? null,
            v.kind,
            v.company,
            inbox,
            v.subject,
            v.at,
          ],
        );
        if (!r.rowCount) return { ok: false, duplicate: true };
        for (const e of v.initial) await append(db, v.id, e);
        return { ok: true };
      }
      if (v.op === 'append') return append(db, v.id, v.event);
      const r = await db.query(
        `SELECT dispatch_id FROM ${outcomes} WHERE installation=$1 AND provider_id=$2`,
        [installation, v.provider],
      );
      if (r.rowCount) return append(db, r.rows[0].dispatch_id, v.event);
      // A signed tag can correlate a provider response even if the process died
      // between provider acceptance and recording the provider's ID.
      if (!v.sourceId) return { ok: false };
      const row = await db.query(
        `SELECT id FROM ${messages} d WHERE installation=$1 AND id=$2
      AND NOT EXISTS(SELECT 1 FROM ${outcomes} o WHERE o.installation=d.installation AND o.dispatch_id=d.id AND o.provider_id IS NOT NULL)
      AND EXISTS(SELECT 1 FROM ${outcomes} o WHERE o.installation=d.installation AND o.dispatch_id=d.id AND o.status='Unknown')`,
        [installation, v.sourceId],
      );
      if (!row.rowCount) return { ok: false };
      return append(db, v.sourceId, { ...v.event, provider: v.provider });
    });
  }
  async function list(db, f) {
    const values = [
      installation,
      f.site || null,
      f.from || null,
      f.to || null,
      f.q || '',
      f.company || '',
      f.state || null,
    ];
    const timeZone = 'Asia/Kuala_Lumpur';
    const match = `WITH filtered AS (
    SELECT d.*,s.status,s.occurred_at,s.reason FROM ${messages} d
    JOIN LATERAL (SELECT status,occurred_at,reason FROM ${outcomes} o
      WHERE o.installation=d.installation AND o.dispatch_id=d.id AND status IN ${deliverySQL}
      ORDER BY (status IN ('Delivered','Bounced','Failed')) DESC,occurred_at DESC,recorded_at DESC,id DESC LIMIT 1) s ON true
    WHERE d.installation=$1 AND ($2::text IS NULL OR portal=$2)
    AND ($3::date IS NULL OR sent_at >= ($3::date::timestamp AT TIME ZONE '${timeZone}'))
    AND ($4::date IS NULL OR sent_at < (($4::date+1)::timestamp AT TIME ZONE '${timeZone}'))
    AND ($5='' OR strpos(lower(concat_ws(' ',recipient,subject,category,company,d.id::text)),lower($5))>0)
    AND ($6='' OR strpos(lower(company),lower($6))>0)
    AND ($7::text IS NULL OR s.status=$7))`;
    const summary = await db.query(
      match + ' SELECT status,count(*)::int AS n FROM filtered GROUP BY status',
      values,
    );
    const records = await db.query(
      match +
        `
    SELECT d.id,portal AS site,category AS kind,subject,recipient,company,sent_at AS at,status AS state,
      occurred_at AS "updatedAt",reason,parent_id AS parent,
      COALESCE((SELECT o.status FROM ${outcomes} o WHERE o.installation=d.installation AND o.dispatch_id=d.id AND o.status NOT IN ${deliverySQL} ORDER BY o.occurred_at DESC,o.recorded_at DESC,o.id DESC LIMIT 1),'') AS action,
      (SELECT json_agg(json_build_object('at',o.occurred_at,'state',o.status,'reason',o.reason) ORDER BY o.occurred_at,o.recorded_at,o.id)
       FROM ${outcomes} o WHERE o.installation=d.installation AND o.dispatch_id=d.id) AS timeline
    FROM filtered d WHERE ($8::timestamptz IS NULL OR (sent_at,d.id)<($8,$9::uuid))
    ORDER BY sent_at DESC,d.id DESC LIMIT $10`,
      [...values, f.cursor?.at || null, f.cursor?.id || null, f.limit + 1],
    );
    const {
      rows: [size],
    } = await db.query(
      `SELECT (pg_total_relation_size('${messages}')+pg_total_relation_size('${outcomes}'))::text AS bytes`,
    );
    return {
      events: records.rows.map((r) => ({
        ...r,
        at: r.at.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      counts: Object.fromEntries(summary.rows.map((x) => [x.status, x.n])),
      storage: { country, bytes: size.bytes, backupAt, backupFailed },
    };
  }

  // Daily encrypted snapshots are replaced atomically after changes. No credentials,
  // invitation contents, passwords or clear-text backups are written.
  let lastVersion = '',
    busy = false;
  async function backup() {
    if (busy || !backupDir) return;
    busy = true;
    try {
      await mkdir(backupDir, { recursive: true });
      await tx(async (db) => {
        const {
          rows: [counts],
        } = await db.query(
          `SELECT (SELECT count(*) FROM ${messages}) AS messages,count(*) AS events FROM ${outcomes}`,
        );
        const day = new Date().toISOString().slice(0, 10);
        const version = day + ':' + counts.messages + ':' + counts.events;
        if (lastVersion === version) return;
        const file = backupDir + '/' + country + '-' + day + '.gcm';
        const temp = file + '.' + uuid() + '.tmp';
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', Buffer.from(backupKey, 'base64'), iv);
        const fd = await open(temp, 'wx', 0o600);
        try {
          await fd.writeFile(iv);
          for (const table of [messages, outcomes]) {
            await db.query(
              `DECLARE archive_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS line FROM ${table} t ORDER BY id`,
            );
            for (;;) {
              const batch = await db.query('FETCH 200 FROM archive_rows');
              if (!batch.rowCount) break;
              await fd.writeFile(cipher.update(batch.rows.map((x) => x.line + '\n').join('')));
            }
            await db.query('CLOSE archive_rows');
          }
          await fd.writeFile(cipher.final());
          await fd.writeFile(cipher.getAuthTag());
          await fd.sync();
        } finally {
          await fd.close();
        }
        await rename(temp, file);
        backupAt = new Date().toISOString();
        lastVersion = version;
        backupFailed = false;
      }, true);
    } catch {
      backupFailed = true;
    } finally {
      busy = false;
    }
  }
  return { run, backup, close: () => pool.end() };
}
export function unpack(bytes, key) {
  const dec = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), bytes.subarray(0, 12));
  dec.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()]);
}
async function main() {
  const country = process.env.ARCHIVE_COUNTRY;
  const database = country === 'MY' ? 'seri_subscriptions' : 'seri_bd_development';
  const config = JSON.parse(process.env.MAIL_ARCHIVE_CONFIG);
  delete process.env.MAIL_ARCHIVE_CONFIG;
  const store = archive({ ...config, database, country });
  const app = Fastify({ logger: false, bodyLimit: 16384, requestTimeout: 5000 });
  app.setErrorHandler((_e, _req, reply) => reply.code(503).send({}));
  app.post('/mail', (req) => store.run(req.body));
  const path = '/home/erp/mail.sock';
  await store.run({ op: 'ready' });
  await unlink(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  await app.listen({ path });
  await chmod(path, 0o600);
  await store.backup();
  setInterval(() => void store.backup(), 60000).unref();
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('Private mail storage unavailable.\n');
    process.exitCode = 1;
  });
