// Local synthetic profiles only. No save or post calls. For posting use ../integration/agent-centre.sql.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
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
    const go = async (path) => {
      await p.goto(origin + root + path, { waitUntil: 'domcontentloaded' });
    };
    const companyPath = '/master-entry/agent';
    const centre = p
      .locator('.agent-centre')
      .filter({ has: p.getByRole('navigation', { name: 'Agent sections' }) });
    const btn = (name) => p.getByRole('button', { name, exact: true });
    const link = (name) => centre.getByRole('link', { name, exact: true });
    const check = async () => {
      await p.evaluate(() => document.fonts.ready);
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Agent width',
      );
    };
    p.on('response', (r) => {
      const u = new URL(r.url());
      if (u.pathname.includes('/api/erp/') && r.status() >= 400)
        process.stdout.write(
          'HTTP ' + r.status() + ' ' + u.pathname.split('/').slice(0, 6).join('/') + '\n',
        );
    });
    const tag = bd ? 'BD' : 'MY';
    const photo = async (label) => {
      if (process.env.PAY_QA)
        await p.screenshot({ path: process.env.PAY_QA + '/' + tag + '-agent-' + label + '.png' });
    };
    await go(companyPath);
    await btn('Add agent').waitFor();
    await p.locator('.agent-centre table').waitFor();
    await photo('list');
    const open = p
      .locator('.agent-centre')
      .getByRole('link', { name: 'Open', exact: true })
      .first();
    if (bd && (await open.count()) === 0) {
      // UI fixture only. No data writes. Agent commands are tested in the disposable PostgreSQL tests.
      const id = '01937000-0000-7000-8000-000000001222';
      const actor = '01937000-0000-7000-8000-000000001333';
      const agent = {
        id,
        code: 'AGENTQA',
        kind: 'agent',
        name: 'Synthetic agency',
        active: true,
        creditLimit: '10000',
        outstanding: '600',
        overdue: '0',
        availableCredit: '9400',
        applicableCredits: '0',
        termsDays: 15,
        phone: null,
      };
      const summary = {
        agent: id,
        actor,
        today: '2026-12-28',
        version: 0,
        rule: 'open',
        held: false,
        canReview: true,
        canManage: true,
        request: null,
        sales: '3500',
        received: '2900',
        profit: '700',
        lastPayment: null,
        serviceSales: '0',
        serviceDue: '0',
        serviceReceived: '0',
        more: false,
        entries: [],
      };
      // BD batches local read operations in a Next action. Only adapt the test browser's
      // response for a nonexistent agent. Never send a write through this fixture.
      let observedMissingAgent = false;
      await p.route(origin + '/workspace/**', async (route) => {
        const req = route.request();
        const body = req.postData();
        if (
          req.method() !== 'POST' ||
          (!body?.includes('travel/ticketing/lookups') &&
            !body?.includes('business/controls/collections'))
        )
          return route.fallback();
        const args = JSON.parse(body);
        const inputs = [].concat(args[1]);
        if (!inputs.every((i) => i.method === 'GET')) return route.fallback();
        const res = await route.fetch();
        const content = (await res.text())
          .split('\n')
          .map((line) => {
            if (!line.startsWith('1:')) return line;
            const original = JSON.parse(line.slice(2));
            const batch = [].concat(original);
            for (const [index, input] of inputs.entries()) {
              const row = batch[index];
              if (
                input.path === 'travel/ticketing/lookups' &&
                row.ok &&
                Array.isArray(row.data?.customers)
              ) {
                row.data.customers.unshift(agent);
              }
              if (
                input.path === 'business/controls/collections' &&
                input.parameters?.agent === id
              ) {
                assert.equal(row.ok, false);
                assert.equal(row.status, 403);
                assert.equal(row.code, 'EXPENSE_REQUEST');
                observedMissingAgent = true;
                batch[index] = { ok: true, data: summary };
              }
            }
            return '1:' + JSON.stringify(Array.isArray(original) ? batch : batch[0]);
          })
          .join('\n');
        await route.fulfill({ response: res, body: content });
      });
      await p.reload();
      await open.waitFor();
      await open.click();
      await centre.getByText('Credit controls', { exact: true }).waitFor();
      assert.ok(observedMissingAgent);
      process.stdout.write(
        'BD rendered empty directory. Tested synthetic profile in browser only.\n',
      );
    } else await open.click();
    await centre.waitFor();
    await photo('initial');
    await centre.getByText('Credit controls', { exact: true }).waitFor();
    await check();
    await photo('desktop');
    await p.setViewportSize({ width: 390, height: 844 });
    await check();
    await photo('phone');
    await p.setViewportSize({ width: 1366, height: 800 });
    const profile = p.url();
    await centre.getByLabel('New sales').selectOption('suspended');
    await expect(btn('Save restriction')).toBeDisabled();
    await centre.getByLabel('Reason', { exact: true }).fill('Test control, do not submit');
    await expect(btn('Save restriction')).toBeEnabled();
    await centre.getByLabel('New sales').selectOption('open');
    for (const name of [
      'Sales',
      'Collections',
      'Outstanding',
      'Credits & Advances',
      'Refunds & Reissues',
      'Follow-ups',
      'Activity History',
      'Overview',
    ]) {
      const tab = centre
        .getByRole('navigation', { name: 'Agent sections' })
        .getByRole('button', { name, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-current', 'page');
      await check();
    }
    if (!bd) {
      await btn('Statement').click();
      await btn('Excel').waitFor();
      await expect(btn('Excel')).toBeEnabled({ timeout: 25000 });
      const done = p.waitForEvent('download');
      await btn('Excel').click();
      const sheet = await done;
      assert.equal(sheet.suggestedFilename(), 'agent-statement.xml');
      await sheet.delete();
      await btn('Overview').click();
    } else await expect(btn('Statement')).toBeVisible();
    await link('New Receipt').click();
    await expect(p.getByLabel('Billed customer', { exact: true })).toHaveValue(/.+/, {
      timeout: 25000,
    });
    await p.goto(profile);
    await link('Receive Voucher').click();
    await expect(p.getByRole('combobox', { name: 'Payer', exact: true })).toHaveValue('agent', {
      timeout: 25000,
    });
    const agentId = new URL(profile).searchParams.get('agent');
    assert.ok(agentId);
    assert.equal(new URL(p.url()).searchParams.get('customerId'), agentId);
    await expect(p.getByRole('combobox', { name: 'Billed customer', exact: true })).toHaveAttribute(
      'data-selected-value',
      agentId,
      { timeout: 25000 },
    );
    await p.goto(profile);
    await link('Receive Advance').click();
    await p.waitForURL(/\/credits\?receive=advance&party=/);
    await p.goto(profile);
    await btn('Edit Agent').click();
    await btn('Close').waitFor();
    await btn('Close').click();
    // Finish in-flight fixture reads before disposing the BD request context.
    await p.unrouteAll({ behavior: 'wait' });
    assert.deepEqual(failures, []);
    process.stdout.write(tag + ' agent tabs, actions, responsive layout passed\n');
    await p.close();
  }
} finally {
  await browser.close();
}
