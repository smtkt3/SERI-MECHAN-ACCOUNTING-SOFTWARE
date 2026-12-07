import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { join, resolve } from 'node:path';
import { APPROVED_POSTGRES_SCHEMAS } from '@erp/database';
import type { Pool } from 'pg';
import { expect } from 'vitest';
import { catalogSql, dataManifest } from './financial-backup-rehearsal';

const ledgerTables = [
  'accounting.posting_authorizations',
  'accounting.journal_entries',
  'accounting.journal_lines',
  'accounting.document_number_counters',
  'audit.financial_posting_events',
  'integration.outbox_events',
];
const permissions = [
  'accounting.journal.create',
  'accounting.journal.approve',
  'accounting.journal.post',
  'accounting.journal.reverse',
];
const descriptions = [
  'Prepare financial journal commands under an approved workflow',
  'Independently approve financial journal commands prepared by another actor',
  'Post independently approved journal commands through the accounting engine',
  'Execute independently approved full reversals of posted journals',
];
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');

export async function rehearsePhase05Upgrade(
  databasePackage: string,
  migratorUrl: string,
  admin: Pool,
  owner: Pool,
  runtime: Pool,
  populate: () => Promise<void>,
) {
  const url = new URL(migratorUrl);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username !== 'erp_migrator' ||
    url.pathname !== '/travel_erp_phase05_disposable'
  )
    throw new Error('Expected the disposable Phase 05 test target');
  const source = join(databasePackage, 'prisma', 'migrations');
  const names = readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .filter((name) => name <= '20261129050200_phase05a_bind_approved_effect_and_evidence');
  const expected = names.map((name) => ({
    migration_name: name,
    checksum: hash(readFileSync(join(source, name, 'migration.sql'))),
    finished: true,
    rolled_back: false,
  }));
  expect(expected).toHaveLength(12);
  expect(expected.slice(9, 11).map((entry) => entry.checksum)).toEqual([
    '883cf6a94f2798672adb380653420bcfaa31b95df32c66d882ab7db4548259b9',
    'c387b2e8ece436e682d2682a98db033efd25e55b893e9a593a88457ab5876d5e',
  ]);
  const tenth = names[9];
  const eleventh = names[10];
  if (!tenth || !eleventh) throw new Error('Missing reviewed migrations');
  const temp = mkdtempSync(join(tmpdir(), 'erp-phase05a-upgrade-'));
  const migrations = join(temp, 'migrations');
  const config = join(temp, 'prisma.config.ts');
  function addMigration(name: string) {
    mkdirSync(join(migrations, name));
    copyFileSync(join(source, name, 'migration.sql'), join(migrations, name, 'migration.sql'));
  }
  function prisma(args: string[], file = config) {
    const boundary = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .at(-1);
    const started = performance.now();
    const child = spawnSync(
      process.execPath,
      [resolve(databasePackage, 'node_modules/prisma/build/index.js'), ...args, '--config', file],
      {
        cwd: databasePackage,
        env: { ...process.env, DIRECT_DATABASE_URL: migratorUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
        encoding: 'utf8',
        // Includes cold Prisma startup and migration replay on disposable PostgreSQL.
        timeout: 90_000,
      },
    );
    const output = [child.stdout, child.stderr]
      .join('\n')
      .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[redacted database URL]');
    const childCode =
      child.error && 'code' in child.error && typeof child.error.code === 'string'
        ? child.error.code
        : undefined;
    process.stdout.write(
      JSON.stringify({
        event: 'phase05-prisma-fixture',
        operation: args.join(' '),
        boundary,
        database: url.pathname.slice(1),
        role: url.username,
        host: url.hostname,
        port: url.port,
        status: child.status,
        signal: child.signal,
        childCode,
        elapsedMs: Math.round(performance.now() - started),
      }) + '\n',
    );
    return { status: child.status, output, error: child.error };
  }
  async function run(args: string[], file = config) {
    const result = prisma(args, file);
    if (result.status === 0) return;
    let databaseState: unknown;
    try {
      const identity = (
        await admin.query<{ database: string; role: string; has_history: boolean }>(
          "SELECT current_database() AS database, current_user AS role, to_regclass('public._prisma_migrations') IS NOT NULL AS has_history",
        )
      ).rows[0];
      databaseState = { identity, history: identity?.has_history ? await history() : [] };
    } catch (error) {
      databaseState = {
        code: error instanceof Error && 'code' in error ? error.code : undefined,
        name: error instanceof Error ? error.name : 'UnknownFailure',
      };
    }
    throw new Error(
      'Disposable Prisma ' +
        args.join(' ') +
        ' failed\n' +
        result.output +
        '\nDatabase state ' +
        JSON.stringify(databaseState),
      { cause: result.error },
    );
  }
  async function capture() {
    const client = await admin.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return {
        data: await dataManifest(client),
        catalog: (
          await client.query<Record<string, string>>(catalogSql, [[...APPROVED_POSTGRES_SCHEMAS]])
        ).rows,
      };
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  const history = async () =>
    (
      await owner.query<(typeof expected)[number]>(
        'SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM public._prisma_migrations ORDER BY migration_name,started_at',
      )
    ).rows;
  const permissionRows = async () =>
    (
      await admin.query<{ code: string; description: string } & Record<string, unknown>>(
        'SELECT * FROM platform.permissions ORDER BY code',
      )
    ).rows;

  try {
    mkdirSync(migrations);
    copyFileSync(join(source, 'migration_lock.toml'), join(migrations, 'migration_lock.toml'));
    writeFileSync(
      config,
      'export default ' +
        JSON.stringify({
          schema: join(databasePackage, 'prisma'),
          migrations: { path: migrations },
          datasource: { url: migratorUrl },
        }),
    );
    names.slice(0, 9).forEach(addMigration);
    await run(['migrate', 'deploy']);
    expect(await history()).toEqual(expected.slice(0, 9));
    await populate();
    const before = await capture();
    const permissionsBefore = await permissionRows();
    const businessTables = Object.keys(before.data).filter(
      (n) => n !== 'public._prisma_migrations',
    );
    expect(businessTables).toHaveLength(31);
    for (const table of [
      'platform.companies',
      'platform.role_assignments',
      'platform.external_identities',
      'config.company_financial_profiles',
      'config.accounting_policy_versions',
      'config.exchange_rates',
      'accounting.financial_years',
      'accounting.accounting_periods',
      'accounting.accounts',
      'accounting.control_account_mappings',
      'accounting.posting_account_mappings',
      'audit.security_events',
      'audit.financial_configuration_events',
    ]) {
      expect(before.data[table], table).toMatchObject({ rows: expect.any(Number) });
      expect(before.data[table]).not.toMatchObject({ rows: 0 });
    }

    addMigration(tenth);
    await run(['migrate', 'deploy']);
    expect(await history()).toEqual(expected.slice(0, 10));
    const intermediate = await capture();
    for (const key of businessTables) expect(intermediate.data[key], key).toEqual(before.data[key]);
    const absentGateway = () =>
      runtime.query<{ gateway: string | null }>(
        "SELECT to_regprocedure('accounting.post_journal(text,text,jsonb)')::text AS gateway",
      );
    expect((await absentGateway()).rows).toEqual([{ gateway: null }]);
    const intermediateAcl = await admin.query(
      `SELECT n.nspname||'.'||c.relname AS table_name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
        pg_get_userbyid(c.relowner) AS owner,
        EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('erp_app_runtime','anon','authenticated')
          AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS unsafe
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE (n.nspname||'.'||c.relname)=ANY($1::text[])`,
      [ledgerTables],
    );
    expect(intermediateAcl.rows).toHaveLength(6);
    for (const row of intermediateAcl.rows)
      expect(row).toMatchObject({ rls: true, forced: true, owner: 'erp_migrator', unsafe: false });
    await expect(runtime.query('SELECT id FROM accounting.journal_entries')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      runtime.query('INSERT INTO accounting.posting_authorizations DEFAULT VALUES'),
    ).rejects.toMatchObject({ code: '42501' });

    addMigration(eleventh);
    await admin.query(`
      CREATE SEQUENCE public.disposable_phase05a_marker;
      GRANT USAGE ON SEQUENCE public.disposable_phase05a_marker TO erp_migrator;
      CREATE FUNCTION public.disposable_phase05a_abort() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('public.disposable_phase05a_marker');
        RAISE EXCEPTION 'PHASE05A_CONTROLLED_M11_FAILURE';
      END $$;
      CREATE TRIGGER disposable_phase05a_abort AFTER UPDATE ON platform.permissions
      FOR EACH STATEMENT EXECUTE FUNCTION public.disposable_phase05a_abort()
    `);
    try {
      const failure = prisma(['migrate', 'deploy']);
      expect(failure.status).toBe(1);
      expect((await absentGateway()).rows).toEqual([{ gateway: null }]);
      const failedHistory = await history();
      expect(failedHistory).toEqual([
        ...expected.slice(0, 10),
        { ...expected[10], finished: false },
      ]);
      expect(failure.output).toMatch(
        /current transaction is aborted|PHASE05A_CONTROLLED_M11_FAILURE/,
      );
      // Sequence advancement is deliberately nontransactional and proves the
      // injected failure point was reached even when Prisma masks its SQL error.
      expect(
        (
          await admin.query(
            'SELECT last_value::int,is_called FROM public.disposable_phase05a_marker',
          )
        ).rows,
      ).toEqual([{ last_value: 1, is_called: true }]);
    } finally {
      await admin.query(
        'DROP TRIGGER disposable_phase05a_abort ON platform.permissions; DROP FUNCTION public.disposable_phase05a_abort(); DROP SEQUENCE public.disposable_phase05a_marker',
      );
    }
    const afterFailure = await capture();
    expect(afterFailure.catalog).toEqual(intermediate.catalog);
    for (const key of Object.keys(intermediate.data).filter(
      (n) => n !== 'public._prisma_migrations',
    )) {
      expect(afterFailure.data[key], key).toEqual(intermediate.data[key]);
    }
    // Resolve the failed row only after proving the exact transaction rollback.
    await run(['migrate', 'resolve', '--rolled-back', eleventh]);
    expect(await history()).toEqual([
      ...expected.slice(0, 10),
      { ...expected[10], finished: false, rolled_back: true },
    ]);
    names.slice(11).forEach(addMigration);
    await run(['migrate', 'deploy']);
    await run(['migrate', 'status']);
    const finalHistory = await history();
    expect(finalHistory.filter((row) => !row.rolled_back)).toEqual(expected);
    expect(finalHistory.filter((row) => row.rolled_back)).toEqual([
      { ...expected[10], finished: false, rolled_back: true },
    ]);
    const after = await capture();
    expect(Object.keys(after.data).filter((n) => n !== 'public._prisma_migrations')).toHaveLength(
      37,
    );
    for (const key of businessTables.filter((n) => n !== 'platform.permissions')) {
      expect(after.data[key], key).toEqual(before.data[key]);
    }
    expect(await permissionRows()).toEqual(
      permissionsBefore.map((row) => {
        const index = permissions.indexOf(row.code);
        return index < 0 ? row : { ...row, description: descriptions[index] };
      }),
    );
    const finalCatalog = new Set(after.catalog.map((row) => JSON.stringify(row)));
    expect(before.catalog.filter((row) => !finalCatalog.has(JSON.stringify(row)))).toEqual([]);
    process.stdout.write(
      'phase05a-upgrade ' +
        JSON.stringify({
          beforeTables: 31,
          afterTables: 37,
          beforeCatalog: before.catalog.length,
          afterCatalog: after.catalog.length,
          intermediateProtectedTables: 6,
          failedMigrationRolledBack: true,
          finalFinishedMigrations: 12,
          oldDataDigest: hash(
            Buffer.from(JSON.stringify(businessTables.map((name) => [name, before.data[name]]))),
          ),
        }) +
        '\n',
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
