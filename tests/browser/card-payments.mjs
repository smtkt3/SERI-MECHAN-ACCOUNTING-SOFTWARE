// Run on one labelled, socket-only restore at a time after configuring the test bank.
// RECEIPT_TEST_CONTAINER=seritrip-restore-{my|bd}-local-{32 hex} node tests/browser/card-payments.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const api = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { postingCommandSchema, verifyJournalEffects } = api('@erp/accounting-engine');
const ledger =
  (process.env.CARD_API_DIST ?? './dist') + '/modules/accounting/general-ledger/infrastructure/';
const { managementQuery } = api(ledger + 'management-report.sql.js');
const { financialStatementsQuery } = api(ledger + 'financial-statements.sql.js');
const { PrismaGeneralLedgerRepository } = api(ledger + 'prisma-general-ledger.repository.js');
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r', '');

// Execute the API's actual report queries in the same uncommitted transaction as the receipts.
function reportSql(q) {
  return q.text.replace(/\$(\d+)/g, (_, i) => {
    const value = q.values[i - 1];
    if (value === null) return 'NULL';
    if (typeof value === 'boolean' || Number.isSafeInteger(value)) return String(value);
    assert.ok(['t', 'c', 'today'].includes(value), 'Unexpected report parameter');
    return ":'" + value + "'";
  });
}
const scope = { tenantId: 't', companyId: 'c' };
const period = { from: 'today', to: 'today' };
const reports = {};
for (const view of ['profit-loss', 'balance-sheet', 'cash-book', 'receipts-and-payments']) {
  reports[view] = reportSql(managementQuery(scope, { ...period, view }, undefined, 500));
}
reports.statements = reportSql(financialStatementsQuery(scope, period));
// Same query capture technique as tests/integration/fixture-payroll-cycle/run.cjs.
const repo = new PrismaGeneralLedgerRepository({});
const captured = new Error('Trial balance query captured');
repo.snapshot = (_, fn) =>
  fn({
    $queryRaw: (q) => {
      reports.trial = reportSql(q);
      throw captured;
    },
  });
repo.requireCompleteLedger = async () => {};
repo.reportContext = async () => ({ ledgerVersion: 1 });
await assert.rejects(
  repo.trialBalance(scope, { ...period, limit: 500, pageSize: 500 }),
  (e) => e === captured,
);

// Use the existing profile and direct-posting operator discovery without changing branch membership.
const prelude = read('../integration/receipt-booking-rehearsal.sql')
  .split('SELECT account_id as bank')[0]
  .replace(
    'WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections',
    (start) =>
      "WHERE s.active AND ((:'bd'::boolean AND s.code='BD-TEST-SOURCE') OR (NOT :'bd'::boolean AND s.name='IATA KUL')) AND " +
      start.slice(6),
  );
assert.match(prelude, /BEGIN;[\s\S]+listen_addresses[\s\S]+BD-TEST-SOURCE/);
assert.doesNotMatch(prelude, /(?:INSERT|UPDATE|DELETE|COMMIT)\s/i);
const query =
  prelude +
  read('./card-payments.sql').replace(/@report\(([\w-]+)\)/g, (_, name) => {
    assert.ok(reports[name]);
    return reports[name];
  });
assert.match(query, /ROLLBACK;\s+SELECT 'CARD_COMMAND '[^;]+;\s+\\echo CARD_ROLLED_BACK\s*$/);
assert.doesNotMatch(query, /^\s*COMMIT\b/im);
if (process.argv.includes('--check')) {
  process.stdout.write('Compiled card rehearsal and six ledger reports without connecting.\n');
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
    maxBuffer: 8 * 1024 * 1024,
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
const database = restore[1] === 'bd' ? 'seri_bd_development' : 'erp_phase07_browser';
const output = docker(
  [
    'exec',
    '-i',
    id,
    'psql',
    '-XqAtw',
    '-U',
    'postgres',
    '-d',
    database,
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    'VERBOSITY=default',
    '-v',
    'card_rehearsal=1',
  ],
  query,
);
const rows = output.trim().split(/\r?\n/);
assert.equal(rows.pop(), 'CARD_ROLLED_BACK');
const commands = rows.filter((line) => line.startsWith('CARD_COMMAND '));
assert.equal(commands.length, 2);
for (const line of commands) {
  const { command, receipt } = JSON.parse(line.slice('CARD_COMMAND '.length));
  verifyJournalEffects(postingCommandSchema.parse(command), receipt);
}
process.stdout.write(
  restore[1].toUpperCase() +
    ' card capture, split, settlement, negative cases, replay, reports and rollback passed.\n',
);
