// Drives the installed country builds in disposable qa27 namespaces. No mocked responses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { password, verificationCode } from './auth-fixture.mjs';
const require = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const ed = process.env.TEST_EDITION;
assert(['MY', 'BD'].includes(ed));
const bd = ed === 'BD',
  dir = process.env.EXPENSE_REVIEW;
const root = 'sm-control-qa27-' + ed.toLowerCase(),
  host = '127.0.0.1:' + (bd ? 4868 : 4866),
  origin = (bd ? 'http://' : 'https://') + host;
const db = 'database-1',
  internal = bd ? 4868 : 54898;
const check = () => {
  // Verify the isolated stack in one snapshot before starting any browser.
  // Do not run a burst of Docker client processes alongside other sessions.
  const names = [db, 'web', ...(bd ? ['api-1', 'identity-1', 'gateway-1'] : [])].map(
    (name) => root + '-' + name,
  );
  const format = [
    '{{.Name}}',
    '{{.Id}}',
    '{{index .Config.Labels "sm.rehearsal"}}',
    '{{.State.Running}}',
    '{{.HostConfig.NetworkMode}}',
    '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}',
    '{{json .NetworkSettings.Ports}}',
  ].join('|');
  const snapshot = execFileSync(
    'docker',
    ['inspect', '--type', 'container', '--format', format, ...names],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split('|'));
  assert.equal(snapshot.length, names.length);
  const [, id, , , , storage, ports] = snapshot[0];
  assert.match(id, /^[0-9a-f]{64}$/);
  for (const [i, [name, , label, running, network]] of snapshot.entries()) {
    assert.equal(name, '/' + names[i]);
    assert.equal(label, 'qa27');
    assert.equal(running, 'true');
    if (i !== 0) assert.equal(network, 'container:' + id);
  }
  assert.equal(storage, 'tmpfs');
  const binding = JSON.parse(ports)[internal + '/tcp'][0];
  assert.equal(binding.HostIp, '127.0.0.1');
  assert(!['4866', '4867', '4868'].includes(binding.HostPort));
  return parseInt(binding.HostPort, 10);
};
const port = check();
// Limit all browser connections to this one loopback test container. The app sees its normal Origin.
let forwarded = 0;
const proxy = createServer((req, res) => {
  if (!bd || req.headers.host !== host || !req.url.startsWith(origin + '/'))
    return res.writeHead(403).end();
  forwarded++;
  const back = request(
    {
      hostname: '127.0.0.1',
      port,
      method: req.method,
      path: req.url.slice(origin.length),
      // A reused QA proxy socket can close between a navigation and its chunks.
      // Keep browser connections independent from the upstream lifetime.
      agent: false,
      headers: { ...req.headers, connection: 'close' },
    },
    (out) => {
      const headers = { ...out.headers };
      delete headers.connection;
      delete headers['keep-alive'];
      res.writeHead(out.statusCode, headers);
      out.on('aborted', () => res.destroy());
      out.pipe(res);
    },
  );
  back.on('error', (e) => {
    if (!res.destroyed) log('QA proxy ' + req.method + ' ' + e.code);
    res.destroy();
  });
  res.on('close', () => {
    if (!res.writableEnded) back.destroy();
  });
  req.pipe(back);
});
proxy.on('connect', (req, client, head) => {
  if (bd || req.url !== host) return client.destroy();
  const back = connect(port, '127.0.0.1', () => {
    forwarded++;
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    back.write(head);
    back.pipe(client);
    client.pipe(back);
  });
  back.on('error', () => client.destroy());
  client.on('error', () => back.destroy());
  client.on('close', () => back.destroy());
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({
  args: ['--proxy-bypass-list=<-loopback>'],
  proxy: { server: 'http://127.0.0.1:' + proxy.address().port, bypass: '<-loopback>' },
});
const log = (s) => process.stdout.write(ed + ' ' + s + '\n');
const errors = [];
let p,
  base,
  stage = 'sign-in',
  username,
  otp;
const cap = async (label) => {
  if (!(await p.locator('dialog code').count()))
    await p.screenshot({ path: join(dir, ed + '-qa-' + label + '.png') });
};
const btn = (name) => p.getByRole('button', { name, exact: true }).first();
const field = (name) => p.getByLabel(name, { exact: true }).first();
const text = (name) => p.getByText(name, { exact: true }).first();
const contains = async (s) =>
  expect(p.locator('main').first()).toContainText(s, { timeout: 12500 });
async function openWorkspace(rev, observe) {
  const username = bd
    ? rev
      ? 'bd-voucher-reviewer-1'
      : 'bd-admin'
    : rev
      ? 'checker'
      : 'administrator';
  const pass = bd
    ? rev
      ? process.env.HQ_CHECKER_PASSWORD
      : process.env.HQ_ADMIN_PASSWORD
    : password;
  let otp;
  if (bd && !observe) {
    process.env.BD_TEST_PROFILE = 'voucher-rehearsal';
    process.env.BD_TEST_DIR = join(dir, 'bangladesh-development-voucher-rehearsal');
    mkdirSync(process.env.BD_TEST_DIR, { recursive: true });
    otp = require('./bangladesh/tests/rehearsal-factor.cjs')(username, pass);
  }
  const p = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1500, height: 1000 },
  });
  observe?.(p);
  const btn = (name) => p.getByRole('button', { name, exact: true }).first();
  const field = (name) => p.getByLabel(name, { exact: true }).first();
  p.setDefaultTimeout(40000);
  p.on('requestfailed', (req) => {
    if (req.resourceType() === 'script')
      log('Script failed ' + new URL(req.url()).pathname + ' ' + req.failure()?.errorText);
  });
  p.on('pageerror', (e) => {
    errors.push(e.name);
    log(
      'browser error ' +
        e.name +
        ' ' +
        String(e.stack)
          .replace(/\?[^\s)]*/g, '')
          .slice(0, 420),
    );
  });
  p.on('response', async (r) => {
    if (r.status() >= 400) errors.push(r.status());
    if (r.status() >= 400) log('HTTP ' + r.status() + ' ' + new URL(r.url()).pathname.slice(0, 98));
    if (bd && r.request().headers()['next-action']) {
      const body = await r.text().catch(() => '');
      for (const problem of body.matchAll(/"ok":false,"status":(\d+),"code":"([A-Z_]+)"/g)) {
        errors.push(Number(problem[1]));
        log(problem[1] + ' ' + problem[2]);
      }
    }
  });
  p.on('dialog', (dialog) => dialog.accept());
  await p.goto(origin + '/sign-in');
  assert(forwarded > 0);
  assert.equal(new URL(p.url()).origin, origin);
  await field('Username or email address').fill(username);
  await field('Password').fill(pass);
  const submittedAt = performance.now();
  await btn('Sign in').click();
  await p.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  log(username + ' sign-in to workspace ' + Math.round(performance.now() - submittedAt) + 'ms');
  if (bd) {
    await btn('Company records').or(btn('UI walkthrough')).first().waitFor();
    if (await btn('Company records').isVisible()) await btn('Company records').click();
    await p.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  const companyUrl = origin + new URL(p.url()).pathname;
  await expect(p.locator('body')).toContainText('QA agency', { timeout: 16000 });
  log(username + ' signed in to test company');
  return { page: p, companyUrl, username, otp };
}
async function login(rev = false) {
  ({ page: p, companyUrl: base, username, otp } = await openWorkspace(rev));
}
// Every participant gets a separate browser context, independent cookies and query client.
// Exercise real Next navigation and the protected reporting path on fresh page loads.
async function concurrentReaders(navigate = false) {
  const measurements = new Map();
  const generations = new Set();
  const roundTimes = [];
  const jobs = Array.from({ length: navigate ? 2 : 4 }, async (_, index) => {
    const start = performance.now();
    let label = 'login';
    const observe = (page) => {
      const times = new WeakMap();
      page.on('request', (req) => times.set(req, performance.now()));
      page.on('requestfinished', (req) => {
        if (!['document', 'fetch', 'xhr'].includes(req.resourceType())) return;
        const since = times.get(req);
        if (since !== undefined) roundTimes.push(Math.round(performance.now() - since));
      });
    };
    const lap = (name, since) => {
      const ms = Math.round(performance.now() - since);
      const list = measurements.get(name) ?? [];
      measurements.set(name, [...list, ms]);
      log('session ' + (index + 1) + ' ' + name + ' ' + ms + 'ms');
    };
    try {
      const { page, companyUrl } = await openWorkspace(index % 2 === 1, observe);
      const cookie = (await page.context().cookies()).find((c) =>
        ['erp-bd-ui-workspace', '__Host-erp-workspace'].includes(c.name),
      );
      assert(cookie?.httpOnly && cookie.value && !generations.has(cookie.value));
      generations.add(cookie.value);
      lap(label, start);
      const pathList =
        index % 2 === 1
          ? navigate
            ? ['credits', '', 'credits']
            : ['credits', 'credits', 'credits']
          : ['collections', 'credits', 'daily-cash'];
      for (const [round, path] of pathList.entries()) {
        label = path + ' ' + round;
        const since = performance.now();
        const url = companyUrl + (path ? '/' + path : '');
        if (navigate) {
          const link = page
            .locator('#workspace-navigation a[href="' + new URL(url).pathname + '"]')
            .last();
          await link.waitFor({ state: 'attached', timeout: 8000 });
          if (!(await link.isVisible()))
            await link.locator('xpath=ancestor::details[1]/summary').click();
          await link.click();
          await page.waitForURL(url);
        } else await page.goto(url, { waitUntil: 'domcontentloaded' });
        if (!path)
          await page
            .getByRole('heading', { name: 'Dashboard', exact: true })
            .first()
            .waitFor({ timeout: 14000 });
        else if (path === 'credits')
          await page
            .getByText('Credit history', { exact: true })
            .first()
            .waitFor({ timeout: 14000 });
        else await page.locator('.ctl-stats').waitFor({ timeout: 14000 });
        await expect(page.locator('body')).toContainText('QA agency');
        await expect(page.locator('body')).not.toContainText(
          /Service unavailable|Too many requests|Company records unavailable/i,
        );
        lap(path || 'dashboard', since);
      }
      if (navigate) {
        await page.waitForTimeout(8000);
        await expect(page.locator('body')).not.toContainText(
          /Service unavailable|Too many requests|Company records unavailable/i,
        );
        await expect(page.locator('[title="Staff chat · reconnecting"]')).toHaveCount(0);
      }
    } catch (error) {
      log(
        'session ' +
          (index + 1) +
          ' failed on ' +
          label +
          ' ' +
          String(error.message).split('\n')[0].slice(0, 100),
      );
      throw error;
    }
  });
  const results = await Promise.allSettled(jobs);
  for (const [name, values] of [...measurements, ['HTTP', roundTimes]]) {
    values.sort((a, b) => a - b);
    log(
      name +
        ' n=' +
        values.length +
        ' p50=' +
        values[Math.ceil(values.length / 2) - 1] +
        'ms p95=' +
        values[Math.ceil(values.length * 0.95) - 1] +
        'ms',
    );
  }
  log('Failures ' + JSON.stringify(errors));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, jobs.length);
  assert.equal(generations.size, jobs.length);
  assert.deepEqual(errors, []);
}

async function go(key) {
  stage = key;
  await p.goto(base + '/' + key);
  if (['daily-cash', 'collections', 'fixed-assets', 'profit-leakage'].includes(key))
    await p.locator('.ctl-stats').waitFor();
}
async function submit(name, success = 'Saved') {
  stage = name;
  const b = btn(name);
  let start = Date.now();
  await b.click();
  const dialog = p.locator('dialog[open]').first();
  await Promise.race([dialog.waitFor(), text(success).waitFor(), p.waitForTimeout(1400)]).catch(
    () => {},
  );
  if (await dialog.isVisible()) {
    const input = field('Verification code');
    await btn('Set up authenticator').or(input).first().waitFor();
    let seed;
    if (!(await input.isVisible())) {
      await btn('Set up authenticator').click();
      seed = await dialog.locator('code').innerText();
    }
    await input.fill(bd ? otp(seed) : verificationCode);
    await btn('Verify').click();
    await dialog.waitFor({ state: 'detached' });
    await p.waitForTimeout(500);
    start = Date.now();
    await b.click();
  }
  if (name === 'Save & Post') await p.waitForURL(/\/journals\/[a-f0-9-]+$/, { timeout: 65000 });
  else await text(success).waitFor();
  log(name + ' confirmed in ' + (Date.now() - start) + ' ms');
  await p.waitForTimeout(380);
}
async function describe() {
  log(
    await p
      .locator('main')
      .first()
      .evaluate((m) =>
        [...m.querySelectorAll('button,input,select,textarea')]
          .filter((e) => e.offsetWidth)
          .map((e) =>
            [
              e.tagName[0],
              e.innerText?.slice(0, 30) ||
                e.getAttribute('aria-label') ||
                e.labels?.[0]?.innerText.slice(0, 25) ||
                e.placeholder ||
                e.name,
            ].join(':'),
          )
          .join(' | ')
          .slice(-1120),
      ),
  );
}
async function pick(name, code) {
  const input = field(name);
  await input.fill(code);
  await input.press('ArrowDown');
  await p.getByRole('option').filter({ hasText: code }).first().click({ timeout: 10000 });
}

async function register() {
  await go('credits');
  await text('Credit history').waitFor({ timeout: 14000 });
}
async function selectOption(label, name, idx = 0) {
  stage = 'Select ' + label;
  const input = p
    .locator('.credit-grid label')
    .filter({ hasText: label })
    .locator('select')
    .nth(idx);
  const option = input
    .locator('option')
    .filter({ hasText: new RegExp('^' + name) })
    .first();
  await option.waitFor({ state: 'attached', timeout: 7500 });
  await input.selectOption(await option.getAttribute('value'));
}
async function amount(name, value, idx = 0) {
  stage = name;
  const control = p.getByLabel(name, { exact: true }).nth(idx);
  await control.fill(value);
  await control.press('Tab');
}
// Only the administrator submits. The reviewer can see actionable return
// requests, never the administrator's advance history or payment controls.
async function concurrentPayment() {
  const [, reviewer] = await Promise.all([login(), openWorkspace(true, () => {})]);
  assert.equal(reviewer.companyUrl, base);
  assert.notEqual(reviewer.page.context(), p.context());
  const readCredits = async () => {
    await reviewer.page.goto(base + '/credits', { waitUntil: 'domcontentloaded' });
    await reviewer.page
      .getByText('Credit history', { exact: true })
      .first()
      .waitFor({ timeout: 14000 });
  };
  await readCredits();
  const observation = async () => {
    await btn('Save & Post').waitFor({ state: 'visible' });
    await readCredits();
  };
  const results = await Promise.allSettled([observation(), work('receive')]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  await readCredits();
  await expect(reviewer.page.locator('main').first()).not.toContainText('Advance Received');
  await expect(reviewer.page.getByRole('button', { name: 'New advance' })).toHaveCount(0);
  log('Reviewer checked the register without exposing restricted balances');
  await work('impact');
}
async function work(action) {
  stage = action;
  if (action === 'receive') {
    await go('collections');
    await contains('260.00');
    await p
      .locator('tr')
      .filter({ hasText: 'TR-2026-000001' })
      .getByRole('button')
      .first()
      .click({ timeout: 6500 });
    await p.getByText('Collect from receipt', { exact: false }).first().click({ timeout: 6500 });
    await btn('Receive payment').click();
    await p.waitForTimeout(1300);
    await pick('Receiving account 1', bd ? '1121' : '1011');
    await amount('Payment amount 1', '200');
    await btn('Add payment').click();
    await field('Payment method 2').selectOption('bank');
    await pick('Receiving account 2', bd ? '1122' : '1110');
    await field('Payment reference 2').fill('QA receipt bank');
    await amount('Payment amount 2', '160');
    await contains('Extra · 100.00');
    await contains('Due after · 0.00');
    await cap('excess');
    const started = performance.now();
    await btn('Save & Post').click();
    // The button changes its name to Posting… before the payment has settled.
    await expect(p.locator('main').first()).toContainText('360.00 received', { timeout: 30000 });
    await contains('100.00 added to credit');
    log('Payment confirmed within ' + Math.round(performance.now() - started) + 'ms');
    await cap('posted');
    await register();
    await contains('Advance Received');
    await contains('100.00');
    await cap('balance');
  } else if (action === 'impact' || action === 'consumed') {
    await register();
    await p.getByRole('link', { name: 'TR-2026-000001', exact: true }).first().click();
    const totals = p.locator('.receipt-totals');
    await expect(totals).toContainText('1,100.00', { timeout: 15000 });
    await expect(totals.locator('[data-tone=credit]')).toContainText(
      action === 'impact' ? '100.00 CR' : '0.00',
    );
    await expect(totals.locator('[data-tone=clear]')).toContainText('0.00');
    const payments = p.locator('[aria-label="Posted collections"]');
    const bank = payments.locator('tbody tr').filter({ hasText: 'QA receipt bank' });
    await expect(bank.locator('td.amount')).toHaveText(['160.00', '60.00', '+100.00']);
    await expect(payments.locator('tfoot tr:first-child .amount')).toHaveText([
      '1,100.00',
      '1,000.00',
      '100.00',
    ]);
    if (action === 'consumed') {
      await expect(totals).toContainText('Credit returned');
      await expect(totals).toContainText('1,040.00');
      await expect(payments.locator('tfoot tr:last-child .amount')).toHaveText('1,040.00');
      await btn('Refresh').click();
      const layout = await payments.evaluate((region) => {
        const credit = region.querySelector('thead th:nth-last-child(2)');
        const actions = region.querySelector('thead .receipt-actions-column');
        return {
          visible: credit.getBoundingClientRect().right <= actions.getBoundingClientRect().left + 1,
          width: region.clientWidth,
          content: region.scrollWidth,
        };
      });
      assert(layout.visible, 'Actions must not overlap the credit amount');
      log('Payments layout ' + layout.content + ' / ' + layout.width);
      await cap('settled');
      const movement = payments.locator('.credit-movement').filter({ hasText: 'Credit Returned' });
      await expect(movement).toContainText('−60.00');
      await expect(movement).toContainText('QA customer transfer');
      await expect(movement).toContainText('CPV-');
      await expect(movement.getByRole('link', { name: 'Journal' })).toHaveAttribute(
        'href',
        /posted\//,
      );
      await p
        .locator('details.receipt-history > summary')
        .filter({ hasText: 'Action History' })
        .click();
      const history = p.locator('details.receipt-history [aria-label="Ticketing action history"]');
      await expect(history).toBeVisible();
      log(
        'History actions: ' +
          (await history.locator('tbody tr > :nth-child(2)').allTextContents()).join(', '),
      );
      for (const event of ['Return requested', 'Return approved', 'Credit Returned'])
        await expect(history).toContainText(event);
      await movement.getByRole('button', { name: /Print CPV-/ }).click();
      await expect(p.locator('.receipt-preview')).toContainText('Credit payment voucher');
      await expect(p.locator('.receipt-preview')).toContainText('60.00');
      await btn('Close preview').click();
    }
    await cap(action);
    await btn('Print Receipt').click();
    const preview = p.locator('.receipt-preview .a5-totals').first();
    await expect(preview).toContainText('1,100.00');
    await expect(preview).toContainText('Credit added');
    await btn('Close preview').click();
    const voucher = (await bank.getByRole('link').first().innerText()).trim();
    await payments.getByRole('button', { name: 'Print payment ' + voucher, exact: true }).click();
    await expect(p.locator('.receipt-preview')).toContainText('360.00', { timeout: 15000 });
    await expect(p.locator('.receipt-preview')).toContainText('260.00');
    await expect(p.locator('.receipt-preview')).toContainText('100.00');
    await btn('Close preview').click();
    if (action === 'impact') {
      for (const [name, section] of [
        ['Use credit', 'Apply to receipt'],
        ['Return credit', 'Request return'],
        ['Credit history', 'History · Service Example'],
      ]) {
        const href = await p.getByRole('link', { name, exact: true }).first().getAttribute('href');
        assert(href && new URL(href, base).href.startsWith(base + '/credits?party='));
        const before = p.url();
        await p.goto(new URL(href, base).href);
        await contains(section);
        await p.goto(before);
        await expect(totals).toContainText('100.00 CR', { timeout: 15000 });
      }
      await go('ticketing');
      await contains('Credit added 100.00');
      await go('master-entry/customer');
      await contains('Credit · 100.00 CR');
      await go('collections');
      await contains('100.00 available');
      await p.goto(base);
      await btn('Due List').click();
      await contains('100.00 available');
      await cap('credit-due');
    } else {
      await expect(p.locator('.receipt-credit-tools a')).toHaveCount(1);
      await expect(p.locator('.receipt-breakdown')).toBeVisible();
      await bank.getByRole('link').first().click();
      await expect(p.locator('.voucher-trace')).toContainText('CPV-', { timeout: 15000 });
      await expect(p.locator('.voucher-trace')).toContainText('Net received 300.00');
      await expect(p.locator('.voucher-trace')).toContainText('QA receipt bank');
      await expect(p.locator('.ticket-summary')).toContainText('Applied to receipts');
      await btn('Refresh').click();
      await expect(p.locator('.voucher-trace')).toContainText('Received 360.00');
      await cap('payback-voucher');
      await go('ticketing');
      await contains('Returned 60.00');
      await p.goto(base);
      await contains('Returned 130.00');
      await go('daily-cash');
      await contains('Returned 20.00');
    }
  } else if (action === 'payOnly') {
    await register();
    await submit('Record payout', 'Return posted');
  } else if (action === 'fullPayback') {
    await register();
    await p.getByRole('link', { name: 'TR-2026-000001', exact: true }).first().click();
    const totals = p.locator('.receipt-totals');
    await expect(totals).toContainText('Credit returned', { timeout: 15000 });
    await expect(totals).toContainText('1,000.00');
    await expect(totals.locator('[data-tone=credit]')).toContainText('0.00');
    await expect(
      p
        .locator('[aria-label="Posted collections"] .credit-movement')
        .filter({ hasText: 'Credit Returned' }),
    ).toHaveCount(2);
    await expect(p.locator('.receipt-credit-tools')).toContainText('Fully settled');
    await cap('full-payback');
  } else if (action === 'agentImpact') {
    await go('master-entry/agent');
    await contains('Credit · 70.00 CR');
    await register();
    await p.getByRole('link', { name: 'TR-2026-000003', exact: true }).first().click();
    await contains('Agent credit');
    await expect(p.locator('.receipt-totals')).toContainText('70.00 CR');
    await expect(p.locator('.receipt-totals [data-tone=due]')).toContainText('820.00');
    await expect(p.locator('.receipt-totals [data-tone=paid]')).toContainText('0.00');
    await expect(p.locator('[aria-label="Posted collections"] tfoot .amount')).toHaveText([
      '0.00',
      '180.00',
      '0.00',
    ]);
    await cap(action);
    await btn('Receive payment').click();
    await contains('Use credit · ' + (bd ? 'BDT' : 'MYR') + ' 70.00');
  } else if (['advance', 'nextAdvance', 'finalAdvance', 'duplicate'].includes(action)) {
    await register();
    await btn('New advance').click();
    await selectOption('Customer or agent', 'QA Credit Agency');
    await selectOption('Receive into', 'Bank');
    await field('Bank reference').fill(
      action === 'finalAdvance'
        ? 'QA agent final'
        : action === 'nextAdvance'
          ? 'QA agent repeat'
          : 'QA agent bank',
    );
    await amount('Advance amount', '250');
    await field('Reason or payment note').fill('Test advance');
    if (action === 'duplicate') {
      await btn('Post advance').click();
      await contains('This bank reference has already been used.');
      await cap(action);
      log('Duplicate bank reference blocked');
      return;
    }
    await submit('Post advance', 'Advance posted');
    await contains('250.00');
    await cap(action === 'advance' ? 'agent' : action);
  } else if (action === 'apply' || action === 'offset') {
    await register();
    const agent = action === 'offset';
    await p
      .locator('tr')
      .filter({ hasText: agent ? 'QA Credit Agency' : 'Service Example' })
      .getByRole('button', { name: 'Apply', exact: true })
      .first()
      .click({ timeout: 8000 });
    await selectOption('Open receipt', agent ? 'TR-2026-000003' : 'TR-2026-000002');
    await amount('Apply amount', agent ? '180' : '40');
    await cap('before-' + action);
    await submit('Apply credit', 'Credit applied');
    await cap(action);
  } else if (
    ['return', 'returnRest', 'agentReturn', 'forWithdrawal', 'forDecline'].includes(action)
  ) {
    await register();
    const agent = action !== 'return' && action !== 'returnRest';
    await p
      .locator('tr')
      .filter({ hasText: agent ? 'QA Credit Agency' : 'Service Example' })
      .getByRole('button', { name: 'Return', exact: true })
      .first()
      .click({ timeout: 8500 });
    await selectOption('Return from', agent ? 'Bank' : 'Cash');
    await amount('Return amount', agent ? '70' : action === 'returnRest' ? '40' : '20');
    if (action === 'returnRest') await field('Cash reference').fill('QA remainder');
    else if (agent) await field('Bank reference').fill('QA ' + action + ' transfer');
    else {
      await field('Cash reference').fill('QA counter');
      await btn('Split cash / bank').click();
      await selectOption('Return from', 'Bank', 1);
      await amount('Return amount', '40', 1);
      await field('Bank reference').fill('QA customer transfer');
    }
    await field('Reason or payment note').fill('Approved synthetic return');
    await cap(action);
    await submit('Submit return', 'Return reserved for review');
    await contains('Awaiting approval');
    assert.equal(await btn('Approve return').count(), 0);
  } else if (action === 'views' || action === 'approve' || action === 'pay') {
    if (action !== 'approve') {
      await p.goto(base);
      await expect(p.locator('.credit-notice').first()).toContainText('2 pending returns', {
        timeout: 16000,
      });
      await p.locator('.credit-notice').first().scrollIntoViewIfNeeded();
      await cap('dashboard');
      await go('collections');
      await contains('960.00');
      await p
        .locator('tr')
        .filter({ hasText: 'TR-2026-000002' })
        .getByRole('button')
        .first()
        .click();
      await p.getByText('Collect from receipt', { exact: false }).first().click();
      const href = await p
        .getByRole('link', { name: 'Customer statement' })
        .first()
        .getAttribute('href');
      assert(href && new URL(href, base).href.startsWith(base + '/ticket-dashboard/'));
      await p.goto(new URL(href, base).href);
      await expect(p.locator('.credit-notice').first()).toContainText('1 pending return', {
        timeout: 16000,
      });
      await cap('statement');
      log('dashboard and party statement verified');
      if (action === 'views') return;
    }
    await register();
    const [b, s] =
      action === 'approve'
        ? ['Approve return', 'Approval recorded']
        : ['Record payout', 'Return posted'];
    const count = await p.getByRole('button', { name: b, exact: true }).count();
    assert(count > 0, 'No eligible decisions');
    for (let i = 0; i < count; i++) {
      await cap(action + '-' + i);
      await submit(b, s);
      await expect(p.getByRole('button', { name: b, exact: true })).toHaveCount(count - i - 1, {
        timeout: 19000,
      });
    }
    await cap(action + '-done');
  } else if (action === 'withdraw' || action === 'decline') {
    await register();
    const withdrawing = action === 'withdraw';
    const decision = withdrawing ? 'Withdraw' : 'Decline';
    assert.equal(await btn(decision).count(), 1);
    await submit(decision, withdrawing ? 'Reservation released' : 'Return declined');
    await expect(btn(decision)).toHaveCount(0);
    await cap(action);
  } else if (action === 'newTicket' || action === 'finalTicket') {
    await go('ticketing/new-sale');
    await pick('Billed customer', 'QA Credit Agency');
    await contains('250.00');
    await pick('Source', 'TEST');
    await pick('Route', 'DAC/KUL');
    await field('PNR').fill(action === 'newTicket' ? 'QACRED' : 'QAFINL');
    await field('Ticket number 1').fill(action === 'newTicket' ? '1234567891004' : '1234567891005');
    await field('Passenger 1').fill('Test traveller');
    await amount('Supplier cost 1', '800');
    await amount('Selling amount 1', '1000');
    await btn('Use available').click();
    await contains('Due after · 750.00');
    await expect(
      p
        .locator('dt')
        .filter({ hasText: /^Balance$/ })
        .locator('..'),
    ).toContainText('750.00');
    await expect(
      p
        .locator('dt')
        .filter({ hasText: /^Credit applied$/ })
        .locator('..'),
    ).toContainText('250.00');
    await cap('ticket-applied');
    stage = 'Submit new ticket';
    await btn('Submit').click();
    await btn('Submit').waitFor({ state: 'hidden', timeout: 32000 });
    await p.waitForTimeout(1100);
    await cap('ticket-submitted');
    await register();
    await contains('No open credits');
    await go('collections');
    await contains('750.00');
    await cap('ticket-balance');
  } else if (action === 'ticketForm') {
    await go('ticketing/new-sale');
    await p.waitForTimeout(3500);
    await describe();
    await cap(action);
  } else if (action === 'calendar') {
    await go('calendar');
    await contains('Credit return');
    await cap(action);
  } else if (action === 'review' || action === 'inspect') {
    await go('credits');
    await p.waitForTimeout(3000);
    await describe();
    await cap(action);
  } else if (action === 'verify') {
    await register();
    await contains('No open credits');
    await contains('Credit Returned');
    await p.evaluate(() => {
      window.print = () => {
        document.body.dataset.printed = 'yes';
      };
    });
    await btn('Print').click();
    await expect(p.locator('body')).toHaveAttribute('data-printed', 'yes');
    await cap('closed');
    await go('collections');
    await contains('960.00');
    await contains('820.00');
    await cap('remaining');
    await go('daily-cash');
    await contains('580.00');
    await cap('cash');
  } else throw Error('Unknown test');
  log(action + ' passed');
}
try {
  const steps = process.argv.slice(2);
  if (steps.length === 1 && steps[0] === 'concurrent') await concurrentReaders();
  else if (steps.length === 1 && steps[0] === 'navigate') await concurrentReaders(true);
  else if (steps.length === 1 && steps[0] === 'concurrent-payment') await concurrentPayment();
  else {
    await login(steps.some((action) => ['approve', 'review', 'decline'].includes(action)));
    for (const action of steps) await work(action);
  }
  assert.deepEqual(
    errors.filter(
      (status) => typeof status !== 'number' || status === 408 || status === 429 || status >= 500,
    ),
    [],
    'unexpected timeout, service failure, rate limit or page error',
  );
  log('No request-limit, service or browser errors in ' + steps.join(', '));
} catch (e) {
  if (p) await describe().catch(() => {});
  log('failed ' + stage + ' ' + String(e.message).split('\n')[0].slice(0, 130));
  const location = String(e.stack).match(/party-credits-submit\.mjs:\d+:\d+/);
  if (location) log(location[0]);
  if (p) await cap('issue').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  proxy.closeAllConnections();
  proxy.close();
  proxy.unref();
}
