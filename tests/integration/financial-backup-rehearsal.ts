import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_POSTGRES_SCHEMAS, createManagedPgPool } from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { PoolClient } from 'pg';
import { expect } from 'vitest';

const diagnosticIdentitySql =
  "SELECT json_build_object('database',current_database(),'role',current_user) AS identity";

export async function recordPhase04ANativeIdentity(
  container: StartedPostgreSqlContainer,
  database: string,
  stage: string,
) {
  if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS !== '1') return;
  const outcome = await container.exec([
    'psql',
    '-XAtq',
    '-U',
    'postgres',
    '-d',
    database,
    '-c',
    diagnosticIdentitySql,
  ]);
  process.stdout.write(
    JSON.stringify({
      event: 'phase04a-fixture-identity',
      stage,
      containerId: container.getId(),
      transport: 'container-native',
      exitCode: outcome.exitCode,
      identity: outcome.exitCode === 0 ? JSON.parse(outcome.output.trim()) : undefined,
    }) + '\n',
  );
}

export async function recordPhase04ARoutedIdentity(
  container: StartedPostgreSqlContainer,
  client: Pick<PoolClient, 'query'>,
  stage: string,
) {
  if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS !== '1') return;
  const identity = (
    await client.query<{ identity: { database: string; role: string } }>(diagnosticIdentitySql)
  ).rows[0]?.identity;
  process.stdout.write(
    JSON.stringify({
      event: 'phase04a-fixture-identity',
      stage,
      containerId: container.getId(),
      transport: 'fixture-pg-client',
      identity,
    }) + '\n',
  );
}

const RESTORED_DATABASE = 'travel_erp_phase04a_restored';
const ERP_ARCHIVE = '/tmp/erp-schemas.dump';
const HISTORY_ARCHIVE = '/tmp/prisma-history.dump';
const schemas = [...APPROVED_POSTGRES_SCHEMAS];

interface CatalogEntry {
  schema_name: string;
  object_name: string;
  kind: string;
  definition: string;
}

// Anchor UNION definitions to text. PostgreSQL's name type truncates DDL at 63 bytes.
export const catalogSql = `
  WITH base_tables AS (
    SELECT c.oid, n.nspname AS schema_name, c.relname AS object_name, c.relowner,
      c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND (n.nspname=ANY($1::text[])
      OR (n.nspname='public' AND c.relname='_prisma_migrations'))
  ), manifest AS (
    SELECT 'schema' AS kind, nspname AS schema_name, nspname AS object_name,
      pg_get_userbyid(nspowner)::text AS definition FROM pg_namespace WHERE nspname=ANY($1::text[])
    UNION ALL
    SELECT 'table', schema_name, object_name,
      concat_ws(',', pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity)
      FROM base_tables
    UNION ALL
    SELECT 'index', schemaname, indexname, indexdef
      FROM pg_indexes WHERE schemaname=ANY($1::text[]) OR
        (schemaname='public' AND tablename='_prisma_migrations')
    UNION ALL
    SELECT 'constraint', t.schema_name, c.conname, pg_get_constraintdef(c.oid)
      FROM pg_constraint c JOIN base_tables t ON t.oid=c.conrelid
    UNION ALL
    SELECT 'policy', p.schemaname, p.policyname, to_jsonb(p)::text
      FROM pg_policies p WHERE schemaname=ANY($1::text[])
    UNION ALL
    SELECT 'function', n.nspname, p.proname,
      concat_ws(E'\\n', pg_get_userbyid(p.proowner), pg_get_functiondef(p.oid))
      FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname=ANY($1::text[])
    UNION ALL
    SELECT 'trigger', t.schema_name, g.tgname, pg_get_triggerdef(g.oid)
      FROM pg_trigger g JOIN base_tables t ON t.oid=g.tgrelid WHERE NOT g.tgisinternal
    UNION ALL
    SELECT 'table-grant', t.schema_name, t.object_name,
      concat_ws(',', r.rolname, p.privilege, has_table_privilege(r.oid,t.oid,p.privilege))
      FROM base_tables t
      CROSS JOIN pg_roles r
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(privilege)
      WHERE r.rolname IN ('erp_app_runtime','anon','authenticated')
    UNION ALL
    SELECT 'schema-grant', n.nspname, n.nspname,
      concat_ws(',', r.rolname, has_schema_privilege(r.oid,n.oid,'USAGE'),has_schema_privilege(r.oid,n.oid,'CREATE'))
      FROM pg_namespace n CROSS JOIN pg_roles r
      WHERE n.nspname=ANY($1::text[]) AND r.rolname IN ('erp_app_runtime','anon','authenticated')
    UNION ALL
    SELECT 'function-grant', n.nspname, p.proname,
      concat_ws(',', pg_get_function_identity_arguments(p.oid),r.rolname,has_function_privilege(r.oid,p.oid,'EXECUTE'))
      FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid CROSS JOIN pg_roles r
      WHERE n.nspname=ANY($1::text[]) AND r.rolname IN ('erp_app_runtime','anon','authenticated')
  )
  SELECT * FROM manifest ORDER BY kind,schema_name,object_name,definition`;

// PostgreSQL may render a CHECK differently after reading its own pg_dump DDL
// (for example, array casts and nested AND expressions). Validate the restored
// text against one independent reparse of the complete original constraint.
async function expectedRestoredCheck(client: PoolClient, original: CatalogEntry) {
  const table = await client.query<{ sql_name: string }>(
    `SELECT format('%I.%I', n.nspname, t.relname) AS sql_name
     FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1 AND c.conname = $2 AND c.contype = 'c'`,
    [original.schema_name, original.object_name],
  );
  const relation = table.rows[0];
  if (table.rows.length !== 1 || !relation) throw new Error('Ambiguous restore check owner');
  // The identifier is quoted by pg_catalog. The DDL is pg_get_constraintdef
  // from the owned, read-only source snapshot. Neither contains request data.
  await client.query('CREATE TEMP TABLE restore_check_shape (LIKE ' + relation.sql_name + ')');
  try {
    await client.query(
      'ALTER TABLE pg_temp.restore_check_shape ADD CONSTRAINT expected_check ' +
        original.definition,
    );
    const parsed = await client.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conrelid='pg_temp.restore_check_shape'::regclass AND conname='expected_check'`,
    );
    const row = parsed.rows[0];
    if (!row) throw new Error('Missing reparsed source constraint');
    return row.definition;
  } finally {
    await client.query('DROP TABLE pg_temp.restore_check_shape');
  }
}

// pg_dump emits a flat AND list when the policy's original SQL used a row
// comparison. Reparse the original WITH CHECK on a temporary shape and
// compare every field of the resulting policy, including roles and command.
async function restoredBankPolicy(client: PoolClient, source: string) {
  const policy = JSON.parse(source) as { tablename: string; cmd: string; with_check: string };
  if (policy.tablename !== 'bank_review_controls' || policy.cmd !== 'INSERT' || !policy.with_check)
    throw Error('Unexpected source bank policy');
  await client.query('CREATE TEMP TABLE bank_review_controls (LIKE finance.bank_review_controls)');
  try {
    // The expression comes from the disposable read-only catalog snapshot.
    await client.query(
      'CREATE POLICY restored_check ON pg_temp.bank_review_controls FOR INSERT WITH CHECK (' +
        policy.with_check +
        ')',
    );
    const parsed = await client.query<{ definition: string }>(
      `SELECT jsonb_set($1::jsonb,'{with_check}',to_jsonb(p.with_check))::text AS definition
       FROM pg_policies p JOIN pg_namespace n ON n.nspname=p.schemaname
       WHERE n.oid=pg_my_temp_schema() AND p.tablename='bank_review_controls'
         AND p.policyname='restored_check'`,
      [source],
    );
    const row = parsed.rows[0];
    if (!row) throw Error('Temporary bank policy missing');
    return row.definition;
  } finally {
    await client.query('DROP TABLE pg_temp.bank_review_controls');
  }
}

export async function assertRestoredCatalog(
  destination: PoolClient,
  sourceCatalog: CatalogEntry[],
  restoredCatalog: CatalogEntry[],
) {
  const expectedCatalog: CatalogEntry[] = [];
  for (const [index, original] of sourceCatalog.entries()) {
    const restored = restoredCatalog[index];
    if (
      original.kind === 'constraint' &&
      original.definition.startsWith('CHECK (') &&
      restored?.kind === original.kind &&
      restored.schema_name === original.schema_name &&
      restored.object_name === original.object_name &&
      restored.definition !== original.definition
    ) {
      const definition = await expectedRestoredCheck(destination, original);
      expectedCatalog.push({ ...original, definition });
    } else if (
      original.kind === 'policy' &&
      original.schema_name === 'finance' &&
      original.object_name === 'bank_control_append' &&
      restored?.kind === original.kind &&
      restored.schema_name === original.schema_name &&
      restored.object_name === original.object_name &&
      restored.definition !== original.definition
    ) {
      const definition = await restoredBankPolicy(destination, original.definition);
      expectedCatalog.push({ ...original, definition });
    } else {
      expectedCatalog.push(original);
    }
  }
  expect(restoredCatalog).toEqual(expectedCatalog);
}

// Exercise the same comparator used for the restored application database.
// All DDL is rolled back on this disposable destination.
export async function checkComparatorControls(client: PoolClient) {
  await client.query('BEGIN');
  try {
    await client.query(`CREATE SCHEMA restore_probe;
      CREATE TABLE restore_probe.environment (mode varchar(20),
        CONSTRAINT environment_mode CHECK (mode IN ('sandbox','production')));
      ALTER TABLE restore_probe.environment ENABLE ROW LEVEL SECURITY;
      ALTER TABLE restore_probe.environment FORCE ROW LEVEL SECURITY`);
    const snapshot = async () =>
      (await client.query<CatalogEntry>(catalogSql, [['restore_probe']])).rows;
    const original = await snapshot();
    const check = original.find(
      (entry) => entry.kind === 'constraint' && entry.object_name === 'environment_mode',
    );
    if (!check) throw new Error('Missing source CHECK fixture');
    await client.query('ALTER TABLE restore_probe.environment DROP CONSTRAINT environment_mode');
    await client.query(
      'ALTER TABLE restore_probe.environment ADD CONSTRAINT environment_mode ' + check.definition,
    );
    await assertRestoredCatalog(client, original, await snapshot());
    for (const [kind, ddl] of [
      [
        'constraint',
        "ALTER TABLE restore_probe.environment DROP CONSTRAINT environment_mode, ADD CONSTRAINT environment_mode CHECK (mode IN ('sandbox','retired'))",
      ],
      ['constraint', 'ALTER TABLE restore_probe.environment DROP CONSTRAINT environment_mode'],
      ['table-grant', 'GRANT SELECT ON restore_probe.environment TO erp_app_runtime'],
      ['table', 'ALTER TABLE restore_probe.environment NO FORCE ROW LEVEL SECURITY'],
    ] as const) {
      await client.query('SAVEPOINT control');
      await client.query(ddl);
      const changed = await snapshot();
      expect(changed.filter((entry) => entry.kind === kind)).not.toEqual(
        original.filter((entry) => entry.kind === kind),
      );
      await expect(assertRestoredCatalog(client, original, changed)).rejects.toThrow(
        expect.objectContaining({ name: 'AssertionError' }),
      );
      await client.query('ROLLBACK TO SAVEPOINT control');
    }
  } finally {
    await client.query('ROLLBACK');
  }
}

export async function dataManifest(client: PoolClient) {
  const tables = await client.query<{ sql_name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS sql_name
      FROM pg_tables WHERE schemaname=ANY($1::text[])
        OR (schemaname='public' AND tablename='_prisma_migrations')
      ORDER BY sql_name`,
    [schemas],
  );
  const manifest: Record<string, unknown> = {};
  for (const { sql_name } of tables.rows) {
    // sql_name is composed from pg_catalog with format('%I.%I'), never from external input.
    const table = await client.query(
      `SELECT count(*)::int AS rows, md5(coalesce(string_agg(value, chr(10) ORDER BY value), '')) AS digest
         FROM (SELECT to_jsonb(t)::text AS value FROM ${sql_name} t) records`,
    );
    manifest[sql_name] = table.rows[0];
  }
  return manifest;
}

async function runInContainer(
  container: StartedPostgreSqlContainer,
  args: string[],
): Promise<string> {
  const result = await container.exec(args);
  if (result.exitCode !== 0) {
    throw new Error(
      `${args[0] ?? 'Docker command'} exited ${String(result.exitCode)}: ${result.output}`,
    );
  }
  return result.output;
}

export async function rehearseErpBackupRestore(
  container: StartedPostgreSqlContainer,
  runtime: string,
  tenantId: string,
  companyId: string,
  migrationsPath: string,
  bootstrapSql: string,
): Promise<void> {
  const base = new URL(container.getConnectionUri());
  const sourceDatabase = base.pathname.slice(1);
  const restored = new URL(base);
  restored.pathname = `/${RESTORED_DATABASE}`;
  const restoredRuntime = new URL(runtime);
  restoredRuntime.pathname = restored.pathname;
  const options = {
    environment: 'test' as const,
    maxConnections: 1,
    connectTimeoutMs: 5_000,
    applicationName: 'phase04a-backup-restore',
  };
  const sourcePool = createManagedPgPool({ ...options, connectionString: base.href });
  const restoredPool = createManagedPgPool({ ...options, connectionString: restored.href });
  const runtimePool = createManagedPgPool({ ...options, connectionString: restoredRuntime.href });
  const snapshot = await sourcePool.connect();
  try {
    await snapshot.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const sourceRole = await snapshot.query(
      "SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname IN ('erp_app_runtime','erp_migrator') ORDER BY rolname",
    );
    expect(sourceRole.rows).toEqual([
      { rolname: 'erp_app_runtime', rolbypassrls: false, rolsuper: false },
      { rolname: 'erp_migrator', rolbypassrls: false, rolsuper: false },
    ]);
    const snap = await snapshot.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    const snapshotId = snap.rows[0]?.id;
    if (!snapshotId) throw new Error('Could not export the source snapshot');
    const dump = [
      'pg_dump',
      '-U',
      'postgres',
      '-d',
      sourceDatabase,
      '--format=custom',
      '--strict-names',
      `--snapshot=${snapshotId}`,
    ];
    await runInContainer(container, [
      ...dump,
      ...schemas.map((schema) => `--schema=${schema}`),
      '--file=' + ERP_ARCHIVE,
    ]);
    await runInContainer(container, [
      ...dump,
      '--table=public._prisma_migrations',
      '--file=' + HISTORY_ARCHIVE,
    ]);
    const erpToc = await runInContainer(container, ['pg_restore', '--list', ERP_ARCHIVE]);
    expect(erpToc).toMatch(/TABLE DATA.*accounting accounts/);
    expect(erpToc).toMatch(/ROW SECURITY.*accounting accounts/);
    const exceptionTables = [
      'exception_activity',
      'exception_cases',
      'exception_policy_settings',
      'exception_reminders',
      'exception_scans',
    ];
    for (const table of exceptionTables) {
      expect(erpToc).toMatch(new RegExp('TABLE DATA.*business ' + table + ' '));
      expect(erpToc).toMatch(new RegExp('ROW SECURITY.*business ' + table + ' '));
    }
    const historyToc = await runInContainer(container, ['pg_restore', '--list', HISTORY_ARCHIVE]);
    expect(historyToc).toMatch(/TABLE DATA.*public _prisma_migrations/);

    const sourceCatalog = (await snapshot.query<CatalogEntry>(catalogSql, [schemas])).rows;
    const sourceData = await dataManifest(snapshot);
    for (const object_name of exceptionTables) {
      expect(sourceCatalog).toContainEqual({
        kind: 'table',
        schema_name: 'business',
        object_name,
        definition: 'erp_migrator,t,t',
      });
      for (const role of ['erp_app_runtime', 'anon', 'authenticated']) {
        expect(sourceCatalog).toContainEqual({
          kind: 'table-grant',
          schema_name: 'business',
          object_name,
          definition: role + ',SELECT,f',
        });
      }
    }
    await snapshot.query('COMMIT');
    await runInContainer(container, ['createdb', '-U', 'postgres', RESTORED_DATABASE]);
    await recordPhase04ANativeIdentity(container, RESTORED_DATABASE, 'restore-created');
    await restoredPool.query(bootstrapSql);
    await recordPhase04ARoutedIdentity(container, restoredPool, 'restore-bootstrapped');
    for (const archive of [ERP_ARCHIVE, HISTORY_ARCHIVE]) {
      await runInContainer(container, [
        'pg_restore',
        '-U',
        'postgres',
        '-d',
        RESTORED_DATABASE,
        '--exit-on-error',
        archive,
      ]);
    }

    const destination = await restoredPool.connect();
    try {
      const restoredCatalog = (await destination.query<CatalogEntry>(catalogSql, [schemas])).rows;
      await assertRestoredCatalog(destination, sourceCatalog, restoredCatalog);
      expect(await dataManifest(destination)).toEqual(sourceData);
      await checkComparatorControls(destination);
    } finally {
      destination.release();
    }
    const history = await restoredPool.query(
      'SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied FROM public._prisma_migrations ORDER BY migration_name',
    );
    const directories = readdirSync(migrationsPath, { withFileTypes: true })
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .sort();
    // Pin the ordered release manifest independently of the restored migration history.
    expect(directories).toEqual([
      '20261128073000_phase02_init_schemas_and_platform',
      '20261128073100_phase02_rls_helpers_and_grants',
      '20261128090000_phase03_identity_org_rbac_audit',
      '20261128090100_phase03_identity_rls_helpers_and_grants',
      '20261128110000_phase03a_iam_security_hardening',
      '20261129040000_phase04_financial_config_calendar_coa',
      '20261129040100_phase04_financial_rls_triggers_and_grants',
      '20261129040200_phase04a_financial_integrity_hardening',
      '20261129040300_phase04a_mapped_account_and_calendar_integrity',
      '20261129050000_phase05_journal_and_posting_evidence',
      '20261129050100_phase05_posting_integrity_and_gateway',
      '20261129050200_phase05a_bind_approved_effect_and_evidence',
      '20261129060000_phase06_manual_workflow_ledger',
      '20261129070000_phase07_workflow_approval_projection',
      '20261130080000_phase08_ticketing_and_collections',
      '20261130133000_phase08_master_entry',
      '20261130155000_phase08_ticket_compare',
      '20261130170000_phase08_sale_receipt_register',
      '20261130180000_sabre_imports',
      '20261130191000_sabre_ens',
      '20261130203000_sabre_iur',
      '20261130214000_ticket_refunds',
      '20261130223000_ticket_refund_compare',
      '20261201010000_contra_vouchers',
      '20261201030000_voucher_suite',
      '20261201050000_receive_vouchers',
      '20261201060000_tax_invoice_drafts',
      '20261201070000_cheque_register',
      '20261201080000_cash_customer_report',
      '20261201090000_master_entry_catalog',
      '20261201091000_master_party_profiles',
      '20261201092000_asset_master_register',
      '20261201100000_workspace_event_catalog',
      '20261201113000_company_portal_settings',
      '20261202010000_ticket_supplier_settlement',
      '20261202020000_supplier_payment_corrections',
      '20261202030000_company_cash_book_coverage',
      '20261202040000_trade_debt_reconciliation',
      '20261202050000_bsp_evidence',
      '20261203010000_bsp_review_commands',
      '20261203020000_daily_collections',
      '20261203030000_operational_staff_handoff',
      '20261203040000_bsp_receiver_coordination',
      '20261205010000_receipt_register_visibility',
      '20261205020000_daily_ticket_issuance',
      '20261205030000_exception_management',
      '20261205040000_exception_detectors',
      '20261205050000_exception_coverage',
      '20261205060000_exception_disposition',
      '20261205070000_exception_bsp_parity',
      '20261206080000_ticket_operating_branch',
      '20261206090000_refund_rule_proposal',
      '20261206100000_refund_settlement',
      '20261206110000_dashboard_sales_insights',
      '20261207090000_finance_refund_rule_review',
      '20261207100000_refund_officer_and_grant_expiry',
      '20261207100100_refund_approval_basis',
      '20261207110000_hq_directory_rehearsal',
      '20261207120000_hq_sale_draft_supplier',
      '20261208050000_master_entry_save_assurance',
      '20261208120000_record_ticket_sale_receipt',
      '20261208130000_receipt_register_pending_visibility',
      '20261208140000_ticket_sale_contact_phone',
      '20261208150000_confirmed_ticket_sale_posting',
      '20261209000000_workspace_authenticator_settings',
      '20261210000000_asset_register_search',
      '20261210010000_cash_customer_profiles',
      '20261210020000_post_confirmed_sale_collection',
      '20261210030000_account_groups',
      '20261210040000_flat_account_subgroups',
      '20261210050000_protect_fiscal_year_calendar_edits',
      '20261213000000_company_calendar',
      '20261213000100_calendar_company_permission_scope',
      '20261213000200_calendar_staff_lookup',
      '20261213000300_calendar_delivery_lease',
      '20261213000400_calendar_due_time',
      '20261213000500_calendar_payable_links',
      '20261213000600_receipt_exchange_rates',
      '20261214010100_report_read_efficiency',
      '20261214010200_calendar_reliability',
      '20261214010300_receipt_collection_guard',
      '20261214010400_calendar_reminder_offsets',
      '20261214010500_direct_voucher_posting',
      '20261214010600_company_section_access',
      '20261214010700_owner_managed_posting',
      '20261215010000_platform_subscriptions',
      '20261215020000_local_subscription_test_window',
      '20261215030000_malaysian_subscriber_administrator',
      '20261215040000_subscription_operations',
      '20261215050000_company_editions',
      '20261215070000_refund_dashboard_link',
      '20261216010000_subscriber_capacity_controls',
      '20261216020000_subscriber_settings',
      '20261216030000_subscriber_operator_controls',
      '20261216040000_period_close_review',
      '20261216050000_ticket_change_drafts',
      '20261216060000_agent_advance_drafts',
      '20261216070000_bank_review_revisions',
      '20261216080000_payment_approvals',
      '20261216090000_payroll_workflow',
      '20261217090000_payroll_period_context',
      '20261217120000_service_vouchers',
      '20261217130000_calendar_company_timezone',
      '20261217140000_local_transaction_assurance',
      '20261217150000_approval_fallback_retry',
      '20261219090000_supplier_source_links',
      '20261219120000_receipt_corrections',
      '20261219140000_local_receipt_adjustments',
      '20261219160000_staff_branch_access',
      '20261219170000_operating_branch_scope',
      '20261219190000_payroll_advances',
      '20261221033000_private_mail_history',
      '20261221050000_subscription_mail_window',
      '20261221122000_branch_lookup_plans',
      '20261222123500_staff_chat',
      '20261222133500_staff_groups',
      '20261222142500_staff_support',
      '20261222150000_local_support_operator',
      '20261222162000_sales_buyer_counts',
      '20261222173000_local_brief',
      '20261222175500_local_brief_identity',
      '20261222195000_local_seri_history',
      '20261222210000_receipt_ticket_services',
      '20261223100000_receipt_booking_details',
      '20261223103000_receipt_country_lookup',
      '20261223120000_release_receipt_booking_helper',
      '20261223130000_receipt_ancillary',
      '20261223131000_receipt_ancillary_balances',
      '20261223132000_ancillary_supplier_recovery',
      '20261223170000_receipt_payment_corrections',
      '20261223180000_receipt_phone_scope',
      '20261223190000_exception_linked_sale',
      '20261224180000_receipt_combined_edit',
      '20261224200000_multi_source_print',
      '20261224220000_receipt_source_corrections',
      '20261224230000_paid_supplier_receipt_corrections',
      '20261224233000_supplier_payment_branch_authority',
      '20261225010000_receipt_billing_and_purchases',
      '20261225020000_receipt_refund_workbench',
      '20261225021000_refund_lookup_plans',
      '20261225030000_party_control_accounts',
      '20261226130000_local_correspondence',
      '20261226150000_flown_statement',
      '20261226170000_receipt_groups',
      '20261226180000_group_receipt_mail',
      '20261226190000_ticket_source_readiness',
      '20261226200000_receipt_pricing',
      '20261227110000_route_agency_fees',
      '20261227153000_payroll_review_routing',
      '20261228110000_regular_expenses',
      '20261229100000_expense_workspace',
      '20261230120000_business_controls',
      '20261231100000_party_credits',
      '20261231120000_credit_receipt_evidence',
      '20261231140000_credit_payback_trace',
      '20261231160000_receive_money_split',
      '20261231170000_pay_money_split',
      '20270101010000_client_workspaces',
      '20270101020000_agent_centre',
      '20270101020100_agent_centre_scope',
      '20270101020200_agent_centre_staff',
      '20270101030000_supplier_centre',
      '20270101040000_customer_centre',
      '20270101050000_supplier_distribution',
      '20270101060000_ticket_sourcing',
      '20270101070000_company_owner',
      '20270101071000_subscription_seat_breakdown',
      '20270101071500_owner_voucher_routing',
      '20270101072000_company_scale_reads',
      '20270101080000_approval_centre',
      '20270101081000_voucher_statement_plans',
      '20270101090000_approval_modes',
      '20270101100000_strict_operations',
      '20270101101500_live_membership_query',
      '20270101110000_custom_matrix',
      '20270101120000_all_transaction_controls',
      '20270101120000_card_settlements',
      '20270101130000_owner_approval_off',
      '20270101130000_supplier_payables',
      '20270101140000_staff_approval_off',
      '20270101150000_receipt_controls',
      '20270101161000_banking_cash_accuracy',
      '20270101163000_owner_notifications',
      '20270101173000_document_identity',
      '20270101180000_bank_card_evidence',
      '20270101181000_banking_cheque_events',
      '20270101182000_banking_statement_controls',
      '20270101183000_banking_statement_vouchers',
      '20270101183500_banking_review_branch',
      '20270101184000_banking_branch_counts',
      '20270101195000_action_centre',
      '20270101200000_receipt_correction_preview',
      '20270101201000_voucher_posting_plans',
    ]);
    expect(directories).toHaveLength(193);
    expect(history.rows).toEqual(
      directories.map((migration_name) => ({
        migration_name,
        checksum: createHash('sha256')
          .update(readFileSync(join(migrationsPath, migration_name, 'migration.sql')))
          .digest('hex'),
        applied: true,
      })),
    );

    const scoped = await runtimePool.connect();
    try {
      expect((await scoped.query('SELECT id FROM accounting.accounts')).rows).toHaveLength(0);
      await scoped.query('BEGIN');
      await scoped.query(
        `SELECT set_config('app.current_tenant_id',$1,true),
          set_config('app.current_scope_level','company',true),
          set_config('app.current_company_id',$2,true)`,
        [tenantId, companyId],
      );
      const visibleCompanies = await scoped.query(
        'SELECT DISTINCT company_id FROM accounting.accounts',
      );
      expect(visibleCompanies.rows).toEqual([{ company_id: companyId }]);
      await expect(scoped.query('SELECT id FROM public._prisma_migrations')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await scoped.query('ROLLBACK');
      scoped.release();
    }
  } finally {
    await snapshot.query('ROLLBACK');
    snapshot.release();
    await Promise.all([sourcePool.end(), restoredPool.end(), runtimePool.end()]);
    await runInContainer(container, ['rm', '-f', '--', ERP_ARCHIVE, HISTORY_ARCHIVE]);
  }
}
