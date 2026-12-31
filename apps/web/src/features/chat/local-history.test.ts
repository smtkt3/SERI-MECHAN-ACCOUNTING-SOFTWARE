import { it, vi, expect } from 'vitest';
import { Client } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { verifiedHistory, historyOperation } from '../../shared/server/seri-history';
vi.mock('server-only', () => ({}));
const sid = randomUUID();
const grant = {
  permissions: ['travel.reporting.read'],
  roles: ['staff'],
  activeScope: {
    tenantId: randomUUID(),
    companyId: randomUUID(),
    branchId: null,
    scopeLevel: 'company',
  },
};
it('35 verifies user, effective grant, selected branch and company', () => {
  const original = verifiedHistory(sid, grant);
  for (const g of [
    { ...grant, roles: ['owner'] },
    { ...grant, activeScope: { ...grant.activeScope, companyId: randomUUID() } },
    { ...grant, branchView: { id: randomUUID(), companyWide: false, choices: [] } },
  ])
    expect(verifiedHistory(sid, g)).not.toBe(original);
  expect(verifiedHistory(randomUUID(), grant)).not.toBe(original);
  expect(() => verifiedHistory(sid, { ...grant, permissions: [] })).toThrow();
  expect(() =>
    verifiedHistory(sid, { ...grant, activeScope: { ...grant.activeScope, scopeLevel: 'branch' } }),
  ).toThrow();
});
const port = process.env.SERI_DISPOSABLE_HISTORY;
it.skipIf(!port)(
  '35 runs real PostgreSQL, RLS, same-ID separation, CAS, erasure and restore',
  async () => {
    if (!port || !/^\d{4,5}$/.test(port)) throw Error();
    const connect = async (user: string, database = 'seri_history_test') => {
      const c = new Client({
        host: '127.0.0.1',
        user,
        database,
        port: parseInt(port, 10),
        ssl: false,
        connectionTimeoutMillis: 2500,
        statement_timeout: 5000,
        query_timeout: 6000,
      });
      c.on('error', () => undefined);
      await c.connect();
      expect(
        (await c.query<{ marker: string }>('show cluster_name')).rows[0]?.marker ??
          (await c.query("select current_setting('cluster_name') as name")).rows[0]?.name,
      ).toBe('seri_history_disposable');
      return c;
    };
    const root = await connect('postgres');
    const id = randomUUID(),
      key = randomBytes(32).toString('hex');
    const clients: Client[] = [root];
    try {
      for (const portal of ['BD', 'MY', 'ADMIN'] as const) {
        const c = await connect('erp_history_' + portal.toLowerCase());
        clients.push(c);
        const send = (args: readonly unknown[]) =>
          c
            .query<{ v: unknown }>('select business.local_history($1,$2,$3,$4,$5,$6) v', [...args])
            .then((r) => r.rows[0]?.v);
        const go = (raw: unknown, identity: string = sid, secret = key) =>
          historyOperation(portal, identity, secret, raw, send);
        const cmd = {
          op: 'append',
          id,
          revision: 0,
          turn: {
            question: 'Synthetic offline sales question',
            answer: 'Sample deliberately private',
          },
        };
        expect(await go({ op: 'list' })).toMatchObject({ chats: [] });
        expect(await go(cmd)).toMatchObject({ status: 'ok' });
        expect(await go(cmd)).toEqual({ status: 'conflict' });
        expect(await go({ op: 'list' }, 'different')).toMatchObject({ chats: [] });
        expect(await go({ op: 'list' }, sid, randomBytes(32).toString('hex'))).toMatchObject({
          chats: [],
        });
        await expect(c.query('select payload from business.seri_history')).rejects.toMatchObject({
          code: '42501',
        });
        const rows = await root.query<{ namespace: string; payload: string }>(
          'select namespace,payload from business.seri_history where portal=$1',
          [portal],
        );
        const row = rows.rows[0];
        if (!row) throw Error();
        expect(row.payload).not.toContain('Sample');
        const other = await connect('erp_history_' + (portal === 'MY' ? 'admin' : 'my'));
        clients.push(other);
        expect(
          (
            await other.query(
              "select business.local_history($1,'list',null,null,null,null) as items",
              [row.namespace],
            )
          ).rows[0]?.items,
        ).toEqual([]);
        await root.query('update business.seri_history set payload=$1 where portal=$2', [
          row.payload.slice(0, -8) + 'aaaaaaaa',
          portal,
        ]);
        await expect(go({ op: 'list' })).rejects.toThrow();
        await root.query('update business.seri_history set payload=$1 where portal=$2', [
          row.payload,
          portal,
        ]);
        expect(await go({ op: 'list' })).toMatchObject({ chats: [{ turns: [cmd.turn] }] });
        const races = await Promise.all([go({ ...cmd, revision: 1 }), go({ ...cmd, revision: 1 })]);
        expect(races.map((v) => v.status).sort()).toEqual(['conflict', 'ok']);
        expect(await go({ op: 'rename', title: 'SAVED', id, revision: 2 })).toMatchObject({
          chats: [{ title: 'SAVED' }],
        });
        expect(await go({ op: 'archive', id, revision: 3 })).toMatchObject({
          chats: [{ archived: true }],
        });
        expect(await go({ op: 'delete', id, revision: 4 })).toMatchObject({ status: 'ok' });
        expect(await go(cmd)).toEqual({ status: 'conflict' });
        expect(await go({ op: 'list' })).toMatchObject({ chats: [] });
        expect(
          await go({
            ...cmd,
            id: randomUUID(),
            turn: { question: 'password: 11112222', answer: 'test' },
          }),
        ).toEqual({ status: 'private' });
        const preference = {
          op: 'shortcut',
          change: { revision: 0, name: portal === 'ADMIN' ? 'Unpaid' : 'Tickets today' },
        };
        expect(await go(preference)).toMatchObject({ status: 'shortcut', revision: 1 });
        expect(await go(preference)).toEqual({ status: 'conflict' });
        expect(await go({ op: 'shortcut' })).toMatchObject({ name: preference.change.name });
        expect(await go({ op: 'shortcut' }, 'another')).toMatchObject({ name: '' });
        expect(await go({ op: 'list' })).toMatchObject({ chats: [] });
        expect(await go({ ...cmd, id: randomUUID() })).toMatchObject({ status: 'ok' });
        for (let i = 0; i < 17; i++)
          expect(await go({ ...cmd, id: randomUUID() })).toMatchObject({ status: 'ok' });
        const first = await go({ op: 'list' });
        if (first.status !== 'ok' || !first.next) throw Error('Expected another page');
        expect(first.chats).toHaveLength(16);
        const second = await go({ op: 'list', after: first.next });
        if (second.status !== 'ok' || second.next) throw Error('Expected last page');
        expect(second.chats).toHaveLength(2);
        expect(new Set([...first.chats, ...second.chats].map((c) => c.id)).size).toBe(18);
        expect(await go({ op: 'list', after: first.next }, 'other-user')).toMatchObject({
          chats: [],
        });
        const target = second.chats[0];
        if (!target) throw Error('Missing chat');
        expect(await go({ op: 'pin', id: target.id, revision: 1 })).toMatchObject({
          chats: [{ pinned: true }],
        });
        expect(await go({ op: 'pin', id: target.id, revision: 1 }, 'other-user')).toMatchObject({
          status: 'conflict',
        });
        expect(await go({ op: 'pin', id: target.id, revision: 2 })).toMatchObject({
          chats: [{ pinned: false }],
        });
      }
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  },
  30000,
);
