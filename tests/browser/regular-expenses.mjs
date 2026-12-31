// Read the installed local company workspaces. Intercept all expense writes in this browser.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
async function check(bd) {
  const edition = bd ? 'BD' : 'MY';
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 960 },
  });
  page.setDefaultTimeout(22000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const capture = async (key) => {
    if (process.env.EXPENSE_REVIEW)
      await page.screenshot({
        path: join(process.env.EXPENSE_REVIEW, edition + '-' + key + '.png'),
      });
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('response', (r) => {
    if (r.url().includes('business/expenses'))
      process.stdout.write(edition + ' expenses ' + r.status() + '\n');
  });
  try {
    await page.goto(origin + '/sign-in');
    assert.equal(new URL(page.url()).origin, origin);
    await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await page
      .getByLabel('Password', { exact: true })
      .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
    await button('Sign in').click();
    await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
    if (bd) {
      await button('Company records').or(button('UI walkthrough')).waitFor();
      if (await button('Company records').isVisible()) await button('Company records').click();
      await button('UI walkthrough').waitFor();
      await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    }
    await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
    const base = origin + new URL(page.url()).pathname;
    let submitted,
      preview,
      blockPosts = false;
    // Bangladesh relays reads via a Next server action. Allow only reads of the register.
    await page.route('**/*', async (route) => {
      const req = route.request();
      const payload = req.postData() ?? '';
      if (
        blockPosts &&
        req.method() !== 'GET' &&
        !payload.includes('business/expenses') &&
        !req.url().includes('business/expenses')
      )
        return route.abort();
      if (!(req.url().includes('business/expenses') || payload.includes('business/expenses')))
        return route.continue();
      if (req.method() !== 'GET' && !payload.includes('"method":"GET"')) {
        const body = JSON.parse(payload);
        submitted = bd ? body[1].body : body;
        return route.abort();
      }
      if (!preview) return route.continue();
      const response = await route.fetch();
      const raw = await response.text();
      const modified = raw
        .replace('"items":[]', '"items":' + JSON.stringify([preview.item, preview.variable]))
        .replace('"plans":[]', '"plans":' + JSON.stringify([preview.plan, preview.variablePlan]));
      return route.fulfill({ response, body: modified });
    });
    await page.goto(base + '/expenses');
    await button('New Expense').waitFor();
    await capture('list');
    await button('New Expense').click();
    await expect(button('Save expense')).toHaveAttribute('type', 'submit');
    const template = page.getByLabel('Start from template');
    await template.selectOption({ label: 'Electricity' });
    await expect(page.getByLabel('Expense name')).toHaveValue('Electricity');
    await template.selectOption({ label: 'Printer instalment' });
    await expect(page.getByLabel('Total instalments')).toHaveValue('12');
    await page.getByLabel('Expense name').fill('Custom printer');
    await button('Save expense').click();
    await expect(page.getByText('Enter a name, category and recurring payee.')).toBeVisible();
    await page.getByLabel('Vendor / payee').fill('Sample');
    const debit = page.getByRole('combobox', { name: /Ledger debit/ });
    await debit.click();
    await page
      .getByRole('option', { name: / · expense$/ })
      .first()
      .click();
    await page.getByLabel('Each instalment').fill('1,125.50');
    await page.getByLabel('Default payment account').selectOption({ index: 1 });
    await page.getByLabel('Payment method').selectOption('Cash');
    await expect(page.getByLabel('Default payment account')).toHaveValue('');
    await page.getByLabel('Payment method').selectOption('Bank');
    await page.getByLabel('Default payment account').selectOption({ index: 1 });
    await expect(page.locator('.exp-total strong')).toHaveText(/13,506\.00/);
    await expect(page.locator('.exp-side .expense-heading')).toHaveCount(5);
    for (const width of [390, 1280, 1440]) {
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 960 });
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, edition + ' editor overflow ' + width + ' ' + overflow);
      if (width === 1280) {
        const save = await button('Save expense').boundingBox();
        assert.ok(
          save && save.y + save.height <= 800,
          edition + ' Save below laptop viewport ' + String(save?.y),
        );
      }
      if (width !== 1440) await capture('editor-' + width);
    }
    await capture('editor');
    blockPosts = true;
    await button('Save expense').click();
    await expect.poll(() => submitted?.action, { timeout: 22000 }).toBe('create');
    blockPosts = false;
    assert.equal(submitted.rule.amount, '1125.50');
    assert.equal(submitted.rule.count, 12);
    await button('Close').click();
    await page.getByRole('link', { name: 'Analysis', exact: true }).click();
    await page.getByText('Budget and payments', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Calendar', exact: true }).last().click();
    await page.getByLabel('Calendar entry type').selectOption('expenses');
    await expect(page.getByLabel('Calendar entry type')).toHaveValue('expenses');
    const rule = submitted.rule,
      planId = crypto.randomUUID(),
      id = crypto.randomUUID();
    preview = {
      plan: { rule, id: planId, version: 1, state: 'active', noticeId: null },
      item: {
        rule,
        id,
        planId,
        version: 1,
        sequence: 1,
        due: rule.start,
        original: rule.start,
        status: 'open',
        confirmed: true,
        amount: rule.amount,
        reference: '',
        paid: '0',
        reserved: '0',
        payments: [],
      },
    };
    const variable = {
      ...rule,
      name: 'QA Electricity',
      kind: 'variable',
      count: null,
      amount: '92',
    };
    preview.variablePlan = { ...preview.plan, id: crypto.randomUUID(), rule: variable };
    preview.variable = {
      ...preview.item,
      id: crypto.randomUUID(),
      planId: preview.variablePlan.id,
      rule: variable,
      confirmed: false,
      amount: variable.amount,
    };
    preview.item.paid = '100';
    preview.item.payments = [
      {
        id: crypto.randomUUID(),
        number: 'QA-PV-1',
        status: 'posted',
        fundingId: rule.fundingId,
        date: rule.start,
        amount: '100',
      },
    ];
    const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
    const regular = nav.getByRole('link', { name: 'Manage Expenses', exact: true });
    if (!(await regular.isVisible())) await nav.locator('summary[aria-label="Expenses"]').click();
    for (const [link, title] of [
      ['Expense Dashboard', 'Cash planning'],
      ['Categories & Templates', 'Reusable templates'],
    ]) {
      await nav.getByRole('link', { name: link, exact: true }).click();
      await page.locator('.expense-page').getByText(title, { exact: true }).first().waitFor();
      if (link === 'Expense Dashboard') {
        await expect(
          page.getByText('Custom printer · Final instalment', { exact: false }),
        ).toHaveCount(0);
        await capture('dashboard');
      }
      if (link === 'Categories & Templates') {
        await button('New template').click();
        await expect(button('Save template')).toBeVisible();
        await expect(button('Save & pay now')).toHaveCount(0);
        await button('Close').click();
      }
    }
    await regular.click();
    await page
      .locator('.expense-page')
      .getByRole('button', { name: 'Refresh', exact: true })
      .click();
    await page.getByText(/Enter monthly bills/).waitFor();
    await expect(
      nav.getByRole('link', {
        name: /^(Regular Expenses|One-time Expenses|Bills & Payments|Instalments)$/,
      }),
    ).toHaveCount(0);
    const type = page.getByRole('combobox', { name: 'Expense type', exact: true });
    const rows = page.locator('.ex-show');
    await expect(rows).toHaveCount(2);
    await capture('manage');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    await capture('manage-390');
    await page.setViewportSize({ width: 1440, height: 960 });
    await type.selectOption('once');
    await expect(rows).toHaveCount(0);
    await button('New Expense').click();
    await expect(page.getByLabel(/Vendor .*optional/)).toBeVisible();
    await expect(page.getByLabel('Repeat every')).toHaveCount(0);
    await button('Close').click();
    await type.selectOption('instalment');
    await expect(
      page.getByRole('progressbar', { name: /Repayment progress for Custom printer/ }),
    ).toBeVisible();
    await nav.getByRole('link', { name: 'Expense Dashboard', exact: true }).click();
    await page.getByText('Cash planning', { exact: true }).first().waitFor();
    await regular.click();
    await expect(type).toHaveValue('instalment');
    await button('All schedules').click();
    await expect(rows).toHaveCount(1);
    await button('Paid').click();
    await expect(rows).toHaveCount(0);
    await button('Outstanding').click();
    await expect(rows).toHaveCount(1);
    await button('All expenses').click();
    await type.selectOption('all');
    await page.locator('.ex-totals button[data-kind=unconfirmed]').click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('QA Electricity');
    await page.getByLabel('Find expense').fill('printer');
    await expect(rows).toHaveCount(0);
    await page.locator('.ex-tools').getByText('Reset filters').click();
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: /Payment history for Custom printer/ }).click();
    await expect(button('Open schedule')).toBeVisible();
    await expect(page.getByRole('link', { name: 'QA-PV-1' })).toHaveAttribute(
      'href',
      new RegExp('/payment-vouchers/' + preview.item.payments[0].id + '$'),
    );
    await button('Actions for Custom printer').click();
    await expect(button('Skip this cycle')).toHaveCount(0);
    for (const label of ['Pause', 'Edit future payments', 'Duplicate'])
      await expect(button(label)).toBeVisible();
    await page.keyboard.press('Escape');
    await button('Pay').click();
    await page.getByLabel('Pay now').fill('25.50');
    await expect(button('Open Payment Voucher')).toBeEnabled();
    await capture('quick-pay');
    await button('Pay').click();
    await button('Actions for QA Electricity').click();
    await expect(button('Skip this cycle')).toBeVisible();
    await page.keyboard.press('Escape');
    // Recognition is only available before any payment. Simulate the original unpaid bill.
    preview.item.paid = '0';
    preview.item.payments = [];
    await page.locator('.ex-tools').getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('.ex-totals [data-kind=payments] b')).toHaveText('0.00');
    await page.getByText(/Enter monthly bills/).click();
    await page.getByLabel(/Actual bill QA Electricity/).fill('83.75');
    await page.getByLabel(/Reference QA Electricity/).fill('QA-83');
    blockPosts = true;
    await button('Confirm 1 bill').click();
    await expect.poll(() => submitted?.action, { timeout: 22000 }).toBe('batch');
    assert.equal(submitted.rows[0].amount, '83.75');
    assert.equal(submitted.rows[0].reference, 'QA-83');
    blockPosts = false;
    await rows.filter({ hasText: 'Custom printer' }).first().click();
    await page.getByText('Record as an unpaid liability').click();
    await page.getByLabel('Liability account').selectOption({ index: 1 });
    await button('Review journal').click();
    await expect(page.getByText(/Linked expense · Review/)).toBeVisible();
    await expect(button('Add line')).toHaveCount(0);
    await expect(page.locator('.journal-daily-entry tbody tr')).toHaveCount(2);
    await button('Return to bill').click();
    await page.getByLabel('Pay now').fill('50');
    await button('Open Payment Voucher').click();
    await page.getByText(/Linked regular expense/).waitFor();
    await expect(page.getByText('Loading account...', { exact: true })).toHaveCount(0, {
      timeout: 22000,
    });
    await expect(page.getByText('50.00', { exact: true }).first()).toBeVisible();
    await capture('voucher');
    for (const [bookmark, filter, state] of [
      ['expense-once', 'once', 'all'],
      ['expense-instalments', 'instalment', 'all'],
      ['expense-bills', 'all', 'outstanding'],
    ]) {
      await page.goto(base + '/' + bookmark);
      await page.waitForURL(/\/expenses\?/);
      await type.waitFor();
      await expect(type).toHaveValue(filter);
      await expect(page.getByLabel('Payment status')).toHaveValue(state);
    }
    assert.deepEqual(errors, []);
    process.stdout.write(
      edition +
        ' register, types, filters, history, quick pay, templates, calendar and simulated journal and voucher handoffs OK\n',
    );
  } catch (e) {
    await capture('failure');
    throw e;
  } finally {
    await page.close();
  }
}
try {
  for (const bd of [false, true]) {
    if (process.env.EXPENSE_EDITION && process.env.EXPENSE_EDITION !== (bd ? 'BD' : 'MY')) continue;
    try {
      await check(bd);
    } catch (e) {
      process.stderr.write(e.message.slice(0, 400) + '\n');
      process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
