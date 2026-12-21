// Private rehearsal only. Inputs are frozen owner bindings from Windows, never a client.
// All recipient decisions stay inside the country. Never send titles, notes, invoice
// numbers, amounts, names, email addresses or identity credentials over the socket.
import { z } from 'zod';
import { digest } from './mail-client.mjs';
const owner = z.strictObject({
  tenant: z.uuid(),
  company: z.uuid(),
  actor: z.uuid(),
  subject: z.uuid(),
  login: z.string().regex(/^(?:[a-z0-9-]{3,40}-admin|bd-admin)$/),
  timezone: z.enum(['Asia/Kuala_Lumpur', 'Asia/Dhaka']),
});
export const bindings = z.strictObject({
  since: z.iso.datetime(),
  owners: z.array(owner).min(1).max(25),
});
export const requests = [
  z.strictObject({ op: z.literal('notifications'), preview: z.boolean() }),
  z.strictObject({
    op: z.literal('settle'),
    slot: z.int().min(0).max(24),
    id: z.uuid(),
    lease: z.uuid(),
  }),
];
const reminders = z.object({
  id: z.uuid(),
  lease: z.uuid(),
  entryId: z.uuid(),
  dueDate: z.iso.date(),
  leaseUntil: z.iso.datetime({ offset: true }),
  daysBefore: z.literal([1, 2, 3, 7]),
  recipient: z.string(),
});
const subscription = z.object({
  ends: z.iso.date(),
  trial: z.boolean(),
  events: z.array(
    z.object({
      id: z.uuid(),
      action: z.enum(['renew', 'terms', 'payment']),
    }),
  ),
});
export function notices(window, day) {
  const s = subscription.parse(window);
  const days = (Date.parse(s.ends) - Date.parse(day)) / 86400000;
  const events = s.events.map((e) => ({ kind: e.action, reference: e.id }));
  if ([7, 1, 0].includes(days))
    events.push({
      kind: s.trial ? 'trial' : 'term',
      due: s.ends,
      days,
      reference: s.ends + '/' + days,
    });
  return events;
}
async function verified(db, site, b) {
  const my = site === 'MY';
  const alias = my
    ? b.login + '@subscriber.serimechan.localhost'
    : 'bd-admin@bd.serimechan.localhost';
  if ((!my && b.login !== 'bd-admin') || b.timezone !== (my ? 'Asia/Kuala_Lumpur' : 'Asia/Dhaka'))
    throw Error('Country mismatch');
  await db.query(
    `SELECT set_config('app.current_scope_level','company',true),
  set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),
  set_config('app.current_actor_id',$3,true)`,
    [b.tenant, b.company, b.actor],
  );
  const {
    rows: [v],
  } = await db.query(
    `WITH ctx AS MATERIALIZED (SELECT platform.resolve_user_memberships('supabase',$1) AS p)
  SELECT (p#>>'{user,id}'=$2 AND p#>>'{user,primaryEmail}'=$3 AND p#>>'{user,status}'='active'
   AND p#>>'{user,identityStatus}'='active'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(p->'tenantMemberships') m
    WHERE m->>'tenantId'=$4 AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(p->'companyMemberships') m
    WHERE m->>'tenantId'=$4 AND m->>'companyId'=$5 AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')
  ) AS valid,platform.subscription_access() AS access,
  to_char(now() AT TIME ZONE $6,'YYYY-MM-DD') AS day,(now() AT TIME ZONE $6)::time >= time '09:00' AS ready
  FROM ctx`,
    [b.subject, b.actor, alias, b.tenant, b.company, b.timezone],
  );
  if (!v?.valid) throw Error('Owner binding no longer active');
  return { ...v, alias };
}
const calendarRef = (site, id) => 'notification/' + site + '/entry/' + id;
async function existing(db, installation, ref) {
  const {
    rows: [r],
  } = await db.query(
    `SELECT o.status,o.provider_id FROM integration.mail_dispatches d
  JOIN integration.mail_outcomes o ON d.id=o.dispatch_id AND o.installation=d.installation
  WHERE d.installation=$1 AND d.reference_hash=$2
  ORDER BY (o.provider_id IS NOT NULL) DESC, o.occurred_at DESC LIMIT 1`,
    [installation, digest(ref)],
  );
  return r;
}
async function finish(db, b, m, saved) {
  const outcome = saved?.provider_id ? 'sent' : saved?.status === 'Failed' ? 'failed' : 'retry';
  const r = await db.query("SELECT business.calendar_access($1,'finish',$2::jsonb) AS data", [
    b.subject,
    JSON.stringify({
      id: m.id,
      lease: m.lease,
      outcome,
      providerId: saved?.provider_id ?? undefined,
    }),
  ]);
  if (!r.rows[0]?.data?.updated) throw Error('Calendar lease changed');
  return { ok: true };
}
export async function runNotifications(tx, site, installation, config, request) {
  if (!config) throw Error('Private notifications disabled');
  if (request.op === 'settle') {
    const b = config.owners[request.slot];
    if (!b) throw Error('Unknown binding');
    return tx(async (db) => {
      await verified(db, site, b);
      return finish(
        db,
        b,
        request,
        await existing(db, installation, calendarRef(site, request.id)),
      );
    });
  }
  const jobs = [];
  let eligible = 0,
    unavailable = 0,
    subscriptions = 0;
  for (const [slot, b] of config.owners.entries()) {
    try {
      const result = await tx(
        async (db) => {
          const v = await verified(db, site, b);
          if (v.access === 'blocked') return null;
          const company = site === 'MY' ? b.login.slice(0, -6).toUpperCase() : 'Bangladesh';
          const next = [];
          if (site === 'MY') {
            const {
              rows: [r],
            } = await db.query(
              'SELECT integration.subscription_mail_window($1,$2::timestamptz) AS window',
              [b.subject, config.since],
            );
            const current = notices(r.window, v.day);
            if (!request.preview)
              for (const item of current) {
                if (next.length >= 3) break;
                if (item.days !== undefined && !v.ready) continue;
                const ref =
                  'notification/' +
                  site +
                  '/subscription/' +
                  b.company +
                  '/' +
                  item.kind +
                  '/' +
                  item.reference;
                if (!(await existing(db, installation, ref)))
                  next.push({ company, ref, kind: item.kind, due: item.due, days: item.days });
              }
          }
          if (v.access === 'active') {
            const {
              rows: [row],
            } = await db.query("SELECT business.calendar_access($1,'claim','{}'::jsonb) AS data", [
              b.subject,
            ]);
            if (row.data?.error) throw Error('Calendar unavailable');
            if (row.data) {
              const m = reminders.parse(row.data);
              const ref = calendarRef(site, m.id);
              const {
                rows: [info],
              } = await db.query(
                `SELECT e->>'kind' AS kind,e->>'assigneeId' AS staff,e->>'state' AS state,
        e->>'dueDate' AS due FROM jsonb_array_elements(business.calendar_access($1,'list',$2::jsonb)->'items') e WHERE e->>'id'=$3`,
                [
                  b.subject,
                  JSON.stringify({ focus: m.entryId, from: m.dueDate, to: m.dueDate }),
                  m.entryId,
                ],
              );
              const saved = await existing(db, installation, ref);
              if (
                !info ||
                info.staff !== b.actor ||
                m.recipient !== v.alias ||
                info.state !== 'open' ||
                info.due !== m.dueDate ||
                !['task', 'note', 'bill', 'payable'].includes(info.kind)
              ) {
                await finish(db, b, m, { status: 'Failed' });
              } else if (saved) {
                await finish(db, b, m, saved);
              } else
                next.unshift({
                  company,
                  ref,
                  kind: info.kind,
                  due: m.dueDate,
                  days: m.daysBefore,
                  leaseUntil: m.leaseUntil,
                  ack: { slot, id: m.id, lease: m.lease },
                });
            }
          }
          return next;
        },
        false,
        request.preview,
      );
      if (result) {
        eligible++;
        if (site === 'MY') subscriptions++;
        jobs.push(...result);
      }
    } catch {
      unavailable++;
    }
  }
  return { eligible, unavailable, subscriptions, jobs: request.preview ? [] : jobs };
}
