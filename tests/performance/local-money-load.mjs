// Run with node tests/performance/local-money-load.mjs. No network listener or permanent volume.
// --scale --fresh bootstraps from source only. Legacy mode requires the two known local synthetic installations.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const log = (edition, data) => process.stdout.write(edition + ' ' + JSON.stringify(data) + '\n');
const editions = [
  {
    ed: 'MY',
    source: 'seri-my-prepared-database',
    db: 'erp_phase07_browser',
    port: 54899,
    currency: 'MYR',
    code: 'ALPHA-MY-HQ',
    zone: 'Asia/Kuala_Lumpur',
    tenant: '01937000-0000-7000-8000-000000000001',
    company: '01937000-0000-7000-8001-000000000001',
    role: 'workspace_demo_administrator',
  },
  {
    ed: 'BD',
    source: 'seri-bd-development-database-1',
    db: 'seri_bd_development',
    port: 54886,
    currency: 'BDT',
    code: 'BD-DAC',
    zone: 'Asia/Dhaka',
    tenant: '019b4a00-0faa-7000-8000-000000004868',
    company: '019b4a00-0faa-7000-8001-000000004868',
    role: 'bd_workspace_administrator',
  },
];
const runId = randomUUID();
const docker = (...args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 90000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
assert.ok(
  !process.env.DOCKER_HOST && !process.env.PGHOST && !process.env.PGSERVICE,
  'Use a local profile',
);
const fresh = process.argv.includes('--fresh');
assert.ok(!fresh || process.argv.includes('--scale'));
assert.match(
  docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'),
  fresh && process.platform === 'linux'
    ? /^unix:\/\/\/(?:var\/run|run(?:\/user\/\d+)?)\/docker\.sock$/
    : /^npipe:\/\/\/\/\.\/pipe\/(dockerDesktopLinuxEngine|docker_engine)$/,
);
const image = docker('image', 'inspect', '--format', '{{.Id}}', 'postgres:17.12-alpine');
assert.match(image, /^sha256:[a-f0-9]{64}$/);
const clients = 12;
const scale = process.argv.includes('--scale');
const reuse = process.argv.includes('--reuse-plans');
if (reuse) assert.ok(fresh && scale, 'Query plan comparison requires fresh disposable databases');
const pilot = process.argv.includes('--pilot');
const inspectMemberships = process.argv.includes('--probe-memberships');
if (inspectMemberships)
  assert.ok(fresh && scale && pilot && process.argv.includes('--fixture-only'));
if (
  process.argv.includes('--with-admin') ||
  process.argv.includes('--mixed') ||
  process.argv.includes('--peak')
) {
  assert.ok(
    scale && fresh && !pilot && !process.argv.includes('--fixture-only'),
    'Combined tests require --scale --fresh',
  );
}
if (process.argv.includes('--dedicated')) {
  assert.ok(
    process.argv.includes('--with-admin') &&
      process.argv.includes('--peak') &&
      process.argv.includes('--mixed'),
  );
  const layout = (await import('./dedicated-rehearsal.mjs')).preflight(docker);
  for (const c of editions) c.cpu = layout[c.ed];
}
if (process.argv.includes('--desktop')) {
  assert.ok(fresh && scale && !pilot && !process.argv.includes('--dedicated') && !reuse);
  assert.ok(
    Number.parseInt(docker('info', '--format', '{{.NCPU}}'), 10) >= 12,
    'Requires 12 Docker CPUs',
  );
  editions[0].cpu = { db: '0,2,4,6', api: '8,10', generator: '10' };
  editions[1].cpu = { db: '1,3,5,7', api: '9,11', generator: '11' };
  // Once k6 has dispatched, allow the database to use idle generator
  // and API CPU time within its edition. Never overlap the two CPU sets.
  if (process.argv.includes('--burst-pool')) {
    assert.ok(process.argv.includes('--single-api'));
    for (const edition of editions) edition.cpu.db += ',' + edition.cpu.api;
  }
  log('QA', { desktop: editions.map((c) => c.cpu) });
}
if (pilot) editions.splice(1);
const loopback = scale ? '127.0.0.1' : '';
const schemaNames =
  'platform accounting travel airlines finance business assets compliance audit integration reporting config'.split(
    ' ',
  );

// Only return redacted diagnostics. Never emit a dump, identity, or statement payload.
const safe = (err) =>
  String(err)
    .split(/\r?\n/)
    .filter((l) =>
      /SCALE_FAILED|scale_post|ERROR:|FATAL:|pgbench: error:|pgbench: fatal:|pg_restore: error:|psql: error:|^NOTICE:|^ERROR|^docker:/.test(
        l,
      ),
    )
    .slice(0, 5)
    .map((l) =>
      l
        .slice(0, 170)
        .replace(/[a-f\d-]{24,}/gi, '[id]')
        .replace(/\S+@\S+/g, '[redacted]'),
    )
    .join('\n');
function task(args, input, stream = false, env = {}) {
  const proc = spawn('docker', args, {
    windowsHide: true,
    timeout: scale ? 1800000 : 240000,
    env: { ...process.env, ...env },
  });
  let out = '',
    err = '';
  proc.stderr.on('data', (piece) => {
    if (err.length < 8000) err += piece;
  });
  if (!stream)
    proc.stdout.on('data', (piece) => {
      out += piece;
    });
  proc.stdin.on('error', () => {});
  const done = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', (code) => {
      if (scale && err.includes('scale_post')) log('k6', { diagnostic: safe(err) });
      code === 0
        ? resolve(out.trim())
        : reject(new Error(args[0] + ' exited ' + String(code) + ' ' + safe(err)));
    });
  });
  if (input !== null) proc.stdin.end(input || '');
  return { proc, done };
}
const localPg = ['sh', '-ec', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"', 'sh'];
const execute = (c, cmd, input) =>
  task(['exec', '-i', c.id, ...(c.id === c.sourceId ? localPg : []), ...cmd], input).done;
const psql = (c, sql, params = {}) =>
  execute(
    c,
    [
      'psql',
      '-qXAtw',
      '-U',
      'postgres',
      '-d',
      c.db,
      '-v',
      'ON_ERROR_STOP=1',
      ...Object.entries({
        ...params,
        company: c.company,
        tenant: c.tenant,
        zone: c.zone,
        role: c.role,
        clients,
      }).flatMap(([k, v]) => ['-v', k + '=' + v]),
    ],
    sql,
  );
async function inspectDemo(c) {
  const sourceId = docker('inspect', '--format', '{{.Id}}', c.source);
  assert.match(sourceId, /^[a-f0-9]{64}$/);
  assert.equal(docker('port', sourceId, '5432/tcp'), '127.0.0.1:' + c.port);
  assert.equal(docker('inspect', '--format', '{{.Image}}', sourceId), image);
  c.sourceId = sourceId;
  const counts = await psql(
    { ...c, id: sourceId },
    `BEGIN READ ONLY;
   SELECT current_database(), (SELECT count(*) FROM platform.companies WHERE NOT (${c.ed === 'MY' ? "legal_name LIKE '%(Synthetic)'" : "code='BD-DAC' AND id=:'company'"})),
   (SELECT count(*) FROM platform.companies WHERE tenant_id=:'tenant' AND id=:'company' AND code='${c.code}' AND base_currency='${c.currency}' AND timezone=:'zone'),
   (SELECT count(*) FROM config.split_payment_companies WHERE company_id=:'company'),
   (SELECT count(*) FROM config.split_receipt_companies WHERE company_id=:'company'),
   (SELECT count(*) FROM accounting.journal_entries),
   (SELECT count(*) FROM accounting.journal_lines),
   (SELECT count(*) FROM accounting.posting_authorizations),
   (SELECT count(*) FROM travel.ticket_documents);
   COMMIT;`,
  );
  assert.ok(counts.startsWith(c.db + '|0|1|1|1|'), 'Unexpected demo profile for ' + c.ed);
  return counts;
}
async function prepare(c) {
  if (!fresh) c.before = await inspectDemo(c);
  log(
    c.ed,
    fresh
      ? { mode: 'empty-cluster', sourceRead: false, planner: reuse ? 'generic' : 'auto' }
      : { profile: c.db, sourceCounts: c.before },
  );
  c.id = await task(
    [
      'run',
      '--pull=never',
      '--rm',
      '-d',
      '--network',
      'none',
      '--label',
      'sm.money-load=' + runId,
      '--name',
      'sm-money-load-' + c.ed.toLowerCase() + '-' + runId.slice(0, 8),
      '--mount',
      'type=tmpfs,destination=/var/lib/postgresql/data,tmpfs-size=402653184',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      ...(c.cpu ? ['--cpuset-cpus=' + c.cpu.db] : []),
      '--memory=512m',
      '-e',
      'POSTGRES_PASSWORD',
      '-e',
      'POSTGRES_DB=' + c.db,
      image,
      'postgres',
      '-c',
      'listen_addresses=' + loopback,
      '-c',
      'shared_buffers=32MB',
      '-c',
      'max_connections=40',
      '-c',
      'jit=off',
      ...(fresh && (process.argv.includes('--tuned') || process.argv.includes('--desktop'))
        ? ['-c', 'random_page_cost=1.1', '-c', 'effective_cache_size=256MB']
        : []),
      ...(process.argv.includes('--profile') ? ['-c', 'track_functions=all'] : []),
      ...(reuse ? ['-c', 'plan_cache_mode=force_generic_plan'] : []),
    ],
    undefined,
    false,
    { POSTGRES_PASSWORD: randomBytes(36).toString('hex') },
  ).done;
  assert.match(c.id, /^[a-f0-9]{64}$/);
  const marker = docker(
    'inspect',
    '--format',
    '{{index .Config.Labels "sm.money-load"}}|{{.HostConfig.NetworkMode}}|{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}',
    c.id,
  );
  assert.equal(marker, runId + '|none|tmpfs');
  await execute(c, [
    'sh',
    '-ec',
    'for i in $(seq 1 80); do if [ "$(cat /proc/1/comm)" = postgres ] && pg_isready -U postgres -q; then exit 0;fi;sleep 1; done; exit 1',
  ]);
  assert.equal(
    await psql(
      c,
      `select current_setting('listen_addresses')='${loopback}' and current_database()='${c.db}' and inet_server_addr() is null;`,
    ),
    't',
  );
  if (fresh) {
    const { configureFresh } = await import('./scale-fresh.mjs');
    return await configureFresh(c, psql, read, log);
  }
  const roles = [
    'erp_migrator',
    'erp_app_runtime',
    'erp_local_support',
    'erp_local_brief',
    'erp_history_my',
    'erp_history_admin',
    'erp_history_bd',
    'erp_mail_relay',
    'erp_mail_box',
  ];
  await psql(
    c,
    roles
      .map(
        (r) =>
          'CREATE ROLE ' +
          r +
          (r === 'erp_app_runtime' ? ' LOGIN' : ' NOLOGIN') +
          ' NOINHERIT NOSUPERUSER NOBYPASSRLS;',
      )
      .join('\n'),
  );
  // A read-only stream from the verified source directly into disposable storage.
  const from = task(
    [
      'exec',
      '-e',
      'PGOPTIONS=-c default_transaction_read_only=on',
      c.sourceId,
      ...localPg,
      'pg_dump',
      '-U',
      'postgres',
      '-w',
      '-Fc',
      '-d',
      c.db,
      ...schemaNames.flatMap((n) => ['-n', n]),
    ],
    undefined,
    true,
  );
  const into = task(
    ['exec', '-i', c.id, 'pg_restore', '-U', 'postgres', '-w', '-e', '-d', c.db],
    null,
  );
  from.proc.stdout.pipe(into.proc.stdin);
  await Promise.all([from.done, into.done]);
  c.baseline = await psql(c, `select count(*) from accounting.journal_entries;`);
  assert.equal(c.baseline, c.before.split('|')[5]);
  log(c.ed, { restored: true, journals: c.baseline });
  if (scale) {
    await psql(c, 'CREATE ROLE sm_disposable_scale_marker NOLOGIN;');
    await psql(
      c,
      read(
        '../../packages/database/prisma/migrations/20270101072000_company_scale_reads/migration.sql',
      ),
    );
    c.firms = JSON.parse(await psql(c, read('scale-fixture.sql')));
    assert.equal(c.firms.length, 250);
    log(c.ed, { agencies: c.firms.length, profiles: 5000 });
    return;
  }
  if (process.argv.includes('--candidate')) {
    // Read-only source was streamed into this isolated, run-labelled clone.
    // Use the migration role only on the clone and keep the live schema intact.
    for (const name of [
      '20270101081000_voucher_statement_plans',
      '20270101101500_live_membership_query',
      '20270101200000_receipt_correction_preview',
      '20270101201000_voucher_posting_plans',
    ]) {
      const change = read('../../packages/database/prisma/migrations/' + name + '/migration.sql');
      await psql(c, 'SET ROLE erp_migrator;\n' + change);
      log(c.ed, { appliedToClone: name });
    }
  }
  await psql(c, read('money-fixture.sql'));
  if (process.argv.includes('--candidate')) {
    await psql(c, read('voucher-permission-parity.sql'));
    log(c.ed, { permissionParity: true });
  }
  log(c.ed, { actors: clients, roles: 'fixture-only' });
}
async function cleanup(c) {
  if (
    c.id &&
    /^[a-f0-9]{64}$/.test(c.id) &&
    docker('inspect', '--format', '{{index .Config.Labels "sm.money-load"}}', c.id) === runId
  ) {
    docker('rm', '-f', c.id);
    log(c.ed, { removed: true });
  }
  if (c.before && !fresh) {
    const after = await inspectDemo(c);
    log(c.ed, { unchanged: after === c.before, sourceCounts: after });
    assert.equal(after, c.before, 'Source changed during test');
  }
}
async function both(fn) {
  const results = await Promise.allSettled(editions.map(fn));
  for (const [i, r] of results.entries())
    if (r.status === 'rejected') log(editions[i].ed, { error: r.reason.message?.slice(0, 510) });
  assert.ok(
    results.every((r) => r.status === 'fulfilled'),
    'See edition results',
  );
}
async function reconcile(c) {
  const plan = runs
    .map((r) => '(' + [r.stage, r.stage === 3 ? 2 : r.workers, r.steps].join(',') + ')')
    .join(',');
  const [, , , , , before_journals, before_lines, before_auth, before_tickets] =
    c.before.split('|');
  const result = JSON.parse(
    await psql(c, read('money-reconcile.sql').replace('__PLAN__', plan), {
      currency: c.currency,
      before_journals,
      before_lines,
      before_auth,
      before_tickets,
    }),
  );
  const { absentOperations, ...totals } = result;
  log(c.ed, {
    ...totals,
    lockTimeouts: c.timeouts ?? 0,
    // Synthetic operation suffixes only. An interrupted client may have
    // stopped before submitting the remaining operations in its plan.
    absentOperations,
  });
  const {
    mismatch,
    actors,
    operations,
    journals,
    uniqueNumbers,
    journalDelta,
    lineDelta,
    authorizationDelta,
    otherTickets,
    balanced,
    payments,
    receipts,
    missing,
    expected,
    retryJournals,
  } = result;
  assert.equal(mismatch, 0);
  assert.equal(actors, clients);
  assert.ok(balanced);
  assert.equal(otherTickets, 0);
  for (const count of [
    operations,
    uniqueNumbers,
    journalDelta,
    authorizationDelta,
    payments + receipts,
    expected - missing,
  ])
    assert.equal(count, journals);
  assert.equal(lineDelta, journals * 3);
  assert.equal(retryJournals, 2);
  assert.deepEqual(
    absentOperations,
    (c.failed ?? []).sort(),
    'Missing operations differ from lock timeout list',
  );
  log(c.ed, { ledgerVerified: true, uncommittedTimeouts: missing });
  assert.equal(missing, 0, 'One or more operations timed out before posting');
  assert.equal(c.timeouts, 0, 'Lock timeouts');
}
const runs = [
  { stage: 0, workers: 1, steps: 4 },
  { stage: 1, workers: 4, steps: 4 },
  { stage: 2, workers: clients, steps: 10 },
  { stage: 3, workers: clients, steps: 1 },
  { stage: 4, workers: clients, steps: 10 },
];
async function stage(c, { stage, workers, steps }) {
  const script = read('money-transactions.sql')
    .replaceAll('__ZONE__', c.zone)
    .replaceAll('__CURRENCY__', c.currency)
    .replaceAll('__TENANT__', c.tenant)
    .replaceAll('__COMPANY__', c.company);
  const shell = `set -eu
cat >/tmp/voucher.sql
status=0
pgbench --no-vacuum -U erp_app_runtime -n -j 4 -c "$1" -t "$2" -D step=0 -D stage="$3" -l --log-prefix="/tmp/load-$3" -f /tmp/voucher.sql "$4" 2>/tmp/errors-"$3" || status=$?
cat /tmp/load-"$3".*
grep VOUCHER_LOCK_TIMEOUT /tmp/errors-"$3" || true
if [ "$status" != 0 ]; then grep -E "ERROR:|FATAL:|^CONTEXT:|pgbench: (error|fatal)" /tmp/errors-"$3" | head -10; fi`;
  const result = await execute(
    c,
    ['sh', '-ec', shell, 'sh', String(workers), String(steps), String(stage), c.db],
    script,
  );
  const lines = result.split('\n');
  const samples = lines
    .filter((l) => /^\d+ \d+ \d+ /.test(l))
    .map((l) => l.split(/\s+/).map(Number));
  const lockTimeouts = lines.filter((l) => l.includes('VOUCHER_LOCK_TIMEOUT')).length;
  c.timeouts = (c.timeouts ?? 0) + lockTimeouts;
  c.failed ??= [];
  for (const [, s, op, n] of result.matchAll(
    /VOUCHER_LOCK_TIMEOUT synthetic-volume-(\d+)-(\d+)-(\d+)/g,
  )) {
    if (s !== '3') c.failed.push(s + op.padStart(3, '0') + n.padStart(3, '0'));
  }
  if (samples.length !== workers * steps) {
    log(c.ed, {
      stage,
      workers,
      received: samples.length,
      peakMs: Math.max(0, ...samples.map((t) => Math.round(t[2] / 1000))),
      errors: safe(result),
      where: lines
        .filter((l) => l.startsWith('CONTEXT:'))
        .map((l) => l.slice(0, 118))
        .slice(0, 2),
    });
    throw Error('Incomplete transaction timing log');
  }
  assert.equal(new Set(samples.map((s) => s[0])).size, workers);
  const durations = samples.map((s) => s[2]).sort((a, b) => a - b);
  const intervals = samples.map(([, , us, , s, micro]) => [s * 1e6 + micro - us, s * 1e6 + micro]);
  const start = Math.min(...intervals.map((t) => t[0]));
  const end = Math.max(...intervals.map((t) => t[1]));
  const timings = {
    stage,
    workers,
    lockTimeouts,
    transactions: samples.length,
    ms: Math.round((end - start) / 1000),
    p50ms: Math.ceil(durations[Math.ceil(durations.length / 2) - 1] / 1000),
    p95ms: Math.ceil(durations[Math.ceil(durations.length * 0.95) - 1] / 1000),
    p99ms: Math.ceil(durations[Math.ceil(durations.length * 0.99) - 1] / 1000),
    maxMs: Math.ceil(durations.at(-1) / 1000),
  };
  log(c.ed, timings);
  c.intervals = intervals;
}
async function load() {
  await both(prepare);
  for (const run of runs) {
    try {
      await both((c) => stage(c, run));
    } catch (stageError) {
      // Both pgbench processes have settled. Reconcile before cleanup even
      // when the timing log is incomplete. Never replay the failed wave.
      log('both', { interruptedAt: run.stage, plannedThrough: runs.at(-1).stage });
      try {
        await both(reconcile);
      } catch (ledgerError) {
        throw new AggregateError([stageError, ledgerError], 'Load and reconciliation failed');
      }
      throw stageError;
    }
    const events = editions
      .flatMap((c) =>
        c.intervals.flatMap(([a, b]) => [
          [a, 1],
          [b, -1],
        ]),
      )
      .sort(([a, x], [b, y]) => a - b || x - y);
    let concurrent = 0,
      peak = 0;
    for (const [, diff] of events) {
      concurrent += diff;
      peak = Math.max(peak, concurrent);
    }
    log('both', {
      stage: run.stage,
      peak,
      elapsedMs: Math.ceil((events.at(-1)[0] - events[0][0]) / 1000),
    });
    if (run.stage === 2 || run.stage === 4)
      for (const c of editions) c.overlap = (c.overlap ?? true) && peak > clients;
  }
  if (process.argv.includes('--profile')) {
    await both(async (c) => {
      const profile = await psql(
        c,
        `
        SELECT json_agg(f) FROM (
          SELECT schemaname, funcname, calls, round(self_time::numeric,1) AS self_ms,
                 round(total_time::numeric,1) AS total_ms
            FROM pg_stat_user_functions
           WHERE schemaname IN ('accounting','finance','platform','travel','business')
           ORDER BY self_time DESC LIMIT 18
        ) f;`,
      );
      log(c.ed, { functions: JSON.parse(profile) });
    });
  }
  await both(reconcile);
  assert.ok(
    editions.every((c) => c.overlap),
    'No overlapping country load',
  );
}
try {
  if (scale) {
    await both(prepare);
    if (process.argv.includes('--fixture-only')) {
      if (inspectMemberships) {
        if (process.argv.includes('--compare-memberships')) {
          const definition = (dir) => {
            const sql = read(
              '../../packages/database/prisma/migrations/' + dir + '/migration.sql',
            ).replaceAll('\r\n', '\n');
            const start = sql.indexOf(
              'CREATE OR REPLACE FUNCTION "platform"."resolve_user_memberships"(',
            );
            const end = sql.indexOf('\n$$;', start);
            assert.ok(start >= 0 && end > start);
            return sql.slice(start, end + 4);
          };
          const old = definition('20261128110000_phase03a_iam_security_hardening');
          const updated = definition('20270101101500_live_membership_query');
          const [head, block, tail] = read('membership-compare.sql')
            .replaceAll('\r\n', '\n')
            .split('-- @measure\n');
          const phases = [old, updated, updated, old, old, updated].map((fn, index) =>
            block
              .replace(/(fingerprint|elapsed|valid)N/g, '$1' + index)
              .replace('-- @function', () => fn),
          );
          const comparison = JSON.parse(await psql(editions[0], head + phases.join('\n') + tail));
          assert.equal(comparison.valid, true);
          log('QA', { comparison });
          assert.equal(comparison.same, true);
        }
        const sample = JSON.parse(await psql(editions[0], read('scope-cost.sql')));
        assert.equal(sample.matched, 500);
        assert.equal(sample.liveChecks, true);
        log('QA', { membership: sample });
      }
      log('QA', { fixtures: true });
    } else {
      const { runScale } = await import('./scale-http.mjs');
      await runScale({ editions, runId, docker, task, read, log, psql, both, delay, pilot });
    }
  } else await load();
} finally {
  await both(cleanup);
}
