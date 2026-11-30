import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';

process.env.ERP_BROWSER_CONTROL_KEY ??= randomBytes(32).toString('hex');
const httpsPort = process.env.ERP_BROWSER_HTTPS_PORT;
const pin = process.env.ERP_BROWSER_HTTPS_PIN;
const origin = httpsPort
  ? 'https://127.0.0.1:' + httpsPort
  : 'http://127.0.0.1:' + (process.env.ERP_DEMO_PORT ?? '3417');
if (httpsPort && !pin)
  throw new Error('Provide the isolated certificate public-key pin for Chromium.');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  reporter: 'list',
  use: {
    baseURL: origin,
    browserName: 'chromium',
    viewport: { width: 1440, height: 960 },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    launchOptions:
      httpsPort && pin ? { args: ['--ignore-certificate-errors-spki-list=' + pin] } : undefined,
  },
  webServer: {
    command: 'node ../../tests/browser/local-workspace.mjs',
    url: origin + '/sign-in',
    timeout: 120_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
