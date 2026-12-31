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
const exit = new Promise((resolve) => p.once('close', resolve));
const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
const next = async () => {
  const x = await lines.next();
  assert(!x.done, 'No PostgreSQL response');
  return x.value;
};
const send = (s) => p.stdin.write(s + '\n');
const sql = (name) => readFileSync(new URL('./' + name, import.meta.url), 'utf8');
const [setup, rest] = sql('company-owner.sql').split('\\ir approval-centre.psql');
const section = sql('approval-centre.psql');
const box = await captureMailbox();
try {
  send(
    setup +
      section.slice(0, section.indexOf("SET LOCAL app.current_actor_id=''")) +
      "SELECT json_build_object('company',:'c','tenant',:'t','sender',:'actor','subject',:'sub')::text;\nSET LOCAL app.current_actor_id='';\nSET LOCAL SESSION AUTHORIZATION erp_mail_box;",
  );
  const scope = JSON.parse(await next());
  let receipt;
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
        const op = values[4];
        assert(['claim', 'finish'].includes(op));
        if (op === 'finish')
          assert.deepEqual(JSON.parse(values[5]), {
            id: receipt.id,
            lease: receipt.lease,
            outcome: 'captured',
          });
        send(
          "SET LOCAL app.current_actor_id=''; SELECT integration.local_approval_delivery(:'t',:'c',:'actor',:'sub','" +
            op +
            "'," +
            (op === 'claim'
              ? "'{}'"
              : "jsonb_build_object('id',:'claim'::jsonb->>'id','lease',:'claim'::jsonb->>'lease','outcome','captured')") +
            ') AS ' +
            (op === 'claim' ? "claim \\gset\nSELECT :'claim';" : 'ack;'),
        );
        const value = JSON.parse(await next());
        if (op === 'claim') {
          receipt = value;
          assert.match(receipt.recipient, /@example\.(invalid|test)$/);
        }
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
  let delivered = false;
  const transport = {
    send: async (letter) => {
      assert.equal(letter.to[0], receipt.recipient);
      const captured = await box.send(letter);
      assert.equal(typeof captured, 'object');
      assert.match(captured.raw.toString('ascii'), /Subject: /);
      return captured;
    },
  };
  assert.equal(await deliverApproval(store, transport, { ...state, items: [] }, () => {}), false);
  assert(
    await deliverApproval(store, transport, state, async (message) => {
      const link = new URL(message.body.split('\n').find((l) => l.startsWith('http')));
      assert.equal(
        link.origin,
        portal === 'MY' ? 'https://127.0.0.1:4866' : 'http://127.0.0.1:4868',
      );
      assert.equal(
        link.pathname,
        '/workspace/' + scope.tenant + '/' + scope.company + '/approvals/' + receipt.requestId,
      );
      assert.equal(link.hash, '#email');
      assert(!link.search && message.bytes > 100);
      delivered = true;
    }),
  );
  assert(delivered);
  send(section.slice(section.indexOf('RESET SESSION AUTHORIZATION;')) + rest);
  p.stdin.end();
  assert.equal(await exit, 0);
  process.stdout.write(
    portal +
      ' approval request, local SMTP, authenticated link target, ledger and archive passed\n',
  );
} finally {
  p.stdin.end();
  box.close();
}
