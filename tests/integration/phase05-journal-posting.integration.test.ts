import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { postingCommandSchema, type PostingCommandInput } from '@erp/accounting-engine';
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
import type { DatabaseLifecycleService } from '../../apps/api/src/core/database/database-lifecycle.service';
import { startDisposablePostgres } from './disposable-postgres';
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
    app = await createApiApplication({
      envOverrides: {
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        OTEL_SERVICE_NAME: benchmarkApplicationName,
        DATABASE_POOL_MAX: '10',
        SWAGGER_ENABLED: 'false',
        DATABASE_URL: runtimeUrl,
        SUPABASE_URL: 'https://phase05-test.invalid',
        SUPABASE_AUTH_ISSUER: evidence.issuer,
        SUPABASE_AUTH_AUDIENCE: evidence.audience,
        MFA_ENFORCEMENT_MODE: 'enforced',
        INVITATION_DELIVERY_MODE: 'local_capture',
      },
    });
    await app.init();
    service = app.get(JournalPostingService);
    actualContext = await context();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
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
      .sort();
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
            }),
          );
          const sample = commands[0];
          if (!sample) throw new Error('Missing benchmark approval sample');
          await scoped(
            owner,
            async (c) => {
              const effect = await previewEffect(c, sample);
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
        post: (input: PostingCommandInput) => service.execute(ctx, input),
      };
    };
    await runPhase05PostingBenchmark(admin, [
      makeCompany(actualContext, accounts.rent, accounts.cash, 'MYR'),
      makeCompany(await context(second.id), secondRent, secondCash, 'SGD'),
    ]);
  }, 120_000);
});
