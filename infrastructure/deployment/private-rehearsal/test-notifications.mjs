import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { archive } from './mail-archive.mjs';
import { mailHistory } from './mail-client.mjs';
import { createMail } from './staging-mail.mjs';
import { notification, notificationCycle } from './notification-email.mjs';
import { notices } from './notification-source.mjs';

assert.equal(process.env.PGDATABASE, 'mail_qa');
const scopes = JSON.parse(process.env.SYNTHETIC_SCOPES);
assert.equal(scopes.length, 2);
const inbox = 'mailbox@example.invalid',
  sites = ['MY', 'BD'];
const owners = (site) =>
  scopes.filter((b) => b.timezone === (site === 'MY' ? 'Asia/Kuala_Lumpur' : 'Asia/Dhaka'));
const option = (country) => ({
  country,
  database: 'mail_qa',
  password: process.env.PGPASSWORD,
  installation: randomUUID(),
  inbox,
  notifications: { since: '2020-01-01T00:00:00.000Z', owners: owners(country) },
});
const db = Object.fromEntries(sites.map((site) => [site, archive(option(site))]));
const history = mailHistory((site, msg) => db[site].run(msg));
const secret = () => randomBytes(32).toString('base64');
const keys = { ADMIN: secret(), BD: secret(), MY: secret() },
  wh = secret(),
  sent = [];
const service = createMail(
  {
    archive: history,
    keys,
    inbox,
    provider: 'disabled',
    notifications: true,
    allowedInbox: inbox,
    webhook: 'whsec_' + wh,
  },
  async (_url, opts) => {
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.to, [inbox]);
    assert(!body.cc && !body.bcc && !body.reply_to);
    assert(!JSON.stringify(body).includes('Not for external delivery'));
    assert(!JSON.stringify(body).includes('not for email'));
    const pid = randomUUID();
    sent.push({ ...body, pid });
    return Response.json({ id: pid });
  },
);
const probe = (site, kind, extra = {}, role = 'ADMIN') =>
  service.api.inject({
    method: 'POST',
    url: '/' + role + '/test-notification',
    headers: { authorization: 'Bearer ' + keys[role] },
    payload: { site, kind, ...extra },
  });
try {
  assert.equal((await probe('MY', 'task', { recipient: 'other@example.invalid' })).statusCode, 403);
  assert.equal((await probe('BD', 'term')).statusCode, 403);
  assert.equal((await probe('MY', 'task', {}, 'MY')).statusCode, 403);
  assert.equal((await probe('ADMIN', 'task')).statusCode, 403);
  assert.equal(sent.length, 0);
  const t = Date.parse('2026-12-21T02:01:00Z');
  const demo = { kind: 'payable', due: '2026-12-22', days: 1, leaseUntil: '2026-12-21T02:01:59Z' };
  assert.throws(() => notification('MY', demo, t + 60000));
  assert.throws(() => notification('MY', { ...demo, days: 6 }, t));
  assert.match(notification('MY', demo, t).content.text, /payable account/);
  assert.equal(notices({ ends: '2027-01-01', trial: false, events: [] }, '2026-12-25')[0].days, 7);
  for (const site of sites) {
    const preview = await history.notification(site, { op: 'notifications', preview: true });
    assert.equal(preview.unavailable, 0);
    assert.equal(preview.eligible, 1);
    assert.deepEqual(preview.jobs, []);
    assert.equal(preview.subscriptions, site === 'MY' ? 1 : 0);
    for (const kind of ['bill', 'task', ...(site === 'MY' ? ['term'] : [])]) {
      assert.equal((await probe(site, kind)).json().accepted, true);
      assert.equal((await probe(site, kind)).json().accepted, false);
    }
  }
  assert.equal(sent.length, 5);
  for (const [i, mail] of sent.entries()) {
    const now = Math.floor(Date.now() / 1000),
      id = randomUUID(),
      status = ['delivered', 'bounced', 'failed'][i % 3];
    const body = JSON.stringify({
      type: 'email.' + status,
      created_at: new Date().toISOString(),
      data: {
        email_id: mail.pid,
        from: mail.from,
        to: mail.to,
        tags: { mail_id: mail.tags[0].value },
      },
    });
    const sig = createHmac('sha256', Buffer.from(wh, 'base64'))
      .update(id + '.' + now + '.' + body)
      .digest('base64');
    const h = { 'svix-id': id, 'svix-timestamp': String(now), 'svix-signature': 'v1,' + sig };
    assert(await service.processEvent(h, body));
    assert(await service.processEvent(h, body));
  }
  const result = await history.list();
  assert.deepEqual(result.counts, { Delivered: 2, Bounced: 2, Failed: 1 });
  assert(result.events.every((r) => r.timeline.length === 3));
  for (const site of sites) {
    const count = sent.length;
    assert(await notificationCycle(site, history, service.sendReminder));
    assert(await notificationCycle(site, history, service.sendReminder));
    const diff = sent.length - count;
    const ready =
      Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: owners(site)[0].timezone,
          hour: 'numeric',
          hourCycle: 'h23',
        }).format(new Date()),
      ) >= 9;
    assert.equal(diff, site === 'MY' ? (ready ? 4 : 1) : ready ? 2 : 0);
    if (ready) assert(sent.slice(count).some((m) => m.subject.includes('Billing reminder')));
    assert(await notificationCycle(site, history, service.sendReminder));
    assert.equal(sent.length - count, diff);
    if (ready) assert(sent.slice(count).some((m) => m.subject.includes('Calendar reminder')));
  }
  const denied = option('BD');
  denied.notifications.owners = [{ ...owners('BD')[0], actor: randomUUID() }];
  const rogue = archive(denied);
  try {
    assert.equal((await rogue.run({ op: 'notifications', preview: false })).unavailable, 1);
  } finally {
    await rogue.close();
  }
  process.stdout.write(
    'Passed MY and BD scoped scheduling, subscription notices, five restricted templates, idempotent signed outcomes, late window and recipient denial.\n',
  );
} finally {
  await service.api.close();
  await Promise.all(sites.map((k) => db[k].close()));
}
