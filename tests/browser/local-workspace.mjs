import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createApiApplication } from '@erp/api';
import {
  bootstrapDevelopmentIam,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
} from '@erp/database';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { startAuthFixture } from './auth-fixture.mjs';
import { startFinancialControls } from './financial-controls.mjs';
import { startLoopbackHttps } from './loopback-https.mjs';
import { configureTicketingFixture } from './ticketing-fixture.mjs';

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
const apiOnly = process.env.ERP_TICKETING_TEST_API_ONLY === '1';
if (apiOnly && !process.env.ERP_BROWSER_CONTROL_KEY)
  throw new Error('An isolated control key is required for API acceptance.');
const primary = SYNTHETIC_DEV_TENANTS.ALPHA.companies[0];
const second = SYNTHETIC_DEV_TENANTS.ALPHA.companies[1];
const tenant = SYNTHETIC_DEV_TENANTS.ALPHA.id;
const identities = ['preparer', 'checker', 'executor', 'reader'].map((name) => ({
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
const [preparer, checker] = identities;
const uid = () => randomUUID();
const postgres = await new PostgreSqlContainer('postgres:17-alpine')
  .withDatabase('erp_phase07_browser')
  .withUsername('postgres')
  .withPassword('local_test_admin_only')
  .start();
const connection = new URL(postgres.getConnectionUri());
if (!['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname)) {
  await postgres.stop();
  throw new Error('Disposable PostgreSQL was outside loopback.');
}
const role = (user, pass) => {
  const url = new URL(connection);
  url.username = user;
  url.password = pass;
  return url.href;
};
const ownerUrl = role('erp_migrator', 'local_dev_migrator_only');
const runtimeUrl = role('erp_app_runtime', 'local_dev_runtime_only');
const admin = new pg.Pool({ connectionString: connection.href, max: 2 });
const owner = new pg.Pool({ connectionString: ownerUrl, max: 2 });
let auth, api, child, controls, https, startWeb;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  if (child && !child.killed) child.kill();
  await Promise.allSettled([api?.close(), auth?.close(), controls?.close(), https?.close()]);
  await Promise.allSettled([admin.end(), owner.end()]);
  await postgres.stop();
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => void close().then(() => process.exit(0)));
const db = resolve(root, 'packages/database');

async function bind(user, erpRole, company) {
  await owner.query(
    "SELECT platform.bootstrap_upsert_user_access($1,$2,$3,false,'supabase',$4,$5,$6,NULL,$7,'company',$8,$9,$10,$11,$12,$13)",
    [
      user.id,
      'Demo ' + user.who,
      user.email,
      user.id,
      tenant,
      company.id,
      erpRole,
      uid(),
      uid(),
      uid(),
      uid(),
      uid(),
      uid(),
    ],
  );
}

async function configuration() {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
  }).format(new Date());
  const start = today + '-01-01',
    end = today + '-12-31';
  const profile = uid(),
    fy = uid();
  const run = (query, args) => admin.query(query, args);
  const ticketingPolicy = await configureTicketingFixture(admin, tenant, primary.id, start);
  await run(
    "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'P07','Browser fixture financial year',$4,$5,'open',now())",
    [fy, tenant, primary.id, start, end],
  );
  await run(
    "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,1,'P07','Browser fixture period',$5,$6,'open',now())",
    [uid(), tenant, primary.id, fy, start, end],
  );
  await run(
    "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'mpers','MYR',12,31,'half_even','spot_daily','hybrid_by_product_line','approved','approved','DISPOSABLE-BROWSER-FIXTURE',$4,$5,now(),now())",
    [profile, tenant, primary.id, start, checker.id],
  );
  await run(
    "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload) VALUES ($1,$2,$3,$4,1,'approved',$5,'mpers','MYR','MYR','half_even','spot_daily','hybrid_by_product_line',$6,$7,now(),'DISPOSABLE-BROWSER-FIXTURE',now(),$8)",
    [uid(), tenant, primary.id, profile, start, preparer.id, checker.id, ticketingPolicy],
  );
  for (const code of ['MYR', 'USD'])
    await run(
      'INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES ($1,$2,$3,$4,$5,now())',
      [uid(), tenant, primary.id, code, code === 'MYR'],
    );
  await run(
    "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) VALUES($1,$2,$3,'USD','MYR','4.4250000000',$4,'fixture_historical','approved',true,$5,$6,now(),now())",
    [uid(), tenant, primary.id, start, preparer.id, checker.id],
  );
  await run(
    "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES($1,$2,$3,'journal_entry','DEMO-J',$4,now())",
    [uid(), tenant, primary.id, start],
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
  await admin.query(
    readFileSync(resolve(root, 'infrastructure/docker/postgres/init-roles.sql'), 'utf8'),
  );
  await admin.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
  try {
    execFileSync(
      process.execPath,
      [
        resolve(db, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        './prisma.config.ts',
      ],
      {
        cwd: db,
        env: { ...process.env, DIRECT_DATABASE_URL: ownerUrl },
        stdio: 'pipe',
        timeout: 60000,
      },
    );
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
      .slice(0, 5000);
    process.stderr.write(output + '\n');
    throw new Error(
      'Disposable migration replay failed at ' + (status?.migration_name ?? 'Prisma setup'),
    );
  }
  await seedDevelopmentDatabase(ownerUrl, 'test');
  await bootstrapDevelopmentIam(ownerUrl, 'test');
  await bind(identities[0], 'senior_accountant', primary);
  await bind(identities[0], 'finance_controller', primary);
  await bind(identities[0], 'senior_accountant', second);
  await bind(identities[1], 'finance_controller', primary);
  await bind(identities[2], 'finance_controller', primary);
  await bind(identities[3], 'external_auditor', primary);
  await bind(identities[3], 'company_admin', primary);
  await configuration();
  auth = await startAuthFixture(identities);
  controls = await startFinancialControls({
    port: Number(port) + 1,
    key: process.env.ERP_BROWSER_CONTROL_KEY,
    admin,
    tenant,
    company: primary.id,
    reader: identities[3].id,
    auth,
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
  api = await createApiApplication({
    envOverrides: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: runtimeUrl,
      DATABASE_POOL_MAX: '6',
      RATE_LIMIT_MAX: '1000',
      SWAGGER_ENABLED: 'false',
      SUPABASE_URL: auth.origin,
      SUPABASE_AUTH_ISSUER: auth.origin + '/auth/v1',
      SUPABASE_AUTH_AUDIENCE: 'authenticated',
      SUPABASE_AUTH_JWKS_URL: auth.origin + '/auth/v1/.well-known/jwks.json',
      MFA_ENFORCEMENT_MODE: 'enforced',
      INVITATION_DELIVERY_MODE: 'local_capture',
    },
  });
  await api.listen(0, '127.0.0.1');
  const apiPort = api.getHttpServer().address().port;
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
            ERP_WEB_AUTH_ORIGIN: auth.origin,
            ERP_WEB_API_ORIGIN: 'http://127.0.0.1:' + apiPort,
            ERP_WEB_SYNTHETIC: '1',
            ERP_WEB_AUTH_PUBLISHABLE_KEY: 'local-fixture-publishable-only',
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
  await close();
  process.stderr.write(
    'Fixture startup failed: ' +
      (error.code ?? error.name) +
      ' ' +
      (error.detail && error.message?.includes('constraint')
        ? (error.constraint ?? 'database constraint')
        : (error.message ?? 'unknown')) +
      '\n',
  );
  process.exitCode = 1;
}
