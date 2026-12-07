import { describe, expect, it } from 'vitest';
import { assertDisposableTestEnvironment } from './disposable-postgres';

describe('Disposable integration database safety', () => {
  it.each([
    ['Supabase', 'postgresql://example.invalid:5432/postgres'],
    ['staging or production', 'postgresql://db.staging.invalid:5432/erp'],
    ['shared development', 'postgresql://postgres:5432/travel_erp_dev'],
    ['unrelated localhost', 'postgresql://localhost:5432/unrelated'],
    ['local lookalike', 'postgresql://localhost:15433/travel_erp_test'],
  ])('rejects an externally supplied URL for %s before connecting', (_label, value) => {
    expect(() => {
      assertDisposableTestEnvironment({ TEST_DATABASE_URL: value });
    }).toThrow(/Unset TEST_DATABASE_URL/);
  });

  it.each([
    'DATABASE_URL',
    'DIRECT_DATABASE_URL',
    'SHADOW_DATABASE_URL',
    'BACKUP_DATABASE_URL',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'TESTCONTAINERS_HOST_OVERRIDE',
    'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE',
    'DOTENV_CONFIG_PATH',
  ])('rejects a destination override from %s', (name) => {
    expect(() => {
      assertDisposableTestEnvironment({ [name]: 'override' });
    }).toThrow(name);
  });

  it('accepts the default disposable test environment', () => {
    expect(() => {
      assertDisposableTestEnvironment({});
    }).not.toThrow();
  });
});
