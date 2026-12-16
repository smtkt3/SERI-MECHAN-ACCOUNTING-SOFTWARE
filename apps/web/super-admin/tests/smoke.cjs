// Local Playwright rehearsal only. Never enrol a real operator.
const { chromium } = require('@playwright/test');
const {
  createHmac,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const dir = process.env.PLATFORM_TEST_HOME;
const passwordOnly = process.env.PLATFORM_TEST_PROFILE === '1';
assert.equal(
  path.basename(dir),
  passwordOnly ? 'Subscriptions-rehearsal-password-test' : 'Subscriptions-rehearsal',
);
const factor = path.join(dir, 'fixture.bin');
const key = createHash('sha256').update(process.env.HQ_ADMIN_PASSWORD).digest();
function fixtureCode(setup) {
  if (setup) {
    const iv = randomBytes(12);
    const enc = createCipheriv('aes-256-gcm', key, iv);
    const msg = Buffer.concat([enc.update(setup), enc.final()]);
    fs.writeFileSync(factor, Buffer.concat([iv, enc.getAuthTag(), msg]));
  }
  const blob = fs.readFileSync(factor);
  const dec = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  dec.setAuthTag(blob.subarray(12, 28));
  const seed = Buffer.concat([dec.update(blob.subarray(28)), dec.final()]).toString();
  const bits = [...seed.replace(/=+$/, '')]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((s) => parseInt(s, 2))))
    .update(buf)
    .digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const log = (x) => process.stdout.write(x + '\n');
async function run() {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    ignoreHTTPSErrors: true,
  });
  const page = await ctx.newPage();
  let step = 'loading';
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const shot = (name) => page.screenshot({ path: path.join(dir, name + '.png'), fullPage: true });
  page.setDefaultTimeout(12000);
  page.on('response', (res) => {
    if (res.url().endsWith('/api/control')) log('Control HTTP ' + res.status());
  });
  try {
    await page.goto('http://127.0.0.1:4867');
    await page.getByLabel('Username').waitFor();
    const signIn = 'https://localhost:54877/sign-in';
    assert.equal(
      await page.getByRole('link', { name: 'Business sign-in' }).getAttribute('href'),
      signIn,
    );
    await shot('signin');
    step = 'login';
    await page.locator('input[name=password]').fill(process.env.HQ_ADMIN_PASSWORD);
    await button('Sign in').click();
    if (!passwordOnly) {
      await page.getByLabel('Verification code').waitFor();
      step = 'verify';
      const setup = page.locator('details code');
      const value = (await setup.count()) ? await setup.textContent() : undefined;
      if (Date.now() % 30000 > 26500) await page.waitForTimeout(4000);
      await page.getByLabel('Verification code').fill(fixtureCode(value));
      await button('Verify and continue').click();
    }
    await page.getByRole('heading', { name: 'Platform overview', exact: true }).waitFor();
    if (passwordOnly) {
      await page.getByText(/Local test · Ends/).waitFor();
      assert.equal(await page.getByLabel('Verification code').count(), 0);
    }
    await shot('overview');
    log('Verified dashboard');
    step = 'plan';
    const dialog = page.getByRole('dialog');
    await button('Plans & pricing').click();
    await button('Edit Starter').click();
    await dialog.locator('[name=monthly]').fill('109.50');
    await button('Save changes').click();
    await dialog.waitFor({ state: 'hidden' });
    step = 'create';
    await button('Businesses').click();
    await button('Create business').click();
    await dialog.getByRole('radio', { name: /Malaysia/ }).check();
    await button('Continue', dialog).click();
    const code = 'test-' + randomBytes(4).toString('hex');
    for (const [k, v] of Object.entries({
      name: 'Kuala Lumpur Test Agency',
      code,
      owner: 'Local Test User',
      email: code + '@example.invalid',
    }))
      await dialog.locator('[name=' + k + ']').fill(v);
    await button('Continue', dialog).click();
    await dialog.getByLabel('Free trial').uncheck();
    await shot('business');
    await button('Review', dialog).click();
    await button('Create business', dialog).click();
    const link = await dialog.getByLabel('Activation link').inputValue();
    step = 'activate';
    const paidContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const customer = await paidContext.newPage();
    const entry = dialog.getByRole('region', { name: 'Business sign-in' });
    assert.equal(await entry.locator('strong').textContent(), code + '-admin');
    assert.equal(await entry.locator('a').getAttribute('href'), signIn);
    customer.setDefaultTimeout(15000);
    const pwd = randomBytes(20).toString('hex') + 'aA!';
    await customer.goto(link);
    await customer.locator('[name=password]').fill(pwd);
    await customer.locator('[name=confirm]').fill(pwd);
    await button('Activate workspace', customer).click();
    await customer.getByText('Workspace activated').waitFor();
    log('Activation passed');
    const replay = await browser.newPage();
    await replay.goto(link);
    await replay.locator('[name=password]').fill(pwd);
    await replay.locator('[name=confirm]').fill(pwd);
    await button('Activate workspace', replay).click();
    await replay.getByText(/already used/).waitFor();
    await replay.close();
    log('One-time invitation verified');
    step = 'customer login';
    customer.on('response', (res) => {
      if (new URL(res.url()).pathname.startsWith('/api/')) log('Subscriber HTTP ' + res.status());
    });
    await customer.getByRole('link', { name: 'Open accounting' }).click();
    await customer.waitForURL(signIn);
    step = 'customer workspace';
    await customer.getByLabel(/Username or email/).fill(code + '-admin');
    await customer.locator('input[type=password]').fill(pwd);
    await button('Sign in', customer).click();
    await customer.waitForURL(/workspace\//);
    await customer.getByText('Ticketing', { exact: true }).first().waitFor();
    step = 'Malaysian business feature coverage';
    const base = customer.url();
    const nav = customer.getByRole('navigation', { name: 'Accounting navigation' });
    const paths = await nav
      .locator('a')
      .evaluateAll((links) =>
        links.map((link) => new URL(link.href).pathname + new URL(link.href).hash),
      );
    for (const route of [
      '/calendar',
      '/exceptions',
      '/ticketing',
      '/ticketing/new-receipt',
      '/ticketing/refund',
      '/ticketing/refund-compare',
      '/ticketing/sabre',
      '/payment-vouchers',
      '/receive-vouchers',
      '/hotel-invoices',
      '/incentive-invoices',
      '/tax-invoices',
      '/quotations',
      '/journals',
      '/contra-vouchers',
      '/cheque-deposit',
      '/cheque-receive',
      '/cheque-payment',
      '/ledger',
      '/agent-statement',
      '/trial-balance',
      '/balance-sheet',
      '/profit-loss',
      '/cash-flow',
      '/approvals',
      '/readiness',
      '/airline-review',
      '/bank-review',
      '/close-review',
      '/master-entry/account',
      '/master-entry/agent',
      '/master-entry/customer',
      '/master-entry/source',
      '/master-entry/route',
      '/master-entry/sector',
      '/master-entry/carrier',
      '/master-entry/fiscal-year',
      '/user-access/register',
      '/user-access/roles',
      '/user-access/accessibility',
      '/user-access/history',
      '/settings#staff',
      '/settings#myinvois',
      '/settings#bsplink',
      '/settings#refund-posting-policy',
    ])
      assert.ok(
        paths.some((p) => p.endsWith(route)),
        'Missing Malaysian route ' + route,
      );
    await customer.getByRole('heading', { name: 'Ticket sales insights' }).waitFor();
    for (const title of ['Ticket Summary', 'Due List']) {
      await button(title, customer).click();
      await customer.getByRole('dialog', { name: title }).waitFor();
      await customer.keyboard.press('Escape');
      await customer.getByRole('dialog', { name: title }).waitFor({ state: 'hidden' });
    }
    log('Verified dashboard, Ticket Summary, Due List and ' + paths.length + ' navigation links');
    log('Isolated accounting workspace opened');
    await button('Done').click();
    step = 'trial business isolation';
    const other = code + '-two';
    await button('Create business').click();
    await dialog.getByRole('radio', { name: /Malaysia/ }).check();
    await button('Continue', dialog).click();
    for (const [k, v] of Object.entries({
      name: 'Penang Trial Agency',
      code: other,
      owner: 'Second Administrator',
      email: other + '@example.invalid',
    }))
      await dialog.locator('[name=' + k + ']').fill(v);
    await button('Continue', dialog).click();
    await button('Review', dialog).click();
    await button('Create business', dialog).click();
    const secondLink = await dialog.getByLabel('Activation link').inputValue();
    const second = await browser.newPage({ ignoreHTTPSErrors: true });
    second.setDefaultTimeout(15000);
    const trialPassword = randomBytes(20).toString('hex') + 'aA!';
    step = 'subscriber email activation';
    const proof = new URLSearchParams(new URL(secondLink).hash.slice(1)).get('token');
    assert.ok(proof);
    const activation =
      'https://localhost:54877/reset-password#type=invite&token_hash=' + encodeURIComponent(proof);
    await second.goto(activation);
    await second.locator('[name=password]').fill(trialPassword);
    await second.locator('[name=confirm]').fill(trialPassword);
    await button('Set password', second).click();
    await second.getByText('Password updated. Sign in with your new password.').waitFor();
    await second.getByRole('link', { name: 'Sign in' }).click();
    const used = await browser.newPage({ ignoreHTTPSErrors: true });
    await used.goto(activation);
    await used.locator('[name=password]').fill(randomBytes(20).toString('hex') + 'aA!');
    await used.locator('[name=confirm]').fill(await used.locator('[name=password]').inputValue());
    await button('Set password', used).click();
    await used.getByRole('alert').waitFor({ timeout: 10000 });
    await used.close();
    step = 'trial business sign-in';
    await second.getByLabel(/Username or email/).fill(other + '-admin');
    await second.locator('input[type=password]').fill(trialPassword);
    await button('Sign in', second).click();
    await second.waitForURL(/workspace\//);
    await button('Ticket Summary', second).waitFor();
    const secondBase = second.url();
    assert.notEqual(secondBase, base);
    step = 'trial user blocked from paid workspace';
    await second.goto(base);
    await second.getByText('Company access required', { exact: true }).waitFor();
    await second.close();
    step = 'paid user blocked from trial workspace';
    const blocked = await paidContext.newPage();
    blocked.setDefaultTimeout(15000);
    await blocked.goto(secondBase);
    await blocked.getByText('Company access required', { exact: true }).waitFor();
    await blocked.close();
    log('Two independent administrator sessions denied each other’s workspace');
    await button('Done').click();
    step = 'payment';
    await button('Payments').click();
    const row = page.getByRole('row').filter({ has: page.getByText(code, { exact: true }) });
    await button('Record payment', row).click();
    await dialog.locator('[name=reference]').fill(code);
    await button('Record payment', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    await button('Overview').click();
    await shot('populated');
    await button('Businesses').click();
    await page.getByLabel('Search businesses').fill(code);
    await row.click();
    await button('Renew', dialog).click();
    await button('Renew subscription', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    step = 'suspension';
    await row.click();
    await button('Suspend access', dialog).click();
    await dialog.locator('[name=reason]').fill('Rehearsal');
    await button('Suspend access', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    await row.getByText('Suspended').waitFor();
    await customer.reload();
    await customer.waitForLoadState('networkidle');
    assert.equal(await customer.getByText('Ticketing', { exact: true }).count(), 0);
    await row.click();
    await button('Restore access', dialog).click();
    await button('Restore access', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    await row.getByText('Active').waitFor();
    await page.setViewportSize({ width: 390, height: 810 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await shot('mobile');
    log('Payment, renewal, suspension, restoration and mobile checks passed');
  } catch (e) {
    const error = await page
      .locator('[role=alert]')
      .first()
      .textContent({ timeout: 500 })
      .catch(() => '');
    log(
      step +
        ' failed: ' +
        e.name +
        ' ' +
        e.message.split('\n')[0].split('#')[0].slice(0, 115) +
        ' ' +
        error,
    );
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  log(e.name + ' ' + e.message.split('\n')[0].slice(0, 140));
  process.exitCode = 1;
});
