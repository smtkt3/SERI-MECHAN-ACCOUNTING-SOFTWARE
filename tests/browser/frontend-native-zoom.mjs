import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sourceArg, origin, output] = process.argv.slice(2);
if (!sourceArg || !output || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
  throw Error('Provide the built fixture source, loopback origin and evidence directory.');
}
const source = resolve(sourceArg);
const { chromium } = createRequire(join(source, 'apps/web/package.json'))('@playwright/test');
const { password } = await import(
  pathToFileURL(join(source, 'tests/browser/auth-fixture.mjs')).href
);
const extension = await mkdtemp(join(tmpdir(), 'Seri-UX-zoom-'));
const manifest = join(extension, 'manifest.json'),
  worker = join(extension, 'worker.js');
await writeFile(
  manifest,
  JSON.stringify({
    manifest_version: 3,
    name: 'Local ERP zoom probe',
    version: '1',
    permissions: ['tabs'],
    host_permissions: ['http://127.0.0.1/*'],
    background: { service_worker: 'worker.js' },
  }),
);
await writeFile(worker, 'chrome.runtime.onInstalled.addListener(()=>{});');
await mkdir(output, { recursive: true });
const browser = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: null,
  reducedMotion: 'reduce',
  args: [
    '--window-size=1440,1000',
    '--disable-extensions-except=' + extension,
    '--load-extension=' + extension,
  ],
});
const observations = [];
try {
  const agent = browser.serviceWorkers()[0] ?? (await browser.waitForEvent('serviceworker'));
  const page = await browser.newPage();
  await page.goto(origin + '/sign-in');
  await page.getByLabel('Email address').fill('developer@workspace.example.invalid');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/workspace\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/);
  await page
    .getByText(/Local synthetic data/i)
    .first()
    .waitFor();
  const base = page.url().replace(/\/$/, '');
  const id = await agent.evaluate(
    async (url) => (await chrome.tabs.query({ url: url + '/*' }))[0]?.id,
    origin,
  );
  assert.ok(id);
  for (const route of [
    '',
    '/ticketing',
    '/ticketing/new-sale',
    '/trial-balance',
    '/master-entry/customer',
  ]) {
    await page.goto(base + route);
    await page.locator('main h1,main h2').first().waitFor();
    for (const requested of [0.8, 1, 1.25]) {
      const applied = await agent.evaluate(
        async ({ id, requested }) => {
          await chrome.tabs.setZoom(id, requested);
          return chrome.tabs.getZoom(id);
        },
        { id, requested },
      );
      assert.equal(applied, requested);
      await page.waitForFunction((value) => Math.abs(devicePixelRatio - value) < 0.01, requested);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const result = await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        documentWidth: document.documentElement.scrollWidth,
        heading: document.querySelector('main h1,main h2')?.textContent,
      }));
      const filename =
        'native-' +
        (route.slice(1).replaceAll('/', '-') || 'dashboard') +
        '-' +
        Math.round(applied * 100) +
        '.png';
      await page.screenshot({ path: join(output, filename), animations: 'disabled' });
      observations.push({ route: route || '/', applied, ...result, filename });
    }
  }
  await writeFile(join(output, 'native-zoom.json'), JSON.stringify(observations, null, 2) + '\n');
  await agent.evaluate(async (id) => chrome.tabs.setZoom(id, 1), id);
  await page.waitForFunction(() => devicePixelRatio === 1);
  const detailScreens = [
    ['/journals/new'],
    ['/payment-vouchers/new'],
    ['/receive-vouchers/new'],
    ['/contra-vouchers/new'],
    ['/payment-vouchers/supplier'],
    ['/payment-vouchers/supplier-new'],
    ['/hotel-invoices/new'],
    ['/incentive-invoices/new'],
    ['/quotations/new'],
    ['/ticketing/refund-new'],
    ['/ticketing/receipt-vouchers'],
    ['/ticket-dashboard/receivables'],
    ['/ticket-dashboard/payables'],
    ['/report-settings'],
    ['/master-entry/account', 'New account'],
    ['/master-entry/agent', 'Add agent'],
    ['/master-entry/asset', 'New asset'],
    ['/master-entry/carrier', 'Add carrier'],
    ['/master-entry/customer', 'New customer'],
    ['/master-entry/fiscal-year', 'New fiscal year'],
    ['/master-entry/hotel', 'Add hotel'],
    ['/master-entry/route', 'Add route'],
    ['/master-entry/sector', 'Add sector'],
    ['/master-entry/source', 'Add source'],
    ['/user-access/events', 'New event'],
    ['/user-access/accessibility', 'New role'],
  ];
  const details = [];
  for (const [route, action] of detailScreens) {
    const response = await page.goto(base + route);
    await page.locator('main h1,main h2').first().waitFor();
    if (action) await page.getByRole('button', { name: action, exact: true }).click();
    await page.waitForLoadState('networkidle', { timeout: 9000 }).catch(() => {});
    const result = await page.evaluate(() => ({
      headings: [...document.querySelectorAll('main h1,main h2,main h3')]
        .filter((e) => e.getClientRects().length)
        .map((e) => e.textContent?.trim()),
      documentWidth: document.documentElement.scrollWidth,
      viewport: innerWidth,
      inputHeights: [
        ...new Set(
          [
            ...document.querySelectorAll(
              'main input:not([type=checkbox]):not([type=radio]):not([type=hidden]), main select',
            ),
          ]
            .filter((el) => el.getClientRects().length)
            .map((el) => Math.round(el.getBoundingClientRect().height)),
        ),
      ].sort((a, b) => a - b),
      controls: document.querySelectorAll('main input,main select,main textarea,main button')
        .length,
    }));
    const filename = 'layout-' + route.substring(1).replaceAll('/', '-') + '.png';
    await page.screenshot({ path: join(output, filename), animations: 'disabled' });
    details.push({
      route,
      action: action ?? null,
      status: response?.status(),
      ...result,
      filename,
    });
    await writeFile(join(output, 'detail-layouts.json'), JSON.stringify(details, null, 2) + '\n');
  }
  console.log(
    'Native Chromium zoom observations ' +
      observations.length +
      ', secondary layouts ' +
      details.length,
  );
} finally {
  await browser.close();
  await unlink(worker);
  await unlink(manifest);
  await rmdir(extension);
}
