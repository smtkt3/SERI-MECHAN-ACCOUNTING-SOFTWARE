import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { expect } from 'vitest';
import { APPROVED_POSTGRES_SCHEMAS } from '@erp/database';
import { startDisposablePostgres } from './disposable-postgres';
import { startOwnedPostgresRelay } from './owned-postgres-transport.mjs';
import { assertRestoredCatalog, catalogSql, dataManifest } from './financial-backup-rehearsal';
import { postgresCommand } from './private-backup-rehearsal';

interface BranchProbe {
  container: string;
  tenant: string;
  company: string;
  staffId: string;
  branch: string;
  visible: string;
  currency: string;
}

// Only called by the freshly spawned currency API test. Its Auth server is a
// synthetic fixture. No hosted URL, database dump path or real credentials enter here.
export async function checkCountryRecovery(probe: BranchProbe) {
  if (
    process.env.ERP_TEST_BRANCH_RECOVERY !== '1' ||
    !['BDT', 'MYR'].includes(probe.currency) ||
    process.env.ERP_TEST_CURRENCY_REHEARSAL !== probe.currency ||
    process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE
  )
    throw Error('Expected a fresh country rehearsal');
  const schemas = [...APPROVED_POSTGRES_SCHEMAS];
  const database = 'erp_phase07_browser';
  const relay = await startOwnedPostgresRelay(probe.container);
  const source = new Pool({
    host: '127.0.0.1',
    port: relay.port,
    user: 'postgres',
    password: 'local_test_admin_only',
    database,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  async function capture() {
    const db = await source.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {
        rows: [snapshot],
      } = await db.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
      if (!snapshot) throw Error('Missing snapshot');
      const dump = (options: string[]) =>
        postgresCommand(probe.container, [
          'pg_dump',
          '-U',
          'postgres',
          '-d',
          database,
          '--format=custom',
          '--strict-names',
          '--snapshot=' + snapshot.id,
          ...options,
        ]);
      const erp = dump(schemas.map((schema) => '--schema=' + schema));
      const migrations = dump(['--table=public._prisma_migrations']);
      const catalog = (await db.query(catalogSql, [schemas])).rows;
      const data = await dataManifest(db);
      expect(data['accounting.journal_entries']).toMatchObject({ rows: 2 });
      return { erp, migrations, catalog, data };
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  }
  const start = performance.now();
  const copy = await capture().finally(async () => {
    await source.end();
    await relay.close();
  });
  const restoreStart = performance.now();
  const destination = 'erp_country_restored';
  const restored = await startDisposablePostgres(destination);
  const pool = new Pool({
    connectionString: restored.getConnectionUri(),
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  try {
    expect(restored.getId()).not.toBe(probe.container);
    await pool.query(readFileSync('infrastructure/docker/postgres/init-roles.sql', 'utf8'));
    await pool.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN');
    for (const archive of [copy.erp, copy.migrations]) {
      postgresCommand(
        restored.getId(),
        [
          'pg_restore',
          '-U',
          'postgres',
          '-d',
          destination,
          '--exit-on-error',
          '--single-transaction',
        ],
        archive,
      );
    }
    const restoredAt = performance.now();
    const db = await pool.connect();
    try {
      expect(await dataManifest(db)).toEqual(copy.data);
      await assertRestoredCatalog(db, copy.catalog, (await db.query(catalogSql, [schemas])).rows);
      const history = await db.query(
        'SELECT count(*)::int AS applied,bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL) AS clean FROM public._prisma_migrations',
      );
      expect(history.rows[0]?.clean).toBe(true);
      const roles = await db.query(
        "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname='erp_app_runtime'",
      );
      expect(roles.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      const staff = await db.query<{ subject: string }>(
        'SELECT prepared_subject AS subject FROM travel.ticket_documents WHERE id=$1 AND prepared_by=$2',
        [probe.visible, probe.staffId],
      );
      const subject = staff.rows[0]?.subject;
      if (!subject) throw Error('Missing restored synthetic staff identity');
      await db.query('BEGIN READ ONLY');
      await db.query('SET LOCAL ROLE erp_app_runtime');
      expect((await db.query('SELECT id FROM accounting.journal_entries')).rows).toEqual([]);
      await db.query(
        `SELECT set_config('app.current_tenant_id',$1,true),
          set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true),
          set_config('app.current_scope_level','company',true)`,
        [probe.tenant, probe.company, probe.staffId],
      );
      expect((await db.query('SELECT platform.operating_branch() AS branch')).rows).toEqual([
        { branch: probe.branch },
      ]);
      // Runtime uses the ticket register gateway. Its underlying table stays private.
      expect(
        (
          await db.query(
            "SELECT has_table_privilege(current_user,'travel.ticket_documents','SELECT') AS direct",
          )
        ).rows,
      ).toEqual([{ direct: false }]);
      const register = await db.query(
        "SELECT travel.sale_receipt_register($1,'{}'::jsonb) AS result",
        [subject],
      );
      expect(register.rows[0]?.result).toMatchObject({ total: 1, items: [{ id: probe.visible }] });
      expect(
        (
          await db.query(
            'SELECT sum(base_debit)::text AS debit,sum(base_credit)::text AS credit FROM accounting.journal_lines',
          )
        ).rows,
      ).toEqual([{ debit: '380.0000', credit: '380.0000' }]);
      process.stdout.write(
        'COUNTRY_RECOVERY ' +
          JSON.stringify({
            currency: probe.currency,
            schemas: schemas.length,
            tables: Object.keys(copy.data).length,
            migrations: history.rows[0]?.applied,
            captureMs: Math.round(restoreStart - start),
            restoreMs: Math.round(restoredAt - restoreStart),
            verifyMs: Math.round(performance.now() - restoredAt),
          }) +
          '\n',
      );
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  } finally {
    await pool.end();
    await restored.stop();
  }
}
