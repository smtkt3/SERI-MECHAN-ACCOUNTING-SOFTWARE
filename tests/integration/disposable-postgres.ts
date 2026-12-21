import { performance } from 'node:perf_hooks';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { Wait } from 'testcontainers';

export function assertDisposableTestEnvironment(env: NodeJS.ProcessEnv): void {
  const destinationOverrides = [
    'DATABASE_URL',
    'DIRECT_DATABASE_URL',
    'SHADOW_DATABASE_URL',
    'BACKUP_DATABASE_URL',
    'TEST_DATABASE_URL',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'TESTCONTAINERS_HOST_OVERRIDE',
    'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE',
    'DOTENV_CONFIG_PATH',
  ];
  for (const name of destinationOverrides) {
    if (env[name]?.trim()) {
      throw new Error(
        'Unset ' + name + '. Integration tests use fresh local PostgreSQL containers only.',
      );
    }
  }
}

export function describeDisposablePrismaFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'Unexpected Prisma child process failure';
  const child = error as Error & {
    code?: unknown;
    signal?: unknown;
    stdout?: unknown;
    stderr?: unknown;
  };
  // Vitest renders nested causes as well as their wrapper, so redact both in place.
  for (const key of ['message', 'stack', 'stdout', 'stderr'] as const) {
    const value = child[key];
    if (typeof value === 'string') {
      child[key] = value.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted database URL]');
    }
  }
  return [child.code, child.signal, child.stdout, child.stderr]
    .filter((value) => typeof value === 'string' || typeof value === 'number')
    .join(' ')
    .slice(-5000);
}

interface DatabaseIdentity {
  database: string;
  role: string;
  cluster: string;
}

const identitySql =
  "SELECT json_build_object('database',current_database(),'role',current_user,'cluster',(SELECT system_identifier::text FROM pg_control_system())) AS identity";

function safeCode(error: unknown): string {
  if (error instanceof Error) {
    if ('code' in error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) {
      return error.code;
    }
    if (/timeout/i.test(error.message)) return 'CONNECT_TIMEOUT';
    if (/terminated unexpectedly/i.test(error.message)) return 'CONNECTION_TERMINATED';
    return error.name;
  }
  return 'UNKNOWN_FAILURE';
}

async function observeConnection(
  url: URL,
  expected: DatabaseIdentity,
  transport: string,
  containerId: string,
): Promise<void> {
  const started = performance.now();
  const client = new Client({
    connectionString: url.href,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
  });
  const evidence = { event: 'disposable-postgres-probe', transport, containerId, port: url.port };
  try {
    await client.connect();
    const result = await client.query<{ identity: DatabaseIdentity }>(identitySql);
    const found = result.rows[0]?.identity;
    if (
      found?.database !== expected.database ||
      found.role !== expected.role ||
      found.cluster !== expected.cluster
    ) {
      throw new Error('PostgreSQL relay identity differs from the owned container');
    }
    process.stdout.write(
      JSON.stringify({
        ...evidence,
        database: found.database,
        role: found.role,
        result: 'verified',
        elapsedMs: Math.round(performance.now() - started),
      }) + '\n',
    );
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        ...evidence,
        result: 'failed',
        code: safeCode(error),
        elapsedMs: Math.round(performance.now() - started),
      }) + '\n',
    );
    throw error;
  } finally {
    await client.end();
  }
}

export async function startDisposablePostgres(
  database: string,
  testPassword = 'local_test_admin_only',
): Promise<StartedPostgreSqlContainer> {
  assertDisposableTestEnvironment(process.env);
  const useOwnedRelay =
    process.platform === 'win32' && process.env.ERP_TEST_POSTGRES_TRANSPORT !== 'published';
  const definition = new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase(database)
    .withHealthCheck({
      test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', database],
      interval: 10000,
      timeout: 3000,
      retries: 10,
    })
    .withUsername('postgres')
    .withPassword(testPassword);
  // The next probe verifies a real routed PG connection after the container-native health check.
  if (useOwnedRelay) definition.withWaitStrategy(Wait.forHealthCheck());
  const started = performance.now();
  const container = await definition.start();
  const url = new URL(container.getConnectionUri());
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    await container.stop();
    throw new Error('The disposable PostgreSQL connection did not resolve to a local container.');
  }
  const containerId = container.getId();
  process.stdout.write(
    JSON.stringify({
      event: 'disposable-postgres-started',
      containerId,
      database,
      mappedPort: url.port,
      elapsedMs: Math.round(performance.now() - started),
    }) + '\n',
  );
  if (!useOwnedRelay) return container;

  try {
    const probe = await container.exec([
      'psql',
      '-XAtq',
      '-U',
      'postgres',
      '-d',
      database,
      '-c',
      identitySql,
    ]);
    if (probe.exitCode !== 0) throw new Error('Owned PostgreSQL identity query failed');
    const expected = JSON.parse(probe.output.trim()) as DatabaseIdentity;
    if (
      expected.database !== database ||
      expected.role !== 'postgres' ||
      !/^\d+$/.test(expected.cluster)
    ) {
      throw new Error('Unexpected PostgreSQL fixture identity');
    }
    const { startOwnedPostgresRelay } = await import('./owned-postgres-transport.mjs');
    const relay = await startOwnedPostgresRelay(containerId);
    const stopContainer = container.stop.bind(container);
    container.stop = async (options) => {
      let stopped: Awaited<ReturnType<typeof stopContainer>>;
      try {
        await relay.close();
      } finally {
        stopped = await stopContainer(options);
        process.stdout.write(
          JSON.stringify({ event: 'disposable-postgres-stopped', containerId, database }) + '\n',
        );
      }
      return stopped;
    };
    const relayed = new URL(url);
    relayed.hostname = '127.0.0.1';
    relayed.port = String(relay.port);
    if (process.env.ERP_TEST_POSTGRES_TRANSPORT_EVIDENCE === '1') {
      // The independent direct probe is diagnostic. The actual fixture still requires a verified relay.
      await observeConnection(url, expected, 'windows-published-port', containerId).catch(
        () => undefined,
      );
    }
    await observeConnection(relayed, expected, 'owned-exec-relay', containerId);
    container.getConnectionUri = () => relayed.href;
    return container;
  } catch (error) {
    try {
      await container.stop();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Disposable PostgreSQL setup and cleanup failed',
        { cause: cleanupError },
      );
    }
    throw error;
  }
}
