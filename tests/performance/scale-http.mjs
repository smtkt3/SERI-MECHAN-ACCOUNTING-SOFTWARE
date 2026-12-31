import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { realpathSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Ties on a shared millisecond are treated as non-overlapping.
export function concurrency(windows) {
  const events = windows
    .filter(([, begin, end]) => end > begin)
    .flatMap(([, begin, end]) => [
      [begin, 1],
      [end, -1],
    ])
    .sort(([a, x], [b, y]) => a - b || x - y);
  let active = 0,
    peak = 0;
  for (const [, diff] of events) {
    active += diff;
    peak = Math.max(peak, active);
  }
  return { apiRequests: windows.length, peakInFlight: peak };
}

export async function runScale({
  editions,
  runId,
  docker,
  task,
  read,
  log,
  psql,
  both,
  delay,
  pilot,
}) {
  const profile = process.argv.includes('--profile') && process.argv.includes('--fresh');
  const desktop = process.argv.includes('--desktop');
  const tuned = process.argv.includes('--fresh') && process.argv.includes('--tuned');
  // Low-memory Docker Desktop only. Keep the signed users, simultaneous
  // dispatch, authorization checks, accounting and deadlines unchanged.
  const single = process.argv.includes('--single-api');
  if (single) assert.ok(desktop && !tuned && !pilot && process.argv.includes('--fresh'));
  const preparedConnections = process.argv.includes('--prepare-connections');
  if (preparedConnections) assert.ok(desktop && process.argv.includes('--fresh'));
  const replicas = pilot || single ? 1 : 2;
  const burst = process.argv.includes('--burst-pool');
  if (burst) assert.ok(single && desktop && !tuned && !pilot);
  const poolSize = burst || tuned ? 7 : single ? 6 : 4;
  log('QA', { poolSize, replicas, tuned, desktop, preparedConnections });
  const running = [];
  async function sampleReplica(c, replica) {
    const sample = await task([
      'exec',
      c.id,
      'wget',
      '-q',
      '-T',
      '5',
      '-O',
      '-',
      'http://127.0.0.1:' + (3110 + replica) + '/sample',
    ]).done.catch(() => null);
    return sample ? JSON.parse(sample) : null;
  }
  let stopping = false;
  const built = process.platform === 'linux';
  const apiImage = docker(
    'image',
    'inspect',
    '--format',
    '{{.Id}}',
    built ? 'sm-scale-api:rehearsal' : 'seri-qa-api:access-20261214',
  );
  const k6Image = docker('image', 'inspect', '--format', '{{.Id}}', 'grafana/k6:1.4.2');
  const dist = realpathSync(process.env.SM_SCALE_DIST || 'apps/api/dist');
  assert.ok(existsSync(resolve(dist, 'core/database/fair-admission.js')));
  const runtime = (c) => [
    '--network',
    'container:' + c.id,
    '--label',
    'sm.money-load=' + runId,
    '--no-healthcheck',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
  ];
  const paths = built
    ? []
    : ['contracts', 'database'].flatMap((pkg) => [
        '-v',
        realpathSync(
          pkg === 'database' && process.env.SM_SCALE_DATABASE
            ? process.env.SM_SCALE_DATABASE
            : 'packages/' + pkg + '/dist',
        ) +
          ':/app/node_modules/.pnpm/@erp+' +
          pkg +
          '@file++++repo+packages+' +
          pkg +
          '/node_modules/@erp/' +
          pkg +
          '/dist:ro',
      ]);
  async function start(c) {
    const secret = randomBytes(32).toString('hex');
    await psql(c, "ALTER ROLE erp_app_runtime PASSWORD '" + secret + "';");
    for (let r = 0; r < replicas; r++) {
      const port = 3100 + r;
      const name = 'sm-scale-' + c.ed.toLowerCase() + '-' + runId.slice(0, 8) + '-' + r;
      const server = task(
        [
          'run',
          '--rm',
          '-i',
          '--name',
          name,
          ...runtime(c),
          ...(c.cpu ? ['--cpuset-cpus=' + c.cpu.api] : []),
          ...(built
            ? []
            : [
                '-v',
                dist + ':/app/dist:ro',
                ...paths,
                '-v',
                realpathSync('packages/contracts/node_modules/libphonenumber-js') +
                  ':/app/node_modules/libphonenumber-js:ro',
              ]),
          '-v',
          realpathSync('tests/performance/scale-api.cjs') + ':/app/scale-api.cjs:ro',
          apiImage,
          'node',
          'scale-api.cjs',
        ],
        JSON.stringify({ firms: c.firms, currency: c.currency, secret, port, poolSize, profile }),
      );
      running.push({ name, server });
      let ended = false;
      server.done.then(
        () => {
          ended = true;
        },
        (e) => {
          ended = true;
          if (!stopping) log(c.ed, { startup: e.message.slice(0, 340) });
        },
      );
      const probe = task([
        'exec',
        c.id,
        'sh',
        '-ec',
        'for i in $(seq 1 280); do if wget -q -T 1 -O- http://127.0.0.1:' +
          (port + 10) +
          '/sample; then exit 0;fi; sleep 1; done; exit 1',
      ]).done;
      await Promise.race([probe, server.done]);
      assert.ok(!ended, 'Replica stopped early');
      log(c.ed, { replica: r, ready: true });
    }
  }
  async function stage(c, count, stage, at) {
    const source = read('scale-k6.js');
    const result = await task(
      [
        'run',
        '--rm',
        '-i',
        ...runtime(c),
        '-e',
        'GOMAXPROCS=2',
        '-e',
        'PREPARE_CONNECTIONS=' + (preparedConnections ? 'yes' : 'no'),
        '-e',
        'PRIME_HTTP=' + (desktop && (stage === 5 || stage === 7) ? 'yes' : 'no'),
        ...(c.cpu ? ['--cpuset-cpus=' + c.cpu.generator] : []),
        '-e',
        'N=' + count,
        '-e',
        'START=' + at,
        '-e',
        'STAGE=' + stage,
        '-e',
        'REPLICAS=' + replicas,
        k6Image,
        'run',
        '--quiet',
        '--no-usage-report',
        '--compatibility-mode=base',
        '-',
      ],
      source,
    ).done;
    const data = JSON.parse(result);
    log(c.ed, { stage, count, ...data });
    c.stages ??= [];
    c.stages.push({ stage, count, ...data });
  }
  try {
    await both(start);
    const mixed = !pilot && process.argv.includes('--mixed');
    const peakOnly = !pilot && process.argv.includes('--peak');
    const withAdmin = process.argv.includes('--with-admin');
    const stages = pilot
      ? profile
        ? [
            [1, 25],
            [2, 50],
            [3, 125],
          ]
        : [[1, 2]]
      : mixed || peakOnly
        ? [[1, 25], ...(peakOnly ? [[5, 500]] : []), ...(mixed ? [[7, 500]] : [])]
        : [
            [1, 25],
            [2, 50],
            [3, 125],
            [4, 250],
            [5, 500],
            [6, 500],
          ];
    let overlaps = true,
      adminPass = true;
    const adminTimes = new Map();
    for (const [id, count] of stages) {
      const peak = id === 5 || id === 7;
      let admin = null;
      if (withAdmin && peak) {
        // Preserve financial reconciliation even if the independent
        // control-plane fixture cannot start. The combined gate must fail.
        try {
          admin = await (await import('./scale-coordinator.mjs')).adminWave(id, log);
        } catch {
          log('ADMIN', { stage: id, ready: false });
          adminPass = false;
        }
      }
      let state;
      try {
        if (desktop && peak) {
          const wave = both((c) => stage(c, count, id, 0));
          const control = async (c, action, at) => {
            const args = at
              ? ['--header', 'Content-Type: text/plain', '--post-data', String(at)]
              : [];
            const response = await task([
              'exec',
              c.id,
              'wget',
              '-q',
              '-T',
              at ? '6' : '85',
              '-O',
              '-',
              ...args,
              'http://127.0.0.1:3120/' + action + '/' + id,
            ]).done;
            assert.equal(response.trim(), at ? 'scheduled' : 'ready');
          };
          try {
            await Promise.race([
              both((c) => control(c, 'ready')),
              wave.then(() => {
                throw Error('Generators finished before start');
              }),
            ]);
            const at = Date.now() + (preparedConnections ? 18000 : 12000);
            await both((c) => control(c, 'launch', at));
            await admin?.signal(at);
            log('QA', { stage: id, generatorsReady: 50 });
          } finally {
            await wave;
          }
        } else {
          const at = Date.now() + (count >= 250 ? 15000 : 10000);
          await admin?.signal(at);
          await both((c) => stage(c, count, id, at));
        }
      } finally {
        if (admin) state = await admin.result();
      }
      await both(async (c) => {
        const snapshot = await Promise.all(
          Array.from({ length: replicas }, (_, r) => sampleReplica(c, r)),
        );
        if (snapshot.some((s) => !s)) {
          log(c.ed, { stage: id, queues: null });
          overlaps = false;
          return;
        }
        const totals = snapshot.reduce(
          (t, s) => ({
            lookupRejected: t.lookupRejected + s.lookups.rejected,
            voucherRejected: t.voucherRejected + s.vouchers.rejected,
            connectionsOpened: t.connectionsOpened + s.opened,
          }),
          { lookupRejected: 0, voucherRejected: 0, connectionsOpened: 0 },
        );
        const queues = Object.fromEntries(
          Object.entries(totals).map(([k, n]) => [k, n - (c.previousSample?.[k] ?? 0)]),
        );
        if (profile) {
          for (const key of ['lookups', 'vouchers']) {
            const data = {};
            for (const k of ['started', 'waitMs', 'serviceMs']) {
              const sum = snapshot.reduce((n, s) => n + s.timings[key][k], 0);
              const field = key + '_' + k;
              data[k] = sum - (c.previousSample?.[field] ?? 0);
              totals[field] = sum;
            }
            queues[key] = data;
          }
        }
        c.previousSample = totals;
        log(c.ed, { stage: id, queues });
      });
      if ((tuned || desktop) && id === 1) {
        // Give the planner the actual cardinalities of newly populated ledger tables.
        await both((c) => psql(c, 'ANALYZE;'));
      }
      if (peak) {
        const groups = editions.map((c) => c.stages.at(-1));
        const first = Math.min(...groups.map((s) => s.firstStart));
        const last = Math.max(...groups.map((s) => s.lastStart));
        const end = Math.min(...groups.map((s) => s.firstEnd));
        const overlap = first > 0 && last - first <= 1000 && last < end;
        const a = state?.summary;
        if (a) adminTimes.set(id, a);
        const adminOverlap = admin ? !!a && a.start < end && a.finished > last : undefined;
        overlaps &&= overlap;
        if (admin)
          adminPass &&=
            state.code === 0 &&
            state.unchanged &&
            state.removed &&
            adminOverlap &&
            a.successes === 40 &&
            a.denials === 3 &&
            a.p95Ms <= 300;
        log('QA', {
          stage: id,
          dispatchWindowMs: last - first,
          overlap,
          adminOverlap,
          adminExit: state?.code,
          adminClean: state?.removed,
        });
      }
    }
    const captured = [];
    await both(async (c) => {
      for (let replica = 0; replica < replicas; replica++) {
        // A client timeout is not an instruction to cancel or retry a post.
        // Let the original queue drain before taking the final ledger snapshot.
        const until = Date.now() + 30000;
        let idle = false;
        do {
          const sample = await sampleReplica(c, replica);
          if (sample) {
            const { intervals, ...load } = sample;
            idle = [load.vouchers, load.lookups].every((q) => q.running === 0 && q.pending === 0);
            if (idle || Date.now() >= until) {
              captured.push(...intervals);
              log(c.ed, { replica, load, idle });
              break;
            }
          }
          await delay(500);
        } while (Date.now() < until);
        if (!idle) {
          log(c.ed, { replica, settled: false });
          overlaps = false;
        }
      }
      if (profile) {
        const time = await psql(
          c,
          `SELECT json_agg(t) FROM (SELECT schemaname||'.'||funcname AS operation,calls,round(total_time::numeric,1) AS total_ms,round(self_time::numeric,1) AS self_ms FROM pg_stat_user_functions WHERE calls>0 ORDER BY self_time DESC LIMIT 15) t`,
        );
        log(c.ed, { postgres: JSON.parse(time) });
        const scans = await psql(
          c,
          `SELECT json_agg(t) FROM (SELECT schemaname||'.'||relname AS rel, seq_scan,seq_tup_read,idx_scan,n_live_tup FROM pg_stat_user_tables WHERE seq_tup_read>500 ORDER BY seq_tup_read DESC LIMIT 10)t`,
        );
        log(c.ed, { sequential: JSON.parse(scans) });
      }
      const plan = c.stages
        .map(({ stage, count }) => '(' + stage + ',' + (stage === 7 ? 25 : count) + ',1)')
        .join(',');
      const [, , , , , before_journals, before_lines, before_auth, before_tickets] =
        c.before.split('|');
      const totals = JSON.parse(
        await psql(
          c,
          read('money-reconcile.sql')
            .replace('__PLAN__', plan)
            .replace(
              "a.tenant_id=:'tenant' AND a.company_id=:'company'",
              'EXISTS(SELECT FROM platform.company_memberships m WHERE m.tenant_id=a.tenant_id AND m.company_id=a.company_id AND m.user_id=e.actor)',
            )
            .replace(
              'count(DISTINCT journal_number)',
              'count(DISTINCT (company_id,journal_number)) FILTER (WHERE journal IS NOT NULL)',
            )
            .replace('a.journal_number,a.lines', 'a.company_id,a.journal_number,a.lines'),
          { currency: c.currency, before_journals, before_lines, before_auth, before_tickets },
        ),
      );
      log(c.ed, { reconciliation: { ...totals, absentOperations: undefined } });
      for (const wave of c.stages) {
        const outcome = totals.perStage.find((row) => row.stage === wave.stage);
        log(c.ed, {
          stage: wave.stage,
          confirmed: wave.success,
          ledger: outcome.reconciled,
          ledgerMinusConfirmed: outcome.reconciled - wave.success,
        });
      }
      c.totals = totals;
    });
    for (const [id, count] of stages) {
      if (id !== 5 && id !== 7) continue;
      const windows = captured.filter(
        ([stage, begin, end]) => stage === String(id) && begin && end,
      );
      const result = concurrency(windows);
      const a = adminTimes.get(id);
      const simultaneous =
        result.peakInFlight === count * editions.length &&
        windows.length === count * editions.length;
      const adminAtPeak =
        a &&
        simultaneous &&
        Math.max(...windows.map((w) => w[1])) < a.finished &&
        Math.min(...windows.map((w) => w[2])) > a.start;
      log('QA', { stage: id, ...result, simultaneous, adminAtPeak });
      overlaps &&= simultaneous;
      if (withAdmin) adminPass &&= adminAtPeak === true;
    }
    for (const c of editions) {
      const t = c.totals;
      assert.equal(t.mismatch, 0);
      assert.equal(t.missing, 0);
      assert.equal(t.journals, t.expected);
      assert.equal(t.journals, t.uniqueNumbers);
      assert.equal(t.journals, t.authorizationDelta);
      assert.equal(t.journals, t.journalDelta);
      assert.equal(t.lineDelta, t.journals * 3);
      assert.equal(t.otherTickets, 0);
      assert.ok(t.balanced);
      assert.ok(
        c.stages.every(
          (s) =>
            s.attempts === (s.stage === 7 ? 25 : s.count) &&
            s.reads === (s.stage === 7 ? s.count - 25 : s.count) &&
            s.success === s.attempts &&
            s.primeErrors === 0 &&
            s.primed === (desktop && (s.stage === 5 || s.stage === 7) ? s.count : 0) &&
            s.denied === 1 &&
            s.readErrors === 0,
        ),
        'Incomplete requests',
      );
      assert.ok(
        c.stages.every(
          (s) => s.postP95 > 0 && s.readP95 > 0 && s.postP95 <= 1000 && s.readP95 <= 300,
        ),
        'Performance budgets exceeded',
      );
    }
    assert.ok(overlaps, 'The peak request groups did not overlap');
    assert.ok(adminPass, 'Admin workload did not meet the simultaneous gate');
  } finally {
    stopping = true;
    for (const { name, server } of running) {
      try {
        if (
          docker('inspect', '--format', '{{index .Config.Labels "sm.money-load"}}', name) === runId
        )
          docker('rm', '-f', name);
      } catch {
        if (server.proc.exitCode === null) throw Error('Inspect ephemeral replica');
      }
    }
  }
}
