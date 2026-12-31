import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { Store } from '../../apps/worker/mail/store.mts';
import { Engine } from '../../apps/worker/mail/engine.mts';
import { captureMailbox } from '../../apps/worker/mail/transport.mts';

// The projection is provided by a disposable PostgreSQL rollback test. Never
// persist rehearsal messages or sender settings in the desktop mail spool.
export async function mailbox(first, provider = 'smtp', rollbackSql) {
  let snapshot = first;
  const slots = new Map(),
    delivered = [];
  const box = await captureMailbox();
  const caller = { tenant: randomUUID(), company: randomUUID(), subject: randomUUID() };
  const store = {
    cfg: { portal: first.currency === 'BDT' ? 'BD' : 'MY' },
    access: async () => snapshot,
    parties: async () => [
      {
        id: first.data.document.customerId,
        name: 'Group organiser',
        kind: 'direct',
        due: '0',
        overdue: '0',
      },
    ],
    read: async (o, mode, _day, id) => {
      assert.equal(o.subject, caller.subject);
      assert.equal(mode, 'group-receipt');
      assert.equal(id, snapshot.data.document.id);
      return snapshot;
    },
    get: async (lane, key) => structuredClone(slots.get(lane + key)),
    bus: async (lane, key, data) => slots.set(lane + key, structuredClone(data)),
  };
  if (rollbackSql) {
    // Reuse the encrypted mail store and the real spool functions. The only
    // query channel is the browser harness's disconnected transaction.
    const secure = Object.assign(Object.create(Store.prototype), {
      cfg: { ...store.cfg, storage: randomBytes(32).toString('hex') },
      client: {
        query: async (_statement, [lane, id, envelope]) => {
          assert(['copy', 'company'].includes(lane));
          assert.match(id, /^[a-f0-9-]{36}$/);
          if (envelope) assert.match(envelope, /^[a-zA-Z0-9+/=]+$/);
          const v = await rollbackSql(
            "RESET ROLE; SET LOCAL SESSION AUTHORIZATION erp_mail_box; SELECT integration.mail_bus('" +
              lane +
              "','" +
              id +
              "'," +
              (envelope ? "'" + envelope + "'" : 'NULL') +
              '); RESET SESSION AUTHORIZATION; SET LOCAL ROLE erp_app_runtime;',
          );
          return { rows: [{ v }] };
        },
      },
    });
    store.read = () =>
      rollbackSql(
        "RESET ROLE; SET LOCAL SESSION AUTHORIZATION erp_mail_box; SELECT integration.mail_report(:'t',:'c',:'sub','group-receipt',:'sale',current_date,current_date); RESET SESSION AUTHORIZATION; SET LOCAL ROLE erp_app_runtime;",
      );
    store.bus = secure.bus.bind(secure);
    store.get = secure.get.bind(secure);
  }
  const engine = new Engine(store, {
    send: async (letter) => {
      const result = await box.send(letter);
      if (typeof result !== 'string') {
        const raw = result.raw.toString('utf8');
        assert(!/^Bcc:/im.test(raw));
        const parts = Array.from(
          raw.matchAll(/Content-Type: application\/pdf;[^]*?\r\n\r\n([A-Za-z\d+/=\r\n]+)\r\n--/gi),
          (m) => m[1].replace(/\s/g, ''),
        );
        assert.deepEqual(
          parts,
          letter.files.map((f) => f.content.toString('base64')),
        );
        delivered.push(parts);
      }
      return result;
    },
  });
  const run = (command) => engine.command({ ...caller, time: Date.now(), command });
  try {
    const result = await run({
      action: 'connect',
      sender: {
        provider,
        address: 'ticketing@example.test',
        name: 'Group test',
        signature: 'Ticketing',
        shared: false,
        department: 'Ticketing',
        preferred: true,
        allow: [],
        domain: 'example.test',
        host: 'mail.example.test',
        port: 465,
      },
    });
    const account = result.view.accounts[0].id;
    return {
      run,
      account,
      delivered,
      tick: () => engine.tick(caller.company),
      switchTo: (v) => {
        snapshot = v;
      },
      close: () => box.close(),
    };
  } catch (error) {
    box.close();
    throw error;
  }
}
