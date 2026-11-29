import { execSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AccessScopeLevel,
  bootstrapDevelopmentIam,
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  InvitationStatus,
  MembershipStatus,
  RoleAssignmentStatus,
  SecurityAuditOutcome,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  SYNTHETIC_DEV_USERS,
  type PrismaClient,
} from '@erp/database';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../..');
const INIT_ROLES_SQL_PATH = resolve(REPO_ROOT, 'infrastructure/docker/postgres/init-roles.sql');
const DATABASE_PKG_DIR = resolve(REPO_ROOT, 'packages/database');

const TENANT_A = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const TENANT_B = SYNTHETIC_DEV_TENANTS.BETA.id;
const COMPANY_A1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id;
const COMPANY_A2 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].id;
const COMPANY_B1 = SYNTHETIC_DEV_TENANTS.BETA.companies[0].id;
const BRANCH_A1_KUL = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id;
const BRANCH_A1_PEN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[1].id;
const BRANCH_A2_SIN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].branches[0].id;

const SYSTEM_ROLE_PLATFORM_SUPER_ADMIN = '01937000-0000-7200-8000-000000000001';
const SYSTEM_ROLE_TENANT_ADMIN = '01937000-0000-7200-8000-000000000002';
const SYSTEM_ROLE_COMPANY_ADMIN = '01937000-0000-7200-8000-000000000003';
const SYSTEM_ROLE_CASHIER = '01937000-0000-7200-8000-000000000009';

function isDockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function buildRoleConnectionUrl(base: string, username: string, password: string): string {
  const parsed = new URL(base);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
}

function runPrismaCommand(args: string, directDatabaseUrl: string): string {
  return execSync(`pnpm exec prisma ${args} --config ./prisma.config.ts`, {
    cwd: DATABASE_PKG_DIR,
    env: { ...process.env, DIRECT_DATABASE_URL: directDatabaseUrl },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

const canRunRealPostgres = isDockerAvailable();

describe.runIf(canRunRealPostgres)(
  'Phase 03 Real PostgreSQL 17 IAM Security, Hardened RLS, Privilege Isolation & Concurrency (Section 31)',
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let adminPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let concurrentRuntimePool: Pool | null = null;
    let prismaClient: PrismaClient | null = null;
    let migratorUrl = '';

    const getAdminPool = (): Pool => {
      if (!adminPool) throw new Error('adminPool not initialized');
      return adminPool;
    };
    const getRuntimePool = (): Pool => {
      if (!runtimePool) throw new Error('runtimePool not initialized');
      return runtimePool;
    };
    const getConcurrentPool = (): Pool => {
      if (!concurrentRuntimePool) throw new Error('concurrentRuntimePool not initialized');
      return concurrentRuntimePool;
    };
    const getPrisma = (): PrismaClient => {
      if (!prismaClient) throw new Error('prismaClient not initialized');
      return prismaClient;
    };

    beforeAll(async () => {
      container = await new PostgreSqlContainer('postgres:17-alpine')
        .withDatabase('travel_erp_phase03_iam_test')
        .withUsername('postgres')
        .withPassword('local_test_admin_only')
        .start();

      const adminUrl = container.getConnectionUri();
      adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'phase03-iam-admin',
      });

      const initRolesSql = readFileSync(INIT_ROLES_SQL_PATH, 'utf8');
      await adminPool.query(initRolesSql);

      migratorUrl = buildRoleConnectionUrl(adminUrl, 'erp_migrator', 'local_dev_migrator_only');
      const runtimeUrl = buildRoleConnectionUrl(
        adminUrl,
        'erp_app_runtime',
        'local_dev_runtime_only',
      );

      // Apply ALL Phase 02 + Phase 03 migrations strictly as non-superuser `erp_migrator`
      runPrismaCommand('migrate deploy', migratorUrl);

      // Seed synthetic org hierarchy & IAM identities strictly via controlled migrator bootstrap procs
      await seedDevelopmentDatabase(migratorUrl, 'test');
      await bootstrapDevelopmentIam(migratorUrl, 'test');

      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase03-iam-runtime-single',
      });
      concurrentRuntimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 4,
        connectTimeoutMs: 5_000,
        applicationName: 'phase03-iam-runtime-concurrent',
      });
      prismaClient = createPrismaClient(runtimePool);
    });

    afterAll(async () => {
      if (prismaClient) await prismaClient.$disconnect();
      if (runtimePool) await runtimePool.end();
      if (concurrentRuntimePool) await concurrentRuntimePool.end();
      if (adminPool) await adminPool.end();
      if (container) await container.stop();
    });

    it('enforces Identity Isolation & non-recursive zero-BYPASSRLS membership resolution (Sections 12 & 31)', async () => {
      const runtime = getRuntimePool();
      const prisma = getPrisma();

      // 1. Runtime role has ZERO direct access to platform.external_identities
      await expect(runtime.query('SELECT * FROM platform.external_identities')).rejects.toThrow(
        /permission denied/i,
      );

      // 2. Without tenant context, runtime sees ZERO rows in platform.users (cannot enumerate global users)
      const noCtxUsers = await runtime.query('SELECT id FROM platform.users');
      expect(noCtxUsers.rows).toHaveLength(0);

      // 3. Forging app.current_auth_user_id directly as erp_app_runtime yields ZERO rows (policy restricted to erp_migrator!)
      const forgedLookup = await runtime.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.current_auth_user_id', $1, true)`, [
            SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
          ]);
          const res = await client.query('SELECT id FROM platform.tenant_memberships');
          await client.query('COMMIT');
          return res.rows.length;
        } finally {
          client.release();
        }
      });
      expect(forgedLookup).toBe(0);

      // 4. Tenant A users cannot see or enumerate Tenant B users
      const tenantAUsers = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => tx.user.findMany({ select: { id: true } }),
      );
      const userIdsA = tenantAUsers.map((u) => u.id);
      expect(userIdsA).toContain(SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId);
      expect(userIdsA).not.toContain(SYNTHETIC_DEV_USERS.BETA_TENANT_ADMIN.userId);

      // 5. Controlled membership resolution returns ONLY the single verified subject's memberships
      const resolvedAlpha = await runtime.query<{
        payload: { user: { id: string }; tenantMemberships: { tenantId: string }[] };
      }>(`SELECT platform.resolve_user_memberships('supabase', $1) AS payload`, [
        SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
      ]);
      expect(resolvedAlpha.rows[0]?.payload.user.id).toBe(
        SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
      );
      expect(resolvedAlpha.rows[0]?.payload.tenantMemberships.map((t) => t.tenantId)).toEqual([
        TENANT_A,
      ]);

      // 6. Unknown or blank subject returns NULL (cannot enumerate!)
      const unknownRes = await runtime.query<{ payload: unknown }>(
        `SELECT platform.resolve_user_memberships('supabase', 'non-existent-subject') AS payload`,
      );
      expect(unknownRes.rows[0]?.payload).toBeNull();
      const blankRes = await runtime.query<{ payload: unknown }>(
        `SELECT platform.resolve_user_memberships('supabase', '   ') AS payload`,
      );
      expect(blankRes.rows[0]?.payload).toBeNull();

      // 7. Verify resolve_user_memberships cleared app.current_auth_user_id cleanly (no residual GUC leak)
      const afterLookup = await runtime.query<{ guc: string | null }>(
        `SELECT current_setting('app.current_auth_user_id', true) AS guc`,
      );
      expect(afterLookup.rows[0]?.guc ?? '').toBe('');
    });

    it('enforces Tenant Isolation across memberships, roles, role assignments, invitations, departments & audit events (Section 31)', async () => {
      const prisma = getPrisma();

      // Create a custom role, department, and invitation inside Tenant B
      const customRoleB = await executeUnifiedPrismaTenantTransaction(
        prisma,
        {
          tenantId: TENANT_B,
          scopeLevel: 'tenant',
          actorId: SYNTHETIC_DEV_USERS.BETA_TENANT_ADMIN.userId,
        },
        async (tx) => {
          const perm = await tx.permission.findUniqueOrThrow({
            where: { code: 'platform.company.read' },
          });
          const role = await tx.role.create({
            data: {
              tenantId: TENANT_B,
              code: 'beta-custom-viewer',
              name: 'Beta Custom Viewer',
              scopeLevel: AccessScopeLevel.company,
              isSystem: false,
              rolePermissions: { create: [{ permissionId: perm.id }] },
            },
          });
          const dept = await tx.department.create({
            data: {
              tenantId: TENANT_B,
              companyId: COMPANY_B1,
              code: 'BETA-FIN',
              name: 'Beta Finance',
            },
          });
          const inv = await tx.userInvitation.create({
            data: {
              tenantId: TENANT_B,
              companyId: COMPANY_B1,
              roleId: SYSTEM_ROLE_COMPANY_ADMIN,
              scopeLevel: AccessScopeLevel.company,
              email: 'invitee@beta-demo.invalid',
              tokenHash: sha256Hex('beta-secret-invite-token'),
              status: InvitationStatus.pending,
              expiresAt: new Date(Date.now() + 3_600_000),
              invitedByUserId: SYNTHETIC_DEV_USERS.BETA_TENANT_ADMIN.userId,
            },
          });
          return { roleId: role.id, deptId: dept.id, invId: inv.id };
        },
      );

      // Tenant A MUST NOT see Tenant B memberships, custom roles, role assignments, invitations, departments, or security events
      const seenByA = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          const betaMembership = await tx.tenantMembership.findFirst({
            where: { tenantId: TENANT_B },
          });
          const betaRole = await tx.role.findFirst({ where: { id: customRoleB.roleId } });
          const betaDept = await tx.department.findFirst({ where: { id: customRoleB.deptId } });
          const betaInv = await tx.userInvitation.findFirst({ where: { id: customRoleB.invId } });
          const betaAudit = await tx.securityEvent.findFirst({ where: { tenantId: TENANT_B } });
          const updBetaRole = await tx.role.updateMany({
            where: { id: customRoleB.roleId },
            data: { name: 'Tampered By Tenant A' },
          });
          return {
            betaMembership,
            betaRole,
            betaDept,
            betaInv,
            betaAudit,
            updBetaRoleCount: updBetaRole.count,
          };
        },
      );

      expect(seenByA.betaMembership).toBeNull();
      expect(seenByA.betaRole).toBeNull();
      expect(seenByA.betaDept).toBeNull();
      expect(seenByA.betaInv).toBeNull();
      expect(seenByA.betaAudit).toBeNull();
      expect(seenByA.updBetaRoleCount).toBe(0);

      // Tenant A cannot assign Tenant B's custom role to a Tenant A user (DB trigger + RLS block it)
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.roleAssignment.create({
              data: {
                tenantId: TENANT_A,
                userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
                roleId: customRoleB.roleId,
                scopeLevel: AccessScopeLevel.company,
                companyId: COMPANY_A1,
                status: RoleAssignmentStatus.active,
              },
            });
          },
        ),
      ).rejects.toThrow(/Cross-tenant custom role|does not exist|Foreign key constraint/i);
    });

    it('enforces fail-closed Company & Branch Isolation (missing scope NEVER widens access) (Sections 13 & 31)', async () => {
      const prisma = getPrisma();
      const runtime = getRuntimePool();

      // Seed branch-specific departments inside Company A1 (KUL vs PEN) and Company A2 (SIN)
      await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          await tx.department.createMany({
            data: [
              {
                tenantId: TENANT_A,
                companyId: COMPANY_A1,
                branchId: BRANCH_A1_KUL,
                code: 'KUL-OPS',
                name: 'KUL Operations',
              },
              {
                tenantId: TENANT_A,
                companyId: COMPANY_A1,
                branchId: BRANCH_A1_PEN,
                code: 'PEN-OPS',
                name: 'PEN Operations',
              },
              {
                tenantId: TENANT_A,
                companyId: COMPANY_A2,
                branchId: BRANCH_A2_SIN,
                code: 'SIN-OPS',
                name: 'SIN Operations',
              },
            ],
          });
        },
      );

      // 1. CRITICAL (Section 13): Setting ONLY app.current_tenant_id WITHOUT explicit scope_level FAILS CLOSED (0 companies/branches/departments!)
      const absentScopeRows = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A },
        async (tx) => ({
          companies: await tx.company.count(),
          branches: await tx.branch.count(),
          departments: await tx.department.count(),
        }),
      );
      expect(absentScopeRows).toEqual({ companies: 0, branches: 0, departments: 0 });

      // 2. CRITICAL (Section 13): Raw SQL setting scope_level='company' with missing company_id FAILS CLOSED (0 rows)
      const missingCompanyIdCount = await runtime.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
          await client.query(`SELECT set_config('app.current_scope_level', 'company', true)`);
          const res = await client.query('SELECT id FROM platform.companies');
          await client.query('COMMIT');
          return res.rows.length;
        } finally {
          client.release();
        }
      });
      expect(missingCompanyIdCount).toBe(0);

      // 3. CRITICAL (Section 13): Raw SQL setting scope_level='branch' with missing branch_id FAILS CLOSED (0 rows)
      const missingBranchIdCount = await runtime.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
          await client.query(`SELECT set_config('app.current_scope_level', 'branch', true)`);
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [COMPANY_A1]);
          const res = await client.query('SELECT id FROM platform.branches');
          await client.query('COMMIT');
          return res.rows.length;
        } finally {
          client.release();
        }
      });
      expect(missingBranchIdCount).toBe(0);

      // 4. Company A1 scope sees ONLY Company A1 & its branches/departments (hides Company A2!)
      const companyA1View = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, companyId: COMPANY_A1, scopeLevel: 'company' },
        async (tx) => ({
          companyIds: (await tx.company.findMany()).map((c) => c.id),
          deptCodes: (await tx.department.findMany({ orderBy: { code: 'asc' } })).map(
            (d) => d.code,
          ),
        }),
      );
      expect(companyA1View.companyIds).toEqual([COMPANY_A1]);
      expect(companyA1View.deptCodes).toEqual(['KUL-OPS', 'PEN-OPS']);

      // 5. Branch KUL scope sees ONLY Branch KUL & KUL-OPS (hides PEN-01 and PEN-OPS!)
      const branchKulView = await executeUnifiedPrismaTenantTransaction(
        prisma,
        {
          tenantId: TENANT_A,
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
          scopeLevel: 'branch',
        },
        async (tx) => ({
          branchIds: (await tx.branch.findMany()).map((b) => b.id),
          deptCodes: (await tx.department.findMany()).map((d) => d.code),
        }),
      );
      expect(branchKulView.branchIds).toEqual([BRANCH_A1_KUL]);
      expect(branchKulView.deptCodes).toEqual(['KUL-OPS']);

      // 6. Cross-company branch FK mismatch is rejected by PostgreSQL composite FK
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.department.create({
              data: {
                tenantId: TENANT_A,
                companyId: COMPANY_A1,
                branchId: BRANCH_A2_SIN, // belongs to COMPANY_A2, not COMPANY_A1!
                code: 'BAD-DEPT',
                name: 'Cross-Company Branch Dept',
              },
            });
          },
        ),
      ).rejects.toThrow(/fk_departments_tenant_company_branch|foreign key/i);
    });

    it('enforces Database-Level Privilege Escalation Protection, Immutability of Protected System Roles & Append-Only Audit Protection (Sections 18, 25, 31)', async () => {
      const prisma = getPrisma();
      const runtime = getRuntimePool();

      // 1. Runtime CANNOT mint or modify permissions in global platform.permissions (SELECT ONLY!)
      await expect(
        runtime.query(
          `INSERT INTO platform.permissions (id, code, module, scope_level, sensitivity, description)
           VALUES ($1, 'rogue.admin.all', 'iam', 'platform', 'critical', 'Injected permission')`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/permission denied/i);

      // 2. Runtime CANNOT modify protected system roles (`is_system = true`) even at tenant scope
      const sysRoleMutate = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) =>
          tx.role.updateMany({
            where: { id: SYSTEM_ROLE_TENANT_ADMIN },
            data: { name: 'Hijacked System Role' },
          }),
      );
      expect(sysRoleMutate.count).toBe(0);

      // 3. Runtime CANNOT assign platform-tier roles (blocked by BOTH RLS WITH CHECK & trigger!)
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.roleAssignment.create({
              data: {
                tenantId: TENANT_A,
                userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
                roleId: SYSTEM_ROLE_PLATFORM_SUPER_ADMIN,
                scopeLevel: AccessScopeLevel.platform,
                status: RoleAssignmentStatus.active,
              },
            });
          },
        ),
      ).rejects.toThrow(/row-level security policy|Protected platform roles/i);

      // 4. Runtime CANNOT insert into platform.tenants or invoke migrator-only bootstrap functions
      await expect(
        runtime.query(
          `INSERT INTO platform.tenants (id, code, name, updated_at) VALUES ($1, 'rogue-tenant', 'Rogue', now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        runtime.query(
          `SELECT platform.bootstrap_upsert_tenant_hierarchy($1::uuid, 'x', 'x', 'UTC', '[]'::jsonb)`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/permission denied/i);

      // 5. Append-only audit.security_events blocks BOTH UPDATE and DELETE for runtime AND even for admin via trigger!
      const auditEventId = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          const ev = await tx.securityEvent.create({
            data: {
              tenantId: TENANT_A,
              actorUserId: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
              targetType: 'test_audit',
              action: 'audit.immutability.probe',
              outcome: SecurityAuditOutcome.success,
              correlationId: 'phase03-audit-probe',
            },
          });
          return ev.id;
        },
      );

      await expect(
        runtime.query(`UPDATE audit.security_events SET reason = 'tampered' WHERE id = $1`, [
          auditEventId,
        ]),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        runtime.query(`DELETE FROM audit.security_events WHERE id = $1`, [auditEventId]),
      ).rejects.toThrow(/permission denied/i);

      // Even admin role (`postgres`) is independently blocked by `trg_security_events_append_only` trigger!
      await expect(
        getAdminPool().query(
          `UPDATE audit.security_events SET reason = 'admin-tamper' WHERE id = $1`,
          [auditEventId],
        ),
      ).rejects.toThrow(/append-only/i);

      await expect(
        getAdminPool().query(`DELETE FROM audit.security_events WHERE id = $1`, [auditEventId]),
      ).rejects.toThrow(/append-only/i);
    });

    it('enforces Lifecycle Security, Atomic Concurrent Single-Use Invitation Acceptance & Atomic Rollback (Section 31)', async () => {
      const prisma = getPrisma();
      const concurrent = getConcurrentPool();
      const runtime = getRuntimePool();

      // 1. Create a valid delegable branch role (subset of Tenant Admin permissions), a valid pending invitation, and an expired invitation inside Tenant A
      const rawValidToken = `valid-token-${randomUUID()}-${randomUUID()}`;
      const rawExpiredToken = `expired-token-${randomUUID()}-${randomUUID()}`;
      const targetEmail = 'new.hire@alpha-demo.invalid';

      await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          const branchReadPerm = await tx.permission.findUniqueOrThrow({
            where: { code: 'platform.branch.read' },
          });
          const delegableBranchRole = await tx.role.create({
            data: {
              tenantId: TENANT_A,
              code: 'alpha-delegable-branch-role',
              name: 'Alpha Delegable Branch Role',
              scopeLevel: AccessScopeLevel.branch,
              isSystem: false,
              rolePermissions: { create: [{ permissionId: branchReadPerm.id }] },
            },
          });
          await tx.userInvitation.create({
            data: {
              tenantId: TENANT_A,
              companyId: COMPANY_A1,
              branchId: BRANCH_A1_KUL,
              roleId: delegableBranchRole.id,
              scopeLevel: AccessScopeLevel.branch,
              email: targetEmail,
              tokenHash: sha256Hex(rawValidToken),
              status: InvitationStatus.pending,
              expiresAt: new Date(Date.now() + 3_600_000),
              invitedByUserId: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
            },
          });
          await tx.userInvitation.create({
            data: {
              tenantId: TENANT_A,
              companyId: COMPANY_A1,
              branchId: BRANCH_A1_KUL,
              roleId: delegableBranchRole.id,
              scopeLevel: AccessScopeLevel.branch,
              email: 'late.hire@alpha-demo.invalid',
              tokenHash: sha256Hex(rawExpiredToken),
              status: InvitationStatus.pending,
              expiresAt: new Date(Date.now() - 60_000),
              invitedByUserId: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
            },
          });
        },
      );

      // 2. Expired invitation is rejected
      await expect(
        runtime.query(
          `SELECT platform.accept_user_invitation($1, 'supabase', 'sub-late', 'late.hire@alpha-demo.invalid', 'Late Hire', 'corr-exp', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid)`,
          [
            sha256Hex(rawExpiredToken),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
          ],
        ),
      ).rejects.toThrow(/INVITATION_EXPIRED/);

      // 3. Unintended identity (mismatched verified email) is rejected
      await expect(
        runtime.query(
          `SELECT platform.accept_user_invitation($1, 'supabase', 'sub-attacker', 'attacker@evil.invalid', 'Attacker', 'corr-wrong', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid)`,
          [
            sha256Hex(rawValidToken),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
          ],
        ),
      ).rejects.toThrow(/INVITATION_IDENTITY_MISMATCH/);

      // 4. CONCURRENT DOUBLE ACCEPTANCE: two simultaneous requests race with FOR UPDATE -> EXACTLY ONE succeeds!
      const acceptCall = (subSuffix: string) =>
        concurrent.query<{ result: { userId: string; status: string } }>(
          `SELECT platform.accept_user_invitation($1, 'supabase', $2, $3, 'New Hire', 'corr-race', $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid, $9::uuid, $10::uuid) AS result`,
          [
            sha256Hex(rawValidToken),
            `sub-newhire-${subSuffix}`,
            targetEmail,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
          ],
        );

      const [r1, r2] = await Promise.allSettled([acceptCall('1'), acceptCall('2')]);
      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(String(rejected[0]?.reason)).toContain('INVITATION_ALREADY_USED');

      // 5. Phase 03A FINDING-01: Direct runtime UPDATE on global platform.users is DENIED;
      //    tenant-scoped suspension updates tenant_memberships.status and strips child orgs/roles cleanly!
      const newUserId = fulfilled[0]?.value.rows[0]?.result.userId ?? '';
      expect(newUserId).toMatch(/^[0-9a-f-]{36}$/i);

      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.user.update({
              where: { id: newUserId },
              data: { displayName: 'Illegal Direct Global Mutation' },
            });
          },
        ),
      ).rejects.toThrow(/permission denied/i);

      await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) => {
          await tx.tenantMembership.updateMany({
            where: { tenantId: TENANT_A, userId: newUserId },
            data: { status: MembershipStatus.suspended },
          });
        },
      );

      const winnerSub = r1.status === 'fulfilled' ? 'sub-newhire-1' : 'sub-newhire-2';
      const suspendedLookup = await runtime.query<{
        payload: {
          user: { status: string };
          tenantMemberships: { tenantId: string; membershipStatus: string }[];
          companyMemberships: unknown[];
          branchMemberships: unknown[];
          roleAssignments: unknown[];
        };
      }>(`SELECT platform.resolve_user_memberships('supabase', $1) AS payload`, [winnerSub]);
      expect(suspendedLookup.rows[0]?.payload.user.status).toBe('active');
      expect(suspendedLookup.rows[0]?.payload.tenantMemberships[0]?.membershipStatus).toBe(
        'suspended',
      );
      expect(suspendedLookup.rows[0]?.payload.companyMemberships).toHaveLength(0);
      expect(suspendedLookup.rows[0]?.payload.branchMemberships).toHaveLength(0);
      expect(suspendedLookup.rows[0]?.payload.roleAssignments).toHaveLength(0);

      // 6. Atomic rollback: failed role assignment transaction leaves ZERO partial rows
      await expect(
        executeUnifiedPrismaTenantTransaction(
          prisma,
          { tenantId: TENANT_A, scopeLevel: 'tenant' },
          async (tx) => {
            await tx.roleAssignment.create({
              data: {
                tenantId: TENANT_A,
                userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
                roleId: SYSTEM_ROLE_CASHIER,
                scopeLevel: AccessScopeLevel.branch,
                companyId: COMPANY_A1,
                branchId: BRANCH_A1_PEN,
                status: RoleAssignmentStatus.active,
              },
            });
            throw new Error('Simulated audit commit failure');
          },
        ),
      ).rejects.toThrow('Simulated audit commit failure');

      const partialAssignment = await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) =>
          tx.roleAssignment.findFirst({
            where: {
              tenantId: TENANT_A,
              userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
              roleId: SYSTEM_ROLE_CASHIER,
              branchId: BRANCH_A1_PEN,
            },
          }),
      );
      expect(partialAssignment).toBeNull();

      // Verify zero pooled connection GUC leakage on single-connection pool
      const residualScope = await runtime.query<{
        t: string | null;
        s: string | null;
        c: string | null;
        b: string | null;
      }>(`
        SELECT
          current_setting('app.current_tenant_id', true) AS t,
          current_setting('app.current_scope_level', true) AS s,
          current_setting('app.current_company_id', true) AS c,
          current_setting('app.current_branch_id', true) AS b
      `);
      expect(residualScope.rows[0]?.t ?? '').toBe('');
      expect(residualScope.rows[0]?.s ?? '').toBe('');
      expect(residualScope.rows[0]?.c ?? '').toBe('');
      expect(residualScope.rows[0]?.b ?? '').toBe('');
    });
  },
);
