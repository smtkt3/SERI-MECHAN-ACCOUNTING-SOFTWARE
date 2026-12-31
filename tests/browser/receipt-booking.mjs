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
const {
  ticketDocumentCreateSchema,
  ticketRefundSourceSchema,
  ticketRefundRecordSchema,
  ticketRefundSaveSchema,
  ticketSaleRegisterSchema,
} = api('@erp/contracts');
const { postingCommandSchema, verifyJournalEffects } = api('@erp/accounting-engine');
const qa = process.env.RECEIPT_TEST_CONTAINER;
const services = process.argv.includes('--ancillaries');
const restore = /^seritrip-restore-(my|bd)-local-([0-9a-f]{32})$/.exec(qa ?? '');
if (restore) {
  assert(process.argv.includes('--' + restore[1] + '-only') && services);
}
const corrections = services && /^seri-correction-qa-[a-z0-9-]+$/.test(qa ?? '');
const lifecycle =
  !!restore || corrections || (services && /^seri-lifecycle-qa-[a-z0-9-]+$/.test(qa ?? ''));
assert.match(
  qa ?? '',
  restore
    ? /^seritrip-restore-(my|bd)-local-[0-9a-f]{32}$/
    : lifecycle
      ? /^seri-(?:correction|lifecycle)-qa-[a-z0-9-]+$/
      : services
        ? /^seri-ancillary-qa-[a-z0-9-]+$/
        : /^seri-receipt-group-qa-[a-z0-9-]+$/,
);
assert.equal(
  execFileSync(
    'docker',
    [
      'inspect',
      qa,
      '--format',
      restore
        ? '{{index .Config.Labels "seritrip.restore"}} {{.HostConfig.NetworkMode}}'
        : '{{index .Config.Labels "seri.disposable"}} {{.HostConfig.NetworkMode}}',
    ],
    { encoding: 'utf8' },
  ).trim(),
  restore ? restore[2] + ' none' : 'ticket-actions none',
);
const migrations = corrections
  ? ['20261223170000_receipt_payment_corrections', '20261224180000_receipt_combined_edit']
  : services
    ? [
        '20261223130000_receipt_ancillary',
        '20261223131000_receipt_ancillary_balances',
        '20261223132000_ancillary_supplier_recovery',
      ]
    : ['20261223100000_receipt_booking_details'];
const ddl = migrations
  .map((name, i) => {
    const sql = readFileSync(
      new URL(
        '../../packages/database/prisma/migrations/' + name + '/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );
    assert.match(sql, /COMMIT;\s*$/);
    const part = i ? sql.replace(/^BEGIN;/, '') : sql;
    return i === migrations.length - 1 ? part : part.replace(/COMMIT;\s*$/, '');
  })
  .join('\n');
const sourceLinks = process.argv.includes('--source-links');
const calculatorTest = sourceLinks && process.env.RECEIPT_PRICING_QA === '1';
if (sourceLinks) assert(restore && process.argv.includes('--multi'));
const setup = readFileSync(
  new URL('../integration/receipt-booking-rehearsal.sql', import.meta.url),
  'utf8',
)
  .split('-- Run entirely')[0]
  .replace('WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections', (start) =>
    sourceLinks
      ? "WHERE ((:'bd'::boolean AND s.code='BD-TEST-SOURCE') OR (NOT :'bd'::boolean AND s.name='IATA KUL')) AND " +
        start.slice(6)
      : start,
  )
  .replace(
    '-- Bind the disposable operator',
    calculatorTest
      ? String.raw`
-- Route management runs as the original company operator, before the test
-- assigns a branch. The receipt itself runs with the narrower assignment.
SET LOCAL jit=off;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SELECT x AS demo_route FROM jsonb_array_elements(travel.ticket_master(:'sub','aal2','qa-rate','list','{"kind":"route"}')) x
 WHERE x->>'name'='KUL/DAC/KUL' LIMIT 1 \gset
SELECT travel.ticket_master(:'sub','aal2','qa-rate','edit',jsonb_build_object(
 'id',:'demo_route'::jsonb->>'id','code',:'demo_route'::jsonb->>'code','kind','route','active',true,
 'expectedVersion',:'demo_route'::jsonb->'version','operationId',gen_random_uuid(),
 'name','KUL/DAC/KUL','sector','KUL/DAC/KUL','details',
 ((:'demo_route'::jsonb->'details') - ARRAY['routeFee','sourceCommissions'])||jsonb_build_object('commissionRate','7','taxAmount','200')
 )) AS demo_edit \gset
RESET ROLE;
-- Bind the disposable operator`
      : '-- Bind the disposable operator',
  )
  .replace('\\echo Staff lookup contains only assigned branch', '');
const buyerTest = process.argv.includes('--buyer-transfer');
const paidSource = process.argv.includes('--paid-source');
const multi = process.argv.includes('--multi');
if (paidSource) assert(multi && corrections && process.argv.includes('--correct-source'));
const paidFixture = paidSource
  ? readFileSync(new URL('../integration/receipt-paid-source.sql', import.meta.url), 'utf8')
      .replace(
        '\\ir receipt-setup.psql',
        readFileSync(new URL('../integration/receipt-setup.psql', import.meta.url), 'utf8'),
      )
      .replaceAll('\r', '')
  : '';
function paidSection(from, to) {
  const start = paidFixture.indexOf(from);
  const end = paidFixture.indexOf(to, start);
  assert(start >= 0 && end > start);
  return paidFixture.slice(start, end);
}
const fit = multi || process.argv.includes('--fit');
const size = fit ? 9 : 250;
async function checkSheets(preview) {
  const sheets = await preview.locator('.a5-sheet').evaluateAll((all) =>
    all.map((sheet, i) => {
      const rect = sheet.getBoundingClientRect();
      const end = sheet.querySelector('.a5-foot').getBoundingClientRect();
      return {
        i,
        width: rect.width,
        height: rect.height,
        margin: rect.bottom - end.bottom,
        over: sheet.scrollWidth - sheet.clientWidth,
      };
    }),
  );
  assert(sheets.length > 0);
  for (const s of sheets)
    assert(
      Math.abs(s.width - 794) < 2 && Math.abs(s.height - 556) < 2 && s.margin > 16 && s.over <= 1,
      JSON.stringify(s),
    );
}
const browser = await chromium.launch({ headless: true });

async function exercise(bd) {
  const start = Date.now();
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const name = bd ? 'BD' : 'MY';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(services && !sourceLinks ? 20000 : 50000);
  page.on('response', (res) => {
    if (res.status() >= 400)
      process.stderr.write(
        name +
          ' browser HTTP ' +
          res.status() +
          ' ' +
          new URL(res.url()).pathname.split('/').at(-1) +
          '\n',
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
  // Refetch and post-commit assertions can overlap. psql has one result stream.
  let queue = Promise.resolve();
  function sql(query) {
    queue = queue.then(() => execute(query));
    return queue;
  }
  async function execute(query) {
    db.stdin.write(query + '\n\\echo END_RECEIPT\n');
    let result;
    for (;;) {
      const { done, value } = await lines.next();
      assert(!done, 'Rehearsal database closed');
      if (value === 'END_RECEIPT') return result;
      if (value) result = JSON.parse(value);
    }
  }
  async function finishRehearsal() {
    // A redirect can refetch the receipt after the last assertion. Leave the
    // app before removing the handlers, then drain reads before rollback.
    await page.goto('about:blank');
    await page.unrouteAll({ behavior: 'wait' });
    await sql('SET CONSTRAINTS ALL IMMEDIATE; ROLLBACK;');
  }
  async function checkSuppliers(amounts) {
    if (sourceLinks) {
      const accounts = await sql(`RESET ROLE;
        SELECT jsonb_agg(a.code ORDER BY i.booking_index)
        FROM finance.ticket_open_items i JOIN accounting.accounts a ON a.id=i.control_account_id
        WHERE i.document_id=:'sale' AND i.kind='payable';
        SET LOCAL ROLE erp_app_runtime;`);
      assert.deepEqual(
        accounts,
        calculatorTest ? ['2111'] : bd ? ['2111', '2111'] : ['2111', '20000001'],
      );
      process.stdout.write(
        name + ' supplier controls verified in booking order: ' + accounts.join(' / ') + '\n',
      );
    }
    const ledger = await sql(`RESET ROLE;
      SELECT jsonb_agg(jsonb_build_object('amount',i.amount::text, 'correct',i.party_id=coalesce(
        (p.policy_payload#>>ARRAY['ticketDirectSaleV1','sources',travel.booking(r.draft,i.booking_index)->>'sourceId','supplierId'])::uuid,
        CASE WHEN ${sourceLinks} THEN (SELECT (s.details->>'supplierId')::uuid FROM travel.ticket_master_entries s
           WHERE s.tenant_id=i.tenant_id AND s.company_id=i.company_id AND s.kind='source'
             AND s.id::text=travel.booking(r.draft,i.booking_index)->>'sourceId') END),
        'matches',(SELECT sum(l.base_credit-l.base_debit) FROM accounting.journal_lines l WHERE l.subledger_id=i.id::text AND l.account_id=i.control_account_id)=i.amount)
        ORDER BY i.booking_index)
      FROM finance.ticket_open_items i JOIN travel.current_ticket_revisions r ON r.document_id=i.document_id AND r.company_id=i.company_id AND r.tenant_id=i.tenant_id
      JOIN config.accounting_policy_versions p ON p.company_id=i.company_id AND p.status='approved'
      WHERE i.document_id=:'sale' AND i.kind='payable';
      SET LOCAL ROLE erp_app_runtime;`);
    assert.deepEqual(
      ledger,
      amounts.map((amount) => ({ amount, correct: true, matches: true })),
    );
  }
  const button = (name) => page.getByRole('button', { name, exact: true });
  const get = "SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}');";
  try {
    const receiptVersion = corrections
      ? await sql(
          "SELECT CASE WHEN to_regclass('travel.receipt_change_parts') IS NOT NULL THEN 2 WHEN to_regclass('travel.receipt_control_events') IS NOT NULL THEN 1 ELSE 0 END;",
        )
      : 0;
    const upgrade =
      receiptVersion === 1
        ? readFileSync(
            new URL(
              '../../packages/database/prisma/migrations/20261224180000_receipt_combined_edit/migration.sql',
              import.meta.url,
            ),
            'utf8',
          )
        : ddl;
    await sql(
      (lifecycle && !corrections) || receiptVersion === 2
        ? setup
        : 'SET ROLE erp_migrator;\n' +
            upgrade.replace(/COMMIT;\s*$/, 'RESET ROLE;') +
            '\n' +
            setup.replace(/^BEGIN;/m, ''),
    );
    // The disconnected restore has no planner statistics. Avoid compiling the
    // same fixture-only lookup for every simulated request in this transaction.
    if (corrections || sourceLinks) await sql('SET LOCAL jit=off;');
    const info = await sql(
      "RESET ROLE;SELECT jsonb_build_object('customer',:'customer','branch',:'branch','source',:'source','name',(SELECT name FROM platform.branches WHERE id=:'branch'),'day',:'today');SET LOCAL ROLE erp_app_runtime;",
    );
    if (multi) {
      info.other = await sql(`RESET ROLE;
        SELECT to_jsonb(s.id) FROM travel.ticket_master_entries s JOIN config.accounting_policy_versions v
        ON s.company_id=v.company_id AND v.status='approved'
        WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND s.id<>:'source'
        AND ${sourceLinks ? (bd ? "s.code='BD-TEST-SOURCE-2'" : "s.name='IATA US BANGLA'") : "v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text"} LIMIT 1;
        SET LOCAL ROLE erp_app_runtime;`);
      assert.ok(info.other);
      assert.notEqual(info.other, info.source);
    }
    if (sourceLinks) {
      await sql(`RESET ROLE;
        INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,details,created_by,correlation,operation_id,fingerprint)
         VALUES(gen_random_uuid(),:'t',:'c','source','QA-UNLINKED','QA Unlinked','{}',:'actor','test',gen_random_uuid(),repeat('e',64));
        SET LOCAL ROLE erp_app_runtime;`);
    }
    // Add a mapped route in the rolled-back company only. The BD directory can be empty.
    const extraOptions = multi
      ? await sql(`RESET ROLE;
      SELECT gen_random_uuid() AS qa_air, gen_random_uuid() AS qa_sector, gen_random_uuid() AS qa_route \\gset
      INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,sector,details,created_by,correlation,operation_id,fingerprint)
      VALUES
        (:'qa_air',:'t',:'c','carrier','779','BS',null,'{}',:'actor','qa-journey',gen_random_uuid(),repeat('a',64)),
        (:'qa_sector',:'t',:'c','sector','QA-LEG','DAC/CGP',null,'{"flightType":"domestic"}',:'actor','qa-journey',gen_random_uuid(),repeat('b',64)),
        (:'qa_route',:'t',:'c','route','QA-ROUTE','DAC/CGP','DAC/CGP',jsonb_build_object('carrierId',:'qa_air','sectorId',:'qa_sector'),:'actor','qa-journey',gen_random_uuid(),repeat('c',64));
      SET LOCAL ROLE erp_app_runtime;
      SELECT jsonb_object_agg(k||'s',travel.ticket_master(:'sub','aal2','qa-journey','list',jsonb_build_object('kind',k)))
      FROM unnest(ARRAY['carrier','sector','route','source']) k;`)
      : null;
    if (buyerTest) {
      assert(multi && corrections);
      await sql(`RESET ROLE;
      INSERT INTO accounting.accounts (id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,updated_at,account_subtype,status,is_posting_account)
       VALUES(gen_random_uuid(),:'t',:'c','2210088','QA purchase card','liability','current_liability','credit',now(),'credit_card','active',true);
      SET LOCAL ROLE erp_app_runtime;
      SELECT travel.ticketing_write(:'sub','aal2','qa','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),'kind','agent','code','QATRANSFER','name','QA Correct Agency','termsDays',10));`);
    }
    await page.goto(origin + '/sign-in');
    await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await page
      .getByLabel('Password', { exact: true })
      .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
    await button('Sign in').click();
    await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/, {
      waitUntil: 'commit',
      timeout: 60000,
    });
    process.stdout.write(name + ' workspace sign-in passed\n');
    if (bd) {
      await button('Company records').or(button('UI walkthrough')).waitFor();
      if (await button('Company records').isVisible()) await button('Company records').click();
      await button('UI walkthrough').waitFor();
      await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    }
    await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
    const root = new URL(page.url()).pathname;
    await button('Ticket Summary').click();
    const filter = page.getByRole('combobox', { name: 'Booking type' });
    await filter.selectOption(fit ? 'FIT' : 'GROUP');
    await button('Show tickets').click();
    await expect(page.locator('.issuance-total')).toContainText(/FIT \d+ · Group \d+/, {
      timeout: 30000,
    });
    process.stdout.write(name + ' Ticket Summary booking filter passed\n');
    if (services) {
      await button('Close').click();
      await button('Ancillary profit').click();
      await page.getByRole('table', { name: 'Ancillary profitability' }).waitFor();
      await page.getByRole('combobox', { name: 'Group by' }).selectOption('Airline');
      await page.getByRole('columnheader', { name: 'Airline', exact: true }).waitFor();
      await button('Close').click();
    }
    // BD requests are serialized through React Server Actions. Drop React's
    // undefined marker before validating the JSON body, as the server does.
    let pending;
    // Server actions on BD can be queued behind earlier directory lookups.
    // Verify that the intercepted body is the exact request the form submitted.
    async function captureDocument(submit) {
      const endpoint = 'travel/ticketing/documents';
      function payload(request) {
        if (request.method() !== 'POST') return;
        if (!bd) {
          if (new URL(request.url()).pathname.endsWith('/' + endpoint))
            return request.postDataJSON();
          return;
        }
        if (!request.headers()['next-action']) return;
        return JSON.parse(request.postData() ?? '[]', (_, v) =>
          v === '$undefined' ? undefined : v,
        ).find((command) => command?.path === endpoint && command.method === 'POST')?.body;
      }
      const [request] = await Promise.all([
        page
          .waitForRequest((req) => Boolean(payload(req)))
          .catch(async (err) => {
            const fields = await page
              .locator('[aria-invalid=true]')
              .evaluateAll((rows) =>
                rows.map((el) => el.getAttribute('aria-label') ?? el.getAttribute('name')),
              );
            process.stderr.write('Receipt validation fields: ' + JSON.stringify(fields) + '\n');
            throw err;
          }),
        submit.click(),
      ]);
      await expect.poll(() => Boolean(pending), { timeout: 5000 }).toBe(true);
      assert.deepEqual(
        ticketDocumentCreateSchema.parse(pending),
        ticketDocumentCreateSchema.parse(payload(request)),
      );
    }
    const { brandingPath, companyPrintingSchema, brandQuerySchema } = api('@erp/contracts');
    // Send the repository's Prisma SQL over the existing rollback-only psql
    // session. Hex-encoded bind values keep the psql command stream data-free.
    const context = await sql(
      "SELECT jsonb_build_object('tenantId',:'t','companyId',:'c','userId',:'actor','scopeLevel','company');",
    );
    function profileQuery(stmt, write) {
      const binds = [];
      const query = stmt.text.replace(/\$(\d+)/g, (_, n) => {
        const value = stmt.values[n - 1];
        if (value == null) return 'NULL';
        binds.push(Buffer.from(String(value)).toString('hex'));
        return (
          'convert_from(decode($' +
          binds.length +
          ",'hex'),'UTF8')" +
          (typeof value === 'number' ? '::integer' : '')
        );
      });
      const command = write
        ? 'WITH applied AS (' + query + ' RETURNING 1) SELECT count(*) FROM applied'
        : "SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (" + query + ') r';
      return sql(command + '\n\\bind ' + binds.join(' ') + '\n\\g');
    }
    const { PrismaPortalSettingsRepository } = api(
      './dist/modules/integrations/infrastructure/prisma-portal-settings.repository.js',
    );
    const profiles = new PrismaPortalSettingsRepository({
      runInTenantTransaction(scope, run) {
        assert.equal(scope.companyId, context.companyId);
        return run({
          $queryRaw: (s) => profileQuery(s, false),
          $executeRaw: (s) => profileQuery(s, true),
        });
      },
    });
    if (sourceLinks) {
      await page.goto(origin + root + '/master-entry/source');
      await expect(page.getByText('Posting ready', { exact: true })).toHaveCount(bd ? 2 : 3, {
        timeout: 25000,
      });
      if (!bd) {
        await expect(page.getByRole('row').filter({ hasText: 'IATA US BANGLA' })).toContainText(
          '20000001 · IATA US BANGLA',
        );
        await expect(page.getByRole('row').filter({ hasText: 'IATA KUL' })).toContainText('2111');
      }
      process.stdout.write(name + ' running Sources Info shows ready mappings\n');
    }
    // Reuse the same synthetic directory until a write changes the test receipt.
    const readDirectory = () =>
      sql(
        "SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{\"supplierDirectory\":\"true\"}');",
      );
    const initialDirectory = buyerTest || sourceLinks ? await readDirectory() : undefined;
    if (sourceLinks) {
      assert.equal(initialDirectory.sourcePosting[info.source], 'ready');
      assert.equal(initialDirectory.sourcePosting[info.other], 'ready');
      assert.equal(
        initialDirectory.sourcePosting[
          extraOptions.sources.find((x) => x.code === 'QA-UNLINKED').id
        ],
        'unlinked',
      );
    }
    if (buyerTest) assert.equal(initialDirectory.branches[0].id, info.branch);
    let postedDirectory;
    let calculatorReceipt;
    let template;
    const exerciseRecovery = bd && !multi && process.argv.includes('--recover-sources');
    let sourceReads = 0;

    await page.route(origin + '/**', async (route) => {
      const req = route.request();
      const action = bd && req.headers()['next-action'] && req.postData();
      const packet = action
        ? JSON.parse(action, (_, value) => (value === '$undefined' ? undefined : value)).find(
            (x) => x?.path === brandingPath || x?.path?.startsWith('travel/ticketing/'),
          )
        : null;
      const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
      if (
        calculatorReceipt &&
        path === 'travel/ticketing/documents/' + calculatorReceipt.document.id &&
        (packet?.method ?? req.method()) === 'GET'
      ) {
        return bd
          ? route.fulfill({
              status: 200,
              contentType: 'text/x-component',
              body:
                '0:{"a":"$@1","f":"","i":false}\n1:' +
                JSON.stringify({ ok: true, data: calculatorReceipt }) +
                '\n',
            })
          : route.fulfill({ json: calculatorReceipt });
      }
      if (path === brandingPath) {
        const method = packet?.method ?? req.method();
        const params = packet?.parameters ?? Object.fromEntries(new URL(req.url()).searchParams);
        const query = brandQuerySchema.parse({
          document: params.document ?? 'settings',
          journalId: params.journalId,
          voucherId: params.voucherId,
          journalNumber: params.journalNumber,
        });
        if (method === 'PATCH') {
          const input = companyPrintingSchema.parse(packet?.body ?? req.postDataJSON());
          template = await profiles.savePrinting(context, input);
          await assert.rejects(profiles.savePrinting(context, input), /Branding has changed/);
          assert.equal(
            (await profiles.printing(context, { document: 'receipt' })).signature,
            undefined,
          );
        }
        if (!template) return route.fallback();
        const data = await profiles.printing(context, query);
        return bd
          ? route.fulfill({
              status: 200,
              contentType: 'text/x-component',
              body:
                '0:{"a":"$@1","f":"","i":false}\n1:' + JSON.stringify({ ok: true, data }) + '\n',
            })
          : route.fulfill({ json: data });
      }
      if (
        exerciseRecovery &&
        path === 'travel/ticketing/masters/receipt-options' &&
        packet?.method === 'GET'
      ) {
        sourceReads++;
        if (sourceReads === 1) {
          // Model a slow identity lookup in the action queue. The next read
          // must pass through the real local relay with the original scope.
          await new Promise((resolve) => setTimeout(resolve, 4800));
          return route.fulfill({
            status: 200,
            contentType: 'text/x-component',
            body: '0:{"a":"$@1","f":"","i":false}\n1:{"ok":false,"status":503,"code":"ERP_UNAVAILABLE"}\n',
          });
        }
      }
      if (extraOptions && path === 'travel/ticketing/masters/receipt-options') {
        return bd
          ? route.fulfill({
              status: 200,
              contentType: 'text/x-component',
              body:
                '0:{"a":"$@1","f":"","i":false}\n1:' +
                JSON.stringify({ ok: true, data: extraOptions }) +
                '\n',
            })
          : route.fulfill({ json: extraOptions });
      }
      if ((buyerTest || sourceLinks) && path === 'travel/ticketing/lookups') {
        const data = pending ? (postedDirectory ?? (await readDirectory())) : initialDirectory;
        if (buyerTest) assert(data.customers.some((p) => p.code === 'QATRANSFER'));
        return bd
          ? route.fulfill({
              status: 200,
              contentType: 'text/x-component',
              body:
                '0:{"a":"$@1","f":"","i":false}\n1:' + JSON.stringify({ ok: true, data }) + '\n',
            })
          : route.fulfill({ json: data });
      }
      if (!path?.startsWith('travel/ticketing/')) return route.fallback();
      const method = packet?.method ?? req.method();
      if (
        method === 'GET' ||
        ['travel/ticketing/sales-register', 'travel/ticketing/cash-customers/phone'].includes(path)
      )
        return route.fallback();
      if (path === 'travel/ticketing/documents' && method === 'POST')
        pending = packet?.body ?? req.postDataJSON();
      return route.abort();
    });
    if ((corrections || sourceLinks) && fit) {
      await page.goto(origin + root + '/settings/branding');
      await button('Save branding').waitFor();
      const png = Buffer.from(
        await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 180;
          canvas.height = 64;
          const ctx = canvas.getContext('2d');
          ctx.font = 'bold 30px Arial';
          ctx.fillStyle = '#1a5577';
          ctx.fillText('SAMPLE', 12, 46);
          return canvas.toDataURL().split(',')[1];
        }),
        'base64',
      );

      for (const label of ['Company logo', 'Company stamp', 'Signature']) {
        await page
          .getByLabel(label, { exact: true })
          .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: png });
        await expect(page.locator('.brand-sample').getByAltText(label)).toBeVisible();
      }
      await page.getByLabel('Authorised signatory').fill('QA Officer');
      await button('Save branding').click();
      await expect.poll(() => template?.signatory).toBe('QA Officer');
      await page.reload();
      await expect(page.getByLabel('Authorised signatory')).toHaveValue('QA Officer', {
        timeout: 20000,
      });
      process.stdout.write(
        name +
          ' settings, three marks, stale write, draft privacy and PostgreSQL readback passed\n',
      );
    }
    if (multi) {
      await page.goto(origin + root + '/master-entry/carrier');
      await button('Add carrier').click();
      const code = page.locator('form input[name="code"]');
      const full = page.locator('form input[name="name"]');
      await expect(code).toBeVisible();
      // A missing required field must stop the native submit event. Block any unexpected submission as a second guard.
      await code.evaluate((el) =>
        el.form.addEventListener(
          'submit',
          (e) => {
            e.preventDefault();
            e.stopImmediatePropagation();
          },
          { capture: true },
        ),
      );
      await button('Save carrier').click();
      await expect(code).toBeFocused();
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      await expect(full).toHaveAccessibleDescription(/required/);
      await code.fill('999');
      await expect(code).not.toHaveAttribute('aria-invalid', 'true');
      await expect(full).toHaveAttribute('aria-invalid', 'true');
      process.stdout.write(name + ' Master Entry required fields and live clearing passed\n');
    }
    await page.goto(origin + root + '/ticketing/new-sale', { waitUntil: 'domcontentloaded' });
    const field = (name) => page.getByLabel(name, { exact: true });
    await field('Customer phone').waitFor();
    if (exerciseRecovery) {
      await expect.poll(() => sourceReads, { timeout: 20000 }).toBe(2);
      await field('Source').click();
      await page.getByRole('listbox').getByRole('option').first().waitFor();
      await page.keyboard.press('Escape');
      assert.equal(sourceReads, 2);
      await expect(page.locator('main')).not.toContainText(
        /Service unavailable|Request could not be completed/,
      );
      process.stdout.write('BD slow 503 recovered on one read retry, real source list available\n');
    }
    await expect(field('Customer phone country code')).toHaveValue(bd ? '+880' : '+60');
    await field('Walk-in customer').check();
    await expect(field('FIT')).toBeChecked();
    const primary = bd ? '01712345678' : '0123456789';
    await field('Customer phone').fill(primary);
    await field('Sector').fill(bd ? 'DAC/KUL' : 'KUL/DAC');
    await expect(field('Second phone')).toHaveCount(0);
    await field('Sector').fill(bd ? 'DAC/KUL/DAC-MH' : 'KUL/DAC/KUL-MH');
    await expect(field('Second phone country code')).toHaveValue(bd ? '+60' : '+880');
    await field('Second phone').fill(bd ? '0123456789' : '01712345678');
    await field('Second phone country code').click();
    await field('Second phone country code').fill('Singapore');
    await page.getByRole('option', { name: /^\+65 · Singapore/ }).click();
    await expect(field('Second phone country code')).toHaveValue('+65');
    await field('Second phone').fill(bd ? '+60123456789' : '+8801712345678');
    await expect(field('Second phone country code')).toHaveValue(bd ? '+60' : '+880');
    await field('PNR').fill('ab123c');
    await field('PNR').press('7');
    await expect(field('PNR')).toHaveValue('AB123C');
    await field('Ticket number 1').fill('2320000000001');
    await field('Ticket number 1').press('9');
    await expect(field('Ticket number 1')).toHaveValue('2320000000001');
    await button('Add ticket').click();
    await field('Ticket number 2').fill('2320000000001');
    await expect(page.getByText('Duplicate ticket 2320000000001')).toBeVisible();
    await field('Customer phone').fill('01');
    await button('Submit').click();
    const invalid = async (label) => {
      await expect(field(label)).toHaveAttribute('aria-invalid', 'true');
      await expect(field(label)).toHaveAttribute('aria-describedby', /inline-field-error/);
    };
    const corrected = async (label) => {
      await expect(field(label)).not.toHaveAttribute('aria-invalid', 'true');
    };
    await invalid('Customer phone');
    await invalid('Ticket number 1');
    await invalid('Ticket number 2');
    await invalid('Supplier cost 1');
    await invalid('Selling amount 1');
    if (process.env.RECEIPT_TEST_OUTPUT)
      await page.screenshot({
        path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-fields.png',
        fullPage: true,
      });
    assert.ok(!pending);
    await field('Customer phone').fill(primary);
    await corrected('Customer phone');
    await invalid('Ticket number 2');
    await field('Ticket number 2').fill('2320000000002');
    await corrected('Ticket number 1');
    await corrected('Ticket number 2');
    await invalid('Selling amount 1');
    await expect(field('PNR')).toHaveValue('AB123C');
    process.stdout.write(
      name + ' inline errors, duplicate pair, phone and retained values passed\n',
    );
    for (let i = 3; i <= 9; i++) await button('Add ticket').click();
    await expect(button('Add ticket')).toBeDisabled();
    await field('Group').check();
    await expect(button('Add ticket')).toBeEnabled();
    process.stdout.write(
      name + ' phone defaults, return route, PNR, ticket, duplicate and FIT limits passed\n',
    );
    if (calculatorTest) {
      extraOptions.pricing = await sql(
        "SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('version',(travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'operationId',gen_random_uuid(),'mode','calculator','aitBasis','" +
          (bd ? 'commission' : 'off') +
          "','aitRate','" +
          (bd ? '10' : '0') +
          "'));",
      );
      assert.equal(extraOptions.pricing.mode, 'calculator');
    } else if (sourceLinks) {
      extraOptions.pricing = await sql(
        "SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('version',(travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'operationId',gen_random_uuid(),'mode','manual','aitRate','0','aitBasis','off'));",
      );
    }
    await page.reload();
    await field('Customer phone').waitFor();
    const branch = field('Issuing branch');
    await expect(branch).not.toHaveValue('', { timeout: 18000 });
    if ((await branch.getAttribute('data-selected-value')) !== info.branch) {
      await branch.click();
      await page.getByRole('option').filter({ hasText: info.name }).first().click();
    }
    await field('Source').click();
    const sourceName = await sql(
      "RESET ROLE; SELECT to_jsonb(name) FROM travel.ticket_master_entries WHERE id=:'source';SET LOCAL ROLE erp_app_runtime;",
    );
    await page.getByRole('option').filter({ hasText: sourceName }).first().click();
    // Wait for the scoped directory to load after reload before choosing the booking type.
    await expect(field('Source')).toHaveAttribute('data-selected-value', info.source);
    await field('Walk-in customer').check();
    await expect(field('Group name')).toHaveCount(0);
    if (!fit) {
      await field('Group').check();
      await field('Group name').fill('Winter tour 2026');
    }
    await field('Customer phone').fill(primary);
    if (bd && !calculatorTest) await field('Sector').fill('DAC/KUL/DAC-MH');
    else {
      await field('Route').click();
      await page
        .getByRole('option', { name: /KUL\/DAC\/KUL-MH/ })
        .first()
        .click();
      await expect(field('Sector')).toHaveValue('KUL/DAC/KUL');
      await expect(field('Default carrier')).toHaveAttribute('data-selected-value', 'MH');
    }
    const secondInMY = bd && !calculatorTest;
    await expect(field('Second phone country code')).toHaveValue(secondInMY ? '+60' : '+880');
    await field('Second phone').fill(secondInMY ? '0123456789' : '01812345678');
    await field('PNR').fill(fit ? 'fit009' : 'grp250');
    await expect(field('Walk-in customer')).toBeChecked();
    await expect(field(fit ? 'FIT' : 'Group')).toBeChecked();
    if (process.env.RECEIPT_TEST_OUTPUT) {
      await page
        .locator('.receipt-section-entry')
        .screenshot({ path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-form.png' });
    }
    await button('Paste ticket rows').click();
    await field('Spreadsheet rows').fill(
      Array.from({ length: size }, (_, i) =>
        [
          'Example ' + String(i + 1),
          'adult',
          '232',
          'MH',
          '',
          String(2320000000001 + i),
          '10',
          '8',
          '0',
        ].join('\t'),
      ).join('\n'),
    );
    await button('Validate and add rows').click();
    await expect(field('Ticket count')).toHaveValue(String(size));
    await expect(page.getByRole('table', { name: 'Ticket lines' }).getByRole('row')).toHaveCount(
      fit ? 10 : 21,
    );
    if (calculatorTest) {
      await expect(field('Supplier cost 1')).toHaveAttribute('readonly', '');
      await expect(field('Selling amount 1')).toHaveAttribute('readonly', '');
      await expect(field('Agency fee 1')).toHaveCount(0);
      await expect(page.getByRole('columnheader', { name: 'Agency fee' })).toHaveCount(0);
      await expect(page.getByText('Agency fees incl.', { exact: true })).toHaveCount(0);
      await expect(field('Commission %')).toHaveValue('7');
      await expect(field('Ticket tax')).toHaveValue('200.00');
      await field('Fare').fill('500');
      await field('Selling price').fill('550');
      await expect(field('Net fare')).toHaveValue('279.00');
      await expect(field('Supplier cost')).toHaveValue('479.00');
      await expect(field('Agency fee incl.')).toHaveValue('71.00');
      if (bd) await expect(page.getByText('Estimated AIT · 2.10')).toBeVisible();
      await field('Fare').fill('9');
      await field('Ticket tax').fill('1');
      await field('Commission %').fill('12.5');
      await field('Selling price').fill('10');
      if (bd) await field('AIT %').fill('10');
      else await expect(field('AIT %')).toHaveCount(0);
      await field('Apply pricing to').selectOption('all');
      await button('Apply to 9 tickets').click();
      if (await button('Confirm replacement').isVisible())
        await button('Confirm replacement').click();
      await expect(field('Supplier cost 9')).toHaveValue('8.00');
      await expect(field('Agency fee incl.')).toHaveValue('2.00');
      await field('Passenger').selectOption('8');
      await expect(field('Commission %')).toHaveValue('12.5');
      await field('Agency fee incl.').fill('4');
      await expect(field('Selling price')).toHaveValue('12.00');
      await field('Selling price').fill('10');
      await button('Update cost and sell price').click();
      await expect(field('Agency fee incl.')).toHaveValue('2.00');
      if (process.env.RECEIPT_TEST_OUTPUT)
        await page
          .locator('.ticket-sale-rail')
          .screenshot({ path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-quote.png' });
      await captureDocument(button('Submit'));
      const { operationId, draft } = ticketDocumentCreateSchema.parse(pending);
      const encoded = Buffer.from(
        JSON.stringify({
          operationId,
          recordReceipt: true,
          draft: { ...draft, customerId: info.customer },
        }),
      ).toString('hex');
      const result = await sql(
        "SELECT travel.ticketing_write(:'sub','aal2','pricing','create',null,convert_from(decode('" +
          encoded +
          "','hex'),'UTF8')::jsonb);",
      );
      verifyJournalEffects(postingCommandSchema.parse(result.command), result.receipt);
      await sql('\\set sale ' + result.id);
      const doc = await sql(get);
      assert.equal(doc.document.status, 'posted');
      assert.equal(doc.document.amount, '90.0000');
      assert.equal(doc.draft.lines.length, 9);
      for (const line of doc.draft.lines) {
        assert.equal(line.pricing.commission, '1.0000');
        assert.equal(line.pricing.ait, bd ? '0.1000' : '0.0000');
      }
      await checkSuppliers(['72.0000']);
      process.stdout.write(
        name + ' verified commission defaults, calculator-only custom fee, posting and ledger\n',
      );
      calculatorReceipt = doc;
      assert.equal(doc.document.id, result.id);
      await page.goto(origin + root + '/ticketing/' + result.id);
      await button('Edit Receipt').click({ timeout: 25000 });
      await expect(field('Agency fee 1')).toHaveCount(0);
      await expect(field('Commission %')).toHaveValue(/^12[.]50*$/);
      await expect(field('Agency fee incl.')).toHaveValue('2.00');
      await field('Agency fee incl.').fill('5');
      await button('Update cost and sell price').click();
      await expect(field('Selling amount 1')).toHaveValue('13.00');
      await expect(field('Selling amount 2')).toHaveValue('10.00');
      await field('Passenger').selectOption('1');
      await expect(field('Agency fee incl.')).toHaveValue('2.00');
      await field('Passenger').selectOption('0');
      await expect(field('Agency fee incl.')).toHaveValue('5.00');
      await expect(field('Receipt number')).toHaveValue(doc.document.documentNumber);
      process.stdout.write(
        name +
          ' Edit Receipt uses the posted commission, preserves each passenger price and receipt number\n',
      );
      await finishRehearsal();
      process.stdout.write(
        name + ' calculator posting, inclusive fee, supplier ledger and rollback passed\n',
      );
      return;
    }
    if (services) {
      await expect(field('Agency fee 1')).toHaveCount(0);
      await expect(field('Calculator agency fee')).toHaveValue('2.00');
      await field('Calculator agency fee').fill('4');
      await button('Apply to ticket').click();
      await expect(field('Selling amount 1')).toHaveValue('12.00');
      await field('Supplier cost 1').fill('9');
      await expect(field('Selling amount 1')).toHaveValue('13.00');
      await button('Reset to automatic fee · Calculator agency fee').click();
      await button('Apply to ticket').click();
      await field('Supplier cost 1').fill('8');
      await expect(field('Calculator agency fee')).toHaveValue('5.00');
      await field('Selling amount 1').fill('10');
      await expect(field('Calculator agency fee')).toHaveValue('2.00');
      await button('Add ancillary').click();
      if (buyerTest) {
        const purchase = page.getByRole('combobox', { name: 'Purchase source' });
        await expect(purchase.locator('option:checked')).toContainText('Same as ticket');
        await purchase.selectOption({ label: '2210088 · QA purchase card' });
        await field('Purchased from').fill('Example airline');
        await purchase.selectOption('');
        await expect(field('Purchased from')).toHaveCount(0);
      }
      await button('Apply ancillary').click();
      await invalid('All passengers');
      await invalid('Ancillary cost');
      await invalid('Ancillary sell');
      await field('All passengers').check();
      await corrected('All passengers');
      const box = await field('All passengers').boundingBox();
      assert(box && box.width <= 24, 'Check box width');
      await page.setViewportSize({ width: 390, height: 844 });
      const popup = page.getByRole('dialog');
      assert(await popup.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), 'Ancillary overflow');
      await page.setViewportSize({ width: 1440, height: 900 });
      await field('Ancillary cost').fill('2');
      await field('Ancillary sell').fill('3');
      await corrected('Ancillary sell');
      await corrected('Ancillary cost');
      await expect(field('Ancillary agency fee')).toHaveValue('1.00');
      await field('Ancillary sell').fill('1');
      await expect(popup).toContainText('Below cost · Loss 1.00');
      await expect(field('Ancillary agency fee')).toHaveValue('0.00');
      await field('Ancillary agency fee').fill('2');
      await expect(field('Ancillary sell')).toHaveValue('4.00');
      await expect(popup).not.toContainText('Below cost');
      await field('EMD / reference').fill('TEST-BULK');
      await expect(page.getByRole('dialog')).toContainText(String(size) + ' selected');
      if (process.env.RECEIPT_TEST_OUTPUT)
        await page.screenshot({
          path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-services.png',
        });
      await button('Apply ancillary').click();
      await button('Add ancillary for passenger 1').click();
      await popup.getByRole('combobox', { name: 'Service' }).selectOption('Seat');
      await field('Ancillary cost').fill('1');
      await field('Ancillary sell').fill('5');
      await button('Apply ancillary').click();
      await page.locator('.ancillary-lines summary').click();
      await button('Remove Seat from passenger 1').click();
      await button('Add ancillary').click();
      const recipients = page.locator('.ancillary-passengers input');
      await recipients.nth(0).check();
      await recipients.nth(2).check();
      await popup.getByRole('combobox', { name: 'Service' }).selectOption('Seat');
      await field('Ancillary cost').fill('1');
      await field('Ancillary sell').fill('5');
      await button('Apply ancillary').click();
      await expect(page.locator('.ticket-sale-subtotals')).toContainText(
        fit ? '136.00' : '3,510.00',
      );
    }
    if (multi) {
      await expect(page.locator('.ticket-source-cell')).toHaveCount(0);
      await expect(page.locator('.booking-sections')).toHaveCount(0);
      await button('Add source').click();
      const group = page.locator('.booking-sections fieldset').first();
      const other = extraOptions.sources.find((s) => s.id === info.other);
      const second = (name) => field(name + ' for booking 2');
      const source = second('Source');
      await expect(source).toBeFocused();
      await source.click();
      if (sourceLinks) {
        await source.fill('QA Unlinked');
        await page.getByRole('option').filter({ hasText: 'QA Unlinked' }).first().click();
        await expect(source).toHaveAttribute('aria-invalid', 'true');
        await expect(source).toHaveAccessibleDescription(/Booking 2.*QA Unlinked.*Link a supplier/);
        await expect(field('Source')).not.toHaveAttribute('aria-invalid', 'true');
        await expect(button('Recheck sources')).toBeVisible();
        await source.click();
      }
      await source.fill(other.name);
      await page.getByRole('option').filter({ hasText: other.name }).first().click();
      if (sourceLinks) {
        await expect(source).not.toHaveAttribute('aria-invalid', 'true');
        await expect(button('Recheck sources')).toHaveCount(0);
        process.stdout.write(
          name +
            ' correct booking error, field recovery and source pair ' +
            sourceName +
            ' + ' +
            other.name +
            ' passed\n',
        );
      }
      await second('PNR').fill('new456');
      await second('PNR').press('7');
      await expect(second('PNR')).toHaveValue('NEW456');
      await second('Sector').fill('dac/kul');
      await second('Carrier').click();
      await second('Carrier').fill('779');
      await page.getByRole('option', { name: /BS · 779/ }).click();
      await expect(second('Carrier')).toHaveValue('BS · 779');
      await second('Travel date').fill('2027-03-15');
      await group.getByRole('button', { name: 'Same as Booking 1' }).click();
      await expect(second('Source')).toHaveAttribute('data-selected-value', info.other);
      await expect(second('PNR')).toHaveValue('NEW456');
      await expect(second('Travel date')).toHaveValue(await field('Travel date').inputValue());
      await expect(second('Route')).toHaveValue(await field('Route').inputValue());
      await expect(second('Sector')).toHaveValue(await field('Sector').inputValue());
      await expect(second('Carrier')).toHaveAttribute('data-selected-value', 'MH');
      const selectSecondRoute = async () => {
        await second('Route').click();
        await second('Route').fill('DAC/CGP');
        await page.getByRole('option', { name: /DAC\/CGP-BS/ }).click();
        await expect(second('Sector')).toHaveValue('DAC/CGP');
        await expect(second('Sector')).toHaveAttribute('readonly', '');
        await expect(second('Carrier')).toHaveValue('BS · 779');
        await expect(field('Default carrier')).toHaveAttribute('data-selected-value', 'MH');
        await expect(field('Sector')).toHaveValue(bd ? 'DAC/KUL/DAC' : 'KUL/DAC/KUL');
        await expect(field('PNR')).toHaveValue('FIT009');
        await expect(second('Source')).toHaveAttribute('data-selected-value', info.other);
      };
      await selectSecondRoute();
      if (process.env.RECEIPT_TEST_OUTPUT) {
        await group.scrollIntoViewIfNeeded();
        await page
          .locator('.booking-sections')
          .screenshot({ path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-booking.png' });
      }
      process.stdout.write(
        name + ' secondary route, sector, carrier, PNR, date and independent supplier verified\n',
      );
      const sourceFor = (n) => field('Source for ticket ' + String(n));
      const batch = field('Assign selected tickets to source');
      const check = field('Confirm ticket sources');
      const summary = page.locator('.ticket-source-summary');
      await expect(sourceFor(1).locator('option')).toHaveCount(2);
      await expect(sourceFor(1)).toHaveValue('0');
      await expect(sourceFor(1)).toContainText('NEW456');
      await sourceFor(1).selectOption('1');
      await expect(group.getByRole('button', { name: 'Remove source' })).toBeDisabled();
      await expect(summary.locator('tbody tr').last()).toContainText('11.00');
      await check.check();
      await field('Select ticket 2').check();
      await field('Select ticket 3').check();
      await batch.selectOption('1');
      await expect(check).not.toBeChecked();
      await expect(sourceFor(2)).toHaveValue('1');
      await expect(sourceFor(3)).toHaveValue('1');
      await expect(summary.locator('tbody tr').last()).toContainText('32.00');
      // After ticket assignment, the copied route must refresh only the selected booking.
      await check.check();
      await group.getByRole('button', { name: 'Same as Booking 1' }).click();
      await expect(check).not.toBeChecked();
      await expect(second('Carrier')).toHaveAttribute('data-selected-value', 'MH');
      await selectSecondRoute();
      await expect(second('PNR')).toHaveValue('NEW456');
      if (process.argv.includes('--move-first')) {
        await check.check();
        await captureDocument(button('Submit'));
        const { operationId, draft } = ticketDocumentCreateSchema.parse(pending);
        assert.equal(draft.sourceId, info.source);
        assert.equal(draft.extraBookings[0].sourceId, info.other);
        assert.equal(draft.lines.length, 9);
        for (let n = 1; n <= 9; n++) {
          const row = draft.lines.find((line) => line.ticketNumber === String(2320000000000 + n));
          assert.equal(row.bookingIndex ?? 0, n <= 3 ? 1 : 0);
          assert.equal(row.carrier, n <= 3 ? 'BS' : 'MH');
          assert.equal(row.issuer, '232');
          assert.equal(row.ancillaries.length, n === 1 || n === 3 ? 2 : 1);
        }
        const hex = Buffer.from(
          JSON.stringify({
            operationId,
            recordReceipt: true,
            draft: { ...draft, customerId: info.customer },
          }),
        ).toString('hex');
        const posted = await sql(
          "SELECT travel.ticketing_write(:'sub','aal2','booking','create',null,convert_from(decode('" +
            hex +
            "','hex'),'UTF8')::jsonb);",
        );
        verifyJournalEffects(postingCommandSchema.parse(posted.command), posted.receipt);
        await sql('\\set sale ' + posted.id);
        assert.equal((await sql(get)).document.amount, '136.0000');
        await checkSuppliers(['60.0000', '32.0000']);
        await finishRehearsal();
        process.stdout.write(
          name +
            ' reassigned first and bulk tickets, services, two supplier ledgers and rollback passed\n',
        );
        return;
      }
      await field('Select all').check();
      await batch.selectOption('0');
      await expect(sourceFor(1)).toHaveValue('0');
      await expect(summary.locator('tbody tr').last()).toContainText('0.00');
      await button('Copy passengers from booking 1').click();
      await expect(field('Ticket count')).toHaveValue('18');
      await sourceFor(1).selectOption('1');
      await expect(page.locator('.source-assign [role="alert"]')).toContainText(
        'already has a ticket',
      );
      await expect(sourceFor(1)).toHaveValue('0');
      await field('Select ticket 1').check();
      await button('Clear selection').click();
      for (let n = 10; n <= 18; n++) {
        await expect(field('Ticket number ' + n)).toHaveValue('');
        await field('Ticket number ' + n).fill(String(7790000000000 + n));
        await field('Supplier cost ' + n).fill('10');
        await field('Selling amount ' + n).fill('20');
      }
    }
    if (!fit) {
      await expect(
        page.locator('.ticket-source-cell,.ticket-source-summary,.source-review'),
      ).toHaveCount(0);
      await button('Next').click();
      await expect(field('Ticket number 21')).toHaveValue('2320000000021');
      await field('Ticket number 21').fill('');
      await button('Previous').click();
      await button('Submit').click();
      await invalid('Ticket number 21');
      await corrected('Default carrier');
      await expect(field('Ticket number 21')).toBeFocused();
      assert.ok(!pending);
      await field('Ticket number 21').fill('2320000000021');
      await corrected('Ticket number 21');
      process.stdout.write(name + ' paginated ticket focus passed\n');
    }
    if (multi) {
      await expect(page.locator('.ticket-source-summary tfoot')).toContainText('182.00');
      const perSource = page.locator('.ticket-source-summary tbody tr');
      await expect(perSource).toHaveCount(2);
      for (const row of await perSource.all())
        await expect(row.locator('td').first()).toHaveText('9');
      await field('PNR for booking 2').fill('');
      await button('Submit').click();
      await invalid('PNR for booking 2');
      await expect(field('PNR for booking 2')).toBeFocused();
      await corrected('PNR');
      await invalid('Confirm ticket sources');
      assert.ok(!pending);
      await field('PNR for booking 2').fill('NEW456');
      await corrected('PNR for booking 2');
      await button('Submit').click();
      const check = field('Confirm ticket sources');
      await expect(check).toBeFocused();
      await expect(check).toHaveAttribute('aria-invalid', 'true');
      await expect(check).toHaveAccessibleDescription(
        'Review the ticket sources above and tick the confirmation box.',
      );
      if (process.env.RECEIPT_TEST_OUTPUT)
        await page
          .locator('.source-review')
          .screenshot({ path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-error.png' });
      assert.ok(!pending);
      await check.check();
      await expect(check).not.toHaveAttribute('aria-invalid', 'true');
      await field('Supplier cost 18').fill('11');
      await expect(check).not.toBeChecked();
      await expect(page.locator('.ticket-source-summary tfoot')).toContainText('183.00');
      await field('Supplier cost 18').fill('10');
      await expect(page.locator('.ticket-source-summary tfoot')).toContainText('182.00');
      if (!(await check.isChecked())) await check.check();
      if (process.env.RECEIPT_TEST_OUTPUT) {
        await page.setViewportSize({ width: 1918, height: 950 });
        await page.locator('.ticket-source-grid').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-source-grid.png',
        });
      }
    }
    for (const width of [1440, 1152, 390, 1918]) {
      await page.setViewportSize({ width, height: 900 });
      if (multi && width === 1440 && process.env.RECEIPT_TEST_OUTPUT) {
        await page.locator('.source-assign').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-laptop.png',
        });
      }
      await page.waitForTimeout(120);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        'Overflow at ' + width,
      );
    }
    await captureDocument(button('Submit'));
    const body = ticketDocumentCreateSchema.parse(pending);
    const draft = body.draft;
    if (multi) {
      assert.equal(draft.extraBookings[0].pnr, 'NEW456');
      assert.equal(draft.extraBookings[0].sector, 'DAC/CGP');
      assert.equal(draft.extraBookings[0].route, 'DAC/CGP-BS');
      assert.equal(
        draft.extraBookings[0].routeId,
        extraOptions.routes.find((r) => r.code === 'QA-ROUTE').id,
      );
      assert.ok(
        draft.lines.every((row) =>
          row.bookingIndex === 1
            ? row.carrier === 'BS' && row.issuer === '779'
            : row.carrier === 'MH' && row.issuer === '232',
        ),
      );
      assert.equal(draft.lines.length, 18);
      assert.equal(new Set(draft.lines.map((l) => l.passengerKey)).size, 9);
      assert.ok(draft.lines.slice(9).every((l) => !l.ancillaries && l.bookingIndex === 1));
      assert.equal(draft.extraBookings[0].sourceId, info.other);
    }
    if (services) {
      assert.equal(draft.lines[0].ancillaries.length, 2);
      assert.deepEqual(
        draft.lines[0].ancillaries.map((x) => [x.cost, x.sell, x.agencyFee]),
        [
          ['2.0000', '2.0000', '2.0000'],
          ['1.0000', '1.0000', '4.0000'],
        ],
      );
      process.stdout.write(name + ' automatic, custom, below-cost and reset pricing passed\n');
      assert.equal(draft.lines[0].sell, '19.0000');
      assert.equal(draft.lines[0].cost, '11.0000');
      assert.equal(draft.lines[1].sell, '14.0000');
      assert.equal(draft.lines[size - 1].ancillaries.length, 1);
    }
    assert.equal(draft.groupName, fit ? undefined : 'Winter tour 2026');
    assert.equal(draft.bookingType, fit ? 'FIT' : 'GROUP');
    assert.equal(draft.branchId, info.branch);
    assert.equal(draft.sourceId, info.source);
    const ticketCount = multi ? 18 : size;
    assert.equal(draft.lines.length, ticketCount);
    assert.equal(draft.route, bd ? 'DAC/KUL/DAC-MH' : 'KUL/DAC/KUL-MH');
    assert.equal(draft.customerPhone, bd ? '+8801712345678' : '+60123456789');
    assert.equal(draft.secondaryPhone, bd ? '+60123456789' : '+8801712345678');
    // Substitute only the synthetic party created in this rollback transaction.
    const payload = {
      operationId: body.operationId,
      recordReceipt: true,
      draft: { ...draft, customerId: info.customer },
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('hex');
    const created = await sql(
      "SELECT travel.ticketing_write(:'sub','aal2','booking','create',null,convert_from(decode('" +
        encoded +
        "','hex'),'UTF8')::jsonb);",
    );
    verifyJournalEffects(postingCommandSchema.parse(created.command), created.receipt);
    // Check the issuance evidence at the same boundary as the create request.
    // The later approved correction opens its own payable in a separate request.
    await sql('SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;');
    await sql('\\set sale ' + created.id);
    const saved = await sql(get);
    assert.equal(saved.document.status, 'posted');
    if (multi) {
      await checkSuppliers(['92.0000', '90.0000']);
      process.stdout.write(
        name +
          ' ticket source selection, bulk changes, confirmation, split supplier ledgers passed\n',
      );
    }
    assert.equal(saved.draft.lines.length, ticketCount);
    assert.equal(saved.draft.groupName, fit ? undefined : 'Winter tour 2026');
    assert.equal(saved.draft.bookingType, fit ? 'FIT' : 'GROUP');
    assert.equal(
      saved.document.amount,
      multi
        ? '316.0000'
        : services
          ? fit
            ? '136.0000'
            : '3510.0000'
          : fit
            ? '90.0000'
            : '2500.0000',
    );
    if (!fit && process.argv.includes('--group-post')) {
      // Target the paginated editor and its posting boundary independently of the
      // optional, large refund quotation and register performance exercise.
      assert.ok(saved.document.journalId);
      assert.equal(saved.draft.lines[20].ticketNumber, '2320000000021');
      await finishRehearsal();
      process.stdout.write(
        name + ' 250 tickets, corrected page 2, posted journal, ledger and rollback passed\n',
      );
      return;
    }
    if (multi) {
      assert.equal(saved.draft.extraBookings[0].pnr, 'NEW456');
      assert.equal(saved.draft.extraBookings[0].route, 'DAC/CGP-BS');
      assert.equal(saved.draft.extraBookings[0].sourceId, info.other);
      const journalId = saved.document.journalId;
      assert.ok(journalId);
      assert.equal(
        (await profiles.printing(context, { document: 'receipt', journalId })).signatory,
        'QA Officer',
      );
      const newer = await profiles.savePrinting(context, {
        ...template,
        signatory: 'Second version',
      });
      assert.equal(newer.version, 2);
      assert.equal(
        (await profiles.printing(context, { document: 'settings' })).signatory,
        'Second version',
      );
      assert.equal(
        (await profiles.printing(context, { document: 'receipt', journalId })).signatory,
        'QA Officer',
      );
    }
    if (services) {
      const source = ticketRefundSourceSchema.parse(
        await sql("SELECT travel.ticket_refund(:'sub','aal2','svc','source',:'sale','{}');"),
      );
      assert.equal(source.tickets.length, ticketCount);
      assert.equal(source.tickets[0].ancillaries.length, 2);
      assert.equal(source.tickets[0].grossRemaining, '10.0000');
      const report = ticketSaleRegisterSchema.parse(
        await sql(
          "SELECT travel.sale_receipt_register(:'sub',jsonb_build_object('from',:'today','to',:'today','ancillaryGroup','Service','receiptNumber',(SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}')#>>'{document,documentNumber}')));",
        ),
      );
      const seat = report.ancillaryReport.find((r) => r.label === 'Seat');
      assert.equal(seat.profit, '8.0000');
      assert.equal(seat.fees, '8.0000');
      assert.equal(seat.sell, '2.0000');
      assert.equal(seat.cost, '2.0000');
      assert.equal(report.ancillaryReport.find((r) => r.label === 'Baggage').count, size);
      if (fit) {
        let draftId;
        let draftRecord;
        await page.route(origin + '/**', async (route) => {
          const req = route.request();
          const action = bd && req.headers()['next-action'] && req.postData();
          const packet = action
            ? JSON.parse(action, (_, value) => (value === '$undefined' ? undefined : value)).find(
                (x) => x?.path?.startsWith('travel/ticketing/'),
              )
            : null;
          const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
          const fulfill = (data) =>
            bd
              ? route.fulfill({
                  status: 200,
                  contentType: 'text/x-component',
                  body:
                    '0:{"a":"$@1","f":"","i":false}\n1:' +
                    JSON.stringify({ ok: true, data }) +
                    '\n',
                })
              : route.fulfill({ json: data });
          if (path === 'travel/ticketing/refunds/sources/' + created.id) return fulfill(source);
          if (path === 'travel/ticketing/refunds/sources/search') return fulfill([]);
          if (path === 'travel/ticketing/refunds' && (packet?.method ?? req.method()) === 'POST') {
            assert(corrections);
            const payload = ticketRefundSaveSchema.parse(packet?.body ?? req.postDataJSON());
            assert.equal(payload.draft.saleId, created.id);
            assert.equal(payload.draft.pricing.plan.stamp, source.stamp);
            const hex = Buffer.from(JSON.stringify(payload)).toString('hex');
            const result = await sql(
              "SAVEPOINT draft_test; SELECT travel.ticket_refund(:'sub','aal2','browser','save',NULL,convert_from(decode('" +
                hex +
                "','hex'),'UTF8')::jsonb);",
            );
            draftId = result.id;
            assert.match(draftId, /^[0-9a-f-]{36}$/);
            draftRecord = ticketRefundRecordSchema.parse(
              await sql(
                "SELECT travel.ticket_refund(:'sub','aal2','browser','detail','" +
                  draftId +
                  "','{}');",
              ),
            );
            await sql('ROLLBACK TO SAVEPOINT draft_test;');
            return fulfill(result);
          }
          if (draftId && path === 'travel/ticketing/refunds/' + draftId)
            return fulfill(draftRecord);
          return route.fallback();
        });
        await page.goto(origin + root + '/ticketing/refund-new-' + created.id);
        const picker = page.getByRole('combobox', { name: 'Refund for' });
        await picker.selectOption('1-1');
        await expect(field('Eligible customer amount 2320000000001')).toBeDisabled();
        await expect(field('Eligible customer amount 2320000000001')).toHaveValue(/^4(\.0+)?$/);
        await expect(field('Net supplier credit 2320000000001')).toHaveValue(/^2(\.0+)?$/);
        await picker.selectOption('');
        await field('Refund ticket 2320000000001').check();
        await expect(field('Eligible customer amount 2320000000001')).toHaveValue(/^10(\.0+)?$/);
        assert(source.stamp);
        await button('Save draft').click();
        const reasonField = page.getByPlaceholder('Reason for refund');
        await expect(reasonField).toHaveAttribute('aria-invalid', 'true');
        await expect(reasonField).toHaveAccessibleDescription(/Enter a reason/);
        assert.ok(!draftId);
        await reasonField.fill('Synthetic unused flight');
        await corrected('Reason');
        if (process.env.RECEIPT_TEST_OUTPUT)
          await page.screenshot({
            path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-refund.png',
            fullPage: true,
          });
        await button('Print quotation').click();
        const quote = page.getByRole('dialog', { name: 'Refund print preview' });
        await expect(quote).toContainText(source.number);
        await expect(quote).toContainText('10.00');
        await expect(quote).not.toContainText('2320000000001');
        await expect(quote).not.toContainText('Profit');
        const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
        assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, 1);
        const size = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/);
        assert(
          size && Math.abs(Number(size[1]) - 595) < 3 && Math.abs(Number(size[2]) - 420) < 3,
          'A5 landscape',
        );
        await quote.getByRole('button', { name: 'Close' }).click();
        await page.getByRole('combobox', { name: 'Refund type' }).selectOption('full');
        await expect(field('Refund ticket 2320000000001')).toBeChecked();
        await expect(field('Refund ticket 2320000000001')).toBeDisabled();
        process.stdout.write(name + ' A5 refund quotation and full selection passed\n');
        if (corrections && multi) {
          await picker.selectOption('1-1');
          await picker.selectOption('');
          await field('Refund ticket 2320000000001').check();
          await page.getByRole('combobox', { name: 'Recovery method' }).selectOption('offset');
          await field('RA / evidence').fill('QA-BROWSER');
          await button('Save draft').click();
          await expect.poll(() => draftRecord?.status, { timeout: 35000 }).toBe('draft');
          await expect(page).toHaveURL(origin + root + '/ticketing/refund-' + draftId, {
            timeout: 20000,
          });
          await expect(field('RA / evidence')).toHaveValue('QA-BROWSER');
          assert.equal(draftRecord.receiptNumber, source.number);
          assert.equal(draftRecord.breakdown.dueOffset, '10.0000');
          process.stdout.write(
            name + ' refund save, receipt link and draft detail passed in rollback fixture\n',
          );
        }
        process.stdout.write(
          name + ' independent ancillary selection and flight-only refund passed\n',
        );
      }
    }
    if (paidSource) {
      await sql(`RESET ROLE;
        SELECT gen_random_uuid() AS qa_role \\gset
        ${paidSection("SELECT CASE WHEN :'bd'::boolean THEN 'bd_voucher_reviewer'", '-- End test reviewer setup')}
        SELECT party_id AS supplier, id AS payable FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable' AND booking_index=0 \\gset
        SET LOCAL ROLE erp_app_runtime;
        ${paidSection('SELECT finance.approval_settings', '-- End test approval settings')}
        ${paidSection('CREATE FUNCTION pg_temp.pay_supplier', "SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'booking'")}
        SELECT pg_temp.pay_supplier(:'sub',:'supplier',:'payable','92',:'ccy',:'bank') AS request_id \\gset
        SET LOCAL app.current_actor_id=:'reviewer';
        SELECT to_jsonb(pg_temp.review_task(:'checker',:'request_id','pending','awaiting_second'));
        SET LOCAL app.current_actor_id=:'reviewer2';
        SELECT to_jsonb(pg_temp.review_task(:'checker2',:'request_id','awaiting_second','posted'));
        SET LOCAL app.current_actor_id=:'actor';
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;`);
      const details = await sql(get);
      assert.equal(details.receiptEdit.supplierSettlements[0].paid, '92.0000');
    }
    if (lifecycle) {
      // Only present the rollback copy's response to the browser. The application
      // retains the signed-in profile's real capabilities and account directory.
      await page.addInitScript(() => {
        window.print = () => {
          window.previewText =
            document.querySelector('.receipt-preview .receipt-paper')?.textContent ?? '';
        };
      });
      const receiptUrl = origin + root + '/ticketing/' + created.id;
      let posted;
      let servicePacket;
      // The buyer preview ends before submission. Read both sides of the
      // rollback snapshot once so reloading does not queue the same queries.
      if (buyerTest) postedDirectory = await readDirectory();
      let sampleReceipt = buyerTest ? await sql(get) : undefined;
      await page.route(origin + '/**', async (route) => {
        const req = route.request();
        const action = bd && req.headers()['next-action'] && req.postData();
        const packet = action
          ? JSON.parse(action, (_, value) => (value === '$undefined' ? undefined : value)).find(
              (x) => x?.path?.startsWith('travel/ticketing/'),
            )
          : null;
        const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
        const fulfill = (data) =>
          bd
            ? route.fulfill({
                status: 200,
                contentType: 'text/x-component',
                body:
                  '0:{"a":"$@1","f":"","i":false}\n1:' + JSON.stringify({ ok: true, data }) + '\n',
              })
            : route.fulfill({ json: data });
        if (
          sourceLinks &&
          path === 'travel/ticketing/documents/' + created.id &&
          (packet?.method ?? req.method()) === 'PATCH'
        ) {
          servicePacket = api('@erp/contracts').receiptServiceSchema.parse(
            packet?.body ?? req.postDataJSON(),
          );
          const encoded = Buffer.from(JSON.stringify(servicePacket)).toString('hex');
          const reply = await sql(
            "SELECT travel.ticketing_write(:'sub','aal2','qa-fee','post-change',:'sale',convert_from(decode('" +
              encoded +
              "','hex'),'UTF8')::jsonb);",
          );
          verifyJournalEffects(postingCommandSchema.parse(reply.command), reply.receipt);
          await sql('SET CONSTRAINTS ALL IMMEDIATE;SET CONSTRAINTS ALL DEFERRED;');
          return fulfill({ id: reply.id, journalId: reply.journalId });
        }
        if (
          path === 'travel/ticketing/documents/' + created.id &&
          (packet?.method ?? req.method()) === 'GET'
        )
          return fulfill(sampleReceipt ?? (await sql(get)));
        if (
          posted &&
          path === 'travel/ticketing/documents/' + posted.id &&
          (packet?.method ?? req.method()) === 'GET'
        ) {
          return fulfill(
            await sql("SELECT travel.ticketing_read(:'sub','aal2','document',:'voucher','{}');"),
          );
        }
        if (path === 'travel/ticketing/documents' && (packet?.method ?? req.method()) === 'POST') {
          pending = ticketDocumentCreateSchema.parse(packet?.body ?? req.postDataJSON());
          assert.equal(pending.draft.kind, 'receipt');
          assert.equal(pending.draft.allocations[0].itemId, created.id);
          const hex = Buffer.from(JSON.stringify(pending)).toString('hex');
          posted = await sql(
            "SELECT travel.ticketing_write(:'sub','aal2','qa-payment','create',null,convert_from(decode('" +
              hex +
              "','hex'),'UTF8')::jsonb);",
          );
          verifyJournalEffects(postingCommandSchema.parse(posted.command), posted.receipt);
          return fulfill({ id: posted.id, journalId: posted.journalId });
        }
        if (
          path === 'travel/ticketing/sales-register' &&
          (packet?.body ?? req.postDataJSON())?.partyKind === 'direct'
        ) {
          return fulfill(
            await sql(
              "SELECT travel.sale_receipt_register(:'sub',jsonb_build_object('partyKind','direct','status','posted','pageSize',100,'includeSnapshot',false));",
            ),
          );
        }
        if (
          corrections &&
          path === 'travel/ticketing/receipt-controls' &&
          (packet?.method ?? req.method()) === 'POST'
        ) {
          const { receiptControlSchema, receiptControlResultSchema } = api('@erp/contracts');
          const packetBody = receiptControlSchema.parse(packet?.body ?? req.postDataJSON());
          if (packetBody.change?.kind === 'batch') {
            const included = packetBody.change.changes.find((c) => c.kind === 'included');
            assert.deepEqual(included.charge, {
              ...saved.draft.lines[0].ancillaries[0],
              sell: '2.0000',
              agencyFee: '8.0000',
            });
          }
          const hex = Buffer.from(JSON.stringify(packetBody)).toString('hex');
          const answer = await sql(
            "SET CONSTRAINTS ALL DEFERRED; SELECT travel.ticketing_write(:'sub','aal2','qa-correction','receipt-control',null,convert_from(decode('" +
              hex +
              "','hex'),'UTF8')::jsonb);",
          );
          if (answer.command)
            verifyJournalEffects(postingCommandSchema.parse(answer.command), answer.receipt);
          return fulfill(receiptControlResultSchema.parse(answer));
        }
        if (path === 'travel/ticketing/reports/dashboard' && page.url() === receiptUrl) {
          // Read only the reconciliation inside this uncommitted fixture, as in
          // receipt-control-rehearsal.sql. The normal report uses a separate snapshot.
          const report = await sql(
            "RESET ROLE; SELECT jsonb_build_object('reconciliation',travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)->'reconciliation'); SET LOCAL ROLE erp_app_runtime;",
          );
          return fulfill(report);
        }
        if (path?.endsWith('/ticket-changes')) return fulfill({ items: [] });
        if (path === 'travel/ticketing/refunds/search')
          return fulfill({ items: [], nextCursor: null });
        return route.fallback();
      });
      // The command awaits a second round trip for the refreshed receipt.
      // Check both responses, then the UI and the independent ledger result.
      async function submitCorrection(panel, label) {
        function responseFor(path, method) {
          const endpoint = 'travel/ticketing/' + path;
          return page.waitForResponse((res) => {
            const request = res.request();
            if (bd) {
              if (!request.headers()['next-action']) return false;
              return JSON.parse(request.postData() ?? '[]').some(
                (command) => command?.path === endpoint && (command.method ?? 'GET') === method,
              );
            }
            return (
              request.method() === method &&
              new URL(request.url()).pathname.endsWith('/' + endpoint)
            );
          });
        }
        const [submitted, refreshed] = await Promise.all([
          responseFor('receipt-controls', 'POST'),
          responseFor('documents/' + created.id, 'GET'),
          panel.getByRole('button', { name: label }).click(),
        ]);
        assert.equal(submitted.status(), 200);
        assert.equal(refreshed.status(), 200);
        await panel.waitFor({ state: 'hidden' });
        await expect(panel).not.toBeVisible();
      }
      if (!fit || multi) {
        await page.goto(receiptUrl);
        await button('Print Receipt').click();
        const preview = page.getByRole('dialog', { name: 'Print preview' });
        await expect(preview).toContainText(saved.document.documentNumber);
        if (!fit) {
          const picker = preview.getByLabel('Receipt copy');
          await expect(picker).toHaveValue('summary');
          await expect(preview.locator('.a5-sheet')).toHaveCount(1);
          const summary = preview.locator('.a5-sheet');
          await expect(summary).toContainText('Winter tour 2026');
          await expect(summary).toContainText('250 passengers');
          await expect(summary).toContainText('3,510.00');
          await expect(summary).not.toContainText(
            /GRP250|2320000000001|Example 1|Supplier|profit|route|sector|Grand total|payment method/i,
          );
          await checkSheets(preview);
          const bytes = await page.pdf({
            preferCSSPageSize: true,
            printBackground: true,
            ...(process.env.RECEIPT_TEST_OUTPUT && {
              path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-summary.pdf',
            }),
          });
          const { pathToFileURL } = await import('node:url');
          const { getDocument } = await import(
            pathToFileURL(web.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href
          );
          const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
          try {
            const pdf = await task.promise;
            assert.equal(pdf.numPages, 1);
            const first = await pdf.getPage(1);
            const { width, height } = first.getViewport({ scale: 1 });
            assert(Math.abs(width - 595.28) < 1.5 && Math.abs(height - 419.53) < 1.5);
            const content = (await first.getTextContent()).items.map((i) => i.str).join(' ');
            assert.match(content, /Winter tour 2026/);
            assert.match(content, /3,510\.00/);
            assert.doesNotMatch(content, /GRP250|2320000000001|Example 1|supplier|profit/i);
          } finally {
            await task.destroy();
          }
          if (process.env.RECEIPT_TEST_OUTPUT)
            await summary.screenshot({
              path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-summary.png',
            });
          await picker.selectOption('manifest');
          await expect(preview.locator('.a5-ticket-line')).toHaveCount(ticketCount);
          await expect(preview.locator('.a5-totals')).toHaveCount(0);
          await expect(preview.locator('.a5-receipt')).not.toContainText('3,510.00');
          await checkSheets(preview);
          await picker.selectOption('detailed');
          await expect(preview.locator('.a5-ticket-line')).toHaveCount(ticketCount);
          await picker.selectOption('customer');
          process.stdout.write(
            name +
              ' Group name, single-page A5 landscape PDF, separate manifest and detailed print passed\n',
          );
        }
        await expect(preview.locator('.a5-ticket-line')).toHaveCount(ticketCount);
        if (multi) {
          const paper = preview.locator('.receipt-paper');
          await expect(paper).toContainText('QA Officer');
          await expect(paper).not.toContainText('Second version');
          await expect(paper).not.toContainText('NEW456');
          await expect(paper).not.toContainText(sourceName);
          await expect(paper).not.toContainText(draft.extraBookings[0].purchaseSource);
          await expect(paper).not.toContainText(/supplier cost|profit|purchase source/i);
          await expect(paper).not.toContainText(draft.lines.at(-1).ticketNumber);
          await expect(paper).toContainText('316.00');
        }
        await expect(preview.locator('.a5-ancillary-line')).toHaveCount(
          saved.draft.lines.flatMap((row) => row.ancillaries ?? []).length,
        );
        await checkSheets(preview);
        const pdf = await page.pdf({
          preferCSSPageSize: true,
          ...(process.env.RECEIPT_TEST_OUTPUT && {
            path:
              process.env.RECEIPT_TEST_OUTPUT +
              '/' +
              name +
              (multi ? '-two-bookings.pdf' : '-group.pdf'),
          }),
        });
        assert(pdf.length > 50000);
        await preview.press('Escape');
        if (sourceLinks) {
          // Exercise the browser on the same synthetic sale. Only the rollback
          // transaction may post the captured service command.
          await sql('SAVEPOINT fee_test;');
          async function postService(form, due, cost, amount) {
            servicePacket = undefined;
            await form.getByRole('button', { name: 'Save & Post' }).click();
            await expect.poll(() => servicePacket?.postChange, { timeout: 15000 }).toBe(true);
            await expect(form).not.toBeVisible({ timeout: 60000 });
            const after = await sql(get);
            assert.equal(after.document.documentNumber, saved.document.documentNumber);
            assert.equal(after.saleItem.remaining, due);
            const latest = after.receiptEdit.changes.find(
              (c) => c.service?.kind === servicePacket.change.kind,
            ).service;
            assert.deepEqual([latest.costDelta, latest.sellDelta], [cost, amount]);
            process.stdout.write(
              name +
                ' ' +
                servicePacket.change.kind +
                ' verified ' +
                amount +
                ' on the same receipt and ledger\n',
            );
            await page.goto(receiptUrl);
          }
          await button('Ancillary').click();
          const form = page.getByRole('form', { name: 'Ancillary' });
          await form.getByLabel('EMD / reference').fill('QA-INCLUSIVE');
          await form.getByLabel('Supplier cost').fill('15');
          await form.getByLabel('Selling price').fill('22');
          const fee = form.getByLabel('Agency fee', { exact: true });
          await expect(fee).toHaveValue('7.00');
          await fee.fill('5');
          await expect(form.getByLabel('Selling price')).toHaveValue('20.00');
          await postService(form, '336.0000', '15.0000', '20.0000');
          assert.equal(servicePacket.change.agencyFee, '5.0000');
          assert.equal(servicePacket.change.sell, '15.0000');
          await button('Reissue').click();
          const exchange = page.getByRole('form', { name: 'Reissue' });
          await exchange.getByLabel('New ticket number').fill('2320900765444');
          await exchange.getByLabel('Fare difference').fill('5');
          await exchange.getByLabel('Tax difference').fill('1');
          await exchange.getByLabel('Airline penalty').fill('3');
          await exchange.getByLabel('Reissue selling price').fill('11');
          await expect(exchange.getByLabel('Agency fee', { exact: true })).toHaveValue('2.00');
          await exchange.getByLabel('Penalty paid by').selectOption('agency');
          await expect(exchange.getByLabel('Reissue selling price')).toHaveValue('8.00');
          await expect(exchange).toContainText('Below cost · Loss 1.00');
          await postService(exchange, '344.0000', '9.0000', '8.0000');
          assert.equal(servicePacket.change.agencyFee, '2.0000');
          await button('Edit Receipt').click();
          const baggage = page
            .locator('.ticket-sale-main .rc-record')
            .filter({ hasText: 'Baggage' })
            .first();
          await baggage.locator('summary').click();
          await expect(baggage.getByLabel('Selling price')).toHaveValue('4.00');
          await baggage.getByLabel('Agency fee', { exact: true }).fill('8');
          await expect(baggage.getByLabel('Selling price')).toHaveValue('10.00');
          await sql('ROLLBACK TO SAVEPOINT fee_test;');
          process.stdout.write(
            name +
              ' same-number ancillary and agency-penalty reissue posting, edit and journal effects passed\n',
          );
        }
        if (restore && !fit) {
          const { mailbox } = await import('../integration/group-mailbox.mjs');
          const snapshot = await sql(
            "RESET ROLE; SET LOCAL SESSION AUTHORIZATION erp_mail_box; SELECT integration.mail_report(:'t',:'c',:'sub','group-receipt',:'sale',current_date,current_date); RESET SESSION AUTHORIZATION; SET LOCAL ROLE erp_app_runtime;",
          );
          const box = await mailbox(snapshot, bd ? 'domain' : 'smtp', sql);
          const handle = async (route) => {
            const req = route.request();
            const action = bd && req.headers()['next-action'] && req.postData();
            const packet = action
              ? JSON.parse(action, (_, value) => (value === '$undefined' ? undefined : value)).find(
                  (x) => x?.path === 'local/mail',
                )
              : null;
            if (!packet && new URL(req.url()).pathname.split('/api/erp/')[1] !== 'local/mail')
              return route.fallback();
            const cmd = packet?.body ?? req.postDataJSON();
            try {
              const data = await box.run(cmd);
              if (cmd.task === 'send') {
                await box.tick();
                data.view = (await box.run({ action: 'view' })).view;
              }
              return bd
                ? route.fulfill({
                    status: 200,
                    contentType: 'text/x-component',
                    body:
                      '0:{"a":"$@1","f":"","i":false}\n1:' +
                      JSON.stringify({ ok: true, data }) +
                      '\n',
                  })
                : route.fulfill({ json: data });
            } catch (e) {
              process.stderr.write(
                'Group email test failed at ' +
                  cmd.action +
                  ' ' +
                  (cmd.task ?? '') +
                  ' ' +
                  e.name +
                  '\n',
              );
              return route.abort();
            }
          };
          await page.route(origin + '/**', handle);
          try {
            await button('Email').click();
            const modal = page.getByRole('dialog', { name: 'Email group documents' });
            const option = (label) => modal.getByRole('checkbox', { name: label });
            await expect(option('Group receipt')).toBeChecked({ timeout: 15000 });
            await expect(option('Passenger list')).not.toBeChecked();
            await expect(modal.getByLabel('Subject')).toHaveValue(/Winter tour 2026/);
            await modal.getByPlaceholder('name@example.test').fill('group@example.test');
            await option('Passenger list').check();
            await option('Passenger list').scrollIntoViewIfNeeded();
            const width = await option('Passenger list').evaluate(
              (el) => el.getBoundingClientRect().width,
            );
            assert(width >= 14 && width < 24);
            if (process.env.RECEIPT_TEST_OUTPUT)
              await modal.screenshot({
                path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-compose.png',
              });
            await modal.getByRole('button', { name: 'Preview email' }).click();
            await expect(modal.getByRole('button', { name: 'Send to test mailbox' })).toBeVisible({
              timeout: 30000,
            });
            await expect(modal.locator('canvas')).toBeVisible({ timeout: 20000 });
            if (process.env.RECEIPT_TEST_OUTPUT)
              await modal.screenshot({
                path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-mail.png',
              });
            await modal.getByRole('button', { name: 'Edit email' }).click();
            await expect(option('Passenger list')).toBeChecked();
            await modal.getByRole('button', { name: 'Preview email' }).click();
            await modal
              .getByRole('button', { name: /Passenger-list.pdf/ })
              .click({ timeout: 30000 });
            await expect(modal.getByText(/Page 1 of [1-9]\d+/)).toBeVisible({ timeout: 20000 });
            await modal.getByRole('button', { name: 'Next', exact: true }).click();
            await expect(modal.locator('canvas')).toBeVisible({ timeout: 15000 });
            await modal.getByRole('button', { name: 'Send to test mailbox' }).click();
            await expect(modal.getByText('Delivered', { exact: true })).toBeVisible({
              timeout: 20000,
            });
            assert.equal(box.delivered.length, 1);
            assert.equal(box.delivered[0].length, 2);
            await modal.getByRole('button', { name: 'Resend' }).click();
            await expect(option('Passenger list')).not.toBeChecked();
            await expect(modal.getByRole('button', { name: 'Preview email' })).toBeVisible();
            await modal.getByRole('button', { name: 'Close mail dialog' }).click();
            process.stdout.write(
              name +
                ' group PDF preview, passenger pages, captured email, history and reselect on resend passed\n',
            );
          } finally {
            await page.unroute(origin + '/**', handle);
            box.close();
          }
        }
        if (buyerTest) {
          await button('Edit Receipt').click();
          await expect(field('Walk-in customer')).toBeChecked({ timeout: 35000 });
          await field('Walk-in customer').uncheck();
          await expect(field('Walk-in customer')).not.toBeChecked();
          await field('Billed customer').click();
          await field('Billed customer').fill('QA Correct Agency');
          await page.getByRole('option', { name: /QA Correct Agency/ }).click();
          await page
            .getByLabel('Reason for correction')
            .fill('Correct the agency after reviewing evidence');
          await button('Save Changes').click();
          const review = page.getByRole('dialog', { name: /Review correction/ });
          await expect(review).toContainText('Customer reassignment', { timeout: 18000 });
          await expect(review).toContainText('QA Correct Agency');
          await expect(review.getByRole('button', { name: 'Send for approval' })).toBeVisible();
          process.stdout.write(
            name + ' purchase selector, agency transfer and independent review preview passed\n',
          );
          await finishRehearsal();
          return;
        }
        if (multi && process.argv.includes('--correct-source')) {
          await button('Edit Receipt').click();
          const ticket = field('Source for ticket 1');
          await expect(ticket).toBeEnabled();
          await expect(field('Route for booking 2')).toHaveValue('DAC/CGP-BS');
          await expect(field('Sector for booking 2')).toHaveValue('DAC/CGP');
          await expect(field('Carrier for booking 2')).toHaveValue('BS · 779');
          await expect(field('PNR for booking 2')).toHaveValue('NEW456');
          await expect(field('Route for booking 2')).toBeDisabled();
          await expect(ticket.locator('option:checked')).toContainText(saved.draft.purchaseSource);
          const old = await ticket.inputValue();
          const alt = await ticket
            .locator('option')
            .filter({ hasText: saved.draft.extraBookings[0].purchaseSource })
            .first()
            .getAttribute('value');
          assert(alt !== null && alt !== old);
          await field('Select ticket 1').check();
          await field('Select ticket 2').check();
          await field('Assign selected tickets to source').selectOption(alt);
          await expect(field('Source for ticket 2')).toHaveValue(alt);
          await field('Confirm ticket sources').check();
          await field('Source for ticket 2').selectOption(old);
          await expect(field('Confirm ticket sources')).not.toBeChecked();
          await page
            .getByLabel('Reason for correction')
            .fill('Transfer the first issued ticket to the correct source');
          await button('Save Changes').click();
          await expect(
            page.getByText('Review the ticket sources above and tick the confirmation box.'),
          ).toBeVisible();
          await field('Confirm ticket sources').check();
          await expect(
            page.getByText('Review the ticket sources above and tick the confirmation box.'),
          ).toHaveCount(0);
          if (paidSource) {
            const choice = page.getByRole('combobox', { name: 'Who received the payment?' });
            await expect(choice).toHaveValue('');
            await button('Save Changes').click();
            await expect(
              page.getByText(
                'Confirm who received the supplier payment and enter its evidence reference.',
              ),
            ).toBeVisible();
            await choice.selectOption('original');
            await field('Payment evidence reference').fill('QA proof 700');
          }
          if (process.env.RECEIPT_TEST_OUTPUT)
            await page.screenshot({
              path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-sources.png',
              fullPage: true,
            });
          await button('Save Changes').click();
          const panel = page.getByRole('dialog', { name: /Review correction/ });
          await expect(panel).toContainText('Supplier reassignment', { timeout: 25000 });
          if (paidSource) await expect(panel).toContainText('QA proof 700');
          await expect(panel).toContainText(saved.draft.lines[0].ticketNumber);
          await expect(panel).toContainText(saved.draft.purchaseSource);
          await expect(panel).toContainText(saved.draft.extraBookings[0].purchaseSource);
          await submitCorrection(panel, 'Send for approval');
          assert.deepEqual((await sql(get)).draft, saved.draft);
          if (paidSource) {
            await sql(`RESET ROLE; SELECT id AS request FROM travel.receipt_control_events WHERE document_id=:'sale' AND action='pending' \\gset
               SET LOCAL ROLE erp_app_runtime;
               SET LOCAL app.current_actor_id=:'reviewer';
               SELECT travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,jsonb_build_object('action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'request'));
               SET LOCAL app.current_actor_id=:'reviewer2';
               SELECT travel.ticketing_write(:'checker2','aal2','qa','receipt-control',null,jsonb_build_object('action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'request'));`);
          } else
            await sql(
              "RESET ROLE; SELECT id AS request FROM travel.receipt_control_events WHERE document_id=:'sale' AND action='pending' \\gset\n" +
                "SELECT a.user_id AS officer,i.subject AS verifier FROM platform.role_assignments a JOIN platform.external_identities i ON i.user_id=a.user_id WHERE a.company_id=:'c' AND a.status='active' AND travel.receipt_reviewer(:'t',:'c',a.user_id,i.subject,:'actor','{}',0) LIMIT 1 \\gset\n" +
                "SET LOCAL ROLE erp_app_runtime; SET LOCAL app.current_actor_id=:'officer'; SELECT travel.ticketing_write(:'verifier','aal2','qa','receipt-control',null,jsonb_build_object('action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'request'));",
            );
          const result = await sql(
            "SET LOCAL app.current_actor_id=:'actor'; SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,jsonb_build_object('action','decide','operationId',gen_random_uuid(),'decision','post','requestId',:'request'));",
          );
          verifyJournalEffects(postingCommandSchema.parse(result.command), result.receipt);
          const fresh = await sql(get);
          assert.equal(fresh.document.documentNumber, saved.document.documentNumber);
          assert.equal(fresh.draft.sourceId, info.other);
          assert.equal(fresh.draft.pnr, saved.draft.pnr);
          assert.equal(fresh.saleItem.remaining, saved.saleItem.remaining);
          assert.deepEqual(
            fresh.draft.lines.map((l) => l.ticketNumber),
            saved.draft.lines.map((l) => l.ticketNumber),
          );
          await page.goto(receiptUrl);
          await button('Edit Receipt').click();
          await expect(field('Source for ticket 1').locator('option:checked')).toContainText(
            saved.draft.extraBookings[0].purchaseSource,
          );
          await expect(field('Source for ticket 2').locator('option:checked')).toContainText(
            saved.draft.purchaseSource,
          );
          if (paidSource) {
            const credit = fresh.receiptEdit.supplierSettlements.find((s) =>
              /[1-9]/.test(s.credit),
            );
            assert.equal(credit.credit, saved.draft.lines[0].cost);
            await button('Use credit').click();
            await page.getByRole('combobox', { name: 'Credit action' }).selectOption('refund');
            await expect(
              page.getByRole('combobox', { name: 'Refund received into' }),
            ).toBeVisible();
            await button('Keep as credit').click();
            process.stdout.write(
              name + ' paid source, evidence, two approvals and supplier credit passed\n',
            );
          }
          process.stdout.write(
            name + ' posted edit, bulk and single source, approval and same-number reopen passed\n',
          );
        }
        process.stdout.write(
          name +
            (multi
              ? ' 9 people, 18 tickets, 2 bookings, historical branding and A5 PDF passed\n'
              : ' Group 250 receipt preview passed\n'),
        );
      } else {
        await page.goto(origin + root + '/master-entry/customer');
        await button('Walk-in dues').click();
        const dueRow = page.getByRole('row').filter({ hasText: saved.document.documentNumber });
        await expect(dueRow).toContainText('136.00', { timeout: 20000 });
        await dueRow.getByRole('button', { name: 'Follow up' }).click();
        await expect(dueRow.getByRole('link', { name: /Schedule call/ })).toBeVisible();
        process.stdout.write(name + ' walk-in due and departure follow-up passed\n');
        await page.goto(receiptUrl);
        await button('Receive payment').waitFor({ timeout: 12000 });
        await expect(field('Print PNR & ticket numbers')).not.toBeChecked();
        const copy = page.locator('.customer-print-copy');
        await expect(copy).not.toContainText(draft.pnr);
        await expect(copy).not.toContainText(draft.lines[0].ticketNumber);
        await field('Print PNR & ticket numbers').check();
        await expect(copy).toContainText(draft.lines[0].ticketNumber);
        await field('Print PNR & ticket numbers').uncheck();
        const preview = page.getByRole('dialog', { name: 'Print preview' });
        const screenshot = async (suffix) => {
          if (process.env.RECEIPT_TEST_OUTPUT)
            await page.screenshot({
              path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-' + suffix + '.png',
            });
        };
        const printCopy = async () => {
          await expect(preview).toBeVisible();
          await preview.getByRole('button', { name: 'Print / Save PDF' }).click();
          await preview.getByRole('button', { name: 'Close preview' }).click();
          await expect(preview).not.toBeVisible();
        };
        const checkPage = async (width) => {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(120);
          const checks = await page.evaluate(() => {
            const prints = [
              ...document.querySelectorAll('.receipt-compact .receipt-row-print'),
            ].map((node) => node.getBoundingClientRect());
            const header = document
              .querySelector('.receipt-detail-heading')
              .getBoundingClientRect();
            const first = document.querySelector('.topbar')?.getBoundingClientRect();
            const chat = document.querySelector('.seri-chat .sc-launch')?.getBoundingClientRect();
            return {
              clear:
                !chat ||
                prints.every(
                  (rect) =>
                    rect.right + 4 <= chat.left ||
                    rect.left >= chat.right + 4 ||
                    rect.bottom <= chat.top ||
                    rect.top >= chat.bottom,
                ),
              width: document.documentElement.scrollWidth,
              right:
                Math.max(...prints.map((rect) => rect.right)) -
                Math.min(...prints.map((rect) => rect.right)),
              size: prints.every(
                (rect) => rect.width === prints[0].width && rect.height === prints[0].height,
              ),
              count: prints.length,
              header: header.top,
              bar: first?.bottom,
            };
          });
          assert(checks.width <= width + 1, 'Page overflow ' + JSON.stringify(checks));
          assert(
            checks.count >= 10 && checks.size && checks.clear && checks.right < 1.1,
            'Print alignment ' + JSON.stringify(checks),
          );
          return checks;
        };
        await checkPage(1440);
        await screenshot('due');
        await button('Print Receipt').click();
        const paper = preview.locator('.receipt-paper');
        await expect(paper).toContainText(saved.document.documentNumber);
        await expect(paper).not.toContainText(draft.pnr);
        await expect(paper).not.toContainText(draft.lines[0].ticketNumber);
        await expect(paper).not.toContainText(/supplier cost|profit|posted journal/i);
        const dialogRect = await preview.boundingBox();
        assert(Math.abs(dialogRect.x * 2 + dialogRect.width - 1440) < 3);
        await expect(paper).not.toContainText(
          /Grand Total|Route|Sector|DAC\/KUL|KUL\/DAC|Payment date/i,
        );
        await expect(paper.locator('.a5-words').first()).toContainText(
          bd
            ? 'One hundred thirty-six Bangladeshi taka only'
            : 'One hundred thirty-six Malaysian ringgit only',
        );
        await expect(paper.locator('.a5-totals').first()).toContainText(bd ? 'VAT' : 'GST');
        await expect(paper.locator('.a5-balance').first()).toContainText('136.00');
        await expect(paper.locator('.a5-ancillary-line')).toHaveCount(
          saved.draft.lines.flatMap((row) => row.ancillaries ?? []).length,
        );
        await checkSheets(preview);
        await screenshot('preview');
        await page.emulateMedia({ media: 'print' });
        await expect(page.locator('.receipt-compact')).not.toBeVisible();
        await expect(paper).toBeVisible();
        await expect(preview.locator('.receipt-preview-bar')).not.toBeVisible();
        const pdf = await page.pdf({
          preferCSSPageSize: true,
          printBackground: true,
          ...(process.env.RECEIPT_TEST_OUTPUT && {
            path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-receipt.pdf',
          }),
        });
        assert(pdf.length > 5000);
        await page.emulateMedia({ media: null });
        await printCopy();
        // A single ticket + its two extras, with a service change. Preview-only response.
        sampleReceipt = structuredClone(saved);
        sampleReceipt.document.customer = 'SAMPLE CUSTOMER';
        sampleReceipt.document.ticketCount = 1;
        sampleReceipt.document.amount = '1227.50';
        sampleReceipt.draft.lines = sampleReceipt.draft.lines.slice(0, 1);
        sampleReceipt.draft.lines[0].sell = '1227.50';
        sampleReceipt.draft.lines[0].passenger = 'ALEX EXAMPLE';
        sampleReceipt.saleItem.remaining = '0.00';
        sampleReceipt.receiptEdit.collected = '1227.50';
        sampleReceipt.receiptEdit.changes = [
          {
            version: 2,
            time: saved.document.createdAt,
            editor: 'Example',
            reason: 'Example change',
            fields: [],
            service: {
              kind: 'reissue',
              lineIndex: 0,
              changeDate: saved.document.accountingDate,
              travelDate: draft.travelDate,
              pnr: draft.pnr,
              ticketNumber: '2320000000900',
              linkedTicket: draft.lines[0].ticketNumber,
              sellDelta: '18.50',
              costDelta: '10.00',
              agencyFee: '8.50',
              penaltyBearer: 'customer',
              fareDifference: '10.00',
              taxDifference: '0.00',
              airlinePenalty: '0.00',
            },
          },
        ];
        await page.goto(receiptUrl);
        await button('Print Receipt').click();
        await expect(paper.locator('.a5-sheet')).toHaveCount(1);
        await expect(paper.locator('.a5-ticket-line')).toContainText('1,200.00');
        await expect(paper.locator('.a5-reissue-line')).toContainText('18.50');
        await expect(paper).toContainText(draft.pnr);
        await expect(paper).toContainText(bd ? 'fifty poisha' : 'fifty sen');
        await checkSheets(preview);
        if (process.env.RECEIPT_TEST_OUTPUT)
          await page.pdf({
            preferCSSPageSize: true,
            printBackground: true,
            path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-sample.pdf',
          });
        await expect(preview.locator('input[type=file]')).toHaveCount(0);
        for (const label of ['Company logo', 'Company stamp', 'Signature'])
          await expect(paper.getByAltText(label, { exact: true })).toBeVisible();
        await checkSheets(preview);
        if (process.env.RECEIPT_TEST_OUTPUT)
          await page.pdf({
            preferCSSPageSize: true,
            printBackground: true,
            path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-marks.pdf',
          });
        await printCopy();
        await button('Print Receipt').click();
        await expect(paper.getByAltText('Signature')).toBeVisible();
        await expect(paper.getByAltText('Company stamp')).toBeVisible();
        await printCopy();
        if (process.env.RECEIPT_TEST_OUTPUT)
          await page.pdf({
            preferCSSPageSize: true,
            printBackground: true,
            path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-direct.pdf',
          });
        sampleReceipt = undefined;
        await page.goto(receiptUrl);
        await button('Receive payment').waitFor();
        process.stdout.write(name + ' A5 single sheet, reissue, saved branding and PDF passed\n');
        await button('Print ticket 1').click();
        await expect(paper).not.toContainText(draft.lines[0].ticketNumber);
        await printCopy();
        await checkPage(390);
        await screenshot('phone');
        await checkPage(1152);
        await checkPage(1918);
        await checkPage(1440);
        process.stdout.write(name + ' responsive print alignment and safe PDF passed\n');
        await page
          .getByRole('button', { name: /^Print ancillary/ })
          .first()
          .click();
        await printCopy();
        assert.match(await page.evaluate(() => window.previewText), /Ancillary receipt/);
        await button('Reissue').click();
        const newTicket = page.locator('input[name=linkedTicket]').first();
        await expect(newTicket).toHaveAttribute('maxlength', '13');
        await newTicket.pressSequentially('00123456789012345');
        await expect(newTicket).toHaveValue('0012345678901');
        process.stdout.write(
          name + ' private print, optional reveal, ancillary copy and ticket limit passed\n',
        );
        // Separate the two browser journeys across the local API's request windows.
        // Keep the real login, account lookup and limits in force.
        if (corrections) {
          const rest = start + 68000 - Date.now();
          if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest));
        }
        await page.goto(receiptUrl);
        await button('Receive payment').click();
        const paymentDialog = page.getByRole('dialog', { name: 'Receive Voucher' });
        await expect(paymentDialog).toContainText(saved.document.documentNumber);
        await expect(field('Payment amount 1')).toHaveValue('136.00');
        await field('Payment amount 1').fill('60');
        await expect(field('Payment amount 1')).toHaveValue('60');
        await field('Receiving account 1').click();
        await page.locator('[role="option"]:visible').first().click();
        await button('Split cash and bank').click();
        await expect(field('Payment amount 2')).toHaveValue('76.00');
        await field('Receiving account 2').click();
        await page.locator('[role="option"]:visible').first().click();
        await field('Payment amount 2').fill('');
        await paymentDialog.locator('button[type=submit]').click();
        await invalid('Payment amount 2');
        await field('Payment amount 2').fill('76.00');
        await corrected('Payment amount 2');
        await field('Payment reference 2').fill('QA split');
        pending = undefined;
        await captureDocument(paymentDialog.locator('button[type=submit]'));
        const voucher = ticketDocumentCreateSchema.parse(pending);
        assert.equal(voucher.draft.kind, 'receipt');
        assert.deepEqual(
          voucher.draft.payments.map((row) => row.method),
          ['cash', 'bank'],
        );
        assert.equal(voucher.draft.allocations[0].itemId, created.id);
        assert.equal(voucher.postVoucher, true);
        await expect(paymentDialog).not.toBeVisible({ timeout: 15000 });
        await expect(page).toHaveURL(receiptUrl);
        await expect(button('Receive payment')).toHaveCount(0);
        await expect(
          page.locator('.receipt-detail-heading').getByText('Fully paid', { exact: true }),
        ).toBeVisible();
        const result = await sql(get);
        assert.equal(result.document.documentNumber, saved.document.documentNumber);
        assert.equal(result.saleItem.remaining, '0.0000');
        assert.equal(result.paymentHistory[0].id, posted.id);
        await expect(page.getByLabel('Collections by account')).toContainText('76.00');
        await expect(page.getByLabel('Collections by account')).toContainText('60.00');
        await page.evaluate(() => window.scrollTo(0, 0));
        await checkPage(1440);
        await screenshot('top');
        await page.getByLabel('Receipt print options').click();
        await button('Detailed receipt').click();
        await expect(paper).toContainText(draft.pnr);
        await expect(paper).not.toContainText(
          /76\.00|60\.00|bank|cash desk|Grand Total|Route|DAC\/KUL|KUL\/DAC/i,
        );
        await expect(paper.locator('.a5-totals').first()).toContainText('Advance136.00');
        await expect(paper.locator('.a5-ticket-line')).toHaveCount(size);
        await expect(paper.locator('.a5-ancillary-line')).toHaveCount(
          saved.draft.lines.flatMap((line) => line.ancillaries ?? []).length,
        );
        await expect(paper.locator('.a5-balance').first()).toContainText('0.00');
        await expect(paper.locator('.a5-status').first()).toContainText('Fully paid');
        await checkSheets(preview);
        await expect(paper).not.toContainText(/Posted journal|supplier cost|profit/i);
        if (result.document.journalId && (await preview.locator('option[value=journal]').count())) {
          await preview.getByLabel('Receipt copy').selectOption('journal');
          await expect(paper).toContainText(result.document.journalId);
          await preview.getByLabel('Receipt copy').selectOption('customer');
          await expect(paper).not.toContainText(result.document.journalId);
        }
        await preview.press('Escape');
        await expect(preview).not.toBeVisible();
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const sticky = await checkPage(1440);
        assert(Math.abs(sticky.header - sticky.bar) < 2, 'Sticky header ' + JSON.stringify(sticky));
        await expect(page.locator('.receipt-check summary')).toContainText('Balanced', {
          timeout: 15000,
        });
        await page.locator('.receipt-check summary').click();
        await expect(page.locator('.receipt-check-details')).toContainText('Receivables Balanced');
        await expect(page.locator('.receipt-check-details')).toContainText('Payables Balanced');
        await screenshot('bottom');
        await checkPage(390);
        await checkPage(1440);
        process.stdout.write(
          name + ' sticky heading, account breakdown and receipt copies passed\n',
        );
        await page
          .getByRole('button', { name: /^Print payment / })
          .first()
          .click();
        await printCopy();
        assert.match(await page.evaluate(() => window.previewText), /Payment received/);
        assert.match(await page.evaluate(() => window.previewText), /76\.00/);
        assert.match(await page.evaluate(() => window.previewText), /60\.00/);
        await sql('\\set voucher ' + posted.id);
        await page.goto(origin + root + '/ticketing/' + posted.id);
        await expect(button('Print customer copy')).toBeVisible();
        await expect(page.locator('.customer-print-copy')).toContainText('136.00');
        await expect(page.locator('.customer-print-copy')).toContainText(
          saved.document.documentNumber,
        );
        await button('Print customer copy').click();
        await expect(paper).toContainText(saved.document.documentNumber);
        await expect(paper).not.toContainText(/Posted journal|supplier cost/i);
        await printCopy();
        const adjustment = {
          operationId: crypto.randomUUID(),
          correctReceipt: true,
          expectedVersion: result.document.version,
          customerName: result.document.customer,
          reason: 'Check corrected passenger spelling',
          draft: structuredClone(result.draft),
        };
        adjustment.draft.lines[0].passenger = 'Updated passenger';
        const changes = Buffer.from(JSON.stringify(adjustment)).toString('hex');
        await sql(
          "SELECT travel.ticketing_write(:'sub','aal2','qa-edit','correct-receipt',:'sale',convert_from(decode('" +
            changes +
            "','hex'),'UTF8')::jsonb);",
        );
        await page.goto(receiptUrl);
        await page
          .locator('.receipt-history')
          .filter({ hasText: 'Action History' })
          .locator('summary')
          .first()
          .click();
        await expect(
          page
            .getByLabel('Ticketing action history')
            .getByRole('row')
            .filter({ hasText: 'Check corrected passenger spelling' }),
        ).toHaveCount(1);
        if (corrections) {
          const entry = page
            .locator('.receipt-diff')
            .filter({ hasText: 'Check corrected passenger spelling' });
          await entry.locator('summary').click();
          await expect(entry).toContainText('Updated passenger');
          await screenshot('history');
          const before = await sql(get);
          // Exercise a real reissue and its isolated print path. Restore the
          // synthetic baseline before testing the separate fare correction.
          await sql('SAVEPOINT before_reissue; SET CONSTRAINTS ALL DEFERRED;');
          const exchange = api('@erp/contracts').receiptServiceSchema.parse({
            operationId: crypto.randomUUID(),
            postChange: true,
            expectedVersion: before.document.version,
            change: {
              kind: 'reissue',
              changeDate: before.document.accountingDate,
              originalTicket: before.draft.lines[0].ticketNumber,
              linkedTicket: '2320900765444',
              travelDate: before.draft.travelDate,
              pnr: 'QAP231',
              agencyFee: '2.0000',
              fareDifference: '5.0000',
              taxDifference: '1.0000',
              airlinePenalty: '3.0000',
              penaltyBearer: 'agency',
            },
          });
          const exchangeData = Buffer.from(JSON.stringify(exchange)).toString('hex');
          const change = await sql(
            "SELECT travel.ticketing_write(:'sub','aal2','qa-reissue','post-change',:'sale',convert_from(decode('" +
              exchangeData +
              "','hex'),'UTF8')::jsonb);",
          );
          verifyJournalEffects(postingCommandSchema.parse(change.command), change.receipt);
          const reissued = await sql(get);
          assert.equal(reissued.document.documentNumber, saved.document.documentNumber);
          assert.equal(reissued.saleItem.remaining, '8.0000');
          await page.goto(receiptUrl);
          await button('Print reissue 1').waitFor();
          await button('Print Receipt').click();
          await expect(paper.locator('.a5-reissue-line')).toHaveCount(1);
          await expect(paper.locator('.a5-net').first()).toContainText('144.00');
          await expect(paper.locator('.a5-balance').first()).toContainText('8.00');
          await expect(paper).not.toContainText(
            /QAP231|2320900765444|2320000000001|Airline penalty|supplier cost|KUL\/DAC|DAC\/KUL/,
          );
          await checkSheets(preview);
          await printCopy();
          await checkPage(1440);
          await button('Print reissue 1').click();
          await expect(paper).toContainText('Reissue receipt');
          await expect(paper).toContainText('8.00');
          await expect(paper).not.toContainText(
            /QAP231|2320900765444|2320000000001|Airline penalty|supplier cost/,
          );
          await printCopy();
          await field('Print PNR & ticket numbers').check();
          await button('Print reissue 1').click();
          await expect(paper).toContainText('2320900765444');
          await printCopy();
          await screenshot('reissue');
          await sql('ROLLBACK TO before_reissue; RELEASE SAVEPOINT before_reissue;');
          await page.goto(receiptUrl);
          await button('Edit Receipt').waitFor();
          process.stdout.write(
            name + ' reissue, balanced journal, print privacy and cash/bank summary passed\n',
          );
          await expect(button('Correct amounts')).toHaveCount(0);
          await button('Edit Receipt').click();
          const panel = page.getByRole('dialog', { name: /Review correction/ });
          const price = field('Selling amount 1');
          const originalPrice = await price.inputValue();
          await price.fill('200.00');
          await button('Reset changes').click();
          await expect(price).toHaveValue(originalPrice);
          await price.fill('225.00');
          await field('Supplier cost 1').fill('90.00');
          const baggage = page
            .locator('.ticket-sale-main .rc-record')
            .filter({ hasText: 'Baggage' })
            .first();
          await baggage.locator('summary').click();
          await expect(baggage.getByLabel('Selling price')).toHaveValue('4.00');
          await baggage.getByLabel('Selling price').fill('10.00');
          await expect(baggage.getByLabel('Agency fee', { exact: true })).toHaveValue('8.00');
          await field('Payment amount 1').fill('50.00');
          await field('Payment amount 2').fill('86.00');
          await page
            .getByLabel('Reason for correction')
            .fill('Correct fare and split on first ticket');
          if (process.env.RECEIPT_TEST_OUTPUT)
            await page.screenshot({
              path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '-edit.png',
              fullPage: true,
            });
          await button('Save Changes').click();
          await expect(panel).toContainText('Correct fare and split on first ticket');
          await panel.getByRole('button', { name: 'Back to editing' }).click();
          await expect(price).toHaveValue('225.00');
          await button('Save Changes').click();
          await submitCorrection(panel, 'Confirm correction');
          const updated = await sql(get);
          assert.equal(updated.document.documentNumber, before.document.documentNumber);
          assert.notEqual(updated.saleItem.remaining, before.saleItem.remaining);
          assert.equal(updated.draft.lines[0].ancillaries[0].sell, '2.0000');
          assert.equal(updated.draft.lines[0].ancillaries[0].agencyFee, '8.0000');
          assert.equal(updated.document.version, before.document.version + 1);
          assert.equal(updated.paymentHistory[0].id, posted.id);
          assert.deepEqual(
            updated.receiptEdit.payments.map((p) => [p.method, p.amount]),
            [
              ['cash', '50.0000'],
              ['bank', '86.0000'],
            ],
          );
          await expect(page).toHaveURL(receiptUrl);
          await page
            .getByRole('button', { name: /Edit payment/ })
            .first()
            .click();
          await page.getByLabel('Undo this entire payment').check();
          await page
            .getByLabel('Reason for correction')
            .fill('Incorrect duplicate payment recorded');
          await button('Save Changes').click();
          await submitCorrection(panel, 'Send for approval');
          assert.equal((await sql(get)).saleItem.remaining, updated.saleItem.remaining);
          process.stdout.write(
            name + ' fare adjustment posted and payment held for review under the same number\n',
          );
        }
        process.stdout.write(
          name + ' voucher print and exact correction reason beside actor verified\n',
        );
        process.stdout.write(
          name + ' split through receipt dialog, payment copy and same receipt verified\n',
        );
      }
    }
    await finishRehearsal();
    process.stdout.write(
      name + (fit ? ' FIT 9' : ' Group 250') + ' single number, posting and rollback passed\n',
    );
  } catch (error) {
    if (process.env.RECEIPT_TEST_OUTPUT) {
      await page.screenshot({ path: process.env.RECEIPT_TEST_OUTPUT + '/' + name + '.png' });
    }
    throw error;
  } finally {
    try {
      await page.close();
      await queue;
    } finally {
      db.stdin.end();
    }
  }
}
try {
  for (const bd of [false, true])
    if (!process.argv.includes(bd ? '--my-only' : '--bd-only')) await exercise(bd);
} finally {
  await browser.close();
}
