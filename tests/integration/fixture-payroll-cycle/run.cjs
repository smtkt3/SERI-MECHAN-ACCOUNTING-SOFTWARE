// Run after building the API. Only the two disposable, offline payroll restores are accepted.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const read = (file) => readFileSync(join(__dirname, file), 'utf8');
const folder = '../../../apps/api/dist/modules/accounting/general-ledger/infrastructure/';
const { managementQuery } = require(folder + 'management-report.sql.js');
const { financialStatementsQuery } = require(folder + 'financial-statements.sql.js');
const { PrismaGeneralLedgerRepository } = require(folder + 'prisma-general-ledger.repository.js');
const scope = { tenantId: 't', companyId: 'co' };
const period = { from: 'start', to: 'today' };
const toTest = (q) =>
  q.text.replace(/\$(\d+)/g, (_, i) => {
    const v = q.values[i - 1];
    if (v === null) return 'NULL';
    if (typeof v === 'boolean' || typeof v === 'number') return String(v);
    if (['current', 'operatingPayments', 'cash'].includes(v)) return "'" + v + "'";
    if (!['t', 'co', 'today', 'start'].includes(v)) throw Error('Unexpected query parameter');
    return ":'" + v + "'";
  });
const sql = Object.fromEntries(
  ['profit-loss', 'balance-sheet', 'cash-book', 'receipts-and-payments'].map((view) => [
    view,
    toTest(managementQuery(scope, { ...period, view }, undefined, 500)),
  ]),
);
sql.fin = toTest(financialStatementsQuery(scope, period));
sql.flowDetail = toTest(
  financialStatementsQuery(scope, {
    ...period,
    detail: 'cash',
    line: 'operatingPayments',
    period: 'current',
  }),
);
sql.cashDetail = toTest(
  financialStatementsQuery(scope, {
    ...period,
    detail: 'position',
    line: 'cash',
    period: 'current',
  }),
);
// Collect the Prisma trial balance statement only. Execute it with the runtime role on real PostgreSQL below.
const repo = new PrismaGeneralLedgerRepository({});
const end = Error('capture SQL');
repo.snapshot = (_, work) =>
  work({
    $queryRaw: (q) => {
      sql.tb = toTest(q);
      throw end;
    },
  });
repo.requireCompleteLedger = async () => {};
repo.reportContext = async () => ({ ledgerVersion: 1 });
repo
  .trialBalance(scope, { ...period, limit: 500, pageSize: 500 })
  .catch((e) => {
    if (e !== end) throw e;
  })
  .then(run);
function run() {
  assert.ok(sql.tb);
  const views = {
    pl: sql['profit-loss'],
    bs: sql['balance-sheet'],
    cash: sql['cash-book'],
    rp: sql['receipts-and-payments'],
    fin: sql.fin,
    cashDetail: sql.cashDetail,
    flowDetail: sql.flowDetail,
    tb: sql.tb,
  };
  const report = read('reports.sql')
    .trim()
    .replace(/@(pl|bs|cashDetail|flowDetail|cash|rp|fin|tb)\b/g, (_, key) => views[key]);
  const measure = read('verify.sql').replace('@report', () => report);
  const input =
    "SET test.payroll_disposable='yes';\n" +
    read('cycle.sql')
      .replaceAll('\\ir movement.sql', () => read('movement.sql'))
      .replaceAll('\\ir month.sql', () => read('month.sql'))
      .replace('-- @baseline', () => report + ' \\gset old_')
      .replaceAll('-- @measure', () => measure);
  const output = {};
  for (const [server, db, country] of [
    ['payroll-check-my', 'erp_phase07_browser', 'MY'],
    ['payroll-check-bd', 'seri_bd_development', 'BD'],
  ]) {
    const format = '{{.Id}} {{.HostConfig.NetworkMode}} {{index .Config.Labels "task"}} {{.Name}}';
    const [id, network, label, name] = execFileSync(
      'docker',
      ['inspect', '--format', format, server],
      { encoding: 'utf8' },
    )
      .trim()
      .split(' ');
    assert.equal(network, 'none');
    assert.equal(label, 'payroll-local-verification');
    assert.equal(name, '/' + server);
    const results = execFileSync(
      'docker',
      ['exec', '-i', id, 'psql', '-qXAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db],
      { encoding: 'utf8', input },
    );
    const lines = results.split(/\r?\n/);
    const months = lines.filter((l) => l.startsWith('DETAIL|')).map((l) => JSON.parse(l.slice(7)));
    const reports = lines
      .filter((l) => l.startsWith('LEDGER|'))
      .map((line) => line.split('|').slice(1));
    assert.equal(months.length, 3);
    assert.equal(reports.length, 7);
    assert.equal(months[0].edition, country);
    assert.deepEqual(reports.at(-2), reports.at(-1));
    output[country] = months.map((month) => {
      const row = reports.find((r) => r[0] === month.period && r[1] === '0');
      const [
        ,
        ,
        salary,
        contributions,
        liquid,
        outstanding,
        dr,
        cr,
        paid,
        received,
        wagesDue,
        statutoryDue,
      ] = row;
      return {
        ...month,
        ledger: {
          salary,
          contributions,
          liquid,
          outstanding,
          dr,
          cr,
          paid,
          received,
          wagesDue,
          statutoryDue,
        },
      };
    });
  }
  if (process.argv.includes('--check')) {
    const saved = JSON.parse(read('../../../apps/web/src/features/payroll/sample-results.json'));
    assert.deepEqual(output, saved, 'Reconcile payroll results with the sample view');
    process.stdout.write('MY and BD payroll matched the sample view for all three months.\n');
    return;
  }
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}
