import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { archive, unpack } from './mail-archive.mjs';
import { dispatchId, mailHistory } from './mail-client.mjs';
import { createMail, restoreHistory } from './staging-mail.mjs';
const inbox = 'history@example.invalid';
assert.equal(process.env.PGDATABASE, 'mail_qa');
const opt = (country) => ({
  country,
  database: 'mail_qa',
  password: process.env.PGPASSWORD,
  installation: randomUUID(),
  inbox,
  backupDir: '/tmp/' + randomUUID(),
  backupKey: randomBytes(32).toString('base64'),
});
const configs = { MY: opt('MY'), BD: opt('BD') };
const start = () => ({ MY: archive(configs.MY), BD: archive(configs.BD) });
let db = start();
const stop = async () => Promise.all([db.MY.close(), db.BD.close()]);
const history = mailHistory((site, msg) => db[site].run(msg));
const legacy = [
  {
    id: 'legacy',
    site: 'ADMIN',
    kind: 'Reset your password',
    at: '2026-01-01T00:00:00.000Z',
    action: 'Awaiting use',
    state: 'Delivered',
  },
];
try {
  await restoreHistory(history, legacy);
  await restoreHistory(history, legacy);
  const rows = [];
  for (let i = 0; i < 121; i++) {
    const site = ['MY', 'BD', 'ADMIN'][i % 3],
      company = 'Agency ' + i;
    const row = {
      id: dispatchId(),
      site,
      company,
      at: new Date(Date.parse('2026-12-02T16:00:00Z') + i).toISOString(),
      subject: 'Receipt reminder',
      kind: 'Reminder',
      state: 'Pending',
    };
    rows.push(row);
    const provider = 'mail-' + i;
    assert((await history.begin(row, provider)).ok);
    await history.change(row, 'Sent', { provider });
  }
  assert(!(await history.begin({ ...rows[0], id: dispatchId() }, 'mail-0')).ok);
  const page = await history.list({ limit: 100 });
  assert.equal(page.events.length, 100);
  assert(page.more);
  assert.equal(page.counts.Sent, 121);
  const last = page.events.at(-1);
  const rest = await history.list({ limit: 100, cursor: { at: last.at, id: last.id } });
  assert.equal(rest.events.length, 22);
  assert.equal(new Set([...page.events, ...rest.events].map((r) => r.id)).size, 122);
  assert.equal((await history.list({ from: '2026-12-03', to: '2026-12-03' })).counts.Sent, 121);
  assert.equal((await history.list({ site: 'BD', q: 'history@' })).counts.Sent, 40);
  assert.equal((await history.list({ company: 'Agency 110' })).events.length, 1);
  assert.equal(
    (await history.list({ site: 'ADMIN', state: 'Delivered' })).events[0].action,
    'Unavailable',
  );
  const other = archive(opt('MY'));
  try {
    assert.equal((await other.run({ op: 'list', query: {} })).events.length, 0);
  } finally {
    await other.close();
  }
  const keys = { MY: 'm', BD: 'b', ADMIN: 'a' };
  const service = createMail({ keys, inbox, provider: 'test', archive: history }, async () =>
    Response.json({ id: 'provider-test' }),
  );
  const invoke = (site, action, payload = {}) =>
    service.api.inject({
      method: 'POST',
      url: '/' + site + '/' + action,
      headers: { authorization: 'Bearer ' + keys[site] },
      payload,
    });
  const recorded = {
    kind: 'calendar',
    company: 'Test company',
    recipient: inbox,
    providerId: 'calendar1',
  };
  assert.equal(
    (await invoke('MY', 'record', { ...recorded, recipient: 'other@example.invalid' })).statusCode,
    403,
  );
  for (const k of ['calendar', 'customer', 'billing']) {
    const row = { ...recorded, kind: k, providerId: k + '1' };
    assert((await invoke('BD', 'record', row)).json().ok);
    assert((await invoke('BD', 'record', row)).json().ok);
  }
  assert.equal((await history.list({ company: 'Test company' })).events.length, 3);
  const interrupted = { ...rows[0], id: dispatchId(), company: 'INTERRUPTED' };
  await history.begin(interrupted, 'uncertain');
  const token = randomBytes(24).toString('hex');
  const r = await invoke('MY', 'invite', {
    recipient: inbox,
    login: 'demo-admin',
    token,
    requestId: 'req',
  });
  assert.equal(r.json().accepted, true);
  assert.equal((await invoke('MY', 'status')).statusCode, 403);
  const status = (await invoke('ADMIN', 'status', { limit: 25 })).json();
  assert(!JSON.stringify(status).includes(token));
  assert.equal(status.events[0].company, 'DEMO');
  await service.api.close();
  await stop();
  db = start();
  await history.startup();
  assert(
    await history.webhook(
      'late-provider',
      'Delivered',
      '2026-12-20T07:00:00.000Z',
      'recovery',
      undefined,
      interrupted.id,
    ),
  );
  assert.equal((await history.list({ company: 'INTERRUPTED' })).events[0].state, 'Delivered');
  for (const [provider, state] of [
    ['mail-0', 'Bounced'],
    ['mail-1', 'Failed'],
    ['provider-test', 'Delivered'],
  ]) {
    const args = [provider, state, '2026-12-20T07:00:00.000Z', 'callback-' + provider];
    assert(await history.webhook(...args));
    assert(await history.webhook(...args));
  }
  assert(await history.webhook('mail-0', 'Delivered', '2026-12-19T07:00:00.000Z', 'late-event'));
  assert.equal((await history.list({ state: 'Bounced' })).events[0].timeline.length, 4);
  assert.equal((await history.list({ state: 'Failed' })).events.length, 1);
  assert.equal((await history.list({ state: 'Delivered' })).events.length, 3);
  assert.equal((await history.list({ company: 'DEMO' })).events[0].action, 'Unavailable');
  let sends = 0;
  const blocked = createMail(
    {
      keys,
      inbox,
      provider: 'test',
      archive: {
        async begin() {
          throw Error('offline');
        },
      },
    },
    async () => {
      sends++;
      throw Error('unexpected send');
    },
  );
  await assert.rejects(blocked.deliver('MY', 'password_changed', 'dummy', null, 'lost'));
  assert.equal(sends, 0);
  await blocked.api.close();
  await db.MY.backup();
  const files = await readdir(configs.MY.backupDir);
  const bytes = await readFile(configs.MY.backupDir + '/' + files[0]);
  assert(!bytes.includes(inbox));
  const recovered = unpack(bytes, configs.MY.backupKey);
  assert(recovered.includes('provider-test'));
  assert(!recovered.includes(token));
  bytes[44] ^= 1;
  assert.throws(() => unpack(bytes, configs.MY.backupKey));
  process.stdout.write(
    'PostgreSQL passed: 127 messages, MY/BD/ADMIN, isolated scope, restart, cursor paging, search, dates, duplicate prevention, delayed callbacks, encrypted backup and tamper check.\n',
  );
} finally {
  await stop();
}
