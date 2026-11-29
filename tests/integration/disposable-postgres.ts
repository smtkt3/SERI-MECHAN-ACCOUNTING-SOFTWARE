import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

export function assertDisposableTestEnvironment(env: NodeJS.ProcessEnv): void {
  const destinationOverrides = [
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
        `Unset ${name}. Integration tests use fresh local PostgreSQL containers only.`,
      );
    }
  }
}

export async function startDisposablePostgres(
  database: string,
): Promise<StartedPostgreSqlContainer> {
  assertDisposableTestEnvironment(process.env);
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase(database)
    .withUsername('postgres')
    .withPassword('local_test_admin_only')
    .start();
  const url = new URL(container.getConnectionUri());
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    await container.stop();
    throw new Error('The disposable PostgreSQL connection did not resolve to a local container.');
  }
  return container;
}
