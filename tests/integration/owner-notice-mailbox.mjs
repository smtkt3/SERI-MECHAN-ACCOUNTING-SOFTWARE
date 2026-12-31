// Isolated PostgreSQL + loopback SMTP only. An error closes stdin and rolls back.
import { strict as assert } from 'node:assert';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { deliverApproval } from '../../apps/worker/mail/approval.mts';
import { captureMailbox } from '../../apps/worker/mail/transport.mts';
const [portal, container, expected] = process.argv.slice(2);
assert(['MY', 'BD'].includes(portal));
assert(/^seri-centre-qa-(my|bd)-[a-z0-9]+$/.test(container));
assert.equal(
  execFileSync('docker', ['inspect', '-f', '{{.Id}} {{.HostConfig.NetworkMode}}', container], {
    encoding: 'utf8',
  }).trim(),
  expected + ' none',
);
const db = portal === 'MY' ? 'erp_phase07_browser' : 'seri_bd_development';
const p = spawn(
  'docker',
  ['exec', '-i', container, 'psql', '-XqAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-d', db],
  { windowsHide: true },
);
p.stderr.on('data', (data) => {
  for (const line of data.toString().split('\n'))
    if (/^(ERROR|HINT|CONTEXT):/.test(line)) process.stderr.write(line.slice(0, 130) + '\n');
});
const exit = new Promise((resolve) => p.once('close', resolve));
const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
const next = async () => {
  const x = await lines.next();
  assert(!x.done, 'No PostgreSQL response');
  return x.value;
};
const send = (s) => p.stdin.write(s + '\n');
const sql = (name) => readFileSync(new URL('./' + name, import.meta.url), 'utf8');

const box = await captureMailbox();
const fixture = sql('owner-off-postings.sql')
  .replace(
    '\\ir staff-off-setup.psql',
    '\\ir staff-off-setup.psql\n\\ir owner-notice-settings.psql',
  )
  .replace(/^\\ir ([\w.-]+)\s*$/gm, (_, file) => sql(file) + '\n')
  .replace(/ROLLBACK;\s*$/, '');
assert(!fixture.includes('\\ir '));
const read = async () => {
  for (;;) {
    const row = await next();
    if (row.startsWith('RESULT|')) return JSON.parse(row.slice(7));
  }
};
const command = async (stmt) => {
  send(stmt + '\n');
  return read();
};
try {
  const scope = await command(String.raw`
\set paid 800
\set recipient original
\set check_staff_off 1
\set check_section_access 1
\set check_owner_notices 1
${fixture}
SELECT 'RESULT|'||json_build_object('company',:'c','tenant',:'t','sender',:'company_owner','subject',:'company_sub')::text;
RESET ROLE;
SET LOCAL app.current_actor_id='';
SET LOCAL SESSION AUTHORIZATION erp_mail_box;
`);
  const store = {
    cfg: { portal },
    client: {
      query: async (sql, values) => {
        assert.deepEqual(values.slice(0, 4), [
          scope.tenant,
          scope.company,
          scope.sender,
          scope.subject,
        ]);
        if (sql.includes('local_approval_delivery')) return { rows: [{ value: null }] };
        assert(sql.includes('local_posting_delivery'));
        const op = values[4];
        assert(['claim', 'finish'].includes(op));
        const value = await command(
          "SET LOCAL app.current_actor_id=''; SELECT 'RESULT|'||COALESCE(integration.local_posting_delivery(:'t',:'c',:'company_owner',:'company_sub','" +
            op +
            "',convert_from(decode('" +
            Buffer.from(values[5]).toString('base64') +
            "','base64'),'UTF8')::jsonb)::text,'null');",
        );
        if (value?.recipient) assert.match(value.recipient, /@[a-z0-9.-]+\.(invalid|test|local)$/i);
        return { rows: [{ value }] };
      },
    },
  };
  const account = {
    id: scope.sender,
    owner: scope.sender,
    shared: true,
    preferred: true,
    department: 'Accounts',
    provider: 'smtp',
    name: 'Quality',
    address: 'accounts@example.test',
    health: 'Test passed',
  };
  const state = {
    ...scope,
    accounts: [account],
    items: [
      {
        account: account.id,
        owner: account.owner,
        accountTest: true,
        status: 'Delivered',
        identity: scope,
      },
    ],
  };

  const delivered = [];
  const transport = {
    send: async (letter) => {
      assert.equal(letter.to.length, 1);
      assert.match(letter.to[0], /@[a-z0-9.-]+\.(invalid|test|local)$/i);
      assert.equal(letter.bcc.length + letter.cc.length, 0);
      const captured = await box.send(letter);
      assert.equal(typeof captured, 'object');
      assert.match(captured.raw.toString('ascii'), /Subject: /);
      return captured;
    },
  };
  const deliver = (smtp = transport, profile = state) =>
    deliverApproval(store, smtp, profile, async (message) => {
      assert(!delivered.some((m) => m.id === message.id));
      delivered.push(message);
      const link = new URL(message.body.split('\n').find((l) => l.startsWith('http')));
      assert.equal(
        link.origin,
        portal === 'MY' ? 'https://127.0.0.1:4866' : 'http://127.0.0.1:4868',
      );
      assert(!link.search && message.bytes > 100);
      assert(link.pathname.startsWith('/workspace/' + scope.tenant + '/' + scope.company + '/'));
      assert.match(message.body, /No approval needed/);
      assert.doesNotMatch(message.body, /passenger|account number|phone|password/i);
    });
  assert.equal(await deliver(transport, { ...state, items: [] }), false);
  assert.equal(await deliver(), true);
  assert.match(delivered[0].body, /Ticket sales \(1\)/);
  assert.match(delivered[0].body, /\/posted\//);
  assert.equal(await deliver({ send: async () => 'failed' }), true);
  assert.equal(await deliver(), false);
  const pending = await command(
    "RESET SESSION AUTHORIZATION; SET LOCAL app.current_actor_id=:'company_owner';SET LOCAL ROLE erp_app_runtime;SELECT 'RESULT|'||finance.approval_archive(:'company_sub',null,null,false,'notifications')::text;",
  );
  assert.equal(pending.items.length, 4);
  assert.equal(pending.items.filter((x) => x.state === 'waiting').length, 2);
  assert.equal(pending.items.filter((x) => x.state === 'failed').length, 1);
  assert.equal(pending.items.find((x) => x.kind === 'payment').state, 'failed');
  // Move due times only on the network-disabled disposable database.
  send(
    "RESET ROLE;UPDATE integration.owner_posting_notifications SET due_at=clock_timestamp()-interval '1 minute' WHERE owner_id=:'company_owner' AND email='daily';SET LOCAL app.current_actor_id='';SET LOCAL SESSION AUTHORIZATION erp_mail_box;",
  );
  assert.equal(await deliver(), true);
  assert.equal(await deliver(), false);
  assert.equal(delivered.length, 2);
  assert.match(delivered[1].body, /Daily posting summary/);
  assert.match(delivered[1].body, /Ticket refunds \(1\)/);
  assert.match(delivered[1].body, /Supplier payment corrections \(1\)/);
  assert.match(delivered[1].body, /notifications#history/);
  const result = await command(
    "RESET SESSION AUTHORIZATION;SET LOCAL app.current_actor_id=:'company_owner';SET LOCAL ROLE erp_app_runtime;SELECT 'RESULT|'||finance.approval_archive(:'company_sub',null,null,false,'notifications')::text;",
  );
  assert.equal(result.items.filter((x) => x.state === 'captured').length, 3);
  const first = result.items[0].journalId;
  assert.match(first, /^[0-9a-f-]{36}$/);
  const mark =
    "SELECT finance.approval_settings(:'company_sub','aal2',jsonb_build_object('action','notification_read','journalId','" +
    first +
    "')) AS ack \\gset\n";
  const unread = await command(
    mark +
      mark +
      "SELECT 'RESULT|'||(finance.payment_approval_inbox(:'company_sub',null)->'alertCount')::text;",
  );
  assert.equal(unread, 3);
  const readHistory = await command(
    "SELECT 'RESULT|'||finance.approval_archive(:'company_sub',null,null,false,'notifications')::text;",
  );
  assert.equal(readHistory.items.filter((x) => x.readAt).length, 1);
  send('RESET ROLE;ROLLBACK;');
  p.stdin.end();
  assert.equal(await exit, 0);
  process.stdout.write(
    portal +
      ' staff defaults, overrides, exact limits, inbox, instant and daily local SMTP, failed delivery, history, read status, duplicate protection and 14 ledger postings passed\n',
  );
} finally {
  p.stdin.end();
  box.close();
}
