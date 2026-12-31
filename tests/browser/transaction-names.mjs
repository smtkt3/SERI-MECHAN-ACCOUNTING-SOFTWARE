// Local synthetic profiles only. No save or post calls. For posting use ../integration/receipt-multi-source-settlement.sql (check_customer_centre and check_supplier_centre).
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

    const edition = bd ? 'BD' : 'MY';
    const range = process.env.NAMES_RANGE ?? 'from=2026-12-01&to=2026-12-31';
    assert.match(range, /^from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
    const open = async (route) => {
      process.stdout.write(edition + ' checking ' + route.split('?')[0] + '\n');
      await p.goto(origin + root + route, { waitUntil: 'domcontentloaded' });
      await p.locator('main').first().waitFor();
    };
    const main = p.locator('main').first();
    const badge = main.locator('[data-tone]');
    const check = async (label) => {
      await expect(main.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 45000 });
    };
    const width = async () =>
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'page overflow',
      );
    await open('/posted?' + range);
    await expect(main.locator('tbody [data-tone]').first()).toBeVisible({ timeout: 60000 });
    await expect(main).not.toContainText(
      /receipt[ _]voucher|receipt_adjustment|journal_workflow|party_credit/i,
    );
    await width();
    if (!bd) {
      for (const label of [
        'Receive Voucher',
        'Ticket Sale',
        'Ancillary Sale',
        'Ticket Reissue',
        'Advance Received',
        'Credit Returned',
      ]) {
        await check(label);
      }
      const row = main.locator('tr').filter({ hasText: 'Receive Voucher' }).first();
      await row.getByRole('link').first().click();
      await check('Transaction passport');
      await expect(badge.filter({ hasText: 'Receive Voucher' }).first()).toBeVisible();
      await main.getByText('Original journal description', { exact: true }).click();
      await expect(
        main.locator('details[open]').filter({ hasText: 'Original journal description' }),
      ).toContainText('Receipt voucher');
      await main.getByText('Open source document', { exact: true }).click();
      await expect(main.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 45000 });
      await check('Receive Voucher');
    }
    process.stdout.write(edition + ' posted register, types and journal navigation passed\n');
    const account = process.env[edition + '_LEDGER_ACCOUNT'];
    if (account) {
      assert.match(account, /^[a-f0-9-]{36}$/);
      for (const path of ['/ledger', '/general-statement']) {
        await open(path + '?' + range + '&accountId=' + account);
        await expect(main.locator('tbody [data-tone]').first()).toBeVisible({ timeout: 45000 });
        await expect(main).not.toContainText(
          /receipt[ _]voucher|receipt_adjustment|journal_workflow|party_credit/i,
        );
        await width();
        process.stdout.write(edition + path + ' passed\n');
      }
    }
    for (const path of ['/cash-book', '/receipts-and-payments']) {
      await open(path + '?' + range);
      await check(
        path === '/cash-book' ? 'Cash and bank activity' : 'Posted receipts and payments',
      );
      if (!bd) await check('Receive Voucher');
      await expect(main).not.toContainText(
        /receipt[ _]voucher|receipt_adjustment|journal_workflow|party_credit/i,
      );
      await width();
      process.stdout.write(edition + path + ' passed\n');
    }
    await open('/ticketing/documents');
    await expect(main.locator('option[value="receipt"]').first()).toHaveText('Receive Voucher', {
      timeout: 45000,
    });
    await expect(main.locator('option[value="sale"]').first()).toHaveText('Ticket Sale');
    await width();
    assert.deepEqual(failures, []);
    process.stdout.write(edition + ' document filters passed\n');
    await p.close();
  }
} finally {
  await browser.close();
}
