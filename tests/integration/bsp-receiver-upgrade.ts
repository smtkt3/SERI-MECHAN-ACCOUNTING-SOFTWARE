import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from 'vitest';
import type { BspFeed } from '@erp/contracts';

type SQL = (cmd: string, role?: string) => string;
const root = 'packages/database/prisma/migrations';
const name = '20261203040000_bsp_receiver_coordination';
export async function verifyReceiverUpgrade(
  sql: SQL,
  feed: BspFeed,
  tenant: string,
  company: string,
  deploy: () => Promise<void>,
  claim: () => Promise<unknown>,
) {
  const actor = randomUUID();
  const scope =
    "SET LOCAL app.current_scope_level='company'; SET LOCAL app.current_tenant_id='" +
    tenant +
    "'; SET LOCAL app.current_company_id='" +
    company +
    "'; SET LOCAL app.current_actor_id='" +
    actor +
    "'; ";
  const owned = (cmd: string) => sql('BEGIN; ' + scope + cmd + '; COMMIT;', 'erp_app_runtime');
  const base64 = Buffer.from(JSON.stringify(feed)).toString('base64');
  const cfg = "convert_from(decode('" + base64 + "','base64'),'UTF8')::jsonb";
  const insert =
    'INSERT INTO integration.bsp_attempts(id,tenant_id,company_id,feed_version,config,actor,channel,status,at) VALUES ';
  const attempt = (status: string, index: number) =>
    "('" +
    randomUUID() +
    "','" +
    tenant +
    "','" +
    company +
    "',1," +
    cfg +
    ",'" +
    actor +
    "','sftp','" +
    status +
    "',clock_timestamp() - interval '" +
    String(10 - index) +
    " second')";
  expect(sql('SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL')).toBe(
    '42',
  );
  // Populate the old receiver exclusively through its migration-42 table contract.
  owned(
    "INSERT INTO integration.bsp_feeds(id,tenant_id,company_id,version,updated_at,config) VALUES('" +
      randomUUID() +
      "','" +
      tenant +
      "','" +
      company +
      "',1,clock_timestamp()," +
      cfg +
      '); ' +
      insert +
      [
        'connected',
        'interrupted',
        'connected',
        'interrupted',
        'connected',
        'interrupted',
        'retry-required',
        'connected',
      ]
        .map(attempt)
        .join(','),
  );
  const tables = [
    'accounting.journal_entries',
    'accounting.journal_lines',
    'accounting.document_number_counters',
    'accounting.company_ledger_versions',
    'finance.ticket_open_items',
    'finance.ticket_receipt_payments',
    'finance.ticket_receipt_allocations',
    'finance.ticket_supplier_allocations',
    'travel.ticket_documents',
    'integration.outbox_events',
    'integration.bsp_attempts',
    'integration.bsp_feeds',
  ];
  const fingerprint = () =>
    Object.fromEntries(
      tables.map((t) => [
        t,
        sql(
          "SELECT count(*) || '|' || md5(coalesce(string_agg(to_jsonb(v)::text, chr(10) ORDER BY to_jsonb(v)::text),'')) FROM " +
            t +
            ' v',
        ),
      ]),
    );
  const before = fingerprint();
  for (const t of tables) expect(before[t]).toMatch(/^[1-9]/);
  await deploy();
  const inventory = readdirSync(root, { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((x) => x.name)
    .sort();
  expect(inventory).toHaveLength(50);
  expect(inventory.at(42)).toBe(name);
  expect(inventory.at(43)).toBe('20261205010000_receipt_register_visibility');
  expect(inventory.at(44)).toBe('20261205020000_daily_ticket_issuance');
  expect(inventory.at(45)).toBe('20261205030000_exception_management');
  expect(inventory.at(46)).toBe('20261205040000_exception_detectors');
  expect(inventory.slice(47)).toEqual([
    '20261205050000_exception_coverage',
    '20261205060000_exception_disposition',
    '20261205070000_exception_bsp_parity',
  ]);
  const checksums = inventory.map((x) => [
    x,
    createHash('sha256')
      .update(readFileSync(resolve(root, x, 'migration.sql')))
      .digest('hex'),
  ]);
  const history = JSON.parse(
    sql(
      'SELECT jsonb_agg(jsonb_build_array(migration_name,checksum) ORDER BY migration_name) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    ),
  ) as string[][];
  expect(history).toEqual(checksums);
  expect(fingerprint()).toEqual(before);
  const t = 'integration.bsp_receiver_states';
  expect(
    sql(
      "SELECT pg_get_userbyid(relowner)||'|'||relrowsecurity||'|'||relforcerowsecurity FROM pg_class WHERE oid='" +
        t +
        "'::regclass",
    ),
  ).toBe('erp_migrator|true|true');
  expect(
    sql(
      "SELECT has_table_privilege('erp_app_runtime','" +
        t +
        "','DELETE') OR has_table_privilege('erp_app_runtime','" +
        t +
        "','TRUNCATE') OR has_column_privilege('erp_app_runtime','" +
        t +
        "','tenant_id','UPDATE')",
    ),
  ).toBe('f');
  expect(
    sql(
      "SELECT has_table_privilege('anon','" +
        t +
        "','SELECT') OR has_table_privilege('authenticated','" +
        t +
        "','SELECT')",
    ),
  ).toBe('f');
  await claim();
  expect(owned("SELECT failure_count||'|'||pause_reason FROM " + t)).toBe('3|retry-required');
  expect(sql('SELECT count(*) FROM ' + t, 'erp_app_runtime')).toBe('0');
  expect(
    sql(
      'BEGIN; ' +
        scope +
        " SET LOCAL app.current_company_id='" +
        randomUUID() +
        "'; SELECT count(*) FROM " +
        t +
        '; COMMIT;',
      'erp_app_runtime',
    ),
  ).toBe('0');
  expect(fingerprint()).toEqual(before);
  process.stdout.write(
    'BSP_RECEIVER_UPGRADE ' +
      JSON.stringify({
        previous: 42,
        current: inventory.length,
        hash: checksums.at(-1)?.[1],
        priorReceiverPause: 'retry-required',
        failureCount: 3,
        preserved: before,
        forcedRls: true,
        ownership: 'erp_migrator',
        ledgerAndSubledgerUnchanged: true,
      }) +
      '\n',
  );
}
