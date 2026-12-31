import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createApiApplication } from '@erp/api';
import {
  bootstrapDevelopmentIam,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
} from '@erp/database';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import pg from 'pg';
import { ownedStorage } from './bsp-fixture.mjs';
import { password as fixturePassword, startAuthFixture } from './auth-fixture.mjs';
import { ownedRelay } from './owned-reliability-relay.mjs';
import { startOwnedPostgresRelay } from '../integration/owned-postgres-transport.mjs';
import { startFinancialControls } from './financial-controls.mjs';
import { startLoopbackHttps } from './loopback-https.mjs';
import { configureTicketingFixture } from './ticketing-fixture.mjs';
import { startSabreFixture } from './sabre-fixture.mjs';
import { startIurFixture } from './iur-fixture.mjs';

const forbidden = [
  'DATABASE_URL',
  'DIRECT_DATABASE_URL',
  'SHADOW_DATABASE_URL',
  'BACKUP_DATABASE_URL',
  'TEST_DATABASE_URL',
  'SUPABASE_URL',
  'SUPABASE_PROJECT_REF',
  'SUPABASE_AUTH_ISSUER',
  'SUPABASE_AUTH_JWKS_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
  'ERP_WEB_API_ORIGIN',
  'ERP_WEB_AUTH_ORIGIN',
  'ERP_WEB_AUTH_PUBLISHABLE_KEY',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'TESTCONTAINERS_HOST_OVERRIDE',
  'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE',
  'DOTENV_CONFIG_PATH',
];
for (const key of forbidden) {
  if (process.env[key]?.trim())
    throw new Error('Unset ' + key + ' before running the isolated workspace.');
}
if (Object.entries(process.env).some(([key, value]) => key.startsWith('SABRE_') && value?.trim()))
  throw new Error('Unset real SABRE_ configuration before running the isolated workspace.');

const root = fileURLToPath(new URL('../..', import.meta.url));
const web = resolve(root, 'apps/web');
const port = process.env.ERP_DEMO_PORT ?? '3417';
if (!/^(?:[1-9]\d{3}|[1-5]\d{4})$/.test(port)) throw new Error('Invalid local port.');
const httpsPort = process.env.ERP_BROWSER_HTTPS_PORT;
if (
  httpsPort &&
  (!/^(?:[1-9]\d{3}|[1-5]\d{4})$/.test(httpsPort) ||
    [port, String(Number(port) + 1)].includes(httpsPort) ||
    !process.env.ERP_BROWSER_CONTROL_KEY ||
    !process.env.ERP_BROWSER_HTTPS_KEY ||
    !process.env.ERP_BROWSER_HTTPS_CERT)
)
  throw new Error('Invalid isolated HTTPS harness configuration.');
const origin = httpsPort ? 'https://127.0.0.1:' + httpsPort : 'http://127.0.0.1:' + port;
const bspFixture = process.env.ERP_TEST_BSP_EVIDENCE === '1';
const exceptionFixture = process.env.ERP_TEST_EXCEPTIONS === '1';
if (Object.keys(process.env).some((k) => k.startsWith('BSP_')))
  throw Error('Unset external BSP bindings before running the owned fixture');
const apiOnly = process.env.ERP_TICKETING_TEST_API_ONLY === '1';
if (apiOnly && !process.env.ERP_BROWSER_CONTROL_KEY)
  throw new Error('An isolated control key is required for API acceptance.');
// Rehearse synthetic policies only inside a fresh Testcontainer. None of the
// settings or transactions reach either installed company.
const settlementCurrency = process.env.ERP_TEST_CURRENCY_REHEARSAL;
const ownerCurrencyFixture =
  process.env.ERP_TEST_PASSWORD_TRANSACTIONS === '1' &&
  process.env.ERP_LOCAL_AUTHENTICATOR === '1' &&
  process.env.ERP_TEST_CONFIRMED_TICKET_SALE === '1' &&
  process.env.ERP_TEST_CONFIRMED_TICKET_COLLECTION !== '1';
if (
  settlementCurrency &&
  (!['BDT', 'MYR'].includes(settlementCurrency) ||
    !apiOnly ||
    !process.send ||
    process.env.ERP_TEST_REFUND_POSTING !== '1' ||
    process.env.ERP_TEST_REFUND_POLICY_SETTINGS === '1' ||
    (process.env.ERP_TEST_OWNER_POSTING === '1' && !ownerCurrencyFixture) ||
    process.env.ERP_COMPANY_EDITION ||
    process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE)
)
  throw new Error('Currency parity requires the isolated, API-only refund fixture.');
const fixtureCurrency = settlementCurrency || 'MYR';
const primary = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0];
const second = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1];
const tenant = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const dailyStaff =
  process.env.ERP_TEST_DAILY_OPERATIONS === '1' ||
  process.env.ERP_TEST_HANDOFF === '1' ||
  exceptionFixture;
const identities = [
  'preparer',
  'checker',
  'executor',
  'reader',
  'administrator',
  'developer',
  'currency-approver',
  ...(dailyStaff ? ['operator-a', 'operator-b', 'outside', 'limited-reviewer'] : []),
  ...(process.env.ERP_TEST_HANDOFF === '1' ? ['cashier-c', 'accounts-d', 'supervisor'] : []),
  ...(exceptionFixture ? ['inbox-probe'] : []),
  ...(process.env.ERP_TEST_FINANCE_RULE === '1'
    ? ['policy-preparer', 'policy-reviewer', 'policy-only-officer']
    : []),
  ...(bspFixture ? ['bsp-receiver'] : []),
].map((name) => ({
  who: name,
  role: 'authenticated',
  aud: 'authenticated',
  id: randomUUID(),
  email: name + '@workspace.example.invalid',
  created_at: new Date().toISOString(),
  app_metadata: { provider: 'email' },
  user_metadata: {},
  factors: [
    {
      id: randomUUID(),
      factor_type: 'totp',
      status: 'verified',
      friendly_name: 'Local authenticator',
    },
  ],
}));
const [preparer, checker, executor, reader, administrator, developer, currencyApprover] =
  identities;
const uid = () => randomUUID();
const fixtureStarted = performance.now();
function traceStartup(stage, details = {}) {
  if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS === '1')
    process.stdout.write(
      'RELEASE_FIXTURE ' +
        JSON.stringify({
          fixture: 'workspace',
          stage,
          elapsedMs: Math.round(performance.now() - fixtureStarted),
          processUptimeMs: Math.round(process.uptime() * 1000),
          ...details,
        }) +
        '\n',
    );
}
traceStartup('start disposable PostgreSQL');
const useContainerRelay =
  process.platform === 'win32' && process.env.ERP_TEST_POSTGRES_TRANSPORT !== 'published';
const databaseDefinition = new PostgreSqlContainer('postgres:17-alpine')
  .withDatabase('erp_phase07_browser')
  .withHealthCheck({
    test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'erp_phase07_browser'],
    interval: 10000,
    timeout: 3000,
    retries: 10,
  })
  .withUsername('postgres')
  .withPassword('local_test_admin_only');
if (useContainerRelay) databaseDefinition.withWaitStrategy(Wait.forHealthCheck());
const postgres = await databaseDefinition.start();
const connection = new URL(postgres.getConnectionUri());
if (!['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname)) {
  await postgres.stop();
  throw new Error('Disposable PostgreSQL was outside loopback.');
}
let fixtureDatabaseRelay;
if (useContainerRelay) {
  try {
    fixtureDatabaseRelay = await startOwnedPostgresRelay(postgres.getId());
  } catch (error) {
    await postgres.stop();
    throw error;
  }
}
traceStartup('owned database transport', {
  transport: fixtureDatabaseRelay ? 'owned-container-relay' : 'docker-published-port',
  container: postgres.getId(),
});
if (exceptionFixture || fixtureDatabaseRelay) {
  if (fixtureDatabaseRelay || connection.hostname === 'localhost')
    connection.hostname = '127.0.0.1';
  if (fixtureDatabaseRelay) connection.port = String(fixtureDatabaseRelay.port);
  connection.searchParams.set('connect_timeout', '20');
}
const role = (user, pass) => {
  const url = new URL(connection);
  url.username = user;
  url.password = pass;
  return url.href;
};
const ownerUrl = role('erp_migrator', 'local_dev_migrator_only');
const runtimeUrl = role('erp_app_runtime', 'local_dev_runtime_only');
const fixturePoolOptions = {
  max: 2,
  ...(fixtureDatabaseRelay && { keepAlive: true, idleTimeoutMillis: 1000 }),
};
const admin = new pg.Pool({ connectionString: connection.href, ...fixturePoolOptions });
const owner = new pg.Pool({ connectionString: ownerUrl, ...fixturePoolOptions });
for (const pool of [admin, owner]) {
  pool.on('error', (error) =>
    process.stderr.write(
      'Disposable PostgreSQL idle connection closed: ' + (error.code ?? error.name) + '\n',
    ),
  );
}
let auth, api, child, controls, https, startWeb, ensWorker, iurBridge, bspWorker, calendarWorker;
const faultsEnabled =
  process.env.ERP_TEST_RELIABILITY === '1' && Boolean(process.env.ERP_BROWSER_CONTROL_KEY);
const relays = new Map();
if (fixtureDatabaseRelay) relays.set('database-setup', fixtureDatabaseRelay);
let startupStage = 'roles';
const runPrismaCli = promisify(execFile);
let businessPort, reportLock;
const heldPoolClients = [];
function releaseHeldClients() {
  for (const client of heldPoolClients.splice(0)) client.release();
}
let draining, closing;
function stopDatabase() {
  return (draining ??= (async () => {
    await ensWorker?.onModuleDestroy();
    bspWorker?.onModuleDestroy();
    calendarWorker?.onModuleDestroy();
    iurBridge?.kill();
    releaseHeldClients();
    await api?.close();
    if (reportLock) {
      await reportLock.query('ROLLBACK');
      reportLock.release();
      reportLock = undefined;
    }
    await Promise.all([admin.end(), owner.end()]);
    await postgres.stop();
  })());
}
function close() {
  return (closing ??= (async () => {
    if (child && !child.killed) child.kill();
    await Promise.allSettled([auth?.close(), controls?.close(), https?.close()]);
    await stopDatabase();
    await Promise.all([...relays.values()].map((relay) => relay.pause()));
    await fixtureDatabaseRelay?.close();
    traceStartup('cleanup completed', { container: postgres.getId() });
  })());
}
if (process.send)
  process.on('message', (message) => {
    if (message === 'stop-owned-fixture') void close().then(() => process.exit(0));
  });
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => void close().then(() => process.exit(0)));
const db = resolve(root, 'packages/database');

async function bind(user, erpRole, company) {
  await owner.query(
    "SELECT platform.bootstrap_upsert_user_access($1,$2,$3,false,'supabase',$4,$5,$6,NULL,$7,$8,$9,$10,$11,$12,$13,$14)",
    [
      user.id,
      'Demo ' + user.who,
      user.email,
      user.id,
      tenant,
      company?.id ?? null,
      erpRole,
      company ? 'company' : 'tenant',
      uid(),
      uid(),
      uid(),
      uid(),
      uid(),
      uid(),
    ],
  );
}

const exceptionProbeGrants = {
  inbox: [
    'operations.exceptions.read',
    'operations.exceptions.work',
    'operations.exceptions.export',
  ],
  source: [
    'travel.reporting.read',
    'travel.ticketing.read',
    'travel.ticketing.cost',
    'travel.ticketing.supervise_sales',
  ],
};
const exceptionProbeRoleIds = new Map();
const exceptionProbe = identities.find((entry) => entry.who === 'inbox-probe');

async function ownedExceptionSql(statement, parameters, readOnly = true) {
  if (
    !exceptionFixture ||
    parameters.some(
      (value) => typeof value !== 'string' || !/^(?:[a-f0-9-]{36}|active|revoked)$/.test(value),
    )
  )
    throw new Error('Invalid disposable query parameters');
  const argumentsSql = parameters.map((value) => "'" + value + "'").join(',');
  const transaction = readOnly ? 'BEGIN READ ONLY;' : 'BEGIN;';
  const transactionEnd = readOnly ? 'ROLLBACK;' : 'COMMIT;';
  return ownedPostgresCommand(
    transaction +
      "SET LOCAL statement_timeout='15s'; PREPARE verify AS " +
      statement +
      '; EXECUTE verify(' +
      argumentsSql +
      '); ' +
      transactionEnd,
  );
}

async function ownedPostgresCommand(statement) {
  if (!exceptionFixture && !fixtureDatabaseRelay) {
    throw new Error('A native command requires the owned disposable PostgreSQL fixture');
  }
  const result = await postgres.exec([
    'psql',
    '-X',
    '-qAt',
    '-U',
    'postgres',
    '-d',
    'erp_phase07_browser',
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    'VERBOSITY=verbose',
    '-c',
    statement,
  ]);
  if (result.exitCode !== 0) {
    const error = new Error('Disposable PostgreSQL command failed');
    const sqlState = /ERROR:\s+([0-9A-Z]{5}):/.exec(result.output)?.[1];
    if (sqlState) error.code = sqlState;
    throw error;
  }
  return result.output.trim();
}

async function changeExceptionProbe(group, action) {
  if (!exceptionProbe) throw new Error('Disposable exception probe unavailable');
  if (group === 'session' && action === 'expire') {
    auth.expireProbeSessions();
    return;
  }
  if (action !== 'revoke' && action !== 'restore') throw new Error('Invalid probe action');
  const role = exceptionProbeRoleIds.get(group);
  if (group !== 'membership' && !role) throw new Error('Invalid disposable exception probe role');
  const status = action === 'restore' ? 'active' : 'revoked';
  const scope = [status, tenant, primary.id, exceptionProbe.id];
  const binding =
    group === 'membership'
      ? await ownedExceptionSql(
          'UPDATE platform.company_memberships SET status=$1, version=version+1, updated_at=now() WHERE (tenant_id,company_id,user_id)=($2,$3,$4) RETURNING 1',
          scope,
          false,
        )
      : await ownedExceptionSql(
          "UPDATE platform.role_assignments SET status=$1::platform.role_assignment_status, revoked_at=CASE WHEN $1::platform.role_assignment_status='revoked' THEN now() END WHERE (tenant_id,company_id,user_id,role_id)=($2,$3,$4,$5) RETURNING 1",
          [...scope, role],
          false,
        );
  if (binding !== '1') throw new Error('Disposable access binding missing');
}

async function bindExceptionFixtures() {
  const prefix = 'operations.exceptions.';
  const permissions = await admin.query('SELECT code FROM platform.permissions WHERE code = $1', [
    prefix + 'read',
  ]);
  if (!permissions.rowCount) return;

  const fixtureRoles = [
    {
      code: 'fixture_inbox_manager',
      users: ['developer', 'supervisor'],
      grants: ['read', 'work', 'assign', 'verify', 'configure', 'scan', 'export'],
    },
    {
      code: 'fixture_inbox_worker',
      users: ['preparer', 'cashier-c', 'accounts-d', 'operator-a', 'operator-b', 'outside'],
      grants: ['read', 'work', 'scan'],
    },
    {
      code: 'fixture_inbox_verifier',
      users: ['checker', 'limited-reviewer'],
      grants: ['read', 'work', 'verify'],
    },
  ];
  for (const role of fixtureRoles) {
    const roleId = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'company',true,now())",
      [roleId, role.code, role.code],
    );
    await admin.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
      [roleId, role.grants.map((grant) => prefix + grant)],
    );
    for (const user of identities.filter((entry) => role.users.includes(entry.who))) {
      if (exceptionFixture || user.who === 'developer' || user.who === 'preparer') {
        await bind(user, role.code, user.who === 'outside' ? second : primary);
      }
    }
  }
  if (exceptionFixture) {
    await bind(developer, 'fixture_inbox_manager', second);
    await admin.query(
      "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.code='fixture_inbox_manager' AND p.code='travel.ticketing.supervise_sales' ON CONFLICT DO NOTHING",
    );
  }
  if (exceptionProbe) {
    for (const group of Object.keys(exceptionProbeGrants)) {
      const roleId = uid();
      const roleCode = 'fixture_exception_probe_' + group;
      await admin.query(
        "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'company',true,now())",
        [roleId, roleCode, 'Disposable exception probe ' + group],
      );
      exceptionProbeRoleIds.set(group, roleId);
      await admin.query(
        'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
        [roleId, exceptionProbeGrants[group]],
      );
      await bind(exceptionProbe, roleCode, primary);
    }
  }
}

async function configuration() {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: fixtureCurrency === 'BDT' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur',
    year: 'numeric',
  }).format(new Date());
  const start = today + '-01-01',
    end = today + '-12-31';
  const profile = uid(),
    fy = uid();
  const run = (query, args) => admin.query(query, args);
  if (process.env.ERP_TEST_DIRECTORY_REHEARSAL === '1') {
    await run('INSERT INTO config.hq_directory_rehearsal(tenant_id,company_id) VALUES($1,$2)', [
      tenant,
      primary.id,
    ]);
  }
  const priorYear = String(parseInt(today, 10) - 1);
  const policyStart =
    process.env.ERP_TEST_DEBT_UPGRADE === '1' ||
    process.env.ERP_TEST_CASH_UPGRADE === '1' ||
    process.env.ERP_TEST_OPERATIONS_CAPACITY === '1'
      ? priorYear + '-01-01'
      : start;
  if (policyStart !== start) {
    const previous = uid();
    await run(
      "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'CBPRE','Prior synthetic year',$4,$5,'open',now())",
      [previous, tenant, primary.id, policyStart, priorYear + '-12-31'],
    );
    await run(
      "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,1,'CBPRE','Prior synthetic period',$5,$6,'open',now())",
      [uid(), tenant, primary.id, previous, policyStart, priorYear + '-12-31'],
    );
  }
  if (process.env.ERP_TEST_OPERATIONS_CAPACITY === '1') {
    const { configureCapacityCompany } = await import('./debug09-capacity-company.mjs');
    await configureCapacityCompany(admin, tenant, second, today, preparer, checker);
    await bind(checker, 'finance_controller', second);
  }
  const ticketingPolicy = await configureTicketingFixture(admin, tenant, primary.id, start);
  if (process.env.ERP_TEST_PAYROLL === '1') {
    const result = await admin.query(
      `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,updated_at)
       SELECT f.id,a.tenant_id,a.company_id,f.code,f.name,a.classification,a.reporting_subcategory,a.normal_balance,now()
       FROM accounting.accounts a CROSS JOIN (VALUES ($3::uuid,'2198','Payroll salary payable'),($4::uuid,'2199','Payroll statutory payable')) f(id,code,name)
       WHERE (a.tenant_id,a.company_id,a.code)=($1,$2,'2111')`,
      [tenant, primary.id, uid(), uid()],
    );
    if (result.rowCount !== 2) throw new Error('Missing the synthetic payroll liability accounts.');
  }
  if (process.env.ERP_TEST_CONFIRMED_TICKET_SALE === '1') {
    const source = uid();
    const {
      rows: [branch],
    } = await run(
      "SELECT id FROM platform.branches WHERE tenant_id=$1 AND company_id=$2 AND status='active' ORDER BY code LIMIT 1",
      [tenant, primary.id],
    );
    const {
      rows: [supplier],
    } = await run(
      "SELECT id FROM travel.ticket_parties WHERE tenant_id=$1 AND company_id=$2 AND kind='supplier' AND code='DEMO-SOURCE'",
      [tenant, primary.id],
    );
    await run(
      "INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,created_by,correlation,operation_id,fingerprint) VALUES($1,$2,$3,'source','DIRECT-SYN','Synthetic direct receipt source',$4,'direct-sale-fixture',$5,$6)",
      [source, tenant, primary.id, preparer.id, uid(), '0'.repeat(64)],
    );
    ticketingPolicy.ticketDirectSaleV1 = {
      enabled: true,
      branchIds: [branch.id],
      roleCodes: ['senior_accountant'],
      sources: { [source]: { supplierId: supplier.id, reference: 'confirmed_ticket_digest_v1' } },
    };
  }
  await run(
    "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'P07','Browser fixture financial year',$4,$5,'open',now())",
    [fy, tenant, primary.id, start, end],
  );
  await run(
    "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,1,'P07','Browser fixture period',$5,$6,'open',now())",
    [
      uid(),
      tenant,
      primary.id,
      fy,
      start,
      process.env.ERP_TEST_SUPPLIER_PERIODS === '1' ? today + '-01-10' : end,
    ],
  );
  if (process.env.ERP_TEST_SUPPLIER_PERIODS === '1') {
    await run(
      "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,2,'P02','Payment period',$5,$6,'open',now())",
      [uid(), tenant, primary.id, fy, today + '-01-11', end],
    );
  }
  if (process.env.ERP_TEST_OWNER_POSTING === '1') {
    const postingPolicy = uid();
    const installer = uid();
    ticketingPolicy.ownerManagedPostingV1 = { ownerId: preparer.id, role: 'senior_accountant' };
    ticketingPolicy.ticketDirectSaleV1.postCollection = true;
    await run(
      "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,reporting_currency_code,financial_year_end_month,financial_year_end_day,principal_vs_agent_policy,configuration_status,effective_from,approved_by_user_id,approved_at,updated_at,policy_payload,created_by_user_id) VALUES ($1,$2,$3,$8,12,31,'principal_gross','approved',$4,$5,now(),now(),$6,$7)",
      [
        profile,
        tenant,
        primary.id,
        policyStart,
        preparer.id,
        ticketingPolicy,
        installer,
        fixtureCurrency,
      ],
    );
    await run(
      "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,effective_to,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,updated_at,policy_payload) VALUES ($1,$2,$3,$4,1,'approved',$5,$6,'unconfigured',$10,$10,'half_up','unconfigured','principal_gross',$7,$8,now(),now(),$9)",
      [
        postingPolicy,
        tenant,
        primary.id,
        profile,
        policyStart,
        end,
        installer,
        preparer.id,
        ticketingPolicy,
        fixtureCurrency,
      ],
    );
    await run(
      "INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref) VALUES($1,$2,$3,$4,$5,ARRAY['senior_accountant'],ARRAY['contra','payment','receive','journal'],'{}',$6)",
      [uid(), tenant, primary.id, postingPolicy, policyStart, 'owner-managed-v1:' + preparer.id],
    );
  } else {
    await run(
      "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'mpers',$6,12,31,'half_even','spot_daily','hybrid_by_product_line','approved','approved','DISPOSABLE-BROWSER-FIXTURE',$4,$5,now(),now())",
      [profile, tenant, primary.id, policyStart, checker.id, fixtureCurrency],
    );
    await run(
      "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload) VALUES ($1,$2,$3,$4,1,'approved',$5,'mpers',$9,$9,'half_even','spot_daily','hybrid_by_product_line',$6,$7,now(),'DISPOSABLE-BROWSER-FIXTURE',now(),$8)",
      [
        uid(),
        tenant,
        primary.id,
        profile,
        policyStart,
        preparer.id,
        checker.id,
        ticketingPolicy,
        fixtureCurrency,
      ],
    );
  }
  for (const code of settlementCurrency ? [fixtureCurrency] : ['MYR', 'USD'])
    await run(
      'INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES ($1,$2,$3,$4,$5,now())',
      [uid(), tenant, primary.id, code, code === fixtureCurrency],
    );
  if (!settlementCurrency)
    await run(
      "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) VALUES($1,$2,$3,'USD','MYR','4.4250000000',$4,'fixture_historical','approved',true,$5,$6,now(),now())",
      [uid(), tenant, primary.id, start, preparer.id, checker.id],
    );
  await run(
    "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES($1,$2,$3,'journal_entry','DEMO-J',$4,now())",
    [uid(), tenant, primary.id, policyStart],
  );
  for (const [company, code, description, classification, subcategory] of [
    [primary, '7100', 'Travel office expense', 'expense', 'operating_expense'],
    [primary, '1100', 'Operating bank', 'asset', 'current_asset'],
    [second, '9001', 'Isolated company bank', 'asset', 'current_asset'],
  ])
    await run(
      "INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'debit',true,now())",
      [uid(), tenant, company.id, code, description, classification, subcategory],
    );
}

try {
  traceStartup('bootstrap database roles');
  const initRoles = readFileSync(
    resolve(root, 'infrastructure/docker/postgres/init-roles.sql'),
    'utf8',
  );
  const fixtureRoles = 'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;';
  if (fixtureDatabaseRelay) {
    await ownedPostgresCommand(initRoles);
    await ownedPostgresCommand(fixtureRoles);
  } else {
    await admin.query(initRoles);
    await admin.query(fixtureRoles);
  }
  const receiverUpgrade = bspFixture && process.env.ERP_TEST_BSP_RECEIVER_UPGRADE === '1';
  const exceptionUpgrade = exceptionFixture && process.env.ERP_TEST_EXCEPTION_UPGRADE === '1';
  const handoffUpgrade = process.env.ERP_TEST_HANDOFF_UPGRADE === '1';
  const preReview = bspFixture && process.env.ERP_TEST_BSP_UPGRADE === '39';
  const bspUpgrade = bspFixture && (process.env.ERP_TEST_BSP_UPGRADE === '1' || preReview);
  const debtUpgrade = process.env.ERP_TEST_DEBT_UPGRADE === '1';
  const cashUpgrade = process.env.ERP_TEST_CASH_UPGRADE === '1';
  const correctionUpgrade = process.env.ERP_TEST_CORRECTION_UPGRADE === '1';
  const supplierUpgrade = process.env.ERP_TEST_SUPPLIER_UPGRADE === '1';
  const receiptUpgrade = apiOnly && !!process.send && process.env.ERP_TEST_RECEIPT_UPGRADE === '1';
  const rehearseUpgrade =
    apiOnly &&
    process.send &&
    (exceptionUpgrade ||
      receiverUpgrade ||
      handoffUpgrade ||
      bspUpgrade ||
      debtUpgrade ||
      cashUpgrade ||
      correctionUpgrade ||
      receiptUpgrade ||
      supplierUpgrade ||
      process.env.ERP_TEST_TICKETING_UPGRADE === '1');
  // The paired load test compares the same API and data against the last
  // pre-optimisation schema. Only an owned disposable country run may opt in.
  const loadBaseline = settlementCurrency && process.env.ERP_TEST_BRANCH_LOAD === 'baseline';
  if (loadBaseline && rehearseUpgrade) throw Error('Choose one isolated migration rehearsal');
  let staged;
  const ddl = new URL(ownerUrl);
  if (fixtureDatabaseRelay) {
    startupStage = 'Prisma loopback verification';
    traceStartup(startupStage);
    // Verify the relay to the same synthetic database before invoking Prisma's CLI.
    ddl.searchParams.set('sslmode', 'disable');
    const witness = new pg.Client({ connectionString: ddl.href, connectionTimeoutMillis: 5000 });
    await witness.connect();
    try {
      const result = await witness.query(
        'SELECT current_user AS role, current_database() AS database',
      );
      if (
        result.rows[0]?.role !== 'erp_migrator' ||
        result.rows[0]?.database !== 'erp_phase07_browser'
      )
        throw new Error('Unexpected local migration target');
    } finally {
      await witness.end();
    }
  }
  const deploy = (config) =>
    runPrismaCli(
      process.execPath,
      [resolve(db, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--config', config],
      {
        cwd: db,
        env: { ...process.env, DIRECT_DATABASE_URL: ddl.href },
        stdio: 'pipe',
        // Allow the IPC-owned test fixture to install the entire migration
        // history within its existing startup budget. This only bounds the
        // local Prisma process, never API calls, SQL statements or locks.
        timeout:
          exceptionFixture || process.env.ERP_TEST_FINANCE_RULE === '1'
            ? 180000
            : apiOnly && process.send
              ? 120000
              : 60000,
      },
    );
  try {
    let config = './prisma.config.ts';
    if (rehearseUpgrade || loadBaseline) {
      const parent = resolve(tmpdir());
      staged = mkdtempSync(resolve(parent, 'erp-ticketing-pre-settings-'));
      if (dirname(staged) !== parent) throw Error('Invalid staged migration path');
      const source = resolve(db, 'prisma/migrations'),
        target = resolve(staged, 'migrations');
      mkdirSync(target);
      copyFileSync(resolve(source, 'migration_lock.toml'), resolve(target, 'migration_lock.toml'));
      const priorBoundary = exceptionUpgrade
        ? '20261205020000_daily_ticket_issuance'
        : receiverUpgrade
          ? '20261203030000_operational_staff_handoff'
          : handoffUpgrade
            ? '20261203020000_daily_collections'
            : preReview
              ? '20261202050000_bsp_evidence'
              : bspUpgrade
                ? '20261202040000_trade_debt_reconciliation'
                : debtUpgrade
                  ? '20261202030000_company_cash_book_coverage'
                  : cashUpgrade
                    ? '20261202020000_supplier_payment_corrections'
                    : correctionUpgrade
                      ? '20261202010000_ticket_supplier_settlement'
                      : supplierUpgrade
                        ? '20261201113000_company_portal_settings'
                        : '20261201100000_workspace_event_catalog';
      const boundary = loadBaseline
        ? '20261221050000_subscription_mail_window'
        : receiptUpgrade
          ? '20270101140000_staff_approval_off'
          : priorBoundary;
      const names = readdirSync(source, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name <= boundary)
        .map((entry) => entry.name)
        .sort();
      const priorCount = exceptionUpgrade
        ? 45
        : receiverUpgrade
          ? 42
          : handoffUpgrade
            ? 41
            : preReview
              ? 39
              : bspUpgrade
                ? 38
                : debtUpgrade
                  ? 37
                  : cashUpgrade
                    ? 36
                    : correctionUpgrade
                      ? 35
                      : supplierUpgrade
                        ? 34
                        : 33;
      if (
        names.length !== (loadBaseline ? 113 : receiptUpgrade ? 180 : priorCount) ||
        names.at(-1) !== boundary
      )
        throw Error('Historical boundary mismatch');
      for (const name of names)
        cpSync(resolve(source, name), resolve(target, name), { recursive: true });
      config = resolve(staged, 'prisma.config.ts');
      writeFileSync(
        config,
        'export default {schema:' +
          JSON.stringify(resolve(db, 'prisma')) +
          ',migrations:{path:' +
          JSON.stringify(target) +
          '},datasource:{url:process.env.DIRECT_DATABASE_URL}}',
      );
    }
    startupStage = 'Prisma replay';
    traceStartup(startupStage, {
      database: 'erp_phase07_browser',
      role: 'erp_migrator',
      mode: rehearseUpgrade || loadBaseline ? 'historical' : 'current',
    });
    await deploy(config);
    // Historic ticketing schemas predate the optional workspace settings query.
    // The current API still expects its read interface. Represent an unconfigured
    // workspace, with the original membership, permissions and MFA checks intact.
    // Only the IPC-owned, disposable upgrade fixture can use these projections.
    if (rehearseUpgrade && !receiptUpgrade) {
      // Prisma includes the optional group ID even for ungrouped accounts.
      // These two historical upgrades stop before account groups were added.
      if (cashUpgrade || debtUpgrade) {
        await owner.query(
          'ALTER TABLE accounting.accounts ADD COLUMN account_group_id uuid CHECK (account_group_id IS NULL)',
        );
        // Manual opening journals go through the current reviewer API. Use
        // the real visibility check and its grants, without the later reports.
        const collections = readFileSync(
          resolve(db, 'prisma/migrations/20261203020000_daily_collections/migration.sql'),
          'utf8',
        );
        const visibility = collections.match(
          /CREATE FUNCTION accounting\.journal_workflow_visible\([\s\S]+?GRANT EXECUTE ON FUNCTION accounting\.journal_workflow_visible\(uuid,text\) TO erp_app_runtime;/,
        );
        if (!visibility) throw Error('Missing historical workflow visibility definition');
        await owner.query(visibility[0]);
      }
      await owner.query(`
        BEGIN;
        CREATE VIEW platform.company_access_revisions AS
          SELECT NULL::uuid AS tenant_id, NULL::uuid AS company_id, NULL::uuid AS user_id,
                 NULL::jsonb AS policy, NULL::integer AS version WHERE false;
        CREATE FUNCTION platform.workspace_authenticator_state() RETURNS jsonb
          LANGUAGE sql STABLE AS 'SELECT NULL::jsonb';
        CREATE FUNCTION platform.staff_branch_ids() RETURNS uuid[]
          LANGUAGE sql STABLE AS 'SELECT NULL::uuid[]';
        REVOKE ALL ON FUNCTION platform.workspace_authenticator_state(), platform.staff_branch_ids() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION platform.workspace_authenticator_state(), platform.staff_branch_ids() TO erp_app_runtime;
        GRANT SELECT ON platform.company_access_revisions TO erp_app_runtime;
        COMMIT;
      `);
    }
    if (rehearseUpgrade)
      process.once('message', async (message) => {
        if (message !== 'deploy-current-migrations') return;
        try {
          if (receiptUpgrade) {
            await deploy('./prisma.config.ts');
          } else if (receiverUpgrade || exceptionUpgrade) {
            await owner.query(`
              BEGIN;
              DROP VIEW platform.company_access_revisions;
              DROP FUNCTION platform.workspace_authenticator_state(), platform.staff_branch_ids();
              COMMIT;
            `);
            await deploy('./prisma.config.ts');
          } else if (handoffUpgrade || bspUpgrade) {
            const source = resolve(db, 'prisma/migrations');
            const historicalEnd = handoffUpgrade
              ? '20261203030000_operational_staff_handoff'
              : '20261203020000_daily_collections';
            for (const entry of readdirSync(source, { withFileTypes: true })) {
              const target = resolve(staged, 'migrations', entry.name);
              if (entry.isDirectory() && entry.name <= historicalEnd && !existsSync(target))
                cpSync(resolve(source, entry.name), target, { recursive: true });
            }
            await deploy(config);
          } else if (debtUpgrade) {
            const name = '20261202040000_trade_debt_reconciliation';
            cpSync(resolve(db, 'prisma/migrations', name), resolve(staged, 'migrations', name), {
              recursive: true,
            });
            await deploy(config);
          } else {
            const settings = cashUpgrade
              ? '20261202030000_company_cash_book_coverage'
              : correctionUpgrade
                ? '20261202020000_supplier_payment_corrections'
                : supplierUpgrade
                  ? '20261202010000_ticket_supplier_settlement'
                  : '20261201113000_company_portal_settings';
            cpSync(
              resolve(db, 'prisma/migrations', settings),
              resolve(staged, 'migrations', settings),
              { recursive: true },
            );
            await deploy(config);
          }
          if (exceptionUpgrade) {
            await runPrismaCli(
              process.execPath,
              [
                resolve(db, 'node_modules/prisma/build/index.js'),
                'migrate',
                'diff',
                '--config',
                './prisma.config.ts',
                '--from-config-datasource',
                '--to-schema',
                './prisma',
                '--exit-code',
              ],
              {
                cwd: db,
                env: { ...process.env, DIRECT_DATABASE_URL: ddl.href },
                stdio: 'pipe',
                timeout: 60000,
              },
            );
            void bindExceptionFixtures().then(
              () => process.send?.({ upgraded: true }),
              () => process.send?.({ upgraded: false, diagnosis: 'Fixture role binding failed' }),
            );
            return;
          }
          process.send({ upgraded: true });
        } catch (error) {
          if (exceptionUpgrade) {
            const diagnosis = [String(error?.stdout ?? ''), String(error?.stderr ?? '')]
              .join('\n')
              .replace(/postgres(?:ql)?:\/\/\S+/gi, '[database]')
              .slice(-4500);
            process.send({ upgraded: false, diagnosis });
            return;
          }
          process.send({ upgraded: false });
        }
      });
  } catch (error) {
    const result = await admin
      .query(
        'SELECT migration_name, logs FROM public._prisma_migrations WHERE finished_at IS NULL ORDER BY started_at DESC LIMIT 1',
      )
      .catch(() => null);
    const status = result?.rows[0];
    const output = [String(error.stdout ?? ''), String(error.stderr ?? ''), status?.logs ?? '']
      .join('\n')
      .replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[redacted]')
      .slice(-5000);
    traceStartup('Prisma replay failed', {
      boundary: status?.migration_name ?? 'before a failed migration was recorded',
      processCode:
        typeof error.code === 'number' || typeof error.code === 'string' ? error.code : undefined,
      signal: error.signal ?? undefined,
    });
    process.stderr.write(output + '\n');
    throw new Error(
      'Disposable migration replay failed at ' + (status?.migration_name ?? 'Prisma setup'),
    );
  } finally {
    if (staged && dirname(staged) === resolve(tmpdir())) {
      const owned = staged;
      process.once('exit', () => rmSync(owned, { recursive: true, force: true }));
    }
  }
  startupStage = 'synthetic seed';
  traceStartup(startupStage);
  await seedDevelopmentDatabase(ownerUrl, 'test');
  await bootstrapDevelopmentIam(ownerUrl, 'test');
  if (fixtureCurrency === 'BDT') {
    const configured = await admin.query(
      "UPDATE platform.companies SET base_currency='BDT',timezone='Asia/Dhaka' WHERE tenant_id=$1 AND id=$2",
      [tenant, primary.id],
    );
    if (configured.rowCount !== 1)
      throw new Error('Missing synthetic company for currency parity.');
  }
  for (const account of [preparer, developer]) {
    await bind(account, 'senior_accountant', primary);
    await bind(account, 'finance_controller', primary);
    await bind(account, 'senior_accountant', second);
  }
  if (dailyStaff) {
    const reviewerId = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_limited_review','Review without costs','company',true,now())",
      [reviewerId],
    );
    await admin.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
      [reviewerId, ['travel.ticketing.read', 'travel.ticketing.approve']],
    );
    const limited = identities.find((x) => x.who === 'limited-reviewer');
    await bind(limited, 'fixture_limited_review', primary);
    const roleId = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_operator','Daily operator','company',true,now())",
      [roleId],
    );
    await admin.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
      [
        roleId,
        [
          'travel.ticketing.read',
          'travel.ticketing.draft',
          'travel.ticketing.cost',
          'travel.ticketing.collect',
          'travel.master.read',
        ],
      ],
    );
    for (const person of identities.filter((x) =>
      ['operator-a', 'operator-b', 'outside'].includes(x.who),
    ))
      await bind(person, 'fixture_operator', person.who === 'outside' ? second : primary);
  }
  if (process.env.ERP_TEST_HANDOFF === '1') {
    const staffRoles = {
      'cashier-c': [
        'travel.ticketing.read',
        'travel.ticketing.collect',
        'travel.ticketing.collect_company_items',
        'travel.master.read',
      ],
      'accounts-d': [
        'travel.ticketing.read',
        'travel.ticketing.pay',
        'travel.ticketing.correct',
        'travel.ticketing.cost',
        'travel.ticketing.pay_company_items',
        'travel.master.read',
      ],
      supervisor: ['travel.ticketing.read', 'travel.ticketing.supervise_sales'],
    };
    for (const [name, codes] of Object.entries(staffRoles)) {
      const roleId = uid();
      const roleCode = 'fixture_' + name.replace('-', '_');
      await admin.query(
        "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'company',true,now())",
        [roleId, roleCode, 'Local ' + name],
      );
      await admin.query(
        'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
        [roleId, codes],
      );
      await bind(
        identities.find((u) => u.who === name),
        roleCode,
        primary,
      );
    }
  }
  if (bspFixture) {
    const roleId = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_bsp_receiver','Owned receiver','company',true,now())",
      [roleId],
    );
    await admin.query(
      "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code='airlines.bsp.reconcile'",
      [roleId],
    );
    await bind(identities.at(-1), 'fixture_bsp_receiver', primary);
    Object.assign(process.env, {
      NODE_ENV: 'test',
      BSP_WORKER_TENANT: tenant,
      BSP_WORKER_COMPANY: primary.id,
      BSP_WORKER_SUBJECT: identities.at(-1).id,
      BSP_SYNTHETIC_COMPANY: primary.id,
    });
  }
  await bind(checker, 'finance_controller', primary);
  await bind(currencyApprover, 'approving_officer', primary);

  if (process.env.ERP_TEST_PAYROLL === '1') {
    if (!settlementCurrency || !apiOnly)
      throw new Error('Use a disposable MYR or BDT payroll fixture.');
    await bind(preparer, 'hr_payroll_officer', primary);
    await bind(checker, 'approving_officer', primary);
    await bind(executor, 'treasury_officer', primary);
    await admin.query(
      'INSERT INTO platform.company_editions(id,tenant_id,company_id,edition) VALUES($1,$2,$3,$4)',
      [uid(), tenant, primary.id, fixtureCurrency === 'BDT' ? 'BD' : 'MY'],
    );
  }

  if (process.env.ERP_TEST_REFUND_POSTING === '1') {
    const reviewRole = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_refund_reviewer','Synthetic refund reviewer','company',true,now())",
      [reviewRole],
    );
    await admin.query(
      "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code='travel.ticketing.refund_company_sources'",
      [reviewRole],
    );
    await bind(checker, 'fixture_refund_reviewer', primary);
  }
  if (process.env.ERP_TEST_REFUND_POLICY_SETTINGS === '1') {
    await bind(preparer, 'approving_officer', primary);
  }
  if (
    process.env.ERP_TEST_RECEIPT_BDT === '1' ||
    process.env.ERP_TEST_REFUND_POLICY_SETTINGS === '1'
  ) {
    await bind(checker, 'approving_officer', primary);
  }
  if (process.env.ERP_TEST_FINANCE_RULE === '1') {
    const roleId = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_policy_preparation','Policy preparation test','company',true,now())",
      [roleId],
    );
    await admin.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
      [
        roleId,
        [
          'platform.company.read',
          'platform.branch.read',
          'accounting.configuration.read',
          'accounting.posting_config.manage',
          'accounting.financial_year.read',
          'accounting.financial_year.manage',
          'accounting.period.read',
          'accounting.period.manage',
        ],
      ],
    );
    // The browser rehearsal needs a company with an empty fiscal calendar.
    const policyCompany = apiOnly ? primary : second;
    await bind(
      identities.find((user) => user.who === 'policy-preparer'),
      'fixture_policy_preparation',
      policyCompany,
    );
    await bind(
      identities.find((user) => user.who === 'policy-reviewer'),
      'approving_officer',
      policyCompany,
    );
    const policyOnlyRole = uid();
    await admin.query(
      "INSERT INTO platform.roles(id,code,name,scope_level,is_system,updated_at) VALUES($1,'fixture_policy_only_officer','HQ Approving Officer (refund policy)','company',true,now())",
      [policyOnlyRole],
    );
    await admin.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[])',
      [
        policyOnlyRole,
        [
          'platform.company.read',
          'platform.branch.read',
          'accounting.configuration.read',
          'accounting.configuration.approve',
          'accounting.account.read',
        ],
      ],
    );
    await bind(
      identities.find((user) => user.who === 'policy-only-officer'),
      'fixture_policy_only_officer',
      policyCompany,
    );
  }
  await bind(executor, 'finance_controller', primary);
  if (process.env.ERP_TEST_DISCLOSURE === '1') {
    await admin.query(
      "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.is_system AND r.code='company_admin' AND p.code='travel.reporting.read' ON CONFLICT DO NOTHING",
    );
  } else {
    await bind(reader, 'external_auditor', primary);
  }
  await bind(reader, 'company_admin', primary);
  for (const account of [administrator, developer]) {
    await bind(account, 'company_admin', primary);
    await bind(account, 'company_admin', second);
  }
  await bind(developer, 'tenant_admin');
  startupStage = 'synthetic bindings';
  traceStartup(startupStage);
  await bindExceptionFixtures();
  await configuration();
  if (process.env.ERP_LOCAL_AUTHENTICATOR === '1') {
    await admin.query(
      'INSERT INTO config.workspace_authenticator_settings (tenant_id,administrator_id) VALUES ($1,$2)',
      [tenant, administrator.id],
    );
    for (const user of [preparer, checker]) await bind(user, 'approving_officer', primary);
    await admin.query(
      readFileSync(resolve(root, 'tests/browser/local-authenticator-demo-access.sql'), 'utf8'),
    );
  }
  if (process.env.ERP_TEST_EXCEPTION_COVERAGE === '1') {
    if (!apiOnly || !exceptionFixture || rehearseUpgrade)
      throw new Error('Exception coverage requires a fresh owned API fixture');
    const { verifyExceptionCoverage } = await import('./exception-coverage-probe.mjs');
    const report = await verifyExceptionCoverage({
      admin,
      tenant,
      company: primary.id,
      actor: developer.id,
    });
    process.stdout.write('EXCEPTION_COVERAGE ' + JSON.stringify(report) + '\n');
    await close();
    process.exit(0);
  }

  traceStartup('start local auth and restricted API');
  const storageToken = bspFixture ? randomBytes(32).toString('hex') : undefined;
  const profileKey = randomBytes(32).toString('hex');
  const privateStore = storageToken ? ownedStorage(storageToken) : undefined;
  startupStage = 'synthetic auth';
  const recoveryDirectory =
    process.env.ERP_LOCAL_RECOVERY_INBOX || mkdtempSync(resolve(tmpdir(), 'seri-demo-mail-'));
  mkdirSync(recoveryDirectory, { recursive: true, mode: 0o700 });
  auth = await startAuthFixture(identities, privateStore, {
    origin,
    async deliver(email, link) {
      const recipient = identities.find((person) => person.email === email);
      if (!recipient || !/^[a-z0-9-]+$/.test(recipient.who))
        throw Error('Unknown synthetic mailbox.');
      writeFileSync(
        resolve(recoveryDirectory, recipient.who + '.url'),
        '[InternetShortcut]\r\nURL=' + link + '\r\n',
        { mode: 0o600 },
      );
    },
  });
  if (apiOnly && privateStore && process.send && process.env.ERP_TEST_RECOVERY === '1') {
    process.on('message', (message) => {
      if (message === 'thaw-owned-evidence') privateStore.thaw();
      if (message !== 'freeze-owned-evidence') return;
      try {
        process.send({
          objects: privateStore.freeze(),
          port: Number(connection.port),
          profileKey,
        });
      } catch {
        process.send({ error: 'Owned private object capture is still busy' });
      }
    });
  }
  const apiRuntime = new URL(runtimeUrl);
  if (faultsEnabled) {
    relays.set('database', await ownedRelay(Number(connection.port)));
    apiRuntime.port = String(relays.get('database').port);
    relays.set('auth', await ownedRelay(Number(new URL(auth.origin).port)));
  }
  controls = await startFinancialControls({
    // IPC-only rehearsals never navigate to a fixed browser control URL.
    port: apiOnly ? 0 : Number(port) + 1,
    key: process.env.ERP_BROWSER_CONTROL_KEY,
    admin,
    readTicketWitness: async (statement, values) => {
      if (exceptionFixture) {
        // Independently query this owned database over its local socket while the API uses its restricted role.
        return { rows: [{ evidence: JSON.parse(await ownedExceptionSql(statement, values)) }] };
      }
      // Repetition is safe only for this independent, read-only synthetic witness.
      for (let attempt = 0; attempt < 3; attempt++) {
        const witness = new pg.Client({
          connectionString: connection.href,
          connectionTimeoutMillis: 5000,
          keepAlive: true,
        });
        try {
          await witness.connect();
          await witness.query('BEGIN READ ONLY');
          await witness.query("SET LOCAL statement_timeout='15s'");
          const result = await witness.query(statement, values);
          await witness.query('COMMIT');
          return result;
        } catch (error) {
          const transport =
            ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT'].includes(error.code) ||
            /connection (?:terminated|timeout)|timeout expired/i.test(error.message ?? '');
          if (!transport || attempt === 2) throw error;
          process.stderr.write(
            'Disposable read-only witness is reconnecting after a transport error.\n',
          );
        } finally {
          await witness.end().catch(() => {});
        }
      }
      throw new Error('Disposable financial witness unavailable');
    },
    tenant,
    company: primary.id,
    reader: reader.id,
    auth,
    stopDatabase,
    exceptionProbe: exceptionProbe ? changeExceptionProbe : undefined,
    reliability: faultsEnabled
      ? async (name, action) => {
          if (name === 'pool') {
            const { DatabaseLifecycleService } =
              await import('../../apps/api/dist/core/database/database-lifecycle.service.js');
            const pool = api.get(DatabaseLifecycleService).requirePool();
            if (action === 'pause') {
              if (heldPoolClients.length) throw Error('Fixture pool already held');
              try {
                for (let i = 0; i < pool.options.max; i++)
                  heldPoolClients.push(await pool.connect());
                for (const client of heldPoolClients) {
                  const { rows } = await client.query(
                    "SELECT nullif(current_setting('app.current_company_id',true),'') AS company, " +
                      "nullif(current_setting('app.current_tenant_id',true),'') AS tenant",
                  );
                  if (rows[0].company || rows[0].tenant)
                    throw Error('Pooled scope survived checkout');
                }
              } catch (error) {
                releaseHeldClients();
                throw error;
              }
            } else releaseHeldClients();
            return {
              checkedOut: heldPoolClients.length,
              maximum: pool.options.max,
              waiting: pool.waitingCount,
            };
          }
          if (name === 'report-lock') {
            if (action === 'pause') {
              if (reportLock) throw Error('Owned report lock already held');
              reportLock = await admin.connect();
              try {
                await reportLock.query('BEGIN');
                await reportLock.query("SET LOCAL idle_in_transaction_session_timeout='25s'");
                await reportLock.query(
                  'LOCK TABLE finance.ticket_open_items IN ACCESS EXCLUSIVE MODE',
                );
              } catch (error) {
                reportLock.release(true);
                reportLock = undefined;
                throw error;
              }
            } else if (reportLock) {
              await reportLock.query('ROLLBACK');
              reportLock.release();
              reportLock = undefined;
            }
            return { applied: true };
          }
          if (name === 'observe') {
            const health = await Promise.all(
              ['live', 'ready'].map(
                async (path) =>
                  (
                    await fetch('http://127.0.0.1:' + businessPort + '/api/v1/health/' + path, {
                      signal: AbortSignal.timeout(8000),
                    })
                  ).status,
              ),
            );
            const activity = await admin.query(
              'SELECT state,wait_event_type,count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() GROUP BY state,wait_event_type',
            );
            return {
              container: postgres.getId(),
              pid: process.pid,
              rss: process.memoryUsage().rss,
              health,
              connections: activity.rows,
              at: new Date().toISOString(),
            };
          }
          const relay = relays.get(name);
          if (!relay) throw Error('Missing owned relay');
          if (action === 'pause') await relay.pause();
          else await relay.resume();
          return { applied: true };
        }
      : undefined,
    restartWeb: async () => {
      if (!child) throw new Error('Web server is starting.');
      const previous = child;
      const exited = once(previous, 'exit');
      child = undefined;
      previous.kill();
      await exited;
      startWeb();
    },
  });
  const sabreFixture =
    process.env.ERP_BROWSER_CONTROL_KEY || process.env.ERP_SABRE_FIXTURE === '1'
      ? startSabreFixture(primary.id)
      : {};
  const ensToken = process.env.ERP_BROWSER_CONTROL_KEY;
  const ens =
    ensToken && process.env.ERP_TEST_SABRE_ENS === '1'
      ? {
          SABRE_ENS_ACTOR_SUBJECT: preparer.id,
          SABRE_ENS_SUBSCRIPTION_ID: '01937000-0000-7000-8005-000000000101',
          SABRE_ENS_SUBSCRIBER_PCC: 'T9ST',
          SABRE_ENS_PARTY_CODE_MAP: '{"EN1000":"DEMO-DIRECT","EN2000":"DEMO-AGENT"}',
        }
      : null;
  const releaseGateTrace =
    process.env.ERP_TEST_RELEASE_GATE_TRACE === '1' && Boolean(process.env.ERP_BROWSER_CONTROL_KEY);
  const localCalendar =
    process.env.ERP_LOCAL_CALENDAR === '1' ||
    (process.env.ERP_DEMO_DEV === '1' && process.env.ERP_LOCAL_AUTHENTICATOR === '1');
  const calendarWorkerPath = resolve(root, 'apps/worker/dist/calendar-reminder-worker.service.js');
  if (localCalendar && existsSync(calendarWorkerPath)) {
    process.env.ERP_CALENDAR_WORKER_TOKEN = randomBytes(32).toString('hex');
  }
  api = await createApiApplication({
    envOverrides: {
      ...sabreFixture,
      ...ens,
      ...(process.env.ERP_TEST_SABRE_IUR === '1' && {
        SABRE_IUR_FEED: JSON.stringify({
          tenantId: tenant,
          companyId: primary.id,
          actorSubject: preparer.id,
          environment: 'PROD',
          pcc: 'T9ST',
        }),
      }),
      NODE_ENV: faultsEnabled ? 'development' : 'test',
      ...(faultsEnabled && { OTEL_SERVICE_NAME: 'debug08-fixture-' + process.pid }),
      LOG_LEVEL:
        faultsEnabled || releaseGateTrace || process.env.ERP_TEST_OPERATIONS_CAPACITY === '1'
          ? 'warn'
          : 'silent',
      DATABASE_URL: apiRuntime.href,
      DATABASE_POOL_MAX: '6',
      ...(exceptionFixture && { DATABASE_CONNECT_TIMEOUT_MS: '20000' }),
      // The isolated API suite creates a populated ledger through the full
      // maker/checker workflow, with all actors sharing a single loopback IP.
      RATE_LIMIT_MAX: apiOnly ? '2500' : '1000',
      CORS_ALLOWED_ORIGINS: origin,
      SWAGGER_ENABLED: 'false',
      ...(storageToken ? { SUPABASE_SERVICE_ROLE_KEY: storageToken } : {}),
      SUPABASE_URL: auth.origin,
      SUPABASE_AUTH_ISSUER: auth.origin + '/auth/v1',
      SUPABASE_AUTH_AUDIENCE: 'authenticated',
      SUPABASE_AUTH_JWKS_URL: auth.origin + '/auth/v1/.well-known/jwks.json',
      MFA_ENFORCEMENT_MODE: 'enforced',
      MASTER_ENTRY_PROFILE_KEY: profileKey,
      INVITATION_DELIVERY_MODE: 'local_capture',
    },
  });
  if (releaseGateTrace) {
    const { traceReleaseGateReads } = await import('./release-gate-api-trace.mjs');
    traceReleaseGateReads(api.getHttpAdapter().getInstance());
  }
  await api.listen(0, '127.0.0.1');
  if (apiOnly && process.env.ERP_TEST_OPERATIONS_CAPACITY === '1') {
    const { attachCapacityProbe } = await import('./debug09-capacity-probe.mjs');
    await attachCapacityProbe(api, admin);
  }
  const apiPort = api.getHttpServer().address().port;
  if (releaseGateTrace) {
    process.stderr.write(
      JSON.stringify({
        event: 'release-gate.fixture-ready',
        containerId: postgres.getId(),
        apiPort,
        webOrigin: origin,
        fixturePid: process.pid,
      }) + '\n',
    );
  }
  traceStartup('restricted API ready');
  if (localCalendar && existsSync(calendarWorkerPath)) {
    const { CalendarReminderWorker } =
      await import('../../apps/worker/dist/calendar-reminder-worker.service.js');
    process.env.ERP_CALENDAR_WEB_ORIGIN = 'http://127.0.0.1:' + port;
    process.env.ERP_CALENDAR_CAPTURE_DIRECTORY ??= resolve(recoveryDirectory, 'calendar');
    process.env.ERP_CALENDAR_RELAY = JSON.stringify({
      apiOrigin: 'http://127.0.0.1:' + apiPort,
      authOrigin: auth.origin,
      publishableKey: 'local-fixture-publishable-only',
      email: process.env.ERP_TEST_PAYMENT_APPROVAL === '1' ? preparer.email : administrator.email,
      password: fixturePassword,
      tenantId: tenant,
      companyId: primary.id,
      intervalSeconds: 30,
    });
    calendarWorker = new CalendarReminderWorker({ NODE_ENV: 'test', WORKER_MODE: 'active' });
    calendarWorker.onModuleInit();
  }
  businessPort = apiPort;
  if (faultsEnabled) relays.set('api', await ownedRelay(apiPort));
  const fixtureRelay =
    ens || process.env.ERP_TEST_SABRE_IUR === '1'
      ? JSON.stringify({
          apiOrigin: 'http://127.0.0.1:' + apiPort,
          authOrigin: auth.origin,
          publishableKey: 'local-fixture-publishable-only',
          email: preparer.email,
          password: 'Local-accounting-demo-only!',
          tenantId: tenant,
          companyId: primary.id,
        })
      : undefined;
  const ensRelay = ens ? fixtureRelay : undefined;
  if (process.env.ERP_TEST_SABRE_IUR === '1' && fixtureRelay)
    iurBridge = await startIurFixture(root, fixtureRelay);
  if (ensRelay) {
    const { SabreEnsWorkerService } =
      await import('../../apps/worker/dist/sabre-ens-worker.service.js');
    process.env.SABRE_ENS_RELAY = ensRelay;
    ensWorker = new SabreEnsWorkerService({ WORKER_MODE: 'active', NODE_ENV: 'test' });
    ensWorker.onModuleInit();
    delete process.env.SABRE_ENS_RELAY;
  }
  if (bspFixture && !apiOnly) {
    const { BspWorkerService } = await import('../../apps/worker/dist/bsp-worker.service.js');
    process.env.BSP_RELAY = JSON.stringify({
      apiOrigin: 'http://127.0.0.1:' + apiPort,
      authOrigin: auth.origin,
      publishableKey: 'owned-fixture-only',
      email: identities.at(-1).email,
      password: fixturePassword,
      tenantId: tenant,
      companyId: primary.id,
    });
    bspWorker = new BspWorkerService({ WORKER_MODE: 'active', NODE_ENV: 'test' });
    bspWorker.onModuleInit();
    delete process.env.BSP_RELAY;
  }
  const dev = process.env.ERP_DEMO_DEV === '1';
  const server = resolve(web, '.next/standalone/apps/web/server.js');
  if (apiOnly) {
    process.stdout.write(
      'Ticketing API fixture ' +
        JSON.stringify({
          api: 'http://127.0.0.1:' + apiPort,
          auth: auth.origin,
          tenant,
          company: primary.id,
          second: second.id,
          container: postgres.getId(),
        }) +
        '\n',
    );
  } else {
    if (!dev && !existsSync(server))
      throw new Error('Build @erp/web before running the production demo.');
    if (!dev)
      cpSync(resolve(web, '.next/static'), resolve(web, '.next/standalone/apps/web/.next/static'), {
        recursive: true,
      });
    startWeb = () => {
      const instance = spawn(
        process.execPath,
        dev
          ? [
              resolve(web, 'node_modules/next/dist/bin/next'),
              'dev',
              '--hostname',
              '127.0.0.1',
              '--port',
              port,
            ]
          : [server],
        {
          cwd: web,
          stdio: 'inherit',
          env: {
            ...process.env,
            NODE_ENV: dev ? 'development' : 'production',
            PORT: port,
            HOSTNAME: '127.0.0.1',
            NEXT_TELEMETRY_DISABLED: '1',
            ERP_WEB_ORIGIN: origin,
            ERP_WEB_AUTH_ORIGIN: faultsEnabled
              ? 'http://127.0.0.1:' + relays.get('auth').port
              : auth.origin,
            ERP_WEB_API_ORIGIN: 'http://127.0.0.1:' + (relays.get('api')?.port ?? apiPort),
            ERP_WEB_SYNTHETIC: '1',
            ERP_WEB_AUTH_PUBLISHABLE_KEY: 'local-fixture-publishable-only',
            ...(ensRelay && { SABRE_ENS_RELAY: ensRelay, SABRE_ENS_CALLBACK_TOKEN: ensToken }),
          },
        },
      );
      child = instance;
      instance.on('exit', (code) => {
        if (child === instance) void close().then(() => process.exit(code ?? 0));
      });
    };
    startWeb();
    if (httpsPort)
      https = await startLoopbackHttps({
        port: httpsPort,
        upstream: port,
        key: process.env.ERP_BROWSER_HTTPS_KEY,
        cert: process.env.ERP_BROWSER_HTTPS_CERT,
      });
    process.stdout.write('Isolated accounting workspace ' + origin + '\n');
  }
} catch (error) {
  process.stderr.write(
    'Fixture startup failed during ' +
      startupStage +
      ': ' +
      (error.code ?? error.name) +
      ' ' +
      (error.detail && error.message?.includes('constraint')
        ? (error.constraint ?? 'database constraint')
        : (error.message ?? 'unknown')) +
      '\n',
  );
  if (exceptionFixture && typeof error.where === 'string') {
    const routines = error.where.match(/PL\/pgSQL function [\w.]+\([^\n]*?\) line \d+/g);
    if (routines?.length) process.stderr.write(routines.join('\n') + '\n');
  }
  try {
    await close();
  } catch (cleanupError) {
    process.stderr.write(
      'Fixture cleanup failed: ' + (cleanupError.code ?? cleanupError.name) + '\n',
    );
  } finally {
    if (process.connected) process.disconnect();
    process.exitCode = 1;
  }
}
