// No operator login, email or database writes. Intercept every control call in the test browser.
const { chromium } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const fake = {
  id: randomUUID(),
  companyId: randomUUID(),
  version: 2,
  name: 'Meridian Test Travel',
  code: 'meridian-test',
  owner: 'Test Owner',
  email: 'owner@example.invalid',
  contactEmail: 'support@example.invalid',
  billingEmail: 'billing@example.invalid',
  registration: '',
  phone: '',
  address: '',
  branchName: 'Main',
  edition: 'MY',
  plan: 'Starter',
  seats: 10,
  branches: 2,
  storageMiB: 1,
  status: 'Active',
  created: '2026-12-15',
  start: '2026-12-15',
  end: '2027-01-14',
  price: '180.00',
  paid: '120',
  due: '60',
  cycle: 'Monthly',
  suspended: false,
  linked: true,
  trial: false,
  login: 'meridian-test-admin',
  usage: {
    staff: 4,
    branches: 1,
    files: 8,
    fileBytes: 960000,
    reservedBytes: 12000,
    rowBytes: 3072,
  },
};
const event = {
  id: randomUUID(),
  target: fake.id,
  action: 'support',
  label: fake.name,
  detail: 'High · Missing statement',
  actor: 'Test Admin',
  at: '2026-12-15T02:00:00Z',
  closed: false,
};
const result = {
  today: '2026-12-15',
  businesses: [fake],
  events: [event],
  plans: [
    {
      name: 'Starter',
      monthly: '180.00',
      yearly: '1800.00',
      seats: 10,
      branches: 2,
      storageMiB: 1,
      version: 1,
    },
  ],
  delivery: { mode: 'supabase', signIn: 'http://127.0.0.1:54877/sign-in' },
  outstanding: '60.00',
  collected: '120.00',
  monthlyRevenue: '180.00',
  summary: {
    total: 1,
    active: 1,
    trial: 0,
    suspended: 0,
    expiring: 1,
    unlinked: 0,
    expired: 0,
    unpaid: 1,
    matched: 1,
    openTickets: 1,
    staff: 4,
    files: 8,
    bytes: 960000,
    near: 1,
    events: 1,
    forecast: '180',
    counts: [{ name: 'Starter', count: 1 }],
    months: [{ month: '2026-12', created: 1, collected: '120.00' }],
  },
};
async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
    });
    const commands = [],
      queries = [],
      errors = [];
    page.on('pageerror', (e) => errors.push(e.name));
    page.setDefaultTimeout(5000);
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== 'http://127.0.0.1:4867') return route.abort();
      if (url.pathname === '/api/control') {
        const payload = req.postDataJSON();
        if (payload.action === 'overview') {
          queries.push(payload.query);
          return route.fulfill({ json: result });
        }
        commands.push(payload.request.command);
        return route.fulfill({
          json: { id: fake.id, invitation: { status: 'accepted', recipient: fake.email } },
        });
      }
      return req.method() === 'GET' ? route.continue() : route.abort();
    });
    const button = (name, container = page) => container.getByRole('button', { name, exact: true });
    const side = (tab) => page.locator('nav button').filter({ hasText: tab }).click();
    const dialog = page.getByRole('dialog');
    const shot = async (n) => {
      if (process.env.ERP_UI_CHECK_DIR)
        await page.screenshot({
          path: require('node:path').join(
            process.env.ERP_UI_CHECK_DIR,
            'subscriber-ops-' + n + '.png',
          ),
        });
    };
    await page.goto('http://127.0.0.1:4867/');
    await page.getByRole('heading', { name: 'Platform overview' }).waitFor();
    await shot('overview');
    await side('Usage & storage');
    await page.locator('progress').waitFor();
    await shot('usage');
    await page.locator('.org').first().click();
    await dialog.getByText(/3.0 KiB estimated/).waitFor();
    await button('Change sign-in email', dialog).click();
    await dialog.locator('[name=newEmail]').fill('new@example.invalid');
    await dialog.locator('[name=reason]').fill('Owner request');
    await button('Change sign-in email', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).action, 'changeEmail');
    await side('Security');
    await button('Send reset').click();
    await dialog.locator('[name=reason]').fill('Owner request');
    await button('Send password reset', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(commands.at(-1), {
      action: 'reset',
      id: fake.id,
      version: 2,
      reason: 'Owner request',
    });
    await side('Support');
    await button('Resolve').click();
    await dialog.locator('[name=resolution]').fill('Confirmed');
    await button('Resolve ticket', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).ticketId, event.id);
    await side('Reports');
    await page.getByText('2026-12', { exact: true }).waitFor();
    await side('Businesses');
    await button('Create business').click();
    await shot('edition');
    await dialog.getByRole('radio', { name: /Malaysia/ }).check();
    await button('Continue', dialog).click();
    await shot('business');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await shot('mobile');
    await button('Cancel', dialog).click();
    for (const tab of [
      'Security',
      'Usage & storage',
      'Payments',
      'Reports',
      'Settings',
      'Editions',
      'Overview',
    ]) {
      await button('Open menu').click();
      await side(tab);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        tab + ' overflows',
      );
    }
    assert.ok(queries.some((q) => q.view === 'usage' && q.target === fake.id));
    assert.deepEqual(errors, []);
    process.stdout.write(
      'Synthetic desktop and mobile operations checks passed. No live writes.\n',
    );
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  process.stderr.write(String(e).slice(0, 850));
  process.exitCode = 1;
});
