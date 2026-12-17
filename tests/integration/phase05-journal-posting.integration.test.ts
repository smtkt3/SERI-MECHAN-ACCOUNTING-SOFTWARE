import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { postingCommandSchema, type PostingCommandInput } from '@erp/accounting-engine';
import type { JournalPostingReceipt } from '@erp/accounting-engine';
import type { JournalReviewSnapshot, JournalWorkflowSummary } from '@erp/contracts';
import type { AccountLedgerReport, TrialBalanceReport } from '@erp/contracts';
import type { TicketDashboard, TicketStatement } from '@erp/contracts';
import { createApiApplication, JournalPostingService } from '@erp/api';
import {
  bootstrapDevelopmentIam,
  createManagedPgPool,
  seedDevelopmentDatabase,
  SYNTHETIC_DEV_TENANTS,
  withTenantTransaction,
} from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { DatabaseLifecycleService } from '../../apps/api/src/core/database/database-lifecycle.service';
import { startDisposablePostgres } from './disposable-postgres';
import { dataManifest } from './financial-backup-rehearsal';
import { rehearsePhase05Upgrade } from './phase05-upgrade-rehearsal';
import { benchmarkApplicationName, runPhase05PostingBenchmark } from './phase05-posting-benchmark';

const dbDir = resolve(__dirname, '../../packages/database');
const roleSql = resolve(__dirname, '../../infrastructure/docker/postgres/init-roles.sql');
const alpha = SYNTHETIC_DEV_TENANTS.ALPHA;
const primary = alpha.companies[0];
const second = alpha.companies[1];
const maker = randomUUID();
const checker = randomUUID();
const subject = 'synthetic-phase05-maker';
const approverSubject = 'synthetic-phase05-checker';
const syntheticApproval = 'DISPOSABLE-PHASE05-TEST-ONLY';
const evidence = { issuer: 'https://phase05-test.invalid/auth/v1', audience: 'authenticated' };
type Command = Extract<PostingCommandInput, { kind: 'post' }>;
type Line = Command['lines'][number];
type Context = Parameters<JournalPostingService['execute']>[0];

function roleUrl(base: string, user: string, password: string) {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  return url.href;
}

const accounts = {
  cash: randomUUID(),
  carrier: randomUUID(),
  commission: randomUUID(),
  receivable: randomUUID(),
  wallet: randomUUID(),
  deposit: randomUUID(),
  bsp: randomUUID(),
  rent: randomUUID(),
  alt: randomUUID(),
  group: randomUUID(),
  isolated: randomUUID(),
};

const control = {
  carrier: 'direct_airline_payable',
  receivable: 'b2b_agent_receivables',
  wallet: 'agent_wallet_liabilities',
  deposit: 'airline_deposits',
  bsp: 'iata_bsp_payable',
} as const;

let container: StartedPostgreSqlContainer | undefined;
const pools: Pool[] = [];
let admin: Pool;
let owner: Pool;
let runtime: Pool;
let app: Awaited<ReturnType<typeof createApiApplication>> | undefined;
let jwksServer: Server | undefined;
let localKey: Awaited<ReturnType<typeof generateKeyPair>>;
let migratorUrl: string;
let service: JournalPostingService;
let actualContext: Context;
const fy = randomUUID();
const feb = randomUUID();
const mar = randomUUID();
const profile = randomUUID();
const approvedVersion = randomUUID();
const rate = randomUUID();
const dimension = randomUUID();
const numbering = randomUUID();
const postingMapping = randomUUID();
const branch = primary.branches[0].id;

function testPool(url: string, applicationName: string) {
  const pool = createManagedPgPool({
    connectionString: url,
    environment: 'test',
    applicationName,
    maxConnections: 8,
    connectTimeoutMs: 5_000,
    statementTimeoutMs: 12_000,
    queryTimeoutMs: 13_000,
  });
  pools.push(pool);
  return pool;
}

function scoped<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  companyId: string = primary.id,
) {
  return withTenantTransaction(
    pool,
    { tenantId: alpha.id, companyId, actorId: maker, scopeLevel: 'company' },
    fn,
  );
}

async function bindUser(user: string, name: string, role: string, companyId: string) {
  await owner.query(
    "SELECT platform.bootstrap_upsert_user_access($1,$2,$3,false,'supabase',$4,$5,$6,NULL,$7,'company',$8,$9,$10,$11,$12,$13)",
    [
      user,
      name,
      name + '@example.invalid',
      name,
      alpha.id,
      companyId,
      role,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ],
  );
}

async function context(requestedCompany: string = primary.id): Promise<Context> {
  const membership = (
    await runtime.query<{ m: Context['memberships'] }>(
      "SELECT platform.resolve_user_memberships('supabase',$1) AS m",
      [subject],
    )
  ).rows[0]?.m;
  if (!membership) throw new Error('Missing disposable test identity');
  const roles = membership.roleAssignments.filter((row) => row.companyId === requestedCompany);
  return {
    userId: maker,
    externalSubject: subject,
    provider: 'supabase',
    displayName: 'Disposable maker',
    email: null,
    isPlatformAdmin: false,
    tenantId: alpha.id,
    companyId: requestedCompany,
    branchId: null,
    scopeLevel: 'company',
    roleCodes: roles.map((role) => role.roleCode),
    effectivePermissions: new Set(roles.flatMap((role) => role.permissions)),
    mfaLevel: 'aal2',
    correlationId: randomUUID(),
    locale: 'en',
    timezone: 'Asia/Kuala_Lumpur',
    userStatus: 'active',
    memberships: membership,
    verifiedJwt: {
      provider: 'supabase',
      authUserId: subject,
      email: undefined,
      emailVerified: false,
      sessionId: undefined,
      ...evidence,
      issuedAtEpochSec: 0,
      expiresAtEpochSec: 2_147_483_647,
      aal: 'aal2',
      amrMethods: ['totp'],
    },
  };
}

async function seedFinancials() {
  await scoped(runtime, async (c) => {
    await c.query(
      "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES ($1,$2,$3,'FY2024','Synthetic non-calendar year','2023-07-01','2024-06-30','open',now())",
      [fy, alpha.id, primary.id],
    );
    for (const [id, n, code, start, end] of [
      [feb, 8, 'FY2024-P08', '2024-02-01', '2024-02-29'],
      [mar, 9, 'FY2024-P09', '2024-03-01', '2024-03-31'],
    ] as const) {
      await c.query(
        "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,'open',now())",
        [id, alpha.id, primary.id, fy, n, code, start, end],
      );
    }
    await c.query(
      "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'mpers','MYR',6,30,'half_even','spot_daily','hybrid_by_product_line','approved','approved',$4,'2023-07-01',$5,now(),now())",
      [profile, alpha.id, primary.id, syntheticApproval, checker],
    );
    await c.query(
      "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at) VALUES ($1,$2,$3,$4,1,'approved','2023-07-01','mpers','MYR','MYR','half_even','spot_daily','hybrid_by_product_line',$5,$6,now(),$7,now())",
      [approvedVersion, alpha.id, primary.id, profile, maker, checker, syntheticApproval],
    );
    for (const code of ['MYR', 'USD', 'JPY']) {
      await c.query(
        'INSERT INTO config.company_currencies (id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES ($1,$2,$3,$4,$5,now())',
        [randomUUID(), alpha.id, primary.id, code, code === 'MYR'],
      );
    }
    await c.query(
      "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'USD','MYR','4.4250000000','2024-02-01','synthetic_manual','approved',true,$4,$5,now(),now())",
      [rate, alpha.id, primary.id, maker, checker],
    );
    await c.query(
      "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,created_by_user_id,updated_at) VALUES ($1,$2,$3,'USD','MYR','9.0000000000','2024-02-15','synthetic_draft',$4,now())",
      [randomUUID(), alpha.id, primary.id, maker],
    );
    await c.query(
      "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES ($1,$2,$3,'journal_entry','SYN-J','2023-07-01',now())",
      [numbering, alpha.id, primary.id],
    );
    await c.query(
      "INSERT INTO config.financial_dimensions(id,tenant_id,company_id,dimension_type,code,name,updated_at) VALUES ($1,$2,$3,'cost_centre','TEST-CC','Synthetic cost centre',now())",
      [dimension, alpha.id, primary.id],
    );
    for (const [key, id, classification, subcategory] of [
      ['cash', accounts.cash, 'asset', 'current_asset'],
      ['carrier', accounts.carrier, 'liability', 'current_liability'],
      ['commission', accounts.commission, 'income', 'operating_revenue'],
      ['receivable', accounts.receivable, 'asset', 'current_asset'],
      ['wallet', accounts.wallet, 'liability', 'current_liability'],
      ['deposit', accounts.deposit, 'asset', 'current_asset'],
      ['bsp', accounts.bsp, 'liability', 'current_liability'],
      ['rent', accounts.rent, 'expense', 'operating_expense'],
      ['alt', accounts.alt, 'asset', 'current_asset'],
      ['group', accounts.group, 'asset', 'current_asset'],
    ] as const) {
      await c.query(
        'INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,updated_at) VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,now())',
        [
          id,
          alpha.id,
          primary.id,
          'SYN-' + key,
          classification,
          subcategory,
          classification === 'liability' || classification === 'income' ? 'credit' : 'debit',
          key !== 'group',
          key in control,
        ],
      );
    }
    for (const [name, purpose] of Object.entries(control)) {
      const id = accounts[name as keyof typeof control];
      await c.query(
        'INSERT INTO accounting.control_account_mappings(id,tenant_id,company_id,purpose,account_id,updated_at) VALUES ($1,$2,$3,$4,$5,now())',
        [randomUUID(), alpha.id, primary.id, purpose, id],
      );
    }
    await c.query(
      "INSERT INTO accounting.posting_account_mappings(id,tenant_id,company_id,event_code,mapping_role,account_id,updated_at) VALUES ($1,$2,$3,'walk_in_cash_sale','cash_debit',$4,now())",
      [postingMapping, alpha.id, primary.id, accounts.cash],
    );
  });
  await scoped(
    runtime,
    (c) =>
      c.query(
        "INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,updated_at) VALUES ($1,$2,$3,'SYN-SGD','Isolated account','asset','current_asset','debit',now())",
        [accounts.isolated, alpha.id, second.id],
      ),
    second.id,
  );
}

function account(
  direction: Line['direction'],
  classification: Line['classification'],
  accountId: string,
  amount: string,
  currency = 'MYR',
): Line {
  return { direction, classification, currency, amount, target: { kind: 'account', accountId } };
}
function controlled(
  direction: Line['direction'],
  classification: Line['classification'],
  target: keyof typeof control,
  amount: string,
): Line {
  return {
    direction,
    classification,
    currency: 'MYR',
    amount,
    target: { kind: 'control', purpose: control[target] },
    subledger: { type: 'synthetic_party', id: 'isolated-fixture' },
  };
}
const rent = (amount = '3500'): [Line, Line] => [
  account('debit', 'expense', accounts.rent, amount),
  account('credit', 'asset', accounts.cash, amount),
];
function command(lines: Line[] = rent(), changes: Partial<Command> = {}): Command {
  const sourceEventId = randomUUID();
  return {
    kind: 'post',
    approvalId: randomUUID(),
    sourceModule: 'synthetic_phase05',
    sourceDocumentType: 'isolated_fixture',
    sourceDocumentId: 'phase05-test',
    sourceEventId,
    sourceEventVersion: 1,
    idempotencyKey: 'phase05-' + sourceEventId,
    businessDate: '2024-02-28',
    accountingDate: '2024-02-29',
    description: 'Disposable Phase 05 accounting fixture',
    lines,
    ...changes,
  };
}
async function previewEffect(c: PoolClient, input: PostingCommandInput): Promise<string> {
  const payload = JSON.stringify(postingCommandSchema.parse(input));
  await c.query('SAVEPOINT synthetic_effect');
  try {
    await c.query(
      'INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,evidence_ref,request_hash,approved_at) VALUES ($1,platform.current_tenant_id(),platform.current_company_id(),$2,$3,$4,accounting.journal_request_hash($5::jsonb),now())',
      [input.approvalId, maker, checker, syntheticApproval, payload],
    );
    const result = await c.query<{ receipt: { journalId: string } }>(
      'SELECT accounting.post_journal($1,$2,$3::jsonb) AS receipt',
      [subject, randomUUID(), payload],
    );
    const journalId = result.rows[0]?.receipt.journalId;
    if (!journalId) throw new Error('Could not stage the disposable approval effect');
    const effect = await c.query<{ digest: string }>(
      'SELECT accounting.journal_effect_hash(platform.current_tenant_id(),platform.current_company_id(),$1) AS digest',
      [journalId],
    );
    const digest = effect.rows[0]?.digest;
    if (!digest) throw new Error('Could not capture the disposable approval effect');
    return digest;
  } catch (error) {
    // Existing negative cases intentionally submit commands that fail before a journal
    // exists. Give them a nonmatching receipt so they still exercise the earlier control.
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ['23514', '23505', '42501'].includes(String(error.code))
    )
      return '0'.repeat(64);
    throw error;
  } finally {
    await c.query('ROLLBACK TO SAVEPOINT synthetic_effect');
    await c.query('RELEASE SAVEPOINT synthetic_effect');
  }
}

async function authorize<T extends PostingCommandInput>(
  input: T,
  companyId: string = primary.id,
  expiresAt: Date | null = null,
): Promise<T> {
  const payload = JSON.stringify(postingCommandSchema.parse(input));
  await scoped(
    owner,
    async (c) => {
      const effect = await previewEffect(c, input);
      await c.query(
        `INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,evidence_ref,
        request_hash,effect_hash,approved_at,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,accounting.journal_request_hash($7::jsonb),$8,now()-interval '1 hour',$9)`,
        [
          input.approvalId,
          alpha.id,
          companyId,
          maker,
          checker,
          syntheticApproval,
          payload,
          effect,
          expiresAt,
        ],
      );
    },
    companyId,
  );
  return input;
}

describe('Phase 05 restricted PostgreSQL journal gateway', { concurrent: false }, () => {
  beforeAll(async () => {
    container = await startDisposablePostgres('travel_erp_phase05_disposable');
    const url = container.getConnectionUri();
    admin = testPool(url, 'phase05-admin');
    await admin.query(readFileSync(roleSql, 'utf8'));
    await admin.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    const ownerUrl = roleUrl(url, 'erp_migrator', 'local_dev_migrator_only');
    migratorUrl = ownerUrl;
    const runtimeUrl = roleUrl(url, 'erp_app_runtime', 'local_dev_runtime_only');
    owner = testPool(ownerUrl, 'phase05-migrator');
    runtime = testPool(runtimeUrl, 'phase05-runtime-test');
    await rehearsePhase05Upgrade(dbDir, ownerUrl, admin, owner, runtime, async () => {
      await seedDevelopmentDatabase(ownerUrl, 'test');
      await bootstrapDevelopmentIam(ownerUrl, 'test');
      await bindUser(maker, subject, 'finance_controller', primary.id);
      await bindUser(maker, subject, 'finance_controller', second.id);
      await bindUser(checker, approverSubject, 'approving_officer', primary.id);
      await seedFinancials();
      await scoped(runtime, async (c) => {
        await c.query(
          "INSERT INTO audit.security_events(id,tenant_id,company_id,actor_user_id,target_type,action,outcome,correlation_id) VALUES($1,$2,$3,$4,'company','synthetic-upgrade-review','success',$5)",
          [randomUUID(), alpha.id, primary.id, maker, randomUUID()],
        );
        await c.query(
          "INSERT INTO audit.financial_configuration_events(id,tenant_id,company_id,actor_user_id,entity_type,entity_id,action,new_values,correlation_id) VALUES($1,$2,$3,$4,'financial-profile',$5,'synthetic-upgrade-review',jsonb_build_object('fixture',true),$6)",
          [randomUUID(), alpha.id, primary.id, maker, profile, randomUUID()],
        );
      });
    });
    localKey = await generateKeyPair('ES256');
    const publicKey = {
      ...(await exportJWK(localKey.publicKey)),
      kid: 'phase06-local',
      alg: 'ES256',
      use: 'sig',
    };
    jwksServer = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ keys: [publicKey] }));
    });
    await new Promise<void>((done) => jwksServer?.listen(0, '127.0.0.1', done));
    const jwksPort = (jwksServer.address() as AddressInfo).port;
    app = await createApiApplication({
      envOverrides: {
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        OTEL_SERVICE_NAME: benchmarkApplicationName,
        DATABASE_POOL_MAX: '10',
        RATE_LIMIT_MAX: '1000',
        SWAGGER_ENABLED: 'false',
        DATABASE_URL: runtimeUrl,
        SUPABASE_URL: 'https://phase05-test.invalid',
        SUPABASE_AUTH_ISSUER: evidence.issuer,
        SUPABASE_AUTH_AUDIENCE: evidence.audience,
        SUPABASE_AUTH_JWKS_URL: 'http://127.0.0.1:' + String(jwksPort) + '/jwks',
        MFA_ENFORCEMENT_MODE: 'enforced',
        INVITATION_DELIVERY_MODE: 'local_capture',
      },
    });
    await app.init();
    service = app.get(JournalPostingService);
    actualContext = await context();
    // This provisioning hook runs six bounded Prisma processes and fingerprints each staged database.
    // The journal tests and individual migration processes retain their original deadlines.
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    if (jwksServer) {
      const server = jwksServer;
      await new Promise<void>((done) => {
        server.close(() => {
          done();
        });
      });
    }
    await Promise.all(pools.map((pool) => pool.end()));
    await container?.stop();
  });

  it('replays the exact twelve migrations with scoped tables and protected function ACLs', async () => {
    const rows = (
      await owner.query<{ migration_name: string; checksum: string; applied: boolean }>(
        'SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied FROM public._prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name',
      )
    ).rows;
    const dirs = readdirSync(resolve(dbDir, 'prisma/migrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .filter((name) => name <= '20261129050200_phase05a_bind_approved_effect_and_evidence');
    expect(rows).toHaveLength(12);
    expect(rows).toEqual(
      dirs.map((migration_name) => ({
        migration_name,
        checksum: createHash('sha256')
          .update(
            readFileSync(resolve(dbDir, 'prisma/migrations', migration_name, 'migration.sql')),
          )
          .digest('hex'),
        applied: true,
      })),
    );
    const catalog = await owner.query(
      "SELECT relname, relrowsecurity, relforcerowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relname=ANY($1) AND relkind='r'",
      [
        [
          'posting_authorizations',
          'journal_entries',
          'journal_lines',
          'document_number_counters',
          'financial_posting_events',
          'outbox_events',
        ],
      ],
    );
    expect(catalog.rows).toHaveLength(6);
    expect(
      catalog.rows.every(
        (row) => row.relrowsecurity && row.relforcerowsecurity && row.owner === 'erp_migrator',
      ),
    ).toBe(true);
    expect(
      (
        await owner.query(
          "SELECT has_function_privilege('anon','accounting.post_journal(text,text,jsonb)','EXECUTE') AS anon, has_function_privilege('authenticated','accounting.post_journal(text,text,jsonb)','EXECUTE') AS authenticated, has_function_privilege('erp_app_runtime','accounting.post_journal(text,text,jsonb)','EXECUTE') AS runtime",
        )
      ).rows,
    ).toEqual([{ anon: false, authenticated: false, runtime: true }]);
  });

  it('rolls back every first-posting effect after an outbox fault, then safely posts after the known abort', async () => {
    const input = await authorize(command());
    const counters = () =>
      scoped(owner, async (c) => {
        await c.query("SELECT set_config('app.journal_gateway','on',true)");
        return c.query(
          `SELECT (SELECT count(*)::int FROM accounting.journal_entries) AS entries,
        (SELECT count(*)::int FROM accounting.journal_lines) AS lines,
        (SELECT count(*)::int FROM accounting.document_number_counters) AS counters,
        (SELECT count(*)::int FROM audit.financial_posting_events) AS audit,
        (SELECT count(*)::int FROM integration.outbox_events) AS outbox,
        (SELECT count(*)::int FROM accounting.accounts WHERE has_posted_activity) AS accounts,
        (SELECT count(*)::int FROM config.company_financial_profiles WHERE first_posting_locked_at IS NOT NULL) AS profiles`,
        );
      });
    await admin.query(`CREATE FUNCTION integration.test_disposable_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic outbox fault'; END $$;
      CREATE TRIGGER test_disposable_fail_outbox BEFORE INSERT ON integration.outbox_events
      FOR EACH ROW EXECUTE FUNCTION integration.test_disposable_fail_outbox();`);
    try {
      await expect(service.execute(actualContext, input)).rejects.toThrow(
        'persistence operation failed',
      );
      expect((await counters()).rows).toEqual([
        { entries: 0, lines: 0, counters: 0, audit: 0, outbox: 0, accounts: 0, profiles: 0 },
      ]);
      expect(await service.reconcile(actualContext, input)).toBeNull();
    } finally {
      await admin.query(
        'DROP TRIGGER test_disposable_fail_outbox ON integration.outbox_events; DROP FUNCTION integration.test_disposable_fail_outbox()',
      );
    }
    const result = await service.execute(actualContext, input);
    expect(result.journalNumber).toBe('SYN-J-FY2024-000001');
    expect((await counters()).rows).toEqual([
      { entries: 1, lines: 2, counters: 1, audit: 1, outbox: 1, accounts: 2, profiles: 1 },
    ]);
  });

  const scenarios = [
    [
      'A agency cash ticket sale',
      [
        {
          ...account('debit', 'asset', accounts.cash, '1000'),
          target: { kind: 'posting', eventCode: 'walk_in_cash_sale', mappingRole: 'cash_debit' },
        },
        controlled('credit', 'liability', 'carrier', '900'),
        account('credit', 'income', accounts.commission, '100'),
      ],
      '1000.0000',
    ],
    [
      'B agency B2B credit sale',
      [
        controlled('debit', 'asset', 'receivable', '1000'),
        controlled('credit', 'liability', 'carrier', '900'),
        account('credit', 'income', accounts.commission, '100'),
      ],
      '1000.0000',
    ],
    [
      'C wallet top-up',
      [
        account('debit', 'asset', accounts.cash, '5000'),
        controlled('credit', 'liability', 'wallet', '5000'),
      ],
      '5000.0000',
    ],
    [
      'D airline deposit',
      [
        controlled('debit', 'asset', 'deposit', '10000'),
        account('credit', 'asset', accounts.cash, '10000'),
      ],
      '10000.0000',
    ],
    [
      'E BSP remittance',
      [
        controlled('debit', 'liability', 'bsp', '25000'),
        account('credit', 'asset', accounts.cash, '25000'),
      ],
      '25000.0000',
    ],
    ['F office rental expense', rent(), '3500.0000'],
    [
      'G historical FX half-even tie',
      [
        account('debit', 'expense', accounts.rent, '1', 'USD'),
        account('credit', 'asset', accounts.cash, '4.42'),
      ],
      '4.4200',
    ],
  ] satisfies readonly [string, Line[], string][];

  it.each(scenarios)('posts synthetic scenario %s exactly', async (_name, lines, total) => {
    const input = await authorize(command(lines));
    const start = performance.now();
    const result = await service.execute(actualContext, input);
    const elapsedMs = performance.now() - start;
    expect(result.replayed).toBe(false);
    expect(result.journalId[14]).toBe('7');
    const metadata = await scoped(owner, (c) =>
      c.query(
        `SELECT j.policy_version_id, j.period_id, j.financial_year_id, sum(l.base_debit)::text debit, sum(l.base_credit)::text credit,
        max(l.exchange_rate_id::text) AS rate_id, count(*) FILTER (WHERE l.posting_mapping_version=1)::int mapped,
        (SELECT count(*)::int FROM integration.outbox_events e WHERE e.journal_id=j.id AND e.event_type='accounting.journal.posted.v1'
          AND e.payload_hash=encode(sha256(convert_to(e.payload::text,'UTF8')),'hex')) AS outbox
        FROM accounting.journal_entries j JOIN accounting.journal_lines l ON l.journal_id=j.id
        WHERE j.id=$1 GROUP BY j.id`,
        [result.journalId],
      ),
    );
    expect(metadata.rows).toEqual([
      {
        policy_version_id: approvedVersion,
        period_id: feb,
        financial_year_id: fy,
        debit: total,
        credit: total,
        rate_id: total === '4.4200' ? rate : null,
        mapped: lines.some((line) => line.target.kind === 'posting') ? 1 : 0,
        outbox: 1,
      },
    ]);
    process.stdout.write('phase05-local-posting-ms ' + elapsedMs.toFixed(2) + '\n');
  });

  it('rejects insufficient permission, MFA, missing approval, a modified approved payload and the absence of an HTTP route', async () => {
    const input = command();
    await expect(
      service.execute({ ...actualContext, mfaLevel: 'aal1' }, input),
    ).rejects.toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
    await expect(
      service.execute({ ...actualContext, effectivePermissions: new Set() }, input),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
    await expect(
      service.execute({ ...actualContext, branchId: branch, scopeLevel: 'branch' }, input),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
    await expect(service.execute(actualContext, input)).rejects.toMatchObject({
      code: 'POSTING_APPROVAL_REQUIRED',
    });
    await authorize(input);
    await expect(
      service.execute(actualContext, { ...input, description: 'Changed after approval' }),
    ).rejects.toMatchObject({ code: 'POSTING_APPROVAL_REQUIRED' });
    await expect(
      service.execute({ ...actualContext, externalSubject: approverSubject }, input),
    ).rejects.toMatchObject({ code: 'POSTING_PERMISSION_REQUIRED' });
    await expect(
      service.execute({ ...actualContext, tenantId: SYNTHETIC_DEV_TENANTS.BETA.id }, input),
    ).rejects.toMatchObject({ code: 'POSTING_PERMISSION_REQUIRED' });
    const res = await app?.inject({
      method: 'POST',
      url: '/api/v1/accounting/journals',
      payload: input,
    });
    expect(res?.statusCode).toBe(404);
  });

  it('rejects unbalanced, invalid minor unit, missing mapping, control-account bypass, foreign account and invalid dimension commands', async () => {
    const [debit, credit] = rent();
    const cases = [
      [command([debit, { ...credit, amount: '3500.01' }]), 'JOURNAL_UNBALANCED'],
      [command(rent('0.0001')), 'INVALID_TRANSACTION_CURRENCY_PRECISION'],
      [
        command([
          {
            ...debit,
            target: { kind: 'posting', eventCode: 'office_rent', mappingRole: 'missing' },
          },
          credit,
        ]),
        'MISSING_POSTING_MAPPING',
      ],
      [
        command([
          { ...debit, target: { kind: 'control', purpose: 'opening_balance_clearing' } },
          credit,
        ]),
        'MISSING_CONTROL_MAPPING',
      ],
      [
        command([debit, account('credit', 'liability', accounts.carrier, '3500')]),
        'CONTROL_ACCOUNT_ORIGIN_REQUIRED',
      ],
      [command([debit, account('credit', 'asset', accounts.group, '3500')]), 'ACCOUNT_INELIGIBLE'],
      [
        command([debit, account('credit', 'asset', accounts.isolated, '3500')]),
        'ACCOUNT_INELIGIBLE',
      ],
      [command([{ ...debit, costCentreId: randomUUID() }, credit]), 'INVALID_JOURNAL_DIMENSION'],
      [command([{ ...debit, currency: 'JPY', amount: '3500' }, credit]), 'EXCHANGE_RATE_NOT_FOUND'],
      [command(rent(), { accountingDate: '2024-04-01' }), 'POSTING_PERIOD_NOT_OPEN'],
      [command(rent(), { accountingDate: '2025-04-01' }), 'POSTING_YEAR_NOT_OPEN'],
    ] satisfies [Command, string][];
    for (const [input, code] of cases) {
      await authorize(input);
      await expect(service.execute(actualContext, input)).rejects.toMatchObject({ code });
      expect(await service.reconcile(actualContext, input)).toBeNull();
    }
  });

  it('returns the committed receipt after a lost response or changed period, and rejects conflicting identifiers', async () => {
    const input = await authorize(command());
    const first = await service.execute(actualContext, input); // Treat this receipt as lost to the caller.
    await scoped(runtime, (c) =>
      c.query(
        "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=$2 WHERE id=$1",
        [feb, checker],
      ),
    );
    try {
      const equivalent = {
        ...input,
        lines: input.lines.map((line) => ({ ...line, amount: line.amount + '.00' })),
      };
      const replay = await service.execute(
        { ...actualContext, correlationId: randomUUID() },
        equivalent,
      );
      expect(replay).toMatchObject({
        journalId: first.journalId,
        journalNumber: first.journalNumber,
        replayed: true,
      });
      expect(await service.reconcile(actualContext, input)).toMatchObject({
        journalId: first.journalId,
        replayed: true,
      });
      await expect(
        service.execute(actualContext, { ...input, description: 'Different financial intent' }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH' });
      await expect(
        service.execute(actualContext, { ...input, idempotencyKey: randomUUID() }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_FINANCIAL_EVENT' });
      await expect(
        service.execute(actualContext, await authorize(command())),
      ).rejects.toMatchObject({ code: 'POSTING_PERIOD_NOT_OPEN' });
    } finally {
      await scoped(runtime, (c) =>
        c.query(
          "UPDATE accounting.accounting_periods SET status='open',locked_at=NULL,locked_by_user_id=NULL WHERE id=$1",
          [feb],
        ),
      );
    }
  });

  it('reconciles a simulated commit-response disconnect from the committed journal without repeating the write', async () => {
    const input = await authorize(command());
    const repository = Reflect.get(service, 'repository') as { db: DatabaseLifecycleService };
    const database = repository.db;
    const run = database.runInTenantTransaction.bind(database);
    const interrupt = vi
      .spyOn(database, 'runInTenantTransaction')
      .mockImplementationOnce(async (scope, callback, options) => {
        await run(scope, callback, options);
        throw Object.assign(new Error('Synthetic post-commit response disconnect'), {
          code: 'ECONNRESET',
        });
      });
    try {
      const receipt = await service.execute(actualContext, input);
      expect(receipt.replayed).toBe(true);
      expect(interrupt).toHaveBeenCalledTimes(2);
      const result = await scoped(runtime, (client) =>
        client.query(
          'SELECT count(*)::int AS n FROM accounting.journal_entries WHERE id=$1 AND source_event_id=$2',
          [receipt.journalId, input.sourceEventId],
        ),
      );
      expect(result.rows).toEqual([{ n: 1 }]);
    } finally {
      interrupt.mockRestore();
    }
  });

  it('rejects receipt expiry and cross-company reuse, then checks current data-side access on historical replay', async () => {
    const expired = await authorize(command(), primary.id, new Date(Date.now() - 60_000));
    await expect(service.execute(actualContext, expired)).rejects.toMatchObject({
      code: 'POSTING_APPROVAL_REQUIRED',
    });
    const input = await authorize(command(), primary.id, new Date(Date.now() + 3000));
    const committed = await service.execute(actualContext, input);
    const otherContext = await context(second.id);
    await expect(service.execute(otherContext, input)).rejects.toMatchObject({
      code: 'POSTING_APPROVAL_REQUIRED',
    });
    await expect
      .poll(
        async () =>
          (
            await admin.query<{ expired: boolean }>(
              'SELECT expires_at<=clock_timestamp() AS expired FROM accounting.posting_authorizations WHERE id=$1',
              [input.approvalId],
            )
          ).rows[0]?.expired,
        { timeout: 5000, interval: 150 },
      )
      .toBe(true);
    expect(await service.reconcile(actualContext, input)).toMatchObject({
      journalId: committed.journalId,
    });
    await admin.query(
      "UPDATE platform.company_memberships SET status='suspended' WHERE user_id=$1 AND company_id=$2",
      [maker, primary.id],
    );
    try {
      await expect(service.reconcile(actualContext, input)).rejects.toMatchObject({
        code: 'POSTING_PERMISSION_REQUIRED',
      });
      await expect(service.execute(actualContext, input)).rejects.toMatchObject({
        code: 'POSTING_PERMISSION_REQUIRED',
      });
    } finally {
      await admin.query(
        "UPDATE platform.company_memberships SET status='active' WHERE user_id=$1 AND company_id=$2",
        [maker, primary.id],
      );
    }
  });

  it('keeps an unbound receipt closed and rejects incorrect financial audit or outbox evidence', async () => {
    const unbound = command();
    await scoped(owner, (c) =>
      c.query(
        `INSERT INTO accounting.posting_authorizations
        (id,tenant_id,company_id,prepared_by_id,approved_by_id,evidence_ref,request_hash,approved_at)
        VALUES($1,$2,$3,$4,$5,$6,accounting.journal_request_hash($7::jsonb),now())`,
        [
          unbound.approvalId,
          alpha.id,
          primary.id,
          maker,
          checker,
          syntheticApproval,
          JSON.stringify(postingCommandSchema.parse(unbound)),
        ],
      ),
    );
    await expect(service.execute(actualContext, unbound)).rejects.toMatchObject({
      code: 'POSTING_APPROVAL_EFFECT_MISMATCH',
    });
    const input = await authorize(command());
    await admin.query(`CREATE FUNCTION public.disposable_p05a_wrong_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_SCHEMA='audit' THEN NEW.correlation_id := 'wrong request';
        ELSE
          NEW.payload := jsonb_build_object('journalId',gen_random_uuid());
          NEW.payload_hash := encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
        END IF;
        RETURN NEW;
      END $$`);
    try {
      for (const table of ['audit.financial_posting_events', 'integration.outbox_events']) {
        await admin.query(
          'CREATE TRIGGER disposable_p05a_wrong_evidence BEFORE INSERT ON ' +
            table +
            ' FOR EACH ROW EXECUTE FUNCTION public.disposable_p05a_wrong_evidence()',
        );
        try {
          await expect(service.execute(actualContext, input)).rejects.toMatchObject({
            code: 'JOURNAL_EVIDENCE_MISMATCH',
          });
          expect(await service.reconcile(actualContext, input)).toBeNull();
        } finally {
          await admin.query('DROP TRIGGER disposable_p05a_wrong_evidence ON ' + table);
        }
      }
    } finally {
      await admin.query('DROP FUNCTION public.disposable_p05a_wrong_evidence()');
    }
    expect(await service.execute(actualContext, input)).toMatchObject({ replayed: false });
  });

  it('preserves uncertainty without another write until the locked reconciliation proves absence', async () => {
    const input = await authorize(command());
    const repository = Reflect.get(service, 'repository') as { db: DatabaseLifecycleService };
    const database = repository.db;
    const run = database.runInTenantTransaction.bind(database);
    const interrupt = vi
      .spyOn(database, 'runInTenantTransaction')
      .mockImplementationOnce(async (scope, callback, options) =>
        run(
          scope,
          async (tx) => {
            await callback(tx);
            throw Object.assign(new Error('Synthetic rollback with lost response'), {
              code: 'ECONNRESET',
            });
          },
          options,
        ),
      );
    try {
      await expect(service.execute(actualContext, input)).rejects.toMatchObject({
        name: 'PostingOutcomeUnknownError',
      });
      expect(interrupt).toHaveBeenCalledTimes(2);
    } finally {
      interrupt.mockRestore();
    }
    expect(await service.reconcile(actualContext, input)).toBeNull();
    expect(await service.execute(actualContext, input)).toMatchObject({ replayed: false });
  });
  it('serialises concurrent duplicates and allocates unique consecutive journal numbers for distinct events', async () => {
    const input = await authorize(command());
    const [a, b] = await Promise.all([
      service.execute(actualContext, input),
      service.execute(actualContext, input),
    ]);
    expect(a.journalId).toBe(b.journalId);
    expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);
    const commands = await Promise.all([
      authorize(command()),
      authorize(command()),
      authorize(command()),
    ]);
    const results = await Promise.all(commands.map((item) => service.execute(actualContext, item)));
    const suffixes = results
      .map((result) => BigInt(result.journalNumber.split('-').at(-1) ?? '-1'))
      .sort((x, y) => (x < y ? -1 : 1));
    const first = BigInt(a.journalNumber.split('-').at(-1) ?? '-1');
    expect(suffixes).toEqual([first + 1n, first + 2n, first + 3n]);
  });

  it('protects recorded evidence through runtime ACLs, RLS, immutable triggers and the deferred aggregate constraint', async () => {
    const input = await authorize(command([{ ...rent()[0], costCentreId: dimension }, rent()[1]]));
    const posted = await service.execute(actualContext, input);
    expect((await runtime.query('SELECT id FROM accounting.journal_entries')).rows).toHaveLength(0);
    expect(
      (
        await scoped(
          runtime,
          (c) =>
            c.query('SELECT id FROM accounting.journal_entries WHERE id=$1', [posted.journalId]),
          second.id,
        )
      ).rows,
    ).toHaveLength(0);
    await withTenantTransaction(
      runtime,
      {
        tenantId: alpha.id,
        companyId: primary.id,
        branchId: branch,
        scopeLevel: 'branch',
        actorId: maker,
      },
      async (c) => {
        expect((await c.query('SELECT id FROM accounting.journal_lines')).rows).toHaveLength(0);
      },
    );
    for (const query of [
      'INSERT INTO accounting.journal_entries (id) VALUES (gen_random_uuid())',
      'INSERT INTO accounting.journal_lines (id) VALUES (gen_random_uuid())',
      'UPDATE accounting.journal_entries SET description=description',
      'DELETE FROM accounting.journal_lines',
      'TRUNCATE accounting.journal_lines',
      'INSERT INTO accounting.posting_authorizations (id) VALUES (gen_random_uuid())',
      'UPDATE audit.financial_posting_events SET reason=NULL',
      'SELECT * FROM integration.outbox_events',
      'SELECT accounting.journal_request_hash(null)',
      'SELECT accounting.journal_effect_hash(null,null,null)',
    ]) {
      await expect(scoped(runtime, (c) => c.query(query))).rejects.toMatchObject({ code: '42501' });
    }
    for (const sql of [
      'UPDATE accounting.journal_entries SET description=description WHERE id=$1',
      'UPDATE accounting.journal_lines SET description=description WHERE journal_id=$1',
      'DELETE FROM audit.financial_posting_events WHERE journal_id=$1',
    ]) {
      await expect(scoped(owner, (c) => c.query(sql, [posted.journalId]))).rejects.toMatchObject({
        code: '23514',
        message: 'POSTING_HISTORY_IMMUTABLE',
      });
    }
    await expect(
      scoped(owner, (c) => c.query('TRUNCATE accounting.journal_lines')),
    ).rejects.toMatchObject({ code: '23514', message: 'POSTING_HISTORY_IMMUTABLE' });
    await expect(
      scoped(owner, (c) =>
        c.query(
          `INSERT INTO accounting.journal_lines SELECT (jsonb_populate_record(NULL::accounting.journal_lines,
        to_jsonb(l)||jsonb_build_object('id',gen_random_uuid(),'line_number',3))).*
        FROM accounting.journal_lines l WHERE journal_id=$1 AND line_number=1`,
          [posted.journalId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', message: 'POSTING_HISTORY_IMMUTABLE' });
    await expect(
      scoped(runtime, (c) =>
        c.query('UPDATE accounting.accounts SET has_posted_activity=false WHERE id=$1', [
          accounts.cash,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514', message: 'POSTING_FLAG_PROTECTED' });

    for (const [caseName, count, offset, message] of [
      ['empty', 0, false, 'JOURNAL_UNBALANCED'],
      ['partial', 1, false, 'JOURNAL_UNBALANCED'],
      ['unbalanced', 2, true, 'JOURNAL_UNBALANCED'],
      ['without evidence', 2, false, 'JOURNAL_INCOMPLETE'],
    ] as const) {
      const newInput = await authorize(command());
      const id = randomUUID();
      await expect(
        scoped(owner, async (c) => {
          await c.query(
            `INSERT INTO accounting.journal_entries SELECT (jsonb_populate_record(NULL::accounting.journal_entries,
          to_jsonb(j)||jsonb_build_object('id',$1::uuid,'authorization_id',$2::uuid,
          'journal_number',$3::text,'source_event_id',$4::text,'idempotency_key',$4::text))).*
          FROM accounting.journal_entries j WHERE id=$5`,
            [id, newInput.approvalId, caseName, newInput.sourceEventId, posted.journalId],
          );
          if (count > 0)
            await c.query(
              `INSERT INTO accounting.journal_lines SELECT (jsonb_populate_record(NULL::accounting.journal_lines,
          to_jsonb(l)||jsonb_build_object('id',gen_random_uuid(),'journal_id',$1::uuid,'base_credit',
            base_credit + CASE WHEN $4::boolean AND line_number=2 THEN 0.01 ELSE 0 END))).*
          FROM accounting.journal_lines l WHERE journal_id=$2 AND line_number<=$3`,
              [id, posted.journalId, count, offset],
            );
          await c.query('SET CONSTRAINTS ALL IMMEDIATE');
        }),
      ).rejects.toMatchObject({ code: '23514', message });
    }
  });

  it('posts a controlled reversal exactly once, retaining historical FX and line references', async () => {
    const lines = [
      { ...account('debit', 'expense', accounts.rent, '1', 'USD'), costCentreId: dimension },
      account('credit', 'asset', accounts.cash, '4.42'),
    ];
    const posted = await service.execute(actualContext, await authorize(command(lines)));
    const common = command();
    const reversal = {
      kind: 'reverse',
      approvalId: common.approvalId,
      sourceModule: common.sourceModule,
      sourceDocumentType: 'reversal_fixture',
      sourceDocumentId: posted.journalId,
      sourceEventId: common.sourceEventId,
      sourceEventVersion: 1,
      idempotencyKey: common.idempotencyKey,
      accountingDate: '2024-03-01',
      businessDate: '2024-03-01',
      description: 'Reverse synthetic foreign supplier payment',
      reversesId: posted.journalId,
      reason: 'Synthetic full reversal approved by checker',
    } as const;
    const unavailable = await authorize({
      ...reversal,
      approvalId: randomUUID(),
      accountingDate: '2024-04-01',
    });
    await expect(service.execute(actualContext, unavailable)).rejects.toMatchObject({
      code: 'POSTING_PERIOD_NOT_OPEN',
    });
    const a = await authorize(reversal);
    const b = await authorize({
      ...reversal,
      approvalId: randomUUID(),
      sourceEventId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    const parallel = await Promise.allSettled([
      service.execute(actualContext, a),
      service.execute(actualContext, b),
    ]);
    const winner = parallel.find((item) => item.status === 'fulfilled');
    const loser = parallel.find((item) => item.status === 'rejected');
    expect(
      winner?.value.lines.map((line) => [line.appliedRate, line.baseDebit, line.baseCredit]),
    ).toEqual(posted.lines.map((line) => [line.appliedRate, line.baseCredit, line.baseDebit]));
    expect(loser?.reason).toMatchObject({ code: 'JOURNAL_ALREADY_REVERSED' });
    const matches = await scoped(owner, (c) =>
      c.query(
        `SELECT count(*)::int n,
       bool_and((a.account_id,a.exchange_rate_id,a.cost_centre_id,a.transaction_amount)
        IS NOT DISTINCT FROM (b.account_id,b.exchange_rate_id,b.cost_centre_id,b.transaction_amount)) AS preserves
       FROM accounting.journal_lines a JOIN accounting.journal_lines b ON a.original_line_id=b.id
       WHERE a.journal_id=$1 AND b.journal_id=$2`,
        [winner?.value.journalId, posted.journalId],
      ),
    );
    expect(matches.rows).toEqual([{ n: 2, preserves: true }]);
  });

  async function holdCompanyMutation<T>(
    mutate: (client: PoolClient) => Promise<unknown>,
    start: () => Promise<T>,
    beforeRelease?: () => Promise<void>,
  ) {
    const holder = await runtime.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT set_config('app.current_tenant_id',$1,true),
        set_config('app.current_company_id',$2,true),set_config('app.current_scope_level','company',true),
        set_config('app.current_actor_id',$3,true)`,
        [alpha.id, primary.id, maker],
      );
      const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid;
      await mutate(holder);
      const pending = start().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      try {
        await expect
          .poll(
            async () =>
              (
                await admin.query<{ total: number }>(
                  'SELECT count(*)::int total FROM pg_stat_activity a WHERE $1 = ANY(pg_blocking_pids(a.pid))',
                  [pid],
                )
              ).rows[0]?.total,
            { timeout: 2500, interval: 30 },
          )
          .toBeGreaterThan(0);
        if (beforeRelease) await beforeRelease();
        await holder.query('COMMIT');
      } catch (error) {
        await holder.query('ROLLBACK');
        await pending;
        throw error;
      }
      return await pending;
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  }

  it('waits for period locking and reopening, and does not block unrelated companies', async () => {
    const input = await authorize(command());
    const secondContext = await context(second.id);
    const secondInput = await authorize(command(), second.id);
    const update = (status: 'hard_locked' | 'open') => (c: PoolClient) =>
      c.query(
        `UPDATE accounting.accounting_periods SET status=$2::accounting.accounting_period_status,
        locked_at=CASE WHEN $2='hard_locked' THEN now() END,
        locked_by_user_id=CASE WHEN $2='hard_locked' THEN $3::uuid END WHERE id=$1`,
        [feb, status, checker],
      );
    const blocked = await holdCompanyMutation(
      update('hard_locked'),
      () => service.execute(actualContext, input),
      async () => {
        await expect(service.execute(secondContext, secondInput)).rejects.toMatchObject({
          code: 'POSTING_PROFILE_NOT_APPROVED',
        });
        const edit = await scoped(
          runtime,
          (c) =>
            c.query("UPDATE accounting.accounts SET name='Still independent' WHERE id=$1", [
              accounts.isolated,
            ]),
          second.id,
        );
        expect(edit.rowCount).toBe(1);
      },
    );
    expect(blocked).toMatchObject({ error: { code: 'POSTING_PERIOD_NOT_OPEN' } });
    const reopened = await holdCompanyMutation(update('open'), () =>
      service.execute(actualContext, input),
    );
    expect(reopened).toMatchObject({ value: { replayed: false } });
  });

  it('revalidates account deactivation, eligibility changes and posting mapping replacements after a COA lock wait', async () => {
    const [debit, credit] = rent();
    const direct = { ...credit, target: { kind: 'account', accountId: accounts.alt } } as const;
    const input = await authorize(command([debit, direct]));
    try {
      const inactive = await holdCompanyMutation(
        (c) =>
          c.query("UPDATE accounting.accounts SET status='inactive' WHERE id=$1", [accounts.alt]),
        () => service.execute(actualContext, input),
      );
      expect(inactive).toMatchObject({ error: { code: 'ACCOUNT_INELIGIBLE' } });
    } finally {
      await scoped(runtime, (c) =>
        c.query("UPDATE accounting.accounts SET status='active' WHERE id=$1", [accounts.alt]),
      );
    }
    try {
      const group = await holdCompanyMutation(
        (c) =>
          c.query('UPDATE accounting.accounts SET is_posting_account=false WHERE id=$1', [
            accounts.alt,
          ]),
        () => service.execute(actualContext, input),
      );
      expect(group).toMatchObject({ error: { code: 'ACCOUNT_INELIGIBLE' } });
    } finally {
      await scoped(runtime, (c) =>
        c.query('UPDATE accounting.accounts SET is_posting_account=true WHERE id=$1', [
          accounts.alt,
        ]),
      );
    }
    const mapped = await authorize(
      command([
        debit,
        {
          ...credit,
          target: { kind: 'posting', eventCode: 'walk_in_cash_sale', mappingRole: 'cash_debit' },
        },
      ]),
    );
    const replaced = await holdCompanyMutation(
      (c) =>
        c.query(
          'UPDATE accounting.posting_account_mappings SET account_id=$2,version=version+1 WHERE id=$1',
          [postingMapping, accounts.alt],
        ),
      () => service.execute(actualContext, mapped),
    );
    expect(replaced).toMatchObject({ error: { code: 'POSTING_APPROVAL_EFFECT_MISMATCH' } });
    expect(await service.reconcile(actualContext, mapped)).toBeNull();
    const refreshed = await service.execute(
      actualContext,
      await authorize({ ...mapped, approvalId: randomUUID() }),
    );
    const result = await scoped(runtime, (c) =>
      c.query(
        'SELECT account_id,posting_mapping_version FROM accounting.journal_lines WHERE journal_id=$1 AND line_number=2',
        [refreshed.journalId],
      ),
    );
    expect(result.rows).toEqual([{ account_id: accounts.alt, posting_mapping_version: 2 }]);
  });

  it('pins the approval writer protocol and selects the policy committed at the effective date boundary', async () => {
    const nextPolicy = randomUUID();
    const input = await authorize(
      command(rent(), { businessDate: '2024-03-01', accountingDate: '2024-03-01' }),
    );
    const posted = await holdCompanyMutation(
      async (c) => {
        await c.query('SELECT id FROM config.company_financial_profiles WHERE id=$1 FOR UPDATE', [
          profile,
        ]);
        await c.query(
          "UPDATE config.accounting_policy_versions SET status='superseded',effective_to='2024-02-29' WHERE id=$1",
          [approvedVersion],
        );
        await c.query(
          `INSERT INTO config.accounting_policy_versions (
        id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,
        base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,
        created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at
      ) VALUES ($1,$2,$3,$4,2,'approved','2024-03-01','mpers','MYR','MYR','half_up','spot_daily',
        'hybrid_by_product_line',$5,$6,now(),$7,now())`,
          [nextPolicy, alpha.id, primary.id, profile, maker, checker, syntheticApproval],
        );
        await c.query(
          'UPDATE config.company_financial_profiles SET current_policy_version=2 WHERE id=$1',
          [profile],
        );
      },
      () => service.execute(actualContext, input),
    );
    expect(posted).toMatchObject({ error: { code: 'POSTING_APPROVAL_EFFECT_MISMATCH' } });
    expect(await service.reconcile(actualContext, input)).toBeNull();
    const refreshed = await service.execute(
      actualContext,
      await authorize({ ...input, approvalId: randomUUID() }),
    );
    const result = await scoped(runtime, (c) =>
      c.query(
        'SELECT policy_version_id,rounding_mode FROM accounting.journal_entries WHERE id=$1',
        [refreshed.journalId],
      ),
    );
    expect(result.rows).toEqual([{ policy_version_id: nextPolicy, rounding_mode: 'half_up' }]);
    const historical = await service.execute(actualContext, await authorize(command()));
    expect(historical.roundingMode).toBe('half_even');
  });

  it('aborts bounded lock timeouts without financial effects', async () => {
    const input = await authorize(command());
    const holder = await runtime.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('accounting_calendar:'||$1||':'||$2,0))",
        [alpha.id, primary.id],
      );
      await expect(service.execute(actualContext, input)).rejects.toMatchObject({
        code: 'POSTING_TRANSACTION_ABORTED',
      });
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await service.reconcile(actualContext, input)).toBeNull();
    expect(await service.execute(actualContext, input)).toMatchObject({ replayed: false });
  });

  it('allocates a branch numbering namespace and rejects sequence exhaustion', async () => {
    await scoped(runtime, (c) =>
      c.query(
        `INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,branch_id,document_type,prefix,
       sequence_length,starting_value,include_branch_code,reset_frequency,effective_from,updated_at)
       VALUES ($1,$2,$3,$4,'journal_entry','SYN-B',4,9999,true,'monthly','2023-07-01',now())`,
        [randomUUID(), alpha.id, primary.id, branch],
      ),
    );
    const first = await service.execute(
      actualContext,
      await authorize(command(rent(), { branchId: branch })),
    );
    expect(first.journalNumber).toMatch(/^SYN-B-.+-FY2024-2024-02-9999$/);
    const conflict = await authorize(command(rent(), { branchId: branch }));
    await expect(service.execute(actualContext, conflict)).rejects.toMatchObject({
      code: 'JOURNAL_SEQUENCE_EXHAUSTED',
    });
    expect(await service.reconcile(actualContext, conflict)).toBeNull();
    const followingMonth = await service.execute(
      actualContext,
      await authorize(command(rent(), { branchId: branch, accountingDate: '2024-03-01' })),
    );
    expect(followingMonth.journalNumber).toMatch(/^SYN-B-.+-FY2024-2024-03-9999$/);
  });

  it('fails closed on missing or unapproved policy and ignores draft FX observations', async () => {
    const missing = await authorize(command(rent(), { accountingDate: '2023-06-30' }));
    await expect(service.execute(actualContext, missing)).rejects.toMatchObject({
      code: 'POSTING_POLICY_NOT_FOUND',
    });
    const pending = await authorize(command());
    await scoped(runtime, (c) =>
      c.query(
        "UPDATE config.company_financial_profiles SET professional_approval_status='unapproved' WHERE id=$1",
        [profile],
      ),
    );
    try {
      await expect(service.execute(actualContext, pending)).rejects.toMatchObject({
        code: 'POSTING_PROFILE_NOT_APPROVED',
      });
    } finally {
      await scoped(runtime, (c) =>
        c.query(
          "UPDATE config.company_financial_profiles SET professional_approval_status='approved' WHERE id=$1",
          [profile],
        ),
      );
    }
    const fx = await authorize(
      command([
        account('debit', 'expense', accounts.rent, '1', 'USD'),
        account('credit', 'asset', accounts.cash, '4.42'),
      ]),
    );
    const result = await service.execute(actualContext, fx);
    expect(result.lines[0]?.appliedRate).toBe('4.4250000000');
    const overflow = await authorize(
      command([
        account('debit', 'expense', accounts.rent, '9999999999999999.99', 'USD'),
        account('credit', 'asset', accounts.cash, '9999999999999999.99'),
      ]),
    );
    await expect(service.execute(actualContext, overflow)).rejects.toMatchObject({
      code: 'INVALID_BASE_CURRENCY_AMOUNT',
    });
  });

  it('rejects reversal on an inactive historical account and rolls back a reversal outbox failure', async () => {
    const original = await service.execute(actualContext, await authorize(command()));
    const draft = command();
    const { lines: _lines, ...source } = draft;
    const input = await authorize({
      ...source,
      kind: 'reverse',
      reversesId: original.journalId,
      reason: 'Synthetic reversal rollback verification',
      accountingDate: '2024-03-02',
      businessDate: '2024-03-02',
    });
    await scoped(runtime, (c) =>
      c.query("UPDATE accounting.accounts SET status='inactive' WHERE id=$1", [accounts.rent]),
    );
    try {
      await expect(service.execute(actualContext, input)).rejects.toMatchObject({
        code: 'REVERSAL_ACCOUNT_REMEDIATION_REQUIRED',
      });
    } finally {
      await scoped(runtime, (c) =>
        c.query("UPDATE accounting.accounts SET status='active' WHERE id=$1", [accounts.rent]),
      );
    }
    const before = (
      await scoped(owner, (c) =>
        c.query('SELECT last_value FROM accounting.document_number_counters WHERE namespace=$1', [
          'SYN-J-FY2024-',
        ]),
      )
    ).rows;
    await admin.query(`CREATE FUNCTION integration.test_disposable_fail_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic reversal outbox fault'; END $$;
      CREATE TRIGGER test_disposable_fail_reversal BEFORE INSERT ON integration.outbox_events
      FOR EACH ROW WHEN (NEW.event_type='accounting.journal.reversed.v1')
      EXECUTE FUNCTION integration.test_disposable_fail_reversal();`);
    try {
      await expect(service.execute(actualContext, input)).rejects.toThrow(
        'persistence operation failed',
      );
      expect(await service.reconcile(actualContext, input)).toBeNull();
      const after = await scoped(owner, (c) =>
        c.query('SELECT last_value FROM accounting.document_number_counters WHERE namespace=$1', [
          'SYN-J-FY2024-',
        ]),
      );
      expect(after.rows).toEqual(before);
      expect(
        (
          await scoped(runtime, (c) =>
            c.query('SELECT id FROM accounting.journal_entries WHERE reverses_id=$1', [
              original.journalId,
            ]),
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await admin.query(
        'DROP TRIGGER test_disposable_fail_reversal ON integration.outbox_events; DROP FUNCTION integration.test_disposable_fail_reversal()',
      );
    }
    expect(await service.execute(actualContext, input)).toMatchObject({ replayed: false });
  });

  it('requires fresh approval when a later FX rate would change both balanced sides', async () => {
    const input = await authorize(
      command([
        account('debit', 'expense', accounts.rent, '1', 'USD'),
        account('credit', 'asset', accounts.cash, '1', 'USD'),
      ]),
    );
    await scoped(runtime, (c) =>
      c.query(
        "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'USD','MYR','5.0000000000','2024-02-25','synthetic_review','approved',true,$4,$5,now(),now())",
        [randomUUID(), alpha.id, primary.id, maker, checker],
      ),
    );
    await expect(service.execute(actualContext, input)).rejects.toMatchObject({
      code: 'POSTING_APPROVAL_EFFECT_MISMATCH',
    });
    expect(await service.reconcile(actualContext, input)).toBeNull();
    const refreshed = await service.execute(
      actualContext,
      await authorize({ ...input, approvalId: randomUUID() }),
    );
    expect(refreshed.lines.map((line) => line.appliedRate)).toEqual([
      '5.0000000000',
      '5.0000000000',
    ]);
  });
  it('holds policy, period, account and mapping protections until a valid posting commits', async () => {
    const input = await authorize(command(rent(), { accountingDate: '2024-03-02' }));
    const nextPolicy = randomUUID();
    let postingPid: number | undefined;
    const finished = await holdCompanyMutation(
      async (c) => {
        postingPid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
          ?.pid;
        await c.query('SELECT accounting.post_journal($1,$2,$3::jsonb)', [
          subject,
          actualContext.correlationId,
          JSON.stringify(postingCommandSchema.parse(input)),
        ]);
      },
      () =>
        Promise.all([
          scoped(runtime, (c) =>
            c.query(
              "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=$2 WHERE id=$1",
              [mar, checker],
            ),
          ),
          scoped(runtime, (c) =>
            c.query("UPDATE accounting.accounts SET status='inactive' WHERE id=$1", [
              accounts.rent,
            ]),
          ),
          scoped(runtime, (c) =>
            c.query(
              'UPDATE accounting.posting_account_mappings SET account_id=$2,version=version+1 WHERE id=$1',
              [postingMapping, accounts.cash],
            ),
          ),
          scoped(runtime, async (c) => {
            await c.query(
              'SELECT id FROM config.company_financial_profiles WHERE id=$1 FOR UPDATE',
              [profile],
            );
            await c.query(
              "UPDATE config.accounting_policy_versions SET status='superseded',effective_to='2024-03-15' WHERE profile_id=$1 AND status='approved'",
              [profile],
            );
            await c.query(
              `INSERT INTO config.accounting_policy_versions (
            id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,
            base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,
            created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at
          ) VALUES ($1,$2,$3,$4,3,'approved','2024-03-16','mpers','MYR','MYR','half_up','spot_daily',
            'hybrid_by_product_line',$5,$6,now(),$7,now())`,
              [nextPolicy, alpha.id, primary.id, profile, maker, checker, syntheticApproval],
            );
            await c.query(
              'UPDATE config.company_financial_profiles SET current_policy_version=3 WHERE id=$1',
              [profile],
            );
          }),
        ]),
      async () => {
        await expect
          .poll(
            async () =>
              (
                await admin.query<{ total: number }>(
                  'SELECT count(*)::int total FROM pg_stat_activity a WHERE $1 = ANY(pg_blocking_pids(a.pid))',
                  [postingPid],
                )
              ).rows[0]?.total,
            { timeout: 2500, interval: 30 },
          )
          .toBe(4);
      },
    );
    if ('error' in finished) throw finished.error;
    const receipt = await service.reconcile(actualContext, input);
    expect(receipt).toMatchObject({ replayed: true });
    const later = await authorize(command(rent(), { accountingDate: '2024-03-02' }));
    await expect(service.execute(actualContext, later)).rejects.toMatchObject({
      code: 'POSTING_PERIOD_NOT_OPEN',
    });
  });
  it('measures bounded posting concurrency with balanced, uniquely numbered journals', async () => {
    const secondRent = randomUUID();
    const secondCash = accounts.isolated;
    const company = second.id;
    await scoped(
      runtime,
      async (c) => {
        const profileId = randomUUID();
        const yearId = randomUUID();
        await c.query(
          "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'mpers','SGD',6,30,'half_even','spot_daily','hybrid_by_product_line','approved','approved',$4,'2023-07-01',$5,now(),now())",
          [profileId, alpha.id, company, syntheticApproval, checker],
        );
        await c.query(
          "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at) VALUES ($1,$2,$3,$4,1,'approved','2023-07-01','mpers','SGD','SGD','half_even','spot_daily','hybrid_by_product_line',$5,$6,now(),$7,now())",
          [randomUUID(), alpha.id, company, profileId, maker, checker, syntheticApproval],
        );
        await c.query(
          "INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES($1,$2,$3,'SGD',true,now())",
          [randomUUID(), alpha.id, company],
        );
        await c.query(
          "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'FY2024','Bench year','2023-07-01','2024-06-30','open',now())",
          [yearId, alpha.id, company],
        );
        await c.query(
          "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,8,'FY2024-P08','Bench February','2024-02-01','2024-02-29','open',now())",
          [randomUUID(), alpha.id, company, yearId],
        );
        await c.query(
          "INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,updated_at) VALUES($1,$2,$3,'SYN-RENT','Bench rent','expense','operating_expense','debit',now())",
          [secondRent, alpha.id, company],
        );
        await c.query(
          "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES($1,$2,$3,'journal_entry','SYN-J','2023-07-01',now())",
          [randomUUID(), alpha.id, company],
        );
      },
      company,
    );
    await scoped(runtime, (c) =>
      c.query("UPDATE accounting.accounts SET status='active' WHERE id=$1", [accounts.rent]),
    );

    const makeCompany = (ctx: Context, debited: string, credited: string, currency: string) => {
      const companyId = ctx.companyId;
      if (!companyId) throw new Error('Missing benchmark scope');
      return {
        companyId,
        prepare: async (lineCount: number, count: number, warmup: boolean) => {
          const lines = Array.from({ length: lineCount / 2 }, () => [
            account('debit', 'expense', debited, '5', currency),
            account('credit', 'asset', credited, '5', currency),
          ]).flat();
          const commands = Array.from({ length: count }, () =>
            command(lines, {
              sourceModule: warmup ? 'synthetic_bench_warmup' : 'synthetic_benchmark',
              sourceDocumentId: randomUUID(),
            }),
          );
          const sample = commands[0];
          if (!sample) throw new Error('Missing benchmark approval sample');
          await scoped(
            owner,
            async (c) => {
              const effect = await previewEffect(c, sample);
              if (effect === '0'.repeat(64))
                throw Error('Intended benchmark post failed its approval preview');
              const rows = commands.map((cmd) => postingCommandSchema.parse(cmd));
              await c.query(
                `INSERT INTO accounting.posting_authorizations(
              id,tenant_id,company_id,prepared_by_id,approved_by_id,evidence_ref,request_hash,effect_hash,approved_at)
              SELECT (cmd->>'approvalId')::uuid,$2,$3,$4,$5,$6,accounting.journal_request_hash(cmd),$7,now()
              FROM jsonb_array_elements($1::jsonb) cmd`,
                [
                  JSON.stringify(rows),
                  alpha.id,
                  companyId,
                  maker,
                  checker,
                  syntheticApproval,
                  effect,
                ],
              );
            },
            companyId,
          );
          return commands;
        },
        post: (input: PostingCommandInput) =>
          service.execute({ ...ctx, correlationId: input.sourceEventId }, input),
      };
    };
    await runPhase05PostingBenchmark(admin, [
      makeCompany(actualContext, accounts.rent, accounts.cash, 'MYR'),
      makeCompany(await context(second.id), secondRent, secondCash, 'SGD'),
    ]);
  }, 120_000);

  describe('Phase 06 populated upgrade and company journal workflow', () => {
    const workflowUrl = '/api/v1/accounting/journal-workflows';
    const ledgerUrl = '/api/v1/accounting/ledger';
    const newAccounts = {
      asset: randomUUID(),
      expense: randomUUID(),
      control: accounts.receivable,
    };
    const april = randomUUID();
    const nextYear = randomUUID();
    const july = randomUUID();
    let makerToken: string;
    let checkerToken: string;
    let checkerAal1: string;
    let makerAal1: string;

    async function sign(user: string, aal: 'aal1' | 'aal2') {
      return new SignJWT({ aal, amr: aal === 'aal2' ? ['totp'] : ['password'] })
        .setProtectedHeader({ alg: 'ES256', kid: 'phase06-local' })
        .setIssuer(evidence.issuer)
        .setAudience(evidence.audience)
        .setSubject(user)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(localKey.privateKey);
    }

    function api(
      method: 'GET' | 'POST' | 'PATCH',
      url: string,
      token: string,
      payload?: object,
      companyId: string = primary.id,
      tenantId: string = alpha.id,
    ) {
      if (!app) throw new Error('Disposable API unavailable');
      return app.inject({
        method,
        url,
        headers: {
          authorization: 'Bearer ' + token,
          'x-tenant-id': tenantId,
          'x-company-id': companyId,
        },
        ...(payload ? { payload } : {}),
      });
    }

    function migration(args: string[], config = './prisma.config.ts') {
      const target = new URL(migratorUrl);
      expect(['localhost', '127.0.0.1', '[::1]']).toContain(target.hostname);
      expect(target.pathname).toBe('/travel_erp_phase05_disposable');
      return execFileSync(
        process.execPath,
        [resolve(dbDir, 'node_modules/prisma/build/index.js'), ...args, '--config', config],
        {
          cwd: dbDir,
          env: { ...process.env, DIRECT_DATABASE_URL: migratorUrl },
          encoding: 'utf8',
          timeout: 40_000,
        },
      );
    }

    function deployThroughPhase07() {
      const parent = resolve(tmpdir());
      const staged = mkdtempSync(resolve(parent, 'erp-phase08-upgrade-'));
      if (dirname(staged) !== parent) throw new Error('Expected an isolated migration fixture');
      const source = resolve(dbDir, 'prisma/migrations');
      const target = resolve(staged, 'migrations');
      const config = resolve(staged, 'prisma.config.ts');
      try {
        mkdirSync(target);
        copyFileSync(
          resolve(source, 'migration_lock.toml'),
          resolve(target, 'migration_lock.toml'),
        );
        const names = readdirSync(source, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && entry.name < '20261130080000')
          .map((entry) => entry.name);
        expect(names).toHaveLength(14);
        for (const name of names) {
          mkdirSync(resolve(target, name));
          copyFileSync(
            resolve(source, name, 'migration.sql'),
            resolve(target, name, 'migration.sql'),
          );
        }
        writeFileSync(
          config,
          'export default ' +
            JSON.stringify({
              schema: resolve(dbDir, 'prisma'),
              migrations: { path: target },
              datasource: { url: migratorUrl },
            }),
        );
        return migration(['migrate', 'deploy'], config);
      } finally {
        rmSync(staged, { recursive: true, force: true });
      }
    }

    async function phase07Data(stage: 'phase07' | 'current') {
      const snapshot = await admin.connect();
      try {
        await snapshot.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const manifest = await dataManifest(snapshot);
        if (stage === 'phase07') {
          // Account groups, direct sales, vouchers and grant expiry add nullable fields
          // without a backfill. Predict only those additions, retaining all original values.
          // Use dataManifest's full-row ordering and hash against the unmodified current data.
          const expected = await snapshot.query<{ name: string; rows: number; digest: string }>(`
            WITH upgraded(name, value) AS (
              SELECT 'accounting.accounts', ('{"account_group_id":null}'::jsonb || to_jsonb(a))::text
              FROM accounting.accounts a
              UNION ALL
              SELECT 'accounting.posting_authorizations',
                ('{"ticket_sale_policy_id":null,"voucher_rule_id":null,"voucher_operation_id":null,
                   "voucher_request_hash":null,"voucher_invoice_id":null,"voucher_kind":null}'::jsonb || to_jsonb(p))::text
              FROM accounting.posting_authorizations p
              UNION ALL
              SELECT 'platform.role_assignments', ('{"expires_at":null}'::jsonb || to_jsonb(r))::text
              FROM platform.role_assignments r
            )
            SELECT name, count(*)::int AS rows,
              md5(coalesce(string_agg(value, chr(10) ORDER BY value), '')) AS digest
            FROM upgraded GROUP BY name
          `);
          expect(expected.rows).toHaveLength(3);
          for (const { name, rows, digest } of expected.rows) {
            expect(manifest[name]).toMatchObject({ rows });
            manifest[name] = { rows, digest };
          }
        } else {
          const defaults = await snapshot.query(`
            SELECT
              (SELECT count(account_group_id)::int FROM accounting.accounts) AS grouped,
              (SELECT count(ticket_sale_policy_id)::int FROM accounting.posting_authorizations) AS direct,
              (SELECT count(*)::int FROM accounting.posting_authorizations WHERE approved_by_id IS NULL) AS unapproved,
              (SELECT count(expires_at)::int FROM platform.role_assignments) AS expiring
          `);
          expect(defaults.rows).toEqual([{ grouped: 0, direct: 0, unapproved: 0, expiring: 0 }]);
        }
        return Object.fromEntries(
          Object.entries(manifest).filter(
            ([table]) => table !== 'public._prisma_migrations' && table !== 'platform.permissions',
          ),
        );
      } finally {
        await snapshot.query('ROLLBACK');
        snapshot.release();
      }
    }

    async function oldEvidence() {
      const snapshot = await admin.connect();
      try {
        await snapshot.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const all = await dataManifest(snapshot);
        const receipts = await snapshot.query<{ n: number; digest: string }>(`
          SELECT count(*)::int AS n,
            md5(string_agg((to_jsonb(a)-'executor_id')::text,chr(10) ORDER BY a.id)) AS digest
          FROM accounting.posting_authorizations a
        `);
        return {
          ...Object.fromEntries(
            Object.entries(all).filter(([key]) =>
              [
                'accounting.journal_entries',
                'accounting.journal_lines',
                'accounting.document_number_counters',
                'audit.financial_posting_events',
                'integration.outbox_events',
                'config.company_financial_profiles',
                'config.exchange_rates',
                'config.accounting_policy_versions',
                'audit.financial_configuration_events',
                'audit.security_events',
              ].includes(key),
            ),
          ),
          receipts: receipts.rows[0],
        };
      } finally {
        await snapshot.query('ROLLBACK');
        snapshot.release();
      }
    }

    beforeAll(async () => {
      // The complete Phase 05 suite above left populated journals and reversals under Migration 12.
      const legacy = await authorize(command());
      const prior = await service.execute(actualContext, legacy);
      await service.execute(
        actualContext,
        await authorize({
          kind: 'reverse',
          approvalId: randomUUID(),
          sourceModule: 'synthetic_phase05',
          sourceDocumentType: 'upgrade_reversal',
          sourceDocumentId: prior.journalId,
          sourceEventId: randomUUID(),
          sourceEventVersion: 1,
          idempotencyKey: 'upgrade:' + randomUUID(),
          businessDate: '2024-02-29',
          accountingDate: '2024-02-29',
          description: 'Reversal retained through Phase 06 upgrade',
          reversesId: prior.journalId,
          reason: 'Independent synthetic approval for upgrade evidence',
        }),
      );
      const before = await oldEvidence();
      expect(
        (
          await admin.query(
            'SELECT id FROM accounting.journal_entries WHERE reverses_id IS NOT NULL',
          )
        ).rowCount,
      ).toBeGreaterThan(0);
      const phase07 = deployThroughPhase07();
      expect(phase07).toContain('20261129060000_phase06_manual_workflow_ledger');
      expect(phase07).toContain('20261129070000_phase07_workflow_approval_projection');
      expect(await oldEvidence()).toEqual(before);
      const beforeTicketing = await phase07Data('phase07');
      expect(migration(['migrate', 'deploy'])).toContain(
        '20261130080000_phase08_ticketing_and_collections',
      );
      const afterTicketing = await phase07Data('current');
      expect(
        Object.fromEntries(Object.keys(beforeTicketing).map((key) => [key, afterTicketing[key]])),
      ).toEqual(beforeTicketing);
      expect(await service.execute(actualContext, legacy)).toMatchObject({
        journalId: prior.journalId,
        replayed: true,
      });
      expect(await service.execute(actualContext, await authorize(command()))).toMatchObject({
        replayed: false,
      });
      expect(
        migration([
          'migrate',
          'diff',
          '--from-config-datasource',
          '--to-schema',
          './prisma',
          '--exit-code',
        ]),
      ).toContain('No difference detected');
      await bindUser(maker, subject, 'senior_accountant', primary.id);
      await bindUser(maker, subject, 'senior_accountant', second.id);
      await admin.query(
        `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
        VALUES ($1,$3,$4,'PHASE06-ASSET','Synthetic Phase 06 asset','asset','current_asset','debit',true,now()),
          ($2,$3,$4,'PHASE06-EXPENSE','Synthetic Phase 06 expense','expense','operating_expense','debit',true,now())`,
        [newAccounts.asset, newAccounts.expense, alpha.id, primary.id],
      );
      await admin.query(
        `INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at)
        VALUES ($1,$2,$3,'F06-2025','Synthetic Phase 06 comparatives','2024-07-01','2025-06-30','open',now())`,
        [nextYear, alpha.id, primary.id],
      );
      await admin.query(
        `INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at)
        VALUES ($1,$3,$4,$5,10,'PHASE06-APR','Synthetic April','2024-04-01','2024-04-30','open',now()),
          ($2,$3,$4,$6,1,'PHASE06-JUL','Synthetic July','2024-07-01','2024-07-31','open',now())`,
        [april, july, alpha.id, primary.id, fy, nextYear],
      );
      [makerToken, checkerToken, checkerAal1, makerAal1] = await Promise.all([
        sign(subject, 'aal2'),
        sign(approverSubject, 'aal2'),
        sign(approverSubject, 'aal1'),
        sign(subject, 'aal1'),
      ]);
    }, 120_000);

    function validDraft(date = '2024-04-15', amount = '100', currency = 'MYR') {
      return {
        businessDate: date,
        accountingDate: date,
        description: 'Disposable Phase 06 manual journal',
        backdateReason: 'Record the disposable historical accounting occurrence',
        lines: [
          {
            accountId: newAccounts.expense,
            direction: 'debit',
            classification: 'expense',
            currency,
            amount,
          },
          {
            accountId: newAccounts.asset,
            direction: 'credit',
            classification: 'asset',
            currency,
            amount,
          },
        ],
      };
    }

    async function createDraft(draft: object = validDraft()) {
      const response = await api('POST', workflowUrl, makerToken, {
        operationId: randomUUID(),
        draft,
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ workflow: JournalWorkflowSummary }>().workflow;
    }

    async function action(
      id: string,
      suffix: string,
      version: number,
      token = makerToken,
      more: object = {},
    ) {
      return api('POST', workflowUrl + '/' + id + '/' + suffix, token, {
        operationId: randomUUID(),
        expectedVersion: version,
        ...more,
      });
    }

    async function submit(w: JournalWorkflowSummary) {
      const response = await action(w.id, 'submit', w.version);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ workflow: JournalWorkflowSummary }>().workflow;
    }

    async function review(w: JournalWorkflowSummary, token = checkerToken) {
      const response = await action(w.id, 'review', w.version, token);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ workflow: JournalWorkflowSummary; review: JournalReviewSnapshot }>();
    }

    function approvalInput(w: JournalWorkflowSummary, snapshot: JournalReviewSnapshot) {
      return {
        revision: w.revision,
        reviewId: snapshot.id,
        expectedDigest: snapshot.digest,
        executor: 'preparer',
      };
    }

    async function approve(w: JournalWorkflowSummary) {
      const snapshot = (await review(w)).review;
      expect(snapshot.issues).toEqual([]);
      const response = await action(
        w.id,
        'approve',
        w.version,
        checkerToken,
        approvalInput(w, snapshot),
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ workflow: JournalWorkflowSummary }>().workflow;
    }

    async function post(w: JournalWorkflowSummary) {
      const response = await action(w.id, 'post', w.version);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ workflow: JournalWorkflowSummary; receipt: JournalPostingReceipt }>();
    }

    async function checkCurrent(id: string) {
      const response = await api('GET', workflowUrl + '/' + id, makerToken);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ workflow: JournalWorkflowSummary }>().workflow;
    }

    const code = (response: Awaited<ReturnType<typeof api>>) =>
      response.json<{ code?: string }>().code;

    it('preserves the populated Phase 05 ledger and installs only scoped workflow capabilities', async () => {
      const sql = `SELECT n.nspname,c.relname,c.relrowsecurity AND c.relforcerowsecurity AS forced,
        pg_get_userbyid(c.relowner) AS owner,has_table_privilege('erp_app_runtime',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') AS write,
        has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS anonymous
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relname=ANY($1) AND c.relkind='r'`;
      const rows = (
        await admin.query<{ forced: boolean; owner: string; write: boolean; anonymous: boolean }>(
          sql,
          [
            [
              'journal_workflows',
              'journal_workflow_revisions',
              'journal_workflow_reviews',
              'journal_workflow_events',
              'company_ledger_versions',
            ],
          ],
        )
      ).rows;
      expect(rows).toHaveLength(5);
      for (const row of rows)
        expect(row).toMatchObject({
          forced: true,
          owner: 'erp_migrator',
          write: false,
          anonymous: false,
        });
      expect((await runtime.query('SELECT id FROM accounting.journal_workflows')).rowCount).toBe(0);
      await expect(
        runtime.query('INSERT INTO accounting.journal_workflows DEFAULT VALUES'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query('SELECT prepared_subject FROM accounting.journal_workflow_revisions'),
      ).rejects.toMatchObject({ code: '42501' });
      const history = await owner.query<{ migration_name: string; checksum: string }>(
        'SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
      );
      const currentChain = readdirSync(resolve(dbDir, 'prisma/migrations'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      expect(history.rows.map((row) => row.migration_name)).toEqual(currentChain);
      for (const row of history.rows)
        expect(row.checksum).toBe(
          createHash('sha256')
            .update(
              readFileSync(
                resolve(dbDir, 'prisma/migrations', row.migration_name, 'migration.sql'),
              ),
            )
            .digest('hex'),
        );
      const sources = await admin.query(
        `SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced,
          pg_get_userbyid(c.relowner) AS owner,
          has_table_privilege('erp_app_runtime',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS runtime_access,
          has_table_privilege('erp_app_runtime',c.oid,'SELECT') AS runtime_read,
          has_table_privilege('erp_app_runtime',c.oid,'INSERT') AS runtime_append,
          has_table_privilege('erp_app_runtime',c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS runtime_modify,
          has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS web_access
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind='r' AND n.nspname IN ('travel','finance','audit','config')
            AND (c.relname LIKE 'ticket%' OR c.relname='issued_ticket_occurrences')`,
      );
      expect(sources.rows.map((row: { name: string }) => row.name).sort()).toEqual([
        'issued_ticket_occurrences',
        'ticket_change_drafts',
        'ticket_collection_approvals',
        'ticket_documents',
        'ticket_master_changes',
        'ticket_master_entries',
        'ticket_open_items',
        'ticket_parties',
        'ticket_receipt_allocations',
        'ticket_receipt_payments',
        'ticket_refund_revisions',
        'ticket_refund_rule_drafts',
        'ticket_revisions',
        'ticket_supplier_allocations',
        'ticket_supplier_corrections',
        'ticketing_cash_accounts',
        'ticketing_events',
        'ticketing_report_versions',
      ]);
      for (const row of sources.rows) {
        expect(row).toMatchObject({
          forced: true,
          owner: 'erp_migrator',
          web_access: false,
        });
        if (row.name === 'ticket_change_drafts') {
          expect(row).toMatchObject({
            runtime_read: true,
            runtime_append: true,
            runtime_modify: false,
          });
        } else {
          expect(row.runtime_access).toBe(false);
        }
      }
    });

    it('saves incomplete drafts, keeps revision history and serialises edit against submission', async () => {
      const operationId = randomUUID();
      const input = { operationId, draft: { lines: [] } };
      const initial = await api('POST', workflowUrl, makerToken, input);
      expect(initial.statusCode, initial.body).toBe(201);
      const w = initial.json<{ workflow: JournalWorkflowSummary }>().workflow;
      expect(
        (await api('POST', workflowUrl, makerToken, input)).json<{
          workflow: JournalWorkflowSummary;
        }>().workflow.id,
      ).toBe(w.id);
      expect(
        code(await api('POST', workflowUrl, makerToken, { ...input, draft: validDraft() })),
      ).toBe('WORKFLOW_IDEMPOTENCY_MISMATCH');
      expect((await review(w, makerToken)).review.issues).toEqual(['INCOMPLETE_JOURNAL_DRAFT']);
      expect(code(await action(w.id, 'submit', w.version))).toBe('INCOMPLETE_JOURNAL_DRAFT');
      const edit = (version: number, draft: object) =>
        api('PATCH', workflowUrl + '/' + w.id + '/draft', makerToken, {
          operationId: randomUUID(),
          expectedVersion: version,
          draft,
        });
      const updated = (await edit(w.version, validDraft())).json<{
        workflow: JournalWorkflowSummary;
      }>().workflow;
      const outcomes = await Promise.all([
        edit(updated.version, validDraft('2024-04-15', '102')),
        action(w.id, 'submit', updated.version),
      ]);
      expect(outcomes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      const original = await api('GET', workflowUrl + '/' + w.id + '/revisions/1', makerToken);
      expect(original.json<{ draft: { lines: unknown[] } }>().draft.lines).toEqual([]);
      const current = await checkCurrent(w.id);
      const cancelled = await action(w.id, 'cancel', current.version, makerToken, {
        reason: 'Synthetic cancellation with no ledger effect',
      });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
    });

    it('requires separate real verified maker and checker context and binds the exact reviewed effect', async () => {
      const submitted = await submit(await createDraft());
      const approvalContextPath = workflowUrl + '/' + submitted.id + '/approval-context';
      const makerProjection = await api('GET', approvalContextPath, makerToken);
      expect(makerProjection.statusCode, makerProjection.body).toBe(200);
      expect(makerProjection.json()).toMatchObject({
        preparer: { id: maker },
        eligibleExecutors: [],
        approver: null,
        executor: null,
        expiresAt: null,
      });
      const checkerProjection = await api('GET', approvalContextPath, checkerToken);
      expect(checkerProjection.statusCode, checkerProjection.body).toBe(200);
      expect(checkerProjection.json()).toMatchObject({
        eligibleExecutors: [{ value: 'preparer', actorId: maker }],
      });
      expect(
        (await api('GET', approvalContextPath, makerToken, undefined, second.id)).statusCode,
      ).toBe(404);
      const snapshot = (await review(submitted)).review;
      expect(snapshot.effect).toMatchObject({
        accountingDate: '2024-04-15',
        baseCurrency: 'MYR',
        lines: [
          { account_id: newAccounts.expense, base_debit: '100.0000' },
          { account_id: newAccounts.asset, base_credit: '100.0000' },
        ],
      });
      const input = approvalInput(submitted, snapshot);
      expect(
        code(await action(submitted.id, 'approve', submitted.version, makerToken, input)),
      ).toBe('JOURNAL_SELF_APPROVAL');
      expect(
        code(await action(submitted.id, 'approve', submitted.version, checkerAal1, input)),
      ).toBe('MFA_ASSURANCE_REQUIRED');
      expect(
        code(
          await action(submitted.id, 'approve', submitted.version, checkerToken, {
            ...input,
            expectedDigest: '0'.repeat(64),
          }),
        ),
      ).toBe('JOURNAL_REVIEW_STALE');
      const approved = await approve(submitted);
      const issuedProjection = await api('GET', approvalContextPath, makerToken);
      expect(issuedProjection.statusCode, issuedProjection.body).toBe(200);
      expect(issuedProjection.json()).toMatchObject({
        preparer: { id: maker },
        approver: { id: checker },
        executor: { id: maker },
        expiresAt: expect.any(String),
        expired: false,
        eligibleExecutors: [],
      });
      expect(issuedProjection.json()).not.toHaveProperty('authorizationId');
      expect(Object.keys(issuedProjection.json<object>()).sort()).toEqual([
        'approver',
        'eligibleExecutors',
        'executor',
        'expired',
        'expiresAt',
        'preparer',
      ]);
      await expect(
        runtime.query('SELECT accounting.journal_approval_context($1,$2)', [subject, submitted.id]),
      ).rejects.toMatchObject({ code: '42501', message: 'INSUFFICIENT_SCOPE' });
      await expect(
        runtime.query(
          "SELECT accounting.workflow_actor_has($1,$2,$3,$4,'accounting.ledger.read')",
          [alpha.id, primary.id, maker, subject],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      expect(code(await action(approved.id, 'post', approved.version, makerAal1))).toBe(
        'MFA_ASSURANCE_REQUIRED',
      );
      expect((await action(approved.id, 'post', approved.version, checkerToken)).statusCode).toBe(
        403,
      );
      const body = { operationId: randomUUID(), expectedVersion: approved.version };
      const url = workflowUrl + '/' + approved.id + '/post';
      const posted = await api('POST', url, makerToken, body);
      expect(posted.statusCode, posted.body).toBe(200);
      const first = posted.json<{
        workflow: JournalWorkflowSummary;
        receipt: JournalPostingReceipt;
      }>();
      expect(first.workflow).toMatchObject({
        status: 'posted',
        postedJournalId: first.receipt.journalId,
      });
      const replay = await api('POST', url, makerToken, body);
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json<{ receipt: JournalPostingReceipt }>().receipt).toMatchObject({
        journalId: first.receipt.journalId,
        replayed: true,
      });
      const detail = await api(
        'GET',
        ledgerUrl + '/journals/' + first.receipt.journalId,
        makerToken,
      );
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json<{ journal: { postedById: string } }>().journal.postedById).toBe(maker);
      const history = await api('GET', workflowUrl + '/' + approved.id + '/history', makerToken);
      expect(history.json<{ items: { action: string; actorId: string }[] }>().items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: 'approve', actorId: checker }),
          expect.objectContaining({ action: 'post', actorId: maker }),
        ]),
      );
      const otherCompany = await api(
        'GET',
        ledgerUrl + '/journals/' + first.receipt.journalId,
        makerToken,
        undefined,
        second.id,
      );
      expect(otherCompany.statusCode).toBe(404);
      const otherTenant = await api(
        'GET',
        workflowUrl + '/' + approved.id,
        makerToken,
        undefined,
        SYNTHETIC_DEV_TENANTS.BETA.companies[0].id,
        SYNTHETIC_DEV_TENANTS.BETA.id,
      );
      expect(otherTenant.statusCode).toBe(403);
      const branchOnly = await app?.inject({
        method: 'GET',
        url: ledgerUrl + '/trial-balance?from=2024-04-01&to=2024-04-30',
        headers: {
          authorization: 'Bearer ' + makerToken,
          'x-tenant-id': alpha.id,
          'x-company-id': primary.id,
          'x-branch-id': branch,
        },
      });
      expect(branchOnly?.statusCode).toBe(403);
    });

    async function stage(w: JournalWorkflowSummary) {
      return scoped(runtime, async (client) => {
        const result = await client.query<{ value: { command: PostingCommandInput } }>(
          "SELECT accounting.manage_journal_workflow($1,'aal2',$2,'start_post',$3,$4::jsonb) AS value",
          [
            subject,
            randomUUID(),
            w.id,
            JSON.stringify({ operationId: randomUUID(), expectedVersion: w.version }),
          ],
        );
        const input = result.rows[0]?.value.command;
        if (!input) throw new Error('Expected the approved local command');
        return input;
      });
    }

    async function reconcile(id: string) {
      const response = await api('POST', workflowUrl + '/' + id + '/reconcile', makerToken, {
        operationId: randomUUID(),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{
        outcome: 'committed' | 'absent';
        workflow: JournalWorkflowSummary;
        receipt: JournalPostingReceipt | null;
      }>();
    }

    async function readApprovedCommand(w: JournalWorkflowSummary) {
      const results = await scoped(owner, (c) =>
        c.query<{ command: PostingCommandInput }>(
          `
        SELECT accounting.manual_journal_command(w,r.draft) AS command
        FROM accounting.journal_workflows w JOIN accounting.journal_workflow_revisions r
          ON (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(w.tenant_id,w.company_id,w.id,w.revision)
        WHERE w.id=$1`,
          [w.id],
        ),
      );
      const input = results.rows[0]?.command;
      if (!input) throw new Error('Missing disposable approved command');
      return input;
    }

    async function ledgerVersion() {
      return scoped(runtime, async (c) => {
        const result = await c.query<{ version: string }>(
          'SELECT version::text FROM accounting.company_ledger_versions',
        );
        return BigInt(result.rows[0]?.version ?? '0');
      });
    }

    it('serialises approval against withdrawal and denies the revoked receipt at the engine gateway', async () => {
      const sent = await submit(await createDraft());
      const snapshot = (await review(sent)).review;
      const why = { reason: 'Withdraw the disposable submitted evidence for independent review' };
      const race = await Promise.all([
        action(sent.id, 'approve', sent.version, checkerToken, approvalInput(sent, snapshot)),
        action(sent.id, 'withdraw', sent.version, makerToken, why),
      ]);
      const current = await checkCurrent(sent.id);
      const [approval, withdrawalResult] = race;
      if (current.status === 'approved') {
        expect(approval.statusCode).toBe(200);
        expect(withdrawalResult.statusCode).toBe(409);
        expect(code(withdrawalResult)).toBe('WORKFLOW_VERSION_CONFLICT');
      } else {
        expect(current.status).toBe('draft');
        expect(withdrawalResult.statusCode).toBe(200);
        expect(approval.statusCode).toBe(404);
        expect(code(approval)).toBe('JOURNAL_WORKFLOW_NOT_FOUND');
      }
      const approved =
        current.status === 'approved' ? current : await approve(await submit(current));
      const old = await readApprovedCommand(approved);
      const withdrawn = await action(approved.id, 'withdraw', approved.version, makerToken, why);
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      const revised = await api('PATCH', workflowUrl + '/' + approved.id + '/draft', makerToken, {
        operationId: randomUUID(),
        expectedVersion: await checkCurrent(approved.id).then((w) => w.version),
        draft: validDraft('2024-04-15', '105'),
      });
      expect(revised.statusCode, revised.body).toBe(200);
      const newSubmission = await submit(
        revised.json<{ workflow: JournalWorkflowSummary }>().workflow,
      );
      expect(
        code(
          await action(
            approved.id,
            'approve',
            newSubmission.version,
            checkerToken,
            approvalInput(sent, snapshot),
          ),
        ),
      ).toBe('JOURNAL_REVIEW_STALE');
      const refreshed = await approve(newSubmission);
      const next = await readApprovedCommand(refreshed);
      expect(next.sourceEventId).toBe(old.sourceEventId);
      expect(next.idempotencyKey).toBe(old.idempotencyKey);
      expect(next.approvalId).not.toBe(old.approvalId);
      await expect(service.execute(await context(), old)).rejects.toMatchObject({
        code: 'WORKFLOW_APPROVAL_INELIGIBLE',
      });
      const [posting, withdrawal] = await Promise.all([
        action(refreshed.id, 'post', refreshed.version),
        action(refreshed.id, 'withdraw', refreshed.version, makerToken, why),
      ]);
      const after = await checkCurrent(refreshed.id);
      if (posting.statusCode === 200) {
        expect(withdrawal.statusCode, withdrawal.body).toBe(409);
        expect(after.status).toBe('posted');
      } else {
        expect(withdrawal.statusCode, withdrawal.body).toBe(200);
        expect(posting.statusCode, posting.body).toBe(403);
        expect(code(posting)).toBe('INSUFFICIENT_PERMISSIONS');
        expect(after.status).toBe('draft');
      }
      const count = await scoped(runtime, (c) =>
        c.query('SELECT id FROM accounting.journal_entries WHERE source_event_id=$1', [after.id]),
      );
      expect(count.rowCount).toBe(after.status === 'posted' ? 1 : 0);
    });

    it('enforces workflow receipts at the restricted gateway during an overlapping withdrawal', async () => {
      const approved = await approve(await submit(await createDraft()));
      const input = await readApprovedCommand(approved);
      const otherActor = randomUUID();
      const otherSubject = 'disposable-phase06-unauthorised-executor';
      await bindUser(otherActor, otherSubject, 'finance_controller', primary.id);
      const direct = (commandInput: PostingCommandInput, actorId = maker, user = subject) =>
        withTenantTransaction(
          runtime,
          { tenantId: alpha.id, companyId: primary.id, scopeLevel: 'company', actorId },
          async (c) => {
            await c.query("SELECT set_config('app.verified_aal','aal2',true)");
            return c.query('SELECT accounting.post_journal($1,$2,$3::jsonb)', [
              user,
              randomUUID(),
              JSON.stringify(commandInput),
            ]);
          },
        );
      const approvedAt = await admin.query(
        "SELECT executor_id, expires_at-approved_at=interval '24 hours' AS timed FROM accounting.posting_authorizations WHERE id=$1",
        [input.approvalId],
      );
      expect(approvedAt.rows).toEqual([{ executor_id: maker, timed: true }]);
      await expect(direct(input, otherActor, otherSubject)).rejects.toMatchObject({
        message: 'POSTING_APPROVAL_REQUIRED',
      });
      await expect(direct({ ...input, sourceModule: 'synthetic_phase05' })).rejects.toMatchObject({
        message: 'POSTING_APPROVAL_REQUIRED',
      });
      await expect(
        direct({ ...input, sourceEventVersion: input.sourceEventVersion + 1 }),
      ).rejects.toMatchObject({
        message: 'POSTING_APPROVAL_REQUIRED',
      });
      await expect(direct(input)).rejects.toMatchObject({
        message: 'WORKFLOW_APPROVAL_INELIGIBLE',
      });

      const baseline = await ledgerVersion();
      const raced = await holdCompanyMutation(
        (c) =>
          c.query(
            "SELECT accounting.manage_journal_workflow($1,'aal2',$2,'withdraw',$3,$4::jsonb)",
            [
              subject,
              randomUUID(),
              approved.id,
              JSON.stringify({
                operationId: randomUUID(),
                expectedVersion: approved.version,
                reason: 'Withdraw the disposable receipt while the engine waits',
              }),
            ],
          ),
        () => direct(input),
      );
      expect(raced).toMatchObject({ error: { message: 'WORKFLOW_APPROVAL_INELIGIBLE' } });
      expect((await checkCurrent(approved.id)).status).toBe('draft');
      expect(await ledgerVersion()).toBe(baseline);
    });

    it('rejects unsupported control-account adjustments and records rejection without financial effects', async () => {
      const draft = validDraft();
      const controlled = {
        ...draft,
        lines: draft.lines.map((line, index) =>
          index === 0 ? { ...line, accountId: newAccounts.control, classification: 'asset' } : line,
        ),
      };
      const pending = await createDraft(controlled);
      expect((await review(pending, makerToken)).review.issues).toEqual([
        'CONTROL_ACCOUNT_ORIGIN_REQUIRED',
      ]);
      expect(code(await action(pending.id, 'submit', pending.version))).toBe(
        'CONTROL_ACCOUNT_ORIGIN_REQUIRED',
      );
      const noReason = await createDraft({ ...draft, backdateReason: undefined });
      expect((await review(noReason, makerToken)).review.issues).toEqual([
        'JOURNAL_BACKDATE_REASON_REQUIRED',
      ]);
      const unbalanced = await createDraft({
        ...draft,
        lines: draft.lines.map((line, index) => (index === 0 ? { ...line, amount: '101' } : line)),
      });
      expect(code(await action(unbalanced.id, 'submit', unbalanced.version))).toBe(
        'JOURNAL_UNBALANCED',
      );
      const sent = await submit(await createDraft());
      const rejected = await action(sent.id, 'reject', sent.version, checkerToken, {
        reason: 'Disposable reviewer needs corrected documentation',
      });
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(rejected.json<{ workflow: JournalWorkflowSummary }>().workflow.status).toBe(
        'rejected',
      );
      const count = await scoped(runtime, (c) =>
        c.query('SELECT id FROM accounting.journal_entries WHERE source_event_id=ANY($1)', [
          [pending.id, noReason.id, sent.id],
        ]),
      );
      expect(count.rowCount).toBe(0);
    });

    it('rolls back linkage, numbering and downstream evidence on a workflow fault and permits a reconciled retry', async () => {
      const approved = await approve(await submit(await createDraft()));
      const baseline = await oldEvidence();
      const versionBeforeFault = await ledgerVersion();
      await admin.query(`CREATE FUNCTION audit.phase06_disposable_workflow_fault() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN IF NEW.action='post' THEN RAISE EXCEPTION 'disposable workflow link fault'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER phase06_disposable_workflow_fault BEFORE INSERT ON audit.journal_workflow_events
          FOR EACH ROW EXECUTE FUNCTION audit.phase06_disposable_workflow_fault();`);
      try {
        const result = await action(approved.id, 'post', approved.version);
        expect(result.statusCode).toBe(500);
        const outstanding = await checkCurrent(approved.id);
        expect(outstanding).toMatchObject({ status: 'posting', postedJournalId: null });
        const withdrawn = await action(
          outstanding.id,
          'withdraw',
          outstanding.version,
          makerToken,
          { reason: 'Cannot withdraw while the outcome is unresolved' },
        );
        expect(code(withdrawn)).toBe('WORKFLOW_TRANSITION_INVALID');
        expect(await oldEvidence()).toEqual(baseline);
        expect(await ledgerVersion()).toBe(versionBeforeFault);
      } finally {
        await admin.query(
          'DROP TRIGGER phase06_disposable_workflow_fault ON audit.journal_workflow_events; DROP FUNCTION audit.phase06_disposable_workflow_fault()',
        );
      }
      const checked = await reconcile(approved.id);
      expect(checked).toMatchObject({ outcome: 'absent', workflow: { status: 'approved' } });
      expect((await post(checked.workflow)).workflow.status).toBe('posted');
    });

    it('rechecks the independent approver’s live membership before an unused receipt can post', async () => {
      const approved = await approve(await submit(await createDraft()));
      const change = (status: 'suspended' | 'active') =>
        admin.query(
          'UPDATE platform.company_memberships SET status=$1 WHERE tenant_id=$2 AND company_id=$3 AND user_id=$4',
          [status, alpha.id, primary.id, checker],
        );
      expect((await change('suspended')).rowCount).toBe(1);
      try {
        expect(code(await action(approved.id, 'post', approved.version))).toBe(
          'WORKFLOW_APPROVAL_INELIGIBLE',
        );
        expect(
          (
            await scoped(runtime, (c) =>
              c.query('SELECT id FROM accounting.journal_entries WHERE source_event_id=$1', [
                approved.id,
              ]),
            )
          ).rowCount,
        ).toBe(0);
      } finally {
        await change('active');
      }
      const evidence = await reconcile(approved.id);
      expect(evidence.outcome).toBe('absent');
    });

    it('returns an original result after a lost commit response and retains an unresolved rollback for explicit reconciliation', async () => {
      const ctx = await context();
      const repository = Reflect.get(service, 'repository') as { db: DatabaseLifecycleService };
      const run = repository.db.runInTenantTransaction.bind(repository.db);
      const approved = await approve(await submit(await createDraft()));
      const input = await stage(approved);
      const afterCommit = vi
        .spyOn(repository.db, 'runInTenantTransaction')
        .mockImplementationOnce(async (scope, callback, options) => {
          await run(scope, callback, options);
          throw Object.assign(new Error('Disposed transport lost committed response'), {
            code: 'ECONNRESET',
          });
        });
      let recorded: JournalPostingReceipt;
      try {
        recorded = await service.execute(ctx, input);
        expect(recorded.replayed).toBe(true);
      } finally {
        afterCommit.mockRestore();
      }
      expect(await reconcile(approved.id)).toMatchObject({
        outcome: 'committed',
        receipt: { journalId: recorded.journalId },
      });

      const retry = await approve(await submit(await createDraft()));
      const next = await stage(retry);
      const interrupted = vi
        .spyOn(repository.db, 'runInTenantTransaction')
        .mockImplementationOnce((scope, callback, options) =>
          run(
            scope,
            async (tx) => {
              await callback(tx);
              throw Object.assign(new Error('Disposed transport lost rollback response'), {
                code: 'ECONNRESET',
              });
            },
            options,
          ),
        );
      try {
        await expect(service.execute(ctx, next)).rejects.toMatchObject({
          name: 'PostingOutcomeUnknownError',
        });
      } finally {
        interrupted.mockRestore();
      }
      expect((await checkCurrent(retry.id)).status).toBe('posting');
      const checked = await reconcile(retry.id);
      expect(checked).toMatchObject({
        outcome: 'absent',
        receipt: null,
        workflow: { status: 'approved' },
      });
    });

    async function addRate(day: string, amount: string) {
      const id = randomUUID();
      await admin.query(
        `INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,
        effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at)
        VALUES ($1,$2,$3,'USD','MYR',$4,$5,'synthetic_manual','approved',true,$6,$7,now(),now())`,
        [id, alpha.id, primary.id, amount, day, maker, checker],
      );
      return id;
    }

    it('rejects drifting FX before issuing or consuming an approval and requires a fresh submitted review', async () => {
      const sent = await submit(await createDraft(validDraft('2024-04-02', '10', 'USD')));
      const old = (await review(sent)).review;
      await addRate('2024-04-01', '6.0000000000');
      expect(
        code(
          await action(sent.id, 'approve', sent.version, checkerToken, approvalInput(sent, old)),
        ),
      ).toBe('JOURNAL_REVIEW_STALE');
      const approved = await approve(sent);
      await addRate('2024-04-02', '7.0000000000');
      expect(code(await action(approved.id, 'post', approved.version))).toBe(
        'POSTING_APPROVAL_EFFECT_MISMATCH',
      );
      expect((await checkCurrent(approved.id)).status).toBe('posting');
      const checked = await reconcile(approved.id);
      expect(checked.outcome).toBe('absent');
      const withdraw = await action(approved.id, 'withdraw', checked.workflow.version, makerToken, {
        reason: 'Post-approval FX evidence changed in the disposable test',
      });
      expect(withdraw.statusCode, withdraw.body).toBe(200);
    });

    it('preserves historical FX, separates original and reversal dates, and rejects a stale ledger continuation', async () => {
      const asset = randomUUID();
      const expense = randomUUID();
      await admin.query(
        `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
        VALUES ($1,$3,$4,'PHASE06-REPORT-DR','Synthetic historical asset','asset','current_asset','debit',true,now()),
          ($2,$3,$4,'PHASE06-REPORT-CR','Synthetic historical expense','expense','operating_expense','debit',true,now())`,
        [asset, expense, alpha.id, primary.id],
      );
      const draft = (date: string, value: string, currency = 'MYR') => {
        const prepared = validDraft(date, value, currency);
        return {
          ...prepared,
          lines: prepared.lines.map((line, index) => ({
            ...line,
            accountId: index === 0 ? expense : asset,
          })),
        };
      };
      const initialVersion = await ledgerVersion();
      const original = await post(
        await approve(await submit(await createDraft(draft('2024-04-15', '10', 'USD')))),
      );
      const originalId = original.receipt.journalId;
      expect(await ledgerVersion()).toBe(initialVersion + 1n);
      expect(original.receipt.lines[0]).toMatchObject({
        baseDebit: '70.0000',
        appliedRate: '7.0000000000',
      });
      await addRate('2024-04-10', '8.0000000000');
      const reversalDraft = async () => {
        const created = await api('POST', workflowUrl + '/reversals', makerToken, {
          operationId: randomUUID(),
          originalJournalId: originalId,
          draft: {
            accountingDate: '2024-07-03',
            reason: 'Full reversal of the isolated historical exchange journal',
          },
        });
        expect(created.statusCode, created.body).toBe(201);
        return approve(await submit(created.json<{ workflow: JournalWorkflowSummary }>().workflow));
      };
      const first = await reversalDraft();
      const secondCandidate = await reversalDraft();
      const reversals = await Promise.all([
        action(first.id, 'post', first.version),
        action(secondCandidate.id, 'post', secondCandidate.version),
      ]);
      expect(reversals.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect(await ledgerVersion()).toBe(initialVersion + 2n);
      const reversal = reversals
        .find((r) => r.statusCode === 200)
        ?.json<{ receipt: JournalPostingReceipt }>();
      expect(reversal?.receipt.lines[0]).toMatchObject({
        baseCredit: '70.0000',
        appliedRate: '7.0000000000',
      });
      await post(await approve(await submit(await createDraft(draft('2024-07-02', '30')))));
      const range = 'from=2024-07-01&to=2024-07-31';
      const accountQuery = ledgerUrl + '/account?' + range + '&accountId=' + expense + '&limit=1';
      const firstPage = await api('GET', accountQuery, makerToken);
      expect(firstPage.statusCode, firstPage.body).toBe(200);
      const firstBody = firstPage.json<AccountLedgerReport>();
      expect(firstBody.ledgerVersion).toBe((initialVersion + 3n).toString());
      expect(firstBody.totals).toEqual({
        opening: '70.0000',
        periodDebit: '30.0000',
        periodCredit: '70.0000',
        closing: '30.0000',
      });
      expect(firstBody.items[0]).toMatchObject({
        accountingDate: '2024-07-02',
        runningBalance: '100.0000',
      });
      const nextUrl = accountQuery + '&cursor=' + encodeURIComponent(firstBody.nextCursor ?? '');
      const secondPage = await api('GET', nextUrl, makerToken);
      expect(secondPage.statusCode, secondPage.body).toBe(200);
      expect(secondPage.json<AccountLedgerReport>().items[0]).toMatchObject({
        accountingDate: '2024-07-03',
        runningBalance: '30.0000',
      });
      expect((await api('GET', nextUrl.replace(expense, asset), makerToken)).statusCode).toBe(409);
      expect(
        (await api('GET', nextUrl.replace('2024-07-31', '2024-07-30'), makerToken)).statusCode,
      ).toBe(409);
      const reader = randomUUID();
      const readerSubject = 'disposable-phase06-report-reader';
      await bindUser(reader, readerSubject, 'external_auditor', primary.id);
      await bindUser(reader, readerSubject, 'company_admin', primary.id);
      const readerToken = await sign(readerSubject, 'aal1');
      const contextPath = workflowUrl + '/' + first.id + '/approval-context';
      const hiddenContext = await api('GET', contextPath, readerToken);
      expect(hiddenContext.statusCode).toBe(404);
      expect(code(hiddenContext)).toBe('JOURNAL_WORKFLOW_NOT_FOUND');
      expect(hiddenContext.json()).not.toHaveProperty('review');
      const readerFirst = await api('GET', accountQuery, readerToken);
      expect(readerFirst.statusCode, readerFirst.body).toBe(200);
      const readerCursor = readerFirst.json<AccountLedgerReport>().nextCursor ?? '';
      expect(readerCursor).toBeTruthy();
      const readerNextUrl = accountQuery + '&cursor=' + encodeURIComponent(readerCursor);
      const beforeRevocation = await ledgerVersion();
      expect(
        (
          await admin.query(
            "UPDATE platform.role_assignments SET status='revoked',revoked_at=now(),revoked_by_user_id=$2 WHERE user_id=$1 AND company_id=$3 AND role_id IN (SELECT id FROM platform.roles WHERE code='external_auditor')",
            [reader, maker, primary.id],
          )
        ).rowCount,
      ).toBe(1);
      expect(code(await api('GET', readerNextUrl, readerToken))).toBe('INSUFFICIENT_PERMISSIONS');
      expect(code(await api('GET', contextPath, readerToken))).toBe('INSUFFICIENT_PERMISSIONS');
      const scopedReader = await runtime.connect();
      try {
        await scopedReader.query('BEGIN READ ONLY');
        await scopedReader.query(
          "SELECT set_config('app.current_scope_level','company',true), set_config('app.current_tenant_id',$1,true), set_config('app.current_company_id',$2,true), set_config('app.current_actor_id',$3,true)",
          [alpha.id, primary.id, reader],
        );
        await expect(
          scopedReader.query('SELECT accounting.journal_approval_context($1,$2)', [
            readerSubject,
            first.id,
          ]),
        ).rejects.toMatchObject({ code: '42501', message: 'INSUFFICIENT_PERMISSIONS' });
      } finally {
        await scopedReader.query('ROLLBACK');
        scopedReader.release();
      }
      expect(await ledgerVersion()).toBe(beforeRevocation);
      const historical = await api(
        'GET',
        ledgerUrl + '/journals?from=2024-04-15&to=2024-04-15&limit=100',
        makerToken,
      );
      expect(historical.statusCode, historical.body).toBe(200);
      expect(
        historical.json<{ items: { id: string; reversesId: string | null }[] }>().items,
      ).toContainEqual(expect.objectContaining({ id: originalId, reversesId: null }));
      const detail = await api('GET', ledgerUrl + '/journals/' + originalId, makerToken);
      expect(
        detail.json<{ lines: { appliedRate: string; baseDebit: string }[] }>().lines[0],
      ).toMatchObject({ appliedRate: '7.0000000000', baseDebit: '70.0000' });
      expect((await api('GET', nextUrl, makerToken, undefined, second.id)).statusCode).toBe(409);
      const legacy = await authorize(command());
      await service.execute(await context(), legacy);
      expect(await ledgerVersion()).toBe(initialVersion + 4n);
      expect(code(await api('GET', nextUrl, makerToken))).toBe('STALE_LEDGER_CURSOR');
      const fresh = await api('GET', accountQuery, makerToken);
      expect(fresh.statusCode, fresh.body).toBe(200);
      const freshCursor = fresh.json<AccountLedgerReport>().nextCursor ?? '';
      expect(freshCursor).toBeTruthy();
      await post(await approve(await submit(await createDraft(draft('2024-07-01', '10')))));
      expect(
        code(
          await api('GET', accountQuery + '&cursor=' + encodeURIComponent(freshCursor), makerToken),
        ),
      ).toBe('STALE_LEDGER_CURSOR');
      const openingOnly = await api(
        'GET',
        accountQuery.replace('2024-07-01', '2024-07-10'),
        makerToken,
      );
      expect(openingOnly.statusCode, openingOnly.body).toBe(200);
      expect(openingOnly.json<AccountLedgerReport>()).toMatchObject({
        items: [],
        totals: {
          opening: '40.0000',
          periodDebit: '0.0000',
          periodCredit: '0.0000',
          closing: '40.0000',
        },
      });

      const own = await api(
        'GET',
        ledgerUrl + '/trial-balance?' + range + '&limit=100',
        makerToken,
      );
      expect(own.statusCode, own.body).toBe(200);
      const trial = own.json<TrialBalanceReport>();
      expect(trial.items.find((row) => row.id === expense)).toMatchObject({
        openingDebit: '70.0000',
        openingCredit: '0.0000',
        periodDebit: '40.0000',
        periodCredit: '70.0000',
        closingDebit: '40.0000',
      });
      const isolated = await api(
        'GET',
        ledgerUrl + '/trial-balance?' + range + '&limit=100',
        makerToken,
        undefined,
        second.id,
      );
      expect(isolated.statusCode, isolated.body).toBe(200);
      expect(isolated.json<TrialBalanceReport>().items.some((row) => row.id === expense)).toBe(
        false,
      );
    });

    it('keeps preparer, approver and executor provenance when the approver is the nominated executor', async () => {
      const clerkId = randomUUID();
      const clerkSubject = 'disposable-phase06-clerk';
      await bindUser(clerkId, clerkSubject, 'accountant', primary.id);
      const clerkToken = await sign(clerkSubject, 'aal2');
      const created = await api('POST', workflowUrl, clerkToken, {
        operationId: randomUUID(),
        draft: validDraft(),
      });
      expect(created.statusCode, created.body).toBe(201);
      const draft = created.json<{ workflow: JournalWorkflowSummary }>().workflow;
      const submitted = await action(draft.id, 'submit', draft.version, clerkToken);
      expect(submitted.statusCode, submitted.body).toBe(200);
      const sent = submitted.json<{ workflow: JournalWorkflowSummary }>().workflow;
      const snap = (await review(sent, makerToken)).review;
      expect(
        code(await action(sent.id, 'approve', sent.version, makerToken, approvalInput(sent, snap))),
      ).toBe('JOURNAL_EXECUTOR_INELIGIBLE');
      const approved = await action(sent.id, 'approve', sent.version, makerToken, {
        ...approvalInput(sent, snap),
        executor: 'approver',
      });
      expect(approved.statusCode, approved.body).toBe(200);
      const result = await post(approved.json<{ workflow: JournalWorkflowSummary }>().workflow);
      const evidenceRows = await scoped(owner, (c) =>
        c.query<{ prepared: string; checker: string; executor: string; postedBy: string }>(
          `
        SELECT p.prepared_by_id AS prepared,p.approved_by_id AS checker,p.executor_id AS executor,j.posted_by_id AS "postedBy"
        FROM accounting.journal_entries j JOIN accounting.posting_authorizations p
          ON (j.tenant_id,j.company_id,j.authorization_id)=(p.tenant_id,p.company_id,p.id)
        WHERE j.id=$1`,
          [result.receipt.journalId],
        ),
      );
      expect(evidenceRows.rows).toEqual([
        { prepared: clerkId, checker: maker, executor: maker, postedBy: maker },
      ]);
    });

    it('retains inactive and closed-period history and reports aggregate amounts wider than a stored line', async () => {
      const asset = randomUUID();
      const expense = randomUUID();
      await admin.query(
        `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
        VALUES ($1,$3,$4,'PHASE06-WIDE-ASSET','Synthetic wide aggregate asset','asset','current_asset','debit',true,now()),
          ($2,$3,$4,'PHASE06-WIDE-EXP','Synthetic wide aggregate expense','expense','operating_expense','debit',true,now())`,
        [asset, expense, alpha.id, primary.id],
      );
      const draft = validDraft('2024-07-29', '9999999999999999');
      for (const invert of [false, false, true, true]) {
        const withAccounts = {
          ...draft,
          lines: draft.lines.map((line, index) => ({
            ...line,
            accountId: index === 0 ? expense : asset,
            direction: invert ? (index === 0 ? 'credit' : 'debit') : line.direction,
          })),
        };
        await post(await approve(await submit(await createDraft(withAccounts))));
      }
      await scoped(runtime, async (c) => {
        await c.query("UPDATE accounting.accounts SET status='inactive' WHERE id=$1", [expense]);
        await c.query(
          "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=$2 WHERE id=$1",
          [july, maker],
        );
      });
      const from = 'from=2024-07-29&to=2024-07-29';
      const response = await api(
        'GET',
        ledgerUrl + '/trial-balance?' + from + '&limit=100',
        makerToken,
      );
      expect(response.statusCode, response.body).toBe(200);
      const { items, totals } = response.json<TrialBalanceReport>();
      expect(items.find((row) => row.id === expense)).toMatchObject({
        status: 'inactive',
        openingDebit: '0.0000',
        closingDebit: '0.0000',
        closingCredit: '0.0000',
        periodDebit: '19999999999999998.0000',
        periodCredit: '19999999999999998.0000',
      });
      expect(totals.periodDebit).toBe('39999999999999996.0000');
      expect(totals.periodCredit).toBe('39999999999999996.0000');
      const accountResult = await api(
        'GET',
        ledgerUrl + '/account?' + from + '&accountId=' + expense,
        makerToken,
      );
      expect(accountResult.statusCode, accountResult.body).toBe(200);
      expect(accountResult.json<AccountLedgerReport>().items).toHaveLength(4);
    });

    it('reports retained legacy control balances without inventing ticket open items', async () => {
      await admin.query(`INSERT INTO platform.role_permissions(role_id,permission_id)
        SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p
        WHERE r.code='senior_accountant' AND r.is_system AND p.code='travel.reporting.read'
        ON CONFLICT DO NOTHING`);
      const rows = await admin.query<{ balance: string }>(
        `SELECT sum(base_debit-base_credit)::text AS balance FROM accounting.journal_lines
          WHERE (tenant_id,company_id,account_id)=($1,$2,$3)`,
        [alpha.id, primary.id, accounts.receivable],
      );
      expect(rows.rows[0]?.balance).toBe('1000.0000');
      const result = await api(
        'GET',
        '/api/v1/travel/ticketing/reports/dashboard?asOf=2024-07-31&from=2024-04-01&to=2024-07-31',
        makerToken,
      );
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json<TicketDashboard>()).toMatchObject({
        complete: false,
        customerReceivables: '0',
        receivables: [],
        reconciliation: { arGl: '1000.0000', arDifference: '1000.0000' },
      });
      // Register the parties in this historical company without manufacturing any open items.
      const customer = randomUUID(),
        supplier = randomUUID();
      await admin.query(
        `INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days)
        VALUES ($1,$3,$4,'direct','HIST-C','Historical fixture customer',0),
               ($2,$3,$4,'supplier','HIST-S','Historical fixture supplier',0)`,
        [customer, supplier, alpha.id, primary.id],
      );
      const limitedSubject = 'synthetic-legacy-report-reader';
      await bindUser(randomUUID(), limitedSubject, 'company_admin', primary.id);
      await admin.query(`INSERT INTO platform.role_permissions(role_id,permission_id)
        SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p
        WHERE r.code='company_admin' AND r.is_system AND p.code='travel.reporting.read'
        ON CONFLICT DO NOTHING`);
      const limitedToken = await sign(limitedSubject, 'aal2');
      const dates = '?asOf=2024-07-31&from=2024-04-01&to=2024-07-31';
      const reference = result.json<TicketDashboard>();
      for (const [reader, token] of [
        ['ledger', makerToken],
        ['restricted', limitedToken],
      ] as const) {
        for (const [route, side] of [
          ['reports/dashboard', 'receivable'],
          ['reports/receivables', 'receivable'],
          ['reports/payables', 'payable'],
          ['statements/' + customer, 'receivable'],
          ['statements/' + supplier, 'payable'],
        ] as const) {
          const started = performance.now();
          const response = await api('GET', '/api/v1/travel/ticketing/' + route + dates, token);
          const data = response.json<TicketDashboard & TicketStatement & { code?: string }>();
          process.stdout.write(
            JSON.stringify({
              event: 'historical_report',
              reader,
              route: route.split('/')[0] === 'statements' ? 'statement-' + side : route,
              status: response.statusCode,
              code: data.code,
              correlation: response.headers['x-correlation-id'],
              elapsedMs: Math.round(performance.now() - started),
              company: primary.id,
              asOf: '2024-07-31',
              version: data.version,
              side,
              book:
                response.statusCode === 200
                  ? (route === 'reports/dashboard' ? data.debtCoverage[side] : data.sideCoverage)
                      .book
                  : undefined,
              rawReceivable: rows.rows[0]?.balance,
            }) + '\n',
          );
          expect(response.statusCode, response.body).toBe(200);
          expect(data.version).toBe(reference.version);
          const coverage =
            route === 'reports/dashboard' ? data.debtCoverage[side] : data.sideCoverage;
          expect(coverage.book).toBe(
            reader === 'restricted' ? null : reference.debtCoverage[side].book,
          );
          expect(coverage.ticket).toMatch(/^0(?:\.0+)?$/);
          if (route.startsWith('statements/')) {
            expect(data.entries).toEqual([]);
            expect(data.closing).toMatch(/^0(?:\.0+)?$/);
          } else if (route !== 'reports/dashboard') expect(data.items).toEqual([]);
        }
      }
      // A new one-client pool pins both cleanup checks to a single restricted backend.
      const restrictedUrl = runtime.options.connectionString;
      if (!container || !restrictedUrl)
        throw new Error('Missing owned restricted PostgreSQL connection');
      const isolated = testPool(restrictedUrl, 'phase08-report-cleanup');
      const client = await isolated.connect();
      const state = async () => {
        const result = (
          await client.query<{
            pid: number;
            role: string;
            loops: string;
            jit: string;
            company: string | null;
            tenant: string | null;
            isolation: string;
          }>(`SELECT pg_backend_pid() AS pid,current_user AS role,current_setting('enable_nestloop') AS loops,
        current_setting('jit') AS jit,nullif(current_setting('app.current_company_id',true),'') AS company,
        nullif(current_setting('app.current_tenant_id',true),'') AS tenant,current_setting('transaction_isolation') AS isolation`)
        ).rows[0];
        if (!result) throw new Error('Missing backend state');
        return result;
      };
      const before = await state();
      const begin = async (company: string) => {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await client.query(
          `SELECT set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),
          set_config('app.current_actor_id',$3,true),set_config('app.current_scope_level','company',true),
          set_config('enable_nestloop','off',true),set_config('jit','off',true)`,
          [alpha.id, company, maker],
        );
      };
      try {
        expect(before.role).toBe('erp_app_runtime');
        await begin(primary.id);
        expect(await state()).toMatchObject({
          pid: before.pid,
          loops: 'off',
          jit: 'off',
          isolation: 'repeatable read',
          company: primary.id,
        });
        for (const [view, id] of [
          ['dashboard', null],
          ['receivables', null],
          ['payables', null],
          ['statement', customer],
          ['statement', supplier],
        ] as const) {
          const when = performance.now();
          const raw = await client.query<{ r: TicketDashboard & TicketStatement }>(
            `SELECT travel.ticketing_read($1,'aal2',$2,$3::uuid,$4::jsonb) AS r`,
            [
              subject,
              view,
              id,
              JSON.stringify({
                asOf: '2024-07-31',
                from: '2024-04-01',
                to: '2024-07-31',
                includeCash: true,
              }),
            ],
          );
          expect(raw.rows[0]?.r.version).toBe(reference.version);
          process.stdout.write(
            JSON.stringify({
              event: 'historical_sql',
              pid: before.pid,
              view,
              partyKind: id === supplier ? 'supplier' : id === customer ? 'customer' : null,
              elapsedMs: Math.round(performance.now() - when),
              queryCount: 1,
              version: reference.version,
              company: primary.id,
            }) + '\n',
          );
        }
        await client.query('COMMIT');
        expect(await state()).toEqual(before);
        await begin(primary.id);
        const sleeper = client.query('SELECT pg_sleep(8)').then(
          () => null,
          (err: unknown) => err,
        );
        await vi.waitFor(async () => {
          const waiting = await admin.query(
            "SELECT wait_event FROM pg_stat_activity WHERE pid=$1 AND application_name='phase08-report-cleanup'",
            [before.pid],
          );
          expect(waiting.rows[0]?.wait_event).toBe('PgSleep');
        });
        await admin.query('SELECT pg_cancel_backend($1)', [before.pid]);
        expect(await sleeper).toMatchObject({ code: '57014' });
        await client.query('ROLLBACK');
        expect(await state()).toEqual(before);
        await begin(second.id);
        const other = await client.query<{ r: TicketDashboard }>(
          `SELECT travel.ticketing_read($1,'aal2','dashboard',NULL,$2::jsonb) AS r`,
          [
            subject,
            JSON.stringify({
              asOf: '2024-07-31',
              from: '2024-04-01',
              to: '2024-07-31',
              includeCash: true,
            }),
          ],
        );
        expect(other.rows[0]?.r.companyId).toBe(second.id);
        await client.query('COMMIT');
        expect(await state()).toEqual(before);
        process.stdout.write(
          JSON.stringify({
            event: 'report_connection_cleanup',
            before,
            after: await state(),
            cancelState: '57014',
            secondCompany: second.id,
          }) + '\n',
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      const lock = await admin.connect();
      const path =
        '/api/v1/travel/ticketing/reports/dashboard?asOf=2024-07-31&from=2024-04-01&to=2024-07-31';
      try {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE finance.ticket_open_items IN ACCESS EXCLUSIVE MODE');
        const interrupted = await api('GET', path, makerToken);
        expect(interrupted.statusCode, interrupted.body).toBe(503);
        expect(interrupted.json()).toMatchObject({ code: 'TICKET_READ_INTERRUPTED' });
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      for (const route of [
        'reports/receivables',
        'reports/payables',
        'statements/' + customer,
        'statements/' + supplier,
      ]) {
        const recovered = await api('GET', '/api/v1/travel/ticketing/' + route + dates, makerToken);
        expect(recovered.statusCode, recovered.body).toBe(200);
        const page = recovered.json<TicketStatement>();
        const side =
          route === 'reports/payables' || route.endsWith(supplier) ? 'payable' : 'receivable';
        expect(page.version).toBe(reference.version);
        expect(page.sideCoverage).toEqual(reference.debtCoverage[side]);
        expect(route.startsWith('statements/') ? page.entries : page.items).toEqual([]);
        process.stdout.write(
          JSON.stringify({
            event: 'after_lock_release',
            route: route.startsWith('statements') ? 'statement-' + side : route,
            status: 200,
            version: page.version,
            book: page.sideCoverage.book,
          }) + '\n',
        );
      }
      const recovered = await api('GET', path, makerToken);
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect(recovered.json<TicketDashboard>().reconciliation).toEqual(
        result.json<TicketDashboard>().reconciliation,
      );
    });
  });
});
