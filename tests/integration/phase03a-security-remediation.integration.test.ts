import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { createApiApplication, LocalInvitationEmailAdapter } from '@erp/api';
import { BRANCH_ID_HEADER, COMPANY_ID_HEADER, TENANT_ID_HEADER } from '@erp/contracts';
import {
  assertLocalTestEnvironmentIsolated,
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
const BRANCH_A1_PEN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[1].id;
const BRANCH_A2_SIN = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].branches[0].id;

const SYSTEM_ROLE_TENANT_ADMIN = '01937000-0000-7200-8000-000000000002';

const TEST_ISSUER = 'https://local-p3a-idp.invalid/auth/v1';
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

interface MockSupabaseAdminUser {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  banned_until?: string | null;
}

describe(
  'Phase 03A Local Identity, Invitation, Cross-Scope, Concurrency & Platform and Audit RLS Security Remediations (Sections 6–10)',
  { concurrent: false },
  () => {
    let container: StartedPostgreSqlContainer | null = null;
    let mockAuthServer: Server | null = null;
    let app: Awaited<ReturnType<typeof createApiApplication>> | null = null;
    let describeHttp: ReturnType<typeof captureReleaseGateHttp>;
    let adminApp: Awaited<ReturnType<typeof createApiApplication>> | null = null;
    let es256Key: Awaited<ReturnType<typeof generateKeyPair>> | null = null;
    let migratorPool: Pool | null = null;
    let runtimePool: Pool | null = null;
    let runtimePrisma: PrismaClient | null = null;

    const mockSupabaseUsers = new Map<string, MockSupabaseAdminUser>();
    let mockInviteBehavior: 'ok' | 'existing_user' | 'fail_500' = 'ok';

    const getApp = () => {
      if (!app) throw new Error('API app not initialized');
      return app;
    };
    const getAdminApp = () => {
      if (!adminApp) throw new Error('Admin-enabled API app not initialized');
      return adminApp;
    };
    const getMigratorPool = () => {
      if (!migratorPool) throw new Error('migratorPool not initialized');
      return migratorPool;
    };
    const getRuntimePool = () => {
      if (!runtimePool) throw new Error('runtimePool not initialized');
      return runtimePool;
    };
    const getRuntimePrisma = () => {
      if (!runtimePrisma) throw new Error('runtimePrisma not initialized');
      return runtimePrisma;
    };

    const signToken = async (params: {
      sub: string;
      email?: string;
      emailVerified?: boolean;
      aal?: 'aal1' | 'aal2';
      extraClaims?: Record<string, unknown>;
    }): Promise<string> => {
      if (!es256Key) throw new Error('Keypair not initialized');
      const nowSec = Math.floor(Date.now() / 1000);
      return new SignJWT({
        ...(params.email !== undefined ? { email: params.email } : {}),
        ...(params.emailVerified !== undefined ? { email_verified: params.emailVerified } : {}),
        aal: params.aal ?? 'aal2',
        session_id: `p3a-sess-${params.sub}`,
        ...(params.extraClaims ?? {}),
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'p3a-es256-v1', typ: 'JWT' })
        .setIssuer(TEST_ISSUER)
        .setAudience(TEST_AUDIENCE)
        .setSubject(params.sub)
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + 600)
        .sign(es256Key.privateKey);
    };

    beforeAll(async () => {
      // Section 12: verify local test suite never inherits ambient hosted database URLs
      assertLocalTestEnvironmentIsolated();

      es256Key = await generateKeyPair('ES256');
      const pubJwk: JWK = {
        ...(await exportJWK(es256Key.publicKey)),
        kid: 'p3a-es256-v1',
        alg: 'ES256',
        use: 'sig',
      };

      // Local HTTP server providing BOTH JWKS and mock Supabase Auth Admin endpoints (/auth/v1/admin/users/:id & /auth/v1/invite)
      mockAuthServer = createServer((req, res) => {
        const url = req.url ?? '';
        if (url === '/auth/v1/.well-known/jwks.json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [pubJwk] }));
          return;
        }
        if (url.startsWith('/auth/v1/admin/users/') && req.method === 'GET') {
          const authHeader = req.headers.authorization;
          if (authHeader !== 'Bearer synthetic-local-service-role-key') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          const sub = decodeURIComponent(url.slice('/auth/v1/admin/users/'.length));
          const record = mockSupabaseUsers.get(sub);
          if (!record) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'user_not_found' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(record));
          return;
        }
        if (url === '/auth/v1/invite' && req.method === 'POST') {
          if (mockInviteBehavior === 'fail_500') {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Simulated SMTP upstream outage' }));
            return;
          }
          if (mockInviteBehavior === 'existing_user') {
            res.writeHead(422, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({ msg: 'A user with this email address has already been registered' }),
            );
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: randomUUID() }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolvePromise) => {
        mockAuthServer?.listen(0, '127.0.0.1', () => {
          resolvePromise();
        });
      });
      const authAddr = mockAuthServer.address() as AddressInfo;
      const mockBaseUrl = `http://127.0.0.1:${String(authAddr.port)}`;
      const jwksUrl = `${mockBaseUrl}/auth/v1/.well-known/jwks.json`;

      container = await startDisposablePostgres('travel_erp_phase03a_sec');

      const adminUrl = container.getConnectionUri();
      const adminPool = createManagedPgPool({
        connectionString: adminUrl,
        environment: 'test',
        maxConnections: 1,
        connectTimeoutMs: 5_000,
        applicationName: 'p3a-admin',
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

      // Apply the complete migration chain as non-superuser `erp_migrator`.
      runPrismaCommand('migrate deploy', migratorUrl);
      await seedDevelopmentDatabase(migratorUrl, 'test');
      await bootstrapDevelopmentIam(migratorUrl, 'test');

      migratorPool = createManagedPgPool({
        connectionString: migratorUrl,
        environment: 'test',
        maxConnections: 2,
        connectTimeoutMs: 5_000,
        applicationName: 'p3a-migrator',
      });
      runtimePool = createManagedPgPool({
        connectionString: runtimeUrl,
        environment: 'test',
        maxConnections: 4,
        connectTimeoutMs: 5_000,
        applicationName: 'p3a-runtime',
      });
      runtimePrisma = createPrismaClient(runtimePool);

      // App #1: local offline mode (no service role key -> strict JWT email_verified === true)
      app = await createApiApplication({
        envOverrides: {
          NODE_ENV: 'test',
          PORT: '3093',
          DATABASE_URL: runtimeUrl,
          DATABASE_POOL_MAX: '8',
          SUPABASE_URL: 'https://local-p3a-idp.invalid',
          SUPABASE_AUTH_ISSUER: TEST_ISSUER,
          SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
          SUPABASE_AUTH_JWKS_URL: jwksUrl,
          MFA_ENFORCEMENT_MODE: 'enforced',
          INVITATION_DELIVERY_MODE: 'local_capture',
          SWAGGER_ENABLED: 'false',
          RATE_LIMIT_MAX: '500',
        },
      });
      describeHttp = captureReleaseGateHttp(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();

      // App #2: hosted Supabase Auth Admin adapter mode (points at local mock Supabase Admin API)
      adminApp = await createApiApplication({
        envOverrides: {
          NODE_ENV: 'test',
          PORT: '3094',
          DATABASE_URL: runtimeUrl,
          DATABASE_POOL_MAX: '6',
          SUPABASE_URL: mockBaseUrl,
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-local-service-role-key',
          SUPABASE_AUTH_ISSUER: TEST_ISSUER,
          SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
          SUPABASE_AUTH_JWKS_URL: jwksUrl,
          MFA_ENFORCEMENT_MODE: 'enforced',
          INVITATION_DELIVERY_MODE: 'supabase_admin',
          SWAGGER_ENABLED: 'false',
          RATE_LIMIT_MAX: '500',
        },
      });
      await adminApp.init();
      await adminApp.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      if (adminApp) await adminApp.close();
      if (app) await app.close();
      if (runtimePrisma) await runtimePrisma.$disconnect();
      if (runtimePool) await runtimePool.end();
      if (migratorPool) await migratorPool.end();
      if (mockAuthServer) {
        await new Promise<void>((resolvePromise) => {
          mockAuthServer?.close(() => {
            resolvePromise();
          });
        });
      }
      if (container) await container.stop();
    });

    it('Section 7 & 10: verifies the platform and financial-audit RLS/privilege catalog, non-superuser SECURITY DEFINER ownership, unknown-provider rejection, and subject-spoofing immunity', async () => {
      const migrator = getMigratorPool();
      const runtime = getRuntimePool();
      const prisma = getRuntimePrisma();
      const api = getApp();

      // All platform tables and both named audit tables must be present. Only the global
      // permission catalog is intentionally readable without row-level security.
      const rlsRows = await migrator.query<{
        schema_name: string;
        table_name: string;
        rls_enabled: boolean;
        rls_forced: boolean;
      }>(`
        SELECT n.nspname AS schema_name, c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r'
          AND (n.nspname = 'platform'
            OR (n.nspname = 'audit' AND c.relname IN ('security_events', 'financial_configuration_events')))
        ORDER BY n.nspname, c.relname
      `);
      expect(rlsRows.rows.map((row) => row.schema_name + '.' + row.table_name)).toEqual([
        'audit.financial_configuration_events',
        'audit.security_events',
        'platform.branch_memberships',
        'platform.branches',
        'platform.client_workspace_events',
        'platform.companies',
        'platform.company_access_revisions',
        'platform.company_editions',
        'platform.company_memberships',
        'platform.company_owner_history',
        'platform.departments',
        'platform.external_identities',
        'platform.permissions',
        'platform.record_branches',
        'platform.role_assignments',
        'platform.role_permissions',
        'platform.roles',
        'platform.subscription_events',
        'platform.subscription_plans',
        'platform.subscriptions',
        'platform.tenant_memberships',
        'platform.tenants',
        'platform.user_invitations',
        'platform.users',
        'platform.workspace_events',
      ]);

      for (const row of rlsRows.rows) {
        if (row.schema_name === 'platform' && row.table_name === 'permissions') {
          expect(row.rls_enabled).toBe(false);
        } else {
          expect(
            row.rls_enabled && row.rls_forced,
            `Table ${row.schema_name}.${row.table_name} MUST have ENABLE + FORCE RLS`,
          ).toBe(true);
        }
      }

      // 2. Verify runtime privileges: ZERO UPDATE on platform.users, ZERO grants on external_identities, SELECT ONLY on permissions
      const privRes = await migrator.query<{
        table_name: string;
        privilege_type: string;
      }>(`
        SELECT table_name, privilege_type
        FROM information_schema.table_privileges
        WHERE grantee = 'erp_app_runtime'
          AND table_schema IN ('platform', 'audit')
      `);
      const privsByTable = new Map<string, Set<string>>();
      for (const p of privRes.rows) {
        const set = privsByTable.get(p.table_name) ?? new Set<string>();
        set.add(p.privilege_type);
        privsByTable.set(p.table_name, set);
      }
      expect(privsByTable.get('external_identities')).toBeUndefined();
      expect(privsByTable.get('record_branches')).toBeUndefined();
      expect([...(privsByTable.get('company_editions') ?? [])]).toEqual(['SELECT']);
      for (const table of ['subscription_events', 'subscription_plans', 'subscriptions']) {
        expect(privsByTable.get(table)).toBeUndefined();
      }
      expect([...(privsByTable.get('workspace_events') ?? [])].sort()).toEqual([
        'INSERT',
        'SELECT',
      ]);
      expect([...(privsByTable.get('users') ?? [])]).toEqual(['SELECT']);
      expect([...(privsByTable.get('permissions') ?? [])]).toEqual(['SELECT']);
      expect([...(privsByTable.get('security_events') ?? [])].sort()).toEqual(['INSERT', 'SELECT']);
      expect([...(privsByTable.get('financial_configuration_events') ?? [])].sort()).toEqual([
        'INSERT',
        'SELECT',
      ]);

      // 3. Verify SECURITY DEFINER function ownership & search_path (non-superuser, NOBYPASSRLS, no PUBLIC execute)
      const fnCheck = await migrator.query<{
        proname: string;
        owner: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        prosecdef: boolean;
        proconfig: string[] | null;
        public_exec: boolean;
      }>(`
        SELECT
          p.proname,
          r.rolname AS owner,
          r.rolsuper,
          r.rolbypassrls,
          p.prosecdef,
          p.proconfig,
          has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'platform'
          AND p.proname IN ('resolve_user_memberships', 'accept_user_invitation', 'set_global_user_status')
      `);
      expect(fnCheck.rows).toHaveLength(3);
      for (const fn of fnCheck.rows) {
        expect(fn.owner).toBe('erp_migrator');
        expect(fn.rolsuper).toBe(false);
        expect(fn.rolbypassrls).toBe(false);
        expect(fn.prosecdef).toBe(true);
        expect(fn.public_exec).toBe(false);
        expect((fn.proconfig ?? []).some((c) => c.startsWith('search_path=pg_catalog'))).toBe(true);
      }

      // 4. Reject non-supabase provider cleanly and verify zero GUC leak on reused connection
      const badProvider = await runtime.query<{ payload: unknown }>(
        `SELECT platform.resolve_user_memberships('auth0', $1) AS payload`,
        [SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject],
      );
      expect(badProvider.rows[0]?.payload).toBeNull();

      const gucState = await runtime.query<{
        p: string | null;
        s: string | null;
        u: string | null;
      }>(
        `SELECT
          current_setting('app.internal_lookup_provider', true) AS p,
          current_setting('app.internal_lookup_subject', true) AS s,
          current_setting('app.current_auth_user_id', true) AS u`,
      );
      expect(gucState.rows[0]?.p ?? '').toBe('');
      expect(gucState.rows[0]?.s ?? '').toBe('');
      expect(gucState.rows[0]?.u ?? '').toBe('');

      // 5. Company A1 scope CANNOT see a Company A2-only user even via direct SQL on platform.users!
      const companyA2OnlyUserId = randomUUID();
      await migrator.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Company A2 Only User', 'a2only@alpha-demo.invalid', false, 'supabase', 'sub-a2-only',
          $2::uuid, $3::uuid, NULL, 'company_admin', 'company'::platform.access_scope_level,
          $4::uuid, $5::uuid, $6::uuid, NULL, $7::uuid, $8::uuid
        )`,
        [
          companyA2OnlyUserId,
          TENANT_A,
          COMPANY_A2,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );

      const companyA1Users = await executeUnifiedPrismaTenantTransaction(
        prisma,
        {
          tenantId: TENANT_A,
          companyId: COMPANY_A1,
          scopeLevel: 'company',
          actorId: SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
        },
        async (tx) => tx.user.findMany({ select: { id: true } }),
      );
      expect(companyA1Users.map((u) => u.id)).toContain(
        SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN.userId,
      );
      expect(companyA1Users.map((u) => u.id)).not.toContain(companyA2OnlyUserId);

      // 6. Attempt to substitute another user's subject via public request headers/query/user_metadata -> completely ignored!
      const cashierJwt = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.subject,
        email: SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.email,
        emailVerified: true,
        aal: 'aal2',
        extraClaims: {
          user_metadata: {
            sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
            user_id: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
          },
        },
      });
      const spoofResp = await api.inject({
        method: 'GET',
        url: `/api/v1/me?sub=${SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject}&userId=${SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId}`,
        headers: {
          authorization: `Bearer ${cashierJwt}`,
          'x-user-id': SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
          'x-subject': SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
          'x-actor-id': SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.userId,
        },
      });
      expect(spoofResp.statusCode, describeHttp('phase03a.subject-identity', [spoofResp])).toBe(
        200,
      );
      expect(spoofResp.json().id).toBe(SYNTHETIC_DEV_USERS.ALPHA_KUL_CASHIER.userId);
    });

    it('Section 8: enforces authoritative email verification, inviter revalidation, org revalidation, escalation prevention, and hosted invitation reconciliation', async () => {
      const api = getApp();
      const hostedApi = getAdminApp();
      const captureAdapter = api.get(LocalInvitationEmailAdapter);
      captureAdapter.clearCaptured();

      const alphaAdminJwt = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        email: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.email,
        emailVerified: true,
        aal: 'aal2',
      });

      // 1. Create delegable custom branch role + custom inviter-only role (WITHOUT identity.role.assign)
      const branchRoleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'p3a-branch-reader',
          name: 'P3A Branch Reader',
          scopeLevel: 'branch',
          permissionCodes: ['platform.branch.read', 'platform.branch.update'],
        },
      });
      expect(
        branchRoleResp.statusCode,
        describeHttp('phase03a.branch-role', [branchRoleResp]),
      ).toBe(201);
      const branchRoleId = branchRoleResp.json().id as string;

      const inviterOnlyRoleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'p3a-inviter-no-assign',
          name: 'P3A Inviter Without Role Assign',
          scopeLevel: 'company',
          permissionCodes: [
            'identity.user.invite',
            'identity.role.read',
            'platform.branch.read',
            'platform.branch.update',
          ],
        },
      });
      expect(inviterOnlyRoleResp.statusCode).toBe(201);
      const inviterOnlyRoleId = inviterOnlyRoleResp.json().id as string;

      const roleWithAssignResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          code: 'p3a-has-role-assign',
          name: 'P3A Role With Assign',
          scopeLevel: 'company',
          permissionCodes: ['identity.role.assign', 'platform.branch.read'],
        },
      });
      expect(roleWithAssignResp.statusCode).toBe(201);
      const roleWithAssignId = roleWithAssignResp.json().id as string;

      // Bootstrap a delegated inviter user holding ONLY `p3a-inviter-no-assign` in Company A1
      const limitedInviterId = randomUUID();
      const limitedInviterSub = 'p3a-sub-limited-inviter';
      await getMigratorPool().query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Limited Inviter', 'limited.inviter@alpha-demo.invalid', false, 'supabase', $2,
          $3::uuid, $4::uuid, NULL, 'management_viewer', 'company'::platform.access_scope_level,
          $5::uuid, $6::uuid, $7::uuid, NULL, $8::uuid, $9::uuid
        )`,
        [
          limitedInviterId,
          limitedInviterSub,
          TENANT_A,
          COMPANY_A1,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      const grantLimitedRole = await api.inject({
        method: 'POST',
        url: '/api/v1/role-assignments',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: limitedInviterId,
          roleId: inviterOnlyRoleId,
          scopeLevel: 'company',
          companyId: COMPANY_A1,
        },
      });
      expect(grantLimitedRole.statusCode).toBe(201);

      const limitedInviterJwt = await signToken({
        sub: limitedInviterSub,
        email: 'limited.inviter@alpha-demo.invalid',
        emailVerified: true,
        aal: 'aal2',
      });

      // 2. FINDING-03 FIX: Inviter lacking `identity.role.assign` CANNOT invite a user into a role containing `identity.role.assign`!
      const escalationInvite = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: {
          authorization: `Bearer ${limitedInviterJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: {
          email: 'escalated@alpha-demo.invalid',
          roleId: roleWithAssignId,
          scopeLevel: 'company',
          companyId: COMPANY_A1,
        },
      });
      expect(escalationInvite.statusCode).toBe(403);
      expect(escalationInvite.json().code).toBe('UNAUTHORIZED_DELEGATION');

      // 3. Invalid company/branch rejected at invitation creation (422)
      const badBranchInvite = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'badbranch@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A2_SIN, // belongs to Company A2!
        },
      });
      expect(badBranchInvite.statusCode).toBe(422);
      expect(badBranchInvite.json().code).toBe('INVALID_ORGANISATION_SCOPE');

      // 4. Create legitimate invitation for unprovisioned new user
      const targetEmail = 'verified.hire@alpha-demo.invalid';
      const inviteResp = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: targetEmail,
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(inviteResp.statusCode).toBe(201);
      const rawToken = captureAdapter.getCapturedInvitations().at(-1)?.rawToken ?? '';
      expect(rawToken.length).toBeGreaterThanOrEqual(32);

      // 5. Unprovisioned user attempting ordinary business endpoint BEFORE accepting is denied (403 IDENTITY_NOT_PROVISIONED)
      const unverifiedJwt = await signToken({
        sub: 'p3a-sub-verified-hire',
        email: targetEmail,
        emailVerified: false,
        aal: 'aal1',
      });
      const beforeAcceptMe = await api.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${unverifiedJwt}` },
      });
      expect(beforeAcceptMe.statusCode).toBe(403);
      expect(beforeAcceptMe.json().code).toBe('IDENTITY_NOT_PROVISIONED');

      // 6. FINDING-02 FIX (Local mode): Unconfirmed email (`email_verified: false` OR omitted) MUST be rejected!
      const unconfAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${unverifiedJwt}` },
        payload: { token: rawToken, displayName: 'Unconfirmed User' },
      });
      expect(unconfAccept.statusCode).toBe(403);
      expect(unconfAccept.json().code).toBe('EMAIL_NOT_VERIFIED');

      const missingVerifiedClaimJwt = await signToken({
        sub: 'p3a-sub-verified-hire',
        email: targetEmail,
        aal: 'aal1',
      });
      const omittedClaimAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${missingVerifiedClaimJwt}` },
        payload: { token: rawToken },
      });
      expect(omittedClaimAccept.statusCode).toBe(403);
      expect(omittedClaimAccept.json().code).toBe('EMAIL_NOT_VERIFIED');

      // 7. FINDING-02 FIX (Authoritative Supabase Auth Admin API mode):
      //    7a. Even if JWT says email_verified=true, if authoritative Supabase has email_confirmed_at=null -> REJECTED!
      const confirmedJwt = await signToken({
        sub: 'p3a-sub-verified-hire',
        email: targetEmail,
        emailVerified: true,
        aal: 'aal1',
      });
      mockSupabaseUsers.set('p3a-sub-verified-hire', {
        id: 'p3a-sub-verified-hire',
        email: targetEmail,
        email_confirmed_at: null,
      });
      const adminUnconfirmed = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${confirmedJwt}` },
        payload: { token: rawToken },
      });
      expect(adminUnconfirmed.statusCode).toBe(403);
      expect(adminUnconfirmed.json().code).toBe('EMAIL_NOT_VERIFIED');

      //    7b. Email changed in Supabase Auth AFTER token issuance -> REJECTED!
      mockSupabaseUsers.set('p3a-sub-verified-hire', {
        id: 'p3a-sub-verified-hire',
        email: 'changed.email@alpha-demo.invalid',
        email_confirmed_at: new Date().toISOString(),
      });
      const emailChanged = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${confirmedJwt}` },
        payload: { token: rawToken },
      });
      expect(emailChanged.statusCode).toBe(403);
      expect(emailChanged.json().code).toBe('EMAIL_CHANGED_SINCE_TOKEN');

      //    7c. Authoritative email confirmed & matches -> ACCEPTED (200) + replay rejected (409)!
      mockSupabaseUsers.set('p3a-sub-verified-hire', {
        id: 'p3a-sub-verified-hire',
        email: targetEmail,
        email_confirmed_at: new Date().toISOString(),
      });
      const accepted = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${confirmedJwt}` },
        payload: { token: rawToken, displayName: 'Verified Hire' },
      });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json().status).toBe('accepted');

      const replay = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${confirmedJwt}` },
        payload: { token: rawToken },
      });
      expect(replay.statusCode).toBe(409);
      expect(replay.json().code).toBe('INVITATION_ALREADY_USED');

      // 8. Cancelled invitation rejected (410) & incorrect token rejected (404)
      const toCancelResp = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'cancel.me@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      const cancelToken = captureAdapter.getCapturedInvitations().at(-1)?.rawToken ?? '';
      await api.inject({
        method: 'POST',
        url: `/api/v1/invitations/${toCancelResp.json().id as string}/cancel`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
      });
      const cancelJwt = await signToken({
        sub: 'p3a-sub-cancel',
        email: 'cancel.me@alpha-demo.invalid',
        emailVerified: true,
        aal: 'aal1',
      });
      const cancelledAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${cancelJwt}` },
        payload: { token: cancelToken },
      });
      expect(cancelledAccept.statusCode).toBe(410);
      expect(cancelledAccept.json().code).toBe('INVITATION_CANCELLED');

      const wrongTokenAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${cancelJwt}` },
        payload: { token: '0'.repeat(48) },
      });
      expect(wrongTokenAccept.statusCode).toBe(404);
      expect(wrongTokenAccept.json().code).toBe('INVITATION_NOT_FOUND');

      // 9. Stale invitation created by limitedInviter whose role is LATER downgraded -> REJECTED at acceptance time!
      const staleInvResp = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: {
          authorization: `Bearer ${limitedInviterJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: {
          email: 'stale.delegation@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(staleInvResp.statusCode).toBe(201);
      const staleToken = captureAdapter.getCapturedInvitations().at(-1)?.rawToken ?? '';

      // Now downgrade `p3a-inviter-no-assign` so it loses `platform.branch.update` (required by branchRoleId)
      const downgradeRole = await api.inject({
        method: 'PATCH',
        url: `/api/v1/roles/${inviterOnlyRoleId}`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          permissionCodes: ['identity.user.invite', 'platform.branch.read'],
          version: 1,
        },
      });
      expect(downgradeRole.statusCode).toBe(200);

      const staleInviteeJwt = await signToken({
        sub: 'p3a-sub-stale-invitee',
        email: 'stale.delegation@alpha-demo.invalid',
        emailVerified: true,
        aal: 'aal1',
      });
      const staleAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${staleInviteeJwt}` },
        payload: { token: staleToken },
      });
      expect(staleAccept.statusCode).toBe(403);
      expect(staleAccept.json().code).toBe('INVITATION_INVITER_UNAUTHORIZED');

      // 9b. Stale invitation created by an inviter who is LATER suspended -> REJECTED at acceptance time!
      const restoredRole = await api.inject({
        method: 'PATCH',
        url: `/api/v1/roles/${inviterOnlyRoleId}`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          permissionCodes: [
            'identity.user.invite',
            'identity.role.read',
            'platform.branch.read',
            'platform.branch.update',
          ],
          version: 2,
        },
      });
      expect(restoredRole.statusCode).toBe(200);

      const revokedInviterInv = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: {
          authorization: `Bearer ${limitedInviterJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: {
          email: 'revoked.inviter.target@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(revokedInviterInv.statusCode).toBe(201);
      const revokedInviterToken = captureAdapter.getCapturedInvitations().at(-1)?.rawToken ?? '';

      // Suspend limitedInviter in Tenant A -> pending invitation can no longer be accepted!
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/users/${limitedInviterId}/suspend`,
            headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
            payload: { reason: 'Inviter departed company' },
          })
        ).statusCode,
      ).toBe(200);

      const revokedInviterTargetJwt = await signToken({
        sub: 'p3a-sub-revoked-inviter-target',
        email: 'revoked.inviter.target@alpha-demo.invalid',
        emailVerified: true,
        aal: 'aal1',
      });
      const revokedInviterAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${revokedInviterTargetJwt}` },
        payload: { token: revokedInviterToken },
      });
      expect(revokedInviterAccept.statusCode).toBe(403);
      expect(revokedInviterAccept.json().code).toBe('INVITATION_INVITER_UNAUTHORIZED');

      // 10. Invitation targeting a branch deactivated AFTER invitation creation -> REJECTED (409)!
      const tempBranch = await api.inject({
        method: 'POST',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${alphaAdminJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { code: 'TMP-DEACT', name: 'Temporary Branch To Deactivate' },
      });
      expect(tempBranch.statusCode).toBe(201);
      const tempBranchId = tempBranch.json().id as string;

      const invForDeactBranch = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'deact.branch@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: tempBranchId,
        },
      });
      expect(invForDeactBranch.statusCode).toBe(201);
      const deactBranchToken = captureAdapter.getCapturedInvitations().at(-1)?.rawToken ?? '';

      await api.inject({
        method: 'POST',
        url: `/api/v1/branches/${tempBranchId}/deactivate`,
        headers: {
          authorization: `Bearer ${alphaAdminJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
        },
        payload: { version: 1, reason: 'Closing temporary branch before onboarding' },
      });
      const deactJwt = await signToken({
        sub: 'p3a-sub-deact-branch',
        email: 'deact.branch@alpha-demo.invalid',
        emailVerified: true,
        aal: 'aal1',
      });
      const deactAccept = await api.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { authorization: `Bearer ${deactJwt}` },
        payload: { token: deactBranchToken },
      });
      expect(deactAccept.statusCode).toBe(409);
      expect(deactAccept.json().code).toBe('INVITATION_ORGANISATION_INACTIVE');

      // 11. Section 21: Hosted Supabase Admin Invitation Adapter reconciliation states (`provider_sent`, `provider_existing_user`, `provider_failed`)
      mockInviteBehavior = 'ok';
      const sentInv = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'hosted.sent@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(sentInv.statusCode).toBe(201);
      expect(sentInv.json().providerSyncStatus).toBe('provider_sent');

      mockInviteBehavior = 'existing_user';
      const existingInv = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'hosted.existing@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(existingInv.statusCode).toBe(201);
      expect(existingInv.json().providerSyncStatus).toBe('provider_existing_user');

      mockInviteBehavior = 'fail_500';
      const failedInv = await hostedApi.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          email: 'hosted.failed@alpha-demo.invalid',
          roleId: branchRoleId,
          scopeLevel: 'branch',
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_KUL,
        },
      });
      expect(failedInv.statusCode).toBe(201);
      expect(failedInv.json().providerSyncStatus).toBe('provider_failed');
      mockInviteBehavior = 'ok';
    });

    it('Section 9: isolates tenant suspension from unrelated tenants, enforces global Platform Admin boundary, and separates company/branch/tenant revocations', async () => {
      const api = getApp();
      const migrator = getMigratorPool();

      // Bootstrap a shared multi-tenant user belonging to BOTH Tenant A (Company A1, KUL + PEN) AND Tenant B (Company B1)
      const multiTenantUserId = randomUUID();
      const multiTenantSub = 'p3a-sub-multi-tenant-user';
      await migrator.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Shared Multi-Tenant User', 'shared@group-demo.invalid', false, 'supabase', $2,
          $3::uuid, $4::uuid, $5::uuid, 'branch_manager', 'branch'::platform.access_scope_level,
          $6::uuid, $7::uuid, $8::uuid, $9::uuid, $10::uuid, $11::uuid
        )`,
        [
          multiTenantUserId,
          multiTenantSub,
          TENANT_A,
          COMPANY_A1,
          BRANCH_A1_KUL,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      await migrator.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Shared Multi-Tenant User', 'shared@group-demo.invalid', false, 'supabase', $2,
          $3::uuid, $4::uuid, NULL, 'management_viewer', 'company'::platform.access_scope_level,
          $5::uuid, $6::uuid, $7::uuid, NULL, $8::uuid, $9::uuid
        )`,
        [
          multiTenantUserId,
          multiTenantSub,
          TENANT_B,
          COMPANY_B1,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );

      // Bootstrap a genuine Platform Super Admin
      const platformAdminId = randomUUID();
      const platformAdminSub = 'p3a-sub-platform-super-admin';
      await migrator.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Platform Super Admin', 'platform.admin@erp-demo.invalid', true, 'supabase', $2,
          $3::uuid, NULL, NULL, 'platform_super_admin', 'platform'::platform.access_scope_level,
          $4::uuid, $5::uuid, NULL, NULL, $6::uuid, $7::uuid
        )`,
        [
          platformAdminId,
          platformAdminSub,
          TENANT_A,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );

      const alphaAdminJwt = await signToken({
        sub: SYNTHETIC_DEV_USERS.ALPHA_TENANT_ADMIN.subject,
        aal: 'aal2',
      });
      const sharedUserJwt = await signToken({ sub: multiTenantSub, aal: 'aal2' });
      const platformAdminJwt = await signToken({ sub: platformAdminSub, aal: 'aal2' });

      // 1. Initially shared user can access BOTH Tenant A (KUL) AND Tenant B (Company B1)
      expect(
        (
          await api.inject({
            method: 'GET',
            url: '/api/v1/branches',
            headers: {
              authorization: `Bearer ${sharedUserJwt}`,
              [TENANT_ID_HEADER]: TENANT_A,
              [COMPANY_ID_HEADER]: COMPANY_A1,
              [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
            },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await api.inject({
            method: 'GET',
            url: '/api/v1/companies',
            headers: {
              authorization: `Bearer ${sharedUserJwt}`,
              [TENANT_ID_HEADER]: TENANT_B,
              [COMPANY_ID_HEADER]: COMPANY_B1,
            },
          })
        ).statusCode,
      ).toBe(200);

      // 2. Tenant A Admin suspends shared user in Tenant A -> Tenant A is BLOCKED (403 TENANT_MEMBERSHIP_SUSPENDED),
      //    while Tenant B remains 100% ACTIVE (200)!
      const tenantASuspend = await api.inject({
        method: 'POST',
        url: `/api/v1/users/${multiTenantUserId}/suspend`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Contract ended in Tenant A only' },
      });
      expect(tenantASuspend.statusCode).toBe(200);
      expect(tenantASuspend.json().status).toBe('active');
      expect(tenantASuspend.json().tenantMembershipStatus).toBe('suspended');

      const blockedInA = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${sharedUserJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
        },
      });
      expect(blockedInA.statusCode).toBe(403);
      expect(blockedInA.json().code).toBe('TENANT_MEMBERSHIP_SUSPENDED');

      const stillActiveInB = await api.inject({
        method: 'GET',
        url: '/api/v1/companies',
        headers: {
          authorization: `Bearer ${sharedUserJwt}`,
          [TENANT_ID_HEADER]: TENANT_B,
          [COMPANY_ID_HEADER]: COMPANY_B1,
        },
      });
      expect(stillActiveInB.statusCode).toBe(200);

      // Unscoped /me/companies MUST NOT leak Tenant A companies while Tenant A membership is suspended!
      const meCompanies = await api.inject({
        method: 'GET',
        url: '/api/v1/me/companies',
        headers: { authorization: `Bearer ${sharedUserJwt}` },
      });
      expect(meCompanies.statusCode).toBe(200);
      expect(meCompanies.json().items.map((c: { id: string }) => c.id)).toEqual([COMPANY_B1]);

      // 3. Tenant A Admin CANNOT invoke global suspension endpoint (403)!
      const illegalGlobal = await api.inject({
        method: 'POST',
        url: `/api/v1/platform/users/${multiTenantUserId}/suspend`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Attempted cross-tenant global suspension' },
      });
      expect(illegalGlobal.statusCode).toBe(403);

      // 4. Platform Super Admin globally suspends shared user -> BLOCKED in BOTH Tenant A and Tenant B!
      const globalSuspend = await api.inject({
        method: 'POST',
        url: `/api/v1/platform/users/${multiTenantUserId}/suspend`,
        headers: { authorization: `Bearer ${platformAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Global compromised credential incident' },
      });
      expect(globalSuspend.statusCode).toBe(200);
      expect(globalSuspend.json().status).toBe('suspended');

      const blockedInBAfterGlobal = await api.inject({
        method: 'GET',
        url: '/api/v1/companies',
        headers: {
          authorization: `Bearer ${sharedUserJwt}`,
          [TENANT_ID_HEADER]: TENANT_B,
          [COMPANY_ID_HEADER]: COMPANY_B1,
        },
      });
      expect(blockedInBAfterGlobal.statusCode).toBe(403);
      expect(blockedInBAfterGlobal.json().code).toBe('USER_ACCOUNT_INACTIVE');

      // Reactivate globally + in Tenant A, then test distinct branch-level revocation
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/platform/users/${multiTenantUserId}/activate`,
            headers: { authorization: `Bearer ${platformAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
            payload: { reason: 'Incident resolved' },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/users/${multiTenantUserId}/activate`,
            headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
            payload: { reason: 'Re-enabled in Tenant A' },
          })
        ).statusCode,
      ).toBe(200);

      // Grant PEN branch membership as well, then revoke ONLY KUL branch membership -> PEN stays active, KUL is blocked!
      const penGrant = await api.inject({
        method: 'POST',
        url: '/api/v1/memberships',
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: {
          userId: multiTenantUserId,
          companyId: COMPANY_A1,
          branchId: BRANCH_A1_PEN,
        },
      });
      expect(penGrant.statusCode).toBe(201);

      const kulMemRes = await executeUnifiedPrismaTenantTransaction(
        getRuntimePrisma(),
        { tenantId: TENANT_A, scopeLevel: 'tenant' },
        async (tx) =>
          tx.branchMembership.findFirstOrThrow({
            where: { tenantId: TENANT_A, userId: multiTenantUserId, branchId: BRANCH_A1_KUL },
          }),
      );
      const revokeKul = await api.inject({
        method: 'POST',
        url: `/api/v1/memberships/branch/${kulMemRes.id}/revoke`,
        headers: { authorization: `Bearer ${alphaAdminJwt}`, [TENANT_ID_HEADER]: TENANT_A },
        payload: { reason: 'Transferred out of KUL branch' },
      });
      expect(revokeKul.statusCode).toBe(200);
      expect(revokeKul.json().scopeLevel).toBe('branch');

      const kulAfterRevoke = await api.inject({
        method: 'GET',
        url: '/api/v1/branches',
        headers: {
          authorization: `Bearer ${sharedUserJwt}`,
          [TENANT_ID_HEADER]: TENANT_A,
          [COMPANY_ID_HEADER]: COMPANY_A1,
          [BRANCH_ID_HEADER]: BRANCH_A1_KUL,
        },
      });
      expect(kulAfterRevoke.statusCode).toBe(403);
    });

    it('Section 9: serializes concurrent last-administrator suspension, role revocation, membership revocation, and custom admin role downgrade via PostgreSQL row locking', async () => {
      const api = getApp();
      const migrator = getMigratorPool();

      // Create an isolated synthetic Tenant C with EXACTLY TWO Tenant Admins (Admin C1 & Admin C2)
      const tenantC = randomUUID();
      const companyC1 = randomUUID();
      const adminC1Id = randomUUID();
      const adminC2Id = randomUUID();
      const adminC1Sub = 'p3a-sub-admin-c1';
      const adminC2Sub = 'p3a-sub-admin-c2';

      await migrator.query(
        `SELECT platform.bootstrap_upsert_tenant_hierarchy($1::uuid, 'p3a-race-tenant', 'Race Test Tenant', 'Asia/Kuala_Lumpur', $2::jsonb)`,
        [
          tenantC,
          JSON.stringify([
            {
              id: companyC1,
              code: 'RACE-CO1',
              legalName: 'Race Co Sdn. Bhd.',
              registrationNumber: 'RACE-001',
              baseCurrency: 'MYR',
              timezone: 'Asia/Kuala_Lumpur',
              branches: [],
            },
          ]),
        ],
      );

      for (const [uid, sub, email] of [
        [adminC1Id, adminC1Sub, 'c1@race-demo.invalid'],
        [adminC2Id, adminC2Sub, 'c2@race-demo.invalid'],
      ] as const) {
        await migrator.query(
          `SELECT platform.bootstrap_upsert_user_access(
            $1::uuid, $2, $3, false, 'supabase', $2,
            $4::uuid, NULL, NULL, 'tenant_admin', 'tenant'::platform.access_scope_level,
            $5::uuid, $6::uuid, NULL, NULL, $7::uuid, $8::uuid
          )`,
          [uid, sub, email, tenantC, randomUUID(), randomUUID(), randomUUID(), randomUUID()],
        );
      }

      const jwtC1 = await signToken({ sub: adminC1Sub, aal: 'aal2' });
      const jwtC2 = await signToken({ sub: adminC2Sub, aal: 'aal2' });

      // RACE #1: Simultaneous mutual suspension (C1 suspends C2 AT THE EXACT SAME TIME C2 suspends C1)
      // Must NEVER result in 0 active tenant admins! Strictly 1 succeeds (200), 1 fails (403/409).
      const [sus1, sus2] = await Promise.all([
        api.inject({
          method: 'POST',
          url: `/api/v1/users/${adminC2Id}/suspend`,
          headers: { authorization: `Bearer ${jwtC1}`, [TENANT_ID_HEADER]: tenantC },
          payload: { reason: 'Concurrent mutual suspension race A' },
        }),
        api.inject({
          method: 'POST',
          url: `/api/v1/users/${adminC1Id}/suspend`,
          headers: { authorization: `Bearer ${jwtC2}`, [TENANT_ID_HEADER]: tenantC },
          payload: { reason: 'Concurrent mutual suspension race B' },
        }),
      ]);

      const race1Statuses = [sus1.statusCode, sus2.statusCode].sort((a, b) => a - b);
      expect(race1Statuses[0]).toBe(200);
      expect([403, 409]).toContain(race1Statuses[1]);

      // Reactivate the suspended admin using the surviving admin
      const winnerJwt = sus1.statusCode === 200 ? jwtC1 : jwtC2;
      const loserId = sus1.statusCode === 200 ? adminC2Id : adminC1Id;
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/users/${loserId}/activate`,
            headers: { authorization: `Bearer ${winnerJwt}`, [TENANT_ID_HEADER]: tenantC },
            payload: { reason: 'Restore admin for race test #2' },
          })
        ).statusCode,
      ).toBe(200);

      // Look up C1 & C2 role assignment IDs and tenant membership IDs
      const raceData = await executeUnifiedPrismaTenantTransaction(
        getRuntimePrisma(),
        { tenantId: tenantC, scopeLevel: 'tenant' },
        async (tx) => {
          const ras = await tx.roleAssignment.findMany({
            where: { tenantId: tenantC, status: 'active' },
          });
          const tms = await tx.tenantMembership.findMany({
            where: { tenantId: tenantC, status: 'active' },
          });
          return { ras, tms };
        },
      );
      const raC1 = raceData.ras.find((r) => r.userId === adminC1Id);
      const raC2 = raceData.ras.find((r) => r.userId === adminC2Id);
      const tmC2 = raceData.tms.find((t) => t.userId === adminC2Id);
      expect(raC1).toBeDefined();
      expect(raC2).toBeDefined();
      expect(tmC2).toBeDefined();

      // RACE #2: Simultaneous role revocation (C2 revokes C1's tenant_admin role) + membership revocation (C1 revokes C2's tenant membership)
      const [revRole, revMem] = await Promise.all([
        api.inject({
          method: 'POST',
          url: `/api/v1/role-assignments/${raC1?.id ?? ''}/revoke`,
          headers: { authorization: `Bearer ${jwtC2}`, [TENANT_ID_HEADER]: tenantC },
          payload: { reason: 'Concurrent role revocation race' },
        }),
        api.inject({
          method: 'POST',
          url: `/api/v1/memberships/tenant/${tmC2?.id ?? ''}/revoke`,
          headers: { authorization: `Bearer ${jwtC1}`, [TENANT_ID_HEADER]: tenantC },
          payload: { reason: 'Concurrent tenant membership revocation race' },
        }),
      ]);

      const race2Statuses = [revRole.statusCode, revMem.statusCode].sort((a, b) => a - b);
      expect(race2Statuses[0]).toBe(200);
      expect([403, 409]).toContain(race2Statuses[1]);

      // Verify AT LEAST ONE active Tenant Admin STILL EXISTS in Tenant C!
      const remainingAdmins = await executeUnifiedPrismaTenantTransaction(
        getRuntimePrisma(),
        { tenantId: tenantC, scopeLevel: 'tenant' },
        async (tx) =>
          tx.roleAssignment.count({
            where: {
              tenantId: tenantC,
              status: 'active',
              scopeLevel: 'tenant',
              roleId: SYSTEM_ROLE_TENANT_ADMIN,
              tenantMembership: { status: 'active' },
              user: { status: 'active' },
            },
          }),
      );
      expect(remainingAdmins).toBe(1);

      // TEST #3: Custom tenant admin role permission downgrade cannot remove the last active Tenant Admin!
      const survivingJwt = revRole.statusCode === 200 ? jwtC2 : jwtC1;
      const survivingRaId = revRole.statusCode === 200 ? (raC2?.id ?? '') : (raC1?.id ?? '');
      const customAdminRoleResp = await api.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { authorization: `Bearer ${survivingJwt}`, [TENANT_ID_HEADER]: tenantC },
        payload: {
          code: 'custom-tenant-gov',
          name: 'Custom Tenant Governance',
          scopeLevel: 'tenant',
          permissionCodes: [
            'identity.role.assign',
            'identity.user.suspend',
            'identity.membership.manage',
            'identity.role.update',
          ],
        },
      });
      expect(customAdminRoleResp.statusCode).toBe(201);
      const customAdminRoleId = customAdminRoleResp.json().id as string;

      // Bootstrap Admin C3 holding ONLY the custom tenant admin role, then revoke surviving system tenant_admin role
      const adminC3Id = randomUUID();
      const adminC3Sub = 'p3a-sub-admin-c3';
      await migrator.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, 'Admin C3', 'c3@race-demo.invalid', false, 'supabase', $2,
          $3::uuid, $4::uuid, NULL, 'management_viewer', 'company'::platform.access_scope_level,
          $5::uuid, $6::uuid, $7::uuid, NULL, $8::uuid, $9::uuid
        )`,
        [
          adminC3Id,
          adminC3Sub,
          tenantC,
          companyC1,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      expect(
        (
          await api.inject({
            method: 'POST',
            url: '/api/v1/role-assignments',
            headers: { authorization: `Bearer ${survivingJwt}`, [TENANT_ID_HEADER]: tenantC },
            payload: {
              userId: adminC3Id,
              roleId: customAdminRoleId,
              scopeLevel: 'tenant',
            },
          })
        ).statusCode,
      ).toBe(201);

      // Now C3 is an effective tenant admin via custom role -> revoking the last system tenant_admin role succeeds (leaving C3 as sole admin!)
      expect(
        (
          await api.inject({
            method: 'POST',
            url: `/api/v1/role-assignments/${survivingRaId}/revoke`,
            headers: { authorization: `Bearer ${survivingJwt}`, [TENANT_ID_HEADER]: tenantC },
            payload: { reason: 'Handing over tenant admin governance to C3 custom admin role' },
          })
        ).statusCode,
      ).toBe(200);

      // Attempting to strip `identity.role.assign` OR deactivate `custom-tenant-gov` (which would leave 0 active tenant admins!) MUST FAIL (409)!
      const jwtC3 = await signToken({ sub: adminC3Sub, aal: 'aal2' });
      const stripPermsResp = await api.inject({
        method: 'PATCH',
        url: `/api/v1/roles/${customAdminRoleId}`,
        headers: { authorization: `Bearer ${jwtC3}`, [TENANT_ID_HEADER]: tenantC },
        payload: {
          permissionCodes: ['identity.role.update'],
          version: 1,
        },
      });
      expect(stripPermsResp.statusCode).toBe(409);
      expect(stripPermsResp.json().code).toBe('LAST_TENANT_ADMIN_LOCKOUT_PREVENTED');

      const deactivateRoleResp = await api.inject({
        method: 'PATCH',
        url: `/api/v1/roles/${customAdminRoleId}`,
        headers: { authorization: `Bearer ${jwtC3}`, [TENANT_ID_HEADER]: tenantC },
        payload: {
          status: 'inactive',
          version: 1,
        },
      });
      expect(deactivateRoleResp.statusCode).toBe(409);
      expect(deactivateRoleResp.json().code).toBe('LAST_TENANT_ADMIN_LOCKOUT_PREVENTED');
    });
  },
);
