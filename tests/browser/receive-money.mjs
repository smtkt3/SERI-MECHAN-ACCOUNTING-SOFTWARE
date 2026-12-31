// Local synthetic profiles only. No save or post calls. For posting use receive-money-rollback.sql.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
if (import.meta.main) {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const bd of [false, true]) {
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
      await checkReceive({ p, bd, origin, root, demo, failures });
      await p.close();
    }
  } finally {
    await browser.close();
  }
}

export async function checkReceive({ p, bd, origin, root, demo, failures }) {
  const type = p.getByRole('combobox', { name: 'Receive type', exact: true });
  const check = async () => {
    await p.evaluate(() => document.fonts.ready);
    await expect(p.locator('h1:visible')).toHaveCount(1);
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Page wider than viewport',
    );
  };
  await p.goto(origin + root + '/ticketing/new-receipt', { waitUntil: 'domcontentloaded' });
  await type.waitFor();
  await expect(type.locator('option')).toHaveText([
    'Receive Payment',
    'Receive Advance',
    'General Receipt',
  ]);
  await expect(
    p
      .getByRole('navigation', { name: 'Accounting navigation' })
      .locator('a')
      .filter({ hasText: /^Receive Voucher$/ }),
  ).toHaveCount(1);
  const nav = p.getByRole('navigation', { name: 'Accounting navigation' });
  await expect(nav.getByRole('link', { name: 'Receive Register', exact: true })).toHaveCount(1);
  const changing = async (select, key) => {
    await select.selectOption(key);
    await expect(select).toHaveValue(key, { timeout: 30000 });
    await p.locator('.money-workspace[aria-busy=false] .money-body .panel').first().waitFor();
    await check();
  };
  for (const key of ['agent', 'direct', 'collection']) {
    await changing(p.getByRole('combobox', { name: 'Payer', exact: true }), key);
    await expect(p.getByLabel('Find a receipt', { exact: true })).toHaveCount(
      key === 'collection' ? 1 : 0,
    );
  }
  await changing(type, 'advance');
  await changing(type, 'general');
  for (const key of ['commission', 'loan', 'capital', 'income', 'general']) {
    await changing(p.getByRole('combobox', { name: 'Receipt purpose', exact: true }), key);
    await expect(type).toHaveValue('general');
  }
  await p.locator('.money-workspace').getByRole('link', { name: 'Receive Register' }).click();
  const finder = p.locator('.money-search');
  await finder.locator('summary').click();
  await finder.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(finder.getByRole('status')).toContainText('found', { timeout: 30000 });
  await expect(finder.getByRole('alert')).toHaveCount(0);
  for (const label of ['Ticket collections', 'General receipts', 'Advances', 'Cheques']) {
    const link = p.locator('.money-tabs').getByText(label);
    await link.click();
    await expect(link).toHaveAttribute('aria-current', 'page', { timeout: 30000 });
    await check();
  }
  for (const [url, section] of [
    ['/cheque-receive?receive=cheque', '.cheque-workspace'],
    ['/ticketing/refund?receive=supplier', '.panel'],
  ]) {
    await p.goto(origin + root + url, { waitUntil: 'domcontentloaded' });
    await p.locator(section).first().waitFor();
    await expect(type).toHaveCount(0);
    await check();
  }
  await p.goto(origin + root + '/receive-vouchers/new', { waitUntil: 'domcontentloaded' });
  await demo.waitFor({ state: 'attached' });
  const action = (name) => p.getByRole('button', { name, exact: true });
  const pick = async (selector, code) => {
    const field = p.locator(selector);
    await field.click();
    await field.fill(code);
    await p.getByRole('option').filter({ hasText: code }).first().click();
  };
  await pick('[data-validation-field=funding]', '1011');
  await action('Split cash and bank').click();
  await pick('.money-part [role=combobox]', '1111');
  await p.getByLabel('Split amount 2').fill('54.88');
  await p.locator('input[name=party]').fill('Synthetic payer');
  await pick('[data-validation-field=lineAccount]', '4111');
  const amount = p.locator('input[name=amount]');
  await amount.fill('100.00');
  await expect(p.locator('.money-splits strong')).toContainText('45.12');
  await action('Save account template').click();
  await action('Add line').click();
  await action('Duplicate line 1').click();
  await expect(p.locator('.money-splits strong')).toContainText('145.12');
  await action('Remove line 2').click();
  await action('Edit line 1').click();
  await amount.fill('101.00');
  await action('Update line').click();
  await expect(p.locator('.money-splits strong')).toContainText('46.12');
  for (const width of [1440, 1024, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 844 });
    await check();
    const button = action('Save & Post');
    await expect(button).toBeVisible();
    assert.ok(
      await button.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().right <= innerWidth + 1,
      ),
    );
  }
  assert.deepEqual(failures, []);
  process.stdout.write(
    (bd ? 'BD' : 'MY') +
      ' Receive Voucher navigation, history, splits, lines and five viewports passed\n',
  );
}
