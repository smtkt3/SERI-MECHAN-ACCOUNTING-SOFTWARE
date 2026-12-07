import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, origin, out, phase, ...only] = process.argv.slice(2);
assert.ok(
  root &&
    out &&
    ['baseline', 'candidate'].includes(phase) &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(origin),
  'Use a disposable loopback fixture.',
);
const source = resolve(root);
const { chromium, expect } = createRequire(join(source, 'apps/web/package.json'))(
  '@playwright/test',
);
const { password, verificationCode } = await import(
  pathToFileURL(join(source, 'tests/browser/auth-fixture.mjs')).href
);
const extension = await mkdtemp(join(tmpdir(), 'serimechan-entry-zoom-'));
await writeFile(
  join(extension, 'manifest.json'),
  JSON.stringify({
    manifest_version: 3,
    name: 'Loopback usability verification',
    version: '1',
    permissions: ['tabs'],
    host_permissions: ['http://127.0.0.1/*'],
    background: { service_worker: 'zoom.js' },
  }),
);
await writeFile(join(extension, 'zoom.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
await mkdir(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: null,
  reducedMotion: 'reduce',
  args: [
    '--window-size=1440,900',
    '--disable-extensions-except=' + extension,
    '--load-extension=' + extension,
  ],
});
const page = await ctx.newPage();
page.setDefaultTimeout(6500);
page.on('dialog', (dialog) => dialog.accept());
const cdp = await ctx.newCDPSession(page);
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const build = (await readFile(join(source, 'apps/web/.next/BUILD_ID'), 'utf8')).trim();
const manifest = '_next/static/' + build + '/_buildManifest.js';
const observed = await ctx.request.get(origin + '/' + manifest);
assert.equal(observed.status(), 200);
const sha = (data) => createHash('sha256').update(data).digest('hex');
const artifact = sha(await observed.body());
assert.equal(
  artifact,
  sha(await readFile(join(source, 'apps/web/.next/static', build, '_buildManifest.js'))),
);
const results = {
  phase,
  build,
  artifact,
  started: new Date().toISOString(),
  fixture: 'synthetic agent, carrier, sector and route',
  scenarios: [],
};
const fullName = 'North Coast Corporate Travel and Conference Services Malaysia (Synthetic)';
const A = (s) =>
  s === 'Debit account'
    ? page.getByRole('combobox', { name: new RegExp('^' + s + '(?:\\s|$)') }).first()
    : page.getByLabel(s, { exact: true }).first();
const B = (s) => page.getByRole('button', { name: s, exact: true }).first();
const F = async (s, value) => A(s).fill(value);
const frame = () =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
let base, tab;
async function authenticate() {
  await page.goto(origin + '/sign-in');
  await A('Email address').fill('developer@workspace.example.invalid');
  await A('Password').fill(password);
  await B('Sign in').click();
  await page.waitForURL(/workspace\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/);
  await page
    .getByText(/Local synthetic data/i)
    .first()
    .waitFor();
  base = page.url().replace(/\/$/, '');
  tab = await worker.evaluate(
    async (url) => (await chrome.tabs.query({ url: url + '/*' }))[0].id,
    origin,
  );
  const request = ctx.request;
  const generation = (await (await request.get(origin + '/api/session')).json()).generation;
  const headers = { origin, 'x-workspace-session': generation, 'x-erp-action': 'same-origin' };
  const factors = await (
    await request.post(origin + '/api/session', { headers, data: { action: 'factors' } })
  ).json();
  assert.ok(
    (
      await request.post(origin + '/api/session', {
        headers,
        data: { action: 'verify', factorId: factors.factors[0].id, code: verificationCode },
      })
    ).ok(),
  );
  const [, , tenant, company] = new URL(base).pathname.split('/');
  async function api(path, data) {
    const url = new URL('/api/erp/travel/ticketing/' + path, origin);
    url.searchParams.set('tenant', tenant);
    url.searchParams.set('company', company);
    const response = await request.fetch(url.toString(), {
      method: data ? 'POST' : 'GET',
      headers,
      ...(data && { data }),
    });
    assert.ok(response.ok(), path + ' HTTP ' + response.status());
    return response.json();
  }
  async function master(kind, code, name, extra = {}) {
    const list = () => api('masters?kind=' + kind + '&search=' + code);
    let row = (await list()).find((x) => x.code === code);
    if (!row) {
      await api('masters', { operationId: randomUUID(), kind, code, name, active: true, ...extra });
      row = (await list()).find((x) => x.code === code);
    }
    assert.ok(row, 'Seed ' + kind);
    return row;
  }
  const carrier = await master('carrier', 'U7', 'Synthetic conference airline');
  const sector = await master('sector', 'UX-BKI', 'KUL-BKI (synthetic)', {
    details: { flightType: 'domestic' },
  });
  await master('route', 'UX-MEETING', 'North Coast corporate conference route (Synthetic)', {
    sector: sector.name,
    details: { carrierId: carrier.id, sectorId: sector.id },
  });
  const lookup = await api('lookups?search=UXLONG');
  if (!lookup.customers.some((c) => c.name === fullName))
    await api('parties', {
      operationId: randomUUID(),
      kind: 'agent',
      code: 'UXLONG',
      name: fullName,
      termsDays: 0,
      creditLimit: null,
    });
}
async function zoom(value) {
  const applied = await worker.evaluate(
    async ({ tab, value }) => {
      await chrome.tabs.setZoom(tab, value);
      return chrome.tabs.getZoom(tab);
    },
    { tab, value },
  );
  assert.equal(applied, value);
  await page.waitForFunction((value) => Math.abs(devicePixelRatio - value) < 0.01, value);
  await frame();
}
async function viewport(w, h) {
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await zoom(1);
  if (w < 500) {
    // Chromium on Windows imposes a 500px native window minimum. Override only
    // the narrow content viewport; the tab extension still sets actual browser zoom.
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      mobile: false,
      deviceScaleFactor: 0,
    });
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    return;
  }
  const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
  for (let attempt = 0; attempt < 3; attempt++) {
    const [iw, ih] = await page.evaluate(() => [innerWidth, innerHeight]);
    if (iw === w && ih === h) return;
    const curr = attempt
      ? (await cdp.send('Browser.getWindowBounds', { windowId })).bounds
      : bounds;
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: { width: curr.width + w - iw, height: curr.height + h - ih },
    });
    await frame();
  }
  const dims = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.deepEqual(dims, [w, h], 'Unzoomed content viewport');
}
async function option(field, text) {
  const start = performance.now();
  const el = A(field);
  const options = el.locator('option');
  await expect
    .poll(() => options.count(), { timeout: 20000, message: 'Waiting for ' + field + ' options' })
    .toBeGreaterThan(1);
  const elapsed = Math.round(performance.now() - start),
    scoped = results.scenarios.at(-1);
  if (scoped)
    scoped.optionWaits.push({
      field,
      ms: elapsed,
      originalBudgetMs: 5000,
      overBudget: elapsed > 5000,
    });
  if (text)
    await el.selectOption({
      label: (await options.filter({ hasText: text }).first().innerText()).trim(),
    });
  else {
    const key = await options.evaluateAll(
      (items) => items.find((x) => x.value && !x.disabled)?.value,
    );
    assert.ok(key, 'No eligible ' + field);
    await el.selectOption(key);
  }
  return el.locator('option:checked').innerText();
}
async function goto(route) {
  const started = performance.now();
  await page.goto(base + route);
  const afterNavigation = performance.now();
  await page.locator('main h1,main h2').first().waitFor({ timeout: 20000 });
  const headingMs = Math.round(performance.now() - afterNavigation);
  results.scenarios.at(-1).routeReadiness.push({
    route,
    documentNavigationMs: Math.round(afterNavigation - started),
    headingWaitMs: headingMs,
    originalHeadingBudgetMs: 6500,
    overBudget: headingMs > 6500,
  });
}
async function snap(name) {
  await frame();
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  await writeFile(join(out, name + '.png'), Buffer.from(shot.data, 'base64'));
  return name + '.png';
}
async function top() {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll(
      'main,.ticket-sale-rail,.table-region,[data-workspace-scroll]',
    )) {
      el.scrollTop = 0;
      el.scrollLeft = 0;
    }
  });
  await frame();
}
async function choiceGeometry(el) {
  return el.evaluate((n) => {
    const face = n.parentElement.querySelector('.choice-face span');
    const text = n.selectedOptions[0].textContent;
    if (!face) {
      const canvas = document.createElement('canvas');
      const g = canvas.getContext('2d');
      g.font = getComputedStyle(n).font;
      return { native: true, clipped: g.measureText(text).width > n.clientWidth - 22 };
    }
    return {
      label:
        getComputedStyle(face, '::before').content === 'none'
          ? face.textContent
          : JSON.parse(getComputedStyle(face, '::before').content),
      wraps: face.offsetHeight > parseFloat(getComputedStyle(face).lineHeight) * 1.5,
      clipped: face.scrollWidth > face.clientWidth + 1 || face.scrollHeight > face.clientHeight + 1,
    };
  });
}
async function focusResult(el) {
  await el.focus();
  await frame();
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const x = Math.round(Math.max(0, Math.min(innerWidth - 1, r.x + r.width / 2)));
    const y = Math.round(Math.max(0, Math.min(innerHeight - 1, r.y + r.height / 2)));
    const hit = document.elementFromPoint(x, y);
    const action = document.querySelector('.ticket-sale-action')?.getBoundingClientRect();
    return {
      focused: document.activeElement === node,
      readable:
        !!hit &&
        (node.contains(hit) || hit === node || node.closest('label')?.contains(hit) === true),
      viewport: innerWidth,
      controlX: Math.round(r.x),
      centerY: y,
      height: Math.round(r.height),
      width: Math.round(r.width),
      actionTop: Math.round(action?.top ?? 0),
      occluder: hit?.tagName + (hit?.closest('.ticket-sale-action') ? ' action bar' : ''),
    };
  });
}
const receiptAccounting = () =>
  page
    .locator('main details > summary')
    .filter({ hasText: /^(Accounting details|Additional details)$/ });
const cashAndBank = () =>
  page.locator('main details > summary').filter({ hasText: /^Bank details$/ });
async function setDisclosureOpen(summary, open) {
  if ((await summary.evaluate((el) => el.parentElement.open)) !== open) {
    await summary.click();
  }
}
async function openReceiptPaymentPlan() {
  if (await A('Actual payer').isVisible()) return;
  const voucher = B('Receipt voucher');
  await voucher.click();
  await expect(voucher).toHaveAttribute('aria-expanded', 'true');
  await expect(A('Actual payer')).toBeVisible();
}
async function dateEdit(s) {
  const el = A(s);
  const before = await el.inputValue();
  const other = before.endsWith('-01') ? before.slice(0, 8) + '02' : before.slice(0, 8) + '01';
  await el.fill(other);
  await expect(el).toHaveValue(other);
  await el.fill(before);
  await expect(el).toHaveValue(before);
  const field = await focusResult(el);
  await el.press('Tab');
  await A('PNR').focus();
  await frame();
  const presentation = await el.evaluate((n) => {
    const caption = n
      .closest('.accounting-date-control')
      ?.querySelector('.accounting-date-caption');
    if (!caption || getComputedStyle(caption).visibility !== 'visible') return '';
    const rendered = getComputedStyle(caption, '::before').content;
    return rendered === 'none' ? caption.innerText : JSON.parse(rendered);
  });
  return { value: before, field, presentation };
}
async function populate() {
  await goto('/ticketing/new-sale');
  await expect(A('Billed customer').locator('option').filter({ hasText: fullName })).toHaveCount(
    1,
    { timeout: 20000 },
  );
  await option('Billed customer', fullName);
  const accounting = receiptAccounting();
  const opensAccounting = !(await A('Supplier').isVisible());
  if (opensAccounting) await setDisclosureOpen(accounting, true);
  await option('Supplier');
  await F('PNR', 'VISUAL');
  await F('Settlement reference', 'UX-DEMO');
  await option('Route', 'UX-MEETING');
  if (!(await A('Sector').inputValue())) await F('Sector', 'KUL-BKI');
  if ((await A('Source').isVisible()) && (await A('Source').locator('option').count()) > 1)
    await option('Source');
  if (await A('Purchase source').isVisible())
    await F('Purchase source', 'Synthetic conference desk');
  if (opensAccounting) await setDisclosureOpen(accounting, false);
  for (let line = 1; line <= 3; line++) {
    const accountingToggle = B('Accounting details for ticket ' + line);
    if (line > 1) await B('Add ticket').press('Enter');
    await expect(A('Ticket number ' + line)).toBeVisible();
    const hasRowDetails = (await accountingToggle.count()) > 0;
    if (line > 1) {
      const focused = hasRowDetails ? 'Ticket number ' : 'Passenger ';
      await expect(A(focused + line)).toBeFocused();
    }
    if (hasRowDetails) {
      await expect(accountingToggle).toHaveAttribute('aria-expanded', 'false');
      await accountingToggle.click();
      await expect(accountingToggle).toHaveAttribute('aria-expanded', 'true');
    }
    const fields = {
      Passenger: 'Synthetic Traveller ' + line,
      Issuer: '001',
      Carrier: 'MH',
      Flight: 'MH100' + line,
      'Ticket number': '991230000000' + line,
      'Supplier tax': '111.12',
      'Supplier cost': line === 1 ? '1200000.0012' : '440.50',
      'Selling amount': line === 1 ? '1250000.1234' : '599.99',
    };
    for (const [name, value] of Object.entries(fields)) await F(name + ' ' + line, value);
    if (hasRowDetails) await accountingToggle.click();
  }
  await openReceiptPaymentPlan();
  await F('Actual payer', 'Synthetic conference desk');
  for (let n = 1; n <= 2; n++) {
    if (!(await A('Payment method ' + n).count())) await B('Add payment').click();
    const method = n === 1 ? 'bank' : 'cash';
    await A('Payment method ' + n).selectOption(method);
    const account = A('Receiving account ' + n);
    if ((await account.locator('option').count()) > 1) await option('Receiving account ' + n);
    await F('Payment reference ' + n, 'SYN-PAY-' + n);
    await F('Payment amount ' + n, n === 1 ? '100000.17' : '250.12');
  }
  if (await cashAndBank().count()) await setDisclosureOpen(cashAndBank(), false);
}
function candidateChecks(which, r) {
  if (which === 'receipt') {
    for (const date of [r.entryDate, r.travelDate]) {
      const [year, month, day] = date.value.split('-');
      const monthName = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ][Number(month) - 1];
      assert.equal(
        date.presentation,
        day + ' ' + monthName + ' ' + year,
        'Displayed date differs from native input value',
      );
    }
    assert.ok(
      r.validationInitiallyCollapsed &&
        r.validation.exposed &&
        r.validation.messages.includes('backdateReason'),
      'Validation must reveal the collapsed field',
    );
    assert.ok(
      Object.values(r.numberReadability).every((v) => !v.clipped),
      'Ticket number or large numeric readout is clipped',
    );
    assert.ok(
      r.customerGeometry.label?.includes(fullName) && !r.customerGeometry.clipped,
      'Receipt customer display truncates selected text',
    );
    for (const [field, test] of Object.entries({ ...r.focus, action: r.footer }))
      assert.ok(test.focused && test.readable, field + ' is obscured or unfocused');
    assert.ok(
      Object.values(r.focus).every((test) => test.tabMoved !== false),
      'Tab did not move to the following input',
    );
  } else if (which === 'register') {
    assert.ok(r.applied.includes(fullName), 'Applied filters omit the selected customer name');
    assert.ok(
      !/\b\d{4}-\d\d-\d\d\b/.test(r.applied),
      'Applied date chip uses ISO rather than the human-readable date',
    );
    assert.ok(
      r.display.label?.includes(fullName) && !r.display.clipped,
      'Register choice truncates selected text',
    );
    assert.ok(r.focus.focused && r.focus.readable, 'Selected register control is obscured');
  } else {
    for (const [field, test] of Object.entries({
      journal: r.journal,
      voucher: r.voucher,
      report: r.trialBalance.focus,
    }))
      assert.ok(test.focused && test.readable, field + ' control is obscured');
  }
}
async function receipt(id) {
  const result = { screens: {}, focus: {}, width: await page.evaluate(() => innerWidth) };
  await top();
  await F('Ticket number 2', '991230000000001234');
  await top();
  result.numberReadability = {};
  for (const name of [
    'Ticket number 1',
    'Ticket number 2',
    'Supplier cost 1',
    'Selling amount 1',
  ]) {
    result.numberReadability[name] = await A(name).evaluate((n) => {
      const css = getComputedStyle(n),
        ctx = document.createElement('canvas').getContext('2d');
      ctx.font = css.font;
      const available = n.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const textWidth = ctx.measureText(n.value).width;
      return {
        available: Math.round(available),
        textWidth: Math.ceil(textWidth),
        clipped: textWidth > available + 1,
      };
    });
  }
  result.firstTicket = await A('Passenger 1').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { y: Math.round(r.y), height: Math.round(r.height) };
  });
  result.tableTop = await page
    .locator('.ticket-sale-grid')
    .evaluate((n) => Math.round(n.getBoundingClientRect().top));
  result.customerGeometry = await choiceGeometry(A('Billed customer'));
  result.details = await page
    .getByRole('heading', { name: 'Receipt Details', exact: true })
    .count();
  result.screens.receipt = await snap(id + '-receipt');
  const chosen = await A('Billed customer').locator('option:checked').innerText();
  assert.ok(chosen.includes(fullName));
  result.longCustomer = {
    characters: chosen.length,
    visibleDescription: await A('Billed customer').evaluate((el) => {
      const ids = (el.getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
      return {
        title: el.title,
        descriptions: ids.map((id) => document.getElementById(id)?.textContent),
        nearby: el.parentElement.innerText
          .split('\n')
          .filter((s) => s.includes('Conference Services'))
          .slice(-2),
      };
    }),
  };
  result.entryDate = await dateEdit('Accounting date');
  result.travelDate = await dateEdit('Travel date');
  for (const field of [
    'Passenger 3',
    'Supplier cost 3',
    'Selling amount 3',
    'Payment reference 2',
    'Payment amount 2',
  ]) {
    if (field === 'Payment reference 2') await openReceiptPaymentPlan();
    const el = A(field),
      previous = await el.inputValue();
    result.focus[field] = await focusResult(el);
    await el.press('End');
    await el.press('Backspace');
    await el.press(previous.slice(-1));
    await expect(el).toHaveValue(previous);
    await el.press('Tab');
    result.focus[field].tabMoved = !(await el.evaluate((n) => document.activeElement === n));
    if (field === 'Selling amount 3') result.screens.grid = await snap(id + '-tickets');
    if (field === 'Payment amount 2') result.screens.payment = await snap(id + '-payments');
  }
  await A('Calculator ticket line').selectOption('2');
  await F('Fare', '538.1234');
  await F('Commission (%)', '0');
  await F('Calculator included tax', '5.00');
  await F('Calculator selling amount', '678.5678');
  result.focus.calculator = await focusResult(B('Apply to ticket'));
  await B('Apply to ticket').press('Enter');
  await expect(A('Supplier cost 3')).toHaveValue(/^543\.1234$/);
  await expect(A('Selling amount 3')).toHaveValue(/^678\.5678$/);
  result.screens.calculator = await snap(id + '-calculator');
  const disclosure = receiptAccounting();
  await setDisclosureOpen(disclosure, true);
  await F('Backdate reason', 'x');
  await setDisclosureOpen(disclosure, false);
  result.validationInitiallyCollapsed = !(await A('Backdate reason').isVisible());
  result.footer = await focusResult(B('Check details'));
  await B('Check details').press('Enter');
  const settlement = A('Backdate reason');
  const issues = page.getByText('Check the entered details', { exact: true }).first();
  await issues.waitFor();
  result.validation = {
    exposed: await settlement.isVisible(),
    messages: await issues.evaluate((n) => n.parentElement.textContent),
  };
  await issues.scrollIntoViewIfNeeded();
  result.screens.error = await snap(id + '-validation');
  if (await settlement.isVisible()) {
    result.focus.settlement = await focusResult(settlement);
    result.screens.revealed = await snap(id + '-revealed');
    await F('Backdate reason', 'Synthetic conference revision');
  }
  if (!result.screens.error) result.screens.error = await snap(id + '-validation');
  return result;
}
async function details(s) {
  const toggle = page
    .locator('main summary,main button[aria-expanded="false"]')
    .filter({ hasText: s })
    .first();
  if (await toggle.isVisible()) await toggle.click();
}
async function register(id) {
  await goto('/ticketing');
  const checkbox = A('Filter by Agent / customer');
  if (!(await checkbox.isVisible())) await details(/filter|more/i);
  await checkbox.check();
  await option('Agent / customer', fullName);
  const routeBox = A('Filter by Route lookup');
  if (!(await routeBox.isVisible())) await details(/filter|more/i);
  await routeBox.check();
  const route = A('Apply a route’s sector and carrier');
  await expect
    .poll(() => route.locator('option:not(:disabled)').filter({ hasText: 'UX-MEETING' }).count(), {
      timeout: 12000,
    })
    .toBe(1);
  const eligible = await route
    .locator('option')
    .evaluateAll(
      (els) => els.find((x) => x.textContent.includes('UX-MEETING') && !x.disabled)?.value,
    );
  assert.ok(eligible, 'Matching route missing');
  let pair = null;
  if (eligible) {
    await route.selectOption(eligible);
    pair = [await A('Sector').inputValue(), await A('Carrier').inputValue()];
    assert.ok(pair.every(Boolean));
  }
  const selected = await A('Agent / customer').locator('option:checked').innerText();
  assert.ok(selected.includes(fullName));
  const focus = await focusResult(A('Agent / customer'));
  const selectionScreen = await snap(id + '-long-selection');
  const display = await choiceGeometry(A('Agent / customer'));
  await B('List View').click();
  await frame();
  const applied = await page.locator('.applied-register-filters').innerText();
  assert.ok(applied.includes('Customer') && pair.every((v) => applied.includes(v)));
  return {
    focus,
    selected,
    selectionScreen,
    display,
    routePair: pair,
    applied,
    file: await snap(id + '-register'),
  };
}
async function secondary(id) {
  await goto('/journals/new');
  await B('Add line').click();
  await F('Line 3 description', 'Synthetic conference settlement');
  await F('Line 3 amount', '1234567.1234');
  const journal = await focusResult(A('Line 3 amount'));
  await A('Line 3 amount').press('Tab');
  assert.equal(await A('Line 3 amount').inputValue(), '1234567.1234');
  const jf = await snap(id + '-journal');
  await goto('/payment-vouchers/new');
  await F('Payee', 'Synthetic supplier');
  await F('Payment details', 'Synthetic conference settlement');
  await F('Debit amount', '1234567.1234');
  await option('Debit account');
  const voucher = await focusResult(B('Add line'));
  await B('Add line').press('Enter');
  await page.getByText('Synthetic conference settlement', { exact: true }).first().waitFor();
  const vf = await snap(id + '-voucher');
  await goto('/trial-balance');
  const dates = page.locator('main input[type=date]');
  await dates.first().waitFor();
  const selected = await dates.first().inputValue();
  const dt = await focusResult(dates.first());
  await dates.first().fill(selected.slice(0, 8) + '01');
  await dates.first().fill(selected);
  return {
    journal,
    jf,
    voucher,
    vf,
    trialBalance: { date: selected, focus: dt, file: await snap(id + '-trial-balance') },
  };
}
async function contraNativeLabels() {
  await viewport(1280, 720);
  await page.goto(base + '/contra-vouchers/new');
  const date = page.getByLabel('Date', { exact: true });
  await expect(date).toHaveCount(1);
  await date.fill('2026-01-23');
  const search = page.getByLabel('Account search', { exact: true });
  await search.fill('1111');
  await expect(date).toHaveValue('2026-01-23');
  await expect(date).toHaveAccessibleName('Date');
  const account = page.getByRole('combobox', { name: 'Account', exact: true });
  const bank = account.locator('option').filter({ hasText: '1111' }).first();
  await bank.waitFor({ state: 'attached', timeout: 20000 });
  const value = await bank.getAttribute('value');
  const label = await bank.innerText();
  await account.selectOption(value);
  await expect(account).toHaveValue(value);
  await expect(account).toHaveAccessibleName('Account');
  const display = await choiceGeometry(account);
  assert.equal(display.label, label);
  assert.equal(display.clipped, false);
  const renderedDate = await date.evaluate((node) =>
    JSON.parse(getComputedStyle(node.nextElementSibling, '::before').content),
  );
  assert.equal(renderedDate, '23 Jan 2026');
  return {
    dateLabel: 'Date',
    inputValue: await date.inputValue(),
    renderedDate,
    accountLabel: 'Account',
    selectedCaption: display.label,
    clipped: display.clipped,
    screenshot: await snap('contra-native-labels'),
  };
}
try {
  await authenticate();
  if (phase === 'candidate' && only.length === 0) {
    try {
      results.nativeLabels = await contraNativeLabels();
    } catch (error) {
      results.nativeLabels = { error: error.message.split('\n').slice(0, 6).join(' ') };
      await snap('contra-native-labels-failure').catch(() => {});
    }
  }
  const sizes = [
    [390, 844],
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
  ];
  for (const [w, h] of sizes) {
    if (
      only.length &&
      !only.includes(String(w)) &&
      !only.some((v) => v.startsWith(w + 'x' + h + '-z'))
    )
      continue;
    await viewport(w, h);
    for (const scale of only.includes('pilot') ? [1] : [1, 0.8, 1.25]) {
      const id = w + 'x' + h + '-z' + Math.round(scale * 100);
      if (only.some((v) => v.includes('-z')) && !only.includes(id)) continue;
      await zoom(scale);
      const scenario = {
        id,
        requestedWidth: w,
        requestedHeight: h,
        viewportMethod: w < 500 ? 'CDP narrow content viewport' : 'native Chromium window',
        scale,
        cssViewport: await page.evaluate(() => [innerWidth, innerHeight]),
        errors: [],
        optionWaits: [],
        routeReadiness: [],
      };
      results.scenarios.push(scenario);
      for (const [which, task] of Object.entries({
        receipt: async () => {
          await populate();
          return receipt(id);
        },
        register: () => register(id),
        secondary: () => secondary(id),
      })) {
        try {
          scenario[which] = await task();
          if (phase === 'candidate') candidateChecks(which, scenario[which]);
        } catch (error) {
          scenario.errors.push({ which, message: error.message.split('\n').slice(0, 6).join(' ') });
          await snap(id + '-' + which + '-failure').catch(() => {});
        }
      }
      await writeFile(join(out, 'usability.json'), JSON.stringify(results, null, 2) + '\n');
      process.stdout.write(id + ' ' + JSON.stringify(scenario.errors) + '\n');
    }
  }
} finally {
  await ctx.close();
  await unlink(join(extension, 'zoom.js'));
  await unlink(join(extension, 'manifest.json'));
  await rmdir(extension);
  results.finished = new Date().toISOString();
  await writeFile(join(out, 'usability.json'), JSON.stringify(results, null, 2) + '\n');
}
if (results.nativeLabels?.error || results.scenarios.some((x) => x.errors.length))
  process.exitCode = 1;
