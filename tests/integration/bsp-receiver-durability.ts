import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'vitest';
import type { BspFeed, BspOverview } from '@erp/contracts';

type Request = (
  path: string,
  method?: string,
  body?: object,
) => Promise<{ status: number; data: unknown }>;
type SQL = (statement: string) => string;
interface Input {
  sql: SQL;
  feed: BspFeed;
  original: Buffer;
  server: { fault(mode: string): void; put(name: string, data: Buffer): void };
  get: () => Promise<BspOverview>;
  admin: Request;
  worker: Request;
  retry: () => Promise<unknown>;
  witness: () => string;
}
const table = 'integration.bsp_receiver_states';
const base = 'integrations/bsp';
function start() {
  const p = spawn(process.execPath, [resolve('tests/browser/bsp-receiver-process.mjs')], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
    env: process.env,
  });
  let diagnostic = '';
  p.stderr?.on('data', (chunk: Buffer) => {
    diagnostic += chunk.toString().slice(0, 300);
  });
  const finished = new Promise<void>((done, fail) => {
    p.once('error', fail);
    p.once('exit', (code, signal) => {
      if (code === 0 || signal === 'SIGKILL') done();
      else
        fail(
          Error(
            'Owned receiver ended unexpectedly: ' + String(code) + ' ' + diagnostic.slice(-300),
          ),
        );
    });
  });
  return { p, finished };
}

export async function runReceiverProcess() {
  await start().finished;
}

export async function verifyBspReceiver({
  sql,
  feed,
  original,
  server,
  get,
  worker,
  retry,
  admin,
  witness,
}: Input) {
  const before = witness();
  const events = (status: string) =>
    Number(
      sql(
        "SELECT count(*) FROM integration.bsp_attempts WHERE channel='sftp' AND status='" +
          status +
          "'",
      ),
    );
  const read = () =>
    JSON.parse(
      sql(
        'SELECT row_to_json(s) FROM (SELECT failure_count, pause_reason, retry_id, lease_id, lease_until::text AS expiry FROM ' +
          table +
          ') s',
      ),
    ) as {
      failure_count: number;
      pause_reason: string | null;
      retry_id: string | null;
      lease_id: string | null;
      expiry: string | null;
    };
  const cycle = async () => {
    await start().finished;
  };
  let live: ChildProcess | undefined;
  const stale = async (leaseId: string, version = 1) => {
    const fence = { leaseId, version };
    for (const [path, data] of [
      ['renew', fence],
      ['end-poll', { ...fence, cursor: '', healthy: true }],
      ['attempt', { ...fence, outcome: 'connected' }],
      [
        'delivery',
        {
          ...fence,
          marker: null,
          modified: 1,
          bytes: original.toString('base64'),
          name: 'stale.bsp',
        },
      ],
    ] as const)
      expect((await worker(base + '/worker/' + path, 'POST', data)).status).toBe(409);
  };
  try {
    server.put('statement.bsp', original);
    server.fault('persistent-read-disconnect');
    const delays: number[] = [];
    for (let n = 1; n <= 3; n++) {
      await cycle();
      expect(events('interrupted')).toBe(n);
      const state = read();
      expect(state).toMatchObject({
        failure_count: n,
        pause_reason: n === 3 ? 'retry-required' : null,
        lease_id: null,
      });
      if (n < 3) {
        const seconds = Number(
          sql(
            "SELECT extract(epoch FROM s.next_poll_at - (SELECT max(at) FROM integration.bsp_attempts WHERE status='interrupted')) FROM " +
              table +
              ' s',
          ),
        );
        const expected = 2 ** n * feed.pollSeconds;
        expect(seconds).toBeGreaterThan(expected - 2);
        expect(seconds).toBeLessThan(expected + 2);
        delays.push(seconds);
        // A real replacement process must respect the future database timestamp.
        await cycle();
        expect(events('connected')).toBe(n);
        // Only after measuring and asserting the real deadline, advance this disposable fixture.
        sql('UPDATE ' + table + " SET next_poll_at = clock_timestamp() - interval '1 millisecond'");
      }
    }
    expect(events('retry-required')).toBe(1);
    server.fault('normal');
    await cycle();
    expect(events('connected')).toBe(3);
    expect((await get()).receiver?.pauseReason).toBe('retry-required');
    expect((await worker(base + '/retry', 'POST', {})).status).toBe(403);
    const receipt = (await retry()) as { id: string };
    expect(read().retry_id).toBe(receipt.id);
    server.fault('slow-read');
    const held = start();
    live = held.p;
    let first: ReturnType<typeof read> | undefined;
    for (let i = 0; i < 60 && !first; i++) {
      if (events('connected') === 4) first = read();
      else await delay(150);
    }
    if (!first?.lease_id || !first.expiry) throw Error('Owned transfer never acquired its lease');
    await cycle();
    expect(events('connected')).toBe(4);
    let renewed = false;
    for (let i = 0; i < 40 && !renewed; i++) {
      await delay(300);
      renewed = (read().expiry ?? '') > first.expiry;
    }
    expect(renewed).toBe(true);
    const killedAt = Date.now();
    held.p.kill('SIGKILL');
    await held.finished;
    live = undefined;
    server.fault('normal');
    await cycle();
    expect(events('connected')).toBe(4);
    const remaining = Number(
      sql('SELECT ceil(extract(epoch FROM lease_until - clock_timestamp()) * 1000) FROM ' + table),
    );
    expect(remaining).toBeGreaterThan(0);
    await delay(remaining + 30);
    await stale(first.lease_id);
    await cycle();
    const takeoverMs = Date.now() - killedAt;
    expect((await get()).revisions.filter((r) => r.document === 'STMT-001')).toHaveLength(1);
    await retry();
    await cycle();
    expect(events('parsed')).toBe(1);
    expect((await get()).revisions.filter((r) => r.document === 'STMT-001')).toHaveLength(1);
    const oldAttempts = sql(
      "SELECT count(*) FROM integration.bsp_attempts WHERE name='statement.bsp' AND digest IS NOT NULL",
    );
    expect(oldAttempts).toBe('1');
    await retry();
    const previous = (await worker(base + '/worker/claim', 'POST', {})).data as { leaseId: string };
    expect(previous.leaseId).toBeTruthy();
    expect(
      (
        await admin(base + '/settings', 'PATCH', {
          version: 1,
          config: { ...feed, enabled: false },
        })
      ).status,
    ).toBe(200);
    await stale(previous.leaseId);
    await cycle();
    expect(events('connected')).toBe(6);
    expect((await admin(base + '/settings', 'PATCH', { version: 2, config: feed })).status).toBe(
      200,
    );
    server.put('a-invalid.bsp', Buffer.from('{}'));
    await cycle();
    const end = await get();
    expect(end.attempts.some((a) => a.status === 'invalid-layout')).toBe(true);
    expect(end.revisions.filter((r) => r.document === 'STMT-001')).toHaveLength(1);
    expect(end.receiver?.failures).toBe(0);
    expect(witness()).toBe(before);
    process.stdout.write(
      'BSP_DURABILITY ' +
        JSON.stringify({
          backoffSeconds: delays,
          pausedAcrossRestart: true,
          retryPersisted: true,
          competingConnectionBlocked: true,
          renewal: true,
          crashTakeoverMs: takeoverMs,
          staleCommandsRejected: 8,
          revisionCount: end.revisions.length,
          configVersion: end.version,
          financialWitness: JSON.parse(before),
        }) +
        '\n',
    );
  } finally {
    live?.kill('SIGKILL');
  }
}
