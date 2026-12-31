// Local synthetic profiles only. No save or post calls. For posting use ../integration/supplier-centre.sql.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.SUPPLIER_EDITION && process.env.SUPPLIER_EDITION !== (bd ? 'BD' : 'MY'))
      continue;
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
    const centre = p.locator('.supplier-centre');
    const failuresHttp = [];
    p.on('response', (r) => {
      const url = new URL(r.url());
      if (url.pathname.includes('/api/erp/') && r.status() >= 400)
        failuresHttp.push(r.status() + ' ' + url.pathname.replace(/[a-f0-9-]{36}/g, 'id'));
    });
    const checkWidth = async () =>
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Supplier layout overflow',
      );
    const tab = async (name) =>
      centre
        .getByRole('navigation', { name: 'Supplier sections' })
        .getByRole('button', { name, exact: true })
        .click();
    const btn = (name) => centre.getByRole('button', { name, exact: true });
    const snapshot = async (suffix) => {
      if (process.env.PAY_QA)
        await p.screenshot({
          path: process.env.PAY_QA + '/' + (bd ? 'BD' : 'MY') + '-supplier' + suffix + '.png',
        });
    };
    p.setDefaultTimeout(40000);
    try {
      await p.goto(origin + root + '/master-entry/supplier');
      await p.getByRole('heading', { name: 'Supplier Management', exact: true }).waitFor();
      await p
        .getByText(/Company payables/)
        .first()
        .waitFor();
      const open = p.locator('a[aria-label^="Open "][href*="supplier="]');
      await open.first().waitFor();
      await checkWidth();
      await open.first().click();
      await centre.getByText('Supplier performance', { exact: true }).waitFor();
      await checkWidth();
      await snapshot('');
      const profile = p.url();
      await tab('Sources');
      await btn('Add source').click();
      await centre.getByText('Payable account', { exact: true }).first().waitFor();
      await expect(centre.getByLabel('Payable account', { exact: true }).first()).not.toHaveValue(
        /Loading/,
      );
      await snapshot('-source');
      await p.goto(profile);
      await centre.getByText('Supplier performance', { exact: true }).waitFor();
      for (const name of [
        'Purchases',
        'Payments',
        'Credits & Deposits',
        'Refunds',
        'Activity History',
        'Outstanding',
      ]) {
        await tab(name);
        await checkWidth();
      }
      const plan = centre.getByRole('checkbox', { name: /Select / });
      if (await plan.count()) {
        await plan.first().check();
        const href = await centre
          .getByRole('link', { name: 'Review payment' })
          .getAttribute('href');
        assert.ok(href.includes('&bill='));
        await p.goto(origin + href);
        await expect(p.getByRole('button', { name: 'Pay selected', exact: true })).toBeEnabled({
          timeout: 20000,
        });
        await p.getByRole('button', { name: 'Pay selected', exact: true }).click();
        await snapshot('-plan');
        await p.goto(profile);
        await centre.getByText('Supplier performance', { exact: true }).waitFor();
      }
      await tab('Reconciliation');
      await centre.locator('input[type=file]').setInputFiles({
        name: 'test.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'Type,Reference,Amount,Currency\nTicket,0000000000000,19.75,' +
            (bd ? 'BDT' : 'MYR') +
            '\n',
        ),
      });
      await btn('Compare statement').click();
      await centre.getByText('Missing in books', { exact: true }).first().waitFor();
      await snapshot('-comparison');
      if (process.env.SUPPLIER_XLSX) {
        await centre.locator('input[type=file]').setInputFiles(process.env.SUPPLIER_XLSX);
        await btn('Compare statement').click();
        await centre.getByText('EXCELQA000001', { exact: true }).first().waitFor();
      }
      await btn('Raise dispute').first().click();
      await expect(centre.getByLabel('Follow-up details')).toHaveValue(/Missing in books/);
      await expect(btn('Save follow-up')).toBeEnabled();
      await expect(btn('Save follow-up')).toHaveAttribute('type', 'submit');
      await tab('Statement');
      await expect(btn('Excel')).toBeEnabled({ timeout: 22000 });
      const download = p.waitForEvent('download');
      await btn('Excel').click();
      assert.equal((await download).suggestedFilename(), 'supplier-statement.xml');
      await expect(btn('Print / Save PDF')).toBeEnabled();
      await snapshot('-statement');
      await tab('Overview');
      await p.setViewportSize({ width: 390, height: 844 });
      await checkWidth();
      await snapshot('-mobile');
      assert.deepEqual(failures, []);
      assert.deepEqual(failuresHttp, []);
      process.stdout.write((bd ? 'BD' : 'MY') + ' supplier screens verified\n');
    } catch (e) {
      process.stdout.write(JSON.stringify(failuresHttp) + '\n');
      await snapshot('-error');
      throw e;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
