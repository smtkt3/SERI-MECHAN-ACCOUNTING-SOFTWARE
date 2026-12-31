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
const inspect = (name, format) =>
  execFileSync('docker', ['inspect', root + '-' + name, '--format', format], {
    encoding: 'utf8',
  }).trim();
const db = 'database-1',
  internal = bd ? 4868 : 54898;
const check = () => {
  for (const c of [db, 'web', ...(bd ? ['api-1', 'identity-1', 'gateway-1'] : [])]) {
    assert.equal(
      inspect(c, '{{index .Config.Labels "sm.rehearsal"}} {{.State.Running}}'),
      'qa27 true',
    );
    if (c !== db)
      assert.equal(
        inspect(c, '{{.HostConfig.NetworkMode}}'),
        'container:' + inspect(db, '{{.Id}}'),
      );
  }
  assert.equal(
    inspect(
      db,
      '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}',
    ),
    'tmpfs',
  );
  const binding = JSON.parse(inspect(db, '{{json .NetworkSettings.Ports}}'))[internal + '/tcp'][0];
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
      headers: req.headers,
    },
    (out) => {
      res.writeHead(out.statusCode, out.headers);
      out.pipe(res);
    },
  );
  back.on('error', () => res.destroy());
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
async function login(rev = false) {
  username = bd ? (rev ? 'bd-voucher-reviewer-1' : 'bd-admin') : rev ? 'checker' : 'administrator';
  const pass = bd
    ? rev
      ? process.env.HQ_CHECKER_PASSWORD
      : process.env.HQ_ADMIN_PASSWORD
    : password;
  if (bd) {
    process.env.BD_TEST_PROFILE = 'voucher-rehearsal';
    process.env.BD_TEST_DIR = join(dir, 'bangladesh-development-voucher-rehearsal');
    mkdirSync(process.env.BD_TEST_DIR, { recursive: true });
    otp = require('./bangladesh/tests/rehearsal-factor.cjs')(username, pass);
  }
  p = await browser.newPage({ ignoreHTTPSErrors: !bd, viewport: { width: 1500, height: 1000 } });
  p.setDefaultTimeout(40000);
  p.on('pageerror', (e) => {
    errors.push(e.name);
    log('browser error ' + e.name);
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
  await p.goto(origin + '/sign-in');
  assert(forwarded > 0);
  assert.equal(new URL(p.url()).origin, origin);
  await field('Username or email address').fill(username);
  await field('Password').fill(pass);
  await btn('Sign in').click();
  await p.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  if (bd) {
    await btn('Company records').or(btn('UI walkthrough')).first().waitFor();
    if (await btn('Company records').isVisible()) await btn('Company records').click();
    await p.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  base = origin + new URL(p.url()).pathname;
  await expect(p.locator('body')).toContainText('QA agency', { timeout: 16000 });
  log(username + ' signed in to test company');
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
async function work(action) {
  if (action === 'follow') {
    await go('collections');
    await contains('260.00');
    await field('Promise amount · optional').fill('260');
    await field('Note').fill('QA collect full balance');
    await field('Escalate').check();
    await submit('Save follow-up');
    await contains('Escalated');
    await cap('follow');
  } else if (action === 'cash' || action === 'approve') {
    await go('daily-cash');
    await p.locator('tbody tr').filter({ hasText: '400.00' }).first().click();
    await field('Note').fill(action === 'cash' ? 'QA shortage five' : 'QA independent review');
    if (action === 'cash') {
      await field('Cash counted').fill('395');
      await submit('Submit count');
      await contains('Waiting for independent approval');
    } else {
      await submit('Approve count');
      await contains('Approved');
    }
    await cap(action);
  } else if (action === 'purchase') {
    await go('fixed-assets');
    await btn('Review journal').click();
    await submit('Save & Post');
    await cap(action);
  } else await more(action);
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
async function selectAccount(label, code) {
  const s = p.locator('label').filter({ hasText: label }).locator('select').first();
  const o = s
    .locator('option')
    .filter({ hasText: new RegExp('^' + code + ' ') })
    .first();
  await s.selectOption(await o.getAttribute('value'));
}
async function openPayment() {
  await go('collections');
  await contains('260.00');
  await p.getByText('Collect from receipt', { exact: false }).first().click();
  await btn('Receive payment').click();
  await p.waitForTimeout(1900);
}
async function pick(name, code) {
  const input = field(name);
  await input.fill(code);
  await input.press('ArrowDown');
  await p.getByRole('option').filter({ hasText: code }).first().click({ timeout: 10000 });
}
async function settle() {
  await openPayment();
  await pick('Receiving account 1', bd ? '1121' : '1011');
  await field('Payment amount 1').fill('60');
  await btn('Add payment').click();
  await field('Payment method 2').selectOption('bank');
  await pick('Receiving account 2', bd ? '1122' : '1110');
  await field('Payment reference 2').fill('QA final bank');
  await field('Payment amount 2').fill('200');
  await field('Payment amount 2').press('Tab');
  await cap('split');
  const start = Date.now();
  await btn('Save & Post').click();
  await btn('Save & Post').waitFor({ state: 'hidden', timeout: 55000 });
  log('Split payment confirmed in ' + (Date.now() - start) + ' ms');
  await p.waitForTimeout(1000);
  await cap('settled');
  await go('collections');
  await contains('No outstanding ticket receipts.');
  await go('daily-cash');
  await contains('Changed');
  await contains('460.00');
  await cap('changed');
  log('260 split settled, follow-up no longer open, cash changed to 460');
}
async function postCharge() {
  await go('journals/new');
  await field('Description').fill('QA bank charge');
  await pick('Line 1 account', bd ? '7101' : '7100');
  await field('Line 1 amount').fill('230');
  await pick('Line 2 account', bd ? '1122' : '1110');
  await field('Line 2 amount').fill('230');
  await field('Line 2 amount').press('Tab');
  await cap('charge-before');
  await submit('Save & Post');
  await p.waitForTimeout(1200);
  await cap('charge-posted');
}
async function linkCharge(action) {
  await go('profit-leakage');
  await contains('200.00');
  await field('Note').fill('QA evidence ' + action);
  if (action === 'unlink') {
    await btn('Unlink').click();
    await text('Saved').waitFor();
    await contains('Positive');
  } else {
    assert.match(process.env.QA_JOURNAL, /^(DEMO-J-P07|BD-TEST-TEST-2026)-\d{6}$/);
    await field('Posted journal no.').fill(process.env.QA_JOURNAL);
    await submit('Link line');
    await contains('-30.00');
  }
  await cap(action);
  log('Margin evidence verified ' + action);
}
async function more(action) {
  if (action === 'rapid') {
    const start = Date.now();
    let calls = 0;
    p.on('response', (response) => {
      if (
        response.request().headers()['next-action'] ||
        new URL(response.url()).pathname.startsWith('/api/erp/')
      )
        calls++;
    });
    // Cold route transitions force the workspace to request its data again.
    // Each stop must show the persisted result before leaving the page.
    for (let pass = 0; pass < 4; pass++) {
      for (const [route, proof] of [
        ['daily-cash', 'Approved'],
        ['collections', 'No outstanding ticket receipts.'],
        ['fixed-assets', 'Disposed'],
        ['profit-leakage', '-30.00'],
      ]) {
        await go(route);
        await contains(proof);
      }
    }
    assert.deepEqual(errors, []);
    log(
      '16 rapid full-page checks passed in ' +
        (Date.now() - start) +
        ' ms with ' +
        calls +
        ' browser data responses',
    );
    return;
  }
  if (action === 'verify') {
    for (const [area, proof] of [
      ['daily-cash', 'Approved'],
      ['collections', 'No outstanding ticket receipts.'],
      ['fixed-assets', 'Disposed'],
    ]) {
      await p
        .locator('.control-links a[href$="/' + area + '"]')
        .first()
        .click();
      await contains(proof);
      if (area === 'daily-cash') {
        const row = p.locator('tbody tr').filter({ hasText: '460.00' }).first();
        await expect(row).toContainText('Approved');
        await expect(row).toContainText('0.00');
      }
      if (area === 'fixed-assets') {
        const journals = p.locator('.ctl-detail a[href*="/journals/"]');
        await expect(journals).toHaveCount(3);
        await p.waitForTimeout(800);
        await cap('disposed');
        await journals.filter({ hasText: 'purchase' }).first().click();
        await contains('QA printer');
        await contains('1,200.00');
        await p.waitForTimeout(1000);
        await cap('acquisition');
        await p.goBack();
        await contains('Disposed');
      }
      log('Fresh browser check ' + area + ' confirmed');
      await p.waitForTimeout(900);
      await p.goBack();
      await p.waitForURL(base);
    }
    await p.locator('.control-links a[href$="/profit-leakage"]').first().click();
    await contains('-30.00');
    await p.locator('.ctl-evidence').filter({ hasText: 'Bank charge' }).locator('a').click();
    await contains('Immutable journal lines');
    await contains('230.00');
    await p.waitForTimeout(1300);
    await cap('final-charge');
    assert.deepEqual(errors, []);
    log('All four checks and both journal links loaded without errors');
    return;
  }
  if (action === 'recount' || action === 'close') {
    await go('daily-cash');
    await contains('460.00');
    await p.locator('tbody tr').filter({ hasText: '460.00' }).first().click();
    if (action === 'recount') {
      await contains('Changed');
      await field('Cash counted').fill('460');
      await field('Note').fill('QA recount after additional payment');
      await submit('Submit count');
      await contains('Waiting for independent approval');
    } else {
      await field('Note').fill('QA verified closing balance');
      await submit('Approve count');
      await contains('Approved');
    }
    await cap(action);
    return;
  }
  if (action === 'evidence') {
    await go('profit-leakage');
    await contains('-30.00');
    const charge = p.locator('.ctl-evidence').filter({ hasText: 'Bank charge' });
    await expect(charge).toHaveCount(1);
    await charge.locator('a').click();
    await contains('Immutable journal lines');
    await contains('230.00');
    await cap('ledger');
    log('Posted charge and ledger drilldown verified');
    return;
  }
  if (action === 'tasks') {
    await go('calendar');
    await btn('Day').click();
    for (const title of ['Collection ·', 'Asset service ·']) {
      const row = p.locator('.calendar-agenda-entry').filter({ hasText: title }).first();
      await expect(row).toContainText('Done', { timeout: 18000 });
    }
    await cap('calendar');
    log('Completed collection and service in main calendar');
    await p
      .locator('.calendar-agenda-title')
      .filter({ hasText: 'Asset service ·' })
      .first()
      .click();
    await p.waitForURL(/\/fixed-assets\?task=/);
    await contains('Disposed');
    await contains('QA printer');
    await cap('book');
    log('Calendar to disposed asset verified');
    return;
  }
  if (action === 'settle') return settle();
  if (action === 'charge') return postCharge();
  if (['link', 'unlink', 'relink'].includes(action)) return linkCharge(action);
  if (action === 'voucher') {
    await openPayment();
    await describe();
    await cap('voucher');
  } else if (action === 'service' || action === 'assign') {
    await go('fixed-assets');
    await contains('In use');
    const today = new Date();
    if (action === 'service') today.setUTCDate(today.getUTCDate() + 2);
    const day = new Intl.DateTimeFormat('sv-SE', {
      timeZone: bd ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur',
    }).format(today);
    await p.locator('.ctl-fields input[type=date]').first().fill(day);
    await field('Note').fill(action === 'service' ? 'QA checked printer' : 'QA service today');
    await submit(action === 'service' ? 'Record service' : 'Save assignment');
    await cap(action);
  } else if (action === 'depreciate' || action === 'dispose') {
    await go('fixed-assets');
    await contains('In use');
    const row = p.locator('tbody tr').filter({ hasText: 'QA printer' }).first();
    if (action === 'depreciate') {
      await expect(row).toContainText('1,200.00');
      await selectAccount('Expense account', bd ? '7101' : '7100');
      await selectAccount('Accumulated depreciation', '1261');
    } else {
      await expect(row).toContainText('1,190.00');
      await p.locator('select').filter({ hasText: 'Sell or retire' }).selectOption('dispose');
      await field('Proceeds').fill('1250');
      await selectAccount('Receive into', bd ? '1122' : '1110');
      await selectAccount('Gain account', '4111');
    }
    await btn('Review journal').click();
    await submit('Save & Post');
    await cap(action);
  } else if (action === 'fee') {
    await go('journals/new');
    await p.waitForTimeout(2000);
    await describe();
    await cap(action);
  } else {
    await go(action);
    await p.waitForTimeout(1800);
    await cap(action.replaceAll('/', '-'));
    log('page ' + action);
  }
}

try {
  const steps = process.argv.slice(2);
  await login(steps.includes('approve') || steps.includes('close'));
  for (const action of steps) await work(action);
  assert.deepEqual(
    errors.filter(
      (status) => typeof status !== 'number' || status === 408 || status === 429 || status >= 500,
    ),
    [],
    'unexpected timeout, service failure, rate limit or page error',
  );
  log('No request-limit, service or browser errors in ' + steps.join(', '));
} catch (e) {
  await describe().catch(() => {});
  log('failed ' + stage + ' ' + String(e.message).split('\n')[0].slice(0, 130));
  await cap('issue').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  proxy.closeAllConnections();
  proxy.close();
  proxy.unref();
}
