// Real HTTP, synthetic accounts and the existing ADR-043 disposable database.
// The fixture replaces global fetch for its mock identity provider. Capture only
// the loopback client before the mock is installed and never follow a redirect.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  TENANT_ID_HEADER,
  editionRehearsalOverviewSchema,
  subscriptionResultSchema,
} from '@erp/contracts';
import { withTenantTransaction } from '@erp/database';
import { it, expect, vi } from 'vitest';
import { startEditionApi, startEditionRehearsal } from '../integration/edition-rehearsal-fixture';

const localFetch = globalThis.fetch;
const log = (value: Record<string, unknown>) =>
  process.stdout.write('ADMIN ' + JSON.stringify(value) + '\n');
type Fixture = Awaited<ReturnType<typeof startEditionRehearsal>>;
const browse = (view: string) => ({
  action: 'browse',
  query: { view, page: 1, search: '', filter: 'All' },
});

// Run only after the HTTP sample so we never preheat the measured read path.
// Comparing an in-server interval with elapsed client time avoids counting
// docker exec startup and relay scheduling as query execution.
async function profile(fixture: Fixture, views: string[]) {
  const transport =
    process.platform === 'win32' && process.env.ERP_TEST_POSTGRES_TRANSPORT !== 'published'
      ? 'owned-exec-relay'
      : 'published';
  const at = performance.now();
  const db = await fixture.app.connect();
  const connectMs = Math.ceil(performance.now() - at);
  const pings: number[] = [];
  let jit;
  try {
    const settings = await db.query<{ enabled: string; available: boolean }>(
      "SELECT current_setting('jit') AS enabled, pg_jit_available() AS available",
    );
    jit = settings.rows[0];
    for (let i = 0; i < 10; i++) {
      const before = performance.now();
      await db.query('SELECT 1');
      pings.push(Math.ceil(performance.now() - before));
    }
  } finally {
    db.release();
  }
  const measurements = [];
  // Repeat the same warm overview in an ABBA sequence. No changes to the HTTP
  // runner, global DB settings, or transaction settings on any API connection.
  const scenarios = views.map((view) => ({ view, jitOff: false }));
  if (jit?.available && jit.enabled === 'on')
    scenarios.push(
      { view: 'overview', jitOff: true },
      { view: 'overview', jitOff: true },
      { view: 'overview', jitOff: false },
    );
  for (const { view, jitOff } of scenarios) {
    const cmd = browse(view);
    const digest = createHash('sha256').update(JSON.stringify(cmd)).digest('hex');
    const since = performance.now();
    const measured = await withTenantTransaction(fixture.app, fixture.operator, async (client) => {
      if (jitOff) await client.query('SET LOCAL jit=off');
      const params = [fixture.operatorSubject, 'aal2', randomUUID(), digest, cmd, null];
      const marker = await client.query<{ enabled: boolean }>(
        'SELECT platform.edition_rehearsal_enabled($1,$2) AS enabled',
        params.slice(0, 2),
      );
      expect(marker.rows[0]?.enabled).toBe(true);
      const start = performance.now();
      const result = await client.query<{ data: unknown; server_ms: number }>(
        `
     WITH origin AS MATERIALIZED (SELECT clock_timestamp() AS t),
          work AS MATERIALIZED (SELECT t, platform.subscription_console($1,$2,$3,$4,$5,$6) AS data FROM origin)
     SELECT data,ceil(extract(epoch FROM (clock_timestamp()-t))*1000)::int AS server_ms FROM work`,
        params,
      );
      const clientMs = Math.ceil(performance.now() - start);
      const row = result.rows[0];
      if (!row || !Number.isInteger(row.server_ms)) throw Error('No console timing');
      expect(editionRehearsalOverviewSchema.parse(row.data).businesses).toHaveLength(2);
      return { view, jitOff, serverMs: row.server_ms, clientMs };
    });
    measurements.push({ ...measured, transactionMs: Math.ceil(performance.now() - since) });
  }
  log({ transport, connectMs, warmSelectMs: pings, jit, measurements });
}

async function synchronize() {
  const nonce = process.env.SM_ADMIN_GATE;
  if (!nonce) return;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(nonce))
    throw Error('Use a random UUID as the local test barrier');
  const directory = join(tmpdir(), 'sm-admin-' + nonce);
  const ready = join(directory, 'ready');
  const start = join(directory, 'start');
  await mkdir(directory, { mode: 0o700 });
  try {
    await writeFile(ready, 'ready', { flag: 'wx', mode: 0o600 });
    log({ ready: true });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      const text = await readFile(start, 'utf8').catch((e: unknown) => {
        if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
        return '';
      });
      if (text.trim()) {
        const at = Number(text.trim());
        if (!Number.isSafeInteger(at) || at < Date.now() || at > deadline)
          throw Error('Invalid local launch time');
        await delay(Math.max(0, at - Date.now()));
        return;
      }
      await delay(100);
    }
    throw Error('Admin test did not receive the local start signal.');
  } finally {
    for (const f of [ready, start])
      await unlink(f).catch((e: unknown) => {
        if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
      });
    await rmdir(directory);
  }
}
it('serves simultaneous Super Admin reads over isolated HTTP for MY and BD without changing subscriptions', async () => {
  const fixture = await startEditionRehearsal();
  try {
    const subjects = new Map<string, string>();
    const { api, token } = await startEditionApi(fixture, (payload) => {
      if (
        !payload ||
        typeof payload !== 'object' ||
        !('email' in payload) ||
        !('type' in payload) ||
        payload.type !== 'invite' ||
        typeof payload.email !== 'string' ||
        !/^scale-(my|bd)-admin@subscriber\.serimechan\.localhost$/.test(payload.email)
      )
        throw Error('Unexpected invitation');
      const subject = randomUUID();
      subjects.set(payload.email, subject);
      return Response.json({ id: subject, email: payload.email, hashed_token: randomUUID() });
    });
    try {
      await api.listen(0, '127.0.0.1');
      const addr = api.getHttpServer().address();
      if (
        !addr ||
        typeof addr === 'string' ||
        addr.address !== '127.0.0.1' ||
        addr.port < 1024 ||
        [4866, 4867, 4868].includes(addr.port)
      )
        throw Error('Admin rehearsal did not bind its private loopback server.');
      const url = 'http://127.0.0.1:' + String(addr.port) + '/api/v1/subscriptions';
      const access = await token(fixture.operatorSubject, 'aal2');
      const call = (command?: object, jwt = access, tenant: string = fixture.operator.tenantId) =>
        localFetch(url, {
          redirect: 'error',
          method: command ? 'POST' : 'GET',
          headers: {
            authorization: 'Bearer ' + jwt,
            [TENANT_ID_HEADER]: tenant,
            ...(command ? { 'content-type': 'application/json' } : {}),
          },
          ...(command ? { body: JSON.stringify({ requestId: randomUUID(), command }) } : {}),
          signal: AbortSignal.timeout(20000),
        });
      // Emit only the operation and HTTP status on setup failures.
      // Never log request bodies or retry a create after an uncertain reply.
      const requireStatus = (step: string, response: { status: number }, expected: number) => {
        if (response.status !== expected) log({ adminStep: step, httpStatus: response.status });
        expect(response.status).toBe(expected);
      };
      const initial = await call();
      requireStatus('initial', initial, 200);
      const base = editionRehearsalOverviewSchema.parse(await initial.json());
      expect(base.delivery?.mode).toBe('local');
      expect(base.businesses).toHaveLength(0);
      const plan = await call({
        action: 'plan',
        version: 0,
        name: 'Test',
        monthly: '10.00',
        yearly: '100.00',
        seats: 3,
        branches: 2,
      });
      requireStatus('plan', plan, 200);
      await plan.arrayBuffer();
      for (const edition of ['MY', 'BD']) {
        const code = 'scale-' + edition.toLowerCase();
        const res = await call({
          action: 'create',
          edition,
          code,
          name: 'Synthetic ' + edition,
          owner: 'Owner',
          email: code + '@example.invalid',
          registration: '',
          address: '',
          phone: '',
          trial: false,
          start: edition === 'BD' ? base.dhakaToday : base.today,
          end: '2099-12-31',
          plan: 'Test',
          price: '10.00',
          cycle: 'Monthly',
          seats: 3,
          branches: 2,
        });
        requireStatus('create-' + edition, res, 200);
        const ack = subscriptionResultSchema.parse(await res.json());
        expect(ack.invitation?.status).toBe('local');
        const sub = subjects.get(code + '-admin@subscriber.serimechan.localhost');
        if (!ack.id || !sub) throw Error('Missing synthetic subscriber');
        const denied = await call(undefined, await token(sub, 'aal2'), ack.id);
        requireStatus('isolation-' + edition, denied, 403);
        await denied.arrayBuffer();
      }
      const denied = await call(undefined, await token(fixture.operatorSubject, 'aal1'));
      requireStatus('assurance', denied, 403);
      await denied.arrayBuffer();
      const inspect = async () => {
        const res = await call();
        requireStatus('inspect', res, 200);
        const businesses = editionRehearsalOverviewSchema.parse(await res.json()).businesses;
        expect(businesses.map((row) => row.edition).sort()).toEqual(['BD', 'MY']);
        return businesses
          .map((row) => [
            row.id,
            row.edition,
            row.version,
            row.status,
            row.price,
            row.seats,
            row.branches,
          ])
          .sort();
      };
      const before = await inspect();
      const views = ['usage', 'directory', 'subscriptions', 'overview'];
      const elapsed: number[] = [];
      const samples: Record<string, number[]> = {};
      let successes = 0;
      const statuses: Record<string, number> = {};
      await synchronize();
      const start = Date.now();
      for (let wave = 0; wave < 10; wave++) {
        await Promise.all(
          views.map(async (view) => {
            const time = performance.now();
            let status = 'transport';
            try {
              const res = await call(browse(view));
              status = String(res.status);
              const body = await res.json();
              if (res.status !== 200) return;
              status = 'invalid';
              const overview = editionRehearsalOverviewSchema.parse(body);
              if (
                overview.delivery?.mode !== 'local' ||
                overview.businesses
                  .map((x) => x.edition)
                  .sort()
                  .join(',') !== 'BD,MY'
              )
                return;
              successes++;
              status = '200';
            } catch {
              /* Record the failed request without logging any token or response body. */
            } finally {
              statuses[status] = (statuses[status] ?? 0) + 1;
              const ms = Math.ceil(performance.now() - time);
              elapsed.push(ms);
              (samples[view] ??= []).push(ms);
            }
          }),
        );
      }
      const finished = Date.now();
      elapsed.sort((a, b) => a - b);
      const p95Ms = elapsed[Math.ceil(0.95 * elapsed.length) - 1];
      if (p95Ms === undefined) throw Error('No timed requests');
      const firstWaveMs = Object.fromEntries(
        Object.entries(samples).map(([view, [first]]) => [view, first]),
      );
      const steady = Object.values(samples)
        .flatMap((row) => row.slice(1))
        .sort((a, b) => a - b);
      const subsequentP95Ms = steady[Math.ceil(0.95 * steady.length) - 1];
      const viewsP95Ms = Object.fromEntries(
        Object.entries(samples).map(([view, timings]) => {
          timings.sort((a, b) => a - b);
          return [view, timings[Math.ceil(0.95 * timings.length) - 1]];
        }),
      );
      log({
        start,
        finished,
        operators: 1,
        concurrency: views.length,
        requests: elapsed.length,
        successes,
        statuses,
        p95Ms,
        viewsP95Ms,
        firstWaveMs,
        subsequentP95Ms,
        denials: 3,
      });
      // Record the immutable subscription comparison before any optional timing analysis.
      expect(await inspect()).toEqual(before);
      expect(subjects.size).toBe(2);
      log({ unchanged: true });
      await profile(fixture, views);
      expect(successes).toBe(40);
      expect(p95Ms).toBeLessThanOrEqual(300);
    } finally {
      await api.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fixture.close();
    log({ removed: true });
  }
});
