// Local synthetic sessions only. Only preview the confirmation dialog. PostgreSQL tests exercise writes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.NAMES_EDITION && process.env.NAMES_EDITION !== (bd ? 'BD' : 'MY')) continue;
    const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
    const secret = bd ? process.env.BD_PREVIEW_PASSWORD : password;
    assert.ok(secret, 'The local Bangladesh preview must be configured');
    const p = await browser.newPage({
      ignoreHTTPSErrors: !bd,
      viewport: { width: 1366, height: 800 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const failures = [];
    p.on('pageerror', (e) => failures.push(e.name));
    await p.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    p.setDefaultTimeout(35000);
    await p.goto(origin + '/sign-in');
    await expect(p.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({
      timeout: 35000,
    });
    await p.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await p.getByLabel('Password', { exact: true }).fill(secret);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { timeout: 90000, waitUntil: 'commit' });
    const root = new URL(p.url()).pathname;
    assert.equal(
      root,
      bd
        ? '/workspace/019b4a00-0faa-7000-8000-000000004868/019b4a00-0faa-7000-8001-000000004868'
        : '/workspace/01937000-0000-7000-8000-000000000001/01937000-0000-7000-8001-000000000001',
    );
    const demo = p
      .locator('.topbar .env-pill')
      .filter({ hasText: bd ? /BD test company/ : /Local synthetic data/ });
    await demo.waitFor({ state: 'attached' });
    if (bd) {
      const records = p.getByRole('button', { name: 'Company records', exact: true });
      const walkthrough = p.getByRole('button', { name: 'UI walkthrough', exact: true });
      await records.or(walkthrough).waitFor();
      if (await records.isVisible()) await records.click();
      await walkthrough.waitFor();
    }

    try {
      await p.goto(origin + root + '/settings/approval-rules');
      const matrix = p.getByRole('table', { name: 'Posting authority' });
      await expect(matrix).toBeVisible({ timeout: 65000 });
      await expect(matrix.locator('tbody tr')).toHaveCount(7);
      const summary = p.locator('.owner-summary');
      await expect(summary).toContainText(bd ? 'Bangladesh Administrator' : 'Demo administrator');
      await expect(summary).toContainText('You');
      const owner = matrix.getByLabel('Payments & expenses · Owner', { exact: true });
      const staff = matrix.getByLabel('Payments & expenses · Staff', { exact: true });
      await expect(owner).toBeEnabled();
      await owner.selectOption('limit');
      await expect(p.getByRole('button', { name: 'Review changes', exact: true })).toBeDisabled();
      await matrix.getByLabel('Payments & expenses · Owner limit').fill('250.00');
      await staff.selectOption('review');
      await p.getByRole('button', { name: 'Review changes', exact: true }).click();
      await expect(p.locator('.owner-confirm')).toBeVisible();
      await expect(p.locator('.owner-changes')).toContainText(
        'Payments & expenses · Owner · Up to ' + (bd ? 'BDT' : 'MYR') + ' 250.00',
      );
      await p.locator('.owner-confirm').getByText('Back', { exact: true }).click();
      await p.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(owner).toHaveValue('direct');
      await summary.scrollIntoViewIfNeeded();
      const label = bd ? 'BD' : 'MY';
      if (process.env.PAY_QA)
        await p.screenshot({ path: process.env.PAY_QA + '/' + label + '-controls.png' });
      await p.goto(origin + root + '/user-access/register');
      await expect(summary).toContainText('You', { timeout: 60000 });
      await expect(p.getByRole('button', { name: 'Create invitation' })).toBeVisible();
      await expect(p.locator('[data-validation-field=roleId]').first()).toBeVisible();
      assert.deepEqual(failures, []);
      process.stdout.write(
        label +
          ' owner, seven workflow rows, limits, preview, discard, staff seats and invitations verified\n',
      );
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
