import type { AppEnvironment } from '@erp/config';
import { Pool, type PoolConfig } from 'pg';

export type PostgresConnectionMode =
  | 'supabase_transaction_pooler'
  | 'supabase_session_pooler'
  | 'supabase_direct'
  | 'standard_postgres';

export interface PostgresTimeoutPolicy {
  readonly connectTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly queryTimeoutMs: number;
  readonly idleTimeoutMs: number;
}

/**
 * Standard timeout budgets separated by workload role (MED-02).
 * Interactive API requests stay strictly bounded; long-running reports and bulk
 * imports execute asynchronously in apps/worker with dedicated budgets.
 */
export const DATABASE_TIMEOUT_POLICIES: Readonly<
  Record<'api' | 'readiness' | 'worker' | 'reporting', PostgresTimeoutPolicy>
> = {
  api: {
    connectTimeoutMs: 5_000,
    statementTimeoutMs: 15_000,
    queryTimeoutMs: 20_000,
    idleTimeoutMs: 30_000,
  },
  readiness: {
    connectTimeoutMs: 3_000,
    statementTimeoutMs: 3_000,
    queryTimeoutMs: 3_000,
    idleTimeoutMs: 10_000,
  },
  worker: {
    connectTimeoutMs: 10_000,
    statementTimeoutMs: 120_000,
    queryTimeoutMs: 130_000,
    idleTimeoutMs: 30_000,
  },
  reporting: {
    connectTimeoutMs: 10_000,
    statementTimeoutMs: 300_000,
    queryTimeoutMs: 310_000,
    idleTimeoutMs: 30_000,
  },
};

export const DEFAULT_LOCAL_POSTGRES_HOSTS: readonly string[] = [
  'localhost',
  '127.0.0.1',
  '::1',
  'postgres',
  'postgres-test',
];

export interface PostgresConnectionInspection {
  readonly mode: PostgresConnectionMode;
  readonly host: string;
  readonly port: number;
  readonly isLocal: boolean;
  readonly tlsRequired: boolean;
  readonly preparedStatementsSupported: boolean;
  readonly pgbouncerFlagPresent: boolean;
}

export function inspectPostgresConnectionUrl(
  connectionString: string,
  additionalLocalHosts: readonly string[] = [],
): PostgresConnectionInspection {
  const parsed = new URL(connectionString);
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 5432;
  const isSupabasePooler = host.endsWith('.pooler.supabase.com');
  const isSupabaseDirect = host.endsWith('.supabase.co') && !isSupabasePooler;

  const localHosts = new Set([
    ...DEFAULT_LOCAL_POSTGRES_HOSTS,
    ...additionalLocalHosts.map((item) => item.toLowerCase()),
  ]);
  const isLocal = localHosts.has(host);
  const pgbouncerFlagPresent = parsed.searchParams.get('pgbouncer') === 'true';

  let mode: PostgresConnectionMode = 'standard_postgres';
  let preparedStatementsSupported = true;

  if (isSupabasePooler && port === 6543) {
    mode = 'supabase_transaction_pooler';
    preparedStatementsSupported = false;
  } else if (isSupabasePooler) {
    mode = 'supabase_session_pooler';
    preparedStatementsSupported = true;
  } else if (isSupabaseDirect) {
    mode = 'supabase_direct';
    preparedStatementsSupported = true;
  }

  return {
    mode,
    host,
    port,
    isLocal,
    tlsRequired: !isLocal,
    preparedStatementsSupported,
    pgbouncerFlagPresent,
  };
}

export function assertSafeMigrationConnectionUrl(connectionString: string): void {
  const inspection = inspectPostgresConnectionUrl(connectionString);
  if (inspection.mode === 'supabase_transaction_pooler') {
    throw new Error(
      'DIRECT_DATABASE_URL must not target the Supabase Supavisor Transaction Pooler (port 6543). Use the Direct Connection or Session Pooler (port 5432) for Prisma Migrate.',
    );
  }
  if (!inspection.isLocal && /sslmode=(disable|no-verify)/i.test(connectionString)) {
    throw new Error(
      'DIRECT_DATABASE_URL must not disable TLS certificate verification for non-local databases.',
    );
  }
}

/**
 * Environment safety guard preventing local test fixtures, development seeds, or
 * destructive reset operations from ever targeting a remote database or staging/production
 * environment (Phase 02 Sections 22 & 24).
 */
export function assertSafeLocalDatabaseUrl(
  connectionString: string,
  environment: string,
  operationName: string,
): void {
  if (environment === 'production' || environment === 'staging') {
    throw new Error(
      `Refusing to execute "${operationName}" in "${environment}" environment. Allowed only in development or test.`,
    );
  }

  const inspection = inspectPostgresConnectionUrl(connectionString);
  if (!inspection.isLocal) {
    throw new Error(
      `Refusing to execute "${operationName}" against non-local database host "${inspection.host}". Local disposable PostgreSQL only.`,
    );
  }
}

export interface CreatePoolOptions {
  readonly connectionString: string;
  readonly environment: AppEnvironment;
  readonly maxConnections: number;
  readonly connectTimeoutMs: number;
  readonly statementTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly applicationName: string;
  readonly additionalLocalHosts?: readonly string[];
  readonly onPoolError?: (error: Error) => void;
}

/**
 * Creates a bounded PostgreSQL runtime pool with:
 * - Strict TLS certificate verification for ALL non-local hosts (ADR-013).
 * - Explicit connect, statement, query, and idle timeouts (MED-02).
 * - Mandatory `pool.on('error')` handler preventing uncaught EventEmitter crashes
 *   when Supavisor or network infrastructure closes an idle socket (HIGH-03).
 */
export function createManagedPgPool(options: CreatePoolOptions): Pool {
  const inspection = inspectPostgresConnectionUrl(
    options.connectionString,
    options.additionalLocalHosts,
  );

  if (!inspection.isLocal && /sslmode=(disable|no-verify)/i.test(options.connectionString)) {
    throw new Error(
      'Refusing to create PostgreSQL pool with disabled TLS certificate verification for a non-local database.',
    );
  }

  const statementTimeoutMs =
    options.statementTimeoutMs ?? DATABASE_TIMEOUT_POLICIES.api.statementTimeoutMs;
  const queryTimeoutMs = options.queryTimeoutMs ?? DATABASE_TIMEOUT_POLICIES.api.queryTimeoutMs;
  const idleTimeoutMs = options.idleTimeoutMs ?? DATABASE_TIMEOUT_POLICIES.api.idleTimeoutMs;

  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.maxConnections,
    connectionTimeoutMillis: options.connectTimeoutMs,
    statement_timeout: statementTimeoutMs,
    query_timeout: queryTimeoutMs,
    idleTimeoutMillis: idleTimeoutMs,
    application_name: options.applicationName,
    ...(inspection.tlsRequired
      ? {
          ssl: {
            rejectUnauthorized: true,
          },
        }
      : {}),
  };

  const pool = new Pool(config);

  // Always attach an error listener so idle-client disconnects never crash the Node process.
  pool.on('error', (error: Error) => {
    if (options.onPoolError) {
      options.onPoolError(error);
    }
  });

  return pool;
}
