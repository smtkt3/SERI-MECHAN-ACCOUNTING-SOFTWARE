import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  APPROVED_POSTGRES_SCHEMAS,
  assertApprovedHostedProjectTarget,
  assertLocalTestEnvironmentIsolated,
  assertSafeLocalDatabaseUrl,
  assertSafeMigrationConnectionUrl,
  createManagedPgPool,
  DATABASE_TIMEOUT_POLICIES,
  executeUnifiedPrismaTenantTransaction,
  extractSupabaseProjectRef,
  inspectPostgresConnectionUrl,
  probeDatabaseReadiness,
  UncertainTransactionCommitError,
  withTenantTransaction,
  type Prisma,
} from '../src/index';

const TENANT_ID = '550e8400-e29b-41d4-a716-446655440000';
const COMPANY_ID = '550e8400-e29b-41d4-a716-446655440001';
const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440002';

interface FakePoolClientHarness {
  readonly client: PoolClient;
  readonly pool: Pool;
  readonly executedSql: string[];
  readonly releaseCalls: (boolean | Error | undefined)[];
  readonly querySpy: ReturnType<typeof vi.fn>;
  readonly connectSpy: ReturnType<typeof vi.fn>;
}

function createFakePoolHarness(
  queryImpl: (sql: string, params?: unknown[]) => Promise<unknown>,
): FakePoolClientHarness {
  const executedSql: string[] = [];
  const releaseCalls: (boolean | Error | undefined)[] = [];

  const querySpy = vi.fn(async (sql: string, params?: unknown[]) => {
    executedSql.push(sql);
    return queryImpl(sql, params);
  });
  const fakeClient = {
    query: querySpy,
    release: vi.fn((err?: boolean | Error) => {
      releaseCalls.push(err);
    }),
  } as unknown as PoolClient;

  const connectSpy = vi.fn(async () => fakeClient);
  const fakePool = {
    connect: connectSpy,
    query: vi.fn((sql: string, params?: unknown[]) => queryImpl(sql, params)),
  } as unknown as Pool;

  return {
    querySpy,
    client: fakeClient,
    pool: fakePool,
    executedSql,
    releaseCalls,
    connectSpy,
  };
}

describe('@erp/database infrastructure, pooling & transaction hardening', () => {
  it('classifies Supabase Supavisor Transaction Pooler, Session Pooler, Direct, and local URLs', () => {
    const txPooler = inspectPostgresConnectionUrl(
      'postgresql://erp_app.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?pgbouncer=true',
    );
    expect(txPooler.mode).toBe('supabase_transaction_pooler');
    expect(txPooler.tlsRequired).toBe(true);
    expect(txPooler.preparedStatementsSupported).toBe(false);
    expect(txPooler.pgbouncerFlagPresent).toBe(true);

    const sessionPooler = inspectPostgresConnectionUrl(
      'postgresql://erp_migrator.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres',
    );
    expect(sessionPooler.mode).toBe('supabase_session_pooler');
    expect(sessionPooler.preparedStatementsSupported).toBe(true);
    expect(sessionPooler.pgbouncerFlagPresent).toBe(false);

    const direct = inspectPostgresConnectionUrl(
      'postgresql://erp_migrator:pw@db.exampleproj.supabase.co:5432/postgres',
    );
    expect(direct.mode).toBe('supabase_direct');
    expect(direct.tlsRequired).toBe(true);

    for (const localUrl of [
      'postgresql://postgres:postgres@localhost:5432/travel_erp_dev',
      'postgresql://postgres:postgres@127.0.0.1:5432/travel_erp_dev',
      'postgresql://postgres:postgres@[::1]:5432/travel_erp_dev',
      'postgresql://postgres:postgres@postgres-test:5432/travel_erp_test',
    ]) {
      const local = inspectPostgresConnectionUrl(localUrl);
      expect(local.isLocal).toBe(true);
      expect(local.tlsRequired).toBe(false);
    }
  });

  it('rejects Supavisor port 6543 and disabled TLS on migration connection URLs (MED-02)', () => {
    expect(() => {
      assertSafeMigrationConnectionUrl(
        'postgresql://erp_migrator.proj:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres',
      );
    }).toThrow(/port 6543/);

    expect(() => {
      assertSafeMigrationConnectionUrl(
        'postgresql://erp_migrator:pw@db.exampleproj.supabase.co:5432/postgres?sslmode=no-verify',
      );
    }).toThrow(/TLS certificate verification/);

    expect(() => {
      assertSafeMigrationConnectionUrl(
        'postgresql://erp_migrator:pw@db.exampleproj.supabase.co:5432/postgres?sslmode=verify-full',
      );
    }).not.toThrow();
  });

  it('enforces non-local TLS across all environments and attaches mandatory pool.on("error") handler (HIGH-03, MED-02)', async () => {
    expect(() =>
      createManagedPgPool({
        connectionString: 'postgresql://user:pw@remote.db.internal:5432/erp?sslmode=no-verify',
        environment: 'development',
        maxConnections: 5,
        connectTimeoutMs: 2_000,
        applicationName: 'test-tls-reject',
      }),
    ).toThrow(/disabled TLS certificate verification/);

    const capturedErrors: Error[] = [];
    const pool = createManagedPgPool({
      connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/travel_erp_test',
      environment: 'test',
      maxConnections: 5,
      connectTimeoutMs: DATABASE_TIMEOUT_POLICIES.api.connectTimeoutMs,
      statementTimeoutMs: DATABASE_TIMEOUT_POLICIES.api.statementTimeoutMs,
      queryTimeoutMs: DATABASE_TIMEOUT_POLICIES.api.queryTimeoutMs,
      applicationName: 'test-pool-error-guard',
      onPoolError: (err) => capturedErrors.push(err),
    });

    try {
      // Synthetic idle client error must be captured cleanly without crashing Node.js
      const syntheticErr = new Error('Simulated Supavisor idle disconnect');
      pool.emit('error', syntheticErr);
      expect(capturedErrors).toHaveLength(1);
      expect(capturedErrors[0]?.message).toBe('Simulated Supavisor idle disconnect');
    } finally {
      await pool.end();
    }
  });

  it('executes successful withTenantTransaction, binds SET LOCAL variables, commits, and releases once cleanly (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async () => ({ rows: [] }));

    const result = await withTenantTransaction(
      harness.pool,
      { tenantId: TENANT_ID, companyId: COMPANY_ID, actorId: ACTOR_ID },
      async (txClient) => {
        await txClient.query('SELECT 1');
        return 'ok';
      },
    );

    expect(result).toBe('ok');
    expect(harness.executedSql[0]).toBe('BEGIN');
    expect(harness.executedSql).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_tenant_id', $1, true),set_config('app.current_scope_level', $2, true),set_config('app.current_company_id', $3, true),set_config('app.current_actor_id', $4, true)",
      'SELECT 1',
      'COMMIT',
    ]);
    expect(harness.querySpy).toHaveBeenNthCalledWith(2, harness.executedSql[1], [
      TENANT_ID,
      'company',
      COMPANY_ID,
      ACTOR_ID,
    ]);
    expect(harness.releaseCalls).toEqual([false]);
  });

  it('binds branch and actor in order, without inferring tenant-wide access on a later call', async () => {
    const harness = createFakePoolHarness(async () => ({ rows: [] }));
    const branchId = '550e8400-e29b-41d4-a716-446655440003';
    await withTenantTransaction(
      harness.pool,
      { tenantId: TENANT_ID, companyId: COMPANY_ID, branchId, actorId: ACTOR_ID },
      async () => true,
    );
    expect(harness.querySpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("set_config('app.current_branch_id', $4, true)"),
      [TENANT_ID, 'branch', COMPANY_ID, branchId, ACTOR_ID],
    );
    await withTenantTransaction(harness.pool, { tenantId: TENANT_ID }, async () => true);
    expect(harness.querySpy).toHaveBeenNthCalledWith(
      5,
      "SELECT set_config('app.current_tenant_id', $1, true)",
      [TENANT_ID],
    );
  });

  it('rolls back cleanly and releases with destroy=false on business exception (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async () => ({ rows: [] }));
    const businessError = new Error('Double-entry balance mismatch');

    await expect(
      withTenantTransaction(harness.pool, { tenantId: TENANT_ID }, async () => {
        throw businessError;
      }),
    ).rejects.toThrow('Double-entry balance mismatch');

    expect(harness.executedSql).toContain('BEGIN');
    expect(harness.executedSql).toContain('ROLLBACK');
    expect(harness.executedSql).not.toContain('COMMIT');
    expect(harness.releaseCalls).toEqual([false]);
  });

  it('destroys client (release(true)) and skips ROLLBACK when BEGIN fails (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async (sql) => {
      if (sql === 'BEGIN') {
        throw new Error('Socket terminated during BEGIN');
      }
      return { rows: [] };
    });

    await expect(
      withTenantTransaction(harness.pool, { tenantId: TENANT_ID }, async () => 'never'),
    ).rejects.toThrow('Socket terminated during BEGIN');

    expect(harness.executedSql).toEqual(['BEGIN']);
    expect(harness.releaseCalls).toEqual([true]);
  });

  it('wraps failed COMMIT in UncertainTransactionCommitError and destroys client (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async (sql) => {
      if (sql === 'COMMIT') {
        throw new Error('Connection reset mid-commit');
      }
      return { rows: [] };
    });

    let caught: unknown;
    try {
      await withTenantTransaction(harness.pool, { tenantId: TENANT_ID }, async () => 'posted');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UncertainTransactionCommitError);
    expect((caught as UncertainTransactionCommitError).commitUncertain).toBe(true);
    expect(harness.releaseCalls).toEqual([true]);
  });

  it('preserves original business error, invokes onRollbackError, and destroys client when ROLLBACK also fails (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async (sql) => {
      if (sql === 'ROLLBACK') {
        throw new Error('Broken pipe during ROLLBACK');
      }
      return { rows: [] };
    });

    const onRollbackError = vi.fn();
    const originalBusinessError = new Error('Insufficient B2B wallet balance');

    await expect(
      withTenantTransaction(
        harness.pool,
        { tenantId: TENANT_ID },
        async () => {
          throw originalBusinessError;
        },
        { onRollbackError },
      ),
    ).rejects.toBe(originalBusinessError);

    expect(onRollbackError).toHaveBeenCalledTimes(1);
    expect(onRollbackError.mock.calls[0]?.[1]).toBe(originalBusinessError);
    expect(harness.releaseCalls).toEqual([true]);
  });

  it('rejects invalid tenant/company/actor UUIDs BEFORE borrowing a pool connection (HIGH-03)', async () => {
    const harness = createFakePoolHarness(async () => ({ rows: [] }));

    await expect(
      withTenantTransaction(harness.pool, { tenantId: 'not-a-uuid' }, async () => 'x'),
    ).rejects.toThrow(/Invalid UUID provided for tenantId/);
    expect(harness.connectSpy).not.toHaveBeenCalled();

    await expect(
      withTenantTransaction(
        harness.pool,
        { tenantId: TENANT_ID, companyId: 'invalid-company' },
        async () => 'x',
      ),
    ).rejects.toThrow(/Invalid UUID provided for companyId/);
    expect(harness.connectSpy).not.toHaveBeenCalled();
  });

  it('honestly reports unconfigured, enforces probe timeout, and sanitizes production errors (MED-01, MED-02)', async () => {
    const unconfigured = await probeDatabaseReadiness({
      pool: null,
      isConfigured: false,
    });
    expect(unconfigured.status).toBe('unconfigured');
    expect(unconfigured.required).toBe(true);

    // Timeout enforcement test
    const hangingPool = {
      query: () => new Promise(() => undefined),
    } as unknown as Pool;
    const failureSpy = vi.fn();
    const timedOut = await probeDatabaseReadiness({
      pool: hangingPool,
      isConfigured: true,
      timeoutMs: 30,
      sanitizeErrors: true,
      onProbeFailure: failureSpy,
    });
    expect(timedOut.status).toBe('down');
    expect(timedOut.detail).toBe('PostgreSQL connectivity check failed.');
    expect(failureSpy).toHaveBeenCalledTimes(1);

    // Sanitized vs raw error test
    const failingPool = {
      query: async () => {
        throw new Error('connect ECONNREFUSED 10.20.30.40:6543');
      },
    } as unknown as Pool;
    const sanitized = await probeDatabaseReadiness({
      pool: failingPool,
      isConfigured: true,
      sanitizeErrors: true,
    });
    expect(sanitized.status).toBe('down');
    expect(sanitized.detail).not.toContain('10.20.30.40');
    expect(sanitized.detail).not.toContain('6543');

    const detailed = await probeDatabaseReadiness({
      pool: failingPool,
      isConfigured: true,
      sanitizeErrors: false,
    });
    expect(detailed.detail).toContain('10.20.30.40:6543');
  });

  it('blocks local-only seed/reset operations on remote hosts or staging/production environments (Phase 02 Section 24)', () => {
    expect(() => {
      assertSafeLocalDatabaseUrl(
        'postgresql://erp_app_runtime:pw@db.exampleproj.supabase.co:5432/postgres',
        'development',
        'db:seed:dev',
      );
    }).toThrow(/non-local database host/);

    expect(() => {
      assertSafeLocalDatabaseUrl(
        'postgresql://erp_app_runtime:pw@127.0.0.1:15432/travel_erp_dev',
        'production',
        'db:seed:dev',
      );
    }).toThrow(/production/);

    expect(() => {
      assertSafeLocalDatabaseUrl(
        'postgresql://erp_app_runtime:pw@127.0.0.1:15432/travel_erp_dev',
        'staging',
        'db:seed:dev',
      );
    }).toThrow(/staging/);

    expect(() => {
      assertSafeLocalDatabaseUrl(
        'postgresql://erp_app_runtime:pw@127.0.0.1:15432/travel_erp_dev',
        'development',
        'db:seed:dev',
      );
    }).not.toThrow();
  });

  it('executes Prisma ORM and native SQL on the exact same interactive Prisma transaction using tagged Prisma.sql (Phase 02 Section 19)', async () => {
    expect(APPROVED_POSTGRES_SCHEMAS).toHaveLength(12);

    const calls: { sql: string; values: readonly unknown[] }[] = [];
    const fakeTx = {
      $executeRaw: vi.fn(async (query: Prisma.Sql) => {
        calls.push({ sql: query.sql, values: query.values });
        return 1;
      }),
      marker: 'same-interactive-tx',
    };

    let txCallCount = 0;
    const fakePrisma = {
      async $transaction<TResult>(fn: (tx: typeof fakeTx) => Promise<TResult>): Promise<TResult> {
        txCallCount += 1;
        return fn(fakeTx);
      },
    };

    const output = await executeUnifiedPrismaTenantTransaction(
      fakePrisma,
      { tenantId: TENANT_ID, companyId: COMPANY_ID, actorId: ACTOR_ID },
      async (tx) => {
        expect(tx).toBe(fakeTx);
        return tx.marker;
      },
    );

    expect(output).toBe('same-interactive-tx');
    expect(txCallCount).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toBe(
      "SELECT set_config('app.current_tenant_id', ?, true),set_config('app.current_scope_level', ?, true),set_config('app.current_company_id', ?, true),set_config('app.current_actor_id', ?, true)",
    );
    expect(calls[0]?.values).toEqual([TENANT_ID, 'company', COMPANY_ID, ACTOR_ID]);
    // Reject inconsistent scope declarations before starting transaction (Phase 03 Section 13)
    await expect(
      executeUnifiedPrismaTenantTransaction(
        fakePrisma,
        { tenantId: TENANT_ID, scopeLevel: 'company' },
        async () => 'nope',
      ),
    ).rejects.toThrow(/companyId is required/);

    await expect(
      executeUnifiedPrismaTenantTransaction(
        fakePrisma,
        { tenantId: TENANT_ID, companyId: COMPANY_ID, scopeLevel: 'branch' },
        async () => 'nope',
      ),
    ).rejects.toThrow(/Both companyId and branchId are required/);

    await expect(
      executeUnifiedPrismaTenantTransaction(fakePrisma, { tenantId: 'bad-id' }, async () => 'nope'),
    ).rejects.toThrow(/Invalid UUID provided for tenantId/);
    expect(txCallCount).toBe(1);
    await executeUnifiedPrismaTenantTransaction(
      fakePrisma,
      { tenantId: TENANT_ID, companyId: COMPANY_ID, branchId: COMPANY_ID, actorId: ACTOR_ID },
      async () => true,
    );
    expect(calls[1]?.sql).toContain("set_config('app.current_branch_id', ?, true)");
    expect(calls[1]?.values).toEqual([TENANT_ID, 'branch', COMPANY_ID, COMPANY_ID, ACTOR_ID]);
    expect(txCallCount).toBe(2);
  });

  it('validates explicit hosted Supabase project references and blocks local test suites from consuming hosted URLs (Phase 03A Sections 11 & 12)', () => {
    const devRef = 'abcdefghijklmnopqrst';
    const unrelatedRef = 'pkfvrkrfwrmtxeeaxzsg';

    expect(extractSupabaseProjectRef(`https://${devRef}.supabase.co`)).toBe(devRef);
    expect(
      extractSupabaseProjectRef(
        `postgresql://erp_app_runtime.${devRef}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
      ),
    ).toBe(devRef);
    expect(
      extractSupabaseProjectRef(
        `postgresql://erp_migrator:pw@db.${devRef}.supabase.co:5432/postgres`,
      ),
    ).toBe(devRef);

    expect(() => {
      assertApprovedHostedProjectTarget({
        expectedProjectRef: devRef,
        supabaseUrl: `https://${devRef}.supabase.co`,
        databaseUrl: `postgresql://erp_app_runtime.${devRef}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`,
        directDatabaseUrl: `postgresql://erp_migrator.${devRef}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`,
        prohibitedProjectRefs: [unrelatedRef],
      });
    }).not.toThrow();

    expect(() => {
      assertApprovedHostedProjectTarget({
        expectedProjectRef: unrelatedRef,
        supabaseUrl: `https://${unrelatedRef}.supabase.co`,
        prohibitedProjectRefs: [unrelatedRef],
      });
    }).toThrow(/prohibited unrelated Supabase project reference/);

    expect(() => {
      assertApprovedHostedProjectTarget({
        expectedProjectRef: devRef,
        supabaseUrl: `https://${devRef}.supabase.co`,
        databaseUrl: `postgresql://erp_app_runtime.${unrelatedRef}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
      });
    }).toThrow(/DATABASE_URL project ref mismatch/);

    expect(() => {
      assertLocalTestEnvironmentIsolated({
        DATABASE_URL: `postgresql://erp_app_runtime.${devRef}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
      });
    }).toThrow(/non-local host/);

    expect(() => {
      assertLocalTestEnvironmentIsolated({
        DATABASE_URL: 'postgresql://erp_app_runtime:pw@127.0.0.1:15432/travel_erp_dev',
      });
    }).not.toThrow();
  });
});
