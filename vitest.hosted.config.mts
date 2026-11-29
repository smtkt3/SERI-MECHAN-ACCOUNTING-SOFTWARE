import { defineConfig } from 'vitest/config';

/**
 * Isolated Vitest configuration for controlled hosted development smoke tests ONLY.
 * NEVER executed by default `pnpm test` or `pnpm test:integration` commands.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/hosted/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
});
