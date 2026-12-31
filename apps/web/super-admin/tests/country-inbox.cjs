// Browser-only test of the local inbox. The test server has no operator credentials.
// All API calls are fulfilled in memory. Never run this against the installed console.
const assert = require('node:assert/strict');
const { chromium } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const origin = 'http://127.0.0.1:3776';

async function trial(browser, role) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 850 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name + ' ' + error.message.slice(0, 80)));
  const panel = {
    role,
    idleMinutes: 5,
    name: 'Isolated test',
    checkedAt: new Date().toISOString(),
    team: [],
    records: [],
    clients: [],
    history: [],
    tickets: [],
    methods: [],
    more: false,
  };
  const ticket = {
    id: randomUUID(),
    code: 'SUP-2026-000001',
    status: 'Open',
    title: 'Synthetic request',
    priority: 'High',
    updatedAt: panel.checkedAt,
    posts: [{ from: 'Staff', at: panel.checkedAt, body: 'Example ticket' }],
    notes: [],
  };
  const actions = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/control') {
      const input = request.postDataJSON();
      if (input.action === 'securityStatus')
        return route.fulfill({ json: { active: [], log: [] } });
      if (input.action === 'sessionStatus') return route.fulfill({ json: { remainingMs: 290000 } });
      if (input.action === 'countrySupport') {
        actions.push(input.country + '-' + input.command.mode);
        const command = input.command;
        if (input.country === 'MY') return route.fulfill({ json: { connected: false } });
        if (command.mode !== 'list' && command.ticket !== ticket.id)
          return route.fulfill({ status: 400, json: { error: 'Bad target' } });
        if (command.mode === 'reply')
          ticket.posts.push({ from: 'Support', at: panel.checkedAt, body: command.body });
        if (command.mode === 'note') ticket.notes.push({ at: panel.checkedAt, body: command.body });
        if (command.mode === 'status') ticket.status = command.status;
        return route.fulfill({ json: { connected: true, cases: [ticket] } });
      }
      return route.fulfill({ json: { panel } });
    }
    if (url.pathname.startsWith('/api/')) return route.abort();
    return route.continue();
  });
  try {
    await page.goto(origin);
    await page.getByText('Isolated test', { exact: true }).first().waitFor();
    const area = page.getByRole('region', { name: 'Country support' });
    if (role === 'Auditor') {
      assert.equal(await area.count(), 0);
      assert.deepEqual(actions, []);
    } else {
      await area.getByText(/MY · Inbox disconnected/).waitFor();
      await area.getByRole('button', { name: 'BD' }).click();
      await area.getByRole('button', { name: /Synthetic request/ }).click();
      await area.getByText('Example ticket').waitFor();
      await area.getByLabel('Reply to staff').fill('Synthetic reply');
      await area.getByRole('button', { name: 'Send reply' }).click();
      await area.getByText('Synthetic reply', { exact: true }).waitFor();
      await area.getByRole('checkbox').check();
      await area.getByLabel('Internal note text').fill('Internal test');
      await area.getByRole('button', { name: 'Save internal note' }).click();
      await area.getByText('Internal notes (1)').click();
      await area.getByText('Internal test', { exact: true }).waitFor();
      await area.getByRole('combobox').selectOption('Resolved');
      await area.getByText('Resolved', { exact: true }).first().waitFor();
      await area.getByRole('button', { name: 'MY' }).click();
      await area.getByText(/MY · Inbox disconnected/).waitFor();
      assert.equal(await area.getByText('Synthetic reply').count(), 0);
      assert.deepEqual(actions, [
        'MY-list',
        'BD-list',
        'BD-reply',
        'BD-note',
        'BD-status',
        'MY-list',
      ]);
    }
    assert.deepEqual(errors, []);
    process.stdout.write('Browser fixture passed for ' + role + '\n');
  } finally {
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await trial(browser, 'Support executive');
    await trial(browser, 'Auditor');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  process.stderr.write(String(err));
  process.exitCode = 1;
});
