// Receipt test containers are network-disabled, disposable restores of the two local demos.
// RECEIPT_TEST_CONTAINER=seritrip-restore-{my|bd}-local-{32 hex} node tests/browser/banking-overview.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';

const api = new URL('../../apps/api/', import.meta.url);
const ts = createRequire(new URL('package.json', api))('typescript');
// Load the current read path without writing compiled files or replacing either localhost build.
function source(name) {
  const path = 'modules/accounting/general-ledger/' + name;
  const text = readFileSync(new URL('src/' + path + '.ts', api), 'utf8');
  const { outputText } = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
    },
  });
  const exports = {};
  compileFunction(outputText, ['exports', 'require'])(
    exports,
    createRequire(new URL('dist/' + path + '.js', api)),
  );
  return exports;
}
const { GeneralLedgerService } = source('application/general-ledger.service');
const { managementQuery } = source('infrastructure/management-report.sql');
const service = new GeneralLedgerService({
  management: (scope, query, include) => managementQuery(scope, query, undefined, 1, include),
});
const view = {
  sections: { '/cash-book': ['view'], '/bank-review': ['view'] },
  scope: 'company',
  privateFields: ['bankBalance'],
  expiresAt: null,
};
const auth = {
  tenantId: 't',
  companyId: 'c',
  scopeLevel: 'company',
  branchId: null,
  effectivePermissions: new Set(['accounting.account.read', 'accounting.ledger.read']),
  sectionAccess: view,
};
const period = { view: 'cash-book', from: 'day', to: 'day' };
const filtered = { ...period, accountId: 'bank' };
const noReview = { ...auth, sectionAccess: { ...view, sections: { '/cash-book': ['view'] } } };
const noAccount = { ...auth, effectivePermissions: new Set(['accounting.ledger.read']) };
for (const staff of [
  noReview,
  noAccount,
  { ...auth, sectionAccess: { ...view, privateFields: [] } },
])
  assert.doesNotMatch(
    service.management(staff, period).text,
    /bank_review_revisions|unmatchedBankLines/,
  );
assert.throws(() => service.management({ ...auth, effectivePermissions: new Set() }, period));
assert.doesNotMatch(
  service.management(auth, { ...period, view: 'receipts-and-payments' }).text,
  /bank_review_revisions|unmatchedBankLines/,
);
assert.match(service.management(auth, filtered).text, /bank_review_revisions/);
function report(query, ctx = auth) {
  const { text, values } = service.management(ctx, query);
  return text.replace(/\$(\d+)/g, (_, i) => {
    const value = values[i - 1];
    if (typeof value === 'boolean' || Number.isSafeInteger(value)) return String(value);
    assert.ok(['t', 'c', 'day', 'bank', 'tomorrow'].includes(value), 'Unexpected query parameter');
    return ":'" + value + "'";
  });
}

const sql = String.raw`
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='30s';
SET LOCAL jit=off;
DO $$ BEGIN
  IF current_setting('listen_addresses') <> ''
    OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
  THEN RAISE EXCEPTION 'Use a disposable socket-only local copy'; END IF;
END $$;
CREATE FUNCTION pg_temp.must(ok boolean, step text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Banking check failed at %', step; END IF;
END $$;
SELECT DISTINCT p.tenant_id AS t,p.company_id AS c,platform.company_owner(p.tenant_id,p.company_id) AS actor
FROM config.local_ticket_source_policies p LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SELECT l.account_id AS bank,l.id AS line,j.accounting_date AS day,j.accounting_date + 1 AS tomorrow,
  l.transaction_currency AS currency,CASE WHEN l.direction='debit' THEN l.transaction_amount
  ELSE -l.transaction_amount END AS amount, v.version AS version,
  count(*) OVER (PARTITION BY l.account_id,j.accounting_date) AS expected
FROM accounting.journal_lines l
JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
JOIN accounting.cash_book_accounts(:'t',:'c') a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
JOIN accounting.company_ledger_versions v ON (v.tenant_id,v.company_id)=(l.tenant_id,l.company_id)
WHERE a.account_subtype='bank_account' AND NOT EXISTS (
  SELECT FROM finance.bank_review_revisions r WHERE r.account_id=a.id)
ORDER BY j.accounting_date DESC,l.id LIMIT 1 \gset
WITH report AS (${report(period)})
SELECT pg_temp.must(
  (SELECT count(*) FROM jsonb_array_elements(groups) g WHERE g->>'cashKind'='bank') >= 2
  AND EXISTS (SELECT FROM jsonb_array_elements(groups) g WHERE g->>'cashKind'='cash')
  AND NOT EXISTS (SELECT FROM jsonb_array_elements(groups) g
    WHERE (g->>'cashKind'='bank') <> (g ? 'unmatchedBankLines'))
  AND (SELECT (g->>'unmatchedBankLines')::int FROM jsonb_array_elements(groups) g
    WHERE g->>'accountId'=:'bank')=:'expected'::int,
  'initial groups and independent ledger count') FROM report;
SELECT pg_temp.must(jsonb_array_length(groups)=1 AND groups#>>'{0,accountId}'=:'bank'
  AND (groups#>>'{0,unmatchedBankLines}')::int=:'expected'::int,
  'selected bank') FROM (${report(filtered)}) report;
SELECT pg_temp.must((groups#>>'{0,unmatchedBankLines}')::int=0,
  'out of period') FROM (${report({ ...filtered, from: 'tomorrow', to: 'tomorrow' })}) report;
INSERT INTO finance.bank_review_revisions
  (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
VALUES (gen_random_uuid(),:'t',:'c',:'bank',repeat('a',64),:'day',:'day',:'currency',:'version',1,
  jsonb_build_array(jsonb_build_object('rowHash',repeat('b',64),'date',:'day','amount',:'amount',
    'lineIds',jsonb_build_array(:'line'))),:'actor');
SELECT pg_temp.must((groups#>>'{0,unmatchedBankLines}')::int=:'expected'::int-1,
  'latest match removed one line') FROM (${report(filtered)}) report;
SELECT pg_temp.must(jsonb_array_length(groups)=1 AND NOT ((groups->0) ? 'unmatchedBankLines'),
  'cash book only') FROM (${report(filtered, noReview)}) report;
SELECT pg_temp.must(jsonb_array_length(groups)=1 AND NOT ((groups->0) ? 'unmatchedBankLines'),
  'missing account permission') FROM (${report(filtered, noAccount)}) report;
-- Change the review period too. Filtering by date before finding the latest revision would fail.
INSERT INTO finance.bank_review_revisions
  (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
VALUES (gen_random_uuid(),:'t',:'c',:'bank',repeat('a',64),:'tomorrow',:'tomorrow',:'currency',:'version',2,'[]',:'actor');
SELECT pg_temp.must((groups#>>'{0,unmatchedBankLines}')::int=:'expected'::int,
  'superseded match released') FROM (${report(filtered)}) report;
${process.argv.includes('--controls') ? readFileSync(new URL('./banking-statement-controls.sql', import.meta.url), 'utf8') : ''}
${process.argv.includes('--branches') ? readFileSync(new URL('./banking-branches.sql', import.meta.url), 'utf8') : ''}
${process.argv.includes('--vouchers') ? readFileSync(new URL('./banking-statement-vouchers.sql', import.meta.url), 'utf8') : ''}
ROLLBACK;
\echo BANKING_ROLLED_BACK
`;
assert.doesNotMatch(sql, /\bCOMMIT\b/i);
if (process.argv.includes('--check')) {
  process.stdout.write('Banking report SQL and permission checks passed without connecting.\n');
  process.exit(0);
}
const name = process.env.RECEIPT_TEST_CONTAINER;
const restore = /^seritrip-restore-(my|bd)-local-([0-9a-f]{32})$/.exec(name ?? '');
assert.ok(restore, 'Use a named disposable MY or BD restore');
const docker = (args, input) =>
  execFileSync('docker', ['--context', 'desktop-linux', ...args], {
    input,
    encoding: 'utf8',
    timeout: 120000,
  });
const [id, label, mode, actual] = docker([
  'inspect',
  name,
  '--format',
  '{{.Id}} {{index .Config.Labels "seritrip.restore"}} {{.HostConfig.NetworkMode}} {{.Name}}',
])
  .trim()
  .split(' ');
assert.match(id, /^[0-9a-f]{64}$/);
assert.equal(label, restore[2]);
assert.equal(mode, 'none');
assert.equal(actual, '/' + name);
const db = restore[1] === 'bd' ? 'seri_bd_development' : 'erp_phase07_browser';
const result = docker(
  [
    'exec',
    '-i',
    id,
    'psql',
    '-XqAtw',
    '-U',
    'postgres',
    '-d',
    db,
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    'VERBOSITY=terse',
  ],
  sql,
);
assert.equal(result.trim(), 'BANKING_ROLLED_BACK');
process.stdout.write(restore[1].toUpperCase() + ' banking overview and rollback passed.\n');
