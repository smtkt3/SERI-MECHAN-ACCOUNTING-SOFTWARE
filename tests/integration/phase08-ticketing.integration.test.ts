import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type {
  TicketDashboard,
  TicketDetail,
  TicketLookups,
  TicketReceiptDraft,
  TicketSaleDraft,
  TicketStatement,
} from '@erp/contracts';

interface Fixture {
  api: string;
  auth: string;
  tenant: string;
  company: string;
  second: string;
  container: string;
}
interface ResponseBody {
  status: number;
  data: unknown;
}
interface Result {
  id: string;
  journalId?: string;
  replayed?: boolean;
}
const prefix = 'travel/ticketing';
const year = new Intl.DateTimeFormat('en-MY', {
  year: 'numeric',
  timeZone: 'Asia/Kuala_Lumpur',
}).format(new Date());
const date = (day: string) => year + '-01-' + day;
const reason = 'Independent disposable integration evidence';
const backdateReason = reason;
type Request = (
  path: string,
  method?: string,
  payload?: object,
  company?: string,
) => Promise<ResponseBody>;

async function json(
  base: string,
  path: string,
  method = 'GET',
  body?: object,
  headers: Record<string, string> = {},
): Promise<ResponseBody> {
  const response = await fetch(base + path, {
    method,
    headers: { ...headers, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data: unknown = await response.json();
  return { status: response.status, data };
}
function ok(r: ResponseBody, status = 200) {
  expect(r.status, JSON.stringify(r.data)).toBe(status);
  return r.data;
}
function expectCode(response: ResponseBody, status: number, code: string) {
  expect(response.status, JSON.stringify(response.data)).toBe(status);
  expect(response.data).toMatchObject({ code });
}
function setupLaunch() {
  const env = {
    ...process.env,
    ERP_TICKETING_TEST_API_ONLY: '1',
    ERP_BROWSER_CONTROL_KEY: randomBytes(32).toString('hex'),
    ERP_DEMO_PORT: '3757',
  };
  const child = spawn(process.execPath, [resolve('tests/browser/local-workspace.mjs')], {
    env,
    cwd: resolve('.'),
    windowsHide: true,
  });
  const parsed = new Promise<Fixture>((done, fail) => {
    let output = '',
      errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const result = /Ticketing API fixture (\{[^\r\n]+\})/.exec(output);
      if (!result?.[1]) return;
      const fixture = JSON.parse(result[1]) as Fixture;
      if (
        ![fixture.api, fixture.auth].every((item) => /^http:\/\/127\.0\.0\.1:\d+$/.test(item)) ||
        !/^[a-f0-9]{64}$/.test(fixture.container)
      ) {
        fail(new Error('Fixture did not bind as a disposable localhost service'));
        return;
      }
      done(fixture);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.once('error', fail);
    child.once('exit', (code) => {
      fail(
        new Error(
          'Disposable ticketing fixture stopped ' + String(code) + ' ' + errors.slice(-1800),
        ),
      );
    });
  });
  return { child, parsed };
}

describe('Phase 08 ticket sources and open-item controls', () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  let fixture: Fixture;
  let maker: Request, checker: Request, reader: Request, other: Request;
  let customer: string, supplier: string, bank: string, cash: string, direct: string;
  async function session(who: string, aal = true): Promise<Request> {
    let credentials = ok(
      await json(fixture.auth, '/auth/v1/token?grant_type=password', 'POST', {
        email: who + '@workspace.example.invalid',
        password: 'Local-accounting-demo-only!',
      }),
    ) as { access_token: string; user: { factors: { id: string }[] } };
    if (aal) {
      const factor = credentials.user.factors[0];
      if (!factor) throw new Error('Suite authenticator missing');
      const action = '/auth/v1/factors/' + factor.id;
      const challenge = ok(
        await json(
          fixture.auth,
          action + '/challenge',
          'POST',
          {},
          { authorization: 'Bearer ' + credentials.access_token },
        ),
      ) as { id: string };
      credentials = ok(
        await json(
          fixture.auth,
          action + '/verify',
          'POST',
          { challenge_id: challenge.id, code: '417825' },
          { authorization: 'Bearer ' + credentials.access_token },
        ),
      ) as typeof credentials;
    }
    return (route, method, payload, company = fixture.company) =>
      json(fixture.api, '/api/v1/' + route, method, payload, {
        authorization: 'Bearer ' + credentials.access_token,
        'x-tenant-id': fixture.tenant,
        'x-company-id': company,
      });
  }
  beforeAll(async () => {
    const launched = setupLaunch();
    child = launched.child;
    fixture = await launched.parsed;
    [maker, checker, reader, other] = await Promise.all([
      session('preparer'),
      session('checker'),
      session('reader', false),
      session('executor'),
    ]);
    const found = ok(await maker(prefix + '/lookups')) as TicketLookups;
    const agent = found.customers.find((p) => p.kind === 'agent'),
      person = found.customers.find((p) => p.kind === 'direct');
    const vendor = found.suppliers[0],
      cashAccount = found.accounts.find((a) => a.method === 'cash'),
      bankAccount = found.accounts.find((a) => a.method === 'bank');
    if (!agent || !person || !vendor || !cashAccount || !bankAccount)
      throw Error('Required fixture mappings missing.');
    [customer, supplier, bank, cash, direct] = [
      agent.id,
      vendor.id,
      bankAccount.id,
      cashAccount.id,
      person.id,
    ];
  });
  afterAll(async () => {
    if (child?.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });

  function sql(command: string, role = 'postgres') {
    return execFileSync(
      'docker',
      [
        'exec',
        '-i',
        fixture.container,
        'psql',
        '-X',
        '-q',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        role,
        '-d',
        'erp_phase07_browser',
      ],
      { input: command, encoding: 'utf8' },
    ).trim();
  }
  const op = () => ({ operationId: randomUUID() });
  const document = (id: string) => prefix + '/documents/' + id;
  function sale(
    number: string,
    day = date('10'),
    customerId = customer,
    supplierId = supplier,
    sell = '100',
    cost = '80',
  ): TicketSaleDraft {
    return {
      kind: 'sale',
      settlement: 'supplier_credit',
      customerId,
      supplierId,
      purchaseSource: 'Isolated booking desk',
      settlementReference: 'SUP-' + number,
      pnr: 'DEMO-EVIDENCE',
      sector: 'KUL-PEN',
      travelDate: date('28'),
      currency: 'MYR',
      accountingDate: day,
      businessDate: day,
      backdateReason,
      lines: [
        {
          ticketNumber: number,
          issuer: '001',
          carrier: 'MH',
          passenger: 'Synthetic Traveller',
          category: 'adult',
          sell,
          cost,
          supplierTax: '0',
        },
      ],
    };
  }
  function receipt(
    items: { itemId: string; amount: string }[],
    amount: string,
    day = date('12'),
    billed = customer,
  ): TicketReceiptDraft {
    return {
      kind: 'receipt',
      currency: 'MYR',
      accountingDate: day,
      businessDate: day,
      customerId: billed,
      backdateReason,
      payments: [{ method: 'bank', accountId: bank, currency: 'MYR', amount, valueDate: day }],
      allocations: items,
    };
  }
  async function prepare(draft: TicketSaleDraft | TicketReceiptDraft) {
    return ok(await maker(prefix + '/documents', 'POST', { ...op(), draft }), 201) as Result;
  }
  async function authorise(id: string) {
    const path = document(id);
    ok(await maker(path + '/submit', 'POST', { ...op(), expectedVersion: 1 }));
    ok(await checker(path + '/check', 'POST', { ...op(), expectedVersion: 2 }));
    const reviewed = ok(await checker(path)) as TicketDetail;
    expect(reviewed.review?.lines.length).toBeGreaterThanOrEqual(2);
    expectCode(
      await maker(path + '/approve', 'POST', {
        ...op(),
        expectedVersion: 2,
        digest: reviewed.document.reviewDigest,
        executor: 'preparer',
      }),
      403,
      'JOURNAL_SELF_APPROVAL',
    );
    ok(
      await checker(path + '/approve', 'POST', {
        ...op(),
        expectedVersion: 2,
        digest: reviewed.document.reviewDigest,
        executor: 'preparer',
      }),
    );
  }
  async function post(draft: TicketSaleDraft | TicketReceiptDraft) {
    const { id } = await prepare(draft);
    await authorise(id);
    return ok(
      await maker(document(id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
    ) as Result;
  }
  async function dashboard(asOf = date('31')) {
    return ok(
      await maker(
        prefix + '/reports/dashboard?asOf=' + asOf + '&from=' + date('01') + '&to=' + asOf,
      ),
    ) as TicketDashboard;
  }
  function accountingCounts() {
    return sql(
      'SELECT jsonb_build_array((SELECT count(*) FROM accounting.journal_entries),(SELECT sum(last_value) FROM accounting.document_number_counters),(SELECT count(*) FROM finance.ticket_open_items),(SELECT count(*) FROM finance.ticket_receipt_allocations),(SELECT count(*) FROM finance.ticket_receipt_payments),(SELECT count(*) FROM audit.ticketing_events),(SELECT count(*) FROM audit.financial_posting_events),(SELECT count(*) FROM integration.outbox_events),(SELECT count(*) FROM travel.issued_ticket_occurrences));',
    );
  }
  async function postAfterForcedRollback(
    id: string,
    input: { operationId: string; expectedVersion: number },
  ) {
    const seen = accountingCounts();
    sql(
      "CREATE FUNCTION travel.fixture_fail_after_engine() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated expected rollback'; END $$; CREATE TRIGGER fixture_fail_after_engine BEFORE UPDATE ON travel.ticket_documents FOR EACH ROW WHEN (NEW.id='" +
        id +
        "'::uuid AND NEW.status='posted') EXECUTE FUNCTION travel.fixture_fail_after_engine();",
    );
    try {
      expect((await maker(document(id) + '/post', 'POST', input)).status).toBe(500);
      expect(accountingCounts()).toBe(seen);
      expect((ok(await maker(document(id))) as TicketDetail).document).toMatchObject({
        status: 'approved',
        journalId: null,
      });
      expect(ok(await maker(prefix + '/operations/' + input.operationId))).toEqual({
        outcome: 'absent',
      });
    } finally {
      sql(
        'DROP TRIGGER fixture_fail_after_engine ON travel.ticket_documents; DROP FUNCTION travel.fixture_fail_after_engine();',
      );
    }
    return ok(await maker(document(id) + '/post', 'POST', input)) as Result;
  }

  it('preserves exact idempotent outcomes and rolls back after source and engine writes', async () => {
    const filing = sale('0000000001001');
    const payload = { ...op(), draft: filing };
    const created = ok(await maker(prefix + '/documents', 'POST', payload), 201) as Result;
    const duplicate = ok(
      await maker(prefix + '/documents', 'POST', {
        ...payload,
        draft: { ...filing, lines: filing.lines.map((line) => ({ ...line, sell: '100.0000' })) },
      }),
      201,
    ) as Result;
    expect(duplicate).toEqual({ id: created.id, replayed: true });
    expectCode(
      await maker(prefix + '/documents', 'POST', {
        ...payload,
        draft: { ...filing, pnr: 'CHANGED' },
      }),
      409,
      'TICKET_OPERATION_MISMATCH',
    );
    expectCode(
      await maker(document(created.id), 'GET', undefined, fixture.second),
      404,
      'TICKET_NOT_FOUND',
    );
    expectCode(
      await maker(
        document(created.id) + '/submit',
        'POST',
        { ...op(), expectedVersion: 1 },
        fixture.second,
      ),
      404,
      'TICKET_NOT_FOUND',
    );
    expectCode(
      await reader(document(created.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      403,
      'INSUFFICIENT_PERMISSIONS',
    );
    const restricted = ok(await reader(document(created.id))) as TicketDetail;
    expect(restricted.draft.kind).toBe('sale');
    if (restricted.draft.kind === 'sale') {
      expect(restricted.draft.lines[0]).not.toHaveProperty('cost');
      expect(restricted.draft.lines[0]).not.toHaveProperty('supplierTax');
    }
    expect(restricted.document).not.toHaveProperty('supplierAmount');
    expect(restricted.review).toBeNull();
    await authorise(created.id);
    expectCode(
      await other(document(created.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
      403,
      'JOURNAL_EXECUTOR_INELIGIBLE',
    );
    const statement = { ...op(), expectedVersion: 3 };
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    const completed = await postAfterForcedRollback(created.id, statement);
    if (!completed.journalId) throw new Error('The completed sale did not have a journal');
    expectCode(
      await reader('accounting/ledger/journals/' + completed.journalId),
      403,
      'TICKET_LEDGER_COST_RESTRICTED',
    );
    expectCode(
      await reader('accounting/ledger/trial-balance?from=' + date('01') + '&to=' + date('31')),
      403,
      'TICKET_LEDGER_COST_RESTRICTED',
    );
    expect(ok(await maker(prefix + '/operations/' + statement.operationId))).toMatchObject({
      outcome: 'committed',
      id: created.id,
      journalId: completed.journalId,
    });
    const after = accountingCounts();
    expect(ok(await maker(document(created.id) + '/post', 'POST', statement))).toMatchObject({
      ...completed,
      replayed: true,
    });
    expect(accountingCounts()).toBe(after);
    const repeat = await prepare(filing);
    expectCode(
      await maker(document(repeat.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      409,
      'TICKET_DUPLICATE_OCCURRENCE',
    );
    expectCode(
      await maker('accounting/journal-workflows/reversals', 'POST', {
        ...op(),
        originalJournalId: completed.journalId,
        draft: {
          accountingDate: date('15'),
          reason: 'Attempt a generic source reversal',
        },
      }),
      422,
      'TICKET_SOURCE_REVERSAL_REQUIRED',
    );
    expect((ok(await maker(document(created.id))) as TicketDetail).document.journalId).toBe(
      completed.journalId,
    );
  });

  it('splits allocations across documents, serialises competing payments and keeps historical balances', async () => {
    const a = await post(sale('0000000001002')),
      b = await post(sale('0000000001003'));
    const first = receipt(
      [
        { itemId: a.id, amount: '20' },
        { itemId: b.id, amount: '30' },
      ],
      '50',
    );
    first.payments = [
      { method: 'cash', accountId: cash, currency: 'MYR', amount: '20', valueDate: date('12') },
      { method: 'bank', accountId: bank, currency: 'MYR', amount: '30', valueDate: date('12') },
    ];
    const split = await prepare(first);
    await authorise(split.id);
    const payment = { ...op(), expectedVersion: 3 };
    const splitPosted = await postAfterForcedRollback(split.id, payment);
    expect(ok(await maker(document(split.id) + '/post', 'POST', payment)) as Result).toMatchObject({
      journalId: splitPosted.journalId,
      replayed: true,
    });
    expectCode(
      await maker('accounting/journal-workflows/reversals', 'POST', {
        ...op(),
        originalJournalId: splitPosted.journalId,
        draft: { accountingDate: date('15'), reason: 'Attempt a generic voucher reversal' },
      }),
      422,
      'TICKET_SOURCE_REVERSAL_REQUIRED',
    );
    expect((ok(await maker(document(a.id))) as TicketDetail).saleItem?.remaining).toBe('80.0000');
    expect((ok(await maker(document(b.id))) as TicketDetail).saleItem?.remaining).toBe('70.0000');
    const historical = await dashboard(date('11'));
    expect(historical).toMatchObject({
      customerReceivables: '300.0000',
      outstandingPayables: '240.0000',
      complete: true,
    });
    const contenders = await Promise.all([
      prepare(receipt([{ itemId: a.id, amount: '70' }], '70', date('13'))),
      prepare(receipt([{ itemId: a.id, amount: '70' }], '70', date('13'))),
    ]);
    for (const candidate of contenders) await authorise(candidate.id);
    const results = await Promise.all(
      contenders.map((candidate) =>
        maker(document(candidate.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    const rejected = results.find((r) => r.status === 422);
    expect(rejected?.data).toMatchObject({ code: 'TICKET_OVERALLOCATION' });
    expect((ok(await maker(document(a.id))) as TicketDetail).saleItem?.remaining).toBe('10.0000');
    const wrong = await prepare(receipt([{ itemId: a.id, amount: '1' }], '1', date('13'), direct));
    expectCode(
      await maker(document(wrong.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      422,
      'TICKET_ALLOCATION_INELIGIBLE',
    );
    const excess = await prepare(receipt([{ itemId: b.id, amount: '10' }], '20'));
    expectCode(
      await maker(document(excess.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      422,
      'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED',
    );
    const exchange = await prepare({
      ...receipt([{ itemId: b.id, amount: '10' }], '10'),
      currency: 'USD',
    });
    expectCode(
      await maker(document(exchange.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      422,
      'TICKET_BASE_CURRENCY_ONLY',
    );
    expect(
      (
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...sale('0000000011003'), settlement: 'airline_collected_card' },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: {
            ...receipt([{ itemId: b.id, amount: '10' }], '10'),
            payments: [{ method: 'advance' }],
          },
        })
      ).status,
    ).toBe(422);
    const current = await dashboard();
    expect(current).toMatchObject({
      cashBankBalance: '120.0000',
      customerReceivables: '180.0000',
      outstandingPayables: '240.0000',
      totalBalance: '300.0000',
      netAfterPayables: '60.0000',
      complete: true,
    });
    const unconfigured = ok(
      await maker(
        prefix +
          '/reports/dashboard?asOf=' +
          date('31') +
          '&from=' +
          date('01') +
          '&to=' +
          date('31'),
        'GET',
        undefined,
        fixture.second,
      ),
    ) as TicketDashboard;
    expect(unconfigured.configured).toBe(false);
    const parties = await Promise.all(
      ['agent', 'supplier'].map(
        async (kind) =>
          ok(
            await maker(
              prefix + '/parties',
              'POST',
              {
                ...op(),
                kind,
                code: 'SECOND-' + kind.toUpperCase(),
                name: 'Synthetic secondary ' + kind,
                termsDays: 0,
                creditLimit: null,
              },
              fixture.second,
            ),
            201,
          ) as Result,
      ),
    );
    const secondCustomer = parties[0]?.id,
      secondSupplier = parties[1]?.id;
    if (!secondCustomer || !secondSupplier) throw Error('Missing scoped secondary parties');
    const gated = ok(
      await maker(
        prefix + '/documents',
        'POST',
        {
          ...op(),
          draft: {
            ...sale('0000010234567', date('10'), secondCustomer, secondSupplier),
            currency: 'SGD',
          },
        },
        fixture.second,
      ),
      201,
    ) as Result;
    expectCode(
      await maker(
        document(gated.id) + '/submit',
        'POST',
        { ...op(), expectedVersion: 1 },
        fixture.second,
      ),
      422,
      'TICKET_POLICY_REQUIRED',
    );
  });

  it('ranks a populated subledger without truncating totals and invalidates stale continuations', async () => {
    const vendors: string[] = [];
    for (let index = 0; index < 17; index++) {
      const added = ok(
        await maker(prefix + '/parties', 'POST', {
          ...op(),
          kind: 'supplier',
          code: 'VOL-S' + String(index),
          name: 'Synthetic Supplier ' + String(index),
          termsDays: 7,
          creditLimit: null,
        }),
        201,
      ) as Result;
      vendors.push(added.id);
    }
    for (let start = 0; start < 102; start += 4) {
      await Promise.all(
        Array.from({ length: Math.min(4, 102 - start) }, async (_, offset) => {
          const index = start + offset;
          const a = ok(
            await maker(prefix + '/parties', 'POST', {
              ...op(),
              kind: 'agent',
              code: 'VOL-C' + String(index),
              name: 'Synthetic Debtor ' + String(index),
              termsDays: 5,
              creditLimit: '500',
            }),
            201,
          ) as Result;
          const vendor = vendors[index % vendors.length];
          if (!vendor) throw Error('Missing populated supplier');
          await post(
            sale('0001' + String(index).padStart(9, '0'), date('16'), a.id, vendor, '10', '7'),
          );
        }),
      );
    }
    const begin = performance.now();
    const report = await dashboard();
    const elapsed = performance.now() - begin;
    expect(report).toMatchObject({
      customerReceivables: '1200.0000',
      outstandingPayables: '954.0000',
      complete: true,
    });
    expect(report.receivables).toHaveLength(100);
    expect(report.payables).toHaveLength(15);
    const migration = readFileSync(
      resolve(
        'packages/database/prisma/migrations/20261130080000_phase08_ticketing_and_collections/migration.sql',
      ),
      'utf8',
    );
    const reportSql =
      /CREATE FUNCTION travel\.ticket_dashboard[\s\S]*?AS \$\$\s*([\s\S]*?)\s*\$\$;/.exec(
        migration,
      )?.[1];
    if (!reportSql) throw Error('Missing report query for local plan inspection');
    const params = { t: '$1', c: '$2', as_of: '$3', first_day: '$4', last_day: '$5' };
    const prepared = reportSql.replace(
      /\b(t|c|as_of|first_day|last_day)\b/g,
      (parameter) => params[parameter as keyof typeof params],
    );
    const reportContext =
      "BEGIN READ ONLY; SET LOCAL ROLE erp_migrator; SET LOCAL app.current_scope_level='company'; SET LOCAL app.journal_gateway='on'; " +
      "SET LOCAL app.current_tenant_id='" +
      fixture.tenant +
      "'; SET LOCAL app.current_company_id='" +
      fixture.company +
      "'; ";
    const dashboardPlan = sql(
      reportContext +
        'PREPARE check_ticket_query(uuid,uuid,date,date,date) AS ' +
        prepared +
        '; ' +
        "EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) EXECUTE check_ticket_query('" +
        fixture.tenant +
        "','" +
        fixture.company +
        "','" +
        date('31') +
        "','" +
        date('01') +
        "','" +
        date('31') +
        "'); ROLLBACK;",
    );
    const statementPlan = sql(
      reportContext +
        "EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT travel.ticket_statement('" +
        fixture.tenant +
        "','" +
        fixture.company +
        "','" +
        customer +
        "','" +
        date('31') +
        "','" +
        date('01') +
        "','" +
        date('31') +
        "',NULL); ROLLBACK;",
    );
    function planSummary(json: string) {
      interface Node {
        'Node Type': string;
        'Index Name'?: string;
        'Shared Hit Blocks': number;
        'Shared Read Blocks': number;
        Plans?: Node[];
      }
      const plan = (JSON.parse(json) as { 'Execution Time': number; Plan: Node }[])[0];
      if (!plan) throw Error('No PostgreSQL plan produced');
      function indexes(node: Node): string[] {
        return [
          ...(node['Index Name'] ? [node['Index Name']] : []),
          ...(node.Plans ?? []).flatMap(indexes),
        ];
      }
      return {
        milliseconds: plan['Execution Time'],
        root: plan.Plan['Node Type'],
        bufferHits: plan.Plan['Shared Hit Blocks'],
        bufferReads: plan.Plan['Shared Read Blocks'],
        indexes: [...new Set(indexes(plan.Plan))],
      };
    }
    const query = '?asOf=' + date('31') + '&from=' + date('01') + '&to=' + date('31');
    const first = ok(await maker(prefix + '/reports/receivables' + query)) as TicketStatement;
    if (!first.nextCursor) throw Error('Expected ranked continuation');
    expect(first.items).toHaveLength(50);
    const second = ok(
      await maker(
        prefix + '/reports/receivables' + query + '&cursor=' + encodeURIComponent(first.nextCursor),
      ),
    ) as TicketStatement;
    expect(second.items).toHaveLength(50);
    expect(second.version).toBe(first.version);
    expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(100);
    await post(sale('0000001011234', date('15'), customer, supplier, '1', '1'));
    expectCode(
      await maker(
        prefix + '/reports/receivables' + query + '&cursor=' + encodeURIComponent(first.nextCursor),
      ),
      409,
      'TICKET_REPORT_STALE',
    );
    const again = ok(await maker(prefix + '/reports/receivables' + query)) as TicketStatement;
    if (!again.nextCursor) throw Error('Expected ranked continuation');
    ok(
      await maker(prefix + '/parties/' + customer, 'PATCH', {
        ...op(),
        kind: 'agent',
        code: 'DEMO-AGENT',
        name: 'Renamed Synthetic Agent',
        termsDays: 30,
        creditLimit: '25000',
      }),
    );
    expectCode(
      await maker(
        prefix + '/reports/receivables' + query + '&cursor=' + encodeURIComponent(again.nextCursor),
      ),
      409,
      'TICKET_REPORT_STALE',
    );
    process.stdout.write(
      'phase08-ticket-dashboard ' +
        JSON.stringify({
          apiMs: elapsed.toFixed(2),
          debtors: 103,
          suppliers: 18,
          dashboard: planSummary(dashboardPlan),
          statement: planSummary(statementPlan),
        }) +
        '\n',
    );
  });

  it('uses the direct receivable control and preserves inactive customer history', async () => {
    const posted = await post(sale('0000098123101', date('17'), direct, supplier, '35', '30'));
    const before = await dashboard(date('17'));
    expect(before.receivables.some((p) => p.id === direct && p.balance === '35.0000')).toBe(true);
    ok(await maker(prefix + '/parties/' + direct + '/disable', 'POST', op()));
    const notEligible = await maker(prefix + '/documents', 'POST', {
      ...op(),
      draft: sale('0000098123102', date('18'), direct, supplier),
    });
    expectCode(notEligible, 422, 'TICKET_CUSTOMER_INELIGIBLE');
    const collected = await post(
      receipt([{ itemId: posted.id, amount: '35' }], '35', date('19'), direct),
    );
    expect(collected.journalId).toBeTruthy();
    const query = '?asOf=' + date('18') + '&from=' + date('01') + '&to=' + date('18');
    const statement = ok(await maker(prefix + '/statements/' + direct + query)) as TicketStatement;
    expect(statement.party?.balance).toBe('35.0000');
    expect(statement.entries.map((row) => row.kind)).toEqual(['receivable']);
    const large = await prepare(
      sale('0000098123103', date('20'), customer, supplier, '26000', '100'),
    );
    expectCode(
      await maker(document(large.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      422,
      'TICKET_CREDIT_LIMIT_EXCEEDED',
    );
  });

  it('isolates master entries, requires MFA to create, and snapshots scoped ticket references', async () => {
    const path = prefix + '/masters';
    const route = {
      ...op(),
      kind: 'route',
      code: 'WORK-ROUTE',
      name: 'Penang to Kuala Lumpur',
      sector: 'PEN-KUL',
    };
    const ordinary = await session('preparer', false);
    const readOnly = await session('reader', false);
    expectCode(await ordinary(path, 'POST', route), 403, 'MFA_ASSURANCE_REQUIRED');
    expectCode(await readOnly(path, 'POST', route), 403, 'INSUFFICIENT_PERMISSIONS');
    const created = ok(await maker(path, 'POST', route), 201) as Result;
    expect(ok(await maker(path, 'POST', route), 201)).toEqual({ id: created.id, replayed: true });
    expect(ok(await maker(path + '/operations/' + route.operationId))).toEqual({
      outcome: 'committed',
      id: created.id,
    });
    expectCode(
      await maker(path, 'POST', { ...route, name: 'Changed' }),
      409,
      'TICKET_OPERATION_MISMATCH',
    );
    expectCode(await maker(path, 'POST', { ...route, ...op() }), 409, 'TICKET_MASTER_CODE_EXISTS');
    expect(ok(await readOnly(path + '?kind=route&search=WORK-ROUTE'))).toMatchObject([
      { id: created.id, sector: 'PEN-KUL' },
    ]);
    expect(ok(await maker(path + '?kind=route', 'GET', undefined, fixture.second))).toEqual([]);
    const foreign = ok(
      await maker(
        path,
        'POST',
        {
          ...op(),
          kind: 'source',
          code: 'FOREIGN',
          name: 'Other company source',
        },
        fixture.second,
      ),
      201,
    ) as Result;
    const source = ok(
      await maker(path, 'POST', {
        ...op(),
        kind: 'source',
        code: 'SOURCE',
        name: 'Scoped issuing desk',
      }),
      201,
    ) as Result;
    const draft = {
      ...sale('0000098123456'),
      routeId: created.id,
      route: 'Incorrect client route',
      sector: 'Incorrect sector',
      sourceId: source.id,
      purchaseSource: 'Incorrect client source',
    };
    expectCode(
      await maker(prefix + '/documents', 'POST', {
        ...op(),
        draft: { ...draft, sourceId: foreign.id },
      }),
      422,
      'TICKET_MASTER_UNAVAILABLE',
    );
    const saved = await prepare(draft);
    const result = ok(await maker(document(saved.id))) as TicketDetail;
    expect(result.draft).toMatchObject({
      routeId: created.id,
      route: 'Penang to Kuala Lumpur',
      sector: 'PEN-KUL',
      sourceId: source.id,
      purchaseSource: 'Scoped issuing desk',
    });
  });
});
