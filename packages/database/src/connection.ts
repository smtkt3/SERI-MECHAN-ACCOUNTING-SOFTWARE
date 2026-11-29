import { readFileSync } from 'node:fs';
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

export interface HostedProjectTargetValidationInput {
  readonly expectedProjectRef: string;
  readonly supabaseUrl: string;
  readonly databaseUrl?: string;
  readonly directDatabaseUrl?: string;
  readonly prohibitedProjectRefs?: readonly string[];
}

const SUPABASE_PROJECT_REF_PATTERN = /^[a-z]{20}$/;

/**
 * Extracts a non-secret 20-char Supabase project reference from a Supabase URL or
 * PostgreSQL Direct/Supavisor connection string (Section 11 explicit target validation).
 */
export function extractSupabaseProjectRef(urlOrConnString: string): string | null {
  try {
    const parsed = new URL(urlOrConnString);
    const host = parsed.hostname.toLowerCase();

    if (host.endsWith('.supabase.co')) {
      const prefix = host.slice(0, -'.supabase.co'.length);
      const ref = prefix.startsWith('db.') ? prefix.slice(3) : prefix;
      return SUPABASE_PROJECT_REF_PATTERN.test(ref) ? ref : null;
    }

    if (host.endsWith('.pooler.supabase.com')) {
      const decodedUser = decodeURIComponent(parsed.username);
      const dotIdx = decodedUser.lastIndexOf('.');
      if (dotIdx > 0) {
        const ref = decodedUser.slice(dotIdx + 1).toLowerCase();
        return SUPABASE_PROJECT_REF_PATTERN.test(ref) ? ref : null;
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Enforces explicit project-reference validation BEFORE any hosted development
 * migration, bootstrap, or smoke test connects to Supabase (Phase 03A Section 11).
 * Never infers the remote target from whichever connection string happens to be set.
 */
export function assertApprovedHostedProjectTarget(input: HostedProjectTargetValidationInput): void {
  const expected = input.expectedProjectRef.trim().toLowerCase();
  if (!SUPABASE_PROJECT_REF_PATTERN.test(expected)) {
    throw new Error(
      `Invalid expected Supabase project reference "${input.expectedProjectRef}". Must be a 20-character lowercase ref.`,
    );
  }

  const prohibited = new Set(
    (input.prohibitedProjectRefs ?? []).map((ref) => ref.trim().toLowerCase()),
  );
  if (prohibited.has(expected)) {
    throw new Error(
      `Refusing to target prohibited unrelated Supabase project reference "${expected}".`,
    );
  }

  const urlRef = extractSupabaseProjectRef(input.supabaseUrl);
  if (urlRef !== expected) {
    throw new Error(
      `SUPABASE_URL project ref mismatch: expected "${expected}", found "${urlRef ?? 'none'}".`,
    );
  }

  if (input.databaseUrl) {
    const dbRef = extractSupabaseProjectRef(input.databaseUrl);
    if (dbRef !== expected) {
      throw new Error(
        `DATABASE_URL project ref mismatch: expected "${expected}", found "${dbRef ?? 'none'}".`,
      );
    }
    if (/sslmode=(disable|no-verify)/i.test(input.databaseUrl)) {
      throw new Error('Hosted DATABASE_URL must never disable TLS verification.');
    }
  }

  if (input.directDatabaseUrl) {
    const directRef = extractSupabaseProjectRef(input.directDatabaseUrl);
    if (directRef !== expected) {
      throw new Error(
        `DIRECT_DATABASE_URL project ref mismatch: expected "${expected}", found "${directRef ?? 'none'}".`,
      );
    }
    assertSafeMigrationConnectionUrl(input.directDatabaseUrl);
  }
}

/**
 * Guard invoked by local test utilities to guarantee destructive local suites never
 * accidentally inherit or consume hosted remote database URLs from ambient env (Section 12).
 */
export function assertLocalTestEnvironmentIsolated(
  env: Record<string, string | undefined> = process.env,
): void {
  for (const key of ['DATABASE_URL', 'DIRECT_DATABASE_URL'] as const) {
    const val = env[key]?.trim();
    if (!val) {
      continue;
    }
    const inspection = inspectPostgresConnectionUrl(val);
    if (!inspection.isLocal) {
      throw new Error(
        `Ambient ${key} points to non-local host "${inspection.host}". Unset hosted credentials before running local test suites so local tests cannot touch hosted databases.`,
      );
    }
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
  readonly sslRootCertPath?: string;
  readonly additionalLocalHosts?: readonly string[];
  readonly onPoolError?: (error: Error) => void;
}

/**
 * Creates a bounded PostgreSQL runtime pool with:
 * - Strict TLS certificate verification for ALL non-local hosts (ADR-013, Section 13),
 *   optionally loading an official Supabase root CA bundle (`sslRootCertPath` / `sslrootcert`).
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

  let sslConfig: PoolConfig['ssl'] = undefined;
  if (inspection.tlsRequired) {
    const parsed = new URL(options.connectionString);
    const certPath = options.sslRootCertPath ?? parsed.searchParams.get('sslrootcert') ?? undefined;
    sslConfig = certPath
      ? {
          rejectUnauthorized: true,
          ca: readFileSync(certPath, 'utf8'),
        }
      : {
          rejectUnauthorized: true,
        };
  }

  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.maxConnections,
    connectionTimeoutMillis: options.connectTimeoutMs,
    statement_timeout: statementTimeoutMs,
    query_timeout: queryTimeoutMs,
    idleTimeoutMillis: idleTimeoutMs,
    application_name: options.applicationName,
    ...(sslConfig ? { ssl: sslConfig } : {}),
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
