// corepack pnpm exec node tests/browser/password-rehearsal.mjs [both|MYR|BDT] [group]
// Every invocation of Vitest below owns a new local-workspace.mjs API and PostgreSQL
// container. Do not point a financial rehearsal at either installed web server.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const groups = {
  settlement: {
    tests: [
      'reconciles synthetic settlement currency parity through the central engine',
      'records ticket change and agent advance drafts without changing the ledger',
      'saves and reloads exact split bank confirmations without posting adjustments',
      'matches printed voucher totals and source lines to the four posted journal types',
      'posts all confirmed vouchers directly, with exact replay, rollback and linked invoices',
      'saves quotations and prepares tax invoices without posting or claiming issuance',
      'saves and searches versioned asset drafts without posting or sharing company data',
      'records cheque receipts, deposits and payments once without implicit journals',
      'reconciles dashboard sales trends and ranked shares with posted ticket documents',
    ],
  },
  // These two cases share a fresh ledger. The rollback case posts the first
  // sale included in the allocation case's historical balance.
  allocations: {
    tests: [
      'preserves exact idempotent outcomes and rolls back after source and engine writes',
      'splits allocations across documents, serialises competing payments and keeps historical balances',
    ],
  },
  corrections: {
    tests: [
      'bounds original allocations, validates every dated cutoff, and reconciles source corrections',
      'corrects explicitly selected allocations, rejects stale full remaining and serialises competing corrections',
      'revalidates correction approvals, dated replacement races and exact remaining capacity',
      'reconciles both financial statements to posted journals and excludes internal transfers from cash flow',
    ],
  },
  receipts: {
    env: { ERP_TEST_CONFIRMED_TICKET_SALE: '1', ERP_TEST_CONFIRMED_TICKET_COLLECTION: '1' },
    tests: [
      'posts confirmed receipts with company policy, exact replay and atomic journals',
      'posts cash, bank and split collections on Submit without a second voucher action',
    ],
  },
  owner: {
    env: { ERP_TEST_OWNER_POSTING: '1', ERP_TEST_CONFIRMED_TICKET_SALE: '1' },
    tests: [
      'posts owner-managed sales, split collections and all four vouchers with no second user',
    ],
  },
  approvals: {
    env: { ERP_TEST_PAYMENT_APPROVAL: '1', ERP_TEST_PAYMENT_APPROVAL_INVOICE: '1' },
    tests: ['routes payment, contra, supplier settlement and refund through final approval'],
  },
  services: {
    env: { ERP_TEST_SERVICES: '1' },
    tests: ['reconciles custom service vouchers and settlements against confirmed journals'],
  },
  payroll: {
    env: { ERP_TEST_PAYROLL: '1' },
    tests: ['reconciles approved country payroll and independent settlement to the ledger'],
  },
};

const [selection = 'both', group = 'all'] = process.argv.slice(2);
assert(
  process.argv.length <= 4 && ['both', 'MYR', 'BDT'].includes(selection),
  'Choose both, MYR or BDT',
);
assert(group === 'all' || Object.hasOwn(groups, group), 'Unknown rehearsal group');
// Keep the suite's own destination checks and also reject inherited fixture flags.
for (const [name, value] of Object.entries(process.env)) {
  if (
    value?.trim() &&
    /^(ERP_|SUPABASE_|SABRE_|BSP_|DOCKER_HOST$|DOCKER_CONTEXT$|.*DATABASE_URL$|TESTCONTAINERS_.*OVERRIDE$|DOTENV_CONFIG_PATH$)/i.test(
      name,
    )
  )
    throw Error('Unset ' + name + ' before the isolated rehearsal');
}
const endpoint = execFileSync(
  'docker',
  ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
  {
    encoding: 'utf8',
    windowsHide: true,
  },
).trim();
assert(/^(?:unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(endpoint), 'Use a local Docker engine');

function run(currency, name, { tests, env }) {
  const label = currency + ' ' + name;
  const reportPath = join(tmpdir(), 'erp-password-' + randomUUID() + '.json');
  process.stdout.write(label + ' running in disposable PostgreSQL\n');
  try {
    const result = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        'vitest.integration.config.mts',
        'tests/integration/phase08-ticketing.integration.test.ts',
        '--maxWorkers=1',
        '--reporter=json',
        '--outputFile=' + reportPath,
        '-t',
        '(?:' + tests.map(RegExp.escape).join('|') + ')$',
      ],
      {
        cwd: root,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...process.env,
          ...env,
          ERP_TEST_CURRENCY_REHEARSAL: currency,
          ERP_LOCAL_AUTHENTICATOR: '1',
          ERP_TEST_PASSWORD_TRANSACTIONS: '1',
        },
      },
    );
    if (result.error) throw result.error;
    if (!existsSync(reportPath)) throw Error(label + ' did not produce a test report');
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const cases = report.testResults.flatMap((file) => file.assertionResults);
    const passed = cases.filter((item) => item.status === 'passed').map((item) => item.title);
    // Keep assertion locations for debugging. Raw fixture errors can contain private payloads.
    if (result.status !== 0 || !report.success) {
      const errors = [
        ...report.testResults.map((file) => file.message),
        ...cases.flatMap((item) => item.failureMessages ?? []),
      ].join('\n');
      const locations = errors.match(/phase08-ticketing\.integration\.test\.ts:\d+:\d+/g) ?? [];
      const codes = [...errors.matchAll(/"code":"([A-Z][A-Z0-9_]{2,70})"/g)].map((m) => m[1]);
      process.stderr.write(
        label + ' failed ' + [...new Set([...codes, ...locations])].join(' ') + '\n',
      );
    }
    // A skipped case, empty selection or run with verified MFA must never be counted.
    assert.deepEqual(passed.sort(), [...tests].sort(), label + ' did not pass every expected case');
    assert(result.status === 0 && report.success, label + ' fixture or suite failed');
    assert(
      result.stdout.includes('PASSWORD_ONLY_ASSURANCE ' + currency),
      label + ' missing password-only evidence',
    );
    process.stdout.write(label + ' passed ' + passed.length + '/' + tests.length + ' at aal1\n');
  } finally {
    if (existsSync(reportPath)) unlinkSync(reportPath);
  }
}

for (const currency of selection === 'both' ? ['MYR', 'BDT'] : [selection]) {
  for (const [name, scenario] of Object.entries(groups)) {
    if (group === 'all' || name === group) run(currency, name, scenario);
  }
}
