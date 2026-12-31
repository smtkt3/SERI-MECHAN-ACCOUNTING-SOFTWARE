// Local synthetic profiles only. No save or post calls. For posting use pay-money-rollback.sql and pay-money-supplier.sql.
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
      await checkPay({ p, bd, origin, root, demo, failures });
      await p.close();
    }
  } finally {
    await browser.close();
  }
}

export async function checkPay({ p, bd, origin, root, demo, failures }) {
  const type = p.locator('.money-types select');
  const check = async () => {
    await p.evaluate(() => document.fonts.ready);
    await expect(p.locator('h1:visible')).toHaveCount(1);
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Page wider than viewport',
    );
  };

  const action = (name) => p.getByRole('button', { name, exact: true });
  const pick = async (selector, code) => {
    const field = p.locator(selector);
    await field.click();
    await field.fill(code);
    await p.getByRole('option').filter({ hasText: code }).first().click();
  };
  const country = bd ? 'BD' : 'MY';
  const shot = async (name) => {
    if (process.env.PAY_QA)
      await p.screenshot({ path: process.env.PAY_QA + '/' + country + '-' + name + '.png' });
  };
  const view = async (width) => {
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
  };
  try {
    await p.goto(origin + root + '/payment-vouchers/new', { waitUntil: 'domcontentloaded' });
    await type.waitFor();
    await demo.waitFor({ state: 'attached' });
    await expect(
      p
        .getByRole('navigation', { name: 'Accounting navigation' })
        .locator('a')
        .filter({ hasText: /^Payment Voucher$/ }),
    ).toHaveCount(1);
    process.stdout.write(
      country + ' types ' + (await type.locator('option').allTextContents()).join(', ') + '\n',
    );
    await expect(type.locator('option')).toHaveText([
      'General payment',
      'Supplier payment',
      'Cheque payment',
      'Customer credit return',
      'Agent credit return',
    ]);
    await expect(
      p
        .getByRole('navigation', { name: 'Accounting navigation' })
        .getByRole('link', { name: 'Payment Register', exact: true }),
    ).toHaveCount(1);
    await p.getByRole('link', { name: 'Quick Expense', exact: true }).click();
    await expect(
      p.locator('.exp-layout select').filter({ has: p.locator('option[value=once]') }),
    ).toHaveValue('once', { timeout: 30000 });
    await check();
    await p.goto(origin + root + '/payment-vouchers/new', { waitUntil: 'domcontentloaded' });
    await p.getByRole('link', { name: 'Outstanding bills', exact: true }).click();
    await p.locator('.expense-page').waitFor();
    await expect(p).toHaveURL(/view=Outstanding/);
    await check();
    await p.goto(origin + root + '/expenses?pay=bills&view=Outstanding', {
      waitUntil: 'domcontentloaded',
    });
    await p.locator('.expense-page').waitFor();
    await check();
    await p.goto(origin + root + '/payment-vouchers/new?pay=expense', {
      waitUntil: 'domcontentloaded',
    });
    await expect(type).toHaveValue('general', { timeout: 30000 });
    await expect(p.locator('.money-types')).toContainText('Expense accounts only');
    for (const value of ['supplier', 'customer', 'agent', 'cheque', 'general']) {
      process.stdout.write(country + ' checking ' + value + '\n');
      await type.selectOption(value);
      await expect(type).toHaveValue(value, { timeout: 25000 });
      await p
        .locator(
          '.pay-workspace[aria-busy=false] .money-body :is(.panel,.expense-page,.credit-page,.cheque-workspace)',
        )
        .first()
        .waitFor();
      await check();
      if (value === 'supplier') {
        await action('Split cash and bank').click();
        await p
          .locator('[data-validation-field="payments.0.accountId"]')
          .selectOption({ index: 1 });
        const sel = p.locator('.money-part select');
        await sel.selectOption({ index: 1 });
        await p.locator('[data-validation-field="payments.0.amount"]').fill('800.00');
        await p.getByLabel('Split amount 2').fill('150.25');
        await expect(p.locator('.money-splits strong')).toContainText('649.75');
        for (const width of [1440, 1024, 768, 390, 320]) await view(width);
        await p.setViewportSize({ width: 1366, height: 800 });
        await shot('supplier');
        await p.goto(origin + root + '/payment-vouchers/new', { waitUntil: 'domcontentloaded' });
        await type.waitFor();
      }
    }
    await p.locator('.pay-workspace').getByRole('link', { name: 'Payment Register' }).click();
    const finder = p.locator('.money-search');
    await finder.locator('summary').click();
    await finder.getByLabel('Find transaction').fill('QA65');
    await finder.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(finder.getByRole('status')).toContainText('found', { timeout: 30000 });
    await expect(finder.getByRole('alert')).toHaveCount(0);
    for (const label of ['Supplier payments', 'General payments', 'Cheques', 'Credit returns']) {
      const link = p.locator('.money-tabs').getByText(label);
      await link.click();
      await expect(link).toHaveAttribute('aria-current', 'page', { timeout: 25000 });
      if (label === 'General payments') {
        const response = p.waitForResponse(
          (r) =>
            decodeURIComponent(r.url()).includes('paymentSearch=qa65') ||
            decodeURIComponent(r.url()).includes('paymentSearch=QA65') ||
            (bd && /qa65/i.test(r.request().postData() ?? '')),
          { timeout: 15000 },
        );
        await p.getByLabel('Find payment').fill('qa65');
        const result = await response;
        assert.equal(result.status(), 200);
        await result.finished();
        await expect(p.locator('.pay-workspace [role=alert]')).toHaveCount(0);
      }
      await check();
    }
    await p.goto(origin + root + '/payment-vouchers/new', { waitUntil: 'domcontentloaded' });
    await demo.waitFor({ state: 'attached' });
    await pick('[data-validation-field=funding]', '1011');
    await action('Split cash and bank').click();
    await pick('.money-part [role=combobox]', '1111');
    await p.getByLabel('Split amount 2').fill('54.88');
    await p.locator('input[name=party]').fill('Synthetic payee');
    await pick('[data-validation-field=lineAccount]', '5111');
    const amount = p.locator('input[name=amount]');
    await amount.fill('100.00');
    await expect(p.locator('.money-splits strong')).toContainText('45.12');
    const payee = await p.locator('input[name=party]').inputValue();
    assert.equal(payee.toUpperCase(), 'SYNTHETIC PAYEE');
    await action('Add line').click();
    await action('Duplicate line 1').click();
    await expect(p.locator('.money-splits strong')).toContainText('145.12');
    await action('Remove line 2').click();
    await action('Edit line 1').click();
    await expect(p.locator('input[name=party]')).toHaveValue(payee);
    await amount.fill('101.00');
    await action('Update line').click();
    await expect(p.locator('.money-splits strong')).toContainText('46.12');
    await shot('general');
    for (const width of [1440, 1024, 768, 390, 320]) await view(width);
    await shot('phone');
    assert.deepEqual(failures, []);
    await expect(p.locator('.pay-workspace [role=alert]')).toHaveCount(0);
    process.stdout.write(
      country +
        ' Payment Voucher types, payment history, supplier split, general split, line actions, responsive passed\n',
    );
  } catch (e) {
    await shot('error');
    throw e;
  }
}
