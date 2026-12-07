import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { expect } from 'vitest';

export interface CapacityResponse {
  status: number;
  data: unknown;
}
export type CapacityRequest = (
  route: string,
  method?: string,
  body?: object,
  company?: string,
) => Promise<CapacityResponse>;
type Sql = (command: string, role?: string) => string;
const enabled = () => process.env.ERP_TEST_OPERATIONS_CAPACITY === '1';
const record = (kind: string, data: unknown) =>
  process.stdout.write('DEBUG09_' + kind + ' ' + JSON.stringify(data) + '\n');
interface Observation {
  actor: string;
  route: string;
  method: string;
  company: string;
  status: number;
  code?: string;
  correlation?: string;
  operationId?: string;
  startedAtMs: number;
  finishedAtMs: number;
  elapsedMs: number;
}
let group = 'fixture';
let measured: Observation[] = [];

export function captureRequest(
  actor: string,
  company: string,
  route: string,
  method: string,
  payload: object | undefined,
  start: number,
  status: number,
  data: unknown,
  correlation?: string,
) {
  if (!enabled()) return;
  const body = data as { code?: string } | null;
  const operationId = (payload as { operationId?: string } | undefined)?.operationId;
  const finished = performance.now();
  const entry = {
    actor,
    company,
    route: route.split('?')[0] ?? route,
    method,
    status,
    code: body?.code,
    correlation,
    operationId,
    startedAtMs: Math.round(start * 100) / 100,
    finishedAtMs: Math.round(finished * 100) / 100,
    elapsedMs: Math.round((finished - start) * 100) / 100,
  };
  record('REQUEST', { group, ...entry });
  measured.push(entry);
}

const dump = (sql: Sql, query: string) =>
  JSON.parse(sql("SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]') FROM (" + query + ') x')) as Record<
    string,
    unknown
  >[];
export function captureCheckpoint(sql: Sql, day: string, company: string) {
  if (!enabled()) return;
  const own = "company_id='" + company + "' AND accounting_date<='" + day + "'";
  const lines = dump(
    sql,
    `SELECT j.id journal,j.source_document_id source,j.accounting_date::text AS posting_day,l.line_number,a.code,l.base_debit::text debit,l.base_credit::text credit FROM accounting.journal_entries j JOIN accounting.journal_lines l ON l.journal_id=j.id JOIN accounting.accounts a ON a.id=l.account_id WHERE j.${own} ORDER BY j.accounting_date,j.id,l.line_number`,
  );
  const allocations = dump(
    sql,
    `SELECT 'receipt' kind,document_id,item_id,accounting_date::text AS posting_day,amount::text FROM finance.ticket_receipt_allocations WHERE ${own} UNION ALL SELECT 'supplier',document_id,item_id,accounting_date::text,amount::text FROM finance.ticket_supplier_allocations WHERE ${own} ORDER BY posting_day,document_id`,
  );
  record('CHECKPOINT', { day, company, lines, allocations });
}

function countData(sql: Sql) {
  const tables = [
    'accounting.accounts',
    'travel.ticket_parties',
    'travel.ticket_documents',
    'travel.ticket_revisions',
    'finance.ticket_open_items',
    'finance.ticket_receipt_payments',
    'finance.ticket_receipt_allocations',
    'finance.ticket_supplier_allocations',
    'finance.ticket_supplier_corrections',
    'accounting.journal_entries',
    'accounting.journal_lines',
    'integration.bsp_revisions',
  ];
  return {
    tables: dump(
      sql,
      tables.map((t) => "SELECT '" + t + "' source,count(*) count FROM " + t).join(' UNION ALL '),
    ),
    partyKinds: dump(
      sql,
      'SELECT company_id,kind,count(*) FROM travel.ticket_parties GROUP BY 1,2 ORDER BY 1,2',
    ),
    postingPeriods: dump(
      sql,
      'SELECT company_id,period_id,count(*) FROM accounting.journal_entries GROUP BY 1,2 ORDER BY 1,2',
    ),
    docKinds: dump(
      sql,
      'SELECT company_id,kind,status,count(*) FROM travel.ticket_documents GROUP BY 1,2,3 ORDER BY 1,2,3',
    ),
  };
}

export function reconcileBooks(sql: Sql) {
  const queries = {
    unbalanced:
      'SELECT j.id FROM accounting.journal_entries j LEFT JOIN accounting.journal_lines l ON l.journal_id=j.id GROUP BY j.id HAVING count(l.id)<2 OR sum(base_debit)<>sum(base_credit)',
    duplicateNumber:
      'SELECT company_id,journal_number FROM accounting.journal_entries GROUP BY 1,2 HAVING count(*)<>1',
    duplicateSource:
      'SELECT company_id,source_module,source_event_id,source_event_version FROM accounting.journal_entries GROUP BY 1,2,3,4 HAVING count(*)<>1',
    duplicateTicket:
      'SELECT company_id,issuer,ticket_number FROM travel.issued_ticket_occurrences GROUP BY 1,2,3 HAVING count(*)<>1',
    ticketCounts:
      "SELECT d.id FROM travel.ticket_documents d LEFT JOIN travel.issued_ticket_occurrences t ON t.document_id=d.id WHERE d.kind='sale' AND d.status='posted' GROUP BY d.id HAVING d.ticket_count<>count(t.id)",
    missingTicketJournal:
      "SELECT d.id FROM travel.ticket_documents d LEFT JOIN accounting.journal_entries j ON j.id=d.journal_id AND j.source_document_id=d.id::text AND j.authorization_id=d.authorization_id AND j.posted_by_id=d.executor_id WHERE d.status='posted' AND j.id IS NULL",
    orphanTicketJournal:
      "SELECT j.id FROM accounting.journal_entries j LEFT JOIN travel.ticket_documents d ON d.journal_id=j.id AND d.status='posted' WHERE j.source_module='travel_ticketing' AND d.id IS NULL",
    missingEvidence:
      'SELECT j.id FROM accounting.journal_entries j WHERE NOT EXISTS (SELECT FROM accounting.posting_authorizations a WHERE a.id=j.authorization_id AND a.prepared_by_id<>a.approved_by_id) OR (SELECT count(*) FROM audit.financial_posting_events f WHERE f.journal_id=j.id)<>1 OR (SELECT count(*) FROM integration.outbox_events e WHERE e.journal_id=j.id)<>1',
    datedCapacity: `WITH moves AS (SELECT item_id,accounting_date,amount FROM finance.ticket_receipt_allocations UNION ALL SELECT item_id,accounting_date,amount FROM finance.ticket_supplier_allocations UNION ALL SELECT a.item_id,c.accounting_date,-c.amount FROM finance.ticket_supplier_corrections c JOIN finance.ticket_supplier_allocations a ON a.id=c.allocation_id), balances AS (SELECT item_id,accounting_date,sum(sum(amount)) OVER (PARTITION BY item_id ORDER BY accounting_date) allocated FROM moves GROUP BY 1,2) SELECT b.item_id FROM balances b JOIN finance.ticket_open_items i ON i.id=b.item_id WHERE b.allocated<0 OR b.allocated>i.amount`,
    excessiveCorrection:
      'SELECT a.id FROM finance.ticket_supplier_allocations a JOIN finance.ticket_supplier_corrections c ON c.allocation_id=a.id GROUP BY a.id HAVING sum(c.amount)>a.amount',
  };
  const anomalies = Object.fromEntries(Object.entries(queries).map(([k, q]) => [k, dump(sql, q)]));
  const exportQueries = {
    accounts:
      'SELECT id,company_id,code,account_subtype FROM accounting.accounts ORDER BY company_id,code',
    controlMappings:
      'SELECT company_id,purpose,account_id FROM accounting.control_account_mappings ORDER BY company_id,purpose,account_id',
    journals:
      'SELECT id,company_id,accounting_date::text AS posting_day,source_module,source_document_id,source_event_id,source_event_version,authorization_id,posted_by_id,idempotency_key,correlation_id,journal_number,base_currency FROM accounting.journal_entries ORDER BY company_id,accounting_date,id',
    lines:
      'SELECT company_id,journal_id,line_number,id,account_id,base_debit::text AS debit,base_credit::text AS credit FROM accounting.journal_lines ORDER BY company_id,journal_id,line_number',
    openItems:
      'SELECT id,company_id,document_id,kind,accounting_date::text AS posting_day,amount::text AS amount,control_account_id FROM finance.ticket_open_items ORDER BY company_id,id',
    receipts:
      'SELECT id,company_id,document_id,item_id,accounting_date::text AS posting_day,amount::text AS amount FROM finance.ticket_receipt_allocations ORDER BY company_id,id',
    settlements:
      'SELECT id,company_id,document_id,item_id,accounting_date::text AS posting_day,amount::text AS amount FROM finance.ticket_supplier_allocations ORDER BY company_id,id',
    corrections:
      'SELECT id,company_id,document_id,allocation_id,accounting_date::text AS posting_day,amount::text AS amount FROM finance.ticket_supplier_corrections ORDER BY company_id,id',
    payments:
      'SELECT id,company_id,document_id,line_number,account_id,method,currency,amount::text AS amount,value_date::text AS value_date FROM finance.ticket_receipt_payments ORDER BY company_id,document_id,line_number',
    documents:
      'SELECT id,company_id,kind,accounting_date::text AS posting_day,revision,status,prepared_by,approved_by,executor_id,authorization_id,journal_id,currency,ticket_count FROM travel.ticket_documents ORDER BY company_id,id',
    tickets:
      'SELECT company_id,document_id,revision,line_number,issuer,ticket_number FROM travel.issued_ticket_occurrences ORDER BY company_id,document_id,line_number',
    approvals:
      'SELECT id,company_id,prepared_by_id,approved_by_id,executor_id,approved_at,expires_at FROM accounting.posting_authorizations ORDER BY company_id,id',
    audits:
      'SELECT id,company_id,journal_id,event_type,actor_id,authorization_id,correlation_id FROM audit.financial_posting_events ORDER BY company_id,id',
    outbox:
      'SELECT id,company_id,journal_id,event_type,correlation_id FROM integration.outbox_events ORDER BY company_id,id',
  };
  for (const [table, query] of Object.entries(exportQueries))
    record('RAW_BOOK_ROWS', { table, rows: dump(sql, query) });
  record('BOOKS', {
    counts: countData(sql),
    anomalies,
    postings: dump(
      sql,
      'SELECT j.id,j.company_id,j.journal_number,j.source_module,j.source_document_type,j.source_document_id,j.source_event_id,j.authorization_id,j.posted_by_id,j.correlation_id,d.revision,d.prepared_by,d.approved_by,d.executor_id FROM accounting.journal_entries j LEFT JOIN travel.ticket_documents d ON d.journal_id=j.id ORDER BY j.posted_at',
    ),
  });
  for (const [check, rows] of Object.entries(anomalies)) expect(rows, check).toEqual([]);
}

export function capturePlans(
  sql: Sql,
  tenant: string,
  company: string,
  actor: string,
  subject: string,
  customer: string,
  supplier: string,
  from: string,
  to: string,
) {
  // All identifiers originate in the disposable fixture, and are passed through a strict UUID boundary.
  for (const id of [tenant, company, actor, subject, customer, supplier])
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Invalid fixture identifier');
  for (const day of [from, to])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid fixture day');
  const params = JSON.stringify({ from, to, asOf: to, includeCash: true });
  const comparisons = [];
  for (const [view, party] of [
    ['dashboard', null],
    ['receivables', null],
    ['payables', null],
    ['statement', customer],
    ['statement', supplier],
  ] as const) {
    const query =
      "SELECT travel.ticketing_read('" +
      subject +
      "','aal2','" +
      view +
      "'," +
      (party ? "'" + party + "'::uuid" : 'NULL::uuid') +
      ",'" +
      params +
      "'::jsonb)";
    for (const loops of ['off', 'on', 'on', 'off']) {
      const sqlText =
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='12s'; SET LOCAL app.current_tenant_id='" +
        tenant +
        "'; SET LOCAL app.current_company_id='" +
        company +
        "'; SET LOCAL app.current_actor_id='" +
        actor +
        "'; SET LOCAL app.current_scope_level='company'; SET LOCAL enable_nestloop=" +
        loops +
        '; SET LOCAL jit=off; EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) ' +
        query +
        '; ROLLBACK';
      try {
        const plan = JSON.parse(sql(sqlText, 'erp_app_runtime')) as unknown;
        comparisons.push({ view, party, loops, role: 'erp_app_runtime', jit: 'off', plan });
      } catch (e) {
        const message = (e as { stderr?: string | Buffer }).stderr?.toString() ?? '';
        comparisons.push({
          view,
          party,
          loops,
          role: 'erp_app_runtime',
          jit: 'off',
          error: message.includes('statement timeout') ? 'statement timeout' : 'SQL plan failed',
        });
        if (!message.includes('statement timeout')) throw e;
      }
    }
  }
  record('SQL_PLANS', comparisons);
}

interface Task {
  name: string;
  run: () => Promise<unknown>;
}
function databaseResources(container: string) {
  if (!/^[a-f0-9]{64}$/.test(container))
    throw Error('Expected the owned disposable PostgreSQL container');
  const fields = ['cpu.stat', 'cpu.max', 'memory.current', 'memory.peak', 'memory.max'];
  const result = execFileSync(
    'docker',
    [
      'exec',
      container,
      'sh',
      '-c',
      'for f in "$@"; do echo "$f"; cat "/sys/fs/cgroup/$f" 2>/dev/null || echo unavailable; done',
      'cgroup',
      ...fields,
    ],
    { encoding: 'utf8', timeout: 5000 },
  );
  return result.trim().split(/\r?\n/);
}
interface CapacityFixture {
  container: string;
  sql: Sql;
  child: ChildProcess;
  reads: Task[];
  prepares: (index: number) => Promise<Task>;
  secondCompanyPost: (index: number) => Promise<Task>;
  populate: () => Promise<void>;
  explain: () => void;
}

export async function runCapacity(options: CapacityFixture) {
  const { sql, child, reads } = options;
  if (!child.connected) throw Error('Capacity fixture requires the owned IPC process');
  record('PROFILE', {
    cpu: cpus()[0]?.model,
    logicalCPUs: availableParallelism(),
    hostMemoryBytes: totalmem(),
    node: process.version,
    platform: process.platform,
    release: Object.fromEntries(
      [
        'apps/api/dist/index.js',
        'apps/api/dist/modules/ticketing/infrastructure/prisma-ticketing.repository.js',
        'tests/integration/debug09-capacity.ts',
        'tests/integration/phase08-ticketing.integration.test.ts',
      ].map((file) => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]),
    ),
    postgres: sql(
      "SELECT json_build_object('version',version(),'maxConnections',current_setting('max_connections'))",
    ),
  });
  let serial = 0;
  const failures: string[] = [];
  const probe = async () => {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(10000) });
    child.send('debug09-capacity-sample');
    const [snapshot]: unknown[] = await reply;
    if (!snapshot || typeof snapshot !== 'object' || !('capacity' in snapshot))
      throw Error('Unexpected probe reply');
    return snapshot.capacity;
  };
  for (const volume of ['baseline', 'historical']) {
    group = 'setup-' + volume;
    if (volume === 'historical') await options.populate();
    record('DATASET', { volume, ...countData(sql) });
    for (const read of reads) await read.run();
    for (const clients of [1, 5, 10, 20]) {
      group = 'prepare-' + volume + '-' + String(clients);
      const first = await options.prepares(++serial),
        second = await options.prepares(++serial);
      const jobs = Array.from({ length: 40 }, (_, i) => {
        const task = reads[i % reads.length];
        if (!task) throw Error('Missing capacity read task');
        return task;
      });
      const otherCompany = await options.secondCompanyPost(serial);
      jobs.splice(3, 0, second, otherCompany);
      jobs.splice(18, 0, first);
      let cursor = 0,
        complete = 0,
        running = true;
      const errors: { job: string; message: string }[] = [];
      const databaseStart = databaseResources(options.container);
      const samples: unknown[] = [await probe()];
      const observing = () => running;
      const observe = async () => {
        while (observing()) {
          await new Promise((done) => setTimeout(done, 125));
          if (observing()) samples.push(await probe());
        }
      };
      group = volume + '-' + String(clients);
      measured = [];
      const sample = observe().catch((error: unknown) =>
        errors.push({
          job: 'probe',
          message: error instanceof Error ? error.message : 'probe failed',
        }),
      );
      const start = performance.now();
      try {
        await Promise.all(
          Array.from({ length: clients }, async () => {
            while (cursor < jobs.length) {
              const job = jobs[cursor++];
              if (!job) throw Error('Capacity job disappeared');
              try {
                await job.run();
                complete++;
              } catch (error) {
                errors.push({
                  job: job.name,
                  message: error instanceof Error ? error.message.slice(0, 350) : 'request failed',
                });
              }
            }
          }),
        );
      } finally {
        running = false;
      }
      const wallMs = performance.now() - start;
      const databaseEnd = databaseResources(options.container);
      await sample;
      samples.push(await probe());
      const sorted = measured.map((x) => x.elapsedMs).sort((a, b) => a - b);
      const quantile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
      record('STAGE', {
        volume,
        clients,
        offeredJobs: jobs.length,
        completedJobs: complete,
        offeredRequests: measured.length,
        completedResponses: measured.filter((x) => x.status > 0).length,
        successfulResponses: measured.filter((x) => x.status >= 200 && x.status < 300).length,
        wallMs,
        requestsPerSecond: (measured.length * 1000) / wallMs,
        p50Ms: quantile(0.5),
        p95Ms: quantile(0.95),
        p99Ms: sorted.length >= 100 ? quantile(0.99) : null,
        samples,
        databaseStart,
        databaseEnd,
        errors,
      });
      for (const error of errors) failures.push(group + ' ' + error.job + ' ' + error.message);
    }
  }
  group = 'post-load';
  reconcileBooks(sql);
  options.explain();
  expect(failures).toEqual([]);
}
