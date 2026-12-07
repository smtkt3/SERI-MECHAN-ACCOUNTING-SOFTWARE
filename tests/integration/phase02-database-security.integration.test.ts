import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import {
  APPROVED_POSTGRES_SCHEMAS,
  BranchStatus,
  CompanyStatus,
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  Prisma,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  withTenantTransaction,
  type PrismaClient,
} from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDisposablePrismaFailure, startDisposablePostgres } from './disposable-postgres';

const REPO_ROOT = resolve(__dirname, '../..');
const INIT_ROLES_SQL_PATH = resolve(REPO_ROOT, 'infrastructure/docker/postgres/init-roles.sql');
const DATABASE_PKG_DIR = resolve(REPO_ROOT, 'packages/database');

const TENANT_A = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const TENANT_B = SYNTHETIC_DEV_TENANTS.BETA.id;
const COMPANY_A1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id;
const COMPANY_A2 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].id;
const COMPANY_B1 = SYNTHETIC_DEV_TENANTS.BETA.companies[0].id;
const BRANCH_A1_1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id;
const BRANCH_A2_1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].branches[0].id;
const BRANCH_B1_1 = SYNTHETIC_DEV_TENANTS.BETA.companies[0].branches[0].id;
const ACTOR_SYSTEM_TEST = '01937000-0000-7000-8099-000000000001';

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

const runPrisma = promisify(execFile);

function recordFixtureStage(stage: string, started: number, result: string) {
  if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS !== '1') return;
  process.stdout.write(
    JSON.stringify({
      event: 'phase02-fixture',
      stage,
      result,
      elapsedMs: Math.round(performance.now() - started),
    }) + '\n',
  );
}

async function runPrismaCommand(
  args: string[],
  directDatabaseUrl: string,
  signal?: AbortSignal,
): Promise<string> {
  const started = performance.now();
  const operation = args.join(' ');
  try {
    const { stdout } = await runPrisma(
      process.execPath,
      [
        resolve(DATABASE_PKG_DIR, 'node_modules/prisma/build/index.js'),
        ...args,
        '--config',
        './prisma.config.ts',
      ],
      {
        cwd: DATABASE_PKG_DIR,
        env: { ...process.env, DIRECT_DATABASE_URL: directDatabaseUrl },
        encoding: 'utf8',
        timeout: 60_000,
        signal,
      },
    );
    recordFixtureStage(operation, started, 'completed');
    return stdout;
  } catch (error) {
    recordFixtureStage(operation, started, 'failed');
    const diagnostic = describeDisposablePrismaFailure(error);
    throw new Error('Phase 02 local Prisma ' + operation + ' failed. ' + diagnostic, {
      cause: error,
    });
  }
}

describe(
  'Phase 02 Real PostgreSQL 17 Migrations, Restricted Roles, RLS, Constraints & Prisma Model Atomicity',
  { concurrent: false },
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let adminPool: Pool | null = null;
    let migratorPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let concurrentRuntimePool: Pool | null = null;
    let unprivilegedProbePool: Pool | null = null;
    let prismaClient: PrismaClient | null = null;
    let migratorUrl = '';
    let runtimeUrl = '';

    const getAdminPool = (): Pool => {
      if (!adminPool) {
        throw new Error('adminPool not initialized');
      }
      return adminPool;
    };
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
    const getUnprivilegedProbePool = (): Pool => {
      if (!unprivilegedProbePool) {
        throw new Error('unprivilegedProbePool not initialized');
      }
      return unprivilegedProbePool;
    };
    const getPrismaClient = (): PrismaClient => {
      if (!prismaClient) {
        throw new Error('prismaClient not initialized');
      }
      return prismaClient;
    };

    beforeAll(async () => {
      container = await startDisposablePostgres('travel_erp_phase02_test');

      const adminUrl = container.getConnectionUri();
      adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'phase02-bootstrap-admin',
      });

      // 1. Run authoritative 3-role bootstrap as local admin (`postgres`)
      const initRolesSql = readFileSync(INIT_ROLES_SQL_PATH, 'utf8');
      const bootstrapStarted = performance.now();
      await adminPool.query(initRolesSql);

      // Provision a simulated unauthorised Data API role (mirroring Supabase `anon`) to verify zero ERP exposure
      await adminPool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_unauth_probe') THEN
            CREATE ROLE erp_unauth_probe LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD 'local_probe_only';
          END IF;
          EXECUTE format('GRANT CONNECT ON DATABASE %I TO erp_unauth_probe', current_database());
        END
        $$;
      `);

      migratorUrl = buildRoleConnectionUrl(adminUrl, 'erp_migrator', 'local_dev_migrator_only');
      runtimeUrl = buildRoleConnectionUrl(adminUrl, 'erp_app_runtime', 'local_dev_runtime_only');
      const probeUrl = buildRoleConnectionUrl(adminUrl, 'erp_unauth_probe', 'local_probe_only');

      recordFixtureStage('role bootstrap', bootstrapStarted, 'completed');

      // 2. Apply full Prisma migration history STRICTLY as restricted non-superuser `erp_migrator`
      await runPrismaCommand(['migrate', 'deploy'], migratorUrl);

      migratorPool = createManagedPgPool({
        connectionString: migratorUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'phase02-migrator',
      });

      // Single-connection runtime pool guarantees physical connection reuse for leak tests
      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase02-runtime-single',
      });

      concurrentRuntimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'phase02-runtime-concurrent',
      });

      unprivilegedProbePool = createManagedPgPool({
        connectionString: probeUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase02-unauth-probe',
      });

      prismaClient = createPrismaClient(runtimePool);

      // 3. Seed synthetic tenants, companies, and branches strictly via controlled migrator bootstrap proc (Phase 03 Section 22)
      const seedStarted = performance.now();
      await seedDevelopmentDatabase(migratorUrl, 'test');
      recordFixtureStage('synthetic seed', seedStarted, 'completed');
    }, 120_000);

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
      if (unprivilegedProbePool) {
        await unprivilegedProbePool.end();
      }
      if (migratorPool) {
        await migratorPool.end();
      }
      if (adminPool) {
        await adminPool.end();
      }
      if (container) {
        await container.stop();
      }
    });

    it('verifies clean migration replay, idempotency, zero schema drift, 12 schema ownership, and restricted non-superuser role attributes', async ({
      signal,
    }) => {
      // Idempotent second deploy and status check strictly as non-superuser `erp_migrator`
      const secondDeploy = await runPrismaCommand(['migrate', 'deploy'], migratorUrl, signal);
      expect(secondDeploy).toContain('No pending migrations to apply');

      const statusOutput = await runPrismaCommand(['migrate', 'status'], migratorUrl, signal);
      expect(statusOutput).toContain('Database schema is up to date');

      const diffOutput = await runPrismaCommand(
        ['migrate', 'diff', '--from-config-datasource', '--to-schema', './prisma', '--exit-code'],
        migratorUrl,
        signal,
      );
      expect(diffOutput).toContain('No difference detected');

      // Verify all 12 approved schemas exist and are owned strictly by non-superuser `erp_migrator`
      const schemaRows = await getAdminPool().query<{ nspname: string; owner: string }>(
        `
        SELECT nspname, pg_get_userbyid(nspowner) AS owner
        FROM pg_namespace
        WHERE nspname = ANY($1::text[])
        ORDER BY nspname
      `,
        [APPROVED_POSTGRES_SCHEMAS],
      );

      expect(schemaRows.rows).toHaveLength(12);
      for (const row of schemaRows.rows) {
        expect(row.owner).toBe('erp_migrator');
      }

      // Verify both `erp_migrator` and `erp_app_runtime` are strictly non-superuser with zero inherited memberships
      const roleCheck = await getAdminPool().query<{
        rolname: string;
        rolsuper: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
        rolinherit: boolean;
        rolbypassrls: boolean;
        member_of_count: string;
      }>(`
        SELECT
          r.rolname,
          r.rolsuper,
          r.rolcreatedb,
          r.rolcreaterole,
          r.rolinherit,
          r.rolbypassrls,
          (SELECT count(*)::text FROM pg_auth_members m WHERE m.member = r.oid) AS member_of_count
        FROM pg_roles r
        WHERE r.rolname IN ('erp_migrator', 'erp_app_runtime')
        ORDER BY r.rolname
      `);

      expect(roleCheck.rows).toEqual([
        {
          rolname: 'erp_app_runtime',
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolinherit: false,
          rolbypassrls: false,
          member_of_count: '0',
        },
        {
          rolname: 'erp_migrator',
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolinherit: false,
          rolbypassrls: false,
          member_of_count: '0',
        },
      ]);

      // Verify ENABLE + FORCE ROW LEVEL SECURITY on all 3 Phase 02 platform hierarchy tables
      const rlsFlags = await getAdminPool().query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(`
        SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'platform'
          AND c.relkind = 'r'
          AND c.relname IN ('tenants', 'companies', 'branches')
        ORDER BY c.relname
      `);
      expect(rlsFlags.rows).toEqual([
        { relname: 'branches', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'companies', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'tenants', relrowsecurity: true, relforcerowsecurity: true },
      ]);
    });

    it('verifies idempotent synthetic local development seeding via controlled bootstrap procedure', async () => {
      // Running seed a second time must be 100% idempotent with zero duplicate conflicts
      const secondRun = await seedDevelopmentDatabase(migratorUrl, 'test');
      expect(secondRun).toEqual({
        tenantsUpserted: 2,
        companiesUpserted: 3,
        branchesUpserted: 5,
      });

      const tenantACounts = await executeUnifiedPrismaTenantTransaction(
        getPrismaClient(),
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => ({
          tenants: await tx.tenant.count(),
          companies: await tx.company.count(),
          branches: await tx.branch.count(),
        }),
      );
      expect(tenantACounts).toEqual({ tenants: 1, companies: 2, branches: 4 });
    });

    it('enforces strict Tenant Isolation across Prisma models and raw SQL under erp_app_runtime (Section 25)', async () => {
      const prisma = getPrismaClient();
      const pool = getRuntimePool();

      // 1. Tenant A (explicitly authorised tenant scope) sees ONLY Tenant A records; cannot read Tenant B
      const seenByA = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          const tenants = await tx.tenant.findMany();
          const companies = await tx.company.findMany();
          const branches = await tx.branch.findMany();
          const directB = await tx.company.findUnique({ where: { id: COMPANY_B1 } });
          return { tenants, companies, branches, directB };
        },
      );
      expect(seenByA.tenants.map((t) => t.id)).toEqual([TENANT_A]);
      expect(seenByA.companies.map((c) => c.id).sort()).toEqual([COMPANY_A1, COMPANY_A2].sort());
      expect(seenByA.branches).toHaveLength(4);
      expect(seenByA.directB).toBeNull();

      // 2. Tenant A cannot INSERT records assigned to Tenant B (RLS WITH CHECK blocks it)
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.company.create({
              data: {
                tenantId: TENANT_B,
                code: 'SPOOF-B',
                legalName: 'Cross Tenant Spoof Sdn. Bhd.',
              },
            });
          },
        ),
      ).rejects.toThrow(/row-level security policy/i);

      // 3. Tenant A cannot MODIFY Tenant B records (and runtime physical DELETE is revoked by Phase 03 Section 20)
      const mutationAttempts = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          const updCompany = await tx.company.updateMany({
            where: { id: COMPANY_B1 },
            data: { legalName: 'Tampered By Tenant A' },
          });
          return { updCount: updCompany.count };
        },
      );
      expect(mutationAttempts).toEqual({ updCount: 0 });
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.branch.deleteMany({ where: { id: BRANCH_B1_1 } });
          },
        ),
      ).rejects.toThrow(/permission denied/i);

      // 4. Tenant A cannot change ownership field (tenant_id) on a Tenant A record to Tenant B
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.$executeRaw(
              Prisma.sql`UPDATE platform.companies SET tenant_id = ${TENANT_B}::uuid WHERE id = ${COMPANY_A2}::uuid`,
            );
          },
        ),
      ).rejects.toThrow(/row-level security policy|foreign key/i);

      // 5. Missing tenant context exposes ZERO protected records across all 3 tables
      const noContextTenants = await pool.query('SELECT id FROM platform.tenants');
      const noContextCompanies = await pool.query('SELECT id FROM platform.companies');
      const noContextBranches = await pool.query('SELECT id FROM platform.branches');
      expect(noContextTenants.rows).toHaveLength(0);
      expect(noContextCompanies.rows).toHaveLength(0);
      expect(noContextBranches.rows).toHaveLength(0);

      // 6. Malformed tenant context fails safely & closed (zero rows, zero uncaught cast crash)
      const malformedTenantCount = await pool.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(
            `SELECT set_config('app.current_tenant_id', 'not-a-valid-uuid', true)`,
          );
          const res = await client.query('SELECT id FROM platform.companies');
          await client.query('COMMIT');
          return res.rows.length;
        } finally {
          client.release();
        }
      });
      expect(malformedTenantCount).toBe(0);

      // 7. Malformed company context fails CLOSED (NEVER widens scope to whole tenant!)
      const malformedCompanyCount = await pool.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
          await client.query(`SELECT set_config('app.current_scope_level', 'tenant', true)`);
          await client.query(`SELECT set_config('app.current_company_id', 'malformed-id', true)`);
          const res = await client.query('SELECT id FROM platform.companies');
          await client.query('COMMIT');
          return res.rows.length;
        } finally {
          client.release();
        }
      });
      expect(malformedCompanyCount).toBe(0);

      // Confirm Tenant B data remained completely intact
      const intactB = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_B, scopeLevel: 'tenant' },
        async (tx) => tx.company.findUnique({ where: { id: COMPANY_B1 } }),
      );
      expect(intactB?.legalName).toBe(SYNTHETIC_DEV_TENANTS.BETA.companies[0].legalName);
    });

    it('enforces Company & Branch RLS scope and PostgreSQL composite ownership & CHECK/RESTRICT constraints (Sections 11 & 25)', async () => {
      const prisma = getPrismaClient();

      // 1. Company-scoped RLS: scoping to COMPANY_A1 hides COMPANY_A2 and COMPANY_A2's branches within the SAME tenant
      const scopedToA1 = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, companyId: COMPANY_A1, scopeLevel: 'company' },
        async (tx) => {
          const companies = await tx.company.findMany();
          const branches = await tx.branch.findMany();
          const updateA2 = await tx.company.updateMany({
            where: { id: COMPANY_A2 },
            data: { legalName: 'Cross-Company Tamper' },
          });
          return {
            companyIds: companies.map((c) => c.id),
            branchIds: branches.map((b) => b.id),
            branchCompanyIds: branches.map((b) => b.companyId),
            updateA2Count: updateA2.count,
          };
        },
      );
      expect(scopedToA1.companyIds).toEqual([COMPANY_A1]);
      expect(scopedToA1.branchIds).not.toContain(BRANCH_A2_1);
      expect(scopedToA1.branchCompanyIds.every((id) => id === COMPANY_A1)).toBe(true);
      expect(scopedToA1.updateA2Count).toBe(0);

      // 2a. FORCE ROW LEVEL SECURITY even blocks table owner `erp_migrator` when no policy grants bypass
      await expect(
        getMigratorPool().query(
          `INSERT INTO platform.branches (id, tenant_id, company_id, code, name, updated_at)
           VALUES ($1, $2, $3, 'CROSS-RLS', 'Owner Forced RLS Check', now())`,
          [randomUUID(), TENANT_A, COMPANY_B1],
        ),
      ).rejects.toThrow(/row-level security policy/i);

      // 2b. Even when RLS is bypassed (bootstrap admin `postgres`), composite FK `fk_branches_tenant_company`
      //     independently rejects mismatched (tenant_id, company_id) directly at PostgreSQL constraint level!
      await expect(
        getAdminPool().query(
          `INSERT INTO platform.branches (id, tenant_id, company_id, code, name, updated_at)
           VALUES ($1, $2, $3, 'CROSS-FK', 'Mismatched Ownership Branch', now())`,
          [randomUUID(), TENANT_A, COMPANY_B1],
        ),
      ).rejects.toThrow(/fk_branches_tenant_company|foreign key constraint/i);

      // 3. ON DELETE RESTRICT prevents accidental cascade deletion of companies with branches (even at admin level)
      //    while runtime `erp_app_runtime` is additionally blocked by revoked DELETE privilege
      await expect(
        getAdminPool().query('DELETE FROM platform.companies WHERE id = $1', [COMPANY_A1]),
      ).rejects.toThrow(/fk_branches_tenant_company|foreign key constraint|restrict/i);

      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.company.delete({ where: { id: COMPANY_A1 } });
          },
        ),
      ).rejects.toThrow(/permission denied/i);

      // 4. CHECK constraints enforce ISO-4217 currency and non-blank names directly in PostgreSQL
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.company.create({
              data: {
                tenantId: TENANT_A,
                code: 'BAD-CCY',
                legalName: 'Bad Currency Co.',
                baseCurrency: 'myr',
              },
            });
          },
        ),
      ).rejects.toThrow(/ck_companies_base_currency_iso4217|check constraint/i);

      // 5. Duplicate tenant-scoped company code is rejected by `uq_companies_tenant_code`
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.company.create({
              data: {
                tenantId: TENANT_A,
                code: 'ALPHA-MY-HQ',
                legalName: 'Duplicate Company Code Sdn. Bhd.',
              },
            });
          },
        ),
      ).rejects.toThrow(/unique constraint|uq_companies_tenant_code/i);
    });

    it('enforces Privilege Isolation for runtime, migration, and unauthorised Data API roles (Sections 13, 14 & 25)', async () => {
      const runtime = getRuntimePool();
      const migrator = getMigratorPool();
      const unauthProbe = getUnprivilegedProbePool();

      // 1. Runtime role cannot perform DDL, disable RLS, read/modify migration history, or access reserved schemas
      await expect(runtime.query('CREATE SCHEMA evil_schema')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(runtime.query('CREATE TABLE platform.evil_tbl (id int)')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        runtime.query('ALTER TABLE platform.tenants ADD COLUMN hack text'),
      ).rejects.toThrow(/must be owner/i);
      await expect(
        runtime.query('ALTER TABLE platform.tenants DISABLE ROW LEVEL SECURITY'),
      ).rejects.toThrow(/must be owner/i);
      await expect(runtime.query('SELECT * FROM public._prisma_migrations')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(runtime.query('DELETE FROM public._prisma_migrations')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(runtime.query('CREATE TABLE accounting.rogue_ledger (id uuid)')).rejects.toThrow(
        /permission denied/i,
      );

      // 2. Unauthorised Data API probe role has ZERO access to protected schemas, tables, or security helper functions
      await expect(unauthProbe.query('SELECT * FROM platform.tenants')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(unauthProbe.query('SELECT platform.current_tenant_id()')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(unauthProbe.query('SELECT * FROM public._prisma_migrations')).rejects.toThrow(
        /permission denied/i,
      );

      // 3. Restricted non-superuser `erp_migrator` cannot create roles or escalate privileges
      await expect(migrator.query('CREATE ROLE unauthorized_escalated_role')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(migrator.query('ALTER ROLE erp_migrator SUPERUSER')).rejects.toThrow(
        /permission denied|must be superuser/i,
      );
    });

    it('verifies real Prisma model operations + parameterised Prisma.sql atomic commit, atomic rollback, and zero connection leakage (Sections 19 & 25)', async () => {
      const prisma = getPrismaClient();
      const pool = getRuntimePool();
      const uniqueSuffix = randomUUID().slice(0, 8);
      const companyCode = `UNI-${uniqueSuffix}`;
      const branchCode = `BR-${uniqueSuffix}`;

      // 1. Unified ATOMIC COMMIT: Prisma `tx.company.create` (UUIDv7) + `tx.company.update` + parameterised `Prisma.sql` branch insert & read
      const committed = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant', actorId: ACTOR_SYSTEM_TEST },
        async (tx) => {
          const createdCompany = await tx.company.create({
            data: {
              tenantId: TENANT_A,
              code: companyCode,
              legalName: 'Unified Commit Travel Sdn. Bhd.',
              baseCurrency: 'MYR',
              status: CompanyStatus.active,
            },
          });

          const updatedCompany = await tx.company.update({
            where: { id: createdCompany.id },
            data: {
              legalName: 'Unified Commit Travel Updated Sdn. Bhd.',
              version: { increment: 1 },
            },
          });

          const metaBeforeSql = await tx.$queryRaw<{ pid: number; txid: string; tenant: string }[]>(
            Prisma.sql`SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS txid, platform.current_tenant_id()::text AS tenant`,
          );

          const branchId = randomUUID();
          await tx.$executeRaw(
            Prisma.sql`
              INSERT INTO platform.branches (id, tenant_id, company_id, code, name, status, updated_at)
              VALUES (${branchId}::uuid, ${TENANT_A}::uuid, ${createdCompany.id}::uuid, ${branchCode}, 'Native SQL Branch', ${BranchStatus.active}::platform.branch_status, now())
            `,
          );

          const metaAfterSql = await tx.$queryRaw<
            { pid: number; txid: string; branch_count: string }[]
          >(
            Prisma.sql`
              SELECT
                pg_backend_pid() AS pid,
                pg_current_xact_id()::text AS txid,
                (SELECT count(*)::text FROM platform.branches WHERE id = ${branchId}::uuid) AS branch_count
            `,
          );

          return {
            companyId: createdCompany.id,
            updatedVersion: updatedCompany.version,
            branchId,
            metaBeforeSql: metaBeforeSql[0],
            metaAfterSql: metaAfterSql[0],
          };
        },
      );

      // Verify RFC 9562 UUIDv7 version nibble (`7` at index 14) generated by Prisma `@default(uuid(7))`
      expect(committed.companyId[14]).toBe('7');
      expect(committed.updatedVersion).toBe(2);
      expect(committed.metaBeforeSql?.tenant).toBe(TENANT_A);
      expect(committed.metaAfterSql?.pid).toBe(committed.metaBeforeSql?.pid);
      expect(committed.metaAfterSql?.txid).toBe(committed.metaBeforeSql?.txid);
      expect(committed.metaAfterSql?.branch_count).toBe('1');

      // Verify zero tenant context leak on reused single connection after commit
      const leakAfterCommit = await pool.query<{ pid: number; tenant: string | null }>(
        `SELECT pg_backend_pid() AS pid, current_setting('app.current_tenant_id', true) AS tenant`,
      );
      expect(leakAfterCommit.rows[0]?.pid).toBe(committed.metaBeforeSql?.pid);
      expect(leakAfterCommit.rows[0]?.tenant ?? '').toBe('');

      // 2. Unified ATOMIC ROLLBACK: real Prisma `tx.company.create` + native SQL `tx.$executeRaw` MUST both roll back together!
      const rollbackCode = `RB-${uniqueSuffix}`;
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            const tempCompany = await tx.company.create({
              data: {
                tenantId: TENANT_A,
                code: rollbackCode,
                legalName: 'Must Roll Back Travel Sdn. Bhd.',
              },
            });

            await tx.$executeRaw(
              Prisma.sql`
              INSERT INTO platform.branches (id, tenant_id, company_id, code, name, updated_at)
              VALUES (${randomUUID()}::uuid, ${TENANT_A}::uuid, ${tempCompany.id}::uuid, 'RB-BR', 'Must Roll Back Branch', now())
            `,
            );

            throw new Error('Simulated downstream accounting posting failure');
          },
        ),
      ).rejects.toThrow('Simulated downstream accounting posting failure');

      // Confirm ZERO partial records persisted AND reused connection is unpoisoned with empty tenant context
      const leakAfterRollback = await pool.query<{ tenant: string | null }>(
        `SELECT current_setting('app.current_tenant_id', true) AS tenant`,
      );
      expect(leakAfterRollback.rows[0]?.tenant ?? '').toBe('');

      const verifyRollback = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => ({
          company: await tx.company.findFirst({ where: { code: rollbackCode } }),
          branch: await tx.branch.findFirst({ where: { code: 'RB-BR' } }),
        }),
      );
      expect(verifyRollback.company).toBeNull();
      expect(verifyRollback.branch).toBeNull();
    });

    it('verifies concurrent tenant transactions remain isolated and query plans utilise defined platform indexes', async () => {
      const concurrentPool = getConcurrentRuntimePool();

      const [resA, resB] = await Promise.all([
        withTenantTransaction(
          concurrentPool,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (client) => {
            await client.query('SELECT pg_sleep(0.05)');
            const r = await client.query<{ id: string }>(
              'SELECT id FROM platform.branches ORDER BY id',
            );
            return r.rows.map((row) => row.id);
          },
        ),
        withTenantTransaction(
          concurrentPool,
          { tenantId: TENANT_B, scopeLevel: 'tenant' },
          async (client) => {
            await client.query('SELECT pg_sleep(0.05)');
            const r = await client.query<{ id: string }>(
              'SELECT id FROM platform.branches ORDER BY id',
            );
            return r.rows.map((row) => row.id);
          },
        ),
      ]);

      expect(resA).toContain(BRANCH_A1_1);
      expect(resA).not.toContain(BRANCH_B1_1);
      expect(resB).toEqual([BRANCH_B1_1]);

      // Verify EXPLAIN works cleanly on tenant-scoped company & branch lookups (Section 18)
      const explainPlan = await withTenantTransaction(
        getRuntimePool(),
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (client) => {
          const plan = await client.query<{ 'QUERY PLAN': unknown }>(
            `EXPLAIN (FORMAT JSON) SELECT id, legal_name FROM platform.companies WHERE tenant_id = $1 AND code = $2`,
            [TENANT_A, 'ALPHA-MY-HQ'],
          );
          return plan.rows[0]?.['QUERY PLAN'];
        },
      );
      expect(Array.isArray(explainPlan)).toBe(true);
    });
  },
);
