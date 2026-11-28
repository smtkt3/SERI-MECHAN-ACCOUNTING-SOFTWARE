import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  Prisma,
  probeDatabaseReadiness,
  withTenantTransaction,
  type PrismaClient,
} from '@erp/database';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../..');
const INIT_ROLES_SQL_PATH = resolve(REPO_ROOT, 'infrastructure/docker/postgres/init-roles.sql');
const FIXTURE_SCHEMA = '_phase01c_rls_fixture';
const FIXTURE_TABLE = `${FIXTURE_SCHEMA}.tenant_records`;

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const COMPANY_A = '33333333-3333-4333-8333-333333333333';
const ACTOR_A = '44444444-4444-4444-8444-444444444444';

function isDockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function buildRoleConnectionUrl(
  baseConnectionUrl: string,
  username: string,
  password: string,
): string {
  const parsed = new URL(baseConnectionUrl);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
}

const explicitTestDbUrl = process.env.TEST_DATABASE_URL;
const canRunRealPostgres = Boolean(explicitTestDbUrl) || isDockerAvailable();

describe.runIf(canRunRealPostgres)(
  'Real PostgreSQL 17 Foundation, Role Security, RLS Isolation & Unified Prisma+SQL Integration',
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let migratorPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let concurrentRuntimePool: Pool | null = null;
    let prismaClient: PrismaClient | null = null;

    const getMigratorPool = (): Pool => {
      if (!migratorPool) {
        throw new Error('migratorPool not initialized');
      }
      return migratorPool;
    };
    const getRuntimePool = (): Pool => {
      if (!runtimePool) {
        throw new Error('runtimePool not initialized');
      }
      return runtimePool;
    };
    const getConcurrentRuntimePool = (): Pool => {
      if (!concurrentRuntimePool) {
        throw new Error('concurrentRuntimePool not initialized');
      }
      return concurrentRuntimePool;
    };
    const getPrismaClient = (): PrismaClient => {
      if (!prismaClient) {
        throw new Error('prismaClient not initialized');
      }
      return prismaClient;
    };

    beforeAll(async () => {
      let adminUrl = explicitTestDbUrl;
      if (!adminUrl) {
        container = await new PostgreSqlContainer('postgres:17-alpine')
          .withDatabase('travel_erp_test')
          .withUsername('postgres')
          .withPassword('local_test_admin_only')
          .start();
        adminUrl = container.getConnectionUri();
      }

      const adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'travel-erp-integration-bootstrap-admin',
      });

      try {
        // Execute authoritative 3-role bootstrap SQL strictly as local admin (`postgres`)
        const initRolesSql = readFileSync(INIT_ROLES_SQL_PATH, 'utf8');
        await adminPool.query(initRolesSql);
      } finally {
        await adminPool.end();
      }

      const migratorUrl = buildRoleConnectionUrl(
        adminUrl,
        'erp_migrator',
        'local_dev_migrator_only',
      );
      migratorPool = createManagedPgPool({
        connectionString: migratorUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'travel-erp-integration-migrator',
      });

      // Provision a temporary test-only fixture table strictly for Phase 01C RLS verification
      // (NOT a Phase 02 business table; dropped in afterAll)
      await migratorPool.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMA} CASCADE`);
      await migratorPool.query(`CREATE SCHEMA ${FIXTURE_SCHEMA}`);
      await migratorPool.query(`
        CREATE TABLE ${FIXTURE_TABLE} (
          id uuid PRIMARY KEY,
          tenant_id uuid NOT NULL,
          label text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await migratorPool.query(`ALTER TABLE ${FIXTURE_TABLE} ENABLE ROW LEVEL SECURITY`);
      await migratorPool.query(`ALTER TABLE ${FIXTURE_TABLE} FORCE ROW LEVEL SECURITY`);
      await migratorPool.query(`
        CREATE POLICY tenant_isolation_policy ON ${FIXTURE_TABLE}
          FOR ALL
          TO erp_app_runtime
          USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
          WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
      `);
      await migratorPool.query(`GRANT USAGE ON SCHEMA ${FIXTURE_SCHEMA} TO erp_app_runtime`);
      await migratorPool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${FIXTURE_TABLE} TO erp_app_runtime`,
      );

      // Connect restricted runtime pools strictly as non-superuser NOBYPASSRLS erp_app_runtime
      const runtimeUrl = buildRoleConnectionUrl(
        adminUrl,
        'erp_app_runtime',
        'local_dev_runtime_only',
      );

      // maxConnections: 1 guarantees deterministic physical connection reuse across sequential tests
      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'travel-erp-integration-runtime-single',
      });

      concurrentRuntimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'travel-erp-integration-runtime-concurrent',
      });

      prismaClient = createPrismaClient(runtimePool);
    });

    afterAll(async () => {
      if (prismaClient) {
        await prismaClient.$disconnect();
      }
      if (runtimePool) {
        await runtimePool.end();
      }
      if (concurrentRuntimePool) {
        await concurrentRuntimePool.end();
      }
      if (migratorPool) {
        await migratorPool.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMA} CASCADE`).catch(() => {
          // Best-effort fixture cleanup
        });
        await migratorPool.end();
      }
      if (container) {
        await container.stop();
      }
    });

    it('reports SELECT 1 database readiness as UP using the restricted runtime role', async () => {
      const probe = await probeDatabaseReadiness({
        pool: getRuntimePool(),
        isConfigured: true,
      });

      expect(probe.status).toBe('up');
      expect(probe.required).toBe(true);
      expect(typeof probe.latencyMs).toBe('number');
    });

    it('verifies erp_app_runtime is NOSUPERUSER, NOBYPASSRLS, and denied unauthorized DDL (HIGH-01)', async () => {
      const roleCheck = await getMigratorPool().query<{
        rolcanlogin: boolean;
        rolsuper: boolean;
        rolbypassrls: boolean;
        public_db_connect: boolean;
        public_schema_create: boolean;
      }>(`
        SELECT
          r.rolcanlogin,
          r.rolsuper,
          r.rolbypassrls,
          has_database_privilege('public', current_database(), 'CONNECT') AS public_db_connect,
          has_schema_privilege('public', 'public', 'CREATE') AS public_schema_create
        FROM pg_roles r
        WHERE r.rolname = 'erp_app_runtime'
      `);

      expect(roleCheck.rows[0]).toEqual({
        rolcanlogin: true,
        rolsuper: false,
        rolbypassrls: false,
        public_db_connect: false,
        public_schema_create: false,
      });

      await expect(
        getRuntimePool().query('CREATE SCHEMA unauthorized_runtime_schema'),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        getRuntimePool().query('CREATE TABLE public.unauthorized_runtime_table (id int)'),
      ).rejects.toThrow(/permission denied/i);
    });

    it('verifies transaction commit, transaction rollback, and guaranteed client release across connection reuse', async () => {
      const pool = getRuntimePool();
      const committedId = randomUUID();
      const rolledBackId = randomUUID();

      await withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
        await client.query(
          `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1, $2, $3)`,
          [committedId, TENANT_A, 'committed-row'],
        );
      });

      await expect(
        withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
          await client.query(
            `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1, $2, $3)`,
            [rolledBackId, TENANT_A, 'rolled-back-row'],
          );
          throw new Error('Simulated ledger rule violation');
        }),
      ).rejects.toThrow('Simulated ledger rule violation');

      // Run 8 sequential transactions on maxConnections: 1 to prove zero client leaks
      for (let i = 0; i < 8; i += 1) {
        const res = await withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
          const q = await client.query<{ n: number }>('SELECT $1::int AS n', [i]);
          return q.rows[0]?.n;
        });
        expect(res).toBe(i);
      }

      const verifyRows = await withTenantTransaction(
        pool,
        { tenantId: TENANT_A },
        async (client) => {
          const q = await client.query<{ id: string }>(
            `SELECT id FROM ${FIXTURE_TABLE} WHERE id = ANY($1::uuid[])`,
            [[committedId, rolledBackId]],
          );
          return q.rows.map((r) => r.id);
        },
      );

      expect(verifyRows).toEqual([committedId]);
    });

    it('binds SET LOCAL tenant/company/actor context and cleans up on the exact reused backend PID after commit and rollback', async () => {
      const pool = getRuntimePool();
      const txResult = await withTenantTransaction(
        pool,
        { tenantId: TENANT_A, companyId: COMPANY_A, actorId: ACTOR_A },
        async (client) => {
          const res = await client.query<{
            pid: number;
            tenant: string;
            company: string;
            actor: string;
          }>(`
            SELECT
              pg_backend_pid() AS pid,
              current_setting('app.current_tenant_id', true) AS tenant,
              current_setting('app.current_company_id', true) AS company,
              current_setting('app.current_actor_id', true) AS actor
          `);
          return res.rows[0];
        },
      );

      expect(txResult?.tenant).toBe(TENANT_A);
      expect(txResult?.company).toBe(COMPANY_A);
      expect(txResult?.actor).toBe(ACTOR_A);

      // Reused single connection after COMMIT must have empty tenant settings
      const afterCommit = await pool.query<{
        pid: number;
        tenant: string | null;
        company: string | null;
        actor: string | null;
      }>(`
        SELECT
          pg_backend_pid() AS pid,
          current_setting('app.current_tenant_id', true) AS tenant,
          current_setting('app.current_company_id', true) AS company,
          current_setting('app.current_actor_id', true) AS actor
      `);
      expect(afterCommit.rows[0]?.pid).toBe(txResult?.pid);
      expect(afterCommit.rows[0]?.tenant ?? '').toBe('');
      expect(afterCommit.rows[0]?.company ?? '').toBe('');
      expect(afterCommit.rows[0]?.actor ?? '').toBe('');

      // Force a rollback and verify reused single connection STILL has empty tenant settings
      await expect(
        withTenantTransaction(pool, { tenantId: TENANT_B }, async () => {
          throw new Error('Force rollback check');
        }),
      ).rejects.toThrow('Force rollback check');

      const afterRollback = await pool.query<{ pid: number; tenant: string | null }>(`
        SELECT pg_backend_pid() AS pid, current_setting('app.current_tenant_id', true) AS tenant
      `);
      expect(afterRollback.rows[0]?.pid).toBe(txResult?.pid);
      expect(afterRollback.rows[0]?.tenant ?? '').toBe('');
    });

    it('enforces concurrent transaction isolation across parallel Tenant A and Tenant B transactions', async () => {
      const concurrentPool = getConcurrentRuntimePool();
      const [resultA, resultB] = await Promise.all([
        withTenantTransaction(concurrentPool, { tenantId: TENANT_A }, async (client) => {
          await client.query('SELECT pg_sleep(0.05)');
          const res = await client.query<{ tenant: string; pid: number }>(
            `SELECT current_setting('app.current_tenant_id', true) AS tenant, pg_backend_pid() AS pid`,
          );
          return res.rows[0];
        }),
        withTenantTransaction(concurrentPool, { tenantId: TENANT_B }, async (client) => {
          await client.query('SELECT pg_sleep(0.05)');
          const res = await client.query<{ tenant: string; pid: number }>(
            `SELECT current_setting('app.current_tenant_id', true) AS tenant, pg_backend_pid() AS pid`,
          );
          return res.rows[0];
        }),
      ]);

      expect(resultA?.tenant).toBe(TENANT_A);
      expect(resultB?.tenant).toBe(TENANT_B);
      expect(resultA?.pid).not.toBe(resultB?.pid);
    });

    it('enforces strict RLS tenant isolation under erp_app_runtime (no cross-tenant read/insert/update/delete, no missing-context leakage)', async () => {
      const pool = getRuntimePool();
      const recA = randomUUID();
      const recB = randomUUID();

      await withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
        await client.query(
          `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1, $2, $3)`,
          [recA, TENANT_A, 'tenant-a-secret'],
        );
      });

      await withTenantTransaction(pool, { tenantId: TENANT_B }, async (client) => {
        await client.query(
          `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1, $2, $3)`,
          [recB, TENANT_B, 'tenant-b-secret'],
        );
      });

      // 1. Tenant A cannot INSERT a row owned by Tenant B (RLS WITH CHECK blocks it)
      await expect(
        withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
          await client.query(
            `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1, $2, $3)`,
            [randomUUID(), TENANT_B, 'spoofed-tenant-b-insert'],
          );
        }),
      ).rejects.toThrow(/row-level security policy/i);

      // 2. Tenant A cannot READ, UPDATE, or DELETE Tenant B's record
      await withTenantTransaction(pool, { tenantId: TENANT_A }, async (client) => {
        const readRes = await client.query<{ id: string; tenant_id: string }>(
          `SELECT id, tenant_id FROM ${FIXTURE_TABLE} WHERE id IN ($1, $2)`,
          [recA, recB],
        );
        expect(readRes.rows).toHaveLength(1);
        expect(readRes.rows[0]?.id).toBe(recA);

        const updateRes = await client.query(
          `UPDATE ${FIXTURE_TABLE} SET label = 'tampered' WHERE id = $1`,
          [recB],
        );
        expect(updateRes.rowCount).toBe(0);

        const deleteRes = await client.query(`DELETE FROM ${FIXTURE_TABLE} WHERE id = $1`, [recB]);
        expect(deleteRes.rowCount).toBe(0);
      });

      // 3. Missing tenant context on the reused connection exposes ZERO protected rows
      const noContextRes = await pool.query(`SELECT id FROM ${FIXTURE_TABLE}`);
      expect(noContextRes.rows).toHaveLength(0);

      // 4. Tenant B confirms its record is completely intact and unmodified
      await withTenantTransaction(pool, { tenantId: TENANT_B }, async (client) => {
        const verifyB = await client.query<{ id: string; label: string }>(
          `SELECT id, label FROM ${FIXTURE_TABLE} WHERE id = $1`,
          [recB],
        );
        expect(verifyB.rows).toEqual([{ id: recB, label: 'tenant-b-secret' }]);
      });
    });

    it('executes unified Prisma 7 (@prisma/adapter-pg) and native SQL inside ONE shared PostgreSQL transaction & RLS context', async () => {
      const pool = getRuntimePool();
      const unifiedRecordId = randomUUID();

      const observed = await executeUnifiedPrismaTenantTransaction(
        getPrismaClient(),
        { tenantId: TENANT_A, companyId: COMPANY_A, actorId: ACTOR_A },
        async (tx) => {
          // Operation 1: Prisma tagged template ($queryRaw) inspecting backend PID, transaction ID, and SET LOCAL context
          const prismaMeta = await tx.$queryRaw<
            { pid: number; txid: string; tenant: string; company: string }[]
          >(Prisma.sql`
            SELECT
              pg_backend_pid() AS pid,
              pg_current_xact_id()::text AS txid,
              current_setting('app.current_tenant_id', true) AS tenant,
              current_setting('app.current_company_id', true) AS company
          `);

          // Operation 2: Parameterised native SQL write through the exact same interactive tx
          await tx.$executeRawUnsafe(
            `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1::uuid, $2::uuid, $3)`,
            unifiedRecordId,
            TENANT_A,
            'prisma-native-unified',
          );

          // Operation 3: Parameterised native SQL read verifying same PID, same xact_id, and visibility of write
          const nativeCheck = await tx.$queryRawUnsafe<
            { pid: number; txid: string; tenant: string; found_count: string }[]
          >(
            `SELECT
               pg_backend_pid() AS pid,
               pg_current_xact_id()::text AS txid,
               current_setting('app.current_tenant_id', true) AS tenant,
               (SELECT count(*)::text FROM ${FIXTURE_TABLE} WHERE id = $1::uuid) AS found_count`,
            unifiedRecordId,
          );

          return {
            prismaMeta: prismaMeta[0],
            nativeCheck: nativeCheck[0],
          };
        },
      );

      expect(observed.prismaMeta?.tenant).toBe(TENANT_A);
      expect(observed.prismaMeta?.company).toBe(COMPANY_A);
      expect(observed.nativeCheck?.tenant).toBe(TENANT_A);
      expect(observed.nativeCheck?.pid).toBe(observed.prismaMeta?.pid);
      expect(observed.nativeCheck?.txid).toBe(observed.prismaMeta?.txid);
      expect(observed.nativeCheck?.found_count).toBe('1');

      // Context MUST NOT leak on the reused connection after unified Prisma transaction finishes
      const postLeakCheck = await pool.query<{ tenant: string | null }>(
        `SELECT current_setting('app.current_tenant_id', true) AS tenant`,
      );
      expect(postLeakCheck.rows[0]?.tenant ?? '').toBe('');
    });

    it('atomically rolls back BOTH Prisma and native SQL writes on failure in executeUnifiedPrismaTenantTransaction', async () => {
      const pool = getRuntimePool();
      const firstId = randomUUID();
      const secondId = randomUUID();

      await expect(
        executeUnifiedPrismaTenantTransaction(
          getPrismaClient(),
          { tenantId: TENANT_A },
          async (tx) => {
            await tx.$executeRaw(
              Prisma.sql`INSERT INTO _phase01c_rls_fixture.tenant_records (id, tenant_id, label) VALUES (${firstId}::uuid, ${TENANT_A}::uuid, 'prisma-op-1')`,
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO ${FIXTURE_TABLE} (id, tenant_id, label) VALUES ($1::uuid, $2::uuid, $3)`,
              secondId,
              TENANT_A,
              'native-sql-op-2',
            );
            throw new Error('Simulated mid-transaction failure after both operations');
          },
        ),
      ).rejects.toThrow('Simulated mid-transaction failure after both operations');

      // Neither write may survive, and context must not leak
      const afterFailLeak = await pool.query<{ tenant: string | null }>(
        `SELECT current_setting('app.current_tenant_id', true) AS tenant`,
      );
      expect(afterFailLeak.rows[0]?.tenant ?? '').toBe('');

      const remaining = await withTenantTransaction(
        pool,
        { tenantId: TENANT_A },
        async (client) => {
          const res = await client.query<{ id: string }>(
            `SELECT id FROM ${FIXTURE_TABLE} WHERE id = ANY($1::uuid[])`,
            [[firstId, secondId]],
          );
          return res.rows;
        },
      );
      expect(remaining).toHaveLength(0);
    });

    it('handles unreachable PostgreSQL connections cleanly without crashing and sanitizes errors', async () => {
      const brokenPool = createManagedPgPool({
        connectionString: 'postgresql://erp_app_runtime:invalid@127.0.0.1:59998/travel_erp_test',
        environment: 'production',
        maxConnections: 1,
        connectTimeoutMs: 500,
        applicationName: 'travel-erp-integration-broken-probe',
      });

      try {
        const probe = await probeDatabaseReadiness({
          pool: brokenPool,
          isConfigured: true,
          timeoutMs: 1_000,
          sanitizeErrors: true,
        });
        expect(probe.status).toBe('down');
        expect(probe.detail).toBe('PostgreSQL connectivity check failed.');
        expect(probe.detail).not.toContain('59998');

        await expect(
          withTenantTransaction(brokenPool, { tenantId: TENANT_A }, async () => 'unreachable'),
        ).rejects.toThrow();
      } finally {
        await brokenPool.end();
      }
    });
  },
);
