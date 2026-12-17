// Exercise the local UI with synthetic provider responses. Never write to live Supabase.
const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const consoleSite = 'http://127.0.0.1:4867';
const site = 'http://127.0.0.1:54877';
const signIn = site + '/sign-in';
const overview = {
  today: '2026-12-15',
  businesses: [],
  events: [],
  plans: [{ name: 'Starter', monthly: '0', yearly: '0', seats: 3, branches: 1, version: 1 }],
  delivery: { mode: 'supabase', signIn },
  outstanding: '0',
  collected: '0',
  monthlyRevenue: '0',
};
async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(25000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.name));
    await page.goto(consoleSite);
    await page.getByText('Local app · Live Supabase').waitFor();
    assert.equal(
      await page.getByRole('link', { name: /Business sign-in/ }).getAttribute('href'),
      signIn,
    );
    await page.goto(signIn, { waitUntil: 'domcontentloaded' });
    await page
      .getByRole('button', { name: /Sign in/ })
      .first()
      .waitFor();
    await page.goto(
      site +
        '/reset-password#access_token=synthetic-placeholder&refresh_token=synthetic-placeholder&type=invite',
    );
    await page.getByRole('heading', { name: 'Set your password' }).waitFor();
    assert.equal(page.url(), site + '/reset-password');
    assert.equal(await page.locator('input[type=password]').count(), 2);
    await page.goto(
      site +
        '/reset-password#access_token=synthetic-placeholder&refresh_token=synthetic-placeholder&type=email_change',
    );
    await page.getByRole('heading', { name: 'Confirm your sign-in email' }).waitFor();
    assert.equal(page.url(), site + '/reset-password');
    assert.equal(await page.locator('input[type=password]').count(), 0);
    const email = 'owner@example.invalid';
    const requests = [];
    let invitation;
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== consoleSite) return route.abort();
      if (url.pathname === '/api/control') {
        const payload = request.postDataJSON();
        if (payload.action === 'overview') return route.fulfill({ json: overview });
        if (payload.action === 'sessionStatus')
          return route.fulfill({ json: { remainingMs: 1800000 } });
        if (payload.action === 'monitor') {
          assert.equal(payload.passive, true);
          return route.fulfill({
            json: {
              panel: { role: 'Owner', checkedAt: new Date().toISOString(), records: [] },
              authMs: 30,
              snapshot: null,
            },
          });
        }
        assert.equal(payload.action, 'commit');
        requests.push(payload);
        if (payload.request.command.action === 'plan') {
          const { action, version, ...plan } = payload.request.command;
          assert.equal(action, 'plan');
          assert.equal(version, 0);
          overview.plans.push({ ...plan, version: 1 });
          return route.fulfill({ json: { id: null } });
        }
        return route.fulfill({ json: { id: randomUUID(), invitation } });
      }
      return request.method() === 'GET' ? route.continue() : route.abort();
    });
    for (const result of [
      { status: 'accepted', recipient: email },
      { status: 'failed', reason: 'team-only' },
      { status: 'unknown' },
    ]) {
      invitation = result;
      await page.goto(consoleSite);
      const button = (name, el = page) => el.getByRole('button', { name, exact: true });
      for (const section of [
        'Overview',
        'Subscriptions',
        'Payments',
        'Usage & storage',
        'Security',
        'Support',
        'Activity',
        'Reports',
        'Settings',
        'Editions',
      ]) {
        await button(section).click();
        assert.equal(await button('Create business').count(), 0);
      }
      await button('Businesses').click();
      await button('Create business').click();
      const dialog = page.getByRole('dialog');
      assert.ok(await dialog.getByRole('radio', { name: /Bangladesh/ }).isDisabled());
      assert.ok(await button('Continue', dialog).isDisabled());
      await dialog.getByRole('radio', { name: /Malaysia/ }).check();
      await button('Continue', dialog).click();
      await dialog.getByText(/two emails per hour/).waitFor();
      for (const [k, v] of Object.entries({
        name: 'Example',
        code: 'example',
        owner: 'Test Owner',
        email,
      })) {
        await dialog.locator('[name=' + k + ']').fill(v);
      }
      await button('Continue', dialog).click();
      const custom = result.status !== 'failed';
      if (custom) {
        await dialog.locator('select[name=plan]').selectOption({ label: 'Agency Custom' });
        const price = dialog.getByLabel('Price per cycle (RM)');
        assert.equal(await price.inputValue(), '');
        await price.fill('399');
        await dialog.getByLabel('Billing cycle').selectOption('Yearly');
        assert.equal(await price.inputValue(), '');
        await price.fill('3990');
        await dialog.getByLabel('Staff limit').fill('10');
        await dialog.getByLabel('Branch limit').fill('2');
        await dialog.getByLabel('File limit (GB)').fill('15');
        await dialog.getByLabel('Free trial').uncheck();
      } else {
        await dialog.getByLabel('File limit (GB)').fill('5');
      }
      await button('Review', dialog).click();
      await dialog.getByText(custom ? '15 GB' : '5 GB', { exact: true }).waitFor();
      await button('Create business', dialog).click();
      if (result.status === 'accepted') {
        await dialog.getByText(/Supabase accepted/).waitFor();
        const entry = dialog.getByRole('region', { name: 'Business sign-in' });
        assert.equal(await entry.locator('strong').textContent(), email);
        assert.equal(await entry.locator('a').getAttribute('href'), signIn);
      } else {
        await dialog
          .getByText(
            result.status === 'unknown' ? /could not be confirmed/ : /only sends to project team/,
          )
          .waitFor();
        assert.equal(await dialog.getByRole('region', { name: 'Business sign-in' }).count(), 0);
      }
      assert.equal(await dialog.getByLabel('Activation link').count(), 0);
    }
    assert.ok(requests.every((payload) => payload.action === 'commit'));
    const commands = requests.map((payload) => payload.request.command);
    assert.deepEqual(
      commands.map((c) => c.action),
      ['plan', 'create', 'create', 'create'],
    );
    assert.equal(commands[0].name, 'Agency Custom');
    for (const row of [commands[1], commands[3]]) {
      assert.equal(row.plan, 'Agency Custom');
      assert.equal(row.cycle, 'Yearly');
      assert.equal(row.price, '3990');
      assert.equal(row.seats, 10);
      assert.equal(row.branches, 2);
      assert.equal(row.storageMiB, 14305);
      assert.equal(row.email, email);
      assert.equal(row.edition, 'MY');
    }
    assert.equal(commands[2].plan, 'Starter');
    assert.equal(commands[2].email, email);
    assert.equal(commands[2].edition, 'MY');
    assert.equal(commands[2].storageMiB, 4768);
    assert.deepEqual(errors, []);
    process.stdout.write(
      'Desktop sign-in, invitation callback and mocked creation results passed. No live writes.\n',
    );
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  process.stderr.write(String(error).slice(0, 600));
  process.exitCode = 1;
});
