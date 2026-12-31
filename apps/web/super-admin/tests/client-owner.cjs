// Render the actual owner controls with all HTTP requests intercepted before navigation.
const { chromium } = require('@playwright/test');
const { build } = require('../../../../node_modules/.pnpm/node_modules/esbuild');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function check() {
  const web = path.resolve(__dirname, '../..');
  const tenantId = randomUUID(),
    companyId = randomUUID();
  const bundle = await build({
    absWorkingDir: web,
    stdin: {
      contents: `
   import {createRoot} from 'react-dom/client';
   import {SubscriberNotices} from './src/features/workspace/subscriber-notices';
   createRoot(document.querySelector('main')).render(<SubscriberNotices generation="test" tenantId="${tenantId}" companyId="${companyId}"/>);
 `,
      loader: 'tsx',
      resolveDir: web,
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.NEXT_PUBLIC_WORKSPACE_EDITION': '"MY"',
    },
    jsx: 'automatic',
    alias: { '@': path.join(web, 'src') },
    bundle: true,
    write: false,
    outdir: 'out',
    platform: 'browser',
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      acceptDownloads: true,
      viewport: { width: 390, height: 844 },
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const until = new Date(Date.now() + 900000).toISOString();
    const settings = {
      summary: true,
      csv: true,
      referenceLabel: 'Flight code',
      booking: true,
      payment: false,
    };
    const state = {
      id: tenantId,
      version: 4,
      active: true,
      plan: 'Agency',
      currency: 'MYR',
      seats: 5,
      branches: 1,
      live: settings,
      connectors: ['booking', 'payment'].map((kind) => ({
        kind,
        configured: true,
        checks: 1,
        uses: 1,
        errors: 0,
        last: 'passed',
      })),
      sandbox: {
        id: randomUUID(),
        settings: { ...settings, payment: true },
        state: 'review',
        created: new Date().toISOString(),
        until,
        tested: ['payment', 'booking'],
      },
      support: {
        id: randomUUID(),
        operator: randomUUID(),
        scope: 'configuration',
        reason: 'Review staff limits',
        minutes: 15,
        status: 'pending',
        until,
      },
      history: [],
    };
    let owner = false;
    const origin = 'http://127.0.0.1:54877';
    await page.route('**/*', async (r) => {
      const req = r.request();
      if (req.url() === origin + '/')
        return r.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><style>*{box-sizing:border-box}</style><main></main>',
        });
      if (req.url() !== origin + '/api/subscriber') return r.abort();
      assert.equal(req.headers()['x-workspace-session'], 'test');
      const body = req.postDataJSON();
      assert.equal(body.tenantId, tenantId);
      assert.equal(body.companyId, companyId);
      if (body.action === 'read') return r.fulfill({ json: { owner, messages: [] } });
      assert(owner);
      assert.equal(body.action, 'workspace');
      const { change, id, version } = body.request;
      assert.equal(id, tenantId);
      delete state.result;
      if (change.type !== 'read') {
        assert.equal(version, state.version);
        state.version++;
      }
      switch (change.type) {
        case 'read':
        case 'export':
          break;
        case 'review':
          assert.equal(change.id, state.sandbox.id);
          state.sandbox.state = change.accept ? 'approved' : 'declined';
          break;
        case 'consent':
          assert.equal(change.id, state.support.id);
          state.support.status = change.accept ? 'active' : 'declined';
          break;
        case 'revoke':
          assert.equal(change.id, state.support.id);
          state.support.status = 'revoked';
          break;
        case 'lookup':
          assert.equal(change.reference, 'DEMO-B01');
          state.result = { kind: change.kind, reference: change.reference, status: 'confirmed' };
          break;
        default:
          throw Error(change.type);
      }
      return r.fulfill({ json: state });
    });
    page.setDefaultTimeout(13000);
    await page.goto(origin);
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text });
    }
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    await click('Subscriber notices');
    await page.getByText('No announcements yet.').waitFor();
    assert.equal(await button('Client workspace').count(), 0);
    await click('Close');
    await page.locator('dialog').waitFor({ state: 'hidden' });
    owner = true;
    await click('Subscriber notices');
    await click('Client workspace');
    await click('Review proposed changes');
    assert.equal(await button('Activate release').count(), 0);
    await click('Approve release');
    await button('Approve release').waitFor({ state: 'hidden' });
    assert.equal(state.sandbox.state, 'approved');
    await click('Support');
    await click('Allow access');
    await button('Revoke access').waitFor();
    assert.equal(state.support.status, 'active');
    assert.equal(await button('View diagnostics').count(), 0);
    await click('Revoke access');
    await page.getByText('revoked', { exact: true }).waitFor();
    await click('APIs');
    await page.getByLabel('Flight code').fill('demo-b01');
    await click('Look up booking');
    await page.getByText('DEMO-B01 · confirmed').waitFor();
    assert.equal(await button('Look up payment').count(), 0);
    assert(await page.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await click('Features');
    const download = page.waitForEvent('download');
    await click('Download CSV');
    assert.equal((await download).suggestedFilename(), 'connector-usage.csv');
    assert.deepEqual(errors, []);
    process.stdout.write(
      'Owner approval, staff isolation, support consent and revocation, lookup, CSV and mobile layout passed.\n',
    );
  } finally {
    await browser.close();
  }
}
check().catch((e) => {
  process.stderr.write(String(e.stack) + '\n');
  process.exitCode = 1;
});
