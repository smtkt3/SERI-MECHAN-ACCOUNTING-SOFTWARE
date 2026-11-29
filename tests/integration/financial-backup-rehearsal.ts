import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_POSTGRES_SCHEMAS, createManagedPgPool } from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { PoolClient } from 'pg';
import { expect } from 'vitest';

const RESTORED_DATABASE = 'travel_erp_phase04a_restored';
const ERP_ARCHIVE = '/tmp/erp-schemas.dump';
const HISTORY_ARCHIVE = '/tmp/prisma-history.dump';
const schemas = [...APPROVED_POSTGRES_SCHEMAS];

export const catalogSql = `
  WITH base_tables AS (
    SELECT c.oid, n.nspname AS schema_name, c.relname AS object_name, c.relowner,
      c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND (n.nspname=ANY($1::text[])
      OR (n.nspname='public' AND c.relname='_prisma_migrations'))
  ), manifest AS (
    SELECT 'schema' AS kind, nspname AS schema_name, nspname AS object_name,
      pg_get_userbyid(nspowner) AS definition FROM pg_namespace WHERE nspname=ANY($1::text[])
    UNION ALL
    SELECT 'table', schema_name, object_name,
      concat_ws(',', pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity)
      FROM base_tables
    UNION ALL
    SELECT 'index', schemaname, indexname, indexdef
      FROM pg_indexes WHERE schemaname=ANY($1::text[]) OR
        (schemaname='public' AND tablename='_prisma_migrations')
    UNION ALL
    SELECT 'constraint', t.schema_name, c.conname, pg_get_constraintdef(c.oid)
      FROM pg_constraint c JOIN base_tables t ON t.oid=c.conrelid
    UNION ALL
    SELECT 'policy', p.schemaname, p.policyname, to_jsonb(p)::text
      FROM pg_policies p WHERE schemaname=ANY($1::text[])
    UNION ALL
    SELECT 'function', n.nspname, p.proname,
      concat_ws(E'\\n', pg_get_userbyid(p.proowner), pg_get_functiondef(p.oid))
      FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname=ANY($1::text[])
    UNION ALL
    SELECT 'trigger', t.schema_name, g.tgname, pg_get_triggerdef(g.oid)
      FROM pg_trigger g JOIN base_tables t ON t.oid=g.tgrelid WHERE NOT g.tgisinternal
    UNION ALL
    SELECT 'table-grant', t.schema_name, t.object_name,
      concat_ws(',', r.rolname, p.privilege, has_table_privilege(r.oid,t.oid,p.privilege))
      FROM base_tables t
      CROSS JOIN pg_roles r
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(privilege)
      WHERE r.rolname IN ('erp_app_runtime','anon','authenticated')
    UNION ALL
    SELECT 'schema-grant', n.nspname, n.nspname,
      concat_ws(',', r.rolname, has_schema_privilege(r.oid,n.oid,'USAGE'),has_schema_privilege(r.oid,n.oid,'CREATE'))
      FROM pg_namespace n CROSS JOIN pg_roles r
      WHERE n.nspname=ANY($1::text[]) AND r.rolname IN ('erp_app_runtime','anon','authenticated')
    UNION ALL
    SELECT 'function-grant', n.nspname, p.proname,
      concat_ws(',', pg_get_function_identity_arguments(p.oid),r.rolname,has_function_privilege(r.oid,p.oid,'EXECUTE'))
      FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid CROSS JOIN pg_roles r
      WHERE n.nspname=ANY($1::text[]) AND r.rolname IN ('erp_app_runtime','anon','authenticated')
  )
  SELECT * FROM manifest ORDER BY kind,schema_name,object_name,definition`;

export async function dataManifest(client: PoolClient) {
  const tables = await client.query<{ sql_name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS sql_name
      FROM pg_tables WHERE schemaname=ANY($1::text[])
        OR (schemaname='public' AND tablename='_prisma_migrations')
      ORDER BY sql_name`,
    [schemas],
  );
  const manifest: Record<string, unknown> = {};
  for (const { sql_name } of tables.rows) {
    // sql_name is composed from pg_catalog with format('%I.%I'), never from external input.
    const table = await client.query(
      `SELECT count(*)::int AS rows, md5(coalesce(string_agg(value, chr(10) ORDER BY value), '')) AS digest
         FROM (SELECT to_jsonb(t)::text AS value FROM ${sql_name} t) records`,
    );
    manifest[sql_name] = table.rows[0];
  }
  return manifest;
}

async function runInContainer(
  container: StartedPostgreSqlContainer,
  args: string[],
): Promise<string> {
  const result = await container.exec(args);
  if (result.exitCode !== 0) {
    throw new Error(
      `${args[0] ?? 'Docker command'} exited ${String(result.exitCode)}: ${result.output}`,
    );
  }
  return result.output;
}

export async function rehearseErpBackupRestore(
  container: StartedPostgreSqlContainer,
  runtime: string,
  tenantId: string,
  companyId: string,
  migrationsPath: string,
  bootstrapSql: string,
): Promise<void> {
  const base = new URL(container.getConnectionUri());
  const sourceDatabase = base.pathname.slice(1);
  const restored = new URL(base);
  restored.pathname = `/${RESTORED_DATABASE}`;
  const restoredRuntime = new URL(runtime);
  restoredRuntime.pathname = restored.pathname;
  const options = {
    environment: 'test' as const,
    maxConnections: 1,
    connectTimeoutMs: 5_000,
    applicationName: 'phase04a-backup-restore',
  };
  const sourcePool = createManagedPgPool({ ...options, connectionString: base.href });
  const restoredPool = createManagedPgPool({ ...options, connectionString: restored.href });
  const runtimePool = createManagedPgPool({ ...options, connectionString: restoredRuntime.href });
  const snapshot = await sourcePool.connect();
  try {
    await snapshot.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const sourceRole = await snapshot.query(
      "SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname IN ('erp_app_runtime','erp_migrator') ORDER BY rolname",
    );
    expect(sourceRole.rows).toEqual([
      { rolname: 'erp_app_runtime', rolbypassrls: false, rolsuper: false },
      { rolname: 'erp_migrator', rolbypassrls: false, rolsuper: false },
    ]);
    const snap = await snapshot.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    const snapshotId = snap.rows[0]?.id;
    if (!snapshotId) throw new Error('Could not export the source snapshot');
    const dump = [
      'pg_dump',
      '-U',
      'postgres',
      '-d',
      sourceDatabase,
      '--format=custom',
      '--strict-names',
      `--snapshot=${snapshotId}`,
    ];
    await runInContainer(container, [
      ...dump,
      ...schemas.map((schema) => `--schema=${schema}`),
      '--file=' + ERP_ARCHIVE,
    ]);
    await runInContainer(container, [
      ...dump,
      '--table=public._prisma_migrations',
      '--file=' + HISTORY_ARCHIVE,
    ]);
    const erpToc = await runInContainer(container, ['pg_restore', '--list', ERP_ARCHIVE]);
    expect(erpToc).toMatch(/TABLE DATA.*accounting accounts/);
    expect(erpToc).toMatch(/ROW SECURITY.*accounting accounts/);
    const historyToc = await runInContainer(container, ['pg_restore', '--list', HISTORY_ARCHIVE]);
    expect(historyToc).toMatch(/TABLE DATA.*public _prisma_migrations/);

    const sourceCatalog = (await snapshot.query(catalogSql, [schemas])).rows;
    const sourceData = await dataManifest(snapshot);
    await snapshot.query('COMMIT');
    await runInContainer(container, ['createdb', '-U', 'postgres', RESTORED_DATABASE]);
    await restoredPool.query(bootstrapSql);
    for (const archive of [ERP_ARCHIVE, HISTORY_ARCHIVE]) {
      await runInContainer(container, [
        'pg_restore',
        '-U',
        'postgres',
        '-d',
        RESTORED_DATABASE,
        '--exit-on-error',
        archive,
      ]);
    }

    const destination = await restoredPool.connect();
    try {
      expect((await destination.query(catalogSql, [schemas])).rows).toEqual(sourceCatalog);
      expect(await dataManifest(destination)).toEqual(sourceData);
    } finally {
      destination.release();
    }
    const history = await restoredPool.query(
      'SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied FROM public._prisma_migrations ORDER BY migration_name',
    );
    const directories = readdirSync(migrationsPath, { withFileTypes: true })
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .sort();
    expect(directories).toHaveLength(13);
    expect(history.rows).toEqual(
      directories.map((migration_name) => ({
        migration_name,
        checksum: createHash('sha256')
          .update(readFileSync(join(migrationsPath, migration_name, 'migration.sql')))
          .digest('hex'),
        applied: true,
      })),
    );

    const scoped = await runtimePool.connect();
    try {
      expect((await scoped.query('SELECT id FROM accounting.accounts')).rows).toHaveLength(0);
      await scoped.query('BEGIN');
      await scoped.query(
        `SELECT set_config('app.current_tenant_id',$1,true),
          set_config('app.current_scope_level','company',true),
          set_config('app.current_company_id',$2,true)`,
        [tenantId, companyId],
      );
      const visibleCompanies = await scoped.query(
        'SELECT DISTINCT company_id FROM accounting.accounts',
      );
      expect(visibleCompanies.rows).toEqual([{ company_id: companyId }]);
      await expect(scoped.query('SELECT id FROM public._prisma_migrations')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await scoped.query('ROLLBACK');
      scoped.release();
    }
  } finally {
    await snapshot.query('ROLLBACK');
    snapshot.release();
    await Promise.all([sourcePool.end(), restoredPool.end(), runtimePool.end()]);
    await runInContainer(container, ['rm', '-f', '--', ERP_ARCHIVE, HISTORY_ARCHIVE]);
  }
}
