import { defineConfig } from 'vitest/config';

// Opt-in only. Do not inherit credentials from the installed console's .env files.
export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: ['apps/web/super-admin/tests/local-identity.rehearsal.ts'],
    testTimeout: 60_000,
    silent: true,
  },
});
