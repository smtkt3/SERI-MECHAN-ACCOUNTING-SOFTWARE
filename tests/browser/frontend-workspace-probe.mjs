import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const [sourceArg, origin, outputArg] = process.argv.slice(2);
if (!sourceArg || !outputArg || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
  throw Error(
    'Usage: node tests/browser/frontend-workspace-probe.mjs <built fixture checkout> http://127.0.0.1:<port> <evidence directory>',
  );
}
const source = resolve(sourceArg);
const output = resolve(outputArg);
const { chromium } = createRequire(join(source, 'apps/web/package.json'))('@playwright/test');
const { password, verificationCode } = await import(
  pathToFileURL(join(source, 'tests/browser/auth-fixture.mjs')).href
);
const browser = await chromium.launch();
const context = await browser.newContext({
  baseURL: origin,
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
});
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const now = () => performance.now();
const clean = (text) => text.replace(/\s+/g, ' ').trim();
const unique = (values) => [...new Set(values)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await mkdir(output, { recursive: true });
const state = {
  browser: browser.version(),
  started: new Date().toISOString(),
  visits: [],
  sizes: [],
  perf: [],
  gallery: [],
  events: [],
  errors: [],
  dataset: {},
};
const json = () =>
  writeFile(join(output, 'observations.json'), JSON.stringify(state, null, 2) + '\n');
const started = new Map();
const calls = [];
let activity = now();
await context.addInitScript(() => {
  const data = { id: crypto.randomUUID(), commits: 0, shifts: 0 };
  window.__workspaceProbe = data;
  data.inputEvents = [];
  document.addEventListener(
    'input',
    (event) => {
      if (!data.watchInput) return;
      const end = performance.now();
      const item = { dispatchDelayMs: Math.max(0, end - event.timeStamp) };
      data.inputEvents.push(item);
      requestAnimationFrame(() => {
        item.nextFrameMs = performance.now() - end;
      });
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (anchor && !event.defaultPrevented && anchor.origin === location.origin) {
        data.link = { path: anchor.pathname, start: performance.now(), pendingMs: null };
      }
    },
    true,
  );
  new MutationObserver(() => {
    if (data.link && data.link.headingMs == null) {
      const goal = data.link.path.endsWith('/ticketing') ? 'Receipt' : 'Dashboard';
      const heading = [...document.querySelectorAll('main h1,main h2')].find(
        (el) => el.textContent.trim() === goal,
      );
      if (heading && location.pathname === data.link.path)
        data.link.headingMs = performance.now() - data.link.start;
    }
    if (
      data.link &&
      data.link.pendingMs === null &&
      document.querySelector('[aria-label="Opening page"]')
    ) {
      data.link.pendingMs = performance.now() - data.link.start;
    }
  }).observe(document, { childList: true, subtree: true });
  if (!window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
    let lastRoot;
    let previousOwners = {};
    function lineOwners(current) {
      const targets = Object.entries({
        editedRow: '[aria-label="Selling amount 1"]',
        otherRow: '[aria-label="Selling amount 2"]',
        navigation: 'nav',
      }).map(([key, selector]) => [key, document.querySelector(selector)]);
      const owners = {};
      function visit(fiber) {
        if (!fiber) return;
        for (const [key, node] of targets) {
          if (!node || fiber.stateNode !== node) continue;
          let owner = fiber.return;
          while (owner && ![0, 14, 15].includes(owner.tag)) owner = owner.return;
          if (owner) owners[key] = owner;
        }
        visit(fiber.child);
        visit(fiber.sibling);
      }
      visit(current);
      return owners;
    }
    window.__beginTicketLineProfile = () => {
      previousOwners = lineOwners(lastRoot.current);
      data.lineProfile = [];
    };
    const renderers = new Map();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers,
      inject(renderer) {
        const id = renderers.size + 1;
        renderers.set(id, renderer);
        return id;
      },
      onCommitFiberRoot(_id, root) {
        data.commits++;
        lastRoot = root;
        if (!data.lineProfile) return;
        const current = lineOwners(root.current);
        const row = {};
        for (const [key, owner] of Object.entries(current)) {
          // A bailed-out subtree may retain PerformedWork from an earlier commit.
          row[key] = previousOwners[key] !== owner && Boolean(owner.flags & 1);
        }
        data.lineProfile.push(row);
        previousOwners = current;
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) data.shifts += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable');
page.on('pageerror', (err) =>
  state.errors.push({
    kind: 'uncaught',
    message: err.name,
    route: new URL(page.url()).pathname.split('/').slice(4).join('/'),
  }),
);
page.on('request', (req) => {
  const u = new URL(req.url());
  if (u.origin !== origin) return;
  const entry = {
    method: req.method(),
    route: u.pathname,
    kind: req.resourceType(),
    started: now(),
    end: null,
    status: null,
    encodedBytes: null,
    decodedBytes: null,
  };
  if (u.pathname.startsWith('/api/')) {
    entry.signature = digest(
      req.method() +
        ' ' +
        u.pathname +
        '?' +
        u.searchParams.toString() +
        ' ' +
        (req.postData() ?? ''),
    );
    entry.overlapped = calls.some((r) => r.signature === entry.signature && r.end === null);
  }
  started.set(req, entry);
  calls.push(entry);
  activity = now();
});
page.on('response', (res) => {
  const row = started.get(res.request());
  if (row) row.status = res.status();
});
page.on('requestfinished', async (req) => {
  const row = started.get(req);
  if (!row) return;
  row.end = now();
  activity = now();
  try {
    const sizes = await req.sizes();
    row.encodedBytes = sizes.responseBodySize;
  } catch {}
});
page.on('requestfailed', (req) => {
  const row = started.get(req);
  if (row) {
    row.end = now();
    activity = now();
    row.failed = true;
  }
});
async function quiet() {
  const start = now();
  while (
    now() - start < 12000 &&
    (calls.some((row) => !row.end && row.kind !== 'eventsource') || now() - activity < 160)
  )
    await sleep(50);
  return calls.filter((row) => !row.end && row.kind !== 'eventsource').length;
}
async function snapshot() {
  const m = await page.evaluate(() => ({
    ...window.__workspaceProbe,
    heap: performance.memory?.usedJSHeapSize ?? null,
    title: document.querySelector('main h1,main h2')?.textContent?.trim() ?? '',
    inputCount: document.querySelectorAll('main input').length,
  }));
  const p = await cdp.send('Performance.getMetrics');
  return {
    ...m,
    scriptMs: (p.metrics.find((x) => x.name === 'ScriptDuration')?.value ?? 0) * 1000,
  };
}
async function measure(label, action) {
  await quiet();
  await page.evaluate(() => {
    window.__workspaceProbe.link = null;
  });
  const before = await snapshot();
  const index = calls.length;
  const begin = now();
  const wallStarted = Date.now();
  await action();
  const feedbackMs = now() - begin;
  const outstanding = await quiet();
  const settledMs = now() - begin;
  const after = await snapshot();
  const rows = calls.slice(index);
  const api = rows.filter((r) => r.route.startsWith('/api/'));
  state.perf.push({
    label,
    feedbackMs,
    wallStarted,
    headingAfterClickMs: after.link?.headingMs ?? null,
    routeRequests: rows
      .filter(
        (r) =>
          !r.route.startsWith('/api/') &&
          (r.kind === 'script' || r.route.startsWith('/workspace/')),
      )
      .map((r) => ({
        kind: r.kind,
        route: r.route.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':scope'),
        ms: r.end === null ? null : r.end - r.started,
        bytes: r.encodedBytes,
      })),
    navPendingMs: after.link?.pendingMs ?? null,
    settledMs,
    outstanding,
    documents: rows.filter((r) => r.kind === 'document').length,
    shellDocumentReplaced: before.id !== after.id,
    commits: before.id === after.id ? after.commits - before.commits : after.commits,
    jsHeapBytes: after.heap,
    scriptMs: before.id === after.id ? after.scriptMs - before.scriptMs : after.scriptMs,
    unexpectedOverlap: api.filter((r) => r.overlapped).length,
    apiRequests: api.length,
    totalTransferredBodyBytes: rows.reduce((s, r) => s + (r.encodedBytes ?? 0), 0),
    jsTransferredBodyBytes: rows
      .filter((r) => r.kind === 'script')
      .reduce((s, r) => s + (r.encodedBytes ?? 0), 0),
    requests: api.map((r) => ({
      method: r.method,
      route: r.route,
      status: r.status,
      ms: r.end === null ? null : r.end - r.started,
      bytes: r.encodedBytes,
    })),
    layoutShift: before.id === after.id ? after.shifts - before.shifts : after.shifts,
  });
}
async function capture(name) {
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
  state.gallery.push(name + '.png');
}
async function layout() {
  return page.evaluate(() => {
    const area = document.querySelector('main') ?? document.body;
    const rect = (e) => e.getBoundingClientRect();
    const visible = (e) => e.getClientRects().length > 0 && rect(e).width > 0 && rect(e).height > 0;
    const candidates = [
      ...area.querySelectorAll(
        'input:not([type=checkbox]):not([type=radio]):not([type=hidden]),select,textarea,button',
      ),
    ].filter(visible);
    const sizes = candidates
      .filter((el) => el.matches('input,select'))
      .map((el) => Math.round(rect(el).height));
    function safeAncestor(el) {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (
          ['auto', 'scroll'].includes(getComputedStyle(p).overflowX) &&
          p.clientWidth < p.scrollWidth
        )
          return true;
      }
      return false;
    }
    return {
      width: innerWidth,
      height: innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      controlCount: candidates.length,
      controlHeightRange: sizes.length ? [Math.min(...sizes), Math.max(...sizes)] : null,
      outside: candidates
        .filter(
          (el) => (rect(el).right > innerWidth + 1 || rect(el).left < -1) && !safeAncestor(el),
        )
        .map((el) => el.getAttribute('aria-label') || el.textContent.trim() || el.type)
        .slice(0, 8),
      headings: [...area.querySelectorAll('h1,h2,h3')]
        .filter(visible)
        .map((el) => el.textContent.trim())
        .slice(0, 12),
      tableLabels: [...area.querySelectorAll('table')].map(
        (el) => el.getAttribute('aria-label') ?? el.querySelector('caption')?.textContent ?? '',
      ),
      actions: candidates
        .filter((e) => e.matches('button'))
        .map((el) => el.textContent.trim() || el.getAttribute('aria-label'))
        .filter(Boolean)
        .slice(0, 22),
    };
  });
}
try {
  const buildId = (await readFile(join(source, 'apps/web/.next/BUILD_ID'), 'utf8')).trim();
  const buildFile = join(source, 'apps/web/.next/static', buildId, '_buildManifest.js');
  const res = await context.request.get('/_next/static/' + buildId + '/_buildManifest.js');
  assert.equal(res.status(), 200);
  assert.equal(digest(await res.body()), digest(await readFile(buildFile)));
  state.buildId = buildId;
  state.manifestSha256 = digest(await res.body());
  await page.goto('/sign-in');
  await capture('00-sign-in');
  async function signedActor(ctx, actorPage, name) {
    await actorPage.goto('/sign-in');
    await actorPage.getByLabel('Email address').fill(name + '@workspace.example.invalid');
    await actorPage.getByLabel('Password').fill(password);
    await actorPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await actorPage.waitForURL(/workspace\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/);
    await actorPage
      .getByText(/Local synthetic data/i)
      .first()
      .waitFor({ state: 'visible' });
    const base = new URL(actorPage.url()).pathname.replace(/\/$/, '');
    const [, , tenant, company] = base.split('/');
    const session = await (await ctx.request.get('/api/session')).json();
    const headers = {
      origin,
      'x-workspace-session': session.generation,
      'x-erp-action': 'same-origin',
    };
    const factors = await (
      await ctx.request.post('/api/session', { headers, data: { action: 'factors' } })
    ).json();
    assert.ok(factors.factors[0]);
    assert.ok(
      (
        await ctx.request.post('/api/session', {
          headers,
          data: { action: 'verify', factorId: factors.factors[0].id, code: verificationCode },
        })
      ).ok(),
    );
    async function api(path, body) {
      const url = new URL('/api/erp/travel/ticketing/' + path, origin);
      url.searchParams.set('tenant', tenant);
      url.searchParams.set('company', company);
      const resp = await ctx.request.fetch(url.href, {
        headers,
        method: body ? 'POST' : 'GET',
        ...(body && { data: body }),
      });
      if (!resp.ok())
        throw Error(
          'Fixture setup ' + path + ' returned ' + resp.status() + ' ' + (await resp.json()).code,
        );
      return resp.json();
    }
    return { base, api };
  }
  const { base, api } = await signedActor(context, page, 'developer');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(
    new Date(),
  );
  const filter = { pnr: 'UXPROB' };
  const data = await api('lookups');
  const customer = data.customers.find((r) => r.kind === 'agent'),
    supplier = data.suppliers[0];
  assert.ok(customer && supplier, 'Ticket fixture is required');
  const present = await api('sales-register', filter);
  for (let n = present.total; n < 53; n++) {
    const ticket = String(9900000000000 + n);
    const draft = {
      kind: 'sale',
      customerId: customer.id,
      supplierId: supplier.id,
      settlement: 'supplier_credit',
      purchaseSource: 'Synthetic booking desk',
      settlementReference: 'UX-' + ticket,
      pnr: 'UXPROB',
      sector: 'KUL-BKI',
      businessDate: day,
      accountingDate: day,
      travelDate: day,
      currency: 'MYR',
      lines: [
        {
          passenger: 'Synthetic Traveller',
          category: 'adult',
          issuer: '001',
          carrier: 'MH',
          ticketNumber: ticket,
          sell: '12',
          cost: '8',
          supplierTax: '0',
        },
      ],
    };
    await api('documents', { operationId: randomUUID(), draft });
  }
  const checkerCtx = await browser.newContext({ baseURL: origin });
  const priorDay = day.slice(0, 4) + '-01-20';
  try {
    const checker = await signedActor(checkerCtx, await checkerCtx.newPage(), 'checker');
    const historical = await api('sales-register', { pnr: 'UXHIST' });
    for (let n = historical.total; n < 3; n++) {
      const ticket = String(9910000000000 + n);
      const operation = (stage) => {
        const chars = digest('enterprise-ux-history-' + stage + '-' + ticket)
          .slice(0, 32)
          .split('');
        chars[12] = '4';
        chars[16] = '8';
        const hex = chars.join('');
        return [
          hex.slice(0, 8),
          hex.slice(8, 12),
          hex.slice(12, 16),
          hex.slice(16, 20),
          hex.slice(20),
        ].join('-');
      };
      const draft = {
        kind: 'sale',
        customerId: customer.id,
        supplierId: supplier.id,
        settlement: 'supplier_credit',
        purchaseSource: 'Synthetic booking desk',
        settlementReference: 'UX-' + ticket,
        pnr: 'UXHIST',
        sector: 'KUL-BKI',
        businessDate: priorDay,
        accountingDate: priorDay,
        travelDate: priorDay,
        currency: 'MYR',
        backdateReason: 'Synthetic historical browser measurement',
        lines: [
          {
            passenger: 'Synthetic Traveller',
            category: 'adult',
            issuer: '001',
            carrier: 'MH',
            ticketNumber: ticket,
            sell: '12',
            cost: '8',
            supplierTax: '0',
          },
        ],
      };
      const { id } = await api('documents', { operationId: operation('draft'), draft });
      const route = 'documents/' + id;
      await api(route + '/submit', { operationId: operation('submit'), expectedVersion: 1 });
      await checker.api(route + '/check', { operationId: operation('check'), expectedVersion: 2 });
      const review = await checker.api(route);
      assert.ok(review.review?.lines.length > 1);
      await checker.api(route + '/approve', {
        operationId: operation('approve'),
        expectedVersion: 2,
        digest: review.document.reviewDigest,
        executor: 'preparer',
      });
      const posted = await api(route + '/post', {
        operationId: operation('post'),
        expectedVersion: 3,
      });
      assert.ok(posted.journalId);
    }
  } finally {
    await checkerCtx.close();
  }
  const history = await api('sales-register', { pnr: 'UXHIST', status: 'posted' });
  assert.equal(history.total, 3);
  state.dataset = {
    historicalSales: history.total,
    historicalDate: priorDay,
    registerDrafts: (await api('sales-register', filter)).total,
    asOf: day,
  };
  assert.equal(state.dataset.registerDrafts, 53);
  await page.goto(base);
  await page.locator('main h1').first().waitFor();
  const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
  await nav.locator('a[href]').first().waitFor();
  const links = await nav
    .locator('a[href]')
    .evaluateAll((els) =>
      els.map((el) => ({ label: el.textContent.trim(), href: el.getAttribute('href') })),
    );
  const items = links.filter((item) => item.href === base || item.href.startsWith(base + '/'));
  assert.ok(items.length >= 45, 'Could not inventory all authorized navigation links');
  state.items = items.map((i) => ({
    label: clean(i.label),
    route: i.href.slice(base.length) || '/',
  }));
  async function navigate(href) {
    const link = nav.locator('a[href="' + href + '"]').first();
    await link.waitFor({ state: 'attached' });
    if (!(await link.isVisible())) {
      const group = link.locator('xpath=ancestor::details[1]/summary');
      if (await group.count()) await group.click();
    }
    await link.click();
    await page.waitForURL((url) => url.pathname === href);
    await page
      .locator('main')
      .getByRole('heading', { name: href === base ? 'Dashboard' : 'Receipt', exact: true })
      .first()
      .waitFor();
  }
  await measure('cold receipt navigation', () => navigate(base + '/ticketing'));
  await measure('warm dashboard navigation', () => navigate(base));
  await measure('warm receipt navigation', () => navigate(base + '/ticketing'));
  const toggle = page.getByLabel('Filter by PNR', { exact: true });
  await toggle.check();
  const field = page.getByLabel('PNR', { exact: true });
  await field.fill('UXPROB');
  await measure('apply receipt filter', async () => {
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/sales-register') && r.status() === 200),
      page.getByRole('button', { name: 'List View', exact: true }).click(),
    ]);
  });
  if (process.argv.includes('--profile-entry')) {
    for (let repeat = 1; repeat <= 3; repeat++) {
      await measure('repeat filter ' + repeat, async () => {
        await Promise.all([
          page.waitForResponse((r) => r.url().includes('/sales-register') && r.status() === 200),
          page.getByRole('button', { name: 'List View', exact: true }).click(),
        ]);
        await page
          .getByRole('table', { name: 'Sale receipts' })
          .locator('tbody tr')
          .first()
          .waitFor();
      });
    }
  }
  state.dataset.visibleReceiptRows = await page
    .getByRole('table', { name: 'Sale receipts' })
    .locator('tbody tr')
    .count();
  await measure('open new receipt', async () => {
    await page
      .getByRole('link', { name: 'New Receipt', exact: true })
      .or(page.getByRole('button', { name: 'New Receipt', exact: true }))
      .first()
      .click();
    await page.getByLabel('PNR', { exact: true }).first().waitFor();
    if (process.argv.includes('--profile-entry')) {
      const activeBefore = calls.filter(
        (row) => !row.end && /masters|lookups|financial-years/.test(row.route),
      ).length;
      await page.evaluate(() => {
        window.__workspaceProbe.watchInput = true;
      });
      const begin = now();
      await page.getByLabel('PNR', { exact: true }).first().fill('UXACTIVE');
      const elapsed = now() - begin;
      const activeAfter = calls.filter(
        (row) => !row.end && /masters|lookups|financial-years/.test(row.route),
      ).length;
      state.typingDuringLoad = { activeBefore, activeAfter, roundTripMs: elapsed };
    }
  });
  const pnr = page.getByLabel('PNR', { exact: true }).first();
  await measure('type receipt PNR', async () => {
    await pnr.fill('UXTEMP');
    assert.equal(await pnr.inputValue(), 'UXTEMP');
  });
  await pnr.fill('');
  if (process.argv.includes('--profile-entry')) {
    await page.getByRole('button', { name: 'Add ticket', exact: true }).click();
    await page.getByLabel('Selling amount 2', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.__beginTicketLineProfile();
    });
    const t = now();
    await page.getByLabel('Selling amount 1', { exact: true }).fill('17.25');
    await page
      .getByText('Net total', { exact: true })
      .first()
      .locator('..')
      .getByText(/17[.]25/)
      .waitFor();
    state.lineEdit = {
      subtotal: '17.25',
      subtotalMs: now() - t,
      ...(await page.evaluate(() => ({
        reactCommits: window.__workspaceProbe.lineProfile,
        inputEvents: window.__workspaceProbe.inputEvents,
      }))),
    };
    await page.evaluate(() => {
      delete window.__workspaceProbe.lineProfile;
    });
  }
  await capture('51-new-receipt');
  await page.goto(base);
  await quiet();
  for (const [i, item] of (process.argv.includes('--timings-only') ? [] : items).entries()) {
    const docs = calls.length;
    const res = await page.goto(item.href);
    await page.locator('main h1,main h2').first().waitFor();
    await quiet();
    const suffix = item.href.slice(base.length) || '/';
    const slug =
      suffix === '/' ? 'dashboard' : suffix.replace(/^\/+/, '').replace(/[^a-z0-9-]/gi, '-');
    const filename = String(i + 1).padStart(2, '0') + '-' + slug;
    const view = await layout();
    await capture(filename);
    const scripts = calls.slice(docs).filter((r) => r.kind === 'script');
    state.visits.push({
      screen: clean(item.label),
      route: suffix,
      status: res?.status(),
      ...view,
      filename: filename + '.png',
      scriptFiles: unique(scripts.map((r) => r.route)),
      compressedJsBytes: scripts.reduce((n, row) => n + (row.encodedBytes ?? 0), 0),
    });
    await json();
  }
  const sizes = [
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1536, 864],
    [1920, 1080],
    [2560, 1440],
    [820, 1180],
    [390, 844],
  ];
  const routes = [
    '',
    '/ticketing',
    '/ticketing/new-sale',
    '/trial-balance',
    '/master-entry/customer',
  ];
  for (const route of process.argv.includes('--timings-only') ? [] : routes) {
    const resp = await page.goto(base + route);
    if (resp?.status() !== 200) continue;
    await page.locator('main h1,main h2').first().waitFor();
    await quiet();
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      state.sizes.push({ route: route || '/', zoom: 1, physicalWidth: width, ...(await layout()) });
      if ([390, 820, 1280, 2560].includes(width))
        await capture('size-' + (route.replace(/[^a-z0-9]/gi, '-') || 'dashboard') + '-' + width);
    }
    for (const zoom of [0.8, 1.25]) {
      await page.setViewportSize({
        width: Math.round(1440 / zoom),
        height: Math.round(900 / zoom),
      });
      state.sizes.push({
        route: route || '/',
        zoom,
        physicalWidth: 1440,
        simulation:
          'Equivalent CSS viewport; device pixel raster and native browser zoom are separate.',
        ...(await layout()),
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  for (let i = 0; i < 3; i++) {
    await measure('repeat receipt ' + (i + 1), () => navigate(base + '/ticketing'));
    await measure('repeat dashboard ' + (i + 1), () => navigate(base));
  }
  state.completed = new Date().toISOString();
  console.log(
    JSON.stringify({
      buildId,
      items: items.length,
      registered: state.dataset,
      visits: state.visits.length,
      sizes: state.sizes.length,
      errors: state.errors.length,
    }),
  );
} finally {
  await json();
  await browser.close();
}
