// Run on one labelled, socket-only restore at a time after applying the receipt permissions migration.
// RECEIPT_TEST_CONTAINER=seritrip-restore-{my|bd}-local-{32 hex} node tests/browser/receipt-permissions.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const api = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { postingCommandSchema, verifyJournalEffects } = api('@erp/accounting-engine');
const stages = ['--dates', '--counts', '--pricing', '--exceptions', '--reports'];
const flags = process.argv.slice(2).filter((arg) => arg !== '--check');
const stage = flags[0] ?? '--reports';
assert.ok(flags.length <= 1 && stages.includes(stage), 'Choose one stage: ' + stages.join(', '));
const ledger =
  (process.env.RECEIPT_API_DIST ?? './dist') + '/modules/accounting/general-ledger/infrastructure/';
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

// Reuse only the existing transaction and connection guard. Branch and role fixtures are rollback-only.
const prelude = read('../integration/receipt-booking-rehearsal.sql').split(
  'SELECT m.tenant_id as t',
)[0];
assert.match(prelude, /BEGIN;[\s\S]+listen_addresses[\s\S]+initial/);
assert.doesNotMatch(prelude, /(?:INSERT|UPDATE|DELETE|COMMIT)\s/i);
const sections = read('./receipt-permissions.sql')
  .trimEnd()
  .split(/^-- NEXT PHASE\s*$/m);
const phase = stages.indexOf(stage);
assert.equal(sections.length, stages.length, 'Incomplete phase set');
const query =
  prelude +
  sections
    .slice(0, phase + 1)
    .join('\n')
    .replace(/@report\(([\w-]+)\)/g, (_, name) => {
      assert.ok(reports[name]);
      return reports[name];
    }) +
  '\nROLLBACK;\n' +
  (stage === '--reports'
    ? "SELECT 'RECEIPT_COMMAND '||jsonb_build_object('command',r->'command','receipt',r->'receipt')::text FROM (VALUES (:'issued'::jsonb)) results(r);\n"
    : '') +
  '\\echo RECEIPT_ROLLED_BACK\n';
assert.match(
  query,
  /ROLLBACK;\s+(?:SELECT 'RECEIPT_COMMAND '[^;]+;\s+)?\\echo RECEIPT_ROLLED_BACK\s*$/,
);
assert.doesNotMatch(query, /^\s*COMMIT\b/im);
if (process.argv.includes('--check')) {
  process.stdout.write(
    'Compiled receipt permissions rehearsal and six ledger reports without connecting.\n',
  );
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
    'VERBOSITY=terse',
    '-v',
    'receipt_permissions_rehearsal=1',
  ],
  query,
);
const rows = output.trim().split(/\r?\n/);
assert.equal(rows.pop(), 'RECEIPT_ROLLED_BACK');
const commands = rows.filter((line) => line.startsWith('RECEIPT_COMMAND '));
assert.equal(commands.length, stage === '--reports' ? 1 : 0);
for (const line of commands) {
  const { command, receipt } = JSON.parse(line.slice('RECEIPT_COMMAND '.length));
  verifyJournalEffects(postingCommandSchema.parse(command), receipt);
}
process.stdout.write(
  restore[1].toUpperCase() +
    ' receipt permissions through ' +
    stage.slice(2) +
    ' and rollback passed.\n',
);
