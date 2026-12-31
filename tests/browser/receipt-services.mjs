// Browser-to-PostgreSQL rehearsal. The transport for the synthetic receipt is
// intercepted before it can reach either installed company. No commit.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { password } from './auth-fixture.mjs';

const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const api = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { chromium, expect } = web('@playwright/test');
const { ticketReviseSchema } = api('@erp/contracts');
const { postingCommandSchema, verifyJournalEffects } = api('@erp/accounting-engine');
const qa = process.env.RECEIPT_TEST_CONTAINER;
assert.match(qa ?? '', /^seri-ticket-actions-qa-[a-z0-9-]+$/);
assert.equal(
  execFileSync(
    'docker',
    [
      'inspect',
      qa,
      '--format',
      '{{index .Config.Labels "seri.disposable"}} {{.HostConfig.NetworkMode}}',
    ],
    { encoding: 'utf8' },
  ).trim(),
  'ticket-actions none',
);
const migration = readFileSync(
  new URL(
    '../../packages/database/prisma/migrations/20261222210000_receipt_ticket_services/migration.sql',
    import.meta.url,
  ),
  'utf8',
);
assert.match(migration, /COMMIT;\s*$/);
const setup = readFileSync(
  new URL('../integration/receipt-services-rehearsal.sql', import.meta.url),
  'utf8',
).split('SELECT travel.ticketing_read')[0];
const browser = await chromium.launch({ headless: true });

async function exercise(bd) {
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const name = bd ? 'BD' : 'MY';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(60000);
  page.on('response', (res) => {
    if (res.status() >= 400)
      process.stderr.write(
        name + ' browser HTTP ' + res.status() + ' ' + res.request().resourceType() + '\n',
      );
  });
  page.on('pageerror', (err) => process.stderr.write(name + ' browser ' + err.name + '\n'));
  const db = spawn(
    'docker',
    [
      'exec',
      '-i',
      qa,
      'psql',
      '-X',
      '-U',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=terse',
      '-qAt',
      '-d',
      bd ? 'seri_bd_development' : 'erp_phase07_browser',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: db.stdout })[Symbol.asyncIterator]();
  async function sql(query) {
    db.stdin.write(query + '\n\\echo END_RECEIPT\n');
    let result;
    for (;;) {
      const { done, value } = await lines.next();
      assert(!done, 'Rehearsal database closed');
      if (value === 'END_RECEIPT') return result;
      if (value) result = JSON.parse(value);
    }
  }
  const button = (name) => page.getByRole('button', { name, exact: true });
  const get = "SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}');";
  try {
    await sql(
      'SET ROLE erp_migrator;\n' +
        migration.replace(/COMMIT;\s*$/, 'RESET ROLE;') +
        '\n' +
        setup.replace(/^BEGIN;/m, ''),
    );
    const first = await sql(get);
    assert(first.receiptEdit.canPostChange);
    const id = first.document.id;
    const target = 'travel/ticketing/documents/' + id;
    await page.goto(origin + '/sign-in');
    await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await page
      .getByLabel('Password', { exact: true })
      .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
    await button('Sign in').click();
    await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { waitUntil: 'commit' });
    process.stdout.write(name + ' workspace sign-in passed\n');
    if (bd) {
      await button('Company records').or(button('UI walkthrough')).waitFor();
      if (await button('Company records').isVisible()) await button('Company records').click();
      await button('UI walkthrough').waitFor();
      await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    }
    await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
    const root = new URL(page.url()).pathname;
    const posted = [];
    await page.route(origin + '/**', async (route) => {
      const req = route.request();
      const action = bd && req.headers()['next-action'] && req.postData();
      const packet = action
        ? JSON.parse(action).find((x) => x?.path?.startsWith('travel/ticketing/'))
        : null;
      const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
      if (!path?.startsWith('travel/ticketing/')) return route.fallback();
      let data;
      const method = packet?.method ?? req.method();
      if (path === target + '/ticket-changes' && method === 'GET') data = { items: [] };
      else if (path === target && method === 'GET') data = await sql(get);
      else if (path === target && method === 'PATCH') {
        const body = ticketReviseSchema.parse(packet?.body ?? req.postDataJSON());
        assert(body.postChange);
        const encoded = Buffer.from(JSON.stringify(body)).toString('hex');
        const result = await sql(
          "SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',convert_from(decode('" +
            encoded +
            "','hex'),'UTF8')::jsonb);",
        );
        verifyJournalEffects(postingCommandSchema.parse(result.command), result.receipt);
        assert.equal(result.id, id);
        posted.push(body.change.kind);
        data = { id, journalId: result.journalId };
      } else return route.abort();
      return packet
        ? route.fulfill({
            contentType: 'text/x-component',
            body: '0:' + JSON.stringify({ a: { ok: true, data } }) + '\n',
          })
        : route.fulfill({ json: data });
    });
    await page.goto(origin + root + '/ticketing/' + id);
    await button('Edit Receipt').waitFor();
    await expect(button('Reissue')).toBeVisible();
    await button('Ancillary').click();
    const fill = (key, val) => page.locator('form[aria-label] [name="' + key + '"]').fill(val);
    await fill('reference', 'UI-BAG');
    await fill('cost', '50');
    await fill('sell', '80.25');
    await fill('agencyFee', '9.75');
    await expect(page.locator('.service-check')).toContainText('90.00');
    await button('Save & Post').click();
    await page.getByText('UI-BAG', { exact: true }).first().waitFor();
    await expect(button('Receive Voucher')).toBeVisible();
    await button('Reissue').click();
    await fill('linkedTicket', '1234567891001');
    await fill('fareDifference', '100');
    await fill('taxDifference', '20');
    await fill('airlinePenalty', '15');
    await fill('agencyFee', '5');
    await expect(page.locator('.service-check')).toContainText('230.00');
    await page.getByLabel('Penalty paid by').selectOption('agency');
    await expect(page.locator('.service-check')).toContainText('215.00');
    await button('Save & Post').click();
    await page
      .getByText('Reissue posted to ' + first.document.documentNumber)
      .first()
      .waitFor();
    await page.reload();
    await button('Reissue').waitFor();
    await expect(page.getByText('UI-BAG', { exact: true }).first()).toBeVisible();
    const final = await sql(get);
    assert.equal(final.document.documentNumber, first.document.documentNumber);
    assert.equal(final.saleItem.remaining, '215.0000');
    assert.equal(final.draft.lines[0].ticketNumber, '1234567891001');
    assert.deepEqual(posted, ['ancillary', 'reissue']);
    await sql('SET CONSTRAINTS ALL IMMEDIATE; ROLLBACK;');
    process.stdout.write(
      name +
        ' receipt UI, two contract-validated writes, journal effects, reload and rollback passed\n',
    );
  } finally {
    db.stdin.end();
    await page.close();
  }
}
try {
  for (const bd of [false, true])
    if (!process.argv.includes(bd ? '--my-only' : '--bd-only')) await exercise(bd);
} finally {
  await browser.close();
}
