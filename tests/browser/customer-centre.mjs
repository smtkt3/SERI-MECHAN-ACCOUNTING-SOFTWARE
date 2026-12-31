// Local synthetic profiles only. No save or post calls. For posting use ../integration/receipt-multi-source-settlement.sql (check_customer_centre).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
// Inject only the optional, rolled-back sample into this local browser's read responses.
async function showTestCustomer(p, origin) {
  const { readFileSync } = await import('node:fs');
  const { profile, party, flight, tasks } = JSON.parse(
    readFileSync(process.env.PAY_QA + '/bd-fixture.json', 'utf8'),
  );
  assert.equal(party.code, 'SVCFIXTURE');
  assert.equal(party.id, profile.customer);
  assert.equal(flight.currency, 'BDT');
  assert.equal(flight.outstanding, flight.ledger);
  const enrich = (input, result) => {
    const path = input?.path;
    if (!path) return result;
    if (path === 'business/controls/collections') {
      const key = input.parameters?.customer;
      const data =
        key === 'directory'
          ? { ...profile, customer: 'directory', contacts: [party] }
          : key === party.id
            ? profile
            : tasks;
      return { ok: true, data };
    }
    if (path === 'travel/ticketing/lookups')
      return { ok: true, data: { ...result.data, customers: [party] } };
    if (path === 'local/mail' && input.body?.action === 'flight')
      return { ok: true, data: { flight } };
    return result;
  };
  await p.route(origin + '/**', async (route) => {
    const req = route.request();
    if (!req.headers()['next-action'] || !req.postData()?.includes('"path"'))
      return route.fallback();
    const payload = JSON.parse(req.postData(), (_key, v) => (v === '$undefined' ? undefined : v));
    const batch = payload.find((x) => Array.isArray(x) && x[0]?.path);
    const items = batch ?? [payload.find((x) => x?.path)];
    if (
      !items.some(
        (x) =>
          ['business/controls/collections', 'travel/ticketing/lookups'].includes(x?.path) ||
          (x?.path === 'local/mail' && x.body?.action === 'flight'),
      )
    )
      return route.fallback();
    if (
      !items.every(
        (x) =>
          x.method === 'GET' ||
          (x.path === 'local/mail' && x.body.action === 'flight' && !x.body.confirm),
      )
    )
      throw Error('Expected read-only fixture requests');
    const response = await route.fetch();
    const raw = await response.text();
    const content = raw
      .split('\n')
      .map((line) => {
        if (!line.startsWith('1:')) return line;
        const data = JSON.parse(line.slice(2));
        const result = batch ? items.map((x, i) => enrich(x, data[i])) : enrich(items[0], data);
        return '1:' + JSON.stringify(result);
      })
      .join('\n');
    await route.fulfill({ response, body: content });
  });
  await p.reload();
  const screen = p.locator('.agent-centre');
  await screen.getByRole('link', { name: 'Manage', exact: true }).click();
  await expect(screen.locator('.customer-metrics')).toContainText('2,500.00');
  await screen.getByRole('button', { name: 'Tickets', exact: true }).click();
  await expect(screen.locator('tbody tr')).toHaveCount(3);
  await screen.getByRole('button', { name: 'Outstanding', exact: true }).click();
  await expect(screen.locator('tbody tr')).toHaveCount(3);
  await screen.getByRole('button', { name: 'Follow-ups', exact: true }).click();
  await expect(screen.getByText(/450\.00/).first()).toBeVisible();
  await screen.getByRole('button', { name: 'Overview', exact: true }).click();
  await p.screenshot({ path: process.env.PAY_QA + '/BD-customer-sample.png' });
  await p.setViewportSize({ width: 390, height: 820 });
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  process.stdout.write(
    'BD browser-only sample: profile, 3 tickets, balance and follow-up verified\n',
  );
}

const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.CUSTOMER_EDITION && process.env.CUSTOMER_EDITION !== (bd ? 'BD' : 'MY'))
      continue;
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
    const centre = p.locator('.agent-centre');
    const failuresHttp = [];
    p.on('response', (r) => {
      const url = new URL(r.url());
      if (url.pathname.includes('/api/erp/') && r.status() >= 400)
        failuresHttp.push(r.status() + ' ' + url.pathname.replace(/[a-f0-9-]{36}/g, 'id'));
    });
    const checkWidth = async () =>
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Customer layout overflow',
      );
    const tab = async (name) =>
      centre
        .getByRole('navigation', { name: 'Customer sections' })
        .getByRole('button', { name, exact: true })
        .click();
    const btn = (name) => centre.getByRole('button', { name, exact: true });
    const snapshot = async (suffix) => {
      if (process.env.PAY_QA)
        await p.screenshot({
          path: process.env.PAY_QA + '/' + (bd ? 'BD' : 'MY') + '-customer' + suffix + '.png',
        });
    };
    p.setDefaultTimeout(40000);
    try {
      await p.goto(origin + root + '/master-entry/customer');
      await p.getByRole('heading', { name: 'Customer Management', exact: true }).waitFor();
      await centre.getByLabel('Find customers').waitFor();
      await checkWidth();
      await snapshot('-directory');
      const manage = centre.getByRole('link', { name: 'Manage', exact: true });
      const count = await manage.count();
      const phones = await centre
        .locator('a[href^="tel:"]')
        .evaluateAll((items) => items.map((x) => x.getAttribute('href')?.slice(4)));
      const shared =
        phones.find((x, i) => x?.startsWith('+60') && phones.indexOf(x) !== i) ??
        phones.find((x) => /^\+601\d{8,9}$/.test(x));
      const expectSelection = async (n) =>
        expect
          .poll(
            async () =>
              p
                .locator('input')
                .evaluateAll((inputs, key) => inputs.some((input) => input.value.includes(key)), n),
            { timeout: 15000 },
          )
          .toBe(true);
      if (count) {
        const first = centre.locator('tbody tr').first();
        const name = (await first.locator('td').first().innerText()).trim();
        const search = centre.getByLabel('Find customers');
        await search.fill('super-unlikely-no-customer-782');
        await expect(manage).toHaveCount(0);
        await search.fill(name);
        await manage.first().click();
        await centre.getByText('Travel profile', { exact: true }).waitFor();
        await checkWidth();
        await snapshot('');
        const profile = p.url();
        const returnToProfile = async () => {
          await p.goto(profile);
          await centre.getByText('Travel profile', { exact: true }).waitFor();
        };
        for (const section of [
          'Tickets',
          'Payments',
          'Outstanding',
          'Credits & Advances',
          'Ancillaries & Reissues',
          'Refunds',
          'Statement',
          'Follow-ups',
          'Activity History',
        ]) {
          const item = centre.getByRole('button', { name: section, exact: true }).last();
          if (section === 'Credits & Advances' && !(await item.count())) continue;
          await tab(section);
          await expect(item).toHaveAttribute('aria-current', 'page');
          if (section === 'Outstanding')
            await centre.getByLabel('Filter records').selectOption({ label: 'Flown' });
          if (section === 'Follow-ups')
            await centre.getByText('Collection follow-ups', { exact: true }).waitFor();
          if (section === 'Statement') {
            await centre.getByText('Customer', { exact: true }).first().waitFor();
            await expect(btn('Excel')).toBeEnabled({ timeout: 30000 });
            const download = p.waitForEvent('download');
            await btn('Excel').click();
            assert.equal((await download).suggestedFilename(), 'customer-statement.xml');
            await expect(btn('Print / Save PDF')).toBeEnabled();
            await snapshot('-statement');
          }
          await checkWidth();
        }
        await tab('Overview');
        await btn('Edit Customer').click();
        await p.getByLabel('Contact phone').first().waitFor();
        await p.getByRole('button', { name: 'Close', exact: true }).first().click();
        const sale = centre.getByRole('link', { name: 'New Receipt', exact: true });
        await sale.waitFor();
        {
          await sale.click();
          await p.waitForURL(/new-sale\?customerId/);
          await p.getByText('Receipt Details', { exact: true }).first().waitFor();
          await expect(p.getByLabel('Walk-in customer', { exact: true })).toBeChecked();
          await expectSelection(name);
          await snapshot('-receipt');
          await returnToProfile();
        }
        await centre.getByRole('link', { name: 'Receive Voucher', exact: true }).click();
        await p.waitForURL(/new-receipt\?receive=direct/);
        await expectSelection(name);
        await snapshot('-voucher');
        if (!bd && shared) {
          await p.goto(origin + root + '/ticketing/new-sale');
          await p.getByLabel('Walk-in customer', { exact: true }).check();
          await p.getByLabel('Customer phone', { exact: true }).fill('0' + shared.slice(3));
          const people = p.locator('.customer-recognition button');
          await expect(people).toHaveCount(phones.filter((x) => x === shared).length, {
            timeout: 16000,
          });
          await expect(p.locator('.customer-recognition button[aria-pressed="true"]')).toHaveCount(
            0,
          );
          await people.first().click();
          await expect(people.first()).toHaveAttribute('aria-pressed', 'true');
          await expect(people.first()).toContainText('Due');
          await snapshot('-recognition');
          process.stdout.write('Phone recognition and explicit payer selection passed\n');
        }
        await returnToProfile();
        await p.setViewportSize({ width: 390, height: 820 });
        await checkWidth();
        await snapshot('-small');
      }
      if (bd && !count && process.env.CUSTOMER_QA_SAMPLE === '1') await showTestCustomer(p, origin);
      assert.deepEqual(failures, []);
      assert.deepEqual(failuresHttp, []);
      process.stdout.write(
        (bd ? 'BD' : 'MY') +
          ' walk-in directory OK · ' +
          String(count) +
          ' visible · ' +
          (count ? 'profile, navigation, read-only receipt & voucher checks' : 'empty company') +
          '\n',
      );
    } catch (e) {
      await snapshot('-failure');
      process.stderr.write(JSON.stringify({ failures, failuresHttp }) + '\n');
      throw e;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
