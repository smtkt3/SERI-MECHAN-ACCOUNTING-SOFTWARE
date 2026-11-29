import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { createApiApplication } from '@erp/api';
import {
  COMPANY_ID_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  TENANT_ID_HEADER,
  type AccountDto,
  type CompanyFinancialProfileDto,
  type ExchangeRateDto,
} from '@erp/contracts';
import {
  bootstrapDevelopmentIam,
  createManagedPgPool,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  SYNTHETIC_DEV_USERS,
} from '@erp/database';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../..');
const INIT_ROLES_SQL_PATH = resolve(REPO_ROOT, 'infrastructure/docker/postgres/init-roles.sql');
const DATABASE_PKG_DIR = resolve(REPO_ROOT, 'packages/database');

const TENANT_A = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const COMPANY_A1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id;
const COMPANY_A2 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].id;

const USERS = {
  CTRL_A1: {
    userId: '01937000-0000-7600-8000-000000000001',
    subject: 'synth-sub-p04a-ctrl-a1',
    displayName: 'Phase 04A Controller A1',
    email: 'ctrl.p04a@alpha-demo.invalid',
    roleCode: 'finance_controller',
  },
  APPR_A1: {
    userId: '01937000-0000-7600-8000-000000000002',
    subject: 'synth-sub-p04a-appr-a1',
    displayName: 'Phase 04A Approver A1',
    email: 'appr.p04a@alpha-demo.invalid',
    roleCode: 'approving_officer',
  },
} as const;

const TEST_ISSUER = 'https://local-phase04a-idp.invalid/auth/v1';
const TEST_AUDIENCE = 'authenticated';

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

async function setLocalCompanyScope(
  client: PoolClient,
  tenantId: string,
  companyId: string,
  actorId: string,
): Promise<void> {
  await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
  await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [companyId]);
  await client.query(`SELECT set_config('app.current_branch_id', '', true)`);
  await client.query(`SELECT set_config('app.current_scope_level', 'company', true)`);
  await client.query(`SELECT set_config('app.current_actor_id', $1, true)`, [actorId]);
}

const canRun = isDockerAvailable();

describe.runIf(canRun)(
  'Phase 04A Financial Integrity, Multi-Connection Concurrency & Security Remediation Suite',
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let jwksServer: Server | null = null;
    let app: Awaited<ReturnType<typeof createApiApplication>> | null = null;
    let migratorPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let es256Key: Awaited<ReturnType<typeof generateKeyPair>> | null = null;

    const getApp = () => {
      if (!app) throw new Error('API app not initialized');
      return app;
    };
    const getMigratorPool = () => {
      if (!migratorPool) throw new Error('Migrator pool not initialized');
      return migratorPool;
    };
    const getRuntimePool = () => {
      if (!runtimePool) throw new Error('Runtime pool not initialized');
      return runtimePool;
    };

    const signToken = async (sub: string, aal: 'aal1' | 'aal2' = 'aal2'): Promise<string> => {
      if (!es256Key) throw new Error('JWKS keypair not initialized');
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ aal, session_id: `p04a-sess-${sub}` })
        .setProtectedHeader({ alg: 'ES256', kid: 'p04a-es256-v1', typ: 'JWT' })
        .setIssuer(TEST_ISSUER)
        .setAudience(TEST_AUDIENCE)
        .setSubject(sub)
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(es256Key.privateKey);
    };

    const authHeaders = (token: string, companyId = COMPANY_A1) => ({
      authorization: `Bearer ${token}`,
      [TENANT_ID_HEADER]: TENANT_A,
      [COMPANY_ID_HEADER]: companyId,
    });

    beforeAll(async () => {
      es256Key = await generateKeyPair('ES256');
      const pubJwk: JWK = {
        ...(await exportJWK(es256Key.publicKey)),
        kid: 'p04a-es256-v1',
        alg: 'ES256',
        use: 'sig',
      };

      jwksServer = createServer((req, res) => {
        if (req.url === '/auth/v1/.well-known/jwks.json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [pubJwk] }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((res) => {
        jwksServer?.listen(0, '127.0.0.1', () => {
          res();
        });
      });
      const jwksAddr = jwksServer.address() as AddressInfo;
      const jwksUrl = `http://127.0.0.1:${String(jwksAddr.port)}/auth/v1/.well-known/jwks.json`;

      container = await new PostgreSqlContainer('postgres:17-alpine')
        .withDatabase('travel_erp_phase04a_audit')
        .withUsername('postgres')
        .withPassword('local_test_admin_only')
        .start();

      const adminUrl = container.getConnectionUri();
      const adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04a-admin',
      });
      try {
        await adminPool.query(readFileSync(INIT_ROLES_SQL_PATH, 'utf8'));
      } finally {
        await adminPool.end();
      }

      const migratorUrl = buildRoleConnectionUrl(
        adminUrl,
        'erp_migrator',
        'local_dev_migrator_only',
      );
      const runtimeUrl = buildRoleConnectionUrl(
        adminUrl,
        'erp_app_runtime',
        'local_dev_runtime_only',
      );

      // Replay ALL 8 forward-only migrations (01-08) strictly as non-superuser erp_migrator
      runPrismaCommand('migrate deploy', migratorUrl);
      await seedDevelopmentDatabase(migratorUrl, 'test');
      await bootstrapDevelopmentIam(migratorUrl, 'test');

      migratorPool = createManagedPgPool({
        connectionString: migratorUrl,
        environment: 'test',
        maxConnections: 4,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04a-migrator',
      });
      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 10,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04a-runtime',
      });

      for (const u of Object.values(USERS)) {
        await migratorPool.query(
          `SELECT platform.bootstrap_upsert_user_access(
            $1::uuid, $2, $3, false, 'supabase', $4,
            $5::uuid, $6::uuid, NULL::uuid, $7, 'company'::platform.access_scope_level,
            $8::uuid, $9::uuid, $10::uuid, $11::uuid, $12::uuid, $13::uuid
          )`,
          [
            u.userId,
            u.displayName,
            u.email,
            u.subject,
            TENANT_A,
            COMPANY_A1,
            u.roleCode,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
            randomUUID(),
          ],
        );
      }

      app = await createApiApplication({
        envOverrides: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          SWAGGER_ENABLED: 'false',
          DATABASE_URL: runtimeUrl,
          SUPABASE_URL: 'https://local-phase04a-idp.invalid',
          SUPABASE_AUTH_JWKS_URL: jwksUrl,
          SUPABASE_AUTH_ISSUER: TEST_ISSUER,
          SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
          MFA_ENFORCEMENT_MODE: 'enforced',
          INVITATION_DELIVERY_MODE: 'local_capture',
          RATE_LIMIT_MAX: '5000',
        },
      });
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    }, 120_000);

    afterAll(async () => {
      if (app) await app.close();
      if (runtimePool) await runtimePool.end();
      if (migratorPool) await migratorPool.end();
      if (jwksServer) {
        await new Promise<void>((res) => {
          jwksServer?.close(() => {
            res();
          });
        });
      }
      if (container) await container.stop();
    });

    it('1. Policy Version Integrity (DB-02, APP-03): persists policyPayload, rejects accountant-approval without ref, blocks NULL-approver SQL, blocks dual/overlapping approvals, and locks company base_currency/timezone', async () => {
      const api = getApp();
      const ctrl = await signToken(USERS.CTRL_A1.subject, 'aal2');
      const appr = await signToken(USERS.APPR_A1.subject, 'aal2');
      const tenantAdmin = await signToken(SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject, 'aal2');

      // 1a. Configure profile WITH policyPayload -> must persist and snapshot into policy version!
      const patchRes = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrl),
        payload: {
          accountingFramework: 'mpers',
          reportingCurrencyCode: 'MYR',
          financialYearEndMonth: 12,
          financialYearEndDay: 31,
          monetaryRoundingMode: 'half_up',
          fxRatePolicy: 'bnm_middle',
          principalVsAgentPolicy: 'hybrid_by_product_line',
          effectiveFrom: '2026-01-01',
          policyPayload: { bspSettlementCycle: 'fortnightly', note: 'Synthetic policy payload' },
          reason: 'Configure draft financial profile with custom policy payload',
        },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json<CompanyFinancialProfileDto>().policyPayload).toEqual({
        bspSettlementCycle: 'fortnightly',
        note: 'Synthetic policy payload',
      });

      // Submit v1 and v2 concurrently to test concurrent approval serialization
      const sub1 = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/submit',
        headers: authHeaders(ctrl),
        payload: { effectiveFrom: '2026-01-01', changeReason: 'Submit policy v1' },
      });
      expect(sub1.statusCode).toBe(200);
      const v1 = sub1.json<CompanyFinancialProfileDto>().policyVersions[0];
      expect(v1?.policyPayload).toEqual({
        bspSettlementCycle: 'fortnightly',
        note: 'Synthetic policy payload',
      });

      const sub2 = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/submit',
        headers: authHeaders(ctrl),
        payload: { effectiveFrom: '2026-01-01', changeReason: 'Submit competing policy v2' },
      });
      expect(sub2.statusCode).toBe(200);
      const v2 = sub2.json<CompanyFinancialProfileDto>().policyVersions[0];

      // 1b. Attempting to claim professionalApprovalStatus='approved' WITHOUT professionalApprovalRef MUST fail 422!
      const fakeProfApprove = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(appr),
        payload: {
          policyVersionId: v1?.id,
          professionalApprovalStatus: 'approved',
          reason: 'Missing professional accountant reference must fail',
        },
      });
      expect(fakeProfApprove.statusCode).toBe(422);

      // 1c. Concurrent approval of v1 & v2 with same effectiveFrom -> serialized: 1 succeeds (200), 1 fails (422)!
      const [app1, app2] = await Promise.all([
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/configuration/approve',
          headers: authHeaders(appr),
          payload: {
            policyVersionId: v1?.id,
            professionalApprovalStatus: 'pending_accountant_review',
            reason: 'Concurrent approval attempt 1',
          },
        }),
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/configuration/approve',
          headers: authHeaders(appr),
          payload: {
            policyVersionId: v2?.id,
            professionalApprovalStatus: 'pending_accountant_review',
            reason: 'Concurrent approval attempt 2',
          },
        }),
      ]);
      expect([app1.statusCode, app2.statusCode].sort()).toEqual([200, 422]);

      // 1d. Advancing effectiveFrom (2026-07-01) cleanly supersedes v1 with effectiveTo = 2026-06-30 (strictly disjoint!)
      const sub3 = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/submit',
        headers: authHeaders(ctrl),
        payload: { effectiveFrom: '2026-07-01', changeReason: 'Mid-year policy revision' },
      });
      expect(sub3.statusCode).toBe(200);
      const v3Id = sub3.json<CompanyFinancialProfileDto>().policyVersions[0]?.id;

      const app3 = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(appr),
        payload: {
          policyVersionId: v3Id,
          professionalApprovalStatus: 'pending_accountant_review',
          reason: 'Approve advancing policy version v3',
        },
      });
      expect(app3.statusCode).toBe(200);
      const versions = app3.json<CompanyFinancialProfileDto>().policyVersions;
      const approvedVersions = versions.filter((x) => x.status === 'approved');
      const supersededVersion = versions.find((x) => x.status === 'superseded');
      expect(approvedVersions).toHaveLength(1);
      expect(supersededVersion?.effectiveTo).toBe('2026-06-30');

      // 1e. Direct runtime SQL checks:
      //   (i) Dual active approved policy version blocked by DB trigger (23505)
      //   (ii) Overlapping approved/superseded policy dates blocked by DB trigger (23P01 POLICY_EFFECTIVE_DATE_OVERLAP)
      //   (iii) Approved/superseded policy with NULL approver rejected by ck_policy_approved_metadata (23514)
      const client = await getRuntimePool().connect();
      try {
        await client.query('BEGIN');
        await setLocalCompanyScope(client, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await expect(
          client.query(
            `INSERT INTO config.accounting_policy_versions (
              id, tenant_id, company_id, profile_id, policy_version, status, effective_from,
              accounting_framework, base_currency_code, monetary_rounding_mode, fx_rate_policy,
              principal_vs_agent_policy, created_by_user_id, approved_by_user_id, approved_at, updated_at
            ) SELECT $1::uuid, tenant_id, company_id, id, 97, 'approved', '2028-01-01',
              'mpers', 'MYR', 'half_up', 'bnm_middle', 'agent_net_commission', $2::uuid, $3::uuid, NOW(), NOW()
            FROM config.company_financial_profiles WHERE company_id = $4::uuid`,
            [randomUUID(), USERS.CTRL_A1.userId, USERS.APPR_A1.userId, COMPANY_A1],
          ),
        ).rejects.toThrow(/Only one active approved accounting policy version/i);
        await client.query('ROLLBACK');

        await client.query('BEGIN');
        await setLocalCompanyScope(client, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await expect(
          client.query(
            `INSERT INTO config.accounting_policy_versions (
              id, tenant_id, company_id, profile_id, policy_version, status, effective_from, effective_to,
              accounting_framework, base_currency_code, monetary_rounding_mode, fx_rate_policy,
              principal_vs_agent_policy, created_by_user_id, approved_by_user_id, approved_at, updated_at
            ) SELECT $1::uuid, tenant_id, company_id, id, 98, 'superseded', '2026-06-15', '2026-07-15',
              'mpers', 'MYR', 'half_up', 'bnm_middle', 'agent_net_commission', $2::uuid, $3::uuid, NOW(), NOW()
            FROM config.company_financial_profiles WHERE company_id = $4::uuid`,
            [randomUUID(), USERS.CTRL_A1.userId, USERS.APPR_A1.userId, COMPANY_A1],
          ),
        ).rejects.toThrow(/POLICY_EFFECTIVE_DATE_OVERLAP/i);
        await client.query('ROLLBACK');

        await client.query('BEGIN');
        await setLocalCompanyScope(client, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await expect(
          client.query(
            `INSERT INTO config.accounting_policy_versions (
              id, tenant_id, company_id, profile_id, policy_version, status, effective_from, effective_to,
              accounting_framework, base_currency_code, monetary_rounding_mode, fx_rate_policy,
              principal_vs_agent_policy, created_by_user_id, updated_at
            ) SELECT $1::uuid, tenant_id, company_id, id, 99, 'superseded', '2024-01-01', '2024-12-31',
              'mpers', 'MYR', 'half_up', 'bnm_middle', 'agent_net_commission', $2::uuid, NOW()
            FROM config.company_financial_profiles WHERE company_id = $3::uuid`,
            [randomUUID(), USERS.CTRL_A1.userId, COMPANY_A1],
          ),
        ).rejects.toThrow(/ck_policy_approved_metadata/i);
        await client.query('ROLLBACK');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }

      // 1f. Company timezone change blocked via API (409) & base_currency change blocked at DB trigger (42501)
      const compRes = await api.inject({
        method: 'GET',
        url: `/api/v1/companies/${COMPANY_A1}`,
        headers: { authorization: `Bearer ${tenantAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
      });
      const compVersion = compRes.json<{ version: number }>().version;
      const tzChangeBlocked = await api.inject({
        method: 'PATCH',
        url: `/api/v1/companies/${COMPANY_A1}`,
        headers: { authorization: `Bearer ${tenantAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { timezone: 'UTC', version: compVersion },
      });
      expect(tzChangeBlocked.statusCode).toBe(409);
      expect(tzChangeBlocked.json().code).toBe('COMPANY_TIMEZONE_LOCKED_BY_FINANCIAL_PROFILE');

      const c2 = await getRuntimePool().connect();
      try {
        await c2.query('BEGIN');
        await c2.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
        await c2.query(`SELECT set_config('app.current_company_id', '', true)`);
        await c2.query(`SELECT set_config('app.current_branch_id', '', true)`);
        await c2.query(`SELECT set_config('app.current_scope_level', 'tenant', true)`);
        await expect(
          c2.query(`UPDATE platform.companies SET base_currency = 'USD' WHERE id = $1::uuid`, [
            COMPANY_A1,
          ]),
        ).rejects.toThrow(/COMPANY_BASE_CURRENCY_IMMUTABLE/i);
        await c2.query('ROLLBACK');
      } finally {
        await c2.query('ROLLBACK').catch(() => undefined);
        c2.release();
      }
    });

    it('2. Multi-Connection Fiscal Calendar Concurrency (DB-05): eliminates FY-shrink vs period-insert write-skew across separate PostgreSQL connections', async () => {
      const pool = getRuntimePool();
      const fyId = randomUUID();

      // Seed an open FY 2026-01-01..2026-12-31
      const setupConn = await pool.connect();
      try {
        await setupConn.query('BEGIN');
        await setLocalCompanyScope(setupConn, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await setupConn.query(
          `INSERT INTO accounting.financial_years (id, tenant_id, company_id, code, name, start_date, end_date, status, updated_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'FY2026-CONC', 'Concurrency FY 2026', '2026-01-01', '2026-12-31', 'open', NOW())`,
          [fyId, TENANT_A, COMPANY_A1],
        );
        await setupConn.query('COMMIT');
      } finally {
        setupConn.release();
      }

      // Run TWO SEPARATE PostgreSQL connections concurrently:
      // Conn A shrinks FY end_date -> 2026-06-30; Conn B inserts period 2026-07-01..2026-07-31!
      const connA = await pool.connect();
      const connB = await pool.connect();
      try {
        await connA.query('BEGIN');
        await connB.query('BEGIN');
        await setLocalCompanyScope(connA, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await setLocalCompanyScope(connB, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);

        const pA = connA
          .query(
            `UPDATE accounting.financial_years SET end_date = '2026-06-30', updated_at = NOW() WHERE id = $1::uuid`,
            [fyId],
          )
          .then(async () => {
            await connA.query('COMMIT');
            return 'A_COMMITTED';
          })
          .catch(async () => {
            await connA.query('ROLLBACK');
            return 'A_REJECTED';
          });

        const pB = connB
          .query(
            `INSERT INTO accounting.accounting_periods (id, tenant_id, company_id, financial_year_id, period_number, code, name, period_type, start_date, end_date, status, updated_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 7, 'FY2026-CONC-P07', 'Jul 2026', 'ordinary', '2026-07-01', '2026-07-31', 'draft', NOW())`,
            [randomUUID(), TENANT_A, COMPANY_A1, fyId],
          )
          .then(async () => {
            await connB.query('COMMIT');
            return 'B_COMMITTED';
          })
          .catch(async () => {
            await connB.query('ROLLBACK');
            return 'B_REJECTED';
          });

        const outcomes = await Promise.all([pA, pB]);
        // Strictly impossible for BOTH to commit (write-skew eliminated!)
        const committedCount = outcomes.filter((o) => o.endsWith('_COMMITTED')).length;
        expect(committedCount).toBe(1);
      } finally {
        connA.release();
        connB.release();
      }

      // Verify invariant holds in DB: zero accounting periods outside parent FY boundaries
      const verifyConn = await pool.connect();
      try {
        await verifyConn.query('BEGIN');
        await setLocalCompanyScope(verifyConn, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        const viol = await verifyConn.query<{ cnt: string }>(`
          SELECT COUNT(*)::text AS cnt
          FROM accounting.accounting_periods ap
          JOIN accounting.financial_years fy ON fy.id = ap.financial_year_id
          WHERE ap.start_date < fy.start_date OR ap.end_date > fy.end_date
        `);
        expect(viol.rows[0]?.cnt).toBe('0');
        await verifyConn.query('COMMIT');
      } finally {
        verifyConn.release();
      }
    });

    it('3. COA Subtree Descendant Depth Cascade (DB-03) & Multi-Connection Deactivation vs Control/Posting Mapping Write-Skew Elimination (DB-01)', async () => {
      const api = getApp();
      const ctrl = await signToken(USERS.CTRL_A1.subject, 'aal2');
      const pool = getRuntimePool();

      const createAcc = async (
        code: string,
        parentAccountId: string | null,
        isPostingAccount: boolean,
      ): Promise<AccountDto> => {
        const res = await api.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: authHeaders(ctrl),
          payload: {
            code,
            name: `Account ${code}`,
            classification: 'asset',
            reportingSubcategory: 'current_asset',
            parentAccountId,
            normalBalance: 'debit',
            isPostingAccount,
          },
        });
        expect(res.statusCode).toBe(201);
        return res.json<AccountDto>();
      };

      // Build 5-level chain P1 -> P2 -> P3 -> P4 -> P5 (depths 1..5) and P6 (depth 6)
      const p1 = await createAcc('DP-P1', null, false);
      const p2 = await createAcc('DP-P2', p1.id, false);
      const p3 = await createAcc('DP-P3', p2.id, false);
      const p4 = await createAcc('DP-P4', p3.id, false);
      const p5 = await createAcc('DP-P5', p4.id, false);
      const p6 = await createAcc('DP-P6', p5.id, false);
      expect(p5.hierarchyDepth).toBe(5);
      expect(p6.hierarchyDepth).toBe(6);

      // Build 3-level subtree G1 -> G2 -> LEAF (depths 1, 2, 3)
      const g1 = await createAcc('SUB-G1', null, false);
      const g2 = await createAcc('SUB-G2', g1.id, false);
      const leaf = await createAcc('SUB-LEAF', g2.id, true);
      expect([g1.hierarchyDepth, g2.hierarchyDepth, leaf.hierarchyDepth]).toEqual([1, 2, 3]);

      // Reparent G1 under P6 would push LEAF to depth 9 (> 8) -> MUST be rejected 422!
      const tooDeep = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/accounts/${g1.id}`,
        headers: authHeaders(ctrl),
        payload: {
          parentAccountId: p6.id,
          version: g1.version,
          reason: 'Must reject subtree exceeding max depth 8',
        },
      });
      expect(tooDeep.statusCode).toBe(422);

      // Reparent G1 under P5 (depth 5) -> G1 becomes 6, G2 MUST cascade to 7, LEAF MUST cascade to 8!
      const okReparent = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/accounts/${g1.id}`,
        headers: authHeaders(ctrl),
        payload: {
          parentAccountId: p5.id,
          version: g1.version,
          reason: 'Reparent subtree to exact depth boundary 8',
        },
      });
      expect(okReparent.statusCode).toBe(200);
      expect(okReparent.json<AccountDto>().hierarchyDepth).toBe(6);

      const listSub = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts?search=SUB-&page=1&limit=20',
        headers: authHeaders(ctrl),
      });
      const subItems = new Map(
        listSub.json<{ items: AccountDto[] }>().items.map((a) => [a.code, a.hierarchyDepth]),
      );
      expect(subItems.get('SUB-G1')).toBe(6);
      expect(subItems.get('SUB-G2')).toBe(7);
      expect(subItems.get('SUB-LEAF')).toBe(8);

      // DB-01 Multi-Connection Write-Skew Test: Account deactivation vs Control Account Mapping!
      const raceAcc = await createAcc('RACE-CTRL-ACC', null, true);
      const conn1 = await pool.connect();
      const conn2 = await pool.connect();
      try {
        await conn1.query('BEGIN');
        await conn2.query('BEGIN');
        await setLocalCompanyScope(conn1, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await setLocalCompanyScope(conn2, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);

        const deactivateOp = conn1
          .query(
            `UPDATE accounting.accounts SET status = 'inactive', updated_at = NOW() WHERE id = $1::uuid`,
            [raceAcc.id],
          )
          .then(async () => {
            await conn1.query('COMMIT');
            return 'DEACTIVATE_COMMITTED';
          })
          .catch(async () => {
            await conn1.query('ROLLBACK');
            return 'DEACTIVATE_REJECTED';
          });

        const mapOp = conn2
          .query(
            `INSERT INTO accounting.control_account_mappings (id, tenant_id, company_id, purpose, scope_qualifier, account_id, status, updated_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'trade_receivables', 'default', $4::uuid, 'active', NOW())`,
            [randomUUID(), TENANT_A, COMPANY_A1, raceAcc.id],
          )
          .then(async () => {
            await conn2.query('COMMIT');
            return 'MAP_COMMITTED';
          })
          .catch(async () => {
            await conn2.query('ROLLBACK');
            return 'MAP_REJECTED';
          });

        const resPair = await Promise.all([deactivateOp, mapOp]);
        expect(resPair.filter((x) => x.endsWith('_COMMITTED')).length).toBe(1);
      } finally {
        conn1.release();
        conn2.release();
      }

      // Repeat write-skew test for Posting Account Mapping vs Account Deactivation!
      const racePostAcc = await createAcc('RACE-POST-ACC', null, true);
      const conn3 = await pool.connect();
      const conn4 = await pool.connect();
      try {
        await conn3.query('BEGIN');
        await conn4.query('BEGIN');
        await setLocalCompanyScope(conn3, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await setLocalCompanyScope(conn4, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);

        const dOp = conn3
          .query(
            `UPDATE accounting.accounts SET status = 'inactive', updated_at = NOW() WHERE id = $1::uuid`,
            [racePostAcc.id],
          )
          .then(async () => {
            await conn3.query('COMMIT');
            return 'DEACTIVATE_COMMITTED';
          })
          .catch(async () => {
            await conn3.query('ROLLBACK');
            return 'DEACTIVATE_REJECTED';
          });

        const pOp = conn4
          .query(
            `INSERT INTO accounting.posting_account_mappings (id, tenant_id, company_id, event_code, mapping_role, account_id, is_mandatory, status, updated_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'walk_in_cash_sale', 'cash_debit', $4::uuid, true, 'active', NOW())`,
            [randomUUID(), TENANT_A, COMPANY_A1, racePostAcc.id],
          )
          .then(async () => {
            await conn4.query('COMMIT');
            return 'POSTMAP_COMMITTED';
          })
          .catch(async () => {
            await conn4.query('ROLLBACK');
            return 'POSTMAP_REJECTED';
          });

        const postPair = await Promise.all([dOp, pOp]);
        expect(postPair.filter((x) => x.endsWith('_COMMITTED')).length).toBe(1);
      } finally {
        conn3.release();
        conn4.release();
      }
    });

    it('4. Template Idempotency Payload Mismatch (APP-02), CSV Digest Binding, Concurrent CSV Imports & Multi-Scale FX (0/2/3 Decimals) with Rate/Policy Traceability', async () => {
      const api = getApp();
      const ctrl = await signToken(USERS.CTRL_A1.subject, 'aal2');
      const appr = await signToken(USERS.APPR_A1.subject, 'aal2');

      // 4a. Template idempotency key payload mismatch MUST fail 409!
      const tplList = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/account-templates',
        headers: authHeaders(ctrl),
      });
      const tplId = tplList.json<{ items: { id: string }[] }>().items[0]?.id ?? '';
      expect(tplId).toBeTruthy();

      const applyKey = 'p04a-idemp-key-001';
      const applyOk = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${tplId}/apply`,
        headers: { ...authHeaders(ctrl), [IDEMPOTENCY_KEY_HEADER]: applyKey },
        payload: { conflictStrategy: 'skip_existing', reason: 'Apply template cleanly' },
      });
      expect(applyOk.statusCode).toBe(201);
      expect(applyOk.json().replayed).toBe(false);

      // Reusing same key with DIFFERENT conflictStrategy MUST fail 409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH!
      const mismatchStrategy = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${tplId}/apply`,
        headers: { ...authHeaders(ctrl), [IDEMPOTENCY_KEY_HEADER]: applyKey },
        payload: { conflictStrategy: 'reject_on_conflict', reason: 'Mismatch strategy attempt' },
      });
      expect(mismatchStrategy.statusCode).toBe(409);
      expect(mismatchStrategy.json().code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

      // Reusing same key with DIFFERENT templateId MUST ALSO fail 409!
      const mismatchTpl = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${randomUUID()}/apply`,
        headers: { ...authHeaders(ctrl), [IDEMPOTENCY_KEY_HEADER]: applyKey },
        payload: { conflictStrategy: 'skip_existing', reason: 'Mismatch template attempt' },
      });
      expect(mismatchTpl.statusCode).toBe(409);
      expect(mismatchTpl.json().code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

      // 4b. CSV Dry-Run SHA-256 Digest Binding & Concurrent CSV Import Serialization
      const csvA = [
        'code,name,classification,reporting_subcategory,normal_balance,is_posting_account',
        'IMP-DIG-01,Digest Verified Expense,expense,operating_expense,debit,true',
      ].join('\n');
      const csvTampered = [
        'code,name,classification,reporting_subcategory,normal_balance,is_posting_account',
        'IMP-DIG-01,TAMPERED Account Name,expense,operating_expense,debit,true',
      ].join('\n');

      const dryRun = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts/import/validate',
        headers: authHeaders(ctrl),
        payload: { csvContent: csvA },
      });
      expect(dryRun.statusCode).toBe(200);
      const digest = dryRun.json<{ valid: boolean; validationDigest: string }>().validationDigest;
      expect(digest).toMatch(/^[a-f0-9]{64}$/);

      // Tampered payload with dry-run digest MUST fail 409 IMPORT_PAYLOAD_DIGEST_MISMATCH!
      const tamperConfirm = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts/import/confirm',
        headers: authHeaders(ctrl),
        payload: {
          csvContent: csvTampered,
          expectedValidationDigest: digest,
          reason: 'Tampered payload after dry-run must be rejected',
        },
      });
      expect(tamperConfirm.statusCode).toBe(409);
      expect(tamperConfirm.json().code).toBe('IMPORT_PAYLOAD_DIGEST_MISMATCH');

      // Two concurrent CSV confirms for the same code serialize cleanly: exactly 1 succeeds (201), 1 fails (422)!
      const [imp1, imp2] = await Promise.all([
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts/import/confirm',
          headers: authHeaders(ctrl),
          payload: {
            csvContent: csvA,
            expectedValidationDigest: digest,
            reason: 'Concurrent CSV import 1',
          },
        }),
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts/import/confirm',
          headers: authHeaders(ctrl),
          payload: {
            csvContent: csvA,
            expectedValidationDigest: digest,
            reason: 'Concurrent CSV import 2',
          },
        }),
      ]);
      expect([imp1.statusCode, imp2.statusCode].sort()).toEqual([201, 422]);

      // 4c. Zero (JPY), Two (MYR), and Three (KWD) Decimal Currency Conversion + Rate/Policy Audit Reference!
      for (const cur of ['MYR', 'JPY', 'KWD']) {
        const res = await api.inject({
          method: 'PUT',
          url: '/api/v1/accounting/currencies',
          headers: authHeaders(ctrl),
          payload: { currencyCode: cur, status: 'active', reason: `Enable ${cur} for FX audit` },
        });
        expect(res.statusCode).toBe(200);
      }

      const jpyRateDraft = (
        await api.inject({
          method: 'POST',
          url: '/api/v1/accounting/exchange-rates',
          headers: authHeaders(ctrl),
          payload: {
            sourceCurrencyCode: 'MYR',
            targetCurrencyCode: 'JPY',
            rate: '34.1234567891',
            effectiveDate: '2026-07-05',
          },
        })
      ).json<ExchangeRateDto>();

      const kwdRateDraft = (
        await api.inject({
          method: 'POST',
          url: '/api/v1/accounting/exchange-rates',
          headers: authHeaders(ctrl),
          payload: {
            sourceCurrencyCode: 'MYR',
            targetCurrencyCode: 'KWD',
            rate: '0.0691234567',
            effectiveDate: '2026-07-05',
          },
        })
      ).json<ExchangeRateDto>();

      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/accounting/exchange-rates/${jpyRateDraft.id}/approve`,
            headers: authHeaders(appr),
            payload: { version: jpyRateDraft.version, reason: 'Approve MYR/JPY spot rate' },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/accounting/exchange-rates/${kwdRateDraft.id}/approve`,
            headers: authHeaders(appr),
            payload: { version: kwdRateDraft.version, reason: 'Approve MYR/KWD spot rate' },
          })
        ).statusCode,
      ).toBe(200);

      // Zero-decimal JPY conversion returns integer string + exact exchangeRateId + approved policyVersion
      const convJpy = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=100.00&sourceCurrencyCode=MYR&targetCurrencyCode=JPY&effectiveDate=2026-07-05',
        headers: authHeaders(ctrl),
      });
      expect(convJpy.statusCode).toBe(200);
      expect(convJpy.json()).toMatchObject({
        exchangeRateId: jpyRateDraft.id,
        policyVersion: 3,
        targetMinorUnitScale: 0,
        convertedAmount: '3412',
      });

      // Three-decimal KWD conversion returns 3-decimal string + exact exchangeRateId
      const convKwd = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=100.00&sourceCurrencyCode=MYR&targetCurrencyCode=KWD&effectiveDate=2026-07-05',
        headers: authHeaders(ctrl),
      });
      expect(convKwd.statusCode).toBe(200);
      expect(convKwd.json()).toMatchObject({
        exchangeRateId: kwdRateDraft.id,
        policyVersion: 3,
        targetMinorUnitScale: 3,
        convertedAmount: '6.912',
      });
    });

    it('5. Exact 89-Account Travel Template Verification (18/71/20/3) & Audit TRUNCATE Protection (DB-04)', async () => {
      const migrator = getMigratorPool();
      const runtime = getRuntimePool();

      // Verify exact DB counts for MY_TRAVEL_AGENCY_ILLUSTRATIVE v1.0.0
      const stats = await migrator.query<{
        total: string;
        groups: string;
        posting: string;
        control_cnt: string;
        contra_cnt: string;
        distinct_purposes: string;
      }>(`
        SELECT
          COUNT(*)::text AS total,
          COUNT(*) FILTER (WHERE is_posting_account = false)::text AS groups,
          COUNT(*) FILTER (WHERE is_posting_account = true)::text AS posting,
          COUNT(*) FILTER (WHERE is_control_account = true)::text AS control_cnt,
          COUNT(*) FILTER (WHERE is_contra = true)::text AS contra_cnt,
          COUNT(DISTINCT suggested_control_purpose)::text AS distinct_purposes
        FROM accounting.account_template_items i
        JOIN accounting.account_templates t ON t.id = i.template_id
        WHERE t.code = 'MY_TRAVEL_AGENCY_ILLUSTRATIVE' AND t.template_version = '1.0.0'
      `);
      expect(stats.rows[0]).toEqual({
        total: '89',
        groups: '18',
        posting: '71',
        control_cnt: '20',
        contra_cnt: '3',
        distinct_purposes: '20',
      });

      // Verify TRUNCATE blocked on BOTH audit tables for BOTH erp_app_runtime AND table owner erp_migrator!
      await expect(
        runtime.query(`TRUNCATE TABLE audit.financial_configuration_events`),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        migrator.query(`TRUNCATE TABLE audit.financial_configuration_events`),
      ).rejects.toThrow(/append-only; TRUNCATE operations are strictly prohibited/i);
      await expect(migrator.query(`TRUNCATE TABLE audit.security_events`)).rejects.toThrow(
        /append-only; TRUNCATE operations are strictly prohibited/i,
      );

      // Verify direct SQL FX approved row with NULL approver rejected by ck_exchange_rates_approved_metadata
      const c = await runtime.connect();
      try {
        await c.query('BEGIN');
        await setLocalCompanyScope(c, TENANT_A, COMPANY_A2, USERS.CTRL_A1.userId);
        await expect(
          c.query(
            `INSERT INTO config.exchange_rates (
              id, tenant_id, company_id, source_currency_code, target_currency_code,
              rate, effective_date, status, created_by_user_id, updated_at
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'SGD', 'MYR', 3.3000000000, '2026-08-01', 'approved', $4::uuid, NOW())`,
            [randomUUID(), TENANT_A, COMPANY_A2, USERS.CTRL_A1.userId],
          ),
        ).rejects.toThrow(/ck_exchange_rates_approved_metadata/i);
        await c.query('ROLLBACK');
      } finally {
        await c.query('ROLLBACK').catch(() => undefined);
        c.release();
      }
    });
  },
);
