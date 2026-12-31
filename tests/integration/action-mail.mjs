// Run with a rollback-only Action Centre fixture piped from the isolated DB.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { captureMailbox } from '../../apps/worker/mail/transport.mts';
import { deliverActionBrief } from '../../apps/worker/mail/action-digest.mts';
import {
  exceptionPageSchema,
  exceptionDetailSchema,
} from '../../packages/contracts/dist/operations-exceptions.js';
const portal = process.argv[2];
assert.ok(['MY', 'BD'].includes(portal));
let buf = '';
for await (const chunk of process.stdin) buf += chunk;
const { job, page, detail } = JSON.parse(buf.replace(/^\uFEFF/, ''));
assert.equal(exceptionPageSchema.parse(page).caseTotal, 25);
assert.equal(exceptionDetailSchema.parse(detail).activity.length, 3);
const account = {
  provider: 'smtp',
  address: 'briefing@example.test',
  owner: randomUUID(),
  name: 'Test mailbox',
};
const identity = { tenant: randomUUID(), company: randomUUID(), subject: 'test' };
const box = await captureMailbox();
try {
  for (const recipient of ['owner@example.test', 'delivery@fail.test']) {
    let claim = { ...job, id: randomUUID(), recipient };
    let outcome;
    let saved = 0;
    const store = {
      cfg: { portal },
      client: {
        query: async (_sql, args) => {
          if (args[4] === 'claim') {
            const value = claim;
            claim = null;
            return { rows: [{ value }] };
          }
          outcome = JSON.parse(args[5]).outcome;
          return { rows: [{ value: { updated: true } }] };
        },
      },
    };
    const remember = async (item) => {
      assert.equal(item.recipient, recipient);
      assert.ok(item.bytes > 0);
      assert.ok(item.body.includes('25 urgent'));
      assert.ok(item.body.includes('Some sources still need checking.'));
      assert.ok(item.body.includes(portal === 'BD' ? '127.0.0.1:4868' : '127.0.0.1:4866'));
      saved++;
    };
    assert.equal(await deliverActionBrief(store, box, account, identity, remember), true);
    assert.equal(await deliverActionBrief(store, box, account, identity, remember), false);
    assert.equal(outcome, recipient.includes('fail') ? 'failed' : 'captured');
    assert.equal(saved, recipient.includes('fail') ? 0 : 1);
  }
  process.stdout.write(portal + ' contract, capture, failure and replay checks passed\n');
} finally {
  box.close();
}
