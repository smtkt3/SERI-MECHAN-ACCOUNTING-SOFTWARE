import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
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
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres } from './disposable-postgres';
import {
  recordPhase04ANativeIdentity,
  recordPhase04ARoutedIdentity,
  rehearseErpBackupRestore,
} from './financial-backup-rehearsal';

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

describe(
  'Phase 04A Financial Integrity, Multi-Connection Concurrency & Security Remediation Suite',
  { concurrent: false },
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

      container = await startDisposablePostgres('travel_erp_phase04a_audit');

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
        await adminPool.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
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

      // Replay the full migration history as the non-superuser erp_migrator.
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
      const outcomes = [app1, app2].map((response) => ({
        status: response.statusCode,
        code: response.statusCode === 200 ? null : response.json<{ code?: string }>().code,
      }));
      const persisted = await withCompany(
        async (client) =>
          (
            await client.query<{
              policy_version: number;
              status: string;
              approvals: number;
            }>(
              `SELECT v.policy_version,v.status,
        (SELECT count(*)::int FROM audit.financial_configuration_events e
         WHERE e.entity_id=v.id::text AND e.action='financial_configuration.approved') AS approvals
        FROM config.accounting_policy_versions v WHERE v.id=ANY($1::uuid[]) ORDER BY v.policy_version`,
              [[v1?.id, v2?.id]],
            )
          ).rows,
      );
      const evidence = JSON.stringify({ outcomes, persisted });
      process.stdout.write('DEBUG09_POLICY_RACE ' + evidence + '\n');
      expect(
        persisted.filter((row) => row.status === 'approved' && row.approvals === 1),
        evidence,
      ).toHaveLength(1);
      expect(
        persisted.filter((row) => row.status === 'pending_approval' && row.approvals === 0),
        evidence,
      ).toHaveLength(1);
      expect(outcomes.map((result) => result.status).sort(), evidence).toEqual([200, 422]);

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
        isControlAccount = false,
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
            isControlAccount,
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
      const raceAcc = await createAcc('RACE-CTRL-ACC', null, true, true);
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

    const accountingApi = '/api/v1/accounting';

    async function beginConfigurationTransaction(
      client: PoolClient,
      companyId: string = COMPANY_A1,
    ): Promise<void> {
      await client.query(
        "BEGIN; SET LOCAL lock_timeout = '4s'; SET LOCAL statement_timeout = '5s'",
      );
      await setLocalCompanyScope(client, TENANT_A, companyId, USERS.CTRL_A1.userId);
    }

    async function withCompany<T>(
      operation: (client: PoolClient) => Promise<T>,
      companyId: string = COMPANY_A1,
    ): Promise<T> {
      const client = await getRuntimePool().connect();
      try {
        await beginConfigurationTransaction(client, companyId);
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }

    async function seedMappedTestAccount(
      code: string,
      control: boolean,
      companyId: string = COMPANY_A1,
    ): Promise<string> {
      const id = randomUUID();
      await withCompany(
        (client) =>
          client.query(
            `INSERT INTO accounting.accounts (
              id, tenant_id, company_id, code, name, classification, reporting_subcategory,
              normal_balance, is_posting_account, is_control_account, status, updated_at
            ) VALUES ($1,$2,$3,$4,$4,'asset','current_asset','debit',true,$5,'active',now())`,
            [id, TENANT_A, companyId, code, control],
          ),
        companyId,
      );
      return id;
    }

    function insertControlMapping(
      client: PoolClient,
      accountId: string,
      scope: string,
      status: 'active' | 'inactive' = 'active',
    ) {
      return client.query(
        `INSERT INTO accounting.control_account_mappings (
          id, tenant_id, company_id, purpose, scope_qualifier, account_id, status, updated_at
        ) VALUES ($1,$2,$3,'trade_receivables',$4,$5,$6,now()) RETURNING id`,
        [randomUUID(), TENANT_A, COMPANY_A1, scope, accountId, status],
      );
    }

    function insertPostingMapping(
      client: PoolClient,
      accountId: string,
      role: string,
      effectiveFrom: string | null = null,
    ) {
      return client.query(
        `INSERT INTO accounting.posting_account_mappings (
          id, tenant_id, company_id, event_code, mapping_role, account_id, status, effective_from, updated_at
        ) VALUES ($1,$2,$3,'walk_in_cash_sale',$4,$5,'active',$6,now()) RETURNING id`,
        [randomUUID(), TENANT_A, COMPANY_A1, role, accountId, effectiveFrom],
      );
    }

    async function waitForAdvisoryBlock(
      holder: PoolClient,
      waiterPid: number | null = null,
    ): Promise<void> {
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0]?.pid;
      if (holderPid === undefined) throw new Error('Expected an active PostgreSQL blocker');
      await expect
        .poll(
          async () => {
            const result = await getRuntimePool().query<{ blocked: boolean }>(
              `SELECT EXISTS(
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
              AND $1::int = ANY(pg_blocking_pids(pid)) AND ($2::int IS NULL OR pid = $2)
          ) AS blocked`,
              [holderPid, waiterPid],
            );
            return result.rows[0]?.blocked;
          },
          { timeout: 2_500, interval: 30 },
        )
        .toBe(true);
    }

    it('rejects restricted SQL edits that would invalidate existing control and ordinary posting mappings', async () => {
      const control = await seedMappedTestAccount('P09-CONTROL', true);
      const ordinary = await seedMappedTestAccount('P09-POSTING', false);
      await withCompany(async (client) => {
        await insertControlMapping(client, control, 'p09-guard');
        await insertPostingMapping(client, ordinary, 'p09_ordinary', '2035-01-01');
      });
      const mutations = [
        [control, 'is_posting_account=false, is_control_account=false'],
        [ordinary, 'is_posting_account=false'],
        [control, 'is_control_account=false'],
        [control, "classification='liability'"],
        [control, "status='draft'"],
        [ordinary, "effective_to='2034-12-31'"],
      ] as const;
      for (const [id, mutation] of mutations) {
        await expect(
          withCompany((client) =>
            client.query(`UPDATE accounting.accounts SET ${mutation} WHERE id=$1`, [id]),
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: expect.stringContaining('MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT'),
        });
      }
      await expect(
        withCompany((client) =>
          client.query("UPDATE accounting.accounts SET status='inactive' WHERE id=$1", [ordinary]),
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message: expect.stringContaining('Cannot deactivate'),
      });
      await expect(
        withCompany((client) => insertControlMapping(client, ordinary, 'p09-not-control')),
      ).rejects.toMatchObject({
        code: '23514',
        message: expect.stringContaining('CONTROL_ACCOUNT_FLAG_REQUIRED'),
      });
      await withCompany(async (client) => {
        const rows = await client.query(
          'SELECT is_control_account, is_posting_account FROM accounting.accounts WHERE id=$1',
          [ordinary],
        );
        expect(rows.rows).toEqual([{ is_control_account: false, is_posting_account: true }]);
      });
    });

    it.each(['create', 'activate', 'replace'] as const)(
      'serializes a competing control mapping %s with account eligibility changes',
      async (operation) => {
        const target = await seedMappedTestAccount(`P09-TARGET-${operation}`, true);
        const other = await seedMappedTestAccount(`P09-ORIGINAL-${operation}`, true);
        const unrelated = await seedMappedTestAccount(
          `P09-UNRELATED-${operation}`,
          false,
          COMPANY_A2,
        );
        const scope = `p09-race-${operation}`;
        if (operation !== 'create') {
          await withCompany((client) =>
            insertControlMapping(
              client,
              other,
              scope,
              operation === 'activate' ? 'inactive' : 'active',
            ),
          );
        }

        const holder = await getRuntimePool().connect();
        const waiter = await getRuntimePool().connect();
        try {
          await beginConfigurationTransaction(holder);
          await beginConfigurationTransaction(waiter);
          const waiterPid = (await waiter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
            .rows[0]?.pid;
          if (waiterPid === undefined) throw new Error('Expected an active PostgreSQL waiter');
          await holder.query(
            'UPDATE accounting.accounts SET is_control_account=false WHERE id=$1',
            [target],
          );
          const pending = (
            operation === 'create'
              ? insertControlMapping(waiter, target, scope)
              : waiter.query(
                  "UPDATE accounting.control_account_mappings SET account_id=$1, status='active' WHERE scope_qualifier=$2",
                  [target, scope],
                )
          ).then(
            () => null,
            (error: unknown) => error,
          );
          await waitForAdvisoryBlock(holder, waiterPid);
          await withCompany(
            (client) =>
              client.query('UPDATE accounting.accounts SET is_posting_account=false WHERE id=$1', [
                unrelated,
              ]),
            COMPANY_A2,
          );
          await holder.query('COMMIT');
          expect(await pending).toMatchObject({
            code: '23514',
            message: expect.stringContaining('CONTROL_ACCOUNT_FLAG_REQUIRED'),
          });
          await waiter.query('ROLLBACK');
          await withCompany(async (client) => {
            const result = await client.query(
              'SELECT account_id, status FROM accounting.control_account_mappings WHERE scope_qualifier=$1',
              [scope],
            );
            expect(result.rows).toEqual(
              operation === 'create'
                ? []
                : [{ account_id: other, status: operation === 'activate' ? 'inactive' : 'active' }],
            );
          });
        } finally {
          await Promise.all([holder.query('ROLLBACK'), waiter.query('ROLLBACK')]);
          holder.release();
          waiter.release();
        }
      },
    );

    it('validates posting eligibility against a mapping committed by another connection while the API edit is waiting', async () => {
      const target = await seedMappedTestAccount('P09-API-RACE', false);
      const holder = await getRuntimePool().connect();
      const headers = authHeaders(await signToken(USERS.CTRL_A1.subject));
      try {
        await beginConfigurationTransaction(holder);
        await insertPostingMapping(holder, target, 'p09_api_race');
        const edit = getApp().inject({
          method: 'PATCH',
          url: `${accountingApi}/accounts/${target}`,
          headers,
          payload: { version: 1, isPostingAccount: false, reason: 'Synthetic eligibility change' },
        });
        await waitForAdvisoryBlock(holder);
        await holder.query('COMMIT');
        const response = await edit;
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({ code: 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT' });
        await withCompany(async (client) => {
          const result = await client.query(
            'SELECT version, is_posting_account FROM accounting.accounts WHERE id=$1',
            [target],
          );
          expect(result.rows).toEqual([{ version: 1, is_posting_account: true }]);
          const audit = await client.query(
            'SELECT id FROM audit.financial_configuration_events WHERE entity_id=$1',
            [target],
          );
          expect(audit.rows).toHaveLength(0);
        });
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('requires audited mapping deactivation or replacement before a NestJS account eligibility edit', async () => {
      const api = getApp();
      const headers = authHeaders(await signToken(USERS.CTRL_A1.subject));
      const original = await seedMappedTestAccount('P09-API-ORIGINAL', false);
      const replacement = await seedMappedTestAccount('P09-API-REPLACEMENT', false);
      const control = (accountId: string, status: 'active' | 'inactive' = 'active') =>
        api.inject({
          method: 'PATCH',
          url: `${accountingApi}/control-accounts`,
          headers,
          payload: {
            mappings: [
              { accountId, purpose: 'trade_receivables', scopeQualifier: 'p09-api', status },
            ],
            reason: 'Synthetic controlled remapping',
          },
        });
      const posting = (accountId: string) =>
        api.inject({
          method: 'PATCH',
          url: `${accountingApi}/posting-configuration`,
          headers,
          payload: {
            mappings: [{ accountId, eventCode: 'walk_in_cash_sale', mappingRole: 'p09_replace' }],
            reason: 'Synthetic posting replacement',
          },
        });
      expect((await control(original)).statusCode).toBe(200);
      expect((await posting(original)).statusCode).toBe(200);

      const edit = (isPostingAccount: boolean) =>
        api.inject({
          method: 'PATCH',
          url: `${accountingApi}/accounts/${original}`,
          headers,
          payload: {
            version: 2,
            isPostingAccount,
            isControlAccount: false,
            reason: 'Synthetic account flag change',
          },
        });
      for (const value of [true, false]) {
        const rejected = await edit(value);
        expect(rejected.statusCode).toBe(409);
        expect(rejected.json()).toMatchObject({ code: 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT' });
      }
      const deactivation = await api.inject({
        method: 'POST',
        url: `${accountingApi}/accounts/${original}/deactivate`,
        headers,
        payload: { version: 2, targetStatus: 'inactive', reason: 'Synthetic account deactivation' },
      });
      expect(deactivation.statusCode).toBe(409);
      expect(deactivation.json()).toMatchObject({ code: 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT' });

      expect((await control(original, 'inactive')).statusCode).toBe(200);
      const stillMapped = await edit(false);
      expect(stillMapped.statusCode).toBe(409);
      expect(stillMapped.json()).toMatchObject({ code: 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT' });
      expect((await posting(replacement)).statusCode).toBe(200);
      expect((await edit(false)).statusCode).toBe(200);

      await withCompany(async (client) => {
        const history = await client.query(
          `SELECT previous_values->>'accountId' AS previous_account, new_values->>'accountId' AS account
            FROM audit.financial_configuration_events
            WHERE action='posting_config.updated' AND new_values->>'mappingRole'='p09_replace'`,
        );
        expect(history.rows).toEqual([{ previous_account: original, account: replacement }]);
        const inactive = await client.query(
          "SELECT account_id, status FROM accounting.control_account_mappings WHERE scope_qualifier='p09-api'",
        );
        expect(inactive.rows).toEqual([{ account_id: original, status: 'inactive' }]);
        const replacementFlags = await client.query(
          'SELECT is_control_account FROM accounting.accounts WHERE id=$1',
          [replacement],
        );
        expect(replacementFlags.rows).toEqual([{ is_control_account: false }]);
      });
    });

    it('rolls back control promotion, mapping and audit when a later mapping in the NestJS batch fails', async () => {
      const target = await seedMappedTestAccount('P09-ROLLBACK', false);
      const response = await getApp().inject({
        method: 'PATCH',
        url: `${accountingApi}/control-accounts`,
        headers: authHeaders(await signToken(USERS.CTRL_A1.subject)),
        payload: {
          mappings: [
            { accountId: target, purpose: 'trade_receivables', scopeQualifier: 'p09-failed' },
            { accountId: target, purpose: 'trade_payables', scopeQualifier: 'p09-failed' },
          ],
          reason: 'Synthetic mapping batch rollback',
        },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ code: 'INVALID_CONTROL_ACCOUNT_CLASSIFICATION' });
      await withCompany(async (client) => {
        const account = await client.query(
          'SELECT is_control_account, version FROM accounting.accounts WHERE id=$1',
          [target],
        );
        expect(account.rows).toEqual([{ is_control_account: false, version: 1 }]);
        const mappings = await client.query(
          "SELECT id FROM accounting.control_account_mappings WHERE scope_qualifier='p09-failed'",
        );
        expect(mappings.rows).toHaveLength(0);
        const audit = await client.query(
          "SELECT id FROM audit.financial_configuration_events WHERE new_values->>'scopeQualifier'='p09-failed'",
        );
        expect(audit.rows).toHaveLength(0);
      });
    });

    it('takes the calendar advisory lock before generation locks the financial year and rejects year changes that strand adjustment periods', async () => {
      const year = randomUUID();
      await withCompany((client) =>
        client.query(
          `INSERT INTO accounting.financial_years
          (id, tenant_id, company_id, code, name, start_date, end_date, status, updated_at)
          VALUES ($1,$2,$3,'P09-FY','Synthetic Calendar','2040-01-01','2040-12-31','open', now())`,
          [year, TENANT_A, COMPANY_A1],
        ),
      );
      const writer = await getRuntimePool().connect();
      const headers = authHeaders(await signToken(USERS.CTRL_A1.subject));
      try {
        await beginConfigurationTransaction(writer);
        await writer.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `accounting_calendar:${TENANT_A}:${COMPANY_A1}`,
        ]);
        const generate = getApp().inject({
          method: 'POST',
          url: `${accountingApi}/financial-years/${year}/generate-periods`,
          headers,
          payload: { initialStatus: 'open', includeAdjustmentPeriod: true },
        });
        await waitForAdvisoryBlock(writer);
        await writer.query(
          "UPDATE accounting.financial_years SET end_date='2040-11-30' WHERE id=$1",
          [year],
        );
        await writer.query('COMMIT');
        const result = await generate;
        expect(result.statusCode).toBe(201);
        expect(result.json()).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({
              periodType: 'adjustment',
              startDate: '2040-11-30',
              endDate: '2040-11-30',
            }),
          ]),
        });
        await expect(
          withCompany((client) =>
            client.query(
              "UPDATE accounting.financial_years SET end_date='2040-12-31' WHERE id=$1",
              [year],
            ),
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: expect.stringContaining('ADJUSTMENT_PERIOD_YEAR_END_CONFLICT'),
        });
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }
    });

    it('serializes ordinary period inserts and rejects a committed overlap after the calendar lock clears', async () => {
      const year = randomUUID();
      await withCompany((client) =>
        client.query(
          `INSERT INTO accounting.financial_years
          (id, tenant_id, company_id, code, name, start_date, end_date, status, updated_at)
          VALUES ($1,$2,$3,'P09-FY2','Synthetic Calendar','2042-01-01','2042-12-31','open', now())`,
          [year, TENANT_A, COMPANY_A1],
        ),
      );
      const holder = await getRuntimePool().connect();
      const waiter = await getRuntimePool().connect();
      const addPeriod = (client: PoolClient, number: number) =>
        client.query(
          `INSERT INTO accounting.accounting_periods
          (id,tenant_id,company_id,financial_year_id,period_number,code,name,period_type,start_date,end_date,status,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$6,'ordinary','2042-01-01','2042-01-31','open',now())`,
          [randomUUID(), TENANT_A, COMPANY_A1, year, number, `P09-PERIOD-${String(number)}`],
        );
      try {
        await beginConfigurationTransaction(holder);
        await beginConfigurationTransaction(waiter);
        const waiterPid = (await waiter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
          .rows[0]?.pid;
        if (waiterPid === undefined) throw new Error('Expected an active PostgreSQL waiter');
        await addPeriod(holder, 1);
        const pending = addPeriod(waiter, 2).then(
          () => null,
          (error: unknown) => error,
        );
        await waitForAdvisoryBlock(holder, waiterPid);
        await holder.query('COMMIT');
        expect(await pending).toMatchObject({
          code: '23P01',
          message: expect.stringContaining('overlaps'),
        });
      } finally {
        await Promise.all([holder.query('ROLLBACK'), waiter.query('ROLLBACK')]);
        holder.release();
        waiter.release();
      }
    });
    it('restores all 12 ERP schemas and the complete Prisma history from one PostgreSQL snapshot', async () => {
      if (!container) throw new Error('PostgreSQL test container was not started');
      await seedMappedTestAccount('P09-BACKUP-A1', false);
      await seedMappedTestAccount('P09-BACKUP-A2', false, COMPANY_A2);
      await rehearseErpBackupRestore(
        container,
        buildRoleConnectionUrl(
          container.getConnectionUri(),
          'erp_app_runtime',
          'local_dev_runtime_only',
        ),
        TENANT_A,
        COMPANY_A1,
        resolve(DATABASE_PKG_DIR, 'prisma/migrations'),
        readFileSync(INIT_ROLES_SQL_PATH, 'utf8'),
      );
    });

    it('rejects unbound company mutations and stale-snapshot isolation in the restricted runtime', async () => {
      const account = await seedMappedTestAccount('P09-SCOPE-AND-ISOLATION', false);
      const client = await getRuntimePool().connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await setLocalCompanyScope(client, TENANT_A, COMPANY_A1, USERS.CTRL_A1.userId);
        await expect(
          client.query('UPDATE accounting.accounts SET is_posting_account=false WHERE id=$1', [
            account,
          ]),
        ).rejects.toMatchObject({
          code: '25000',
          message: expect.stringContaining('READ COMMITTED'),
        });
        await client.query('ROLLBACK');

        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('app.current_tenant_id',$1,true), set_config('app.current_scope_level','tenant',true)",
          [TENANT_A],
        );
        await expect(
          client.query('UPDATE accounting.accounts SET is_posting_account=false WHERE id=$1', [
            account,
          ]),
        ).rejects.toMatchObject({
          code: '42501',
          message: expect.stringContaining('explicit tenant and company scope'),
        });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('aborts Migration 09 on inconsistent Phase 04A data as the restricted migrator without repairing or weakening RLS', async () => {
      if (!container) throw new Error('PostgreSQL test container was not started');
      const base = new URL(container.getConnectionUri());
      const create = await container.exec([
        'createdb',
        '-U',
        'postgres',
        'travel_erp_phase04a_dirty',
      ]);
      expect(create.exitCode).toBe(0);
      await recordPhase04ANativeIdentity(container, 'travel_erp_phase04a_dirty', 'dirty-created');
      base.pathname = '/travel_erp_phase04a_dirty';
      const options = {
        environment: 'test' as const,
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04a-dirty-replay',
      };
      const admin = createManagedPgPool({ ...options, connectionString: base.href });
      const migratorUrl = buildRoleConnectionUrl(
        base.href,
        'erp_migrator',
        'local_dev_migrator_only',
      );
      const migrate = createManagedPgPool({ ...options, connectionString: migratorUrl });
      const runtime = createManagedPgPool({
        ...options,
        connectionString: buildRoleConnectionUrl(
          base.href,
          'erp_app_runtime',
          'local_dev_runtime_only',
        ),
      });
      try {
        await admin.query(readFileSync(INIT_ROLES_SQL_PATH, 'utf8'));
        await recordPhase04ARoutedIdentity(container, admin, 'dirty-bootstrapped');
        const migrationsPath = resolve(DATABASE_PKG_DIR, 'prisma/migrations');
        const migrations = readdirSync(migrationsPath, { withFileTypes: true })
          .filter((item) => item.isDirectory())
          .map((item) => item.name)
          .sort();
        const newMigration = '20261129040300_phase04a_mapped_account_and_calendar_integrity';
        const index = migrations.indexOf(newMigration);
        expect(index).toBe(8);
        const prior = migrations.slice(0, index);
        expect(prior).toHaveLength(8);
        for (const directory of prior) {
          await migrate.query(
            readFileSync(resolve(migrationsPath, directory, 'migration.sql'), 'utf8'),
          );
        }
        await seedDevelopmentDatabase(migratorUrl, 'test');
        const account = randomUUID();
        const config = await runtime.connect();
        try {
          await beginConfigurationTransaction(config);
          await config.query(
            `INSERT INTO accounting.accounts (
              id, tenant_id, company_id, code, name, classification, reporting_subcategory,
              normal_balance, is_posting_account, status, updated_at
            ) VALUES ($1,$2,$3,'P09-DIRTY','Synthetic dirty migration fixture','asset','current_asset',
              'debit',true,'active',now())`,
            [account, TENANT_A, COMPANY_A1],
          );
          await insertPostingMapping(config, account, 'p09_dirty');
          await config.query(
            'UPDATE accounting.accounts SET is_posting_account=false WHERE id=$1',
            [account],
          );
          await config.query('COMMIT');
        } finally {
          await config.query('ROLLBACK');
          config.release();
        }

        const deploy = await migrate.connect();
        try {
          await expect(
            deploy.query(
              readFileSync(resolve(migrationsPath, newMigration, 'migration.sql'), 'utf8'),
            ),
          ).rejects.toMatchObject({
            code: '23514',
            message: expect.stringContaining('pre-existing invalid active account mappings'),
          });
          await deploy.query('ROLLBACK');
          expect(
            (
              await deploy.query(
                "SELECT policyname FROM pg_policies WHERE policyname='migration_09_validate'",
              )
            ).rows,
          ).toHaveLength(0);
          expect(
            (
              await deploy.query(
                "SELECT tgname FROM pg_trigger WHERE tgname='trg_accounts_lock_company_coa'",
              )
            ).rows,
          ).toHaveLength(0);
        } finally {
          await deploy.query('ROLLBACK');
          deploy.release();
        }
        const invalidRow = await admin.query(
          `SELECT a.relrowsecurity, a.relforcerowsecurity, x.is_posting_account, m.status
            FROM pg_class a CROSS JOIN accounting.accounts x
            JOIN accounting.posting_account_mappings m ON m.account_id=x.id
            WHERE a.oid='accounting.accounts'::regclass AND x.id=$1`,
          [account],
        );
        expect(invalidRow.rows).toEqual([
          {
            relrowsecurity: true,
            relforcerowsecurity: true,
            is_posting_account: false,
            status: 'active',
          },
        ]);
      } finally {
        await Promise.all([admin.end(), migrate.end(), runtime.end()]);
      }
    });
  },
);
