import { randomUUID } from 'node:crypto';
import {
  assertApprovedHostedProjectTarget,
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  HOSTED_SYNTHETIC_DEV_ORGS,
  PROHIBITED_UNRELATED_PROJECT_REFS,
  withTenantTransaction,
  type PrismaClient,
} from '@erp/database';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Narrowly Scoped Non-Destructive Hosted Supabase Development Smoke Suite (Phase 03A Sections 16, 17, 23).
 *
 * SAFETY GUARDRAILS:
 * - Gated strictly by `HOSTED_SMOKE_APPROVED=true` AND explicit `SUPABASE_PROJECT_REF`.
 * - Validates `SUPABASE_PROJECT_REF` against `SUPABASE_URL`, `DATABASE_URL`, and `PROHIBITED_UNRELATED_PROJECT_REFS`.
 * - Executes strictly through restricted `erp_app_runtime` role (`DATABASE_URL`).
 * - NEVER runs destructive resets or deletes unrelated hosted data.
 */

const isApproved = process.env.HOSTED_SMOKE_APPROVED === 'true';

describe.runIf(isApproved)(
  'Phase 03A Hosted Supabase Development Smoke Verification (Non-Destructive, Runtime Least Privilege)',
  () => {
    let runtimePool: Pool | null = null;
    let prisma: PrismaClient | null = null;

    const getPool = (): Pool => {
      if (!runtimePool) throw new Error('runtimePool not initialized');
      return runtimePool;
    };
    const getPrisma = (): PrismaClient => {
      if (!prisma) throw new Error('prisma not initialized');
      return prisma;
    };

    beforeAll(() => {
      const expectedRef = process.env.SUPABASE_PROJECT_REF ?? '';
      const supabaseUrl = process.env.SUPABASE_URL ?? '';
      const databaseUrl = process.env.DATABASE_URL ?? '';

      assertApprovedHostedProjectTarget({
        expectedProjectRef: expectedRef,
        supabaseUrl,
        databaseUrl,
        prohibitedProjectRefs: PROHIBITED_UNRELATED_PROJECT_REFS,
      });

      runtimePool = createManagedPgPool({
        connectionString: databaseUrl,
        environment: 'development',
        maxConnections: 3,
        connectTimeoutMs: 10_000,
        applicationName: 'phase03a-hosted-smoke',
        sslRootCertPath: process.env.DATABASE_SSL_ROOT_CERT_PATH,
      });
      prisma = createPrismaClient(runtimePool);
    });

    afterAll(async () => {
      if (prisma) await prisma.$disconnect();
      if (runtimePool) await runtimePool.end();
    });

    it('verifies hosted JWKS endpoint exposes asymmetric ES256/RS256 keys and Data API denies direct ERP schema access (Sections 16 & 17)', async () => {
      const supabaseUrl = process.env.SUPABASE_URL ?? '';
      const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY ?? '';
      expect(supabaseUrl.startsWith('https://')).toBe(true);

      // 1. Live JWKS endpoint check
      const jwksResp = await fetch(
        new URL('/auth/v1/.well-known/jwks.json', supabaseUrl).toString(),
        { signal: AbortSignal.timeout(10_000) },
      );
      expect(jwksResp.status).toBe(200);
      const jwks = (await jwksResp.json()) as { keys?: { alg?: string; kid?: string }[] };
      const asymmetricKeys = (jwks.keys ?? []).filter(
        (k) => k.alg === 'ES256' || k.alg === 'RS256',
      );
      expect(asymmetricKeys.length).toBeGreaterThanOrEqual(1);

      // 2. Data API negative test against ERP schemas using publishable key (anon)
      if (publishableKey) {
        const restPlatformResp = await fetch(
          new URL('/rest/v1/tenants?select=id', supabaseUrl).toString(),
          {
            headers: {
              apikey: publishableKey,
              authorization: `Bearer ${publishableKey}`,
              'accept-profile': 'platform',
            },
            signal: AbortSignal.timeout(10_000),
          },
        );
        expect([401, 403, 404, 406]).toContain(restPlatformResp.status);

        const restAuditResp = await fetch(
          new URL('/rest/v1/security_events?select=id', supabaseUrl).toString(),
          {
            headers: {
              apikey: publishableKey,
              authorization: `Bearer ${publishableKey}`,
              'accept-profile': 'audit',
            },
            signal: AbortSignal.timeout(10_000),
          },
        );
        expect([401, 403, 404, 406]).toContain(restAuditResp.status);
      }
    });

    it('verifies hosted runtime least privilege, RLS isolation, missing-scope fail-closed, and unified Prisma+SQL transaction safety (Section 23)', async () => {
      const pool = getPool();
      const client = getPrisma();

      const alphaTenant = HOSTED_SYNTHETIC_DEV_ORGS.ALPHA.id;
      const betaTenant = HOSTED_SYNTHETIC_DEV_ORGS.BETA.id;
      const alphaCoMy = HOSTED_SYNTHETIC_DEV_ORGS.ALPHA.companies[0].id;
      const alphaCoSg = HOSTED_SYNTHETIC_DEV_ORGS.ALPHA.companies[1].id;
      const alphaKul = HOSTED_SYNTHETIC_DEV_ORGS.ALPHA.companies[0].branches[0].id;
      const alphaPen = HOSTED_SYNTHETIC_DEV_ORGS.ALPHA.companies[0].branches[1].id;

      // 1. Runtime role identity & least-privilege negative assertions
      const who = await pool.query<{ u: string }>('SELECT current_user AS u');
      expect(who.rows[0]?.u).toBe('erp_app_runtime');

      await expect(pool.query('CREATE TABLE platform._smoke_illegal (id int)')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(pool.query('SELECT * FROM public._prisma_migrations')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(pool.query('SELECT * FROM platform.external_identities')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(pool.query('SELECT * FROM platform.users')).resolves.toMatchObject({
        rowCount: 0,
      });
      await expect(
        pool.query(`UPDATE audit.security_events SET reason = 'smoke-tamper' WHERE id = $1::uuid`, [
          randomUUID(),
        ]),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        pool.query(`DELETE FROM audit.security_events WHERE id = $1::uuid`, [randomUUID()]),
      ).rejects.toThrow(/permission denied/i);

      // 2. Missing scope fails closed (0 rows)
      const noScope = await executeUnifiedPrismaTenantTransaction(
        client,
        { tenantId: alphaTenant },
        async (tx) => ({
          companies: await tx.company.count(),
          branches: await tx.branch.count(),
        }),
      );
      expect(noScope).toEqual({ companies: 0, branches: 0 });

      // 3. Tenant, Company & Branch Isolation on hosted PostgreSQL
      const alphaView = await executeUnifiedPrismaTenantTransaction(
        client,
        { tenantId: alphaTenant, scopeLevel: 'tenant' },
        async (tx) => tx.company.findMany({ select: { id: true, tenantId: true } }),
      );
      expect(alphaView.every((c) => c.tenantId === alphaTenant)).toBe(true);
      expect(alphaView.some((c) => c.id === alphaCoMy)).toBe(true);
      expect(alphaView.some((c) => c.id === alphaCoSg)).toBe(true);

      const betaView = await executeUnifiedPrismaTenantTransaction(
        client,
        { tenantId: betaTenant, scopeLevel: 'tenant' },
        async (tx) => tx.company.findMany({ select: { id: true, tenantId: true } }),
      );
      expect(betaView.every((c) => c.tenantId === betaTenant)).toBe(true);
      expect(betaView.some((c) => c.id === alphaCoMy)).toBe(false);

      const companyMyView = await executeUnifiedPrismaTenantTransaction(
        client,
        { tenantId: alphaTenant, companyId: alphaCoMy, scopeLevel: 'company' },
        async (tx) => tx.company.findMany({ select: { id: true } }),
      );
      expect(companyMyView.map((c) => c.id)).toEqual([alphaCoMy]);

      const branchKulView = await executeUnifiedPrismaTenantTransaction(
        client,
        {
          tenantId: alphaTenant,
          companyId: alphaCoMy,
          branchId: alphaKul,
          scopeLevel: 'branch',
        },
        async (tx) => tx.branch.findMany({ select: { id: true } }),
      );
      expect(branchKulView.map((b) => b.id)).toEqual([alphaKul]);
      expect(branchKulView.map((b) => b.id)).not.toContain(alphaPen);

      // 4. Unified Prisma + Native SQL shared transaction identity, context availability & atomic rollback
      const rollbackCode = `SMK-RB-${randomUUID().slice(0, 8)}`;
      await expect(
        executeUnifiedPrismaTenantTransaction(
          client,
          { tenantId: alphaTenant, companyId: alphaCoMy, scopeLevel: 'company' },
          async (tx) => {
            const xid1 = await tx.$queryRaw<{ xid: string; tenant: string; scope: string }[]>`
              SELECT txid_current()::text AS xid,
                     current_setting('app.current_tenant_id', true) AS tenant,
                     current_setting('app.current_scope_level', true) AS scope
            `;
            await tx.department.create({
              data: {
                tenantId: alphaTenant,
                companyId: alphaCoMy,
                branchId: alphaKul,
                code: rollbackCode,
                name: 'Hosted Smoke Rollback Department',
              },
            });
            const xid2 = await tx.$queryRaw<{ xid: string }[]>`SELECT txid_current()::text AS xid`;
            expect(xid1[0]?.xid).toBe(xid2[0]?.xid);
            expect(xid1[0]?.tenant).toBe(alphaTenant);
            expect(xid1[0]?.scope).toBe('company');
            throw new Error('INTENTIONAL_HOSTED_SMOKE_ROLLBACK');
          },
        ),
      ).rejects.toThrow('INTENTIONAL_HOSTED_SMOKE_ROLLBACK');

      // Confirm rolled-back department does NOT exist AND pooled connection context is clean
      const afterRollback = await executeUnifiedPrismaTenantTransaction(
        client,
        { tenantId: alphaTenant, companyId: alphaCoMy, scopeLevel: 'company' },
        async (tx) => tx.department.findFirst({ where: { code: rollbackCode } }),
      );
      expect(afterRollback).toBeNull();

      // 5. Concurrent tenant isolation across simultaneous hosted transactions
      const [concA, concB] = await Promise.all([
        withTenantTransaction(pool, { tenantId: alphaTenant, scopeLevel: 'tenant' }, async (c) =>
          c.query<{ id: string }>('SELECT id FROM platform.tenants'),
        ),
        withTenantTransaction(pool, { tenantId: betaTenant, scopeLevel: 'tenant' }, async (c) =>
          c.query<{ id: string }>('SELECT id FROM platform.tenants'),
        ),
      ]);
      expect(concA.rows.map((r) => r.id)).toEqual([alphaTenant]);
      expect(concB.rows.map((r) => r.id)).toEqual([betaTenant]);

      // Verify zero GUC leak on reused connection
      const leakCheck = await pool.query<{ t: string | null; s: string | null }>(
        `SELECT current_setting('app.current_tenant_id', true) AS t, current_setting('app.current_scope_level', true) AS s`,
      );
      expect(leakCheck.rows[0]?.t ?? '').toBe('');
      expect(leakCheck.rows[0]?.s ?? '').toBe('');
    });
  },
);
