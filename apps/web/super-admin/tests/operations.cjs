const assistantOnly = process.argv.includes('--local-assistant');
const clientCheck = process.argv.includes('--workspace') ? require('./client-workspace.cjs') : null;
const testOrigin = process.argv.includes('--candidate')
  ? 'http://127.0.0.1:49767'
  : assistantOnly
    ? 'http://127.0.0.1:3776'
    : 'http://127.0.0.1:4867';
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
    uploadsPaused: false,
    staffPaused: false,
    pausedMembers: 0,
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
  settingsVersion: 0,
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
      storageMiB: 19073,
      version: 1,
    },
    {
      name: 'Agency Custom',
      monthly: '950.00',
      yearly: '9500.00',
      seats: 25,
      branches: 5,
      storageMiB: 50000,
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
    alerts: 1,
    paused: 0,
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
    let delegate = false;
    let modelCalls = 0;
    const threads = new Map();
    let expired = false;
    const testPanel = {
      role: 'Owner',
      name: 'Owner',
      dbMs: 36,
      checkedAt: '2026-12-12T14:00:00Z',
      team: [
        {
          userId: randomUUID(),
          name: 'Test delegate',
          email: 'team@example.invalid',
          role: 'Support executive',
          version: 1,
          paused: false,
        },
      ],
      records: [],
      clients: [],
      history: [],
      methods: [],
      tickets: [],
      more: false,
    };
    const commands = [],
      queries = [],
      errors = [];
    const member = { id: randomUUID(), name: 'Test staff', paused: false };
    const history = {
      ...event,
      action: 'capacity',
      detail: '10 staff → 12 staff · Increase for peak season',
    };
    page.on('pageerror', (e) => errors.push(e.name));
    page.setDefaultTimeout(clientCheck ? 18000 : 5000);
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== testOrigin) return route.abort();
      if (url.pathname === '/api/control') {
        const payload = req.postDataJSON();
        if (clientCheck && payload.action === 'workspace')
          return route.fulfill({ json: clientCheck.respond(payload.request, fake.id) });
        if (payload.action === 'localHistory') {
          assert.equal(delegate, false);
          const cmd = payload.command;
          if (cmd.op === 'list')
            return route.fulfill({ json: { status: 'ok', chats: [...threads.values()] } });
          assert.equal(cmd.op, 'append');
          const row = threads.get(cmd.id) ?? {
            id: cmd.id,
            revision: 0,
            title: 'Sample operator chat',
            archived: false,
            pinned: false,
            updated: new Date().toISOString(),
            turns: [],
          };
          assert.equal(cmd.revision, row.revision);
          row.turns.push(cmd.turn);
          row.revision++;
          threads.set(cmd.id, row);
          return route.fulfill({ json: { status: 'ok', chats: [row] } });
        }
        if (payload.action === 'localConversation') {
          modelCalls++;
          assert.equal(delegate, false);
          assert.deepEqual(payload.turn.words, ['how', 'many', 'requests', 'are', 'open']);
          return route.fulfill({ json: { result: { topic: 'support', ms: 1234 } } });
        }
        if (payload.action === 'localBriefing') {
          assert.equal(delegate, false);
          assert.ok(!Object.hasOwn(payload, 'recipient'));
          return route.fulfill({
            json: {
              schedule: payload.schedule ?? { BD: [], MY: [], Admin: [] },
              running: true,
              last: { BD: null, MY: null, Admin: null },
            },
          });
        }
        if (payload.action === 'sessionStatus' && expired)
          return route.fulfill({ status: 401, json: { error: 'Sign in to continue.' } });
        if (payload.action === 'sessionStatus')
          return route.fulfill({ json: { remainingMs: 1800000 } });
        if (payload.action === 'monitor' || (delegate && payload.action === 'overview'))
          return route.fulfill({
            json: {
              panel: testPanel,
              latency: 79,
              authMs: 68,
              outages: 0,
              uptime: 3000,
              snapshot: {
                heartbeat: testPanel.checkedAt,
                started: testPanel.checkedAt,
                siteMs: 15,
                changes: [],
                provider: {
                  checkedAt: testPanel.checkedAt,
                  status: 'empty',
                  latest: null,
                  completed: 0,
                  pitr: false,
                  windowStart: null,
                  windowEnd: null,
                },
              },
            },
          });
        if (payload.action === 'securityStatus')
          return route.fulfill({
            json: {
              factors: 1,
              active: [{ current: true, id: randomUUID(), started: Date.now(), last: Date.now() }],
              log: [{ time: Date.now(), event: 'Signed in with MFA' }],
            },
          });
        if (payload.action === 'overview') {
          queries.push(payload.query);
          if (payload.query.view === 'capacityStaff')
            return route.fulfill({
              json: { ...result, staffPage: { total: 1, members: [member] } },
            });
          if (payload.query.view === 'capacityHistory')
            return route.fulfill({ json: { ...result, events: [history] } });
          return route.fulfill({ json: result });
        }
        if (payload.action === 'countrySupport') {
          assert.equal(payload.command.mode, 'list');
          return route.fulfill({ json: { connected: true, cases: [] } });
        }
        assert.equal(payload.action, 'commit');
        commands.push(payload.request.command);
        const command = payload.request.command;
        if (command.action === 'teamChange') {
          assert.equal(command.userId, testPanel.team[0].userId);
          Object.assign(testPanel.team[0], {
            paused: command.paused,
            role: command.role,
            version: 2,
          });
          return route.fulfill({ json: { id: randomUUID() } });
        }
        if (command.action === 'backupEvidence') {
          testPanel.records.push({ ...command, actor: 'Test delegate' });
          return route.fulfill({ json: { id: randomUUID() } });
        }
        if (command.action === 'settings') {
          assert.equal(command.version, result.settingsVersion);
          result.preferences = command.preferences;
          result.settingsVersion++;
          result.revisions = [
            {
              version: result.settingsVersion,
              reason: command.reason,
              actor: 'Test Operator',
              at: '2026-12-15T07:00:00Z',
              preferences: command.preferences,
            },
            ...(result.revisions ?? []),
          ];
          return route.fulfill({ json: { id: null } });
        }
        if (command.action === 'checkDelivery')
          return route.fulfill({ json: { providerReady: true } });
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
    await page.goto(testOrigin + '/');
    await page.getByRole('heading', { name: 'Platform overview' }).waitFor();
    if (clientCheck) {
      await clientCheck.check({ page, dialog, button, side });
      assert.deepEqual(errors, []);
      return;
    }
    if (assistantOnly) {
      const card = page
        .locator('details')
        .filter({ hasText: 'Seri AI · Subscriber overview' })
        .first();
      await card.locator('summary').first().click();
      await card.getByRole('button', { name: 'Active businesses', exact: true }).click();
      await card
        .locator('[data-figure]')
        .filter({ hasText: 'Active businesses' })
        .locator('dd')
        .filter({ hasText: /^1 of 1$/ })
        .waitFor();
      await card.getByRole('button', { name: 'Subscription health', exact: true }).click();
      await card
        .locator('[data-figure]')
        .filter({ hasText: 'Suspended' })
        .locator('dd')
        .filter({ hasText: /^0$/ })
        .waitFor();
      await card.getByRole('button', { name: 'Subscription trend', exact: true }).click();
      await card
        .getByText(/Two monthly summaries|Latest dashboard months/)
        .first()
        .waitFor();
      await card.getByLabel('Ask about subscriptions').fill('How many are unpaid?');
      await card.getByRole('button', { name: 'Ask', exact: true }).click();
      await card.getByText(/Businesses with unpaid balances/).waitFor();
      assert.equal(await card.getByText(/Qwen3 1.7B/).count(), 0);
      await card.getByLabel('Ask about subscriptions').fill('How many requests are open?');
      await card.getByRole('button', { name: 'Ask', exact: true }).click();
      await card.getByText(/Open console support tickets/).waitFor();
      assert.equal(modelCalls, 0, 'Known admin questions use the instant path');
      await card.getByRole('button', { name: 'Top plans', exact: true }).click();
      await card
        .locator('[data-figure]')
        .filter({ hasText: 'Starter' })
        .locator('dd')
        .filter({ hasText: /^1$/ })
        .waitFor();
      await card.getByRole('button', { name: 'Risk review', exact: true }).click();
      await card
        .locator('[data-figure]')
        .filter({ hasText: 'Businesses near storage limit' })
        .locator('dd')
        .filter({ hasText: /^1$/ })
        .waitFor();
      await card.getByRole('button', { name: 'Daily priorities', exact: true }).click();
      await card.getByText(/Check storage for 1/).waitFor();
      await card.getByRole('button', { name: 'Helpful', exact: true }).click();
      await card.getByText('Marked helpful for this answer.').waitFor();
      await card.getByRole('button', { name: 'Refine answer', exact: true }).click();
      assert.equal(
        await card.getByLabel('Ask about subscriptions').inputValue(),
        'Daily priorities',
      );
      const thread = card.locator('[data-seri-history]');
      await thread
        .locator('[data-seri-question]')
        .filter({ hasText: 'How many are unpaid?' })
        .waitFor();
      await card.locator('summary').filter({ hasText: 'Conversation ·' }).click();
      await card.getByLabel('Find previous messages').fill('requests are open');
      assert.equal(await thread.locator('article').count(), 1);
      await card.getByLabel('Find previous messages').fill('');
      await card.getByLabel('Ask about subscriptions').fill('Where do I invite an admin?');
      await card.getByRole('button', { name: 'Ask', exact: true }).click();
      await card.getByText(/administrator list to invite/).waitFor();
      await card.getByLabel('Ask about subscriptions').fill('Draft a management summary');
      await card.getByRole('button', { name: 'Ask', exact: true }).click();
      await card.locator('[role=status] [data-figure]').filter({ hasText: 'Suspended' }).waitFor();
      await card.getByText('Daily briefing and email preview').click();
      await card.getByRole('button', { name: 'Preview briefing' }).click();
      await card.getByText('Daily subscriber briefing').waitFor();
      assert.equal(await card.getByText('Tickets today').count(), 0);
      await card.getByText('Test email delivery', { exact: true }).click();
      await card.getByText('Local worker online').waitFor();
      await card
        .locator('fieldset')
        .filter({ hasText: 'Dhaka' })
        .getByRole('checkbox', { name: '09:00' })
        .check();
      await card.getByRole('button', { name: 'Save email times' }).click();
      await card.getByText('Schedule saved.').waitFor();
      await card.getByRole('button', { name: 'Turn all off' }).click();
      await card
        .locator('fieldset')
        .filter({ hasText: 'Dhaka' })
        .getByRole('checkbox', { name: '09:00', checked: false })
        .waitFor();
      await card.getByText('Assistant settings', { exact: true }).click();
      await card.getByText(/questions this session/).waitFor();
      await card.getByRole('button', { name: 'Expand chat' }).click();
      await card.getByRole('button', { name: 'Collapse chat' }).press('Escape');
      await card.getByRole('button', { name: 'Expand chat' }).waitFor();
      await card.getByRole('button', { name: 'New chat' }).click();
      await card.getByRole('button', { name: 'History', exact: true }).click();
      await card.getByLabel('Search all chats').fill('requests are open');
      await card.getByText('Sample operator chat', { exact: true }).click();
      await thread
        .locator('[data-seri-question]')
        .filter({ hasText: 'How many are unpaid?' })
        .waitFor();
      assert.equal(threads.size, 1);
      Object.assign(testPanel, {
        role: 'Auditor',
        name: 'Test auditor',
        clients: [fake],
        team: [],
      });
      delegate = true;
      await page.reload();
      await page.getByRole('heading', { name: testPanel.name }).waitFor();
      assert.equal(await page.getByText(/Seri AI/).count(), 0);
      assert.deepEqual(errors, []);
      process.stdout.write('Subscriber overview, preview and delegated isolation passed.\n');
      return;
    }
    await shot('overview');
    await side('Usage & storage');
    await page.locator('progress').waitFor();
    await shot('usage');
    await page.getByText('Files 92%').waitFor();
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/control') &&
          res.request().postDataJSON().query?.filter === 'Capacity alerts',
      ),
      page.locator('.metrics button').filter({ hasText: 'Capacity alerts' }).click(),
    ]);
    await button('Manage capacity').click();
    assert.equal(await dialog.getByText(fake.name, { exact: true }).count(), 1);
    await dialog.getByLabel('Staff limit').fill('3');
    await dialog.getByLabel('Reason for change').fill('Requested by agency');
    await button('Save capacity').click();
    await dialog.getByText(/Choose limits that cover/).waitFor();
    assert.equal(commands.length, 0);
    await dialog.getByLabel('Staff limit').fill('12');
    await dialog.getByLabel('Branch limit').fill('3');
    await dialog.getByLabel('File limit (GB)').fill('15');
    await dialog.getByLabel(/Pause uploads/).check();
    await dialog.getByLabel(/Pause staff access/).check();
    assert.equal(await dialog.locator('[name=price]').count(), 0);
    await shot('capacity');
    assert.equal(await dialog.getByRole('alert').count(), 0);
    await button('Save capacity').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(commands.at(-1), {
      action: 'capacity',
      id: fake.id,
      version: 2,
      seats: 12,
      branches: 3,
      storageMiB: 14305,
      uploadsPaused: true,
      staffPaused: true,
      reason: 'Requested by agency',
    });
    fake.usage.uploadsPaused = true;
    fake.usage.staffPaused = true;
    await button('Refresh').click();
    await page.getByText('Uploads paused', { exact: true }).waitFor();
    await button('Manage capacity').click();
    await dialog.getByLabel(/Pause uploads/).uncheck();
    await dialog.getByLabel(/Pause staff access/).uncheck();
    await dialog.getByLabel('Reason for change').fill('Resumed');
    await button('Save capacity').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).uploadsPaused, false);
    assert.equal(commands.at(-1).staffPaused, false);
    fake.usage.uploadsPaused = false;
    fake.usage.staffPaused = false;
    for (const paused of [true, false]) {
      member.paused = !paused;
      await button('Staff access').click();
      const name = paused ? 'Pause access' : 'Resume access';
      await button(name, dialog).click();
      await dialog.getByLabel('Reason for change').fill('Staff leave');
      await button(name, dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(commands.at(-1), {
        action: 'staffAccess',
        staffId: member.id,
        id: fake.id,
        version: 2,
        paused,
        reason: 'Staff leave',
      });
    }
    await button('Change history').click();
    await dialog.getByText(history.detail).waitFor();
    await button('Done', dialog).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Manage capacity').click();
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await shot('capacity-mobile');
    await button('Cancel', dialog).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.ok(queries.some((q) => q.target === fake.id && q.view === 'capacityHistory'));
    assert.ok(queries.some((q) => q.target === fake.id && q.view === 'capacityStaff'));
    await page.locator('.org').first().click();
    await dialog.getByText(/3.1 KB estimated/).waitFor();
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
    await side('Plans & pricing');
    const quote = page.getByRole('article', { name: 'Agency Custom' });
    const contact = new URL(
      await quote.getByRole('link', { name: 'Contact sales' }).getAttribute('href'),
    );
    assert.equal(contact.pathname, 'info@serimechan.com');
    assert.match(
      contact.searchParams.get('body'),
      /Branches:.*\r\nStaff:.*\r\nFile storage \(GB\):/,
    );
    assert.doesNotMatch(await quote.innerText(), /RM|\d/);
    assert.equal(
      await page.getByRole('heading', { name: 'Agency Custom', exact: true }).count(),
      1,
    );
    await page.getByText('20 GB', { exact: true }).waitFor();
    await button('Edit Starter').click();
    const fileLimit = dialog.getByLabel('File limit (GB)');
    assert.equal(await fileLimit.inputValue(), '20');
    await button('Save changes', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).storageMiB, 19073);
    await button('Create plan').click();
    await dialog.getByLabel('Plan name').fill('Agency Plus');
    await dialog.getByLabel('Monthly price (RM)').fill('499');
    await dialog.getByLabel('Yearly price (RM)').fill('4990');
    await fileLimit.fill('50');
    await button('Save changes', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).storageMiB, 47684);
    await side('Businesses');
    await page.locator('.org').first().click();
    await button('Edit subscription', dialog).click();
    await dialog.locator('select[name=plan]').selectOption({ label: 'Agency Custom' });
    await dialog.getByLabel('Price per cycle (RM)').fill('349');
    await dialog.getByLabel('Staff limit').fill('10');
    await dialog.getByLabel('Branch limit').fill('2');
    await fileLimit.fill('15');
    await button('Save changes', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(commands.at(-1).action, 'terms');
    assert.equal(commands.at(-1).plan, 'Agency Custom');
    assert.equal(commands.at(-1).price, '349');
    assert.equal(commands.at(-1).storageMiB, 14305);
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await side('Settings');
    const pref = page.getByRole('group', { name: 'Settings sections' });
    const prefTab = (name) => button(name, pref).click();
    const company = page.getByLabel('Company name', { exact: true });
    await company.waitFor();
    await shot('settings');
    await company.fill('Agency Services');
    await page.getByLabel('Platform name', { exact: true }).fill('Test Office');
    await prefTab('Subscriptions');
    await page.getByLabel('Trial length (days)').fill('21');
    await page.getByLabel('Default billing cycle').selectOption('Yearly');
    await prefTab('Notifications');
    await page.getByLabel('Warning threshold (%)').fill('96');
    await page.getByLabel('Reason for change').fill('Synthetic review');
    await button('Save changes').click();
    await page.getByRole('alert').filter({ hasText: 'Critical capacity' }).waitFor();
    assert.equal(result.settingsVersion, 0);
    await page.getByLabel('Warning threshold (%)').fill('75');
    await prefTab('Payments & billing');
    await page.getByLabel('Statement prefix').fill('off');
    await page.getByLabel('Card', { exact: true }).uncheck();
    await page.getByLabel('Payment instructions').fill('Use the agency code.');
    await button('Save changes').click();
    await page.getByText('Version 1', { exact: true }).waitFor();
    assert.equal(result.preferences.subscriptions.trialDays, 21);
    await prefTab('Email & delivery');
    await button('Check provider').click();
    await page.getByText(/Supabase verified this operator/).waitFor();
    await page.getByRole('switch', { name: /Invite on creation/ }).uncheck();
    await page.getByRole('switch', { name: /Allow recovery emails/ }).uncheck();
    await page.getByLabel('Reason for change').fill('Manual invitations');
    await button('Save changes').click();
    await page.getByText('Version 2', { exact: true }).waitFor();
    await prefTab('Change history');
    await button('Restore').click();
    await button('Discard').click();
    await page.reload();
    await page.locator('aside .brand').filter({ hasText: 'Test Office' }).waitFor();
    await button('Notifications').click();
    await dialog.getByText('Capacity alerts').waitFor();
    await dialog.getByText('Backup alerts').click();
    await page.getByText('None listed', { exact: true }).waitFor();
    await page.getByText('Point-in-time recovery', { exact: true }).waitFor();
    await side('Security');
    await page.getByText('Recovery paused', { exact: true }).waitFor();
    assert.equal(await button('Send reset').count(), 0);
    await side('Payments');
    await button('View statement').click();
    await dialog.getByText('OFF-MERIDIAN-TEST-20261215').waitFor();
    await dialog.getByText('Use the agency code.').waitFor();
    await shot('statement');
    await button('Close', dialog).click();
    await button('Record payment').click();
    assert.equal(await dialog.locator('select[name=method] option').count(), 4);
    await button('Cancel', dialog).click();
    await side('Settings');
    await company.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of [
      'General',
      'Subscriptions',
      'Notifications',
      'Email & delivery',
      'Payments & billing',
      'Change history',
    ]) {
      await prefTab(name);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        name + ' settings overflow',
      );
      if (name === 'General') await shot('settings-mobile');
    }
    for (const name of [
      'Admin team',
      'Sign-in & security',
      'Domains',
      'System health',
      'Backups',
    ]) {
      await prefTab(name);
      if (name === 'Admin team') await button('Invite admin').waitFor();
      if (name === 'Sign-in & security') await button('Change password').waitFor();
      if (name === 'System health') await page.getByText('36 ms transaction').waitFor();
      if (name === 'Backups') await button('Record result').waitFor();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        name + ' overflows at 390',
      );
      if (name === 'System health') await shot('health-mobile');
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await prefTab('Admin team');
    await button('Invite admin').click();
    await page.getByLabel('Team role').selectOption('Billing manager');
    await page
      .getByText(/Review balances, record payments and renew subscriptions. No accounting/)
      .waitFor();
    await shot('team');
    await button('Cancel').click();
    await button('Manage access').click();
    await page.getByLabel('Team access').selectOption('paused');
    await page.getByLabel('Access change reason').fill('Isolated browser check');
    await button('Save access').click();
    await page.locator('.op-line .badge').filter({ hasText: 'Paused' }).waitFor();
    await prefTab('Sign-in & security');
    await button('Change password').click();
    await page.getByLabel('Current authenticator code').waitFor();
    await button('Cancel').click();
    await prefTab('Domains');
    const domain = page.getByLabel('Planned hostname · MY');
    assert.equal(await domain.inputValue(), 'my.smaccounting.com');
    await domain.fill('admin.smaccounting.com');
    await button('Save changes').click();
    await page
      .getByRole('alert')
      .filter({ hasText: /different hostname/ })
      .waitFor();
    await button('Discard').click();
    await prefTab('System health');
    await page.getByText('36 ms transaction').waitFor();
    await page.getByText('Monitoring', { exact: true }).waitFor();
    const exported = page.waitForEvent('download');
    await button('Export status').click();
    const download = await exported;
    const statusReport = JSON.parse(
      await require('node:fs/promises').readFile(await download.path(), 'utf8'),
    );
    assert.equal(statusReport.checks.worker, true);
    assert.equal(statusReport.providerStatus, 'None listed');
    assert.ok(!JSON.stringify(statusReport).includes('Test staff'));
    await shot('health');
    await prefTab('Backups');
    await button('Record result').waitFor();
    assert.equal(await page.getByText('No evidence', { exact: true }).count(), 3);
    await button('Record result').click();
    await page.getByLabel('Job type').selectOption('Restore drill');
    await page.getByLabel('Completed · local time').fill('2025-01-01T15:00');
    await page.getByLabel('Job reference').fill('Synthetic-821');
    await button('Save evidence').click();
    await page.getByText('Overdue', { exact: true }).waitFor();
    await shot('backups');
    await page.getByLabel('Minimum retention · days').fill('15');
    await prefTab('Domains');
    await domain.fill('my.test.example');
    await prefTab('Sign-in & security');
    await page.getByLabel(/Console idle timeout/).fill('25');
    await page.getByLabel('Reason for change').fill('Verify new preference fields');
    await button('Save changes').click();
    await page.getByText('No pending changes', { exact: true }).waitFor();
    assert.equal(result.preferences.security.idleMinutes, 25);
    assert.equal(result.preferences.domains.my, 'my.test.example');
    assert.equal(result.preferences.backups.retentionDays, 15);
    delegate = true;
    Object.assign(testPanel, { role: 'Auditor', name: 'Test auditor', clients: [fake], team: [] });
    await page.reload();
    await page.getByRole('heading', { name: 'Test auditor' }).waitFor();
    assert.equal(await button('Invite admin').count(), 0);
    assert.equal(await button('Record result').count(), 0);
    assert.equal(await page.locator('nav').count(), 0);
    expired = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await button('Sign in').waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Test auditor' }).count(), 0);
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
