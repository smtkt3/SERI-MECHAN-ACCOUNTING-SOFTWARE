import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { createApiApplication } from '@erp/api';
import {
  BRANCH_ID_HEADER,
  COMPANY_ID_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  TENANT_ID_HEADER,
  type AccountDto,
  type AccountingPeriodDto,
  type CompanyFinancialProfileDto,
  type DocumentNumberingPolicyDto,
  type ExchangeRateDto,
  type FinancialConfigurationReadinessDto,
  type FinancialYearDto,
} from '@erp/contracts';
import {
  bootstrapDevelopmentIam,
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  SYNTHETIC_DEV_USERS,
  type PrismaClient,
} from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres } from './disposable-postgres';
import { captureReleaseGateHttp } from './release-gate-http-diagnostics';

const REPO_ROOT = resolve(__dirname, '../..');
const INIT_ROLES_SQL_PATH = resolve(REPO_ROOT, 'infrastructure/docker/postgres/init-roles.sql');
const DATABASE_PKG_DIR = resolve(REPO_ROOT, 'packages/database');

const TENANT_A = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const TENANT_B = SYNTHETIC_DEV_TENANTS.BETA.id;
const COMPANY_A1 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id;
const COMPANY_A2 = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].id;
const COMPANY_B1 = SYNTHETIC_DEV_TENANTS.BETA.companies[0].id;
const BRANCH_A1_KUL = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id;

const PHASE04_USERS = {
  A1_CONTROLLER: {
    userId: '01937000-0000-7400-8000-000000000001',
    subject: 'synth-sub-p04-a1-controller',
    displayName: 'Alpha MY Finance Controller (Synthetic)',
    email: 'controller.a1@alpha-demo.invalid',
    tenantId: TENANT_A,
    companyId: COMPANY_A1,
    branchId: null as string | null,
    roleCode: 'finance_controller',
    scopeLevel: 'company' as const,
  },
  A1_APPROVER: {
    userId: '01937000-0000-7400-8000-000000000002',
    subject: 'synth-sub-p04-a1-approver',
    displayName: 'Alpha MY Approving Officer (Synthetic)',
    email: 'approver.a1@alpha-demo.invalid',
    tenantId: TENANT_A,
    companyId: COMPANY_A1,
    branchId: null as string | null,
    roleCode: 'approving_officer',
    scopeLevel: 'company' as const,
  },
  A2_CONTROLLER: {
    userId: '01937000-0000-7400-8000-000000000003',
    subject: 'synth-sub-p04-a2-controller',
    displayName: 'Alpha SG Finance Controller (Synthetic)',
    email: 'controller.a2@alpha-demo.invalid',
    tenantId: TENANT_A,
    companyId: COMPANY_A2,
    branchId: null as string | null,
    roleCode: 'finance_controller',
    scopeLevel: 'company' as const,
  },
  B1_CONTROLLER: {
    userId: '01937000-0000-7400-8000-000000000004',
    subject: 'synth-sub-p04-b1-controller',
    displayName: 'Beta MY Finance Controller (Synthetic)',
    email: 'controller.b1@beta-demo.invalid',
    tenantId: TENANT_B,
    companyId: COMPANY_B1,
    branchId: null as string | null,
    roleCode: 'finance_controller',
    scopeLevel: 'company' as const,
  },
} as const;

const TEST_ISSUER = 'https://local-phase04-idp.invalid/auth/v1';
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

describe(
  'Phase 04 Real PostgreSQL 17 + Fastify 5 E2E Financial Configuration, Fiscal Calendar & COA Suite (Section 31)',
  { concurrent: false },
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let jwksServer: Server | null = null;
    let app: Awaited<ReturnType<typeof createApiApplication>> | null = null;
    let describeHttp: ReturnType<typeof captureReleaseGateHttp>;
    let migratorPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let runtimePrisma: PrismaClient | null = null;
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
    const getRuntimePrisma = () => {
      if (!runtimePrisma) throw new Error('Runtime Prisma not initialized');
      return runtimePrisma;
    };

    const signToken = async (sub: string, aal: 'aal1' | 'aal2' = 'aal2'): Promise<string> => {
      if (!es256Key) throw new Error('JWKS keypair not initialized');
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        aal,
        session_id: `p04-sess-${sub}`,
        user_metadata: { role: 'platform_super_admin' },
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'p04-es256-v1', typ: 'JWT' })
        .setIssuer(TEST_ISSUER)
        .setAudience(TEST_AUDIENCE)
        .setSubject(sub)
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(es256Key.privateKey);
    };

    const authHeaders = (
      token: string,
      tenantId: string,
      companyId?: string,
      branchId?: string,
    ) => ({
      authorization: `Bearer ${token}`,
      [TENANT_ID_HEADER]: tenantId,
      ...(companyId ? { [COMPANY_ID_HEADER]: companyId } : {}),
      ...(branchId ? { [BRANCH_ID_HEADER]: branchId } : {}),
    });

    beforeAll(async () => {
      es256Key = await generateKeyPair('ES256');
      const pubJwk: JWK = {
        ...(await exportJWK(es256Key.publicKey)),
        kid: 'p04-es256-v1',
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
      await new Promise<void>((resolvePromise) => {
        jwksServer?.listen(0, '127.0.0.1', () => {
          resolvePromise();
        });
      });
      const jwksAddr = jwksServer.address() as AddressInfo;
      const jwksUrl = `http://127.0.0.1:${String(jwksAddr.port)}/auth/v1/.well-known/jwks.json`;

      container = await startDisposablePostgres('travel_erp_phase04_e2e');

      const adminUrl = container.getConnectionUri();
      const adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04-e2e-admin',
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

      // Replay ALL 7 migrations cleanly as non-superuser `erp_migrator`
      runPrismaCommand('migrate deploy', migratorUrl);
      await seedDevelopmentDatabase(migratorUrl, 'test');
      await bootstrapDevelopmentIam(migratorUrl, 'test');

      migratorPool = createManagedPgPool({
        connectionString: migratorUrl,
        environment: 'test',
        maxConnections: 4,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04-e2e-migrator',
      });
      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 8,
        connectTimeoutMs: 5_000,
        applicationName: 'phase04-e2e-runtime',
      });
      runtimePrisma = createPrismaClient(runtimePool);

      // Provision synthetic Phase 04 finance controllers and approving officer via migrator bootstrap
      for (const u of Object.values(PHASE04_USERS)) {
        await migratorPool.query(
          `SELECT platform.bootstrap_upsert_user_access(
            $1::uuid, $2, $3, false, 'supabase', $4,
            $5::uuid, $6::uuid, $7::uuid, $8, $9::platform.access_scope_level,
            $10::uuid, $11::uuid, $12::uuid, $13::uuid, $14::uuid, $15::uuid
          )`,
          [
            u.userId,
            u.displayName,
            u.email,
            u.subject,
            u.tenantId,
            u.companyId,
            u.branchId,
            u.roleCode,
            u.scopeLevel,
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
          SWAGGER_ENABLED: 'true',
          DATABASE_URL: runtimeUrl,
          SUPABASE_URL: 'https://local-phase04-idp.invalid',
          SUPABASE_AUTH_JWKS_URL: jwksUrl,
          SUPABASE_AUTH_ISSUER: TEST_ISSUER,
          SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
          MFA_ENFORCEMENT_MODE: 'enforced',
          INVITATION_DELIVERY_MODE: 'local_capture',
          RATE_LIMIT_MAX: '5000',
        },
      });
      describeHttp = captureReleaseGateHttp(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    }, 240_000);

    afterAll(async () => {
      if (app) await app.close();
      if (runtimePrisma) await runtimePrisma.$disconnect();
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

    it('1. Financial Configuration Lifecycle: unconfigured defaults, company isolation, SoD maker!=approver, MFA AAL2, immutable approved policy & readiness separation', async () => {
      const api = getApp();
      const ctrlA1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');
      const ctrlA1Aal1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal1');
      const apprA1 = await signToken(PHASE04_USERS.A1_APPROVER.subject, 'aal2');
      const apprA1Aal1 = await signToken(PHASE04_USERS.A1_APPROVER.subject, 'aal1');
      const ctrlA2 = await signToken(PHASE04_USERS.A2_CONTROLLER.subject, 'aal2');

      // 1a. Initial profile is explicitly unconfigured (no invented MPERS/MFRS or Dec FYE!)
      const initProfileRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(initProfileRes.statusCode).toBe(200);
      const initProfile = initProfileRes.json<CompanyFinancialProfileDto>();
      expect(initProfile.accountingFramework).toBe('unconfigured');
      expect(initProfile.financialYearEndMonth).toBeNull();
      expect(initProfile.configurationStatus).toBe('draft');
      expect(initProfile.professionalApprovalStatus).toBe('unapproved');

      // 1b. Initial readiness explicitly flags blocking issues
      const initReadyRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration/readiness',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(initReadyRes.statusCode).toBe(200);
      const initReady = initReadyRes.json<FinancialConfigurationReadinessDto>();
      expect(initReady.technicallyConfigured).toBe(false);
      expect(initReady.professionallyApproved).toBe(false);
      expect(initReady.readyForFuturePosting).toBe(false);
      expect(initReady.blockingIssues.length).toBeGreaterThanOrEqual(5);

      // 1c. Invalid accounting framework rejected (422) & AAL1 MFA rejected (403)
      const invalidFramework = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { accountingFramework: 'us_gaap', reason: 'Invalid framework attempt' },
      });
      expect(invalidFramework.statusCode).toBe(422);

      const mfaDenied = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA1Aal1, TENANT_A, COMPANY_A1),
        payload: { accountingFramework: 'mpers', reason: 'AAL1 must be denied' },
      });
      expect(mfaDenied.statusCode).toBe(403);
      expect(mfaDenied.json().code).toBe('MFA_ASSURANCE_REQUIRED');

      // 1d. Configure Company A1 (MYR, MPERS, Jun 30 FYE) vs Company A2 (SGD, MFRS, Dec 31 FYE)
      const patchA1 = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          accountingFramework: 'mpers',
          reportingCurrencyCode: 'MYR',
          financialYearEndMonth: 6,
          financialYearEndDay: 30,
          monetaryRoundingMode: 'half_up',
          fxRatePolicy: 'bnm_middle',
          principalVsAgentPolicy: 'hybrid_by_product_line',
          effectiveFrom: '2026-07-01',
          policyPayload: { travelNote: 'Synthetic test config pending CA review' },
          reason: 'Initial draft Malaysian travel company accounting configuration',
          version: initProfile.version,
        },
      });
      expect(patchA1.statusCode).toBe(200);
      expect(patchA1.json<CompanyFinancialProfileDto>().accountingFramework).toBe('mpers');

      const patchA2 = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA2, TENANT_A, COMPANY_A2),
        payload: {
          accountingFramework: 'mfrs',
          reportingCurrencyCode: 'SGD',
          financialYearEndMonth: 12,
          financialYearEndDay: 31,
          monetaryRoundingMode: 'half_even',
          fxRatePolicy: 'spot_daily',
          principalVsAgentPolicy: 'agent_net_commission',
          effectiveFrom: '2026-01-01',
          reason: 'Independent Singapore subsidiary financial profile',
        },
      });
      expect(patchA2.statusCode).toBe(200);
      expect(patchA2.json<CompanyFinancialProfileDto>().accountingFramework).toBe('mfrs');
      expect(patchA2.json<CompanyFinancialProfileDto>().baseCurrency).toBe('SGD');

      // Verify Company A1 stayed completely unaffected by Company A2
      const checkA1 = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(checkA1.json<CompanyFinancialProfileDto>().accountingFramework).toBe('mpers');
      expect(checkA1.json<CompanyFinancialProfileDto>().baseCurrency).toBe('MYR');

      // 1e. Submit policy snapshot v1 for approval
      const submitRes = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/submit',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          effectiveFrom: '2026-07-01',
          changeReason: 'Submit draft v1 policies for independent approval',
        },
      });
      expect(submitRes.statusCode).toBe(200);
      const submittedProfile = submitRes.json<CompanyFinancialProfileDto>();
      expect(submittedProfile.configurationStatus).toBe('pending_approval');
      expect(submittedProfile.policyVersions).toHaveLength(1);
      const version1Id = submittedProfile.policyVersions[0]?.id ?? '';
      expect(version1Id).toBeTruthy();

      // 1f. Controller CANNOT self-approve (403), Approver with AAL1 CANNOT approve (403)
      const selfApproveDenied = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          policyVersionId: version1Id,
          professionalApprovalStatus: 'pending_accountant_review',
          reason: 'Self-approval must fail',
        },
      });
      expect(selfApproveDenied.statusCode).toBe(403);

      const approverAal1Denied = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(apprA1Aal1, TENANT_A, COMPANY_A1),
        payload: {
          policyVersionId: version1Id,
          professionalApprovalStatus: 'pending_accountant_review',
          reason: 'AAL1 approval must fail',
        },
      });
      expect(approverAal1Denied.statusCode).toBe(403);
      expect(approverAal1Denied.json().code).toBe('MFA_ASSURANCE_REQUIRED');

      // 1g. Independent Approving Officer with MFA AAL2 approves technical policy (while accountant review still pending)
      const approveRes = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(apprA1, TENANT_A, COMPANY_A1),
        payload: {
          policyVersionId: version1Id,
          professionalApprovalStatus: 'pending_accountant_review',
          reason: 'Technical policy snapshot verified; awaiting Chartered Accountant sign-off',
        },
      });
      expect(approveRes.statusCode).toBe(200);
      const approvedProfile = approveRes.json<CompanyFinancialProfileDto>();
      expect(approvedProfile.configurationStatus).toBe('approved');
      expect(approvedProfile.professionalApprovalStatus).toBe('pending_accountant_review');
      expect(approvedProfile.approvedByUserId).toBe(PHASE04_USERS.A1_APPROVER.userId);

      // 1h. Direct SQL mutation of approved policy version MUST be rejected by PostgreSQL immutability trigger (42501)
      let dbTriggerCode: string | undefined;
      try {
        await executeUnifiedPrismaTenantTransaction(
          getRuntimePrisma(),
          {
            tenantId: TENANT_A,
            companyId: COMPANY_A1,
            scopeLevel: 'company',
            actorId: PHASE04_USERS.A1_CONTROLLER.userId,
          },
          async (tx) => {
            await tx.$executeRaw`
              UPDATE config.accounting_policy_versions
              SET accounting_framework = 'mfrs'
              WHERE id = ${version1Id}::uuid
            `;
          },
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('42501') || msg.includes('immutable')) {
          dbTriggerCode = 'IMMUTABLE_TRIGGER_BLOCKED';
        }
      }
      expect(dbTriggerCode).toBe('IMMUTABLE_TRIGGER_BLOCKED');

      // 1i. Audit trail records every configuration lifecycle step
      const auditRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration/audit-events?page=1&limit=25',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(auditRes.statusCode).toBe(200);
      const auditBody = auditRes.json<{
        items: { action: string }[];
        pagination: { total: number };
      }>();
      expect(auditBody.pagination.total).toBeGreaterThanOrEqual(3);
      const actions = auditBody.items.map((i) => i.action);
      expect(actions).toContain('financial_profile.created');
      expect(actions).toContain('financial_configuration.submitted');
      expect(actions).toContain('financial_configuration.approved');
    });

    it('edits fiscal-year details and protects a calendar with generated periods', async () => {
      const api = getApp();
      const passwordToken = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal1');
      const verifiedToken = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');
      const companyHeaders = authHeaders(passwordToken, TENANT_A, COMPANY_A1);
      const yearsUrl = '/api/v1/accounting/financial-years';
      const fiscalCalendar = {
        code: 'FY2039-EDIT',
        startDate: '2039-01-01',
        endDate: '2039-12-31',
        isInitialTransitionYear: false,
      };
      const created = await api.inject({
        method: 'POST',
        url: yearsUrl,
        headers: companyHeaders,
        payload: { ...fiscalCalendar, name: 'Synthetic fiscal year' },
      });
      expect(created.statusCode).toBe(201);
      const year = created.json<FinancialYearDto>();
      expect(year.calendarEditable).toBe(true);
      const url = yearsUrl + '/' + year.id;
      const update = {
        name: 'Updated fiscal year',
        notes: 'Draft calendar correction',
        version: year.version,
        calendar: { ...fiscalCalendar, startDate: '2039-02-01' },
      };
      const patched = await api.inject({
        method: 'PATCH',
        url,
        headers: companyHeaders,
        payload: update,
      });
      expect(patched.statusCode, patched.body).toBe(200);
      const saved = patched.json<FinancialYearDto>();
      expect(saved).toMatchObject({
        name: update.name,
        notes: update.notes,
        startDate: '2039-02-01',
        status: 'draft',
        version: year.version + 1,
      });

      const stale = await api.inject({
        method: 'PATCH',
        url,
        headers: companyHeaders,
        payload: update,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ code: string }>().code).toBe('OPTIMISTIC_LOCK_CONFLICT');
      const foreign = await signToken(PHASE04_USERS.A2_CONTROLLER.subject, 'aal1');
      const crossCompany = await api.inject({
        method: 'PATCH',
        url,
        headers: authHeaders(foreign, TENANT_A, COMPANY_A2),
        payload: { name: 'Other company', version: saved.version },
      });
      expect(crossCompany.statusCode).toBe(404);

      const generated = await api.inject({
        method: 'POST',
        url: url + '/generate-periods',
        headers: authHeaders(verifiedToken, TENANT_A, COMPANY_A1),
        payload: { initialStatus: 'draft' },
      });
      expect(generated.statusCode).toBe(201);
      const forbidden = await api.inject({
        method: 'PATCH',
        url,
        headers: companyHeaders,
        payload: { ...update, version: saved.version, calendar: fiscalCalendar },
      });
      expect(forbidden.statusCode).toBe(409);
      expect(forbidden.json<{ code: string }>().code).toBe('FINANCIAL_YEAR_CALENDAR_LOCKED');

      const details = await api.inject({
        method: 'PATCH',
        url,
        headers: companyHeaders,
        payload: { name: 'Renamed after generating periods', notes: '', version: saved.version },
      });
      expect(details.statusCode).toBe(200);
      expect(details.json<FinancialYearDto>()).toMatchObject({
        name: 'Renamed after generating periods',
        notes: null,
        startDate: saved.startDate,
        endDate: saved.endDate,
        calendarEditable: false,
        status: 'draft',
      });
      const periods = await api.inject({
        method: 'GET',
        url: url + '/periods',
        headers: companyHeaders,
      });
      expect(periods.statusCode).toBe(200);
      expect(periods.json<{ items: AccountingPeriodDto[] }>().items).toEqual(
        generated.json<{ items: AccountingPeriodDto[] }>().items,
      );
    });

    it('2. Financial Years & Accounting Periods: leap years, non-calendar FYs, concurrent overlap serialization, idempotent generation, DB date invariants & SoD period reopen', async () => {
      const api = getApp();
      const ctrlA1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');

      const ctrlA1Password = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal1');

      // 2a. Invalid date range rejected (422)
      const invalidFy = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/financial-years',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          code: 'FYBAD',
          name: 'Inverted FY',
          startDate: '2026-12-31',
          endDate: '2026-01-01',
        },
      });
      expect(invalidFy.statusCode).toBe(422);

      const initialFyRes = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/financial-years',
        headers: authHeaders(ctrlA1Password, TENANT_A, COMPANY_A1),
        payload: {
          code: 'FY2023-INITIAL',
          name: 'Initial transition year',
          startDate: '2023-01-01',
          endDate: '2023-12-31',
          isInitialTransitionYear: true,
        },
      });
      expect(initialFyRes.statusCode).toBe(201);
      expect(initialFyRes.json<FinancialYearDto>()).toMatchObject({
        status: 'draft',
        isInitialTransitionYear: true,
      });

      // 2b. Create an ordinary draft with a password session and verify protected operations.
      const fy2024Res = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/financial-years',
        headers: authHeaders(ctrlA1Password, TENANT_A, COMPANY_A1),
        payload: {
          code: 'FY2024',
          name: 'Leap Financial Year 2024',
          startDate: '2024-01-01',
          endDate: '2024-12-31',
        },
      });
      expect(fy2024Res.statusCode).toBe(201);
      const fy2024 = fy2024Res.json<FinancialYearDto>();
      expect(fy2024.status).toBe('draft');
      const openDenied = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/financial-years/' + fy2024.id + '/status',
        headers: authHeaders(ctrlA1Password, TENANT_A, COMPANY_A1),
        payload: { status: 'open', version: fy2024.version, reason: 'Verify the opening control' },
      });
      expect(openDenied.statusCode).toBe(403);
      expect(openDenied.json<{ code: string }>().code).toBe('MFA_ASSURANCE_REQUIRED');
      const generateDenied = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/financial-years/' + fy2024.id + '/generate-periods',
        headers: authHeaders(ctrlA1Password, TENANT_A, COMPANY_A1),
        payload: { strategy: 'monthly', initialStatus: 'draft' },
      });
      expect(generateDenied.statusCode).toBe(403);
      expect(generateDenied.json<{ code: string }>().code).toBe('MFA_ASSURANCE_REQUIRED');

      const gen1 = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/financial-years/${fy2024.id}/generate-periods`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { strategy: 'monthly', initialStatus: 'draft', includeAdjustmentPeriod: true },
      });
      expect(gen1.statusCode).toBe(201);
      const gen1Body = gen1.json<{ generated: boolean; items: AccountingPeriodDto[] }>();
      expect(gen1Body.generated).toBe(true);
      expect(gen1Body.items).toHaveLength(13);
      expect(gen1Body.items[1]?.endDate).toBe('2024-02-29'); // Leap day verified!

      // Idempotent retry produces zero duplicates
      const gen2 = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/financial-years/${fy2024.id}/generate-periods`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { strategy: 'monthly', initialStatus: 'draft', includeAdjustmentPeriod: true },
      });
      expect(gen2.statusCode).toBe(201);
      expect(gen2.json<{ generated: boolean; items: AccountingPeriodDto[] }>().generated).toBe(
        false,
      );
      expect(gen2.json<{ generated: boolean; items: AccountingPeriodDto[] }>().items).toHaveLength(
        13,
      );

      // 2c. Concurrent overlapping non-calendar FY inserts serialized cleanly by advisory lock
      const [r1, r2] = await Promise.all([
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/financial-years',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            code: 'FY2027-A',
            name: 'Non-Calendar Jul26-Jun27 A',
            startDate: '2026-07-01',
            endDate: '2027-06-30',
          },
        }),
        api.inject({
          method: 'POST',
          url: '/api/v1/accounting/financial-years',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            code: 'FY2027-B',
            name: 'Overlapping FY B',
            startDate: '2026-10-01',
            endDate: '2027-09-30',
          },
        }),
      ]);
      const statuses = [r1.statusCode, r2.statusCode].sort();
      expect(statuses, describeHttp('phase04.fiscal-year-overlap', [r1, r2])).toEqual([201, 409]);

      const activeFy = (r1.statusCode === 201 ? r1 : r2).json<FinancialYearDto>();
      // Open active FY and generate open periods for readiness
      const openFyRes = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/financial-years/${activeFy.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { status: 'open', version: activeFy.version, reason: 'Open current active FY' },
      });
      expect(openFyRes.statusCode).toBe(200);

      // Closing FY directly via toggle is blocked (409)
      const closeFyBlocked = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/financial-years/${activeFy.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'closed',
          version: openFyRes.json<FinancialYearDto>().version,
          reason: 'Must not close FY without year-end workflow',
        },
      });
      expect(closeFyBlocked.statusCode).toBe(409);
      expect(closeFyBlocked.json().code).toBe('YEAR_END_CLOSING_WORKFLOW_REQUIRED');

      const genActive = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/financial-years/${activeFy.id}/generate-periods`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { strategy: 'monthly', initialStatus: 'open', includeAdjustmentPeriod: false },
      });
      expect(genActive.statusCode).toBe(201);
      expect(genActive.json<{ items: AccountingPeriodDto[] }>().items).toHaveLength(12);

      // 2d. Direct SQL period outside FY bounds rejected by DB trigger
      let outOfBoundsRejected = false;
      try {
        await executeUnifiedPrismaTenantTransaction(
          getRuntimePrisma(),
          {
            tenantId: TENANT_A,
            companyId: COMPANY_A1,
            scopeLevel: 'company',
            actorId: PHASE04_USERS.A1_CONTROLLER.userId,
          },
          async (tx) => {
            await tx.accountingPeriod.create({
              data: {
                tenantId: TENANT_A,
                companyId: COMPANY_A1,
                financialYearId: fy2024.id,
                periodNumber: 20,
                code: 'FY2024-OOB',
                name: 'Outside FY Bounds',
                periodType: 'ordinary',
                startDate: new Date('2025-01-01T00:00:00Z'),
                endDate: new Date('2025-01-31T00:00:00Z'),
                status: 'draft',
              },
            });
          },
        );
      } catch (err: unknown) {
        if (String(err).includes('outside parent financial year boundaries')) {
          outOfBoundsRejected = true;
        }
      }
      expect(outOfBoundsRejected).toBe(true);

      // 2e. Period lifecycle: draft -> open -> soft_locked -> hard_locked -> blocked closed -> SoD reopen
      const p1 = gen1Body.items[0];
      expect(p1).toBeDefined();
      if (!p1) return;

      const toOpen = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { status: 'open', version: p1.version, reason: 'Open FY2024 P01 for review' },
      });
      expect(toOpen.statusCode).toBe(200);

      const toSoft = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'soft_locked',
          version: toOpen.json<AccountingPeriodDto>().version,
          reason: 'Soft lock after subledger cutoff',
        },
      });
      expect(toSoft.statusCode).toBe(200);

      const toHard = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'hard_locked',
          version: toSoft.json<AccountingPeriodDto>().version,
          reason: 'Hard lock period after review',
        },
      });
      expect(toHard.statusCode).toBe(200);
      const hardVer = toHard.json<AccountingPeriodDto>().version;

      // Closed blocked (409)
      const toClosed = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'closed',
          version: hardVer,
          reason: 'Cannot declare period closed without reconciliation',
        },
      });
      expect(toClosed.statusCode).toBe(409);
      expect(toClosed.json().code).toBe('PERIOD_CLOSING_WORKFLOW_REQUIRED');

      // Reopen self-approval blocked (403)
      const selfReopen = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'open',
          version: hardVer,
          reason: 'Self-approved reopen must be denied',
          approverUserId: PHASE04_USERS.A1_CONTROLLER.userId,
        },
      });
      expect(selfReopen.statusCode).toBe(403);

      // Reopen with non-tenant fake approver UUID blocked (422)
      const fakeApproverReopen = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'open',
          version: hardVer,
          reason: 'Cross-tenant approver must be rejected',
          approverUserId: PHASE04_USERS.B1_CONTROLLER.userId,
        },
      });
      expect(fakeApproverReopen.statusCode).toBe(422);

      // Reopen with independent active tenant approver succeeds (200)
      const validReopen = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/periods/${p1.id}/status`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          status: 'open',
          version: hardVer,
          reason: 'Audit adjustment approved independently by Approving Officer',
          approverUserId: PHASE04_USERS.A1_APPROVER.userId,
        },
      });
      expect(validReopen.statusCode).toBe(200);
      expect(validReopen.json<AccountingPeriodDto>().status).toBe('open');
    });

    it('3. Currencies & Historical Exchange Rates: ISO 4217 read-only catalog, base currency lock, Decimal.js precision, SoD approval, immutability & inverse conversion', async () => {
      const api = getApp();
      const ctrlA1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');
      const apprA1 = await signToken(PHASE04_USERS.A1_APPROVER.subject, 'aal2');

      // 3a. ISO 4217 global catalog has 14 currencies including 0-decimal JPY and 3-decimal KWD
      const catalogRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/currencies/catalog',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(catalogRes.statusCode).toBe(200);
      const catalog = catalogRes.json<{ items: { code: string; minorUnitScale: number }[] }>()
        .items;
      expect(catalog).toHaveLength(14);
      expect(catalog.find((c) => c.code === 'JPY')?.minorUnitScale).toBe(0);
      expect(catalog.find((c) => c.code === 'KWD')?.minorUnitScale).toBe(3);
      expect(catalog.find((c) => c.code === 'MYR')?.minorUnitScale).toBe(2);

      // 3b. Enable MYR (base) + USD + JPY for Company A1; disabling MYR base currency is blocked (409)
      const enableMyr = await api.inject({
        method: 'PUT',
        url: '/api/v1/accounting/currencies',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          currencyCode: 'MYR',
          isTransactionEnabled: true,
          isSettlementEnabled: true,
          isReportingEnabled: true,
          status: 'active',
          reason: 'Activate Malaysian Ringgit base currency',
        },
      });
      expect(enableMyr.statusCode).toBe(200);
      expect(enableMyr.json().isBaseCurrency).toBe(true);

      const disableBaseBlocked = await api.inject({
        method: 'PUT',
        url: '/api/v1/accounting/currencies',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          currencyCode: 'MYR',
          status: 'inactive',
          reason: 'Attempt to disable base currency must fail',
        },
      });
      expect(disableBaseBlocked.statusCode).toBe(409);

      const enableUsd = await api.inject({
        method: 'PUT',
        url: '/api/v1/accounting/currencies',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          currencyCode: 'USD',
          isTransactionEnabled: true,
          isSettlementEnabled: true,
          status: 'active',
          reason: 'Enable USD for airline settlement and international packages',
        },
      });
      expect(enableUsd.statusCode).toBe(200);

      // 3c. Disabled currency EUR rejected on FX creation (422); zero/negative/same-currency rejected (422)
      const disabledPair = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/exchange-rates',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          sourceCurrencyCode: 'EUR',
          targetCurrencyCode: 'MYR',
          rate: '4.8500000000',
          effectiveDate: '2026-07-01',
        },
      });
      expect(disabledPair.statusCode).toBe(422);

      const badRate = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/exchange-rates',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          sourceCurrencyCode: 'USD',
          targetCurrencyCode: 'MYR',
          rate: '-4.4500',
          effectiveDate: '2026-07-01',
        },
      });
      expect(badRate.statusCode).toBe(422);

      const sameCurrencyCreate = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/exchange-rates',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          sourceCurrencyCode: 'MYR',
          targetCurrencyCode: 'MYR',
          rate: '1.0000',
          effectiveDate: '2026-07-01',
        },
      });
      expect(sameCurrencyCreate.statusCode).toBe(422);

      // 3d. Same-currency conversion returns exact rate 1.0000000000 without DB row
      const sameConv = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=1250.55&sourceCurrencyCode=MYR&targetCurrencyCode=MYR&effectiveDate=2026-07-01',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(sameConv.statusCode).toBe(200);
      expect(sameConv.json().appliedRate).toBe('1.0000000000');
      expect(sameConv.json().convertedAmount).toBe('1250.55');
      expect(sameConv.json().targetMinorUnitScale).toBe(2);

      // 3e. Create draft USD->MYR rate; unapproved draft NOT used in conversion (404)
      const createFx = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/exchange-rates',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          sourceCurrencyCode: 'USD',
          targetCurrencyCode: 'MYR',
          rate: '4.4250000000',
          effectiveDate: '2026-07-01',
          rateType: 'spot',
          source: 'bnm_manual_entry',
          notes: 'Synthetic BNM spot rate for testing',
        },
      });
      expect(createFx.statusCode).toBe(201);
      const fxDraft = createFx.json<ExchangeRateDto>();
      expect(fxDraft.status).toBe('draft');
      expect(fxDraft.isImmutable).toBe(false);
      expect(fxDraft.rate).toBe('4.4250000000');

      const beforeApproveConvert = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=100.00&sourceCurrencyCode=USD&targetCurrencyCode=MYR&effectiveDate=2026-07-01',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(beforeApproveConvert.statusCode).toBe(404);

      // 3f. Independent Approving Officer approves FX rate -> becomes immutable
      const approveFx = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/exchange-rates/${fxDraft.id}/approve`,
        headers: authHeaders(apprA1, TENANT_A, COMPANY_A1),
        payload: { version: fxDraft.version, reason: 'Verified against BNM reference feed' },
      });
      expect(approveFx.statusCode).toBe(200);
      expect(approveFx.json<ExchangeRateDto>().status).toBe('approved');
      expect(approveFx.json<ExchangeRateDto>().isImmutable).toBe(true);

      // Direct SQL UPDATE of approved immutable FX rate blocked by trigger
      let fxImmutableBlocked = false;
      try {
        await executeUnifiedPrismaTenantTransaction(
          getRuntimePrisma(),
          {
            tenantId: TENANT_A,
            companyId: COMPANY_A1,
            scopeLevel: 'company',
            actorId: PHASE04_USERS.A1_CONTROLLER.userId,
          },
          async (tx) => {
            await tx.$executeRaw`
              UPDATE config.exchange_rates SET rate = 9.9999000000 WHERE id = ${fxDraft.id}::uuid
            `;
          },
        );
      } catch (err: unknown) {
        if (String(err).includes('immutable')) {
          fxImmutableBlocked = true;
        }
      }
      expect(fxImmutableBlocked).toBe(true);

      // 3g. Exact direct conversion (1000.00 USD * 4.425 = 4425.00 MYR) and controlled reciprocal
      const directConv = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=1000.00&sourceCurrencyCode=USD&targetCurrencyCode=MYR&effectiveDate=2026-07-01',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(directConv.statusCode).toBe(200);
      expect(directConv.json().convertedAmount).toBe('4425.00');
      expect(directConv.json().usedInverse).toBe(false);

      const inverseDenied = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=4425.00&sourceCurrencyCode=MYR&targetCurrencyCode=USD&effectiveDate=2026-07-01&allowInverse=false',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(inverseDenied.statusCode).toBe(404);

      const inverseAllowed = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/exchange-rates/convert?amount=4425.00&sourceCurrencyCode=MYR&targetCurrencyCode=USD&effectiveDate=2026-07-01&allowInverse=true',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(inverseAllowed.statusCode).toBe(200);
      expect(inverseAllowed.json().usedInverse).toBe(true);
      expect(inverseAllowed.json().convertedAmount).toBe('1000.00');
    });

    it('4. Chart of Accounts, Templates, Hierarchy Cycles, Concurrent Reparenting Race & Formula-Safe CSV Import/Export', async () => {
      const api = getApp();
      const ctrlA1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');
      const ctrlA2 = await signToken(PHASE04_USERS.A2_CONTROLLER.subject, 'aal2');

      // 4a. List & Preview 89-account Illustrative Malaysian Travel Agency COA template (zero DB mutations!)
      const templatesRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/account-templates',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(templatesRes.statusCode).toBe(200);
      const templates = templatesRes.json<{
        items: { id: string; code: string; isAccountantApproved: boolean; itemCount: number }[];
      }>().items;
      const myTravelTpl = templates.find((t) => t.code === 'MY_TRAVEL_AGENCY_ILLUSTRATIVE');
      expect(myTravelTpl).toBeDefined();
      expect(myTravelTpl?.isAccountantApproved).toBe(false);
      expect(myTravelTpl?.itemCount).toBe(89);
      if (!myTravelTpl) return;

      const previewRes = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${myTravelTpl.id}/preview`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.json().items).toHaveLength(89);
      expect(previewRes.json().conflictingCodes).toEqual([]);

      // Verify preview left company COA completely empty
      const listBeforeApply = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts?page=1&limit=10',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(listBeforeApply.json().pagination.total).toBe(0);

      // 4b. Apply template idempotently with Idempotency-Key
      const idempKey = 'tpl-apply-a1-v1-key-0001';
      const apply1 = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${myTravelTpl.id}/apply`,
        headers: {
          ...authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          [IDEMPOTENCY_KEY_HEADER]: idempKey,
        },
        payload: {
          conflictStrategy: 'reject_on_conflict',
          reason: 'Bootstrap illustrative Malaysian travel COA for review',
        },
      });
      expect(apply1.statusCode).toBe(201);
      expect(apply1.json().createdCount).toBe(89);
      expect(apply1.json().replayed).toBe(false);

      // Idempotent replay returns replayed: true with zero duplicates
      const applyReplay = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${myTravelTpl.id}/apply`,
        headers: {
          ...authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          [IDEMPOTENCY_KEY_HEADER]: idempKey,
        },
        payload: {
          conflictStrategy: 'reject_on_conflict',
          reason: 'Bootstrap illustrative Malaysian travel COA for review',
        },
      });
      expect(applyReplay.statusCode).toBe(201);
      expect(applyReplay.json().replayed).toBe(true);

      // New key with reject_on_conflict fails 409
      const applyConflict = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/account-templates/${myTravelTpl.id}/apply`,
        headers: {
          ...authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          [IDEMPOTENCY_KEY_HEADER]: 'tpl-apply-a1-v1-key-0002',
        },
        payload: {
          conflictStrategy: 'reject_on_conflict',
          reason: 'Second apply must conflict',
        },
      });
      expect(applyConflict.statusCode).toBe(409);

      // 4c. Company A2 can independently create code `1000` (proving per-company uniqueness, not global!)
      const a2Root = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlA2, TENANT_A, COMPANY_A2),
        payload: {
          code: '1000',
          name: 'Assets (Singapore Entity)',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
          isPostingAccount: false,
        },
      });
      expect(a2Root.statusCode).toBe(201);

      // 4d. Recursive SQL `/tree` endpoint returns ordered hierarchy
      const treeRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts/tree',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(treeRes.statusCode).toBe(200);
      expect(treeRes.json<{ items: AccountDto[] }>().items.length).toBeGreaterThanOrEqual(5);

      // 4e. Alphanumeric code, duplicate code, posting parent, classification mismatch, self-parent, 3-node cycle & concurrent reparenting race!
      const alphaNumAcc = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          code: 'BS-1121.MYR',
          name: '=SUM(A1:A10) Formula Test Bank',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
          isPostingAccount: true,
          currencyCode: 'MYR',
        },
      });
      expect(alphaNumAcc.statusCode).toBe(201);
      const alphaAccDto = alphaNumAcc.json<AccountDto>();

      // Duplicate code in same company rejected (409)
      const dupCode = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          code: 'BS-1121.MYR',
          name: 'Duplicate Code',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
          isPostingAccount: true,
        },
      });
      expect(dupCode.statusCode).toBe(409);

      // Child under posting account rejected (422)
      const childUnderPosting = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          code: 'BS-1121.CHILD',
          name: 'Invalid Child Under Posting',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          parentAccountId: alphaAccDto.id,
          normalBalance: 'debit',
          isPostingAccount: true,
        },
      });
      expect(childUnderPosting.statusCode).toBe(422);

      // Create two group nodes G-A and G-B for cycle & concurrent race testing
      const gA = (
        await api.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            code: 'GRP-RACE-A',
            name: 'Race Group A',
            classification: 'asset',
            reportingSubcategory: 'current_asset',
            normalBalance: 'debit',
            isPostingAccount: false,
          },
        })
      ).json<AccountDto>();
      const gB = (
        await api.inject({
          method: 'POST',
          url: '/api/v1/accounting/accounts',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            code: 'GRP-RACE-B',
            name: 'Race Group B',
            classification: 'asset',
            reportingSubcategory: 'current_asset',
            normalBalance: 'debit',
            isPostingAccount: false,
          },
        })
      ).json<AccountDto>();

      // Self-parenting rejected (422)
      const selfParent = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/accounts/${gA.id}`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { parentAccountId: gA.id, version: gA.version, reason: 'Self-parent must fail' },
      });
      expect(selfParent.statusCode).toBe(422);

      // Concurrent reparenting race: A -> B and B -> A simultaneously! Advisory lock guarantees NO cycle!
      const [race1, race2] = await Promise.all([
        api.inject({
          method: 'PATCH',
          url: `/api/v1/accounting/accounts/${gA.id}`,
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            parentAccountId: gB.id,
            version: gA.version,
            reason: 'Concurrent reparent A->B',
          },
        }),
        api.inject({
          method: 'PATCH',
          url: `/api/v1/accounting/accounts/${gB.id}`,
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            parentAccountId: gA.id,
            version: gB.version,
            reason: 'Concurrent reparent B->A',
          },
        }),
      ]);
      const raceStatuses = [race1.statusCode, race2.statusCode].sort();
      expect(raceStatuses, describeHttp('phase04.account-reparent', [race1, race2])).toEqual([
        200, 422,
      ]);

      // Converting the parent group (which now has 1 child) to posting MUST be blocked (409)
      const parentGroup = race1.statusCode === 200 ? gB : gA;
      const convertGroupBlocked = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/accounts/${parentGroup.id}`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          isPostingAccount: true,
          version: parentGroup.version,
          reason: 'Cannot convert group with children into posting',
        },
      });
      expect(convertGroupBlocked.statusCode).toBe(409);

      // 4f. CSV Dry-Run Validation, Atomic Rollback on Invalid Batch, Valid Commit & Formula-Safe Export
      const badCsv = [
        'code,name,classification,reporting_subcategory,normal_balance,parent_code,is_posting_account',
        'CSV-GOOD-1,Should Rollback Atomically,expense,operating_expense,debit,,true',
        'CSV-BAD-2,Unknown Class Row,mystery,operating_expense,debit,,true',
      ].join('\n');

      const dryRun = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts/import/validate',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { csvContent: badCsv },
      });
      expect(dryRun.statusCode).toBe(200);
      expect(dryRun.json().valid).toBe(false);

      const badConfirm = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts/import/confirm',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { csvContent: badCsv, reason: 'Invalid batch must rollback completely' },
      });
      expect(badConfirm.statusCode).toBe(422);

      // Verify CSV-GOOD-1 was NOT persisted (100% atomic rollback!)
      const checkRollback = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts?search=CSV-GOOD-1',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(checkRollback.json().pagination.total).toBe(0);

      // Valid CSV import commits atomically
      const validCsv = [
        'code,name,classification,reporting_subcategory,normal_balance,parent_code,is_posting_account,is_contra',
        'CSV-GRP-90,CSV Imported Group,expense,operating_expense,debit,,false,false',
        'CSV-EXP-91,CSV Imported Travel Software Expense,expense,operating_expense,debit,CSV-GRP-90,true,false',
      ].join('\n');
      const goodConfirm = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts/import/confirm',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { csvContent: validCsv, reason: 'Import verified legacy expense accounts' },
      });
      expect(goodConfirm.statusCode).toBe(201);
      expect(goodConfirm.json().importedCount).toBe(2);

      // Export CSV neutralizes `=SUM(A1:A10)` formula injection!
      const exportRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts/export',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(exportRes.statusCode).toBe(200);
      expect(exportRes.headers['content-type']).toContain('text/csv');
      expect(exportRes.body).toContain("'=SUM(A1:A10) Formula Test Bank");
    });

    it('5. Control Accounts, Posting Configuration, Document Numbering Preview, Financial Dimensions & Full Readiness Progression', async () => {
      const api = getApp();
      const ctrlA1 = await signToken(PHASE04_USERS.A1_CONTROLLER.subject, 'aal2');
      const apprA1 = await signToken(PHASE04_USERS.A1_APPROVER.subject, 'aal2');
      const ctrlA2 = await signToken(PHASE04_USERS.A2_CONTROLLER.subject, 'aal2');

      // Fetch Company A1 COA accounts to wire real control accounts & posting mappings
      const coaRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts?page=1&limit=100',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      const accounts = coaRes.json<{ items: AccountDto[] }>().items;
      const byCode = new Map(accounts.map((a) => [a.code, a]));

      const arTrade = byCode.get('1210');
      const arB2b = byCode.get('1211');
      const airlineDep = byCode.get('1310');
      const bspPay = byCode.get('2110');
      const directAirPay = byCode.get('2120');
      const tradePay = byCode.get('2130');
      const custAdv = byCode.get('2220');
      const agentWallet = byCode.get('2210');
      const retainedEarn = byCode.get('3200');
      const fxGain = byCode.get('4540');
      const fxLoss = byCode.get('7110');
      const groupAssets = byCode.get('1000');

      expect(
        arTrade &&
          arB2b &&
          airlineDep &&
          bspPay &&
          directAirPay &&
          tradePay &&
          custAdv &&
          agentWallet &&
          retainedEarn &&
          fxGain &&
          fxLoss &&
          groupAssets,
      ).toBeTruthy();
      if (
        !arTrade ||
        !arB2b ||
        !airlineDep ||
        !bspPay ||
        !directAirPay ||
        !tradePay ||
        !custAdv ||
        !agentWallet ||
        !retainedEarn ||
        !fxGain ||
        !fxLoss ||
        !groupAssets
      )
        return;

      // 5a. Invalid classification control account rejected (422): customer_advances MUST NOT map to income!
      const badControlClass = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/control-accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          mappings: [{ purpose: 'customer_advances', accountId: fxGain.id }],
          reason: 'Customer advances must never map to income',
        },
      });
      expect(badControlClass.statusCode).toBe(422);

      // Group account rejected for control account (422)
      const groupControl = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/control-accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          mappings: [{ purpose: 'trade_receivables', accountId: groupAssets.id }],
          reason: 'Group account must fail control mapping',
        },
      });
      expect(groupControl.statusCode).toBe(422);

      // Cross-company account rejected (422)
      const a2Acc = (
        await api.inject({
          method: 'GET',
          url: '/api/v1/accounting/accounts?page=1&limit=10',
          headers: authHeaders(ctrlA2, TENANT_A, COMPANY_A2),
        })
      ).json<{ items: AccountDto[] }>().items[0];
      expect(a2Acc).toBeDefined();
      if (a2Acc) {
        const crossCompanyControl = await api.inject({
          method: 'PATCH',
          url: '/api/v1/accounting/control-accounts',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
          payload: {
            mappings: [{ purpose: 'trade_receivables', accountId: a2Acc.id }],
            reason: 'Cross-company account must fail',
          },
        });
        expect(crossCompanyControl.statusCode).toBe(422);
      }

      // 5b. Wire valid travel agency control accounts & posting mappings
      const validControls = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/control-accounts',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          mappings: [
            { purpose: 'trade_receivables', accountId: arTrade.id },
            { purpose: 'b2b_agent_receivables', accountId: arB2b.id },
            { purpose: 'airline_deposits', accountId: airlineDep.id },
            { purpose: 'iata_bsp_payable', accountId: bspPay.id },
            { purpose: 'direct_airline_payable', accountId: directAirPay.id },
            { purpose: 'trade_payables', accountId: tradePay.id },
            { purpose: 'customer_advances', accountId: custAdv.id },
            { purpose: 'agent_wallet_liabilities', accountId: agentWallet.id },
            { purpose: 'retained_earnings', accountId: retainedEarn.id },
            { purpose: 'fx_gains', accountId: fxGain.id },
            { purpose: 'fx_losses', accountId: fxLoss.id },
          ],
          reason: 'Configure Malaysian travel agency control accounts',
        },
      });
      expect(validControls.statusCode).toBe(200);
      expect(validControls.json().items.length).toBeGreaterThanOrEqual(10);

      // Deactivating an account actively referenced by control accounts MUST be blocked (409)
      const deactivateInUse = await api.inject({
        method: 'POST',
        url: `/api/v1/accounting/accounts/${bspPay.id}/deactivate`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          targetStatus: 'inactive',
          version: bspPay.version,
          reason: 'Deactivating active BSP control account must fail',
        },
      });
      expect(deactivateInUse.statusCode).toBe(409);

      const validPostings = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/posting-configuration',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          mappings: [
            {
              eventCode: 'b2b_credit_ticket_sale',
              mappingRole: 'receivable_debit',
              accountId: arB2b.id,
            },
            {
              eventCode: 'iata_bsp_remittance',
              mappingRole: 'payable_debit',
              accountId: bspPay.id,
            },
            {
              eventCode: 'agent_deposit',
              mappingRole: 'wallet_liability_credit',
              accountId: agentWallet.id,
            },
          ],
          reason: 'Configure Phase 05+ travel posting mappings',
        },
      });
      expect(validPostings.statusCode).toBe(200);

      // 5c. Document Numbering Policy CRUD, optimistic lock conflict (409), and non-consuming preview
      const createNum = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/document-numbering',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          documentType: 'sales_invoice',
          prefix: 'INV',
          separator: '-',
          sequenceLength: 6,
          startingValue: 1,
          includeFinancialYear: true,
          includeBranchCode: false,
          resetFrequency: 'yearly',
          effectiveFrom: '2026-07-01',
          reason: 'Configure company sales invoice numbering format',
        },
      });
      expect(createNum.statusCode).toBe(201);
      const numPolicy = createNum.json<DocumentNumberingPolicyDto>();
      expect(numPolicy.samplePreview).toBe('INV-2026-000001');

      const preview1 = await api.inject({
        method: 'GET',
        url: `/api/v1/accounting/document-numbering/${numPolicy.id}/preview?financialYearLabel=FY2027`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      const preview2 = await api.inject({
        method: 'GET',
        url: `/api/v1/accounting/document-numbering/${numPolicy.id}/preview?financialYearLabel=FY2027`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(preview1.statusCode).toBe(200);
      expect(preview1.json().sequenceConsumed).toBe(false);
      expect(preview1.json().previewNumber).toBe('INV-FY2027-000001');
      expect(preview2.json().previewNumber).toBe(preview1.json().previewNumber); // Strictly non-consuming!

      // Optimistic lock conflict on stale version (409)
      const staleUpdate = await api.inject({
        method: 'PATCH',
        url: `/api/v1/accounting/document-numbering/${numPolicy.id}`,
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: { prefix: 'SINV', version: 99, reason: 'Stale version must conflict' },
      });
      expect(staleUpdate.statusCode).toBe(409);

      // 5d. Financial Dimensions (sales_channel + cost_centre)
      const dimRes = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/dimensions',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          dimensionType: 'sales_channel',
          code: 'B2B-AGENT',
          name: 'B2B Travel Agency Portal',
          metadata: { settlementMode: 'credit_or_wallet' },
          reason: 'Track B2B portal revenue separately',
        },
      });
      expect(dimRes.statusCode).toBe(201);

      // 5e. Readiness Check: technicallyConfigured === true, professionallyApproved === false -> readyForFuturePosting === false!
      const techReadyRes = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration/readiness',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
      });
      expect(techReadyRes.statusCode).toBe(200);
      const techReady = techReadyRes.json<FinancialConfigurationReadinessDto>();
      expect(
        techReady.technicallyConfigured,
        JSON.stringify({
          correlationId: techReadyRes.headers['x-correlation-id'],
          failedChecks: techReady.checks.filter((check) => !check.passed),
        }),
      ).toBe(true);
      expect(techReady.professionallyApproved).toBe(false);
      expect(techReady.readyForFuturePosting).toBe(false);

      // Submit v2 (advancing effectiveFrom) & record explicit Chartered Accountant approval -> readyForFuturePosting === true!
      const subV2 = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/submit',
        headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        payload: {
          effectiveFrom: '2026-07-02',
          changeReason: 'Submit complete COA & control configuration for CA sign-off',
        },
      });
      expect(subV2.statusCode).toBe(200);
      const v2Id = subV2.json<CompanyFinancialProfileDto>().policyVersions[0]?.id ?? '';

      const caApprove = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/configuration/approve',
        headers: authHeaders(apprA1, TENANT_A, COMPANY_A1),
        payload: {
          policyVersionId: v2Id,
          professionalApprovalStatus: 'approved',
          professionalApprovalRef: 'SYNTH-MIA-CA-2026-001',
          reason: 'Synthetic Chartered Accountant sign-off verified for integration test',
        },
      });
      expect(caApprove.statusCode).toBe(200);

      const fullReady = (
        await api.inject({
          method: 'GET',
          url: '/api/v1/accounting/configuration/readiness',
          headers: authHeaders(ctrlA1, TENANT_A, COMPANY_A1),
        })
      ).json<FinancialConfigurationReadinessDto>();
      expect(fullReady.technicallyConfigured).toBe(true);
      expect(fullReady.professionallyApproved).toBe(true);
      expect(fullReady.readyForFuturePosting).toBe(true);
    });

    it('6. Security, Cross-Tenant/Company/Branch Isolation, 16-Table RLS/Privilege Matrix & Pooled Connection Safety', async () => {
      const api = getApp();
      const auditorA1 = await signToken(
        SYNTHETIC_DEV_USERS.ALPHA_MY_EXTERNAL_AUDITOR.subject,
        'aal2',
      );
      const branchMgrKul = await signToken(
        SYNTHETIC_DEV_USERS.ALPHA_KUL_BRANCH_MANAGER.subject,
        'aal2',
      );
      const ctrlB1 = await signToken(PHASE04_USERS.B1_CONTROLLER.subject, 'aal2');
      const ctrlA2 = await signToken(PHASE04_USERS.A2_CONTROLLER.subject, 'aal2');

      // 6a. Unauthenticated rejected (401)
      const unauth = await api.inject({ method: 'GET', url: '/api/v1/accounting/configuration' });
      expect(unauth.statusCode).toBe(401);

      // 6b. External Auditor can READ configuration & COA, MUST BE DENIED all mutations (403)
      const auditorRead = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(auditorA1, TENANT_A, COMPANY_A1),
      });
      expect(auditorRead.statusCode).toBe(200);

      const auditorMutate = await api.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(auditorA1, TENANT_A, COMPANY_A1),
        payload: {
          code: 'AUD-BAD',
          name: 'Auditor Cannot Create',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
        },
      });
      expect(auditorMutate.statusCode).toBe(403);

      // 6c. Cross-tenant (Beta controller -> Alpha A1) & cross-company (A2 controller -> A1) denied (403)
      const crossTenant = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlB1, TENANT_A, COMPANY_A1),
      });
      expect(crossTenant.statusCode).toBe(403);

      const crossCompany = await api.inject({
        method: 'GET',
        url: '/api/v1/accounting/accounts',
        headers: authHeaders(ctrlA2, TENANT_A, COMPANY_A1),
      });
      expect(crossCompany.statusCode).toBe(403);

      // 6d. Branch-to-company escalation blocked at BOTH API layer AND PostgreSQL RLS layer!
      const branchApiEscalation = await api.inject({
        method: 'PATCH',
        url: '/api/v1/accounting/configuration',
        headers: authHeaders(branchMgrKul, TENANT_A, COMPANY_A1, BRANCH_A1_KUL),
        payload: { accountingFramework: 'mfrs', reason: 'Branch escalation attempt' },
      });
      expect(branchApiEscalation.statusCode).toBe(403);

      let branchRlsBlocked = false;
      try {
        await executeUnifiedPrismaTenantTransaction(
          getRuntimePrisma(),
          {
            tenantId: TENANT_A,
            companyId: COMPANY_A1,
            branchId: BRANCH_A1_KUL,
            scopeLevel: 'branch',
            actorId: SYNTHETIC_DEV_USERS.ALPHA_KUL_BRANCH_MANAGER.userId,
          },
          async (tx) => {
            await tx.account.create({
              data: {
                tenantId: TENANT_A,
                companyId: COMPANY_A1,
                code: 'BRANCH-ESC-01',
                name: 'Branch RLS Escalation Must Fail',
                classification: 'asset',
                reportingSubcategory: 'current_asset',
                normalBalance: 'debit',
                isPostingAccount: true,
              },
            });
          },
        );
      } catch (err: unknown) {
        if (String(err).includes('row-level security policy') || String(err).includes('42501')) {
          branchRlsBlocked = true;
        }
      }
      expect(branchRlsBlocked).toBe(true);

      // 6e. Direct PostgreSQL verification of ALL 16 new Phase 04 tables: RLS + least-privilege grants
      const migrator = getMigratorPool();
      const runtime = getRuntimePool();

      const phase04Tables = [
        'config.currencies',
        'config.company_financial_profiles',
        'config.accounting_policy_versions',
        'config.company_currencies',
        'config.exchange_rates',
        'config.document_numbering_policies',
        'config.financial_dimensions',
        'accounting.financial_years',
        'accounting.accounting_periods',
        'accounting.accounts',
        'accounting.account_templates',
        'accounting.account_template_items',
        'accounting.account_template_applications',
        'accounting.control_account_mappings',
        'accounting.posting_account_mappings',
        'audit.financial_configuration_events',
      ];
      const rlsMatrix = await migrator.query<{
        schema_name: string;
        table_name: string;
        rls_enabled: boolean;
        rls_forced: boolean;
      }>(
        `
        SELECT n.nspname AS schema_name, c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r'
          AND (n.nspname || '.' || c.relname) = ANY($1::text[])
        ORDER BY n.nspname, c.relname
      `,
        [phase04Tables],
      );
      expect(rlsMatrix.rows.map((row) => row.schema_name + '.' + row.table_name)).toEqual(
        [...phase04Tables].sort(),
      );

      const globalReadOnly = new Set([
        'config.currencies',
        'accounting.account_templates',
        'accounting.account_template_items',
      ]);
      for (const row of rlsMatrix.rows) {
        const fqn = `${row.schema_name}.${row.table_name}`;
        if (globalReadOnly.has(fqn)) {
          expect(row.rls_enabled).toBe(false);
        } else {
          expect(row.rls_enabled && row.rls_forced, `${fqn} MUST have ENABLE + FORCE RLS`).toBe(
            true,
          );
        }
      }

      // Runtime privilege matrix: ZERO DELETE on ANY Phase 04 table; SELECT-only on global reference tables; INSERT+SELECT only on append-only audit/template-applications
      const privRes = await migrator.query<{
        fqn: string;
        privilege_type: string;
      }>(
        `
        SELECT table_schema || '.' || table_name AS fqn, privilege_type
        FROM information_schema.table_privileges
        WHERE grantee = 'erp_app_runtime'
          AND (table_schema || '.' || table_name) = ANY($1::text[])
      `,
        [phase04Tables],
      );
      const privMap = new Map<string, Set<string>>();
      for (const p of privRes.rows) {
        const s = privMap.get(p.fqn) ?? new Set<string>();
        s.add(p.privilege_type);
        privMap.set(p.fqn, s);
      }

      expect([...privMap.keys()].sort()).toEqual([...phase04Tables].sort());
      for (const [fqn, privs] of privMap.entries()) {
        expect(privs.has('DELETE'), `${fqn} MUST NOT grant DELETE to erp_app_runtime`).toBe(false);
        if (globalReadOnly.has(fqn)) {
          expect([...privs].sort()).toEqual(['SELECT']);
        } else if (
          fqn === 'audit.financial_configuration_events' ||
          fqn === 'accounting.account_template_applications'
        ) {
          expect([...privs].sort()).toEqual(['INSERT', 'SELECT']);
        } else {
          expect([...privs].sort()).toEqual(['INSERT', 'SELECT', 'UPDATE']);
        }
      }

      // Runtime direct SQL attempts to mutate read-only catalog & append-only audit fail with 42501
      await expect(
        runtime.query(`DELETE FROM config.currencies WHERE code = 'MYR'`),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        runtime.query(`UPDATE audit.financial_configuration_events SET reason = 'tampered'`),
      ).rejects.toThrow(/permission denied/i);

      // Fail-closed RLS with empty session context returns ZERO rows & proves zero pooled GUC leakage
      const leakedRows = await runtime.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM accounting.accounts`,
      );
      expect(leakedRows.rows[0]?.cnt).toBe('0');
    });
  },
);
