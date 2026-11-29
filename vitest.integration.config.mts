import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['tests/integration/disposable-postgres.setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
