import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApiApplication, LocalInvitationEmailAdapter } from '@erp/api';
import {
  BRANCH_ID_HEADER,
  COMPANY_ID_HEADER,
  CORRELATION_ID_HEADER,
  PROBLEM_MEDIA_TYPE,
  ProblemDetailsSchema,
  TENANT_ID_HEADER,
} from '@erp/contracts';
import {
  bootstrapDevelopmentIam,
  createManagedPgPool,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  SYNTHETIC_DEV_USERS,
} from '@erp/database';
import { LOG_REDACT_PATHS } from '@erp/observability';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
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
const BRANCH_A1_KUL = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id;
const BRANCH_A1_PEN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[1].id;
const BRANCH_A2_SIN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].branches[0].id;

const SYSTEM_ROLE_PLATFORM_SUPER_ADMIN = '01937000-0000-7200-8000-000000000001';
const SYSTEM_ROLE_TENANT_ADMIN = '01937000-0000-7200-8000-000000000002';
const SYSTEM_ROLE_CASHIER = '01937000-0000-7200-8000-000000000009';
const SYSTEM_ROLE_ACCOUNTANT = '01937000-0000-7200-8000-000000000006';

const TEST_ISSUER = 'https://local-e2e-idp.invalid/auth/v1';
const TEST_AUDIENCE = 'authenticated';

function buildRoleConnectionUrl(base: string, username: string, password: string): string {
  const parsed = new URL(base);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
}

const runPrisma = promisify(execFile);

function recordFixtureStage(stage: string, started: number): void {
  if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS === '1')
    process.stdout.write(
      'RELEASE_FIXTURE ' +
        JSON.stringify({
          fixture: 'phase03',
          stage,
          elapsedMs: Math.round(performance.now() - started),
        }) +
        '\n',
    );
}

describe(
  'Phase 03 End-to-End NestJS 12 + Fastify 5 + Real PostgreSQL 17 + Local Cryptographic JWKS Security Suite (Section 32)',
  { concurrent: false },
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let jwksServer: Server | null = null;
    let app: Awaited<ReturnType<typeof createApiApplication>> | null = null;
    let es256Key: Awaited<ReturnType<typeof generateKeyPair>> | null = null;
    let rogueKey: Awaited<ReturnType<typeof generateKeyPair>> | null = null;

    const getApp = () => {
      if (!app) throw new Error('API app not initialized');
      return app;
    };

    const signToken = async (params: {
      sub: string;
      email?: string;
      aal?: 'aal1' | 'aal2';
      issuer?: string;
      audience?: string;
      expiresInSec?: number;
      useRogueKey?: boolean;
    }): Promise<string> => {
      const keyPair = params.useRogueKey ? rogueKey : es256Key;
      if (!keyPair) throw new Error('Keypair not initialized');
      const nowSec = Math.floor(Date.now() / 1000);
      return new SignJWT({
        ...(params.email ? { email: params.email, email_verified: true } : {}),
        aal: params.aal ?? 'aal2',
        session_id: `e2e-sess-${params.sub}`,
        // Intentional privilege claim inside user_metadata MUST be ignored by backend!
        user_metadata: { role: 'platform_super_admin', is_admin: true },
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'e2e-es256-v1', typ: 'JWT' })
        .setIssuer(params.issuer ?? TEST_ISSUER)
        .setAudience(params.audience ?? TEST_AUDIENCE)
        .setSubject(params.sub)
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + (params.expiresInSec ?? 300))
        .sign(keyPair.privateKey);
    };

    beforeAll(async () => {
      const started = performance.now();
      recordFixtureStage('JWKS initialization', started);
      // 1. Start local cryptographic JWKS server (zero auth bypasses!)
      es256Key = await generateKeyPair('ES256');
      rogueKey = await generateKeyPair('ES256');
      const pubJwk: JWK = {
        ...(await exportJWK(es256Key.publicKey)),
        kid: 'e2e-es256-v1',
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

      // 2. Start isolated PostgreSQL 17 Testcontainer, apply 3-role init, migrate as `erp_migrator`, bootstrap synthetic fixtures
      recordFixtureStage('start disposable PostgreSQL', started);
      container = await startDisposablePostgres('travel_erp_phase03_e2e');
      recordFixtureStage('bootstrap database roles', started);

      const adminUrl = container.getConnectionUri();
      const adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'phase03-e2e-admin',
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

      recordFixtureStage('Prisma deploy as migrator', started);
      try {
        await runPrisma(
          process.execPath,
          [
            resolve(DATABASE_PKG_DIR, 'node_modules/prisma/build/index.js'),
            'migrate',
            'deploy',
            '--config',
            './prisma.config.ts',
          ],
          {
            cwd: DATABASE_PKG_DIR,
            env: { ...process.env, DIRECT_DATABASE_URL: migratorUrl },
            timeout: 60_000,
          },
        );
      } catch (error) {
        const diagnostic = describeDisposablePrismaFailure(error);
        throw new Error('Phase 03 local Prisma deploy failed. ' + diagnostic, { cause: error });
      }
      recordFixtureStage('seed database', started);
      await seedDevelopmentDatabase(migratorUrl, 'test');
      recordFixtureStage('seed identity and membership', started);
      await bootstrapDevelopmentIam(migratorUrl, 'test');
      recordFixtureStage('initialize restricted API', started);

      // 3. Boot real NestJS 12 + Fastify 5 API connected strictly as `erp_app_runtime`
      app = await createApiApplication({
        envOverrides: {
          NODE_ENV: 'test',
          PORT: '3095',
          DATABASE_URL: runtimeUrl,
          SUPABASE_URL: 'https://local-e2e-idp.invalid',
          SUPABASE_AUTH_ISSUER: TEST_ISSUER,
          SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
          SUPABASE_AUTH_JWKS_URL: jwksUrl,
          MFA_ENFORCEMENT_MODE: 'enforced',
          SWAGGER_ENABLED: 'true',
          CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
          // The route inventory checks every registered method on one fixture client.
          RATE_LIMIT_MAX: '1000',
          RATE_LIMIT_WINDOW_MS: '60000',
        },
      });
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      recordFixtureStage('ready', started);
    });

    afterAll(async () => {
      if (app) await app.close();
      if (jwksServer) {
        await new Promise<void>((resolvePromise) => {
          jwksServer?.close(() => {
            resolvePromise();
          });
        });
      }
      if (container) {
        const started = performance.now();
        await container.stop();
        recordFixtureStage('cleanup completed', started);
      }
    });

    it('rejects invalid/expired/rogue/wrong-issuer JWTs with RFC 9457 Problem Details, correlation IDs, and redaction policy (Section 32)', async () => {
      const api = getApp();

      const rogueToken = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        useRogueKey: true,
      });
      const expiredToken = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        expiresInSec: -120,
      });
      const wrongIssToken = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        issuer: 'https://spoofed-issuer.invalid/auth/v1',
      });

      for (const [idx, token] of [rogueToken, expiredToken, wrongIssToken].entries()) {
        const corrId = `e2e-jwt-rej-${String(idx)}`;
        const resp = await api.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: {
            authorization: `Bearer ${token}`,
            [CORRELATION_ID_HEADER]: corrId,
          },
        });
        expect(resp.statusCode).toBe(401);
        expect(resp.headers[CORRELATION_ID_HEADER]).toBe(corrId);
        const body = resp.json();
        expect(body.correlationId).toBe(corrId);
        expect(JSON.stringify(body)).not.toContain(token);
      }

      // Verify sensitive Pino redaction paths cover authorization, invitation tokens, passwords, and Malaysian statutory PII
      expect(LOG_REDACT_PATHS).toContain('req.headers.authorization');
      expect(LOG_REDACT_PATHS).toContain('req.body');
      expect(LOG_REDACT_PATHS).toContain('rawToken');
      expect(LOG_REDACT_PATHS).toContain('invitationToken');
    });

    it('enforces Tenant, Company & Branch Scope Isolation, MFA Assurance (aal1 vs aal2), and Read-Only Auditor Controls over HTTP (Sections 13, 24, 32)', async () => {
      const api = getApp();

      const alphaAdminAal2 = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal2',
      });
      const alphaAdminAal1 = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal1',
      });
      const alphaMyCompanyAdmin = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.subject,
        aal: 'aal2',
      });
      const alphaKulBranchMgr = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_KUL_BRANCH_MANAGER.subject,
        aal: 'aal2',
      });
      const alphaAuditor = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_MY_EXTERNAL_AUDITOR.subject,
        aal: 'aal2',
      });

      // 1. Current user workspace discovery (/me*)
      const meResp = await api.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${alphaAdminAal2}` },
      });
      expect(meResp.statusCode).toBe(200);
      expect(meResp.json().id).toBe(SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId);
      expect(meResp.json().mfaLevel).toBe('aal2');
      // Minimisation check: zero password/token/internal subject leakage
      expect(meResp.json().externalSubject).toBeUndefined();

      const permsResp = await api.inject({
        method: 'GET',
        url: '/api/v1/me/permissions',
        headers: {
          authorization: `Bearer ${alphaMyCompanyAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
      });
      expect(permsResp.statusCode).toBe(200);
      expect(permsResp.json().roles).toContain('company_admin');
      expect(permsResp.json().permissions).toContain('platform.branch.create');
      expect(permsResp.json().permissions).not.toContain('platform.company.create');

      // 2. Tenant A admin CANNOT access Tenant B
      const crossTenant = await api.inject({
        method: 'GET',
        url: '/api/v1/companies',
        headers: {
          authorization: `Bearer ${alphaAdminAal2}`,
          [TENANT_ID_HEADER]: TENANT_B,
        },
      });
      expect(crossTenant.statusCode).toBe(403);
      expect(crossTenant.json().code).toBe('UNAUTHORISED_TENANT_SCOPE');

      // 3. Company A1 admin omitting x-company-id CANNOT silently widen to tenant-wide scope!
      const missingCompany = await api.inject({
        method: 'GET',
        url: '/api/v1/companies',
        headers: {
          authorization: `Bearer ${alphaMyCompanyAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
        },
      });
      expect(missingCompany.statusCode).toBe(403);
      expect(missingCompany.json().code).toBe('COMPANY_SCOPE_REQUIRED');

      // 4. Company A1 admin requesting Company A2 is DENIED (403)
      const crossCompany = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaMyCompanyAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A2,
        },
      });
      expect(crossCompany.statusCode).toBe(403);
      expect(crossCompany.json().code).toBe('UNAUTHORISED_COMPANY_SCOPE');

      // 5. Branch KUL manager omitting x-branch-id CANNOT silently widen to company-wide scope!
      const missingBranch = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaKulBranchMgr}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
      });
      expect(missingBranch.statusCode).toBe(403);
      expect(missingBranch.json().code).toBe('BRANCH_SCOPE_REQUIRED');

      // 6. Branch KUL manager requesting Penang branch (PEN-01) is DENIED (403)
      const crossBranch = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaKulBranchMgr}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_PEN,
        },
      });
      expect(crossBranch.statusCode).toBe(403);
      expect(crossBranch.json().code).toBe('UNAUTHORISED_BRANCH_SCOPE');

      // 7. Branch KUL manager with authorised KUL branch sees ONLY KUL branch
      const ownBranch = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaKulBranchMgr}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
        },
      });
      expect(ownBranch.statusCode).toBe(200);
      expect(ownBranch.json().items.map((b: { id: string }) => b.id)).toEqual([BRANCH_A1_KUL]);

      // 8. Branch belonging to another company (SIN-HQ under Company A1) is REJECTED (403)
      const mismatchedBranch = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaAdminAal2}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A2_SIN,
        },
      });
      expect(mismatchedBranch.statusCode).toBe(403);
      expect(mismatchedBranch.json().code).toBe('BRANCH_COMPANY_MISMATCH');

      // 9. MFA Assurance Enforcement: Tenant Admin with aal1 is BLOCKED from sensitive company creation!
      const mfaDenied = await api.inject({
        method: 'POST',
        url: '/api/v1/companies',
        headers: {
          authorization: `Bearer ${alphaAdminAal1}`,
          [TENANT_ID_HEADER]: TENANT_A,
        },
        payload: {
          code: 'MFA-BLOCKED',
          legalName: 'Blocked Without MFA Sdn. Bhd.',
          baseCurrency: 'MYR',
        },
      });
      expect(mfaDenied.statusCode).toBe(403);
      expect(mfaDenied.json().code).toBe('MFA_ASSURANCE_REQUIRED');

      // 10. External Auditor has read-only access to company & security audit events, ZERO write access!
      const auditorAuditRead = await api.inject({
        method: 'GET',
        url: '/api/v1/security-audit-events?page=1&limit=10',
        headers: {
          authorization: `Bearer ${alphaAuditor}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
      });
      expect(auditorAuditRead.statusCode).toBe(200);

      const auditorWriteAttempt = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${alphaAuditor}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { code: 'AUD-HACK', name: 'Illegal Auditor Dept' },
      });
      expect(auditorWriteAttempt.statusCode).toBe(403);
    });

    it('verifies Company/Branch/Department lifecycle, optimistic concurrency, Zod validation, and privilege-escalation API defenses', async () => {
      const api = getApp();
      const alphaAdmin = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal2',
      });

      // 1. Zod validation rejects invalid currency code with 422 Problem Details
      const badCompany = await api.inject({
        method: 'POST',
        url: '/api/v1/companies',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { code: 'BAD-CCY-API', legalName: 'Invalid CCY', baseCurrency: 'myr' },
      });
      expect(badCompany.statusCode).toBe(422);
      expect(badCompany.json().code).toBe('VALIDATION_ERROR');

      // 2. Create -> Update (optimistic version) -> Stale version conflict (409) -> Controlled Deactivate
      const createdCo = await api.inject({
        method: 'POST',
        url: '/api/v1/companies',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'ALPHA-E2E-CO',
          legalName: 'Alpha E2E Subsidiary Sdn. Bhd.',
          baseCurrency: 'MYR',
        },
      });
      expect(createdCo.statusCode).toBe(201);
      const coId = createdCo.json().id as string;
      expect(createdCo.json().version).toBe(1);

      const updatedCo = await api.inject({
        method: 'PATCH',
        url: `/api/v1/companies/${coId}`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { legalName: 'Alpha E2E Subsidiary Updated Sdn. Bhd.', version: 1 },
      });
      expect(updatedCo.statusCode).toBe(200);
      expect(updatedCo.json().version).toBe(2);

      // Stale version 1 MUST return 409 OPTIMISTIC_LOCK_CONFLICT
      const staleCo = await api.inject({
        method: 'PATCH',
        url: `/api/v1/companies/${coId}`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { legalName: 'Stale Overwrite', version: 1 },
      });
      expect(staleCo.statusCode).toBe(409);
      expect(staleCo.json().code).toBe('OPTIMISTIC_LOCK_CONFLICT');

      const deactivatedCo = await api.inject({
        method: 'POST',
        url: `/api/v1/companies/${coId}/deactivate`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { version: 2, reason: 'Synthetic E2E controlled entity lifecycle test' },
      });
      expect(deactivatedCo.statusCode).toBe(200);
      expect(deactivatedCo.json().status).toBe('inactive');

      // 3. Cross-tenant ID lookup returns consistent 404 (does not disclose Tenant B existence!)
      const crossTenantLookup = await api.inject({
        method: 'GET',
        url: `/api/v1/companies/${COMPANY_B1}`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
      });
      expect(crossTenantLookup.statusCode).toBe(404);

      // 4. Create branch & department cleanly + pagination verification
      const createdBranch = await api.inject({
        method: 'POST',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { code: 'MEL-01', name: 'Melaka Branch (Synthetic)' },
      });
      expect(createdBranch.statusCode).toBe(201);
      const melBranchId = createdBranch.json().id as string;

      const createdDept = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${alphaAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { code: 'FIN-MY', name: 'Finance Department', branchId: melBranchId },
      });
      expect(createdDept.statusCode).toBe(201);

      const pagedBranches = await api.inject({
        method: 'GET',
        url: '/api/v1/branches?page=1&limit=2',
        headers: {
          authorization: `Bearer ${alphaAdmin}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
      });
      expect(pagedBranches.statusCode).toBe(200);
      expect(pagedBranches.json().items).toHaveLength(2);
      expect(pagedBranches.json().pagination.total).toBeGreaterThanOrEqual(3);

      // 5. Privilege escalation defenses over HTTP:
      //    5a. Modifying protected system role rejected (403)
      const modSysRole = await api.inject({
        method: 'PATCH',
        url: `/api/v1/roles/${SYSTEM_ROLE_TENANT_ADMIN}`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { name: 'Tampered System Role', version: 1 },
      });
      expect(modSysRole.statusCode).toBe(403);
      expect(modSysRole.json().code).toBe('PROTECTED_SYSTEM_ROLE');

      //    5b. Self role assignment rejected (403)
      const selfAssign = await api.inject({
        method: 'POST',
        url: '/api/v1/role-assignments',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
          roleId: SYSTEM_ROLE_CASHIER,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(selfAssign.statusCode).toBe(403);
      expect(selfAssign.json().code).toBe('SELF_PRIVILEGE_MODIFICATION_DENIED');

      //    5c. Tenant Admin assigning protected platform role rejected (403)
      const platformEscalate = await api.inject({
        method: 'POST',
        url: '/api/v1/role-assignments',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
          roleId: SYSTEM_ROLE_PLATFORM_SUPER_ADMIN,
          scopeLevel: 'tenant',
        },
      });
      expect(platformEscalate.statusCode).toBe(403);
      expect(platformEscalate.json().code).toBe('PLATFORM_PRIVILEGE_ESCALATION');

      //    5d. Tenant Admin delegating unheld financial permission rejected (403)
      const unheldDelegation = await api.inject({
        method: 'POST',
        url: '/api/v1/role-assignments',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
          roleId: SYSTEM_ROLE_ACCOUNTANT,
          scopeLevel: 'company',
          companyId: COMPANY_A1,
        },
      });
      expect(unheldDelegation.statusCode).toBe(403);
      expect(unheldDelegation.json().code).toBe('UNAUTHORIZED_DELEGATION');

      //    5e. Custom tenant role creation with subset of held permissions succeeds (201)
      const customRoleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'alpha-branch-viewer',
          name: 'Alpha Branch Viewer',
          scopeLevel: 'branch',
          permissionCodes: ['platform.branch.read', 'platform.department.read'],
        },
      });
      expect(customRoleResp.statusCode).toBe(201);
      expect(customRoleResp.json().isSystem).toBe(false);
    });

    it('verifies end-to-end Invitation Onboarding (local capture, wrong-identity rejection, concurrent accept) and User Suspension / Role Revocation over HTTP', async () => {
      const api = getApp();
      const captureAdapter = api.get(LocalInvitationEmailAdapter);
      captureAdapter.clearCaptured();

      const alphaAdmin = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal2',
      });

      // 1. Create a valid custom branch role that Tenant Admin holds all permissions of
      const roleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'alpha-kul-clerk',
          name: 'Alpha KUL Clerk',
          scopeLevel: 'branch',
          permissionCodes: ['platform.branch.read', 'platform.department.read'],
        },
      });
      expect(roleResp.statusCode).toBe(201);
      const clerkRoleId = roleResp.json().id as string;

      // 2. Invite brand-new user via POST /api/v1/invitations
      const invitedEmail = 'clerk.e2e@alpha-demo.invalid';
      const inviteResp = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: invitedEmail,
          roleId: clerkRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(inviteResp.statusCode).toBe(201);
      expect(inviteResp.json().providerSyncStatus).toBe('local_captured');
      // Raw token MUST NEVER be leaked in HTTP response
      expect(inviteResp.json().token).toBeUndefined();
      expect(inviteResp.json().rawToken).toBeUndefined();

      const captured = captureAdapter.getCapturedInvitations();
      expect(captured).toHaveLength(1);
      const rawToken = captured[0]?.rawToken ?? '';
      expect(rawToken.length).toBeGreaterThanOrEqual(32);

      // 3. Unintended verified identity attempting to accept is REJECTED (403)
      const wrongUserJwt = await signToken({
        sub: 'e2e-sub-intruder-001',
        email: 'intruder@evil.invalid',
        aal: 'aal1',
      });
      const stolenAttempt = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${wrongUserJwt}` },
        payload: { token: rawToken, displayName: 'Intruder' },
      });
      expect(stolenAttempt.statusCode).toBe(403);
      expect(stolenAttempt.json().code).toBe('INVITATION_IDENTITY_MISMATCH');

      // 4. Intended new user runs 2 CONCURRENT accept requests -> EXACTLY ONE succeeds (200), ONE rejected (409)!
      const newHireJwt = await signToken({
        sub: 'e2e-sub-clerk-001',
        email: invitedEmail,
        aal: 'aal1',
      });
      const [acceptA, acceptB] = await Promise.all([
        api.inject({
          method: 'POST',
          url: '/api/v1/invitations/accept',
          headers: { authorization: `Bearer ${newHireJwt}` },
          payload: { token: rawToken, displayName: 'E2E Branch Clerk' },
        }),
        api.inject({
          method: 'POST',
          url: '/api/v1/invitations/accept',
          headers: { authorization: `Bearer ${newHireJwt}` },
          payload: { token: rawToken, displayName: 'E2E Branch Clerk' },
        }),
      ]);

      const acceptStatuses = [acceptA.statusCode, acceptB.statusCode].sort((a, b) => a - b);
      expect(acceptStatuses).toEqual([200, 409]);
      const acceptedBody = acceptA.statusCode === 200 ? acceptA.json() : acceptB.json();
      const newClerkUserId = acceptedBody.userId as string;

      // 5. Newly onboarded user immediately accesses authorised branch endpoint!
      const clerkBranchRead = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${newHireJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
        },
      });
      expect(clerkBranchRead.statusCode).toBe(200);
      expect(clerkBranchRead.json().items.map((b: { id: string }) => b.id)).toEqual([
        BRANCH_A1_KUL,
      ]);

      // 6. Suspend newly onboarded user within Tenant A -> STILL-VALID JWT is IMMEDIATELY denied on Tenant A (403)
      //    while global platform.users.status remains active (Phase 03A FINDING-01 remediation)!
      const suspendResp = await api.inject({
        method: 'POST',
        url: `/api/v1/users/${newClerkUserId}/suspend`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'E2E immediate tenant suspension enforcement test' },
      });
      expect(suspendResp.statusCode).toBe(200);
      expect(suspendResp.json().status).toBe('active');
      expect(suspendResp.json().tenantMembershipStatus).toBe('suspended');

      const deniedAfterSuspend = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${newHireJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
        },
      });
      expect(deniedAfterSuspend.statusCode).toBe(403);
      expect(deniedAfterSuspend.json().code).toBe('TENANT_MEMBERSHIP_SUSPENDED');

      // 7. Tenant Admin cannot suspend themselves (409)
      const selfSuspend = await api.inject({
        method: 'POST',
        url: `/api/v1/users/${SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId}/suspend`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Attempted self lockout' },
      });
      expect(selfSuspend.statusCode).toBe(409);
      expect(selfSuspend.json().code).toBe('SELF_SUSPENSION_PROHIBITED');

      // 8. Verify security audit events captured both successful mutations AND denied attempts for Tenant A ONLY
      const auditEventsResp = await api.inject({
        method: 'GET',
        url: '/api/v1/security-audit-events?page=1&limit=100',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
      });
      expect(auditEventsResp.statusCode).toBe(200);
      const auditActions = new Set<string>(
        auditEventsResp.json().items.map((e: { action: string }) => e.action),
      );
      expect(auditActions.has('company.created')).toBe(true);
      expect(auditActions.has('invitation.created')).toBe(true);
      expect(auditActions.has('invitation.accepted')).toBe(true);
      expect(auditActions.has('tenant_member.suspended')).toBe(true);
      expect(auditActions.has('authz.mfa.denied')).toBe(true);
      expect(auditActions.has('role_assignment.denied')).toBe(true);
      expect(
        auditEventsResp
          .json()
          .items.every((e: { tenantId: string | null }) => e.tenantId === TENANT_A),
      ).toBe(true);
    });

    it('enforces immediate role revocation over HTTP and blocks last-admin revocation', async () => {
      const api = getApp();
      const alphaAdmin = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal2',
      });
      const cashierJwt = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.subject,
        aal: 'aal2',
      });

      // Department creation is company-wide. The cashier is assigned to KUL in
      // A1, so exercise the full grant/revoke cycle in A2 without a branch limit.
      // The same JWT must still be denied in A1 while the A2 grant is active.
      const beforeAssign = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${cashierJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A2,
        },
        payload: { code: 'CASH-DEPT', name: 'Cashier Unauthorized Dept' },
      });
      expect(beforeAssign.statusCode).toBe(403);

      // 2. Grant Cashier company membership + custom role with department.manage
      const memResp = await api.inject({
        method: 'POST',
        url: '/api/v1/memberships',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { userId: SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.userId, companyId: COMPANY_A2 },
      });
      expect(memResp.statusCode).toBe(201);

      const deptRoleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'alpha-dept-mgr',
          name: 'Alpha Dept Manager',
          scopeLevel: 'company',
          permissionCodes: ['platform.department.read', 'platform.department.manage'],
        },
      });
      expect(deptRoleResp.statusCode).toBe(201);
      const deptRoleId = deptRoleResp.json().id as string;

      const assignResp = await api.inject({
        method: 'POST',
        url: '/api/v1/role-assignments',
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.userId,
          roleId: deptRoleId,
          scopeLevel: 'company',
          companyId: COMPANY_A2,
        },
      });
      expect(assignResp.statusCode).toBe(201);
      const assignmentId = assignResp.json().id as string;

      const outsideGrant = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${cashierJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { code: 'KUL-DENIED', name: 'Branch staff cannot administer the company' },
      });
      expect(outsideGrant.statusCode).toBe(403);

      // 3. Cashier can create a department in the granted company only.
      const afterAssign = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${cashierJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A2,
        },
        payload: { code: 'TEMP-DEPT', name: 'Temporary Authorised Dept' },
      });
      expect(afterAssign.statusCode).toBe(201);

      // 4. Revoke the role assignment -> next request with SAME JWT is IMMEDIATELY denied (403)!
      const revokeResp = await api.inject({
        method: 'POST',
        url: `/api/v1/role-assignments/${assignmentId}/revoke`,
        headers: { authorization: `Bearer ${alphaAdmin}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Temporary project duty completed' },
      });
      expect(revokeResp.statusCode).toBe(200);
      expect(revokeResp.json().status).toBe('revoked');

      const afterRevoke = await api.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: {
          authorization: `Bearer ${cashierJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A2,
        },
        payload: { code: 'POST-REV-DEPT', name: 'Must Be Denied' },
      });
      expect(afterRevoke.statusCode).toBe(403);
    });
    // The anonymous route inventory consumes the audit writer's failure budget in this shared fixture.
    it('audits EVERY registered OpenAPI business route to prove ZERO accidentally unprotected endpoints exist (Section 32)', async () => {
      const api = getApp();

      // Verify live public health endpoints succeed without authentication
      const liveResp = await api.inject({ method: 'GET', url: '/api/v1/health/live' });
      expect(liveResp.statusCode).toBe(200);

      const readyResp = await api.inject({ method: 'GET', url: '/api/v1/health/ready' });
      expect(readyResp.statusCode).toBe(200);
      expect(readyResp.json().checks.database.status).toBe('up');

      // Enumerate ALL registered routes from OpenAPI specification
      const specResp = await api.inject({ method: 'GET', url: '/api/docs-json' });
      expect(specResp.statusCode).toBe(200);
      const spec = specResp.json<{
        paths: Record<string, Record<string, unknown>>;
      }>();

      const publicAllowlist = new Set(['/api/v1/health/live', '/api/v1/health/ready']);
      let auditedBusinessRoutes = 0;

      for (const [pathTemplate, methodsObj] of Object.entries(spec.paths)) {
        if (publicAllowlist.has(pathTemplate)) {
          continue;
        }
        const concretePath = pathTemplate.replaceAll(
          /\{[^}]+\}/g,
          '01937000-0000-7000-8001-000000000001',
        );
        for (const method of Object.keys(methodsObj)) {
          const upper = method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
          const unauthResp = await api.inject({
            // Keep the route inventory on its own loopback client rate-limit bucket.
            remoteAddress: '127.0.0.2',
            method: upper,
            url: concretePath,
            ...(upper === 'POST' || upper === 'PATCH' ? { payload: {} } : {}),
          });
          expect(
            unauthResp.statusCode,
            `Route ${upper} ${pathTemplate} MUST reject unauthenticated requests with 401`,
          ).toBe(401);
          expect(String(unauthResp.headers['content-type'])).toContain(PROBLEM_MEDIA_TYPE);
          expect(ProblemDetailsSchema.safeParse(unauthResp.json()).success).toBe(true);
          auditedBusinessRoutes += 1;
        }
      }

      // Confirm substantial coverage of Phase 03 endpoints
      expect(auditedBusinessRoutes).toBeGreaterThanOrEqual(30);
    });
  },
);
