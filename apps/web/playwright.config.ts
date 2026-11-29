import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';

process.env.ERP_BROWSER_CONTROL_KEY ??= randomBytes(32).toString('hex');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:3417',
    browserName: 'chromium',
    viewport: { width: 1440, height: 960 },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: 'node ../../tests/browser/local-workspace.mjs',
    url: 'http://127.0.0.1:3417/sign-in',
    timeout: 120_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
