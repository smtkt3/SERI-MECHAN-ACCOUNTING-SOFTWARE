import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
const staged = process.env.SM_SCALE_DIST;
if (staged && /^[\\/]{2}/.test(staged)) throw Error('Use local builds only');
export default defineConfig({
  resolve: {
    alias: staged ? { '@erp/api': resolve(staged, 'index.js').replaceAll('\\', '/') } : {},
  },
  test: {
    environment: 'node',
    include: ['tests/performance/admin-load.test.ts'],
    setupFiles: ['tests/integration/disposable-postgres.setup.ts'],
    testTimeout: 720000,
    hookTimeout: 120000,
    maxWorkers: 1,
  },
});
