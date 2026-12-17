// Browser smoke test on the local company. Financial writes require the separate rehearsal stack.
const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const write = process.argv[2] === 'TestVouchers';
const root = 'http://localhost:4868';
const company =
  root + '/workspace/019b4a00-0faa-7000-8000-000000004868/019b4a00-0faa-7000-8001-000000004868';
const log = (s) => process.stdout.write(s + '\n');
const button = (p, name) => p.getByRole('button', { name, exact: true });
const link = (p, name) => p.locator('main').getByRole('link', { name, exact: true });
const field = (p, name) => p.getByLabel(name, { exact: true });
const errors = [];
const fixtures = new Map();
let step = 'sign-in';
async function login(browser, index) {
  const username = index ? 'bd-voucher-reviewer-' + index : 'bd-admin';
  const password = index
    ? process.env['BD_VOUCHER_REVIEWER_' + index + '_PASSWORD']
    : process.env.HQ_ADMIN_PASSWORD;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', () => errors.push('page error'));
  page.on('response', async (res) => {
    if (!res.request().headers()['next-action']) return;
    const code = (await res.text().catch(() => '')).match(
      /"ok":false,"status":(\d+),"code":"([A-Z_]+)"/,
    );
    const op =
      res
        .request()
        .postData()
        ?.match(/"path":"([a-z/-]+)/)?.[1] ?? 'unknown';
    if (code) errors.push(op + ' ' + code[1] + ' ' + code[2]);
  });
  await page.goto(root);
  await field(page, 'Username or email address').fill(username);
  await field(page, 'Password').fill(password);
  await button(page, 'Sign in').click();
  if (index) {
    await page.waitForURL(/\/workspace\/fefefefe-.*4868$/);
    await button(page, 'Company records').click();
  }
  await page.waitForURL(company);
  await page.getByText('BD test company', { exact: true }).waitFor();
  if (write)
    fixtures.set(page, {
      code: require('./rehearsal-factor.cjs')(username, password),
      enrolled: require('node:fs').existsSync(
        path.join(process.env.BD_TEST_DIR, username + '.bin'),
      ),
    });
  if (index) {
    await page.goto(company + '/approvals');
    await page.getByRole('heading', { name: 'Notification inbox', exact: true }).first().waitFor();
    await page.locator('aside nav a[href$="/approvals"][aria-current="page"]').waitFor();
    assert.equal(await page.locator('aside nav a[href$="/voucher-builder"]').count(), 0);
  } else {
    await page.goto(company + '/voucher-builder');
    await makerLedgerLinks(page);
    await link(page, 'Visa Processing').click();
    await button(page, 'Create voucher type').waitFor();
    assert(await button(page, 'Create voucher type').isEnabled());
    for (const name of ['BD Voucher Reviewer 1', 'BD Voucher Reviewer 2']) {
      assert.equal(
        await page.locator('select[name="primary"] option').filter({ hasText: name }).count(),
        1,
      );
    }
  }
  log(
    username +
      ' signed in and opened ' +
      (index ? 'the approval inbox' : 'the builder with both reviewers'),
  );
  return page;
}
const verified = new Set();
async function makerLedgerLinks(page) {
  for (const [route, group] of Object.entries({
    ledger: 'Accounting',
    posted: 'Accounting',
    'service-reports': 'Reports',
    'voucher-builder': 'Settings',
  }))
    await page
      .locator(
        'aside nav details:has(> summary[aria-label="' + group + '"]) a[href$="/' + route + '"]',
      )
      .first()
      .waitFor({ state: 'attached' });
}
async function ledger(page) {
  step = 'ledger selector';
  await page.goto(company + '/ledger');
  const select = page.locator('main input[role=combobox]').first();
  await select.fill('1261');
  await select.press('ArrowDown');
  await page.getByRole('option', { name: /1261 .*Test service receivables/ }).click();
  await button(page, 'Apply filters').click();
  await page.locator('main .account-summary').waitFor();
  if (process.env.BD_TEST_PROFILE === 'voucher-rehearsal') {
    await page.locator('main a[href*="/posted/"]').first().click();
    await page.getByText('Immutable journal lines', { exact: true }).first().waitFor();
  } else {
    const totals = await page.locator('main .account-summary dd').allTextContents();
    assert.equal(totals.length, 4);
    for (const item of totals) assert.match(item.trim(), /^0(?:\.0+)?$/);
  }
  log('General Ledger account selector and balances verified');
}
async function confirmAction(page, label) {
  assert(write && fixtures.has(page) && page.url().startsWith(company + '/'));
  const action = button(page, label);
  await action.click();
  if (verified.has(page)) return;
  const modal = page.locator('dialog[open]');
  await modal.waitFor();
  const setup = button(page, 'Set up authenticator');
  const input = field(page, 'Verification code');
  await setup.or(input).first().waitFor();
  const fixture = fixtures.get(page);
  if (fixture.enrolled) await input.waitFor();
  let key;
  if (!(await input.isVisible())) {
    await setup.click();
    key = await modal.locator('code').innerText();
  }
  await input.fill(fixture.code(key));
  await button(page, 'Verify').click();
  await modal.waitFor({ state: 'detached' });
  verified.add(page);
  await action.click();
}
async function selectAccount(select, code) {
  const option = select.locator('option').filter({ hasText: new RegExp('^' + code + ' ') });
  await select.selectOption(await option.getAttribute('value'));
}
async function exercise(maker, reviewer, primary) {
  step = 'template ' + primary;
  const prefix = 'V' + randomBytes(4).toString('hex').toUpperCase();
  const name = 'Test Visa ' + prefix;
  await maker.goto(company + '/voucher-builder');
  await link(maker, 'Visa Processing').click();
  await field(maker, 'Service name *').fill(name);
  await field(maker, 'Invoice prefix *').fill(prefix);
  await maker.getByLabel('Income treatment').selectOption('gross');
  for (const [key, code] of Object.entries({
    receivable: '1261',
    income: '4261',
    cost: '5261',
    payable: '2261',
    tax: '2262',
  }))
    await selectAccount(maker.locator('select[name="' + key + '"]'), code);
  for (const [key, index] of [
    ['primary', primary],
    ['backup', 3 - primary],
  ])
    await maker
      .locator('select[name="' + key + '"]')
      .selectOption({ label: 'BD Voucher Reviewer ' + index });
  await confirmAction(maker, 'Create voucher type');
  await link(maker, 'New invoice').waitFor();
  const sidebar = maker
    .locator('aside nav details:has(> summary[aria-label="Invoices"]) a')
    .filter({ hasText: name });
  await sidebar.waitFor({ state: 'attached' });
  assert.equal(await sidebar.getAttribute('href'), new URL(maker.url()).pathname);
  log('Created ' + prefix + ' with automatic sidebar link');
  step = 'invoice draft';
  await link(maker, 'New invoice').click();
  for (const [label, value] of Object.entries({
    'Customer name *': 'Test customer',
    'Supplier name': 'Test supplier',
    'Applicant name': 'Test applicant',
    'Description *': 'Local visa service',
    'Quantity *': '2',
    'Unit selling *': '250',
    'Unit cost': '175',
    'Line tax': '10',
  }))
    await field(maker, label).fill(value);
  await confirmAction(maker, 'Save draft');
  await link(maker, 'Edit invoice').click();
  await button(maker, 'Submit for approval').waitFor();
  const actionSelect = maker
    .locator('main label')
    .filter({ has: maker.getByText('Action', { exact: true }) })
    .locator('select');
  const submit = async (kind) => {
    step = kind + ' submission';
    await confirmAction(maker, 'Submit for approval');
    await maker
      .getByText(/Awaiting approval · balances/)
      .first()
      .waitFor();
    assert.equal(await button(maker, 'Approve').count(), 0);
    step = kind + ' reviewer ' + primary;
    if (reviewer.url().includes('/approvals/')) await link(reviewer, 'Notification inbox').click();
    else await reviewer.reload();
    const row = reviewer
      .getByRole('row')
      .filter({ hasText: prefix })
      .filter({ hasText: 'Pending approval' });
    await row.getByRole('link', { name: 'Review', exact: true }).click();
    await reviewer.getByRole('table', { name: 'Ledger effect' }).waitFor();
    await confirmAction(reviewer, 'Approve');
    await reviewer.getByText('Posted', { exact: true }).first().waitFor();
    // The maker's screen rechecks pending requests automatically. Exercise that
    // refresh and keep the browser sessions within the local quota.
    await maker
      .getByText(/Awaiting approval · balances/)
      .first()
      .waitFor({ state: 'detached', timeout: 31000 });
    await maker.getByText('Approval and payment history', { exact: true }).first().waitFor();
    await actionSelect.waitFor();
    log(prefix + ' ' + kind + ' posted after approval by reviewer ' + primary);
  };
  await submit('invoice');
  const activity = async (kind, amount) => {
    step = kind + ' entry';
    await actionSelect.selectOption(kind);
    await maker.locator('input[name=reference]').fill('Synthetic ' + kind);
    if (kind === 'credit') {
      await maker.locator('input[name=sale]').fill('100');
      await maker.locator('input[name=cost]').fill('50');
    } else {
      if (kind === 'collect') await button(maker, 'Add split').click();
      const accounts = maker.locator('select[name=account]');
      const amounts = maker.locator('input[name=amount]');
      await selectAccount(accounts.first(), kind === 'collect' ? '1121' : '1122');
      await amounts.first().fill(amount);
      if (kind === 'collect') {
        await selectAccount(accounts.nth(1), '1122');
        await amounts.nth(1).fill('300');
      }
    }
    await submit(kind);
  };
  if (primary === 1) {
    await activity('collect', '150');
    await activity('pay', '350');
    await activity('credit');
    await activity('refund', '40');
    await activity('recover', '50');
  }
  step = 'report ' + prefix;
  await maker.goto(company + '/service-reports');
  const report = maker.getByRole('row').filter({ hasText: name });
  await report.waitFor();
  const values = (await report.locator('td').allTextContents()).map((s) => s.trim());
  assert.deepEqual(
    values,
    primary === 1
      ? ['1', '400.00', '300.00', '10.00', '400.00', '100.00', '410.00', '300.00', '0.00', '0.00']
      : ['1', '500.00', '350.00', '10.00', '500.00', '150.00', '0.00', '0.00', '510.00', '350.00'],
  );
  log(
    prefix + ' report matched expected sales, cost, margin, tax, receipts, payments and balances',
  );
}
async function main() {
  if (write) {
    assert.equal(process.env.BD_TEST_PROFILE, 'voucher-rehearsal');
    assert.equal(
      path.basename(process.env.BD_TEST_DIR),
      'Bangladesh-Development-Voucher-Rehearsal',
    );
  } else assert.equal(process.argv[2], 'CheckVouchers');
  const browser = await chromium.launch();
  try {
    const maker = await login(browser, 0);
    for (const index of [1, 2]) {
      const reviewer = await login(browser, index);
      if (write) {
        // All clients share a single loopback relay quota. Separate sign-in
        // and step-up traffic from the timed invoice and approval sequence.
        await maker.waitForTimeout(52000);
        await exercise(maker, reviewer, index);
      }
      await reviewer.context().close();
    }
    await ledger(maker);
    assert.deepEqual(errors, []);
  } catch (e) {
    log(
      'Failed at ' +
        step +
        ' ' +
        (e.stack?.match(/vouchers\.cjs:\d+/)?.[0] ?? '') +
        ' ' +
        errors.join(', '),
    );
    throw e;
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  log(e.name + ' ' + (e.message.split('\n')[0] || '').slice(0, 110));
  process.exitCode = 1;
});
