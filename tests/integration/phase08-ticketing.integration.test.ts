import { addFinancialDecimals, compareDecimals, parseFinancialDecimal } from '@erp/financial-math';
import type { JournalDraft, JournalWorkflowSummary, ServiceSetup } from '@erp/contracts';
import {
  paymentApprovalKinds,
  type PaymentApprovalSettings,
  type PaymentApprovalTask,
  type PaymentApprovalDetail,
} from '@erp/contracts';
import {
  voucherPrintTotal,
  type VoucherLedger,
} from '../../apps/web/src/features/journals/voucher-print-data';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { captureRequest, captureCheckpoint, capturePlans, runCapacity } from './debug09-capacity';
import {
  comparativeDate,
  incomeStatementLines,
  verifyCashReport,
  verifyIncomeStatement,
  verifyPartyStatement,
  verifyTrialBalance,
} from '../../apps/web/src/features/reports/ledger-print-data';
import type * as BspWorkerModule from '../../apps/worker/src/bsp-worker.service';
import type * as ExceptionWorkerModule from '../../apps/worker/src/exception-scan-worker.service';
import type { BspFeed, BspDetail, BspOverview, BspReviewResult } from '@erp/contracts';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type {
  AccountDto as Account,
  AccountGroupDto as Group,
  AssetRegister,
  BranchAccessDirectory,
  ExceptionDetail,
  ExceptionExport,
  ExceptionPage,
  ExceptionScanResult,
  FinancialStatementsReport,
  IurPage,
  LedgerManagementReport,
  PayrollRun,
  PayrollWorkspace,
  SabreDetail,
  SabreEnsQueue,
  SabreIndex,
  StaffChatResponse,
  TicketDashboard,
  TicketDetail,
  TicketLookups,
  TicketReceiptDraft,
  TicketRefundDraft,
  TicketRefundSource,
  TicketSaleDraft,
  TicketSaleRegister,
  SupplierPaymentDraft,
  SupplierCorrectionDraft,
  SupplierPayableItem,
  TicketStatement,
  TrialBalanceReport as Trial,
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
  correlation?: string;
  status: number;
  data: unknown;
}
interface Result {
  id: string;
  journalId?: string;
  replayed?: boolean;
}
// The owned fixture includes cold child imports, container readiness and a bounded Prisma replay.
const currencyRehearsal = process.env.ERP_TEST_CURRENCY_REHEARSAL;
const passwordTransactions = process.env.ERP_TEST_PASSWORD_TRANSACTIONS === '1';
const fixtureCurrency = currencyRehearsal === 'BDT' ? 'BDT' : 'MYR';
const fixtureSetupTimeoutMs =
  currencyRehearsal || process.env.ERP_TEST_FINANCE_RULE === '1' ? 300_000 : 180_000;
const prefix = 'travel/ticketing';
const year = new Intl.DateTimeFormat('en-MY', {
  year: 'numeric',
  timeZone: currencyRehearsal === 'BDT' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur',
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
  const inboxFixture = process.env.ERP_TEST_EXCEPTIONS === '1';
  const response = await fetch(base + path, {
    method,
    headers: {
      ...headers,
      ...(body && { 'content-type': 'application/json' }),
      ...(inboxFixture && { connection: 'close' }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(inboxFixture ? 30000 : 15000),
  });
  const payload = await response.text();
  let data: unknown = null;
  if (payload || (response.status !== 202 && response.status !== 204)) {
    try {
      data = JSON.parse(payload) as unknown;
    } catch (error) {
      const endpoint = new URL(path, base).pathname;
      throw new Error(
        `Expected a JSON response from ${method} ${endpoint} (${String(response.status)})`,
        { cause: error },
      );
    }
  }
  return {
    status: response.status,
    data,
    ...(process.env.ERP_TEST_OPERATIONS_CAPACITY === '1' && {
      correlation: response.headers.get('x-correlation-id') ?? undefined,
    }),
  };
}
function ok(r: ResponseBody, status = 200) {
  expect(r.status, JSON.stringify(r.data)).toBe(status);
  return r.data;
}
function expectCode(response: ResponseBody, status: number, code: string) {
  expect(response.status, JSON.stringify(response.data)).toBe(status);
  expect(response.data).toMatchObject({ code });
}
function ownedFixture(input: string): Fixture {
  const fixture = JSON.parse(input) as Fixture;
  if (
    ![fixture.api, fixture.auth].every((item) => /^http:\/\/127\.0\.0\.1:\d+$/.test(item)) ||
    !/^[a-f0-9]{64}$/.test(fixture.container) ||
    ![fixture.tenant, fixture.company, fixture.second].every((id) => /^[a-f0-9-]{36}$/.test(id))
  ) {
    throw new Error('Fixture did not bind as a disposable localhost service');
  }
  return fixture;
}

function setupLaunch(receiptUpgrade: boolean): { child?: ChildProcess; parsed: Promise<Fixture> } {
  const prepared = process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE;
  if (passwordTransactions && (!currencyRehearsal || process.env.ERP_LOCAL_AUTHENTICATOR !== '1'))
    throw Error('Password transactions require the owned MYR or BDT authenticator fixture.');
  if (currencyRehearsal && (prepared || !['MYR', 'BDT'].includes(currencyRehearsal)))
    throw Error('Use a new disposable payment rehearsal database for MYR or BDT only.');
  if (prepared) {
    if (process.env.ERP_TEST_EXCEPTIONS !== '1')
      throw new Error('A prepared fixture is available only for opted-in exception acceptance');
    return { parsed: Promise.resolve(ownedFixture(readFileSync(prepared, 'utf8'))) };
  }
  const env = {
    ...process.env,
    ERP_TICKETING_TEST_API_ONLY: '1',
    ERP_TEST_RECEIPT_UPGRADE: receiptUpgrade ? '1' : '0',
    ...(currencyRehearsal && { ERP_TEST_REFUND_POSTING: '1' }),
    ERP_BROWSER_CONTROL_KEY: randomBytes(32).toString('hex'),
    // Keep the two disposable financial-control listeners separate in paired runs.
    ERP_DEMO_PORT: currencyRehearsal === 'BDT' ? '3767' : '3757',
  };
  const childStarted = performance.now();
  const child = spawn(process.execPath, [resolve('tests/browser/local-workspace.mjs')], {
    env,
    cwd: resolve('.'),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const { stdout, stderr } = child;
  if (!stdout || !stderr) throw Error('Missing fixture output pipes');
  const parsed = new Promise<Fixture>((done, fail) => {
    let output = '',
      errors = '';
    let logRemainder = '';
    stdout.on('data', (chunk: Buffer) => {
      if (process.env.ERP_TEST_OPERATIONS_CAPACITY === '1') {
        const lines = (logRemainder + chunk.toString()).split(/\r?\n/);
        logRemainder = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('{') || !line.includes('database.transaction.failed')) continue;
          const event = JSON.parse(line) as Record<string, unknown>;
          const metadata = Object.fromEntries(
            [
              'event',
              'correlationId',
              'pid',
              'elapsedMs',
              'databaseCode',
              'errorClass',
              'poolTotal',
              'poolWaiting',
            ].map((field) => [field, event[field]]),
          );
          process.stdout.write('DEBUG09_DATABASE_FAILURE ' + JSON.stringify(metadata) + '\n');
        }
      }
      if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS === '1') {
        for (const line of chunk.toString().split(/\r?\n/)) {
          if (line.startsWith('RELEASE_FIXTURE ') && line.endsWith('}')) {
            process.stdout.write(
              line.slice(0, -1) +
                ',"parentElapsedMs":' +
                String(Math.round(performance.now() - childStarted)) +
                '}\n',
            );
          } else if (line.startsWith('{"event":"disposable-postgres-relay-closed"')) {
            process.stdout.write(line + '\n');
          }
        }
      }
      output = (output + chunk.toString()).slice(-8192);
      const result = /Ticketing API fixture (\{[^\r\n]+\})/.exec(output);
      if (!result?.[1]) return;
      try {
        done(ownedFixture(result[1]));
      } catch (error) {
        fail(
          error instanceof Error
            ? error
            : new Error('Invalid prepared fixture metadata', { cause: error }),
        );
      }
    });
    stderr.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-8192);
    });
    child.once('error', fail);
    child.once('close', (code) => {
      fail(
        new Error(
          'Disposable ticketing fixture stopped ' + String(code) + ' ' + errors.slice(-5500),
        ),
      );
    });
  });
  return { child, parsed };
}

describe('Phase 08 ticket sources and open-item controls', () => {
  let child: ChildProcess | undefined;
  let fixture: Fixture;
  let maker: Request, checker: Request, other: Request;
  // Reader tokens last 18 seconds for browser refresh tests. Obtain a valid
  // restricted session before each check, without retrying the request.
  const reader: Request = async (...args) => (await session('reader', false))(...args);
  let issuingBranch: string | undefined;
  let customer: string, supplier: string, bank: string, cash: string, direct: string;
  async function session(
    who: string,
    aal = !passwordTransactions,
    workspaceBranch?: string,
  ): Promise<Request> {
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
    return async (route, method = 'GET', payload, company = fixture.company) => {
      const start = performance.now();
      try {
        const reply = await json(fixture.api, '/api/v1/' + route, method, payload, {
          authorization: 'Bearer ' + credentials.access_token,
          'x-tenant-id': fixture.tenant,
          'x-company-id': company,
          ...(workspaceBranch && { 'x-workspace-branch': workspaceBranch }),
        });
        captureRequest(
          who,
          company,
          route,
          method,
          payload,
          start,
          reply.status,
          reply.data,
          reply.correlation,
        );
        return reply;
      } catch (error) {
        captureRequest(who, company, route, method, payload, start, 0, {
          code: error instanceof Error ? error.name : 'TRANSPORT',
        });
        throw error;
      }
    };
  }
  // Only the synthetic installation administrator configures the fixture with
  // a second factor. All transaction actors keep their signed password sessions.
  let authenticatorVersion: number;
  async function setFixtureAuthenticator(mode: 'on' | 'off') {
    if (!passwordTransactions || child?.exitCode !== null)
      throw Error('Expected a fresh, owned transaction fixture.');
    const owner = await session('administrator', true);
    const result = ok(
      await owner('workspace-authenticator', 'PATCH', {
        mode,
        verifyDraftPeriods: mode === 'on',
        version: authenticatorVersion,
        reason: 'Disposable currency transaction rehearsal',
      }),
    );
    authenticatorVersion++;
    expect(result).toMatchObject({ mode, version: authenticatorVersion });
  }
  async function expectProtectedWriteDenied(who: string, path: string, payload: object) {
    // Even in a password-only rehearsal, prove that switching protection back on
    // immediately denies the identical write before exercising its happy path.
    const ordinary = await session(who, false);
    if (passwordTransactions) await setFixtureAuthenticator('on');
    try {
      expect((await ordinary(path, 'POST', payload)).status).toBe(403);
    } finally {
      if (passwordTransactions) await setFixtureAuthenticator('off');
    }
  }
  // The suite includes January sales and current-day walk-ins. Use the owner's
  // normal settings endpoint, with no loss grant or additional staff powers.
  async function configureFixtureReceiptDates(company: string) {
    if (child?.exitCode !== null || process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE)
      throw Error('Expected a fresh owned integration fixture.');
    const staff = sql(`BEGIN;
      DO $fixture$
      DECLARE u uuid; t uuid := '${fixture.tenant}'; c uuid := '${company}';
      BEGIN
        SELECT m.user_id INTO STRICT u FROM platform.company_memberships m
          JOIN platform.users s ON s.id=m.user_id
          WHERE (m.tenant_id,m.company_id)=(t,c) AND m.status='active' AND s.display_name='Demo administrator';
        IF platform.company_owner(t,c) IS NOT NULL OR EXISTS(SELECT FROM platform.subscriptions WHERE tenant_id=t)
          THEN RAISE EXCEPTION 'Unexpected existing owner or subscriber'; END IF;
        INSERT INTO platform.company_owner_history(tenant_id,company_id,version,owner_id,actor_id,action)
          VALUES(t,c,1,u,u,'enrol');
      END $fixture$;
      SELECT m.user_id FROM platform.company_memberships m JOIN platform.users s ON s.id=m.user_id
        WHERE (m.tenant_id,m.company_id)=('${fixture.tenant}','${company}')
          AND m.status='active' AND s.display_name='Demo preparer';
      COMMIT;`);
    expect(staff).toMatch(/^[a-f0-9-]{36}$/i);
    const owner = await session('administrator', true);
    const path = prefix + '/receipt-permissions';
    expect(ok(await owner(path + '?userId=' + staff, 'GET', undefined, company))).toMatchObject({
      mode: 'today',
      version: 0,
      losses: [],
    });
    const today = companyToday();
    const rule = {
      userId: staff,
      mode: 'range',
      pastDays: 0,
      futureDays: 0,
      from: date('01'),
      to: company === fixture.company && today > date('31') ? today : date('31'),
      losses: [],
    };
    expect(
      ok(await owner(path, 'POST', { ...op(), version: 0, ...rule }, company), 201),
    ).toMatchObject({
      mode: 'range',
      version: 1,
      from: rule.from,
      to: rule.to,
      losses: [],
    });
  }

  async function startFixture(receiptUpgrade = false) {
    const started = performance.now();
    const stage = (name: string) => {
      if (process.env.ERP_TEST_RELEASE_DIAGNOSTICS === '1')
        process.stdout.write(
          'RELEASE_FIXTURE ' +
            JSON.stringify({
              fixture: 'phase08',
              stage: name,
              elapsedMs: Math.round(performance.now() - started),
            }) +
            '\n',
        );
    };
    stage('start owned ticketing fixture');
    const launched = setupLaunch(receiptUpgrade);
    child = launched.child;
    fixture = await launched.parsed;
    stage('local auth and restricted API available');
    if (passwordTransactions) {
      authenticatorVersion = 1;
      await setFixtureAuthenticator('off');
    }
    [maker, checker, other] = await Promise.all([
      session('preparer'),
      session('checker'),
      session('executor'),
    ]);
    if (passwordTransactions) {
      for (const actor of [maker, checker, other]) {
        expect(ok(await actor('me/permissions'))).toMatchObject({
          mfaLevel: 'aal1',
          authenticator: {
            mode: 'off',
            installationAdministrator: false,
            localTransactionTest: true,
          },
        });
      }
      process.stdout.write('PASSWORD_ONLY_ASSURANCE ' + fixtureCurrency + '\n');
    }
    stage('verified sessions available');
    const found = ok(await maker(prefix + '/lookups')) as TicketLookups;
    issuingBranch = found.branches?.[0]?.id;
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
    if (!receiptUpgrade && !currencyRehearsal && !process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE) {
      await configureFixtureReceiptDates(fixture.company);
      await configureFixtureReceiptDates(fixture.second);
    }
    stage('required account and party mappings available');
  }
  async function stopFixture() {
    if (child?.exitCode === null) {
      const exited = once(child, 'exit');
      child.send('stop-owned-fixture');
      await exited;
    }
  }
  beforeAll(() => startFixture(), fixtureSetupTimeoutMs);
  afterAll(stopFixture);
  it('keeps staff chat private, scoped, idempotent and read only after viewing', async () => {
    const path = 'operations/chat';
    const help = (who: Request, request: object) =>
      who(path, 'POST', { channel: 'staff', action: 'help', request });
    const ticket = {
      mode: 'open',
      requestId: randomUUID(),
      priority: 'High',
      title: 'Test request',
      body: 'Synthetic message',
    };
    const results = await Promise.all([help(maker, ticket), help(maker, ticket)]);
    const cases = results.map((r) => (ok(r) as StaffChatResponse).cases);
    expect(cases[0]).toHaveLength(1);
    expect(cases[0]).toEqual(cases[1]);
    const supportId = cases[0]?.[0]?.id;
    expect(supportId).toBeTruthy();
    expect(cases[0]?.[0]?.posts).toMatchObject([{ from: 'Staff', body: ticket.body }]);
    expect((await help(maker, { ...ticket, body: 'Changed text' })).status).toBe(409);
    expect(
      (await help(maker, { ...ticket, requestId: randomUUID(), internalNotes: [] })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(ok(await help(checker, { mode: 'list' }))).toMatchObject({ cases: [] });
    const answer = { mode: 'reply', ticket: supportId, requestId: randomUUID(), body: 'Update' };
    expect((await help(checker, answer)).status).toBe(403);
    expect((await help(other, answer)).status).toBe(403);
    ok(await help(maker, answer));
    ok(await help(maker, answer));
    const close = { mode: 'close', ticket: supportId, requestId: randomUUID() };
    expect(ok(await help(maker, close))).toMatchObject({ cases: [{ status: 'Closed' }] });
    expect((await help(maker, { ...answer, requestId: randomUUID() })).status).toBe(409);
    expect(
      ok(await help(maker, { ...close, mode: 'reopen', requestId: randomUUID() })),
    ).toMatchObject({ cases: [{ status: 'Open' }] });
    const refreshed = ok(await help(maker, { mode: 'list' })) as StaffChatResponse;
    expect(refreshed.cases?.[0]?.posts.map((p) => p.body)).toEqual([
      ticket.body,
      answer.body,
      'Closed by staff',
      'Reopened by staff',
    ]);
    expect(JSON.stringify(refreshed)).not.toContain('internal');
    expect(JSON.stringify(refreshed)).not.toContain(ticket.requestId);
    // Session authorization in this disposable fixture emulates the isolated desktop login.
    expect(
      sql(
        `SELECT has_function_privilege('erp_app_runtime','reporting.local_brief()','EXECUTE'), reporting.local_brief() IS NULL`,
      ),
    ).toBe('f|t');
    sql(`CREATE ROLE erp_local_support NOINHERIT NOBYPASSRLS;
        GRANT USAGE ON SCHEMA business TO erp_local_support;
        GRANT EXECUTE ON FUNCTION business.local_support(uuid,jsonb) TO erp_local_support;`);
    const operator = randomUUID();
    const inbox = (body: object) =>
      JSON.parse(
        sql(`SET SESSION AUTHORIZATION erp_local_support;
      SELECT business.local_support('${operator}', '${JSON.stringify(body).replaceAll("'", "''")}'::jsonb);`),
      ) as unknown;
    expect(
      sql(`SELECT has_table_privilege('erp_local_support','business.support_cases','SELECT'),
       has_table_privilege('erp_local_support','business.staff_messages','SELECT'),
       has_table_privilege('erp_local_support','accounting.journal_entries','SELECT'),
       has_function_privilege('erp_app_runtime','business.local_support(uuid,jsonb)','EXECUTE')`),
    ).toBe('f|f|f|f');
    expect(inbox({ mode: 'list' })).toMatchObject({
      connected: true,
      cases: [{ title: ticket.title, notes: [] }],
    });
    const post = {
      mode: 'reply',
      ticket: supportId,
      requestId: randomUUID(),
      body: "We'll check it.",
    };
    const note = {
      ...post,
      mode: 'note',
      requestId: randomUUID(),
      body: 'Only operators see this',
    };
    expect(inbox(note)).toMatchObject({ cases: [{ notes: [{ body: note.body }] }] });
    const firstReply = inbox(post);
    expect(firstReply).toMatchObject({ cases: [{ status: 'Waiting for staff' }] });
    expect(inbox(post)).toEqual(firstReply);
    expect(inbox({ ...post, body: 'Replay conflict' })).toBe(false);
    const withReply = ok(await help(maker, { mode: 'list' })) as StaffChatResponse;
    expect(withReply.cases?.[0]?.posts.at(-1)).toMatchObject({ from: 'Support', body: post.body });
    expect(JSON.stringify(withReply)).not.toContain(note.body);
    expect(JSON.stringify(withReply)).not.toContain(operator);
    expect(ok(await help(checker, { mode: 'list' }))).toMatchObject({ cases: [] });
    expect(
      inbox({ mode: 'status', ticket: supportId, status: 'Resolved', requestId: randomUUID() }),
    ).toMatchObject({ cases: [{ status: 'Resolved' }] });
    expect(inbox({ ...post, requestId: randomUUID() })).toBe(false);
    expect(ok(await help(maker, { mode: 'list' }))).toMatchObject({
      cases: [{ status: 'Resolved' }],
    });
    expect(
      sql(
        `SELECT count(*) FROM business.support_cases WHERE history @> '[{"actor":"${operator}","mode":"reply"}]'`,
      ),
    ).toBe('1');
    sql(
      'REVOKE EXECUTE ON FUNCTION business.local_support(uuid,jsonb) FROM erp_local_support; REVOKE USAGE ON SCHEMA business FROM erp_local_support; DROP ROLE erp_local_support;',
    );

    const identify = async (who: Request) => (ok(await who('me')) as { id: string }).id;
    const a = await identify(maker),
      b = await identify(checker);
    const target = { peer: b, branchId: null };
    const sync = { channel: 'staff', action: 'sync' };
    const view = async (who: Request, peer: string, extra: object = {}) =>
      ok(
        await who(path, 'POST', { ...sync, target: { peer, branchId: null }, ...extra }),
      ) as StaffChatResponse;
    const data = ok(await maker(path, 'POST', sync)) as StaffChatResponse;
    expect(data.contacts.some((row) => row.peer === b)).toBe(true);
    expect(data.contacts.some((row) => row.peer === a)).toBe(false);
    const msg = {
      channel: 'staff',
      action: 'send',
      target,
      clientId: randomUUID(),
      text: 'Synthetic private message',
    };
    const responses = await Promise.all([maker(path, 'POST', msg), maker(path, 'POST', msg)]);
    responses.forEach((r) => ok(r));
    expect((await maker(path, 'POST', { ...msg, text: 'changed' })).status).toBe(409);
    expect(
      (await maker(path, 'POST', { ...msg, target: { peer: a, branchId: null } })).status,
    ).toBe(403);
    expect(
      (await maker(path, 'POST', { ...msg, target: { peer: b, branchId: randomUUID() } })).status,
    ).toBe(403);
    expect(
      (await maker(path, 'POST', { ...msg, channel: 'seri-ai' })).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await maker(path, 'POST', { ...msg, senderId: b })).status).toBeGreaterThanOrEqual(400);
    expect((await maker(path, 'POST', { ...msg, text: '  ' })).status).toBeGreaterThanOrEqual(400);
    expect((await view(other, a)).messages).toHaveLength(0);
    const incoming = await view(checker, a, { typing: true });
    expect(incoming.messages).toMatchObject([{ text: msg.text, read: false, mine: false }]);
    expect(incoming.contacts.find((r) => r.peer === a)?.unread).toBe(1);
    expect((await view(maker, b)).contacts.find((r) => r.peer === b)?.typing).toBe(true);
    ok(await maker(path, 'POST', { ...msg, clientId: randomUUID(), text: 'Newer' }));
    const seen = await view(checker, a, { seen: incoming.messages[0]?.sequence });
    expect(seen.contacts.find((r) => r.peer === a)?.unread).toBe(1);
    expect((await view(maker, b)).messages).toMatchObject([
      { mine: true, read: true },
      { mine: true, read: false },
    ]);
    expect((await view(checker, a, { before: seen.messages[1]?.sequence })).messages).toHaveLength(
      1,
    );
    expect((await maker(path, 'POST', sync, randomUUID())).status).toBeGreaterThanOrEqual(400);
    const room = {
      action: 'room',
      channel: 'staff',
      clientId: randomUUID(),
      branchId: null,
      name: 'Ops team',
      members: [b],
      announcement: false,
    };
    expect((await maker(path, 'POST', { ...room, members: [randomUUID()] })).status).toBe(403);
    ok(await maker(path, 'POST', room));
    const groups = (ok(await maker(path, 'POST', room)) as StaffChatResponse).contacts.filter(
      (x) => x.group,
    );
    expect(groups).toHaveLength(1);
    if (!groups[0]) throw Error('Missing staff room after creation');
    const group = { peer: groups[0].peer, branchId: null };
    const file = { name: 'notes.txt', type: 'text/plain', data: 'SGVsbG8=' };
    const send = { ...msg, clientId: randomUUID(), text: 'Team only', file, target: group };
    const sent = ok(await maker(path, 'POST', send)) as StaffChatResponse;
    const message = sent.messages[0];
    if (!message) throw Error('Missing staff attachment message');
    const sequence = message.sequence;
    expect(message.attachment).toBe('notes.txt');
    expect(JSON.stringify(sent)).not.toContain(file.data);
    const fetchFile = { channel: 'staff', action: 'download', target: group, sequence };
    expect((await other(path, 'POST', fetchFile)).status).toBe(403);
    expect((await other(path, 'POST', { ...sync, target: group })).status).toBe(403);
    expect(ok(await checker(path, 'POST', fetchFile))).toMatchObject({ file });
    expect(
      (await checker(path, 'POST', { ...fetchFile, target: { peer: a, branchId: null } })).status,
    ).toBe(403);
    ok(await checker(path, 'POST', { ...fetchFile, action: 'react', emoji: '👍' }));
    const received = await view(checker, group.peer, { seen: sequence });
    expect(received.messages[0]?.reactions).toMatchObject([{ emoji: '👍', count: 1, mine: true }]);
    expect(received.contacts.find((x) => x.peer === group.peer)?.unread).toBe(0);
    ok(
      await checker(path, 'POST', {
        ...msg,
        target: group,
        clientId: randomUUID(),
        reply: sequence,
        text: 'Thanks!',
      }),
    );
    expect((await view(maker, group.peer)).messages[1]?.reply).toBe('Team only');
    expect(
      (await maker(path, 'POST', { ...msg, clientId: randomUUID(), reply: sequence })).status,
    ).toBe(403);
    expect((await maker(path, 'POST', { ...msg, file: { ...file, name: 'run.exe' } })).status).toBe(
      422,
    );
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
  function enrolRehearsalOwner() {
    if (!currencyRehearsal || process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE)
      throw Error('Approval setup requires a fresh currency rehearsal fixture.');
    // Bind the test maker only inside the newly allocated container. Never replace an owner.
    sql(`DO $fixture$
      DECLARE u uuid; t uuid := '${fixture.tenant}'; c uuid := '${fixture.company}';
      BEGIN
        SELECT m.user_id INTO STRICT u FROM platform.company_memberships m
          JOIN platform.users s ON s.id=m.user_id
          WHERE (m.tenant_id,m.company_id)=(t,c) AND m.status='active' AND s.display_name='Demo preparer';
        IF platform.company_owner(t,c) IS NULL AND NOT EXISTS(SELECT FROM platform.subscriptions WHERE tenant_id=t) THEN
          INSERT INTO platform.company_owner_history(tenant_id,company_id,version,owner_id,actor_id,action)
            VALUES(t,c,1,u,u,'enrol');
        END IF;
        IF platform.company_owner(t,c) IS DISTINCT FROM u THEN RAISE EXCEPTION 'Unexpected fixture owner'; END IF;
      END $fixture$;`);
  }
  function expireTicketApproval(documentId: string) {
    // Exercise the deferred commit check under the document's actual preparer.
    // A missing actor is deliberately denied by the branch policies.
    expect(documentId).toMatch(/^[a-f0-9-]{36}$/i);
    const expired = sql(`BEGIN;
      SET LOCAL app.current_scope_level='company';
      SET LOCAL app.current_tenant_id='${fixture.tenant}';
      SET LOCAL app.current_company_id='${fixture.company}';
      SELECT set_config('app.current_actor_id',prepared_by::text,true) IS NOT NULL
        FROM travel.ticket_documents WHERE tenant_id='${fixture.tenant}'
        AND company_id='${fixture.company}' AND id='${documentId}';
      UPDATE travel.ticket_documents SET expires_at=now()-interval '1 second'
        WHERE tenant_id='${fixture.tenant}' AND company_id='${fixture.company}'
        AND id='${documentId}' RETURNING id;
      COMMIT;`);
    expect(expired.split(/\r?\n/)).toEqual(['t', documentId]);
  }
  function companyToday() {
    return sql(
      "SELECT (now() AT TIME ZONE timezone)::date::text FROM platform.companies WHERE id='" +
        fixture.company +
        "'",
    );
  }
  it.runIf(process.env.ERP_TEST_SERVICES === '1')(
    'reconciles custom service vouchers and settlements against confirmed journals',
    async () => {
      if (!currencyRehearsal) throw Error('Use the disposable company');
      sql(readFileSync(resolve('tests/browser/confirmed-voucher-fixture.sql'), 'utf8'));
      const path = 'accounting/service-vouchers',
        review = 'accounting/payment-approvals/';
      const setup = ok(await maker(path + '?view=setup')) as ServiceSetup;
      const account = (code: string) => setup.accounts.find((a) => a.code === code)?.id;
      const field = randomUUID();
      const template = {
        ...op(),
        expectedRevision: 0,
        name: 'Visa Processing',
        prefix: 'VISA',
        active: true,
        position: 1,
        recognition: 'gross',
        fields: [
          {
            key: field,
            label: 'Country',
            type: 'choice',
            required: true,
            options: ['US', 'UK'],
            print: true,
          },
        ],
        accounts: {
          receivable: account('1261'),
          income: account('4261'),
          cost: account('5261'),
          payable: account('2261'),
          tax: account('2262'),
        },
        route: {
          primaryId: setup.reviewers.find((s) => s.name === 'Demo checker')?.id,
          fallbackId: setup.reviewers.find((s) => s.name === 'Demo executor')?.id,
          emailEnabled: true,
        },
      };
      await expectProtectedWriteDenied('preparer', path + '/template', template);
      const saved = ok(await maker(path + '/template', 'POST', template)) as Result;
      expect(ok(await maker(path + '/template', 'POST', template))).toEqual(saved);
      expect(ok(await maker(path + '?view=menu'))).toMatchObject([
        { id: saved.id, name: template.name },
      ]);
      expect((await maker(path + '/template', 'POST', { ...template, ...op() })).status).toBe(409);
      const invoice = {
        ...op(),
        templateId: saved.id,
        templateRevision: 1,
        date: date('20'),
        backdateReason,
        expectedRevision: 0,
        customer: { id: customer, name: 'Synthetic customer' },
        supplier: { id: supplier, name: 'Synthetic supplier' },
        values: { [field]: 'UK' },
        lines: [{ description: 'Visa', quantity: '2', price: '250', cost: '175', tax: '10' }],
        submit: false,
      };
      expect(
        (await maker(path + '/invoice', 'POST', { ...invoice, values: { [field]: 'bad' } })).status,
      ).toBe(422);
      const draft = ok(await maker(path + '/invoice', 'POST', invoice)) as Result;
      const detail = path + '?view=detail&documentId=' + draft.id;
      expect(ok(await maker(detail))).toMatchObject({ state: 'draft' });
      expect((await maker(detail, 'GET', undefined, fixture.second)).status).toBeGreaterThanOrEqual(
        400,
      );
      const submit = {
        ...invoice,
        ...op(),
        documentId: draft.id,
        expectedRevision: 1,
        submit: true,
      };
      const action = async (data: object) => {
        const req = {
          ...op(),
          date: invoice.date,
          backdateReason,
          documentId: draft.id,
          reference: 'Synthetic',
          ...data,
        };
        const url = path + ('submit' in data ? '/invoice' : '/activity');
        const r = ok(await maker(url, 'POST', req)) as { requestId: string };
        expect(ok(await maker(url, 'POST', req))).toEqual(r);
        const url2 = review + r.requestId;
        const task = ok(await checker(url2)) as PaymentApprovalDetail;
        expect(task.serviceReference).toMatch(/^VISA-/);
        const decision = {
          ...op(),
          decision: 'approve',
          expectedVersion: task.version,
          digest: task.digest,
        };
        expect((await maker(url2 + '/decision', 'POST', decision)).status).toBe(403);
        expect(ok(await maker(detail))).toMatchObject({ pending: true });
        const result = ok(await checker(url2 + '/decision', 'POST', decision));
        expect(result).toMatchObject({
          state: 'posted',
          journalId: expect.any(String),
          currency: currencyRehearsal,
        });
        expect(ok(await checker(url2 + '/decision', 'POST', decision))).toEqual(result);
      };
      await action(submit);
      expect(ok(await maker(detail))).toMatchObject({
        state: 'posted',
        due: '510.0000',
        payable: '350.0000',
      });
      await action({
        kind: 'collect',
        payments: [
          { accountId: cash, amount: '150' },
          { accountId: bank, amount: '300' },
        ],
      });
      expect(
        (
          await maker(path + '/activity', 'POST', {
            ...op(),
            date: invoice.date,
            documentId: draft.id,
            kind: 'collect',
            reference: 'Too much',
            payments: [{ accountId: bank, amount: '61' }],
          })
        ).status,
      ).toBe(422);
      await action({ kind: 'pay', payments: [{ accountId: bank, amount: '350' }] });
      await action({ kind: 'credit', sale: '100', cost: '50', tax: '0' });
      await action({ kind: 'refund', payments: [{ accountId: cash, amount: '40' }] });
      await action({ kind: 'recover', payments: [{ accountId: bank, amount: '50' }] });
      expect(ok(await maker(path + '?view=report'))).toMatchObject({
        items: [
          {
            sale: '400.0000',
            received: '410.0000',
            cost: '300.0000',
            paid: '300.0000',
            due: '0.0000',
            payable: '0.0000',
            margin: '100.0000',
          },
        ],
      });
      expect(sql('select count(*) from accounting.journal_entries')).toBe('6');
      expect(
        sql(
          'select count(*) from (select journal_id from accounting.journal_lines group by journal_id having sum(base_debit)<>sum(base_credit)) bad',
        ),
      ).toBe('0');
      expect(
        sql(
          "select sum(base_debit-base_credit) from accounting.journal_lines l join accounting.accounts a on a.id=l.account_id where a.code in ('1261','2261')",
        ),
      ).toBe('0.0000');
      enrolRehearsalOwner();
      const policy = ok(await maker(review + 'settings')) as PaymentApprovalSettings;
      const rules = paymentApprovalKinds.map((kind) => ({
        kind,
        primaryId: template.route.primaryId,
        fallbackId: template.route.fallbackId,
        secondId: null,
        secondFrom: null,
        escalateAfterHours: 1,
        emailEnabled: false,
      }));
      ok(
        await maker(review + 'settings', 'POST', {
          expectedRevision: policy.revision,
          enabled: true,
          rules,
        }),
      );
      await action({ kind: 'credit', sale: '10', cost: '0', tax: '0' });
      await action({ kind: 'refund', payments: [{ accountId: cash, amount: '10' }] });
      expect(
        sql('select count(*) from finance.payment_approval_requests where policy_revision=1'),
      ).toBe('2');
      expect(ok(await maker(detail))).toMatchObject({
        state: 'posted',
        due: '0.0000',
        payable: '0.0000',
      });
      ok(
        await maker(path + '/template', 'POST', {
          ...template,
          ...op(),
          id: saved.id,
          expectedRevision: 1,
          active: false,
        }),
      );
      expect(ok(await maker(path + '?view=menu'))).toEqual([]);
      expect(ok(await maker(detail))).toMatchObject({ template: { revision: 1, active: true } });
      expect((await maker(path + '/invoice', 'POST', { ...invoice, ...op() })).status).toBe(409);

      const fee = ok(
        await maker(path + '/template', 'POST', {
          ...template,
          ...op(),
          name: 'Travel insurance',
          prefix: 'INS',
          recognition: 'fee',
          route: undefined,
          accounts: { ...template.accounts, cost: undefined },
        }),
      ) as Result;
      const insurance = { ...invoice, ...op(), templateId: fee.id, submit: true };
      const first = ok(await maker(path + '/invoice', 'POST', insurance)) as {
        id: string;
        requestId: string;
      };
      const requests = ok(await checker(review.slice(0, -1))) as { items: PaymentApprovalTask[] };
      expect(requests.items.find((x) => x.id === first.requestId)?.serviceReference).toMatch(
        /^INS-.*invoice$/,
      );
      const approveOrReject = async (requestId: string, decision: 'approve' | 'reject') => {
        const task = ok(await checker(review + requestId)) as PaymentApprovalDetail;
        return ok(
          await checker(review + requestId + '/decision', 'POST', {
            ...op(),
            decision,
            expectedVersion: task.version,
            digest: task.digest,
            ...(decision === 'reject' ? { reason: 'Check supplier breakdown' } : {}),
          }),
        );
      };
      expect(await approveOrReject(first.requestId, 'reject')).toMatchObject({ state: 'rejected' });
      expect(sql('select count(*) from accounting.journal_entries')).toBe('8');
      const corrected = ok(
        await maker(path + '/invoice', 'POST', {
          ...insurance,
          ...op(),
          expectedRevision: 1,
          documentId: first.id,
          note: 'Supplier verified',
        }),
      ) as { requestId: string };
      expect(await approveOrReject(corrected.requestId, 'approve')).toMatchObject({
        state: 'posted',
      });
      const register = ok(
        await maker(path + '?view=register&templateId=' + fee.id + '&search=INS-'),
      );
      expect(register).toMatchObject({
        items: [
          { id: first.id, revision: 2, income: '150.0000', due: '510.0000', payable: '350.0000' },
        ],
      });
      expect(sql('select count(*) from accounting.journal_entries')).toBe('9');
      expect(
        sql(
          'select count(*) from (select journal_id from accounting.journal_lines group by journal_id having sum(base_debit)<>sum(base_credit)) bad',
        ),
      ).toBe('0');
      expect(
        sql(
          "select sum(base_credit-base_debit) from accounting.journal_lines l join accounting.accounts a on a.id=l.account_id where a.code='4261'",
        ),
      ).toBe('540.0000');
    },
    150000,
  );

  it.runIf(process.env.ERP_TEST_PAYROLL === '1')(
    'reconciles approved country payroll and independent settlement to the ledger',
    async () => {
      if (currencyRehearsal !== 'MYR' && currencyRehearsal !== 'BDT')
        throw Error('Use a disposable currency rehearsal.');
      const country = currencyRehearsal === 'MYR' ? 'MY' : 'BD';
      const root = 'business/payroll';
      const settings = ok(await maker(root + '?tab=settings')) as PayrollWorkspace;
      expect(settings.country).toBe(country);
      expect(settings.currency).toBe(currencyRehearsal);
      const base = settings.accounts?.find((entry) => entry.code === '5111')?.id;
      const salaryPayable = settings.accounts?.find((entry) => entry.code === '2198')?.id;
      const statutory = settings.accounts?.find((entry) => entry.code === '2199')?.id;
      const advances = settings.accounts?.find((entry) => entry.code === '1011')?.id;
      if (!base || !salaryPayable || !statutory) throw Error('Missing synthetic payroll accounts.');
      expect(advances).toBeDefined();
      const prepare = ok(await maker(root + '?tab=employees')) as PayrollWorkspace;
      const issuer = prepare.staff?.find((entry) => entry.name === 'Demo preparer')?.id;
      if (!issuer) throw Error('Missing synthetic payroll operator.');
      const board = country === 'MY' ? 'EPF' : 'PF';
      const tax = country === 'MY' ? 'PCB' : 'TDS';
      const rules = (
        country === 'MY' ? ['EPF', 'SOCSO', 'EIS', 'PCB', 'HRD'] : ['TDS', 'PF', 'GRATUITY']
      ).map((code) => ({
        code,
        method: code === board ? 'schedule' : code === tax ? 'certified' : 'excluded',
        payableAccountId: code === board || code === tax ? statutory : null,
        earnings: ['basic', 'commission'],
        employeeRate: '0',
        employerRate: '0',
        cap: null,
        rounding: 'cent',
        bands: code === board ? [{ upTo: null, employee: '10', employer: '20' }] : [],
        reference: 'Synthetic schedule test reference',
      }));
      const policy = {
        ...op(),
        expectedVersion: 0,
        effectiveFrom: date('01'),
        accounts: {
          salaryExpense: base,
          commissionExpense: base,
          employerExpense: base,
          salaryPayable,
          bank,
          advances: null,
        },
        profiles: [{ name: 'Rehearsal', rules }],
      };
      expect(ok(await maker(root + '/settings', 'POST', policy))).toMatchObject({
        state: 'draft',
        version: 1,
      });
      const approval = {
        ...op(),
        expectedVersion: 1,
        professionalReference: 'Synthetic rehearsal only',
      };
      expect((await maker(root + '/settings/approve', 'POST', approval)).status).toBe(403);
      expect(ok(await checker(root + '/settings/approve', 'POST', approval))).toMatchObject({
        state: 'approved',
      });
      const employee = {
        ...op(),
        expectedVersion: 0,
        code: 'TEST-01',
        name: 'Synthetic payroll operator',
        startDate: date('01'),
        effectiveFrom: date('01'),
        endDate: null,
        branchId: issuingBranch ?? null,
        operatorId: issuer,
        profile: 'Rehearsal',
        basic: '3000',
        allowance: '100',
        commissionRate: '0.10',
      };
      await expectProtectedWriteDenied('preparer', root + '/employees', employee);
      const savedEmployee = ok(await maker(root + '/employees', 'POST', employee)) as {
        id: string;
      };
      ok(
        await maker(root + '/settings', 'POST', {
          ...policy,
          ...op(),
          expectedVersion: 1,
          effectiveFrom: year + '-02-01',
          profiles: [{ name: 'Rehearsal February', rules }],
        }),
      );
      ok(
        await checker(root + '/settings/approve', 'POST', {
          ...approval,
          ...op(),
          expectedVersion: 2,
        }),
      );
      ok(
        await maker(root + '/employees', 'POST', {
          ...employee,
          ...op(),
          id: savedEmployee.id,
          expectedVersion: 1,
          effectiveFrom: year + '-02-01',
          profile: 'Rehearsal February',
          basic: '4000',
        }),
      );
      expect(ok(await maker(root + '?tab=batch&period=' + year + '-01'))).toMatchObject({
        activePolicy: { version: 1 },
        employees: [{ id: savedEmployee.id, version: 1, basic: '3000.0000', profile: 'Rehearsal' }],
        profiles: [{ name: 'Rehearsal' }],
      });
      expect(ok(await maker(root + '?tab=batch&period=' + year + '-02'))).toMatchObject({
        activePolicy: { version: 2 },
        employees: [
          { id: savedEmployee.id, version: 2, basic: '4000.0000', profile: 'Rehearsal February' },
        ],
      });
      const saleDraft = {
        ...sale('0000000998526', date('19'), customer, supplier, '1040', '800'),
        currency: currencyRehearsal,
      };
      const sold = await post(saleDraft);
      const refunds = prefix + '/refunds';
      const source = ok(await maker(refunds + '/sources/' + sold.id)) as TicketRefundSource;
      const refund = ok(
        await maker(refunds, 'POST', {
          ...op(),
          draft: {
            saleId: sold.id,
            entryDate: date('20'),
            tickets: [1],
            action: 'applied',
            raNumber: 'SYN-PAYROLL-REFUND',
            supplier: { date: date('20'), amount: '60', accountId: source.supplierControlAccount },
            customer: { date: date('20'), amount: '0', accountId: cash },
            pricing: {
              lines: [{ line: 1, gross: '80', supplierCredit: '60' }],
              airlinePenalty: '0',
              agencyFee: '0',
              penaltyBearer: 'agency',
              backdateReason,
            },
          } satisfies TicketRefundDraft,
        }),
        201,
      ) as Result;
      ok(
        await maker(refunds + '/' + refund.id + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      );
      ok(
        await checker(refunds + '/' + refund.id + '/approve', 'POST', {
          ...op(),
          expectedVersion: 2,
        }),
      );
      ok(
        await checker(refunds + '/' + refund.id + '/post', 'POST', { ...op(), expectedVersion: 3 }),
      );
      const input = {
        ...op(),
        period: year + '-01',
        accountingDate: settings.companyDay,
        adjustments: [
          {
            code: employee.code,
            overtime: '50',
            bonus: '100',
            reference: 'Approved synthetic overtime and bonus',
            certified: [
              {
                code: tax,
                employee: '25',
                employer: '0',
                reference: 'Certified synthetic withholding',
              },
            ],
          },
        ],
      };
      expectCode(
        await maker(root + '/runs', 'POST', {
          ...input,
          adjustments: [{ ...input.adjustments[0], certified: [] }],
        }),
        422,
        'PAYROLL_CERTIFIED_AMOUNT_REQUIRED',
      );
      const beforePreview = accountingCounts();
      const preview = ok(await maker(root + '/preview', 'POST', { ...input, ...op() })) as Pick<
        PayrollRun,
        'digest' | 'totals'
      >;
      expect(preview.digest).toBeTruthy();
      const confirmed = { ...input, previewDigest: preview.digest };
      expectCode(
        await maker(root + '/runs', 'POST', {
          ...confirmed,
          ...op(),
          adjustments: input.adjustments.map((adjustment) => ({ ...adjustment, bonus: '101' })),
        }),
        409,
        'PAYROLL_PREVIEW_CHANGED',
      );
      expect(sql('SELECT count(*) FROM business.payroll_runs')).toBe('0');
      expect(accountingCounts()).toBe(beforePreview);
      const submitted = ok(await maker(root + '/runs', 'POST', confirmed)) as { id: string };
      const detail = root + '/runs/' + submitted.id;
      expect(
        sql("SELECT count(*) FROM accounting.journal_entries WHERE source_module='payroll'"),
      ).toBe('0');
      const review = ok(await checker(detail)) as PayrollRun;
      expect(review.totals).toEqual(preview.totals);
      expect(review).toMatchObject({
        state: 'pending',
        canReview: true,
        totals: {
          commissionBase: '220.0000',
          commission: '22.0000',
          gross: '3272.0000',
          net: '3237.0000',
        },
      });
      expect(
        review.slips?.[0]?.commissionSources.map(({ kind, amount }) => [kind, amount]),
      ).toEqual([
        ['refund', '-20.0000'],
        ['sale', '240.0000'],
      ]);
      expect((ok(await other(detail)) as PayrollRun).slips).toBeUndefined();
      expect((await other(root + '?tab=employees')).status).toBe(403);
      expect((await checker(detail, 'GET', undefined, fixture.second)).status).toBe(403);
      expect(
        (
          await maker(detail + '/review', 'POST', {
            ...op(),
            digest: review.digest,
            decision: 'approve',
          })
        ).status,
      ).toBe(403);
      const release = {
        ...op(),
        code: 'SALARY',
        amount: '3237',
        date: settings.companyDay,
        reference: 'SYNTHETIC-PAYROLL-SALARY',
      };
      expect((await other(detail + '/release', 'POST', release)).status).toBe(403);
      const decision = { ...op(), digest: review.digest, decision: 'approve' };
      const approved = ok(await checker(detail + '/review', 'POST', decision)) as Result;
      expect(approved.journalId).toBeTruthy();
      expectCode(
        await other(detail + '/release', 'POST', { ...release, amount: '3236.99' }),
        422,
        'PAYROLL_SETTLEMENT_EVIDENCE',
      );
      const released = ok(await other(detail + '/release', 'POST', release)) as Result;
      expect(ok(await other(detail + '/release', 'POST', release))).toMatchObject({
        journalId: released.journalId,
      });
      expect((await other(detail + '/release', 'POST', { ...release, ...op() })).status).toBe(409);
      for (const [code, amount] of [
        [board, '30'],
        [tax, '25'],
      ] as const) {
        ok(
          await other(detail + '/release', 'POST', {
            ...op(),
            code,
            amount,
            date: settings.companyDay,
            reference: 'SYNTHETIC-STAT-' + code,
          }),
        );
      }
      expect(ok(await maker(root + '?tab=overview'))).toMatchObject({
        runs: [{ id: submitted.id, state: 'posted', settled: true }],
      });
      const rows = JSON.parse(
        sql(`SELECT jsonb_agg(jsonb_build_array(kind,n,debit,credit)) FROM (
        SELECT j.source_document_type kind,count(DISTINCT j.id) n,SUM(l.base_debit)::text debit,SUM(l.base_credit)::text credit
        FROM accounting.journal_entries j JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(j.tenant_id,j.company_id,j.id)
        WHERE j.source_module='payroll' AND j.base_currency='${currencyRehearsal}' GROUP BY 1 ORDER BY 1) q`),
      );
      expect(rows).toEqual([
        ['payroll_run', 1, '3292.0000', '3292.0000'],
        ['payroll_settlement', 3, '3292.0000', '3292.0000'],
      ]);
      const liabilities = sql(
        "SELECT SUM(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id JOIN accounting.accounts a ON a.id=l.account_id WHERE j.source_module='payroll' AND a.code IN ('2198','2199')",
      );
      expect(liabilities).toBe('0.0000');
    },
    120_000,
  );

  it.runIf(process.env.ERP_TEST_PAYMENT_APPROVAL === '1')(
    'routes payment, contra, supplier settlement and refund through final approval',
    async () => {
      if (!currencyRehearsal) throw Error('Expected a disposable currency rehearsal');
      const currency = currencyRehearsal;
      const day = date('20');
      const approval = 'accounting/payment-approvals';
      const workflows = 'accounting/journal-workflows';
      const refunds = prefix + '/refunds';
      if (process.env.ERP_TEST_PAYMENT_APPROVAL_SQL_DIAGNOSTIC === '1') {
        const staff = sql("SELECT u.id FROM platform.users u WHERE u.display_name='Demo preparer'");
        const subject = sql(
          "SELECT subject FROM platform.external_identities WHERE user_id='" + staff + "'",
        );
        sql(`BEGIN; SET LOCAL ROLE erp_app_runtime;
          SELECT set_config('app.current_tenant_id','${fixture.tenant}',true),
            set_config('app.current_company_id','${fixture.company}',true),set_config('app.current_scope_level','company',true),
            set_config('app.current_actor_id','${staff}',true),set_config('app.current_branch_id','',true);
          SELECT finance.approval_settings('${subject}','aal2'); ROLLBACK;`);
      }
      enrolRehearsalOwner();
      const policy = ok(await maker(approval + '/settings')) as PaymentApprovalSettings;
      const staffId = (name: string) => {
        const user = policy.staff.find((candidate) => candidate.name === 'Demo ' + name);
        if (!user?.journal || !user.ticket)
          throw Error('Expected eligible fixture reviewer ' + name);
        return user.id;
      };
      const rules = paymentApprovalKinds.map((kind) => ({
        kind,
        primaryId: staffId('checker'),
        fallbackId: staffId('executor'),
        secondId: kind === 'contra' ? staffId('developer') : null,
        secondFrom: kind === 'contra' ? '1' : null,
        escalateAfterHours: 1,
        emailEnabled: true,
      }));
      const settings = { expectedRevision: policy.revision, enabled: true, rules };
      const posted = () => sql('SELECT count(*) FROM accounting.journal_entries');
      expect(posted()).toBe('0');
      expect(ok(await maker(approval + '/settings', 'POST', settings))).toMatchObject({
        revision: 1,
        currency,
      });
      const newRequest = async (sourceId: string, actor = checker) => {
        const inbox = ok(await actor(approval)) as { items: PaymentApprovalTask[] };
        const item = inbox.items.find((task) => task.sourceId === sourceId);
        if (!item) throw Error('Missing submitted payment in review inbox');
        return ok(await actor(approval + '/' + item.id)) as PaymentApprovalDetail;
      };
      const decision = (detail: PaymentApprovalDetail) => ({
        ...op(),
        expectedVersion: detail.version,
        digest: detail.digest,
        decision: 'approve',
      });
      const leg = (accountId: string, direction: 'debit' | 'credit', classification = 'asset') => ({
        accountId,
        direction,
        amount: '23.4300',
        currency,
        classification,
      });
      const expense = sql(
        "SELECT id FROM accounting.accounts WHERE tenant_id='" +
          fixture.tenant +
          "' AND company_id='" +
          fixture.company +
          "' AND code='5111'",
      );
      const journal = async (kind: 'payment' | 'contra') => {
        const draft = {
          voucherKind: kind,
          accountingDate: day,
          businessDate: day,
          backdateReason,
          description: 'Synthetic approval rehearsal',
          lines: [
            {
              ...leg(
                kind === 'payment' ? expense : cash,
                'debit',
                kind === 'payment' ? 'expense' : 'asset',
              ),
              ...(kind === 'payment' && { payee: 'Synthetic payee' }),
            },
            leg(bank, 'credit'),
          ],
        };
        const created = ok(await maker(workflows, 'POST', { ...op(), draft }), 201) as {
          workflow: JournalWorkflowSummary;
        };
        ok(
          await maker(workflows + '/' + created.workflow.id + '/submit', 'POST', {
            ...op(),
            expectedVersion: created.workflow.version,
          }),
        );
        return newRequest(created.workflow.id);
      };
      const payment = await journal('payment');
      expect(payment).toMatchObject({
        amount: '23.4300',
        state: 'pending',
        currency,
        needsDecision: true,
      });
      expect(posted()).toBe('0');
      expect(
        (await maker(approval + '/' + payment.id + '/decision', 'POST', decision(payment))).status,
      ).toBe(403);
      expect(
        (
          await checker(workflows + '/' + payment.sourceId + '/post', 'POST', {
            ...op(),
            expectedVersion: 2,
          })
        ).status,
      ).toBe(403);
      const mailDirectory = process.env.ERP_PAYMENT_APPROVAL_TEST_MAILBOX;
      if (mailDirectory) {
        await expect
          .poll(
            () => ({
              captured: readdirSync(mailDirectory).some((name) => name.endsWith('.eml')),
              queue: sql(
                "SELECT state||'/'||attempts FROM integration.payment_approval_emails WHERE request_id='" +
                  payment.id +
                  "' AND stage='primary'",
              ),
            }),
            { timeout: 55_000 },
          )
          .toEqual({ captured: true, queue: 'captured/1' });
        const files = readdirSync(mailDirectory).filter((name) => name.endsWith('.eml'));
        const messages = files.map((file) => readFileSync(resolve(mailDirectory, file), 'utf8'));
        expect(
          messages.some(
            (message) =>
              message.includes('/approvals/' + payment.id) &&
              message.includes('Payment approval requested'),
          ),
        ).toBe(true);
      }
      // The disposable preparer's subject is the same UUID as its staff ID.
      // Simulate a failed provider and advance only the fixture's queue clock.
      // Roll back the claim attempts before testing the real inbox decision.
      const failPrimary = `UPDATE integration.payment_approval_emails
        SET state='failed', lease=NULL, lease_until=NULL
        WHERE request_id='${payment.id}' AND stage='primary'`;
      const claim =
        "finance.payment_approval_email(current_setting('app.current_actor_id'),'claim')";
      const retries = sql(`BEGIN;
        SET LOCAL app.current_scope_level='company';
        SET LOCAL app.current_tenant_id='${fixture.tenant}';
        SET LOCAL app.current_company_id='${fixture.company}';
        SELECT set_config('app.current_actor_id', submitted_by::text, true) IS NOT NULL
          FROM finance.payment_approval_requests WHERE id='${payment.id}';
        ${failPrimary};
        SET LOCAL ROLE erp_app_runtime;
        SELECT has_function_privilege(current_user,'finance.payment_approval_email(text,text,jsonb)','EXECUTE')
          AND NOT has_table_privilege(current_user,'integration.payment_approval_emails','UPDATE');
        SELECT (delivery->>'attempt') || '/' ||
          (finance.payment_approval_email(current_setting('app.current_actor_id'),'finish',
            delivery || '{"outcome":"retry"}'::jsonb)->>'updated')
          FROM (SELECT ${claim} AS delivery) AS first_attempt;
        SELECT ${claim} IS NULL;
        RESET ROLE;
        SELECT attempts=1 AND lease IS NULL AND due_at>=now()+interval '2 minutes'
          FROM integration.payment_approval_emails WHERE request_id='${payment.id}' AND stage='fallback';
        UPDATE integration.payment_approval_emails SET due_at=now()-interval '1 second'
          WHERE request_id='${payment.id}' AND stage='fallback';
        SET LOCAL ROLE erp_app_runtime;
        SELECT ${claim}->>'attempt';
        SELECT ${claim} IS NULL;
        RESET ROLE;
        UPDATE integration.payment_approval_emails
          SET lease_until=now()-interval '1 second', due_at=now()+interval '1 hour'
          WHERE request_id='${payment.id}' AND stage='fallback';
        SET LOCAL ROLE erp_app_runtime;
        SELECT ${claim}->>'attempt';
        ROLLBACK;`);
      expect(retries.split(/\r?\n/)).toEqual(['t', 't', '1/true', 't', 't', '2', 't', '3']);
      sql(failPrimary);
      const fallback = await newRequest(payment.sourceId, other);
      expect(fallback).toMatchObject({ needsDecision: true, mailState: 'failed' });
      const approve = decision(fallback);
      const result = ok(
        await other(approval + '/' + payment.id + '/decision', 'POST', approve),
      ) as PaymentApprovalDetail;
      expect(result).toMatchObject({ state: 'posted', journalId: expect.any(String), currency });
      expect(posted()).toBe('1');
      expect(
        ok(await other(approval + '/' + payment.id + '/decision', 'POST', approve)),
      ).toMatchObject({ journalId: result.journalId });
      expect(posted()).toBe('1');
      expect(
        (await checker(approval + '/' + payment.id, 'GET', undefined, fixture.second)).status,
      ).toBeGreaterThanOrEqual(400);

      const contra = await journal('contra');
      expect(
        ok(await checker(approval + '/' + contra.id + '/decision', 'POST', decision(contra))),
      ).toMatchObject({ state: 'awaiting_second' });
      expect(posted()).toBe('1');
      const second = await session('developer');
      const ready = await newRequest(contra.sourceId, second);
      expect(
        ok(await second(approval + '/' + contra.id + '/decision', 'POST', decision(ready))),
      ).toMatchObject({ state: 'posted' });
      expect(posted()).toBe('2');

      const sold = await post({
        ...sale('0000000012943', day, customer, supplier, '100', '70'),
        currency,
      });
      const source = ok(await maker(refunds + '/sources/' + sold.id)) as TicketRefundSource;
      const refundDraft: TicketRefundDraft = {
        saleId: sold.id,
        entryDate: day,
        tickets: [1],
        action: 'applied',
        raNumber: 'SYN-APPROVAL',
        supplier: { date: day, amount: '45', accountId: source.supplierControlAccount },
        customer: { date: day, amount: '0', accountId: cash },
        pricing: {
          lines: [{ line: 1, gross: '80', supplierCredit: '45' }],
          airlinePenalty: '10',
          agencyFee: '5',
          penaltyBearer: 'customer',
          backdateReason,
        },
      };
      const refund = ok(
        await maker(refunds, 'POST', { ...op(), draft: refundDraft }),
        201,
      ) as Result;
      ok(
        await maker(refunds + '/' + refund.id + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
      );
      const refundTask = await newRequest(refund.id);
      expect(refundTask.refund).toMatchObject({
        amountAgainstDue: '65.0000',
        cashPayout: '0.0000',
      });
      const beforeRefund = posted();
      expect(
        ok(
          await checker(approval + '/' + refundTask.id + '/decision', 'POST', decision(refundTask)),
        ),
      ).toMatchObject({ state: 'posted' });
      expect(posted()).toBe(String(Number(beforeRefund) + 1));

      const payable = sql(
        "SELECT id FROM finance.ticket_open_items WHERE document_id='" +
          sold.id +
          "' AND kind='payable'",
      );
      const supplierDraft = supplierPayment([{ itemId: payable, amount: '10' }], '10', day);
      const toSupplier = await prepare({
        ...supplierDraft,
        currency,
        payments: supplierDraft.payments.map((payment) => ({ ...payment, currency })),
      });
      ok(await maker(document(toSupplier.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }));
      const supplierTask = await newRequest(toSupplier.id);
      expect(
        ok(
          await checker(
            approval + '/' + supplierTask.id + '/decision',
            'POST',
            decision(supplierTask),
          ),
        ),
      ).toMatchObject({ state: 'posted' });

      if (process.env.ERP_TEST_PAYMENT_APPROVAL_INVOICE === '1') {
        sql(readFileSync(resolve('tests/browser/confirmed-voucher-fixture.sql'), 'utf8'));
        const hotel = ok(
          await maker(prefix + '/masters', 'POST', {
            ...op(),
            kind: 'hotel',
            code: 'APPROVAL-HOTEL',
            name: 'Synthetic approval hotel',
          }),
          201,
        ) as Result;
        for (const draft of [
          {
            kind: 'hotel',
            clientName: 'Synthetic guest',
            hotelId: hotel.id,
            entryDate: day,
            checkIn: day,
            checkOut: date('21'),
            rooms: '1',
            costAmount: '30',
            sellingAmount: '50',
          },
          {
            kind: 'incentive',
            name: 'Synthetic incentive customer',
            entryDate: day,
            paymentReported: true,
            lines: [{ description: 'Example', quantity: '2', unitAmount: '40', taxAmount: '1.50' }],
          },
        ]) {
          const invoice = { ...op(), backdateReason, draft };
          const beforeInvoice = posted();
          const submitted = ok(await maker(approval + '/invoices', 'POST', invoice)) as {
            id: string;
            workflowId: string;
          };
          expect(ok(await maker(approval + '/invoices', 'POST', invoice))).toEqual(submitted);
          expect(posted()).toBe(beforeInvoice);
          const source = prefix + '/vouchers/' + submitted.id;
          expect(ok(await maker(source))).toMatchObject({ approvalState: 'pending' });
          const request = await newRequest(submitted.workflowId);
          expect(request).toMatchObject({ kind: 'supplier_bill', currency, state: 'pending' });
          const route = approval + '/' + request.id + '/decision';
          const confirm = decision(request);
          const result = ok(await checker(route, 'POST', confirm)) as Result;
          expect(result).toMatchObject({ state: 'posted', journalId: expect.any(String) });
          expect(ok(await checker(route, 'POST', confirm))).toEqual(result);
          expect(ok(await maker(source))).toMatchObject({
            workflowId: submitted.workflowId,
            status: 'posted',
          });
          expect(posted()).toBe(String(BigInt(beforeInvoice) + 1n));
          if (!result.journalId) throw Error('Approved invoice has no posted journal');
          expect(result.journalId).toMatch(/^[0-9a-f-]{36}$/);
          const entry = sql(
            `SELECT j.base_currency, sum(l.base_debit), sum(l.base_credit)
               FROM accounting.journal_entries j
               JOIN accounting.journal_lines l ON l.journal_id = j.id
              WHERE j.id = '${result.journalId}' AND j.company_id = '${fixture.company}'
              GROUP BY j.base_currency`,
          );
          expect(entry).toBe(
            currency + (draft.kind === 'hotel' ? '|80.0000|80.0000' : '|81.5000|81.5000'),
          );
        }
      }
      expect(
        sql(
          'SELECT count(*) FROM (SELECT journal_id FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) unbalanced',
        ),
      ).toBe('0');
    },
    150_000,
  );
  it('saves quotations and prepares tax invoices without posting or claiming issuance', async () => {
    const path = prefix + '/vouchers';
    const ledger = () => sql('SELECT count(*) FROM accounting.journal_entries');
    const before = ledger();
    const common = {
      entryDate: date('05'),
      passengerName: 'Synthetic traveller',
      lines: [{ description: 'Travel service', quantity: '2', unitAmount: '105.25' }],
      discount: '10.50',
      taxAmount: '5',
    };
    const quotation = {
      ...common,
      kind: 'quotation',
      departureDate: date('12'),
      status: 'draft',
      proposedAdvance: '20',
    };
    const save = { ...op(), draft: quotation };
    const first = ok(await maker(path, 'POST', save)) as { id: string; number: string };
    expect(first).toMatchObject({
      number: expect.stringMatching(/^QUO-/),
      revision: 1,
      totals: { net: '205.0000', balance: '185.0000' },
    });
    expect(ok(await maker(path, 'POST', save))).toEqual(first);
    const sent = {
      ...op(),
      documentId: first.id,
      expectedRevision: 1,
      draft: { ...quotation, status: 'sent' },
    };
    expect(ok(await maker(path, 'POST', sent))).toMatchObject({
      number: first.number,
      revision: 2,
      status: 'sent',
    });
    const invoice = {
      ...common,
      kind: 'tax-invoice',
      status: 'ready_for_review',
      advanceAmount: '0',
    };
    const prepare = { ...op(), draft: invoice };
    const ready = ok(await maker(path, 'POST', prepare));
    expect(ready).toMatchObject({
      number: expect.stringMatching(/^TAX-DRAFT-/),
      status: 'ready_for_review',
      totals: { net: '205.0000', balance: '205.0000' },
    });
    expect(ok(await maker(path, 'POST', prepare))).toEqual(ready);
    const forged = await maker(path, 'POST', { ...op(), draft: { ...invoice, status: 'issued' } });
    expect(forged.status).toBe(422);
    expect(ledger()).toBe(before);
  });

  it('saves and searches versioned asset drafts without posting or sharing company data', async () => {
    const path = 'assets/register';
    const ordinary = await session('preparer', false);
    const editor = await session('developer', false);
    const ledger = () => sql('SELECT count(*) FROM accounting.journal_entries');
    const before = ledger();
    const purchase = {
      ...op(),
      name: 'Alpha fixture equipment',
      purchaseDate: date('04'),
      cost: '100.10',
      depreciationPercent: '12.5',
      debitAccountId: cash,
      creditAccountId: bank,
    };
    const first = ok(await ordinary(path, 'POST', purchase), 201) as {
      id: string;
      version: number;
    };
    expect(ok(await ordinary(path, 'POST', purchase), 201)).toEqual(first);
    expect(ok(await ordinary(path + '/operations/' + purchase.operationId))).toEqual({
      outcome: 'committed',
      id: first.id,
    });
    const revise = {
      ...purchase,
      ...op(),
      id: first.id,
      expectedVersion: first.version,
      status: 'archived',
    };
    expect(ok(await editor(path, 'POST', revise), 201)).toEqual({ id: first.id, version: 2 });
    expectCode(await editor(path, 'POST', { ...revise, ...op() }), 409, 'MASTER_ENTRY_CHANGED');
    const second = ok(
      await ordinary(path, 'POST', {
        ...purchase,
        ...op(),
        name: 'Beta fixture equipment',
        cost: '90.00',
        purchaseDate: date('05'),
      }),
      201,
    ) as { id: string };

    const load = async (params: Record<string, string>): Promise<AssetRegister> =>
      ok(await ordinary(path + '?' + new URLSearchParams(params).toString())) as AssetRegister;
    expect(
      (await load({ name: 'fixture equipment', sort: 'cost', direction: 'asc' })).items.map(
        (r) => r.id,
      ),
    ).toEqual([second.id, first.id]);
    expect(
      (
        await load({ name: 'fixture equipment', sort: 'purchaseDate', direction: 'desc' })
      ).items.map((r) => r.id),
    ).toEqual([second.id, first.id]);
    expect(
      (
        await load({
          assetId: first.id,
          status: 'archived',
          from: date('04'),
          to: date('04'),
          purchaseDate: date('04'),
          depreciationPercent: '12.50',
          presentValue: '100.1',
        })
      ).items,
    ).toMatchObject([{ id: first.id, version: 2, cost: '100.1000', enteredBy: 'Demo preparer' }]);
    expect((await load({ assetId: first.id, status: 'draft' })).items).toEqual([]);
    expect(
      ok(await editor(path + '?assetId=' + first.id, 'GET', undefined, fixture.second)),
    ).toMatchObject({ items: [] });
    expect(ledger()).toBe(before);
  });

  it('keeps the seven-day routine directory window separate from permanent Master Entry profiles', async () => {
    const path = prefix + '/masters/routine';
    const ordinary = await session('preparer', false);
    const observer = await session('reader', false);
    const entry = { ...op(), kind: 'agent', code: 'BASIC-AGENT', name: 'Directory rehearsal' };
    const ledger = () => sql('SELECT count(*) FROM accounting.journal_entries');
    const before = ledger();
    expect(ok(await ordinary(path))).toEqual({ expiresAt: null });
    expectCode(await ordinary(path, 'POST', entry), 403, 'MFA_ASSURANCE_REQUIRED');
    sql(
      "INSERT INTO config.hq_directory_rehearsal(tenant_id,company_id) VALUES('" +
        fixture.tenant +
        "','" +
        fixture.company +
        "')",
    );
    try {
      expect(ok(await ordinary(path))).toMatchObject({ expiresAt: expect.any(String) });
      expectCode(await observer(path, 'POST', entry), 403, 'INSUFFICIENT_PERMISSIONS');
      expectCode(
        await ordinary(path, 'POST', entry, fixture.second),
        403,
        'MFA_ASSURANCE_REQUIRED',
      );
      const fullPath = path + '/parties';
      const profile = { email: 'hq@example.test', margin: '5', specialAgent: true };
      const party = {
        ...entry,
        ...op(),
        code: 'RH-FULL',
        termsDays: 14,
        creditLimit: '800',
        profile,
        expectedProfileVersion: 0,
      };
      expectCode(await observer(fullPath, 'POST', party), 403, 'INSUFFICIENT_PERMISSIONS');
      // ADR-031 permits Master Entry in both assigned companies, even without a rehearsal.
      const otherProfile = { ...profile, email: 'other@example.test' };
      const foreign = ok(
        await ordinary(
          fullPath,
          'POST',
          {
            ...party,
            ...op(),
            profile: otherProfile,
          },
          fixture.second,
        ),
        201,
      ) as Result;
      const full = ok(await ordinary(fullPath, 'POST', party), 201) as Result;
      expect(full.id).not.toBe(foreign.id);
      const privatePath = fullPath + '/' + full.id + '/profile';
      const foreignPath = fullPath + '/' + foreign.id + '/profile';
      expect(ok(await ordinary(privatePath))).toMatchObject({ version: 1, profile });
      expect(ok(await ordinary(foreignPath, 'GET', undefined, fixture.second))).toMatchObject({
        version: 1,
        profile: otherProfile,
      });
      expectCode(await observer(privatePath), 403, 'INSUFFICIENT_PERMISSIONS');
      expectCode(
        await ordinary(privatePath, 'GET', undefined, fixture.second),
        404,
        'TICKET_NOT_FOUND',
      );
      expectCode(await ordinary(foreignPath), 404, 'TICKET_NOT_FOUND');
      const draft = sale('0010000001234', undefined, full.id);
      delete draft.supplierId;
      const parked = ok(
        await ordinary(prefix + '/documents', 'POST', { ...op(), draft }),
        201,
      ) as Result;
      expect(ok(await ordinary(prefix + '/documents/' + parked.id))).toMatchObject({
        document: { status: 'draft', journalId: null, customerId: full.id },
      });
      const created = ok(await ordinary(path, 'POST', entry), 201) as Result;
      expect(ok(await ordinary(path, 'POST', entry), 201)).toEqual(created);
      expect(ok(await ordinary(path + '/operations/' + entry.operationId))).toMatchObject({
        outcome: 'committed',
        id: created.id,
      });
      expectCode(
        await ordinary(path, 'POST', { ...entry, name: 'Different request' }),
        409,
        'TICKET_OPERATION_MISMATCH',
      );
      for (const protectedFields of [
        { creditLimit: '100' },
        { termsDays: 30 },
        { profile: { specialAgent: true } },
      ]) {
        expect(
          (await ordinary(path, 'POST', { ...entry, ...op(), ...protectedFields })).status,
        ).toBe(422);
      }
      ok(
        await maker(prefix + '/parties/' + created.id, 'PATCH', {
          ...entry,
          ...op(),
          termsDays: 14,
          creditLimit: '150',
        }),
      );
      ok(
        await ordinary(path, 'POST', { ...entry, ...op(), id: created.id, name: 'Updated agent' }),
        201,
      );
      const lookups = ok(await maker(prefix + '/lookups?search=BASIC-AGENT')) as TicketLookups;
      expect(lookups.customers.find((item) => item.id === created.id)).toMatchObject({
        name: 'Updated agent',
        termsDays: 14,
        creditLimit: '150.0000',
      });
      const sector = { ...op(), kind: 'sector', name: 'Sector', code: 'BASIC-SEC' };
      const catalog = ok(
        await maker(prefix + '/masters', 'POST', { ...sector, details: { taxPercent: '6' } }),
        201,
      ) as Result;
      ok(
        await ordinary(path, 'POST', {
          ...sector,
          ...op(),
          id: catalog.id,
          expectedVersion: 1,
          name: 'Updated sector',
        }),
        201,
      );
      expect(ok(await maker(prefix + '/masters?kind=sector&search=BASIC-SEC'))).toMatchObject([
        { name: 'Updated sector', details: { taxPercent: '6' } },
      ]);
      expect(
        (await ordinary(path, 'POST', { ...sector, ...op(), details: { taxPercent: '1' } })).status,
      ).toBe(422);
      const carrier = ok(
        await ordinary(path, 'POST', {
          ...op(),
          kind: 'carrier',
          code: 'RHC',
          name: 'Rehearsal carrier',
        }),
        201,
      ) as Result;
      for (const additional of [
        { kind: 'direct', code: 'RHC-CUST', name: 'Rehearsal customer' },
        { kind: 'hotel', code: 'RHC-HOTEL', name: 'Rehearsal hotel' },
        { kind: 'source', code: 'RHC-SOURCE', name: 'Rehearsal source' },
        { kind: 'sector', code: 'RHC-SECTOR', name: 'Rehearsal sector' },
        {
          kind: 'route',
          code: 'RHC-ROUTE',
          name: 'Rehearsal route',
          sector: 'Updated sector',
          details: { sectorId: catalog.id, carrierId: carrier.id },
        },
      ])
        ok(await ordinary(path, 'POST', { ...additional, ...op() }), 201);
      for (const rejected of [
        { ...sector, active: false },
        { ...sector, kind: 'route', sector: 'Sector', details: { sellPrice: '10' } },
        { ...sector, kind: 'source', details: { accountId: bank } },
        { ...entry, kind: 'supplier' },
      ])
        expect((await ordinary(path, 'POST', { ...rejected, ...op() })).status).toBe(422);
      sql("UPDATE config.hq_directory_rehearsal SET activated_at=now()-interval '168 hours'");
      expect(ok(await ordinary(path))).toEqual({ expiresAt: null });
      expectCode(
        await ordinary(path, 'POST', { ...entry, ...op() }),
        403,
        'MFA_ASSURANCE_REQUIRED',
      );
      expectCode(
        await ordinary(prefix + '/documents', 'POST', { ...op(), draft }),
        422,
        'TICKET_SUPPLIER_INELIGIBLE',
      );
      expect(ok(await ordinary(privatePath))).toMatchObject({ version: 1, profile });
      const revised = { ...profile, margin: '6' };
      const edit = { ...party, ...op(), id: full.id, expectedProfileVersion: 1, profile: revised };
      expect(ok(await ordinary(fullPath, 'POST', edit), 201)).toMatchObject({ id: full.id });
      expectCode(
        await ordinary(fullPath, 'POST', { ...edit, ...op() }),
        409,
        'MASTER_ENTRY_CHANGED',
      );
      expect(ok(await ordinary(privatePath))).toMatchObject({ version: 2, profile: revised });
      expect(ok(await ordinary(foreignPath, 'GET', undefined, fixture.second))).toMatchObject({
        version: 1,
        profile: otherProfile,
      });
      expect(
        (await ordinary(fullPath, 'POST', { ...party, ...op(), kind: 'supplier' })).status,
      ).toBe(422);
      expectCode(
        await ordinary(prefix + '/parties/' + full.id + '/profile'),
        403,
        'MFA_ASSURANCE_REQUIRED',
      );
      expect(ledger()).toBe(before);
    } finally {
      sql('DELETE FROM config.hq_directory_rehearsal');
    }
  });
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
      ...(issuingBranch && { branchId: issuingBranch }),
      settlement: 'supplier_credit',
      customerId,
      supplierId,
      purchaseSource: 'Isolated booking desk',
      settlementReference: 'SUP-' + number,
      pnr: 'DEMOEV',
      sector: 'KUL-PEN',
      travelDate: date('28'),
      currency: fixtureCurrency,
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
      currency: fixtureCurrency,
      accountingDate: day,
      businessDate: day,
      customerId: billed,
      backdateReason,
      payments: [
        {
          method: 'bank',
          accountId: bank,
          currency: fixtureCurrency,
          amount,
          valueDate: day,
          reference: 'SYNTHETIC-BANK-01',
        },
      ],
      allocations: items,
    };
  }
  it('reuses walk-in customers by phone and reads their numbered receipts within the company', async () => {
    const ordinary = await session('preparer', false);
    const crossCompany = await session('developer');
    const bd = fixtureCurrency === 'BDT';
    const day = sql(
      bd
        ? "SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date::text"
        : "SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date::text",
    );
    const {
      customerId: _customer,
      supplierId: _supplier,
      settlementReference: _reference,
      ...draft
    } = sale('0017654321001', day);
    const firstLine = draft.lines[0];
    if (!firstLine) throw Error('Walk-in fixture requires a ticket line');
    // The direct-posting fixture requires a mapped purchase source on every manual sale.
    if (process.env.ERP_TEST_CONFIRMED_TICKET_SALE === '1') {
      const sources = ok(await ordinary(prefix + '/masters?kind=source')) as { id: string }[];
      const configured = sources[0];
      if (!configured) throw Error('Walk-in test needs the confirmed-sale source');
      draft.sourceId = configured.id;
    }
    const phone = bd ? '01712-789 654' : '012-789 6543';
    const receiptPath = prefix + '/documents';
    const create = {
      ...op(),
      createWalkInCustomer: true,
      recordReceipt: true,
      draft: { ...draft, customerPhone: phone },
    };
    const concurrent = {
      ...create,
      ...op(),
      draft: {
        ...create.draft,
        customerPhone: bd ? '+880 1712 789 654' : '+60 12 789 6543',
        lines: [{ ...firstLine, ticketNumber: '0017654321002' }],
      },
    };
    const attempts = await Promise.all([
      ordinary(receiptPath, 'POST', create),
      ordinary(receiptPath, 'POST', concurrent),
    ]);
    const winner = attempts.findIndex((response) => response.status === 201);
    expect(
      winner,
      attempts
        .map(
          (r) =>
            String(r.status) + '/' + String((r.data as { code?: string } | null | undefined)?.code),
        )
        .join(', '),
    ).toBeGreaterThanOrEqual(0);
    const created = ok(winner === 0 ? attempts[0] : attempts[1], 201) as Result;
    expectCode(winner === 0 ? attempts[1] : attempts[0], 409, 'TICKET_WALK_IN_PHONE_MATCH');
    expect(
      ok(await ordinary(receiptPath, 'POST', winner === 0 ? create : concurrent), 201),
    ).toMatchObject({ id: created.id });
    const detail = ok(await ordinary(document(created.id))) as TicketDetail;
    const buyer = detail.document.customerId;
    expect(buyer).toBeTruthy();
    if (!buyer) throw Error('Saved walk-in receipt is missing its customer');
    const find = prefix + '/cash-customers/phone';
    const aliases = bd
      ? ['+880 1712-789654', '008801712789654']
      : ['+60 12-7896543', '0060127896543'];
    for (const value of [phone, ...aliases]) {
      expect(ok(await ordinary(find, 'POST', { phone: value }))).toMatchObject({
        hasMore: false,
        items: [{ id: buyer, name: 'Synthetic Traveller', hasReceipts: true }],
      });
    }
    const otherPhone = bd ? '+880 1812 789 654' : '+60 13 7896543';
    expect(ok(await ordinary(find, 'POST', { phone: otherPhone }))).toEqual({
      hasMore: false,
      items: [],
    });

    const repeat = ok(
      await ordinary(receiptPath, 'POST', {
        ...op(),
        recordReceipt: true,
        draft: {
          ...draft,
          customerId: buyer,
          customerPhone: phone,
          lines: [{ ...firstLine, ticketNumber: '0017654321003', passenger: 'Guest Traveller' }],
        },
      }),
      201,
    ) as Result;
    const profilePath = prefix + '/cash-customers/' + buyer;
    const profile = ok(await ordinary(profilePath));
    expect(profile).toMatchObject({
      customer: { id: buyer, name: 'Synthetic Traveller' },
      totals: { tickets: 2, receipts: 2 },
      routes: [{ sector: 'KUL-PEN', tickets: 2 }],
      items: [
        { id: repeat.id, tickets: 1 },
        { id: created.id, tickets: 1 },
      ],
    });
    expect(ok(await ordinary(document(repeat.id)))).toMatchObject({
      document: { customerId: buyer },
      draft: { lines: [{ passenger: 'Guest Traveller' }] },
    });
    for (const search of ['Synthetic Traveller', bd ? '789654' : '7896543']) {
      expect(
        ok(await ordinary(prefix + '/cash-customers/search', 'POST', { search })),
      ).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: buyer })]) });
    }
    expectCode(
      await crossCompany(profilePath, 'GET', undefined, fixture.second),
      404,
      'TICKET_NOT_FOUND',
    );
    expect(ok(await crossCompany(find, 'POST', { phone }, fixture.second))).toEqual({
      hasMore: false,
      items: [],
    });
  });

  async function prepare(
    draft: TicketSaleDraft | TicketReceiptDraft | SupplierPaymentDraft | SupplierCorrectionDraft,
  ) {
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
  async function post(
    draft: TicketSaleDraft | TicketReceiptDraft | SupplierPaymentDraft | SupplierCorrectionDraft,
  ) {
    const { id } = await prepare(draft);
    await authorise(id);
    return ok(
      await maker(document(id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
    ) as Result;
  }
  async function dashboard(asOf = date('31'), from = date('01')) {
    return ok(
      await maker(prefix + '/reports/dashboard?asOf=' + asOf + '&from=' + from + '&to=' + asOf),
    ) as TicketDashboard;
  }
  function accountingCounts() {
    return sql(
      'SELECT jsonb_build_array((SELECT count(*) FROM accounting.journal_entries),(SELECT sum(last_value) FROM accounting.document_number_counters),(SELECT count(*) FROM finance.ticket_open_items),(SELECT count(*) FROM finance.ticket_receipt_allocations),(SELECT count(*) FROM finance.ticket_receipt_payments),(SELECT count(*) FROM audit.ticketing_events),(SELECT count(*) FROM audit.financial_posting_events),(SELECT count(*) FROM integration.outbox_events),(SELECT count(*) FROM travel.issued_ticket_occurrences),(SELECT count(*) FROM finance.ticket_supplier_allocations),(SELECT count(*) FROM finance.ticket_supplier_corrections),(SELECT string_agg(version::text, chr(44) ORDER BY company_id) FROM finance.ticketing_report_versions),(SELECT string_agg(version::text, chr(44) ORDER BY company_id) FROM accounting.company_ledger_versions));',
    );
  }
  // Run this case alone twice, with ERP_TEST_CURRENCY_REHEARSAL=MYR and =BDT.
  // These are exact, same-currency engine checks with the existing synthetic MPERS
  // fixture. No approved BD policy, VAT calculation, FX or live posting is implied.
  it.runIf(currencyRehearsal)(
    'reconciles synthetic settlement currency parity through the central engine',
    async () => {
      const currency = currencyRehearsal;
      if (currency !== 'BDT' && currency !== 'MYR')
        throw Error('Expected an isolated currency fixture');
      // This case exercises independent refund approval. Enrolling an owner
      // would opt the maker into direct posting with Approval OFF (ADR-071).
      // Honour the standalone company's default today-only entry rule.
      const day = companyToday();
      expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const path = prefix + '/refunds';
      const zero = '0.0000';
      const cases = [
        {
          bearer: 'customer',
          ticket: '0000000998651',
          gross: '80',
          penalty: '10',
          recovery: '45',
          applied: '50.0000',
          payout: '15.0000',
          paid: '50',
          cashPaid: '40',
          bankPaid: '10',
          payable: '25.0000',
          remaining: '20.0000',
        },
        {
          bearer: 'agency',
          ticket: '0000000998652',
          gross: '100',
          penalty: '15',
          recovery: '55',
          applied: zero,
          payout: '95.0000',
          paid: '100',
          cashPaid: '80',
          bankPaid: '20',
          payable: '40.0000',
          remaining: zero,
        },
      ] as const;
      expect(sql('SELECT count(*) FROM accounting.journal_entries')).toBe('0');
      expect(
        sql(
          "SELECT base_currency || '/' || timezone FROM platform.companies WHERE id='" +
            fixture.company +
            "'",
        ),
      ).toBe(currency === 'BDT' ? 'BDT/Asia/Dhaka' : 'MYR/Asia/Kuala_Lumpur');
      for (const c of cases) {
        const sold = await post({
          ...sale(c.ticket, day, customer, supplier, '100', '70'),
          currency,
          travelDate: day,
          issuedByStaff: 'Synthetic Issuer',
        });
        expect(sold.journalId).toBeTruthy();
        const collection = await post({
          ...receipt([{ itemId: sold.id, amount: c.paid }], c.paid, day),
          currency,
          payments: [
            { method: 'cash', currency, accountId: cash, amount: c.cashPaid, valueDate: day },
            {
              method: 'bank',
              currency,
              accountId: bank,
              amount: c.bankPaid,
              valueDate: day,
              reference: 'SYN-' + c.ticket,
            },
          ],
        });
        expect(collection.journalId).toBeTruthy();
        const beforeRefund = await dashboard(day);
        expect(beforeRefund.currency).toBe(currency);
        expect(compareDecimals(beforeRefund.customerReceivables, c.applied)).toBe(0);
        const sourcePath = path + '/sources/' + sold.id;
        const source = ok(await maker(sourcePath)) as TicketRefundSource;
        expect(source.due).toBe(c.applied);
        const draft: TicketRefundDraft = {
          saleId: sold.id,
          entryDate: day,
          tickets: [1],
          action: 'applied',
          raNumber: 'SYN-' + c.ticket,
          supplier: { date: day, amount: c.recovery, accountId: source.supplierControlAccount },
          customer: { date: day, amount: c.payout, accountId: cash },
          pricing: {
            lines: [{ line: 1, gross: c.gross, supplierCredit: c.recovery }],
            airlinePenalty: c.penalty,
            agencyFee: '5',
            penaltyBearer: c.bearer,
            payoutReference: 'Synthetic cash voucher ' + c.ticket,
            backdateReason,
          },
        };
        const { id } = ok(await maker(path, 'POST', { ...op(), draft }), 201) as Result;
        const detail = path + '/' + id;
        const transition = (expectedVersion: number) => ({ ...op(), expectedVersion });
        expect(ok(await maker(detail))).toMatchObject({
          breakdown: { dueOffset: c.applied, payout: c.payout, dueAfter: zero },
        });
        ok(await maker(detail + '/submit', 'POST', transition(1)));
        expectCode(
          await maker(detail + '/approve', 'POST', transition(2)),
          409,
          'REFUND_REVIEW_REQUIRED',
        );
        ok(await checker(detail + '/approve', 'POST', transition(2)));
        const confirm = transition(3);
        const posted = ok(await checker(detail + '/post', 'POST', confirm)) as Result;
        expect(posted.journalId).toBeTruthy();
        expect(ok(await checker(detail + '/post', 'POST', confirm))).toEqual(posted);
        expect(ok(await maker(detail))).toMatchObject({
          status: 'posted',
          journalId: posted.journalId,
        });
        const updated = ok(await maker(sourcePath)) as TicketRefundSource;
        expect(updated.due).toBe(zero);
        expect(updated.tickets[0]?.grossRemaining).toBe(c.remaining);
        const afterRefund = await dashboard(day);
        expect(afterRefund).toMatchObject({ currency, outstandingPayables: c.payable });
        expect(compareDecimals(afterRefund.customerReceivables, zero)).toBe(0);
      }
      const counts = accountingCounts();
      expect(ok(await maker(prefix + '/reports/ticket-issuance?date=' + day))).toMatchObject({
        total: 2,
        airlines: [{ code: 'MH', count: 2 }],
        agents: [{ id: customer, total: 2 }],
        staff: [{ label: 'Synthetic Issuer', total: 2 }],
      });
      const summary = await dashboard(day);
      expect(summary).toMatchObject({
        currency,
        sales: { count: 2, amount: '200.0000' },
        collections: { count: 2, amount: '150.0000' },
        outstandingPayables: '40.0000',
        cashBankBalance: '40.0000',
        netAfterPayables: zero,
      });
      const trial = verifyTrialBalance(
        [
          ok(
            await checker('accounting/ledger/trial-balance?from=' + date('01') + '&to=' + day),
          ) as Trial,
        ],
        false,
      );
      expect(trial).toMatchObject({
        baseCurrency: currency,
        totals: {
          periodDebit: '770.0000',
          periodCredit: '770.0000',
          closingDebit: '80.0000',
          closingCredit: '80.0000',
        },
      });
      // Reconcile the reporting API against independently grouped posted lines, with
      // debit and credit turnover kept separate to catch offsetting duplicates.
      const turnover = [
        ['1011', '120.0000', '110.0000'],
        ['1111', '30.0000', zero],
        ['1211', '200.0000', '200.0000'],
        ['2111', '100.0000', '140.0000'],
        ['4111', '180.0000', '220.0000'],
        ['5111', '140.0000', '100.0000'],
      ];
      for (const [code, periodDebit, periodCredit] of turnover)
        expect(trial.items.find((a) => a.code === code)).toMatchObject({
          periodDebit,
          periodCredit,
        });
      expect(
        sql(`SELECT a.code,sum(l.base_debit)::numeric(20,4),sum(l.base_credit)::numeric(20,4)
      FROM accounting.journal_lines l JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
      GROUP BY a.code ORDER BY a.code`)
          .split(/\r?\n/)
          .map((row) => row.split('|')),
      ).toEqual(turnover);
      expect(
        sql(`SELECT count(*),bool_and(j.company_id='${fixture.company}' AND j.base_currency='${currency}' AND coalesce(x.balanced,false))
        FROM accounting.journal_entries j LEFT JOIN (
          SELECT journal_id, sum(base_debit)=sum(base_credit) AND
            bool_and(transaction_currency='${currency}' AND applied_rate=1 AND transaction_amount=base_debit+base_credit) AS balanced
          FROM accounting.journal_lines GROUP BY journal_id
        ) x ON x.journal_id=j.id`),
      ).toBe('6|t');
      expect(
        sql(`SELECT r.draft#>>'{pricing,penaltyBearer}',
          coalesce(sum(l.base_credit) FILTER (WHERE a.code='1211'),0)::numeric(20,4),
          sum(l.base_credit) FILTER (WHERE a.code='1011'),
          sum(l.base_debit) FILTER (WHERE a.code='2111'),
          sum(l.base_credit) FILTER (WHERE a.code='4111')
        FROM travel.ticket_refund_revisions r
        JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(r.tenant_id,r.company_id,r.journal_id)
        JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
        WHERE r.status='posted' GROUP BY r.id,r.draft ORDER BY 1`).split(/\r?\n/),
      ).toEqual([
        'agency|0.0000|95.0000|55.0000|5.0000',
        'customer|50.0000|15.0000|45.0000|15.0000',
      ]);
      expect(accountingCounts()).toBe(counts);
      expect(summary).toMatchObject({
        complete: true,
        debtCoverage: {
          receivable: { numerical: 'matched', book: zero, difference: zero },
          payable: { numerical: 'matched', book: '40.0000', difference: zero },
        },
      });
      // Use the same six posted journals for the exports, the dashboard and both drill-downs.
      const range = 'from=' + date('01') + '&to=' + day;
      await reconcileAgeing(day, summary);
      const statements = await reconcileClosingReports(date('01'), day, {
        cash: '10.0000',
        bank: '30.0000',
        total: '40.0000',
        profit: zero,
      });
      expect(statements.current).toMatchObject({
        movements: { ticketCustomers: '150.0000', ticketRefunds: '-110.0000' },
        unclassifiedCount: 0,
      });
      for (const [detail, line, amounts] of [
        ['cash', 'ticketCustomers', ['50.0000', '100.0000']],
        ['cash', 'ticketRefunds', ['-15.0000', '-95.0000']],
        ['position', 'account:2111', ['70.0000', '70.0000', '-45.0000', '-55.0000']],
      ] as const) {
        const query = new URLSearchParams({ detail, line, period: 'current' });
        const { activity } = ok(
          await checker('accounting/ledger/financial-statements?' + range + '&' + query.toString()),
        ) as FinancialStatementsReport;
        expect(activity?.count).toBe(amounts.length);
        expect(activity?.rows.map((row) => row.amount).sort()).toEqual([...amounts].sort());
        expect(activity?.total).toBe(
          amounts.reduce((sum, amount) => sum.plus(amount), parseFinancialDecimal('0')).toFixed(4),
        );
      }
      expect(await reconciledPartyExport(customer, date('01'), day, false)).toMatchObject({
        closing: zero,
      });
      expect(await reconciledPartyExport(supplier, date('01'), day, true)).toMatchObject({
        closing: '40.0000',
      });
      expect(accountingCounts()).toBe(counts);
      // A genuine unmatched journal remains visible. A separate accounting
      // date lets us verify that it never contaminates the earlier snapshot.
      const unrelated = ok(
        await checker('accounting/accounts', 'POST', {
          code: 'REFAR',
          name: 'Unlinked synthetic receivable',
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
          accountSubtype: 'corporate_receivables',
          isPostingAccount: true,
          isControlAccount: false,
        }),
        201,
      ) as Result;
      const equity = sql(
        "SELECT id FROM accounting.accounts WHERE company_id='" +
          fixture.company +
          "' AND code='3111'",
      );
      const nextDay = sql(`SELECT ('${day}'::date + 1)::text`);
      if (nextDay.endsWith('-01-01')) {
        // Keep the later witness in a real open period even at year end.
        // Only this disposable currency fixture needs the following calendar.
        if (child?.exitCode !== null || process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE)
          throw Error('Expected a fresh owned integration fixture.');
        sql(`WITH next_year AS (
          INSERT INTO accounting.financial_years
            (id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at)
          VALUES (accounting.journal_uuid_v7(),'${fixture.tenant}','${fixture.company}','NXFY',
            'Next synthetic year','${nextDay}',('${nextDay}'::date + interval '1 year')::date - 1,'open',now())
          RETURNING id,tenant_id,company_id,start_date,end_date
        )
        INSERT INTO accounting.accounting_periods
          (id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at)
        SELECT accounting.journal_uuid_v7(),tenant_id,company_id,id,1,'NXFY','Next synthetic period',
          start_date,end_date,'open',now() FROM next_year`);
      }
      await manualJournal(equity)(nextDay, unrelated.id, equity, '1', currency);
      const mismatch = await dashboard(nextDay, day);
      expect(mismatch).toMatchObject({
        complete: false,
        debtCoverage: {
          receivable: { numerical: 'difference', book: '1.0000', difference: '1.0000' },
          payable: { numerical: 'matched', book: '40.0000', difference: zero },
        },
      });
      const manual = mismatch.debtAccounts?.find((a) => a.id === unrelated.id);
      expect(manual).toMatchObject({ matched: false, difference: '1.0000' });
      expect(manual?.unsupported).toHaveLength(1);
      expect((await dashboard(day)).complete).toBe(true);
      process.stdout.write(
        'SYNTHETIC_SETTLEMENT ' +
          JSON.stringify({
            currency,
            fixture: 'MPERS test only, no BD tax or policy approval',
            matchedJournals: 6,
            unlinkedJournalDetected: true,
            turnover,
            totals: trial.totals,
          }) +
          '\n',
      );
    },
    120_000,
  );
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

  it.skipIf(process.env.ERP_TEST_BSP_EVIDENCE !== '1')(
    'receives owned BSP evidence across restart and revision without financial mutation',
    async () => {
      const req = createRequire(resolve('package.json'));
      const fixtureModule = req('./tests/browser/bsp-fixture.mjs') as {
        ownedSftp: () => Promise<{
          feed: BspFeed;
          credentials: { username: string; password: string };
          put: (name: string, bytes: Buffer, complete?: boolean) => void;
          fault: (value: string) => void;
          close: () => Promise<void>;
        }>;
      };
      const server = await fixtureModule.ownedSftp(),
        feed = server.feed;
      const { BspWorkerService } = req(
        './apps/worker/dist/bsp-worker.service.js',
      ) as typeof BspWorkerModule;
      const service = () =>
        new BspWorkerService({ WORKER_MODE: 'active', NODE_ENV: 'test' } as ConstructorParameters<
          typeof BspWorkerService
        >[0]);
      const admin = await session('developer'),
        worker = await session('bsp-receiver', false);
      const path = 'integrations/bsp',
        get = async () => ok(await maker(path)) as BspOverview;
      const ticket = '0010000040901',
        sold = await post(sale(ticket, date('10'), customer, supplier, '1200', '1000'));
      if (!sold.journalId) throw Error('Posted sale missing journal');
      const journalId = sold.journalId;
      const tables = [
        'accounting.journal_entries',
        'accounting.journal_lines',
        'accounting.document_number_counters',
        'accounting.company_ledger_versions',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'finance.ticket_supplier_allocations',
        'integration.outbox_events',
      ];
      const witness = () =>
        sql(
          'SELECT jsonb_build_array(' +
            tables
              .map(
                (table) =>
                  "(SELECT md5(coalesce(string_agg(to_jsonb(r)::text,chr(10) ORDER BY to_jsonb(r)::text),'')) FROM " +
                  table +
                  ' r)',
              )
              .join(',') +
            ');',
        );
      const payable = () =>
        sql(
          "SELECT amount::text FROM finance.ticket_open_items WHERE kind='payable' AND document_id='" +
            sold.id +
            "'",
        );
      const ap = () =>
        sql(
          "SELECT sum(l.base_credit-l.base_debit)::text FROM accounting.journal_lines l JOIN finance.ticket_open_items i ON i.control_account_id=l.account_id AND i.company_id=l.company_id WHERE l.journal_id='" +
            journalId +
            "' AND i.document_id='" +
            sold.id +
            "' AND i.kind='payable'",
        );
      const before = witness();
      expect(payable()).toBe('1000.0000');
      expect(ap()).toBe('1000.0000');
      if (process.env.ERP_TEST_BSP_UPGRADE === '1') {
        expect(sql('SELECT count(*) FROM public._prisma_migrations')).toBe('38');
        if (!child?.connected) throw Error('Missing owned upgrade fixture');
        const reply = once(child, 'message');
        child.send('deploy-current-migrations');
        expect((await reply)[0]).toEqual({ upgraded: true });
        expect(sql('SELECT count(*) FROM public._prisma_migrations')).toBe('41');
        expect(witness()).toBe(before);
      }
      const row = {
        event: 'SALE-001',
        ticket,
        issuer: '001',
        kind: 'sale',
        coupon: 'ALL',
        document: sold.id,
        date: date('10'),
        currency: fixtureCurrency,
        amount: '1000.0000',
      };
      const initial = {
        format: 'synthetic-v1',
        publisher: feed.publisher,
        feed: feed.feed,
        agency: feed.agency,
        cycle: 'JAN',
        document: 'STMT-001',
        periodFrom: date('01'),
        periodTo: date('31'),
        revision: 1,
        count: 1,
        rows: [row],
        totals: { [fixtureCurrency]: row.amount },
      };
      const original = Buffer.from(JSON.stringify(initial));
      const env = {
        BSP_RELAY: JSON.stringify({
          apiOrigin: fixture.api,
          authOrigin: fixture.auth,
          publishableKey: 'fixture-local-publishable',
          email: 'bsp-receiver@workspace.example.invalid',
          password: (req('./tests/browser/auth-fixture.mjs') as { password: string }).password,
          tenantId: fixture.tenant,
          companyId: fixture.company,
        }),
        BSP_DESTINATION: JSON.stringify({
          ...feed,
          tenantId: fixture.tenant,
          companyId: fixture.company,
        }),
        BSP_SYNTHETIC_COMPANY: fixture.company,
        [feed.secretRef]: JSON.stringify(server.credentials),
      };
      Object.assign(process.env, env);
      let receivers = [service()];
      async function until<T>(check: () => Promise<T | undefined>) {
        for (let i = 0; i < 120; i++) {
          const value = await check();
          if (value) return value;
          await new Promise((done) => setTimeout(done, 160));
        }
        throw Error(
          'Expected BSP state missing: ' +
            JSON.stringify((await get()).attempts.map((a) => a.status).slice(0, 10)),
        );
      }
      const retry = async () => ok(await maker(path + '/retry', 'POST', {}), 201);
      const find = (number: number) =>
        until(async () =>
          (await get()).revisions.find((r) => r.number === number && r.document === 'STMT-001'),
        );
      const upload = (bytes: Buffer, name = 'manual.bsp') =>
        maker(path + '/manual', 'POST', { version: 1, name, bytes: bytes.toString('base64') });
      try {
        if (process.env.ERP_TEST_BSP_RECEIVER_UPGRADE === '1') {
          await post(receipt([{ itemId: sold.id, amount: '50' }], '50', date('14')));
          const item = await payableFor(sold.id);
          const prepared = await prepare(
            supplierPayment([{ itemId: item, amount: '60' }], '60', date('15')),
          );
          await authorise(prepared.id);
          ok(await maker(document(prepared.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }));
          const { verifyReceiverUpgrade } = await import('./bsp-receiver-upgrade.js');
          await verifyReceiverUpgrade(
            sql,
            feed,
            fixture.tenant,
            fixture.company,
            async () => {
              if (!child?.connected) throw Error('Missing owned upgrade fixture');
              const reply = once(child, 'message');
              child.send('deploy-current-migrations');
              expect((await reply)[0]).toEqual({ upgraded: true });
            },
            async () => {
              const { runReceiverProcess } = await import('./bsp-receiver-durability.js');
              await runReceiverProcess();
            },
          );
          return;
        }
        expect(
          (await worker(path + '/settings', 'PATCH', { version: 0, config: feed })).status,
        ).toBe(403);
        expect((await maker(path + '/worker/control')).status).toBe(403);
        ok(await admin(path + '/settings', 'PATCH', { version: 0, config: feed }));
        expect(
          (await admin(path + '/settings', 'PATCH', { version: 0, config: feed })).status,
        ).toBe(409);

        if (
          process.env.ERP_TEST_BSP_TRANSPORT === '1' ||
          process.env.ERP_TEST_BSP_DURABILITY === '1'
        ) {
          const { verifyBspReceiver } = await import('./bsp-receiver-durability.js');
          await verifyBspReceiver({
            sql,
            feed,
            original,
            server,
            get,
            admin,
            worker,
            retry,
            witness,
          });
          return;
        }
        const legacyMode = process.env.ERP_TEST_BSP_UPGRADE === '39';
        if (legacyMode) {
          expect(sql('SELECT count(*) FROM public._prisma_migrations')).toBe('39');
          const legacy = {
            ...initial,
            document: 'LEGACY-CONTROLS',
            rows: [{ ...row, event: 'LEGACY-EVENT' }],
            count: 2,
          };
          const bytes = Buffer.from(JSON.stringify(legacy));
          const receipt = ok(await upload(bytes, 'legacy.bsp'), 201) as {
            digest: string;
            attempt: string;
          };
          const rid = randomUUID(),
            did = randomUUID(),
            oldActor = randomUUID();
          const scope = "'" + fixture.tenant + "','" + fixture.company + "'";
          sql(
            "INSERT INTO integration.bsp_revisions(id,tenant_id,company_id,cycle,document,number,canonical,raw_digest,statement,preparer,at) VALUES ('" +
              rid +
              "'," +
              scope +
              ",'JAN','LEGACY-CONTROLS',1,'" +
              receipt.digest +
              "','" +
              receipt.digest +
              "',convert_from(decode('" +
              bytes.toString('base64') +
              "','base64'),'UTF8')::jsonb,'" +
              oldActor +
              "',now()); INSERT INTO integration.bsp_decisions(id,tenant_id,company_id,revision_id,snapshot,actor,decision,reason,at) VALUES ('" +
              did +
              "'," +
              scope +
              ",'" +
              rid +
              "','" +
              receipt.digest +
              "','" +
              oldActor +
              "','accept','Historical reason','2026-01-01T00:00:00Z')",
          );
          if (!child?.connected) throw Error('Missing upgrade fixture');
          const reply = once(child, 'message');
          child.send('deploy-current-migrations');
          expect((await reply)[0]).toEqual({ upgraded: true });
          const legacyDetail = ok(await checker(path + '/revisions/' + rid)) as BspDetail;
          expect(legacyDetail.validation).toBe('control-total');
          expect(legacyDetail.decisions).toMatchObject([
            {
              id: did,
              actor: oldActor,
              reason: 'Historical reason',
              decision: 'accept',
              commandId: null,
              at: '2026-01-01T00:00:00.000Z',
              stale: true,
            },
          ]);
          expectCode(
            await checker(path + '/review', 'POST', {
              commandId: randomUUID(),
              revision: rid,
              snapshot: legacyDetail.snapshot,
              decision: 'accept',
              reason: 'Review historic controls',
            }),
            409,
            'BSP_INVALID_STATEMENT',
          );
          process.stdout.write(
            'BSP_LEGACY ' +
              JSON.stringify({
                revision: rid,
                validation: legacyDetail.validation,
                history: legacyDetail.decisions,
                rejection: 'BSP_INVALID_STATEMENT',
                responseStatus: 409,
                fixture: 'seeded on migration 39',
              }) +
              '\n',
          );
          expect(witness()).toBe(before);
        }
        // Archived release fixtures retain their explicitly versioned boundary.
        const historicBsp =
          legacyMode ||
          process.env.ERP_TEST_BSP_UPGRADE === '1' ||
          process.env.ERP_TEST_HANDOFF_UPGRADE === '1';
        if (historicBsp) {
          expect(sql('SELECT count(*) FROM public._prisma_migrations')).toBe('41');
        } else {
          const root = resolve('packages/database/prisma/migrations');
          const current = readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map(
              ({ name }) =>
                name +
                ':' +
                createHash('sha256')
                  .update(readFileSync(resolve(root, name, 'migration.sql')))
                  .digest('hex'),
            )
            .sort();
          const applied = sql(
            "SELECT migration_name || ':' || checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name",
          );
          expect(sql('SELECT count(*) FROM public._prisma_migrations')).toBe(
            String(current.length),
          );
          expect(applied.split(/\r?\n/)).toEqual(current);
        }
        const dispositions: Record<string, { status: number; disposition: unknown }> = {};
        for (const [name, invalid, reason] of [
          ['COUNT', { count: 2 }, 'control-total'],
          ['SUM', { totals: { [fixtureCurrency]: '9999.0000' } }, 'control-total'],
          [
            'EVENT',
            { rows: [row, row], count: 2, totals: { [fixtureCurrency]: '2000.0000' } },
            'invalid-layout',
          ],
          ['REVERSED', { periodFrom: date('28'), periodTo: date('01') }, 'invalid-layout'],
          ['LONG', { periodTo: '2090-02-01' }, 'invalid-layout'],
          ['ROW-DATE', { periodFrom: date('11') }, 'invalid-layout'],
        ] as const) {
          const statement = { ...initial, document: name, ...invalid };
          const receipt = ok(
            await upload(Buffer.from(JSON.stringify(statement)), name + '.bsp'),
            201,
          ) as { attempt: string; digest: string };
          const command = { ...receipt, result: { state: 'parsed', statement } };
          const response = await worker(path + '/worker/finish', 'POST', command);
          const disposition = ok(response, 201);
          expect(disposition).toEqual({ status: 'quarantined', reason, revisionId: null });
          expect(ok(await worker(path + '/worker/finish', 'POST', command), 201)).toEqual(
            disposition,
          );
          expect((await get()).revisions.some((r) => r.document === name)).toBe(false);
          dispositions[name] = { status: response.status, disposition };
        }
        process.stdout.write('BSP_CONTROLS ' + JSON.stringify(dispositions) + '\n');
        server.put('statement.bsp', original);
        for (const receiver of receivers) receiver.onModuleInit();
        const first = await find(1);
        const firstDetail = ok(await checker(path + '/revisions/' + first.id)) as BspDetail;
        expect(firstDetail.matches[0]).toMatchObject({
          outcome: 'matched',
          book: '1000.0000',
          difference: '0.0000',
        });
        ok(
          await checker(path + '/review', 'POST', {
            commandId: randomUUID(),
            revision: first.id,
            snapshot: firstDetail.snapshot,
            decision: 'accept',
            reason: 'Verified original cost against posted ticket',
          }),
          201,
        );

        const decision = {
          commandId: randomUUID(),
          revision: first.id,
          snapshot: firstDetail.snapshot,
          decision: 'flag',
          reason: '  Reason A  ',
        };
        const concurrent = await Promise.all([
          checker(path + '/review', 'POST', decision),
          checker(path + '/review', 'POST', decision),
        ]);
        const receipts = concurrent.map((r) => ok(r, 201) as BspReviewResult);
        expect(receipts.map((r) => r.outcome).sort()).toEqual(['recorded', 'replayed']);
        expect(receipts[0]?.record).toEqual(receipts[1]?.record);
        expect(receipts[0]?.record.reason).toBe('Reason A');
        expectCode(
          await checker(path + '/review', 'POST', { ...decision, reason: 'Reason B' }),
          409,
          'BSP_REVIEW_COMMAND_CONFLICT',
        );
        const later = [
          { ...decision, commandId: randomUUID(), reason: 'Reason B' },
          {
            ...decision,
            commandId: randomUUID(),
            decision: 'accept',
            reason: 'Reconsidered against source',
          },
        ];
        for (const action of later)
          expect(
            (ok(await checker(path + '/review', 'POST', action), 201) as BspReviewResult).outcome,
          ).toBe('recorded');
        const history = (ok(await checker(path + '/revisions/' + first.id)) as BspDetail).decisions;
        expect(history.map((d) => d.reason)).toEqual([
          'Verified original cost against posted ticket',
          'Reason A',
          'Reason B',
          'Reconsidered against source',
        ]);
        process.stdout.write('BSP_HISTORY ' + JSON.stringify({ receipts, history }) + '\n');
        const claims = ['CLAIM-A', 'CLAIM-B'].map((event) => ({ ...row, event }));
        ok(
          await upload(
            Buffer.from(
              JSON.stringify({
                ...initial,
                document: 'TWO-CLAIMS',
                rows: claims,
                count: 2,
                totals: { [fixtureCurrency]: '2000.0000' },
              }),
            ),
          ),
          201,
        );
        const duplicateClaim = await until(async () =>
          (await get()).revisions.find((r) => r.document === 'TWO-CLAIMS'),
        );
        const collision = ok(await checker(path + '/revisions/' + duplicateClaim.id)) as BspDetail;
        expect(collision.matches.map((m) => m.outcome)).toEqual([
          'source-coverage-conflict',
          'source-coverage-conflict',
        ]);

        expect(collision.coverage).toMatchObject([
          {
            events: ['CLAIM-A', 'CLAIM-B'],
            cost: '1000.0000',
            claims: { [fixtureCurrency]: '2000.0000' },
          },
        ]);
        expectCode(
          await checker(path + '/review', 'POST', {
            commandId: randomUUID(),
            revision: collision.id,
            snapshot: collision.snapshot,
            decision: 'accept',
            reason: 'Inspect both claims',
          }),
          409,
          'BSP_SOURCE_COVERAGE_CONFLICT',
        );
        expect(witness()).toBe(before);
        process.stdout.write(
          'BSP_COVERAGE ' +
            JSON.stringify({
              coverage: collision.coverage,
              matches: collision.matches,
              rejection: 'BSP_SOURCE_COVERAGE_CONFLICT',
            }) +
            '\n',
        );
        const downloaded = ok(await maker(path + '/revisions/' + first.id + '/raw')) as {
          bytes: string;
        };
        expect(Buffer.from(downloaded.bytes, 'base64')).toEqual(original);
        for (const suffix of ['', '/raw'])
          expect([403, 404]).toContain(
            (
              await maker(
                path + '/revisions/' + first.id + suffix,
                'GET',
                undefined,
                fixture.second,
              )
            ).status,
          );
        expect(
          (
            await reader(path + '/manual', 'POST', {
              version: 1,
              name: 'x.bsp',
              bytes: original.toString('base64'),
            })
          ).status,
        ).toBe(403);
        for (const w of receivers) w.onModuleDestroy();
        receivers = [service(), service()];
        // Lose the object-to-database acknowledgement on an owned loopback storage write.
        sql(
          "CREATE FUNCTION integration.fixture_bsp_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic crash boundary'; END $$; CREATE TRIGGER fixture_bsp_raw_crash BEFORE INSERT ON integration.bsp_raw_objects FOR EACH ROW EXECUTE FUNCTION integration.fixture_bsp_fault()",
        );
        const recover = Buffer.from(
          JSON.stringify({
            ...initial,
            document: 'RECOVERY',
            rows: [{ ...row, event: 'RECOVERY' }],
          }),
        );
        try {
          expect((await upload(recover, 'recovery.bsp')).status).toBeGreaterThanOrEqual(500);
        } finally {
          sql('DROP TRIGGER fixture_bsp_raw_crash ON integration.bsp_raw_objects');
        }
        expect(sql("SELECT status FROM integration.bsp_attempts WHERE name='recovery.bsp'")).toBe(
          'storage-pending',
        );
        await worker(path + '/worker/work');
        const reserved = ok(await worker(path + '/worker/work')) as {
          attempt: string;
          digest: string;
          bytes: string;
        };
        expect(Buffer.from(reserved.bytes, 'base64')).toEqual(recover);
        const finish = {
          attempt: reserved.attempt,
          digest: reserved.digest,
          result: { state: 'parsed', statement: JSON.parse(recover.toString()) },
        };
        sql(
          "CREATE TRIGGER fixture_bsp_accept_crash BEFORE UPDATE ON integration.bsp_attempts FOR EACH ROW WHEN (NEW.status='parsed') EXECUTE FUNCTION integration.fixture_bsp_fault()",
        );
        try {
          expect(
            (await worker(path + '/worker/finish', 'POST', finish)).status,
          ).toBeGreaterThanOrEqual(500);
          expect(
            sql("SELECT count(*) FROM integration.bsp_revisions WHERE document='RECOVERY'"),
          ).toBe('0');
        } finally {
          sql('DROP TRIGGER fixture_bsp_accept_crash ON integration.bsp_attempts');
        }
        ok(await worker(path + '/worker/finish', 'POST', finish), 201);
        ok(await worker(path + '/worker/finish', 'POST', finish), 201);
        expect(
          sql("SELECT count(*) FROM integration.bsp_revisions WHERE document='RECOVERY'"),
        ).toBe('1');
        const manual = Buffer.from(JSON.stringify(initial, null, 2));
        const replay = await Promise.all([upload(original), upload(manual, 'reformatted.bsp')]);
        for (const r of replay) ok(r, 201);
        for (const w of receivers) w.onModuleInit();
        await until(
          async () =>
            (await get()).attempts.filter((a) => a.status === 'duplicate').length >= 2 || undefined,
        );
        expect((await get()).revisions.filter((r) => r.document === 'STMT-001')).toHaveLength(1);
        expect(witness()).toBe(before);
        const changed = {
          ...initial,
          revision: 2,
          rows: [{ ...row, amount: '1050.0000' }],
          totals: { [fixtureCurrency]: '1050.0000' },
        };
        server.put('statement.bsp', Buffer.from(JSON.stringify(changed)));
        await retry();
        const second = await find(2);
        const detail = ok(await checker(path + '/revisions/' + second.id)) as BspDetail;
        expect(detail.previous).toBe(first.id);
        expect(detail.matches[0]).toMatchObject({
          outcome: 'amount-difference',
          difference: '50.0000',
        });
        expect(
          (ok(await checker(path + '/revisions/' + first.id)) as BspDetail).decisions[0]?.stale,
        ).toBe(true);
        expect(
          (
            await checker(path + '/review', 'POST', {
              commandId: randomUUID(),
              revision: first.id,
              snapshot: firstDetail.snapshot,
              decision: 'accept',
              reason: 'Stale review must fail',
            })
          ).status,
        ).toBe(409);
        ok(
          await checker(path + '/review', 'POST', {
            commandId: randomUUID(),
            revision: second.id,
            snapshot: detail.snapshot,
            decision: 'flag',
            reason: 'Investigate ' + fixtureCurrency + ' 50 difference',
          }),
          201,
        );
        for (const [name, input] of Object.entries({
          unknown: {
            ...initial,
            document: 'UNKNOWN',
            rows: [{ ...row, event: 'NO-SOURCE', ticket: '0010000000999' }],
          },
          overlap: { ...changed, document: 'OVERLAP', revision: 1 },
          invalid: { ...initial, count: 2 },
          mixed: { ...initial, agency: 'OTHER' },
        }))
          ok(await upload(Buffer.from(JSON.stringify(input)), name + '.bsp'), 201);
        await until(async () => (await get()).revisions.find((r) => r.document === 'OVERLAP'));
        const unknown = await until(async () =>
          (await get()).revisions.find((r) => r.document === 'UNKNOWN'),
        );
        expect(
          (ok(await checker(path + '/revisions/' + unknown.id)) as BspDetail).matches[0]?.outcome,
        ).toBe('unmatched');
        await until(async () => {
          const a = (await get()).attempts;
          return (
            (a.some((x) => x.status === 'control-total') &&
              a.some((x) => x.status === 'unverified-scope')) ||
            undefined
          );
        });
        expect((await get()).attempts.find((a) => a.status === 'unverified-scope')).toMatchObject({
          name: null,
          digest: null,
        });
        const rejected = ok(
          await upload(
            Buffer.from(
              JSON.stringify({ ...changed, revision: 1, rows: [{ ...row, amount: '1050.0000' }] }),
            ),
            'conflict.bsp',
          ),
          201,
        ) as { attempt: string };
        await until(async () =>
          (await get()).attempts.find(
            (a) => a.id === rejected.attempt && a.status === 'conflicting-revision',
          ),
        );
        for (const [name, testRow, totals, outcome] of [
          [
            'DATED',
            { ...row, event: 'WRONG-DATE', date: date('11') },
            { [fixtureCurrency]: row.amount },
            'date-difference',
          ],
          [
            'FOREIGN',
            { ...row, event: 'OTHER-CURRENCY', currency: 'USD' },
            { USD: row.amount },
            'currency-difference',
          ],
        ] as const) {
          ok(
            await upload(
              Buffer.from(JSON.stringify({ ...initial, document: name, rows: [testRow], totals })),
            ),
            201,
          );
          const revision = await until(async () =>
            (await get()).revisions.find((r) => r.document === name),
          );
          const detail = ok(await checker(path + '/revisions/' + revision.id)) as BspDetail;
          expect(detail.matches[0]?.outcome).toBe(outcome);
          expectCode(
            await checker(path + '/review', 'POST', {
              commandId: randomUUID(),
              revision: revision.id,
              snapshot: detail.snapshot,
              decision: 'accept',
              reason: 'Independently checked discrepancy',
            }),
            409,
            'BSP_REVIEW_DIFFERENCES',
          );
        }
        const prepared = await upload(
          Buffer.from(
            JSON.stringify({
              ...initial,
              document: 'SELF',
              rows: [{ ...row, event: 'INDEPENDENT' }],
            }),
          ),
          'self.bsp',
        );
        ok(prepared, 201);
        const self = await until(async () =>
          (await get()).revisions.find((r) => r.document === 'SELF'),
        );
        const own = ok(await maker(path + '/revisions/' + self.id)) as BspDetail;
        expect(
          (
            await maker(path + '/review', 'POST', {
              commandId: randomUUID(),
              revision: self.id,
              snapshot: own.snapshot,
              decision: 'accept',
              reason: 'Independent reviewer required',
            })
          ).status,
        ).toBe(403);
        expect(witness()).toBe(before);
        expect(payable()).toBe('1000.0000');
        expect(ap()).toBe('1000.0000');
        process.stdout.write(
          'BSP_WITNESS ' +
            JSON.stringify({
              tables,
              before: JSON.parse(before),
              after: JSON.parse(witness()),
              raw: {
                source: JSON.parse(
                  sql(
                    "SELECT jsonb_build_object('id',id,'journalId',journal_id,'cost',supplier_amount::text,'payableItem',payable_item_id,'currency',currency) FROM travel.ticket_documents WHERE id='" +
                      sold.id +
                      "'",
                  ),
                ),
                items: JSON.parse(
                  sql(
                    "SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'amount',amount::text,'account',control_account_id)) FROM finance.ticket_open_items WHERE document_id='" +
                      sold.id +
                      "'",
                  ),
                ),
                lines: JSON.parse(
                  sql(
                    "SELECT jsonb_agg(jsonb_build_object('id',id,'account',account_id,'debit',base_debit::text,'credit',base_credit::text)) FROM accounting.journal_lines WHERE journal_id='" +
                      journalId +
                      "'",
                  ),
                ),
              },
              payable: payable(),
              journalCredit: ap(),
              rawSha: createHash('sha256').update(original).digest('hex'),
              initialMatch: firstDetail.matches[0],
              correctedMatch: detail.matches[0],
              attempts: (await get()).attempts.map((a) => a.status),
            }) +
            '\n',
        );

        // Exercise a change to the posted source set after the evidence-only witness above.
        const lateTicket = '0010000040902';
        const late = await prepare(
          sale(lateTicket, date('10'), customer, supplier, '1200', '1000'),
        );
        const lateStatement = {
          ...initial,
          document: 'LATE-SOURCE',
          rows: [{ ...row, document: late.id, ticket: lateTicket, event: 'LATE-SALE' }],
        };
        ok(await upload(Buffer.from(JSON.stringify(lateStatement)), 'late.bsp'), 201);
        const lateRevision = await until(async () =>
          (await get()).revisions.find((r) => r.document === 'LATE-SOURCE'),
        );
        const latePath = path + '/revisions/' + lateRevision.id;
        const missing = ok(await checker(latePath)) as BspDetail;
        expect(missing.matches[0]?.outcome).toBe('unmatched');
        const flagged = {
          commandId: randomUUID(),
          revision: lateRevision.id,
          decision: 'flag',
          reason: 'Awaiting independently posted ticket',
          snapshot: missing.snapshot,
        };
        ok(await checker(path + '/review', 'POST', flagged), 201);
        await authorise(late.id);
        ok(await maker(document(late.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }));
        const afterPosting = witness();
        const available = ok(await checker(latePath)) as BspDetail;
        expect(available.matches[0]?.outcome).toBe('matched');
        expect(available.snapshot).not.toBe(missing.snapshot);
        expect(available.decisions[0]?.stale).toBe(true);
        expect(
          (await checker(path + '/review', 'POST', { ...flagged, commandId: randomUUID() })).status,
        ).toBe(409);
        ok(
          await checker(path + '/review', 'POST', {
            ...flagged,
            commandId: randomUUID(),
            decision: 'accept',
            reason: 'Confirmed independently posted ticket',
            snapshot: available.snapshot,
          }),
          201,
        );
        expect(witness()).toBe(afterPosting);
        if (process.env.ERP_TEST_HANDOFF_UPGRADE === '1') {
          expect(
            sql('SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL'),
          ).toBe('41');
          const day = date('14');
          const intended = receipt([], '50', day).payments;
          const newSale = ok(
            await maker(prefix + '/documents', 'POST', {
              ...op(),
              draft: sale('0010000040999', day),
              collectionPlan: { payer: 'Synthetic upgrade payer', payments: intended },
            }),
            201,
          ) as Result;
          await authorise(newSale.id);
          ok(await maker(document(newSale.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }));
          const allocation = receipt([{ itemId: newSale.id, amount: '50' }], '50', day);
          const collected = ok(
            await maker(prefix + '/documents', 'POST', {
              ...op(),
              draft: allocation,
              planSource: { saleId: newSale.id, revision: 1 },
            }),
            201,
          ) as Result;
          await authorise(collected.id);
          ok(
            await maker(document(collected.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
          );
          const historyTables = [
            ...tables,
            'travel.ticket_documents',
            'travel.ticket_revisions',
            'audit.ticketing_events',
            'audit.financial_posting_events',
            'finance.ticket_receipt_payments',
            'integration.bsp_revisions',
            'integration.bsp_decisions',
          ];
          const historical = () =>
            Object.fromEntries(
              historyTables.map((table) => [
                table,
                sql(
                  "SELECT count(*)||'|'||md5(string_agg(to_jsonb(row)::text,chr(10) ORDER BY to_jsonb(row)::text)) FROM " +
                    table +
                    ' row',
                ),
              ]),
            );
          const history = historical();
          for (const table of [
            'integration.bsp_revisions',
            'integration.bsp_decisions',
            'finance.ticket_receipt_payments',
            'finance.ticket_receipt_allocations',
          ])
            expect(history[table]).toMatch(/^[1-9]/);
          if (!child?.connected) throw Error('Missing owned upgrade fixture');
          const upgraded = once(child, 'message');
          child.send('deploy-current-migrations');
          expect((await upgraded)[0]).toEqual({ upgraded: true });
          expect(
            sql('SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL'),
          ).toBe('42');
          expect(historical()).toEqual(history);
          expect(ok(await maker(document(collected.id)))).toMatchObject({
            document: { status: 'posted' },
            originalCollectionPlan: { payer: 'Synthetic upgrade payer' },
          });
          process.stdout.write(
            'HANDOFF_UPGRADE ' +
              JSON.stringify({
                migrations: [41, 42],
                history,
                source: newSale.id,
                collection: collected.id,
              }) +
              '\n',
          );
          return;
        }
        const both = {
          ...initial,
          document: 'TWO-TICKETS',
          count: 2,
          totals: { [fixtureCurrency]: '2000.0000' },
          rows: [
            { ...row, event: 'TWO-FIRST' },
            { ...row, event: 'LATE-SALE', document: late.id, ticket: lateTicket },
          ],
        };
        ok(await upload(Buffer.from(JSON.stringify(both)), 'two-tickets.bsp'), 201);
        const bothRev = await until(async () =>
          (await get()).revisions.find((r) => r.document === 'TWO-TICKETS'),
        );
        const bothDetail = ok(await checker(path + '/revisions/' + bothRev.id)) as BspDetail;
        expect(bothDetail.matches.map((m) => m.outcome)).toEqual(['matched', 'matched']);
        expect(new Set(bothDetail.matches.map((m) => m.sourceId)).size).toBe(2);
        ok(
          await checker(path + '/review', 'POST', {
            commandId: randomUUID(),
            revision: bothRev.id,
            snapshot: bothDetail.snapshot,
            decision: 'accept',
            reason: 'Two independent whole tickets',
          }),
          201,
        );
        expect(witness()).toBe(afterPosting);
        process.stdout.write(
          'BSP_POSTING_BRACKET ' +
            JSON.stringify({
              beforeNewPosting: JSON.parse(before),
              afterNewPosting: JSON.parse(afterPosting),
              afterReview: JSON.parse(witness()),
              twoSources: bothDetail.matches,
            }) +
            '\n',
        );
        if (process.env.ERP_TEST_EXCEPTIONS === '1') {
          sql(
            "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.code='fixture_inbox_manager' AND p.code='travel.ticketing.supervise_sales' ON CONFLICT DO NOTHING",
          );
          const inbox = 'operations/exceptions';
          const scan = async () => {
            for (let page = 0; page < 20; page++) {
              const result = ok(
                await admin(inbox + '/scan', 'POST', {}),
                201,
              ) as ExceptionScanResult;
              expect(result.state).not.toBe('busy');
              if (!result.more) return;
            }
            throw new Error('Synthetic BSP Inbox scan did not finish');
          };
          const list = async (category: string) =>
            (ok(await admin(inbox + '?category=' + category + '&pageSize=100')) as ExceptionPage)
              .items;
          const inboxEvent = 'INBOX-CORRECTION';
          const sourceId = createHash('sha256').update(inboxEvent).digest('hex');
          const insight = {
            ...initial,
            document: 'INBOX-STATEMENT',
            rows: [{ ...row, event: inboxEvent, amount: '1050.0000' }],
            totals: { [fixtureCurrency]: '1050.0000' },
          };
          const revision = async (number: number) =>
            until(async () =>
              (await get()).revisions.find(
                (r) => r.document === insight.document && r.number === number,
              ),
            );
          const caseFor = async (event: string) =>
            (await list('reconciliations')).find(
              (entry) => entry.sourceId === createHash('sha256').update(event).digest('hex'),
            );
          const details = async (id: string) =>
            ok(await checker(path + '/revisions/' + id)) as BspDetail;
          await scan();
          const overlappingVariance = await caseFor(row.event);
          // The identical billing/daily overlap and a conflicting older booking share one event key.
          expect(overlappingVariance).toMatchObject({
            amount: '50.0000',
            sourceCondition: 'active',
          });
          expect(
            (await list('reconciliations')).filter(
              (item) => item.sourceId === overlappingVariance?.sourceId,
            ),
          ).toHaveLength(1);
          for (const [documentName, event, outcome, title] of [
            ['UNKNOWN', 'NO-SOURCE', 'unmatched', 'BSP sale without a comparable posted ticket'],
            ['DATED', 'WRONG-DATE', 'date-difference', 'BSP sale date differs from booked date'],
            [
              'FOREIGN',
              'OTHER-CURRENCY',
              'currency-difference',
              'BSP sale currency differs from booked currency',
            ],
          ] as const) {
            const stored = (await get()).revisions.find(
              (record) => record.document === documentName,
            );
            if (!stored) throw new Error('Missing reviewed BSP revision');
            expect((await details(stored.id)).matches).toEqual(
              expect.arrayContaining([expect.objectContaining({ event, outcome })]),
            );
            expect(await caseFor(event)).toMatchObject({ title, sourceCondition: 'active' });
          }
          expect((await details(first.id)).matches[0]?.outcome).toBe('matched');
          expect(await caseFor('INDEPENDENT')).toBeUndefined();
          const repeatedClaims = ['WHOLE-CLAIM-A', 'WHOLE-CLAIM-B'];
          ok(
            await upload(
              Buffer.from(
                JSON.stringify({
                  ...initial,
                  document: 'CLAIM-PARITY',
                  rows: repeatedClaims.map((event) => ({ ...row, event })),
                  count: 2,
                  totals: { [fixtureCurrency]: '2000.0000' },
                }),
              ),
              'claim-parity.bsp',
            ),
            201,
          );
          const claimsRevision = await until(async () =>
            (await get()).revisions.find((record) => record.document === 'CLAIM-PARITY'),
          );
          await scan();
          expect((await details(claimsRevision.id)).matches.map((match) => match.outcome)).toEqual([
            'source-coverage-conflict',
            'source-coverage-conflict',
          ]);
          for (const event of repeatedClaims) {
            expect(await caseFor(event)).toMatchObject({
              title: 'BSP rows claim the same posted ticket',
              sourceCondition: 'active',
              amount: null,
            });
          }
          // The owned occurrence table forbids duplicate company/issuer/ticket identities.
          // Exercise ambiguity in the shared matcher with synthetic input, preserving that constraint.
          const ambiguousBook = {
            ticketNumber: row.ticket,
            issuer: row.issuer,
            documentId: row.document,
            date: row.date,
            currency: row.currency,
            cost: row.amount,
          };
          const literal = (input: unknown) =>
            "convert_from(decode('" +
            Buffer.from(JSON.stringify(input)).toString('hex') +
            "','hex'),'UTF8')::jsonb";
          expect(
            sql(
              'SELECT outcome FROM integration.compare_bsp_sale_rows(' +
                literal([row]) +
                ',' +
                literal([
                  { ...ambiguousBook, id: randomUUID() },
                  { ...ambiguousBook, id: randomUUID() },
                ]) +
                ')',
            ),
          ).toBe('ambiguous');
          const afterBooks = witness();
          ok(await upload(Buffer.from(JSON.stringify(insight)), 'inbox-variance.bsp'), 201);
          const mismatchRevision = await revision(1);
          expect((await details(mismatchRevision.id)).matches[0]).toMatchObject({
            outcome: 'amount-difference',
            book: '1000.0000',
            amount: '1050.0000',
            difference: '50.0000',
          });
          await scan();
          await scan();
          const cases = (await list('reconciliations')).filter(
            (item) => item.sourceId === sourceId,
          );
          expect(cases).toHaveLength(1);
          const entry = cases[0];
          if (!entry) throw Error('Missing scoped BSP case');
          expect(entry).toMatchObject({
            amount: '50.0000',
            currency: fixtureCurrency,
            sourceCondition: 'active',
          });
          expect(entry.sourceRevision).toContain(mismatchRevision.id);
          expect(ok(await admin(inbox + '/' + entry.id))).toMatchObject({
            expected: '1000.0000',
            observed: '1050.0000',
            difference: '50.0000',
          });

          ok(
            await upload(
              Buffer.from(
                JSON.stringify({
                  ...insight,
                  revision: 2,
                  rows: [{ ...row, event: inboxEvent }],
                  totals: { [fixtureCurrency]: row.amount },
                }),
              ),
              'inbox-corrected.bsp',
            ),
            201,
          );
          const correctedRevision = await revision(2);
          expect((await details(correctedRevision.id)).matches[0]?.outcome).toBe('matched');
          await scan();
          const updated = ok(await admin(inbox + '/' + entry.id)) as ExceptionDetail;
          expect(updated).toMatchObject({ amount: '0.0000', sourceCondition: 'cleared' });
          expect(updated.sourceRevision).toContain(correctedRevision.id);
          expect(updated.activity.some((event) => event.action === 'source_cleared')).toBe(true);

          const resolved = ok(
            await admin(inbox + '/' + entry.id, 'PATCH', {
              action: 'resolve',
              expectedVersion: updated.version,
            }),
          ) as ExceptionDetail;
          expect(resolved).toMatchObject({ status: 'resolved', disposition: 'verified' });
          const regressed = { ...insight, revision: 3 };
          ok(await upload(Buffer.from(JSON.stringify(regressed)), 'inbox-recurred.bsp'), 201);
          const regressedRevision = await revision(3);
          await scan();
          const reopened = ok(await admin(inbox + '/' + entry.id)) as ExceptionDetail;
          expect(reopened).toMatchObject({
            status: 'open',
            sourceCondition: 'active',
            amount: '50.0000',
          });
          expect(reopened.sourceRevision).toContain(regressedRevision.id);
          expect(reopened.activity.map((event) => event.action)).toEqual(
            expect.arrayContaining(['source_cleared', 'source_recurred']),
          );

          ok(
            await upload(
              Buffer.from(
                JSON.stringify({
                  ...insight,
                  revision: 4,
                  rows: [{ ...row, event: 'REPLACEMENT-EVENT' }],
                  totals: { [fixtureCurrency]: row.amount },
                }),
              ),
              'inbox-removed-event.bsp',
            ),
            201,
          );
          const removed = await revision(4);
          expect((await details(removed.id)).matches.map((match) => match.event)).toEqual([
            'REPLACEMENT-EVENT',
          ]);
          await scan();
          expect(ok(await admin(inbox + '/' + entry.id))).toMatchObject({
            id: entry.id,
            sourceCondition: 'unavailable',
          });
          for (const receiver of receivers) receiver.onModuleDestroy();
          const receiverId = sql(
            "UPDATE integration.bsp_receiver_states SET pause_reason='retry-required', next_poll_at=NULL, lease_id=NULL, lease_until=NULL WHERE company_id='" +
              fixture.company +
              "' RETURNING id",
          );
          expect(receiverId).toMatch(/^[a-f0-9-]{36}$/);
          await scan();
          expect(await list('integrations')).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                sourceId: receiverId,
                title: 'Paused BSP receiver',
                sourceCondition: 'active',
              }),
              expect.objectContaining({ title: 'Quarantined BSP import' }),
            ]),
          );
          const paused = (await list('integrations')).find((item) => item.sourceId === receiverId);
          if (!paused) throw new Error('Missing persisted receiver pause case');
          await retry();
          await scan();
          expect(ok(await admin(inbox + '/' + paused.id))).toMatchObject({
            sourceCondition: 'cleared',
          });
          const staff = await session('operator-a', false);
          expect(
            (ok(await staff(inbox + '?category=integrations')) as ExceptionPage).items,
          ).toEqual([]);
          expect(witness()).toBe(afterBooks);
        }
        if (process.env.ERP_TEST_RECOVERY === '1') {
          for (const receiver of receivers) receiver.onModuleDestroy();
          await post(receipt([{ itemId: sold.id, amount: '50' }], '50', date('14')));
          const item = await payableFor(sold.id);
          const payment = await prepare(
            supplierPayment([{ itemId: item, amount: '60' }], '60', date('15')),
          );
          await authorise(payment.id);
          const operation = op();
          ok(
            await maker(document(payment.id) + '/post', 'POST', {
              ...operation,
              expectedVersion: 3,
            }),
          );
          ok(
            await maker(prefix + '/parties', 'POST', {
              ...op(),
              kind: 'direct',
              code: 'RECOVERY-PROFILE',
              expectedProfileVersion: 0,
              name: 'Synthetic recovery example',
              termsDays: 0,
              creditLimit: null,
              profile: { note: 'Synthetic recovery verification' },
            }),
            201,
          );
          if (!child?.connected) throw Error('Missing owned recovery fixture');
          const { rehearsePrivateRecovery } = await import('./private-backup-rehearsal.js');
          await rehearsePrivateRecovery(child, fixture, operation.operationId, payment.id);
        }
      } finally {
        for (const w of receivers) w.onModuleDestroy();
        for (const key of Object.keys(env)) Reflect.deleteProperty(process.env, key);
        await server.close();
      }
    },
    process.env.ERP_TEST_RECOVERY === '1' ? 240000 : 120000,
  );

  it.runIf(process.env.ERP_TEST_HANDOFF === '1')(
    'hands off customer and supplier obligations with exact persisted outcomes',
    async () => {
      const [operator, peer, cashier, accounts, supervisor, outside] = await Promise.all([
        session('operator-a'),
        session('operator-b'),
        session('cashier-c'),
        session('accounts-d'),
        session('supervisor'),
        session('outside'),
      ]);
      const signed = async (
        staff: Request,
        id: string,
        beforePost?: (request: { operationId: string; expectedVersion: number }) => Promise<void>,
      ) => {
        const path = document(id);
        ok(await staff(path + '/submit', 'POST', { ...op(), expectedVersion: 1 }));
        ok(await checker(path + '/check', 'POST', { ...op(), expectedVersion: 2 }));
        const reviewed = ok(await checker(path)) as TicketDetail;
        ok(
          await checker(path + '/approve', 'POST', {
            ...op(),
            expectedVersion: 2,
            digest: reviewed.document.reviewDigest,
            executor: 'approver',
          }),
        );
        const operation = { ...op(), expectedVersion: 3 };
        if (beforePost) await beforePost(operation);
        const posted = ok(await checker(path + '/post', 'POST', operation)) as Result;
        const recovered = ok(await checker(prefix + '/operations/' + operation.operationId));
        expect(recovered).toMatchObject({ outcome: 'committed', id });
        expect(posted.journalId).toBeTruthy();
        return posted;
      };
      const entries = (staff: Request, draft: unknown) =>
        staff(prefix + '/documents', 'POST', { ...op(), draft });
      const noDetails = (response: ResponseBody) => {
        expectCode(response, 404, 'TICKET_NOT_FOUND');
        expect(response.data).not.toHaveProperty('draft');
      };
      const day = date('20'),
        saleDraft = sale('0000000918201', day, customer, supplier, '1200', '1000');
      const cashLine = {
        accountId: cash,
        method: 'cash',
        currency: 'MYR',
        amount: '400',
        valueDate: day,
      };
      const bankLine = {
        accountId: bank,
        method: 'bank',
        currency: 'MYR',
        amount: '300',
        valueDate: day,
        reference: 'HANDOFF-300',
      };
      const plan = { payer: 'Synthetic handoff payer', payments: [cashLine, bankLine] };
      const created = ok(
        await operator(prefix + '/documents', 'POST', {
          ...op(),
          draft: saleDraft,
          collectionPlan: plan,
        }),
        201,
      ) as Result;
      noDetails(await peer(document(created.id)));
      const outsideRead = await outside(document(created.id), 'GET', undefined, fixture.second);
      noDetails(outsideRead);
      expect(ok(await operator(document(created.id)))).toMatchObject({
        collectionPlan: { payer: plan.payer },
      });
      expect(ok(await supervisor(document(created.id)))).toMatchObject({
        document: { id: created.id },
      });
      const snapshots: unknown[] = [];
      const stage = async (d: string, expected: [string, string, string, string, string]) => {
        const day = date(d);
        const raw = sql(
          "SELECT concat_ws('|',coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE a.code='1011'),0)::numeric(20,4),coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE a.code='1111'),0)::numeric(20,4),coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE a.code='1211'),0)::numeric(20,4),coalesce(sum(l.base_credit-l.base_debit) FILTER (WHERE a.code='2111'),0)::numeric(20,4)) FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id JOIN accounting.accounts a ON a.id=l.account_id WHERE j.company_id='" +
            fixture.company +
            "' AND j.accounting_date<='" +
            day +
            "'",
        );
        expect(raw.split('|')).toEqual(expected.slice(0, 4).map((v) => v + '.0000'));
        const dash = ok(
          await maker(
            prefix + '/reports/dashboard?asOf=' + day + '&from=' + date('01') + '&to=' + day,
          ),
        ) as TicketDashboard;
        expect(dash.totalBalance).toBe(expected[4] + '.0000');
        expect(dash.netAfterPayables).toBe('200.0000');
        captureCheckpoint(sql, day, fixture.company);
        snapshots.push({ day, raw, total: dash.totalBalance, net: dash.netAfterPayables });
      };
      await signed(operator, created.id);
      await stage('20', ['0', '0', '1200', '1000', '1200']);
      noDetails(await cashier(document(created.id)));
      const source = prefix + '/collection-sources/' + created.id;
      noDetails(await peer(source));
      expect(ok(await cashier(source))).toMatchObject({
        id: created.id,
        canOpenSource: false,
        plan: { payer: plan.payer },
      });
      const split = {
        ...receipt([{ itemId: created.id, amount: '700' }], '700', date('21')),
        payer: plan.payer,
        payments: [cashLine, bankLine],
      };
      const convert = () =>
        cashier(prefix + '/documents', 'POST', {
          ...op(),
          draft: split,
          planSource: { saleId: created.id, revision: 1, expectedOutstanding: '1200' },
        });
      const first = ok(await convert(), 201) as Result;
      ok(await cashier(document(first.id) + '/cancel', 'POST', { ...op(), expectedVersion: 1 }));
      expect(ok(await operator(document(created.id)))).toMatchObject({
        collectionPlan: { hasActiveVoucher: false },
      });
      const raced = await Promise.all([convert(), convert()]);
      const success = raced.find((r) => r.status === 201),
        denial = raced.find((r) => r.status !== 201);
      if (!success || !denial)
        throw Error('Concurrent plan conversion must have exactly one winner');
      expectCode(denial, 409, 'TICKET_PLAN_STALE');
      const second = success.data as Result;
      expect(ok(await cashier(document(second.id)))).toMatchObject({
        originalCollectionPlan: { payer: plan.payer },
        draft: { payer: plan.payer },
      });
      const revoke =
        " FROM platform.role_permissions rp USING platform.roles r,platform.permissions p WHERE rp.role_id=r.id AND rp.permission_id=p.id AND r.code='fixture_cashier_c' AND p.code='travel.ticketing.collect_company_items'";
      sql('DELETE' + revoke);
      noDetails(await cashier(source));
      expectCode(
        await cashier(document(second.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_ALLOCATION_INELIGIBLE',
      );
      sql(
        "INSERT INTO platform.role_permissions SELECT r.id,p.id FROM platform.roles r,platform.permissions p WHERE r.code='fixture_cashier_c' AND p.code='travel.ticketing.collect_company_items'",
      );
      await signed(cashier, second.id, async (request) => {
        const counts = accountingCounts();
        sql('DELETE' + revoke);
        try {
          expectCode(
            await checker(document(second.id) + '/post', 'POST', request),
            422,
            'TICKET_ALLOCATION_INELIGIBLE',
          );
          expect(accountingCounts()).toBe(counts);
        } finally {
          sql(
            "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r,platform.permissions p WHERE r.code='fixture_cashier_c' AND p.code='travel.ticketing.collect_company_items'",
          );
        }
        const scope = " WHERE company_id='" + fixture.company + "' AND account_id='" + bank + "'";
        const originalDate = sql(
          'SELECT effective_from FROM config.ticketing_cash_accounts' + scope,
        );
        sql(
          "UPDATE config.ticketing_cash_accounts SET effective_from='" + date('22') + "'" + scope,
        );
        try {
          expectCode(
            await checker(document(second.id) + '/post', 'POST', request),
            422,
            'TICKET_RECEIVING_ACCOUNT_INELIGIBLE',
          );
          expect(accountingCounts()).toBe(counts);
        } finally {
          sql(
            "UPDATE config.ticketing_cash_accounts SET effective_from='" +
              originalDate +
              "'" +
              scope,
          );
        }
      });
      await stage('21', ['400', '300', '500', '1000', '1200']);
      const later = ok(
        await entries(cashier, receipt([{ itemId: created.id, amount: '500' }], '500', date('22'))),
        201,
      ) as Result;
      await signed(cashier, later.id);
      await stage('22', ['400', '800', '0', '1000', '1200']);
      const equity = sql(
        "SELECT id FROM accounting.accounts WHERE company_id='" +
          fixture.company +
          "' AND code='3111'",
      );
      const transferId = await manualJournal(equity)(date('23'), bank, cash, '200');
      const workflow = 'accounting/journal-workflows/' + transferId;
      const context = await other(workflow + '/approval-context');
      expectCode(context, 404, 'JOURNAL_WORKFLOW_NOT_FOUND');
      expect(context.data).not.toHaveProperty('review');
      const deniedReconciliation = await other(workflow + '/reconcile', 'POST', op());
      expectCode(deniedReconciliation, 404, 'JOURNAL_WORKFLOW_NOT_FOUND');
      expect(deniedReconciliation.data).not.toHaveProperty('journalId');
      await stage('23', ['200', '1000', '0', '1000', '1200']);
      const ap = ok(
        await accounts(prefix + '/supplier-items/' + supplier),
      ) as SupplierPayableItem[];
      const item = ap.find((x) => x.documentId === created.id);
      if (!item) throw Error('Assigned supplier item missing');
      for (const [d, amount, remaining] of [
        ['24', '400', '600'],
        ['25', '600', '0'],
      ] as const) {
        const payment = ok(
          await entries(accounts, supplierPayment([{ itemId: item.id, amount }], amount, date(d))),
          201,
        ) as Result;
        await signed(accounts, payment.id);
        noDetails(await peer(document(payment.id)));
        await stage(d, ['200', remaining, '0', remaining, d === '24' ? '800' : '200']);
      }
      const identities = sql(
        "SELECT string_agg(d.kind||'='||u.display_name,',' ORDER BY d.id) FROM travel.ticket_documents d JOIN platform.users u ON u.id=d.prepared_by WHERE d.company_id='" +
          fixture.company +
          "' AND d.status='posted'",
      );
      expect(identities).toContain('sale=Demo operator-a');
      expect(identities).toContain('receipt=Demo cashier-c');
      expect(identities).toContain('supplier_payment=Demo accounts-d');
      const evidence = sql(
        "SELECT jsonb_agg(jsonb_build_object('source',d.id,'preparer',d.prepared_by,'checker',d.approved_by,'executor',d.executor_id,'journal',j.id,'approval',j.authorization_id,'financialAudit',(SELECT e.id FROM audit.financial_posting_events e WHERE e.journal_id=j.id LIMIT 1),'outbox',(SELECT e.id FROM integration.outbox_events e WHERE e.journal_id=j.id LIMIT 1))) FROM travel.ticket_documents d JOIN accounting.journal_entries j ON j.id=d.journal_id WHERE d.company_id='" +
          fixture.company +
          "'",
      );
      const rows = JSON.parse(evidence) as Record<string, string>[];
      expect(rows).toHaveLength(5);
      for (const row of rows) expect(Object.values(row).every(Boolean)).toBe(true);
      const amounts = sql(
        "SELECT concat_ws('|',(SELECT sum(amount) FROM finance.ticket_receipt_allocations WHERE item_id='" +
          created.id +
          "'),(SELECT sum(amount) FROM finance.ticket_supplier_allocations WHERE item_id='" +
          item.id +
          "'))",
      );
      expect(amounts).toBe('1200.0000|1000.0000');
      const separate = ok(
        await operator(prefix + '/documents', 'POST', {
          ...op(),
          draft: sale('0000000918202', date('26')),
          collectionPlan: {
            payer: 'Synthetic later payer',
            payments: receipt([], '50', date('26')).payments,
          },
        }),
        201,
      ) as Result;
      await signed(operator, separate.id);
      const partial = ok(
        await entries(cashier, receipt([{ itemId: separate.id, amount: '10' }], '10', date('26'))),
        201,
      ) as Result;
      await signed(cashier, partial.id);
      const reviewedConversion = {
        ...op(),
        draft: receipt([{ itemId: separate.id, amount: '50' }], '50', date('26')),
        planSource: { saleId: separate.id, revision: 1, expectedOutstanding: '100' },
      };
      expectCode(
        await cashier(prefix + '/documents', 'POST', reviewedConversion),
        409,
        'TICKET_PLAN_STALE',
      );
      const updated = {
        ...reviewedConversion,
        ...op(),
        planSource: { ...reviewedConversion.planSource, expectedOutstanding: '90' },
      };
      const recoveredDraft = ok(
        await cashier(prefix + '/documents', 'POST', updated),
        201,
      ) as Result;
      expect(ok(await cashier(prefix + '/documents', 'POST', updated), 201)).toMatchObject({
        id: recoveredDraft.id,
        replayed: true,
      });
      sql('DELETE' + revoke);
      try {
        noDetails(await cashier(prefix + '/operations/' + updated.operationId));
      } finally {
        sql(
          "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r,platform.permissions p WHERE r.code='fixture_cashier_c' AND p.code='travel.ticketing.collect_company_items'",
        );
      }
      const foreignSale = await post(
        sale('0000000918203', date('27'), customer, supplier, '12', '8'),
      );
      const payable = (
        ok(await maker(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[]
      ).find((x) => x.documentId === foreignSale.id);
      if (!payable) throw Error('Missing second supplier item');
      const originalPayment = await post(
        supplierPayment([{ itemId: payable.id, amount: '4' }], '4', date('27')),
      );
      const allocation = await allocationFor(originalPayment.id);
      const adjustment = ok(
        await entries(
          accounts,
          correction(
            originalPayment.id,
            [{ allocationId: allocation.id, amount: '2' }],
            date('28'),
          ),
        ),
        201,
      ) as Result;
      await signed(accounts, adjustment.id);
      noDetails(await peer(document(adjustment.id)));
      process.stdout.write(
        'HANDOFF_WITNESS ' +
          JSON.stringify({
            snapshots,
            identities,
            amounts,
            rows,
            cancelled: first.id,
            replacement: second.id,
          }) +
          '\n',
      );
    },
    120000,
  );

  it.runIf(process.env.ERP_TEST_OPERATIONS_CAPACITY === '1')(
    'measures local mixed traffic and independently reconciles posted outcomes',
    async () => {
      if (
        !child ||
        process.env.ERP_TEST_HANDOFF !== '1' ||
        process.env.ERP_TEST_BSP_EVIDENCE !== '1'
      )
        throw Error('Capacity verification requires the handoff and private evidence fixtures.');
      const [operator, peer, cashier, accounts, supervisor, outside, admin] = await Promise.all(
        [
          'operator-a',
          'operator-b',
          'cashier-c',
          'accounts-d',
          'supervisor',
          'outside',
          'developer',
        ].map((name) => session(name)),
      );
      if (!operator || !peer || !cashier || !accounts || !supervisor || !outside || !admin)
        throw Error('Missing staff roles');
      const from = date('01'),
        to = date('31');
      const range = '?from=' + from + '&to=' + to;
      const period = range + '&asOf=' + to;
      const read = (
        name: string,
        actor: Request,
        route: string,
        method = 'GET',
        body?: object,
        company = fixture.company,
      ) => ({ name, run: async () => ok(await actor(route, method, body, company)) });
      const fixtureActor = sql(
        "SELECT prepared_by FROM travel.ticket_documents WHERE prepared_subject IS NOT NULL AND id IN (SELECT document_id FROM finance.ticket_open_items) AND prepared_by IN (SELECT id FROM platform.users WHERE display_name='Demo preparer') LIMIT 1",
      );
      if (!fixtureActor) throw Error('This capacity case follows the real staff handoff.');
      const subject = sql(
        "SELECT prepared_subject FROM travel.ticket_documents WHERE prepared_by='" +
          fixtureActor +
          "' LIMIT 1",
      );
      const accepted = async (
        staff: Request,
        reviewer: Request,
        draft:
          TicketSaleDraft | TicketReceiptDraft | SupplierPaymentDraft | SupplierCorrectionDraft,
      ) => {
        const { id } = ok(
          await staff(prefix + '/documents', 'POST', { ...op(), draft }),
          201,
        ) as Result;
        const base = document(id);
        ok(await staff(base + '/submit', 'POST', { ...op(), expectedVersion: 1 }));
        ok(await reviewer(base + '/check', 'POST', { ...op(), expectedVersion: 2 }));
        const review = ok(await reviewer(base)) as TicketDetail;
        ok(
          await reviewer(base + '/approve', 'POST', {
            ...op(),
            expectedVersion: 2,
            digest: review.document.reviewDigest,
            executor: 'approver',
          }),
        );
        const request = { ...op(), expectedVersion: 3 };
        return {
          id,
          run: async () => {
            let response: ResponseBody | undefined;
            try {
              response = await reviewer(base + '/post', 'POST', request);
            } finally {
              const outcome = await reviewer(prefix + '/operations/' + request.operationId);
              process.stdout.write(
                'DEBUG09_OUTCOME ' +
                  JSON.stringify({
                    id,
                    kind: draft.kind,
                    operationId: request.operationId,
                    response: response?.status ?? 0,
                    reconciliation: outcome.status,
                    outcome: outcome.data,
                  }) +
                  '\n',
              );
              expect(ok(outcome)).toMatchObject({ outcome: 'committed', id });
            }
            return ok(response) as Result;
          },
        };
      };
      const saleFor = (index: number) =>
        sale(String(1000000890000 + index), date('29'), customer, supplier, '50', '25');
      const prepareWork = async (index: number) => {
        const preparer = index % 2 === 0 ? operator : peer,
          reviewer = index % 2 === 0 ? checker : other;
        let draft:
          TicketSaleDraft | TicketReceiptDraft | SupplierPaymentDraft | SupplierCorrectionDraft =
          saleFor(index);
        let staff = preparer;
        if (index % 4 !== 1) {
          const source = await accepted(preparer, reviewer, draft);
          await source.run();
          if (index % 4 === 2) {
            draft = receipt([{ itemId: source.id, amount: '12' }], '12', date('30'));
            staff = cashier;
          } else {
            const payable = (
              ok(await accounts(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[]
            ).find((x) => x.documentId === source.id);
            if (!payable) throw Error('Independent payable source missing');
            draft = supplierPayment([{ itemId: payable.id, amount: '10' }], '10', date('30'));
            staff = accounts;
            if (index % 4 === 0) {
              const paid = await accepted(accounts, reviewer, draft);
              await paid.run();
              const paymentDetail = ok(await accounts(document(paid.id))) as TicketDetail;
              const allocation = paymentDetail.correctable?.[0];
              if (!allocation)
                throw Error('Authorized accounts user could not see the new source allocation');
              draft = correction(
                paid.id,
                [{ allocationId: allocation.id, amount: '4' }],
                date('31'),
              );
            }
          }
        }
        const ready = index % 2 === 0 ? await accepted(staff, reviewer, draft) : null;
        return {
          name: draft.kind,
          run: async () => (ready ?? (await accepted(staff, reviewer, draft))).run(),
        };
      };
      const reportingReader = await session('reader');
      const inSecond =
        (actor: Request): Request =>
        (route, method, payload) =>
          actor(route, method, payload, fixture.second);
      const secondaryLookups = ok(await inSecond(outside)(prefix + '/lookups')) as TicketLookups;
      const secondAgent = secondaryLookups.customers.find((p) => p.kind === 'agent'),
        secondSupplier = secondaryLookups.suppliers[0],
        secondBranch = secondaryLookups.branches?.[0]?.id;
      if (
        !secondAgent ||
        !secondSupplier ||
        !secondBranch ||
        secondBranch === issuingBranch ||
        secondaryLookups.currency !== 'SGD'
      )
        throw Error('Missing independent second-company settings');
      const secondarySource = async (index: number) => {
        const draft = sale(
          String(1000000990000 + index),
          date('29'),
          secondAgent.id,
          secondSupplier.id,
          '12',
          '9',
        );
        draft.currency = secondaryLookups.currency;
        draft.branchId = secondBranch;
        const job = await accepted(inSecond(outside), inSecond(checker), draft);
        return { name: 'second company sale', run: job.run };
      };
      const rows = [
        read('dashboard', reportingReader, prefix + '/reports/dashboard' + period),
        read('receivables', maker, prefix + '/reports/receivables' + period),
        read('payables', maker, prefix + '/reports/payables' + period),
        read('customer statement', maker, prefix + '/statements/' + customer + period),
        read('supplier statement', maker, prefix + '/statements/' + supplier + period),
        read('cash book', maker, 'accounting/ledger/management' + range + '&view=cash-book'),
        read('account ledger', maker, 'accounting/ledger/account' + range + '&accountId=' + bank),
        read('trial balance', maker, 'accounting/ledger/trial-balance' + range),
        read('filtered receipt register', supervisor, prefix + '/sales-register', 'POST', {
          from,
          to,
          status: 'posted',
        }),
        read(
          'second company register',
          outside,
          prefix + '/sales-register',
          'POST',
          { from, to },
          fixture.second,
        ),
      ];
      await runCapacity({
        container: fixture.container,
        child,
        sql,
        reads: rows,
        prepares: prepareWork,
        secondCompanyPost: secondarySource,
        populate: async () => {
          const equity = sql(
            "SELECT id FROM accounting.accounts WHERE company_id='" +
              fixture.company +
              "' AND code='3111'",
          );
          await manualJournal(equity)(
            String(parseInt(year, 10) - 1) + '-12-20',
            bank,
            equity,
            '300',
          );
          for (let i = 0; i < 20; i++) {
            const draft = saleFor(100 + i);
            const entry = await accepted(i % 2 ? peer : operator, checker, draft);
            await entry.run();
            if (i % 5 === 0) {
              const recv = await accepted(
                cashier,
                checker,
                receipt([{ itemId: entry.id, amount: '10' }], '10', date('30')),
              );
              await recv.run();
              const p = (
                ok(await accounts(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[]
              ).find((x) => x.documentId === entry.id);
              if (!p) throw Error('Missing historical payable');
              await (
                await accepted(
                  accounts,
                  checker,
                  supplierPayment([{ itemId: p.id, amount: '5' }], '5', date('30')),
                )
              ).run();
            }
            if (i === 0) {
              const req = createRequire(resolve('package.json'));
              const bsp = req('./tests/browser/debug09-capacity-bsp.mjs') as {
                populateCapacityBsp: (
                  fixture: Fixture,
                  admin: Request,
                  maker: Request,
                  id: string,
                  ticket: string,
                  from: string,
                  to: string,
                ) => Promise<void>;
              };
              const beforeBsp = accountingCounts();
              const ticket = draft.lines[0]?.ticketNumber;
              if (!ticket) throw Error('Missing BSP source ticket');
              await bsp.populateCapacityBsp(fixture, admin, maker, entry.id, ticket, from, to);
              expect(accountingCounts()).toBe(beforeBsp);
            }
          }
        },
        explain: () => {
          capturePlans(
            sql,
            fixture.tenant,
            fixture.company,
            fixtureActor,
            subject,
            customer,
            supplier,
            from,
            to,
          );
        },
      });
      for (const company of [fixture.company, fixture.second]) {
        const financial = sql(`WITH balances AS (
        SELECT coalesce(sum(base_debit-base_credit) FILTER (WHERE a.code IN ('1011','1111')),0) cash,
               coalesce(sum(base_debit-base_credit) FILTER (WHERE a.code IN ('1211','1212')),0) ar,
               coalesce(sum(base_credit-base_debit) FILTER (WHERE a.code='2111'),0) ap
        FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id
        JOIN accounting.accounts a ON a.id=l.account_id
        WHERE j.company_id='${company}' AND j.accounting_date<='${to}')
        SELECT json_build_object('cashBankBalance',cash::numeric(20,4)::text,'customerReceivables',ar::numeric(20,4)::text,
          'outstandingPayables',ap::numeric(20,4)::text,'totalBalance',(cash+ar)::numeric(20,4)::text,'netAfterPayables',(cash+ar-ap)::numeric(20,4)::text) FROM balances`);
        const expected = JSON.parse(financial) as Record<string, string>;
        const result = ok(
          await maker(prefix + '/reports/dashboard' + period, 'GET', undefined, company),
        ) as TicketDashboard;
        expect(result).toMatchObject(expected);
        process.stdout.write(
          'DEBUG09_END_BALANCES ' +
            JSON.stringify({
              company,
              asOf: to,
              raw: expected,
              coverage: result.debtCoverage,
              version: result.version,
            }) +
            '\n',
        );
      }
    },
    600000,
  );

  it('records cheque receipts, deposits and payments once without implicit journals', async () => {
    const route = 'finance/cheques';
    const before = accountingCounts();
    const entryDate = companyToday();
    const financialYearId = sql(
      `SELECT id FROM accounting.financial_years
        WHERE company_id = '${fixture.company}' AND '${entryDate}' BETWEEN start_date AND end_date`,
    );
    const common = { entryDate, financialYearId, note: 'Synthetic cheque register' };
    const instrument = { ...common, chequeDate: entryDate, cashCheque: false, amount: '9.60' };
    const save = async (input: object) => {
      const saved = ok(await maker(route, 'POST', input), 201) as Result;
      expect(saved).toMatchObject({ currency: fixtureCurrency, amount: '9.6000' });
      expect(ok(await maker(route, 'POST', input), 201)).toEqual(saved);
      return saved.id;
    };
    const chequeNumber = 'RECEIPT-PARITY';
    const filter = { kind: 'receive', search: chequeNumber, eligible: true };
    const eligible = async () => ok(await maker(route + '/search', 'POST', filter));
    const receivedChequeId = await save({
      ...instrument,
      ...op(),
      kind: 'receive',
      chequeNumber,
      bankName: 'Synthetic bank',
      creditAccountId: cash,
    });
    expect(await eligible()).toMatchObject({ items: [{ id: receivedChequeId }] });
    const deposit = { ...common, ...op(), kind: 'deposit', receivedChequeId, debitAccountId: bank };
    await save(deposit);
    expect(await eligible()).toMatchObject({ items: [] });
    expectCode(
      await maker(route, 'POST', { ...deposit, ...op() }),
      409,
      'CHEQUE_ALREADY_DEPOSITED',
    );
    const payment = {
      ...instrument,
      ...op(),
      kind: 'payment',
      chequeNumber: 'PAYMENT-PARITY',
      voucherReference: 'TEST-REF',
      creditAccountId: bank,
      debitAccountId: cash,
    };
    const id = await save(payment);
    expectCode(await maker(route, 'POST', { ...payment, ...op() }), 409, 'CHEQUE_DUPLICATE');
    expect(
      ok(await maker(route + '/search', 'POST', { kind: 'payment', search: payment.chequeNumber })),
    ).toMatchObject({ items: [{ id, voucherReference: payment.voucherReference }] });
    expect(accountingCounts()).toBe(before);
  });

  it.runIf(process.env.ERP_TEST_HANDOFF_SOURCES === '1')(
    'hands off eligible cheque, refund and manual import sources to a scoped second clerk',
    async () => {
      const clerk = await session('accounts-d');
      // The fixture's role belongs to this employee in the isolated company only.
      const grant = (codes: string[]) => {
        for (const code of codes) {
          if (!/^[a-z_.]+$/.test(code)) throw Error('Invalid fixture permission code');
          sql(
            "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r,platform.permissions p WHERE r.code='fixture_accounts_d' AND p.code='" +
              code +
              "' ON CONFLICT DO NOTHING",
          );
        }
      };
      grant(['accounting.ledger.read', 'accounting.journal.create', 'travel.ticketing.draft']);
      const account = (code: string) =>
        sql(
          "SELECT id FROM accounting.accounts WHERE company_id='" +
            fixture.company +
            "' AND code='" +
            code +
            "'",
        );
      const day = date('24');
      const financialYearId = sql(
        "SELECT id FROM accounting.financial_years WHERE company_id='" +
          fixture.company +
          "' AND '" +
          day +
          "' BETWEEN start_date AND end_date",
      );
      const route = 'finance/cheques';
      const received = ok(
        await maker(route, 'POST', {
          ...op(),
          kind: 'receive',
          entryDate: day,
          financialYearId,
          chequeNumber: 'STAFF-HANDOFF',
          chequeDate: day,
          bankName: 'Synthetic handoff bank',
          cashCheque: false,
          creditAccountId: account('1211'),
          amount: '9.60',
          note: '',
        }),
        201,
      ) as Result;
      const filter = { kind: 'receive', search: 'STAFF-HANDOFF' };
      expect(
        ok(await clerk(route + '/search', 'POST', { ...filter, eligible: true })),
      ).toMatchObject({ items: [] });
      const deposit = {
        ...op(),
        kind: 'deposit',
        entryDate: day,
        financialYearId,
        receivedChequeId: received.id,
        debitAccountId: bank,
        note: '',
      };
      expectCode(await clerk(route, 'POST', deposit), 404, 'CHEQUE_SOURCE');
      grant(['finance.cheque.deposit_company']);
      expect(ok(await clerk(route + '/search', 'POST', filter))).toMatchObject({ items: [] });
      expect(
        ok(await clerk(route + '/search', 'POST', { ...filter, eligible: true })),
      ).toMatchObject({ items: [{ id: received.id }] });
      const deposited = ok(await clerk(route, 'POST', deposit), 201) as Result;
      expect(ok(await clerk(route, 'POST', deposit), 201)).toMatchObject({
        id: deposited.id,
        receivedChequeId: received.id,
      });
      expect(
        ok(await clerk(route + '/search', 'POST', { ...filter, eligible: true })),
      ).toMatchObject({ items: [] });

      const manual = sale('0090000019001', day);
      manual.pnr = 'MANUAL';
      for (const line of manual.lines) line.issuer = '009';
      const sold = await post(manual);
      const refund = prefix + '/refunds';
      const refundSource = refund + '/sources/' + sold.id;
      const refundCommand = {
        ...op(),
        draft: {
          saleId: sold.id,
          entryDate: day,
          tickets: [1],
          action: 'not_applied',
          supplier: { date: day },
          customer: { date: day },
        },
      };
      expectCode(await clerk(refundSource), 404, 'TICKET_NOT_FOUND');
      expectCode(await clerk(refund, 'POST', refundCommand), 404, 'TICKET_NOT_FOUND');
      grant(['travel.ticketing.refund_company_sources']);
      expect(ok(await clerk(refundSource))).toMatchObject({ id: sold.id, pnr: 'MANUAL' });
      const saved = ok(await clerk(refund, 'POST', refundCommand), 201) as Result;
      expect(ok(await clerk(refund + '/' + saved.id))).toMatchObject({
        status: 'draft',
        draft: { saleId: sold.id },
      });
      expectCode(await maker(refund + '/' + saved.id), 404, 'TICKET_NOT_FOUND');
      const sabre = prefix + '/sabre';
      const index = ok(await clerk(sabre + '/search', 'POST', {})) as SabreIndex;
      const connection = index.capabilities.connection;
      if (!connection) throw Error('Missing synthetic import connection');
      const observation = ok(
        await clerk(sabre + '/retrieve', 'POST', {
          connectionId: connection.id,
          pcc: connection.pcc,
          kind: 'booking',
          reference: 'MANUAL',
        }),
      ) as Result;
      const review = sabre + '/' + observation.id;
      expect(ok(await clerk(review))).toMatchObject({ candidates: [] });
      expectCode(
        await clerk(review + '/link', 'POST', { documentId: sold.id }),
        404,
        'TICKET_NOT_FOUND',
      );
      grant(['travel.ticketing.link_company_sales']);
      expect(ok(await clerk(review))).toMatchObject({ candidates: [{ id: sold.id, exact: true }] });
      expect(ok(await clerk(review + '/link', 'POST', { documentId: sold.id }))).toMatchObject({
        id: sold.id,
      });
      expectCode(await maker(review), 404, 'TICKET_NOT_FOUND');
      expectCode(await clerk(document(sold.id)), 404, 'TICKET_NOT_FOUND');
    },
  );

  it.skipIf(process.env.ERP_TEST_CONFIRMED_TICKET_SALE !== '1')(
    'posts confirmed receipts with company policy, exact replay and atomic journals',
    async () => {
      const ordinary = await session('preparer', false);
      const sources = ok(await ordinary(prefix + '/masters?kind=source')) as { id: string }[];
      const configured = sources[0];
      if (!configured || !issuingBranch)
        throw Error('Missing confirmed-sale fixture configuration');
      const day = companyToday();
      const {
        supplierId: _supplier,
        settlementReference: _reference,
        ...draft
      } = sale('0000987600101', day);
      const path = prefix + '/documents';
      const period = '?from=' + day + '&to=' + day + '&asOf=' + day;
      const readBoard = async () =>
        ok(await ordinary(prefix + '/reports/dashboard' + period)) as TicketDashboard;
      const readCash = async (view: 'cash-book' | 'receipts-and-payments') =>
        ok(
          await ordinary(
            'accounting/ledger/management?view=' + view + '&from=' + day + '&to=' + day,
          ),
        ) as LedgerManagementReport;
      const cashViews = ['cash-book', 'receipts-and-payments'] as const;
      const collection = receipt([], '40', day);
      const input = {
        ...op(),
        recordReceipt: true,
        draft: { ...draft, sourceId: configured.id },
      };
      const paid = { ...input, ...op(), collectionPlan: { payments: collection.payments } };
      const before = await readBoard();
      const expectedBefore = accountingCounts();

      expectCode(
        await ordinary(path, 'POST', { ...paid, draft: { ...draft, sourceId: randomUUID() } }),
        422,
        'TICKET_DIRECT_SOURCE_NOT_CONFIGURED',
      );
      expectCode(await other(path, 'POST', paid), 403, 'TICKET_DIRECT_ROLE_NOT_ENABLED');
      // The approved direct-sale policy alone permits an unpaid sale, never a partial submit.
      expectCode(await ordinary(path, 'POST', paid), 422, 'TICKET_COLLECTION_NOT_ENABLED');
      expect(ok(await ordinary(prefix + '/operations/' + paid.operationId))).toEqual({
        outcome: 'absent',
      });
      expect(accountingCounts()).toBe(expectedBefore);

      sql(
        "CREATE FUNCTION travel.fixture_reject_direct_commit() RETURNS trigger LANGUAGE plpgsql AS $fault$ BEGIN RAISE EXCEPTION 'fixture rejects direct commit'; END $fault$; CREATE TRIGGER fixture_reject_direct_commit BEFORE UPDATE ON travel.ticket_documents FOR EACH ROW WHEN (NEW.direct_posting AND NEW.status='posted') EXECUTE FUNCTION travel.fixture_reject_direct_commit();",
      );
      try {
        expect((await ordinary(path, 'POST', input)).status).toBe(500);
        expect(accountingCounts()).toBe(expectedBefore);
        expect(ok(await ordinary(prefix + '/operations/' + input.operationId))).toEqual({
          outcome: 'absent',
        });
      } finally {
        sql(
          'DROP TRIGGER fixture_reject_direct_commit ON travel.ticket_documents; DROP FUNCTION travel.fixture_reject_direct_commit();',
        );
      }

      const [first, second] = await Promise.all([
        ordinary(path, 'POST', input),
        ordinary(path, 'POST', input),
      ]);
      const posted = ok(first, 201) as Result & { documentNumber: string };
      expect(ok(second, 201)).toMatchObject({
        id: posted.id,
        journalId: posted.journalId,
        documentNumber: posted.documentNumber,
      });
      expect(posted.documentNumber).toMatch(/^TR-\d{4}-\d{6}$/);
      expect(posted.journalId).toMatch(/^[0-9a-f-]{36}$/);
      if (!posted.journalId) throw Error('Confirmed sale is missing its journal link');
      expect(ok(await ordinary(prefix + '/operations/' + input.operationId))).toMatchObject({
        outcome: 'committed',
        id: posted.id,
        journalId: posted.journalId,
      });
      expect((ok(await ordinary(document(posted.id))) as TicketDetail).document).toMatchObject({
        status: 'posted',
        documentNumber: posted.documentNumber,
        journalId: posted.journalId,
        approvedBy: null,
      });

      expect(
        ok(
          await ordinary(prefix + '/sales-register', 'POST', {
            receiptNumber: posted.documentNumber,
          }),
        ),
      ).toMatchObject({
        items: [{ id: posted.id, status: 'posted', collected: '0.0000', outstanding: '100.0000' }],
      });
      const receiptFilter = { receiptNumber: posted.documentNumber };
      const snapshotPage = ok(
        await ordinary(prefix + '/sales-register', 'POST', receiptFilter),
      ) as TicketSaleRegister;
      const listPage = ok(
        await ordinary(prefix + '/sales-register', 'POST', {
          ...receiptFilter,
          includeSnapshot: false,
        }),
      ) as TicketSaleRegister;
      expect(snapshotPage.snapshot).toMatch(/^[0-9a-f]{32}$/);
      expect(listPage).not.toHaveProperty('snapshot');
      expect({ ...listPage, snapshot: snapshotPage.snapshot }).toEqual(snapshotPage);
      const counts = accountingCounts();
      expectCode(
        await ordinary(path, 'POST', { ...input, ...op() }),
        409,
        'TICKET_DUPLICATE_OCCURRENCE',
      );
      expect(accountingCounts()).toBe(counts);

      const customerStatement = ok(
        await ordinary(prefix + '/statements/' + customer + period),
      ) as TicketStatement;
      const supplierStatement = ok(
        await ordinary(prefix + '/statements/' + supplier + period),
      ) as TicketStatement;
      expect(customerStatement.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            documentId: posted.id,
            debit: '100.0000',
            remaining: '100.0000',
          }),
        ]),
      );
      expect(supplierStatement.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            documentId: posted.id,
            credit: '80.0000',
            remaining: '80.0000',
          }),
        ]),
      );
      const board = await readBoard();
      expect(customerStatement.sideCoverage).toEqual(board.debtCoverage.receivable);
      expect(supplierStatement.sideCoverage).toEqual(board.debtCoverage.payable);
      expect(board.sales).toEqual({
        count: before.sales.count + 1,
        amount: addFinancialDecimals(before.sales.amount, '100').toFixed(4),
      });
      expect(compareDecimals(board.cashBankBalance ?? '0', before.cashBankBalance ?? '0')).toBe(0);
      expect(board.collections).toEqual(before.collections);
      expect(board.customerReceivables).toBe(
        addFinancialDecimals(before.customerReceivables, '100').toFixed(4),
      );
      expect(board.outstandingPayables).toBe(
        addFinancialDecimals(before.outstandingPayables, '80').toFixed(4),
      );
      expect(board.reconciliation).toMatchObject({
        arDifference: '0.0000',
        apDifference: '0.0000',
      });

      const cashBeforeVoucher = await Promise.all(cashViews.map(readCash));
      for (const report of cashBeforeVoucher)
        expect(report.items).not.toContainEqual(
          expect.objectContaining({ journalId: posted.journalId }),
        );
      const voucher = await post({
        ...collection,
        allocations: [{ itemId: posted.id, amount: '40' }],
      });
      const collected = await readBoard();
      expect(collected.sales).toEqual(board.sales);
      expect(collected.collections.count).toBe(board.collections.count + 1);
      expect(collected.collections.amount).toBe(
        addFinancialDecimals(board.collections.amount, '40').toFixed(4),
      );
      expect(collected.cashBankBalance).toBe(
        addFinancialDecimals(board.cashBankBalance ?? '0', '40').toFixed(4),
      );
      expect(collected.customerReceivables).toBe(
        addFinancialDecimals(board.customerReceivables, '-40').toFixed(4),
      );
      expect(collected.outstandingPayables).toBe(board.outstandingPayables);
      expect(collected.netAfterPayables).toBe(board.netAfterPayables);
      expect(collected.reconciliation).toEqual({
        ...board.reconciliation,
        arGl: collected.customerReceivables,
      });
      expect(
        ok(
          await ordinary(prefix + '/sales-register', 'POST', {
            receiptNumber: posted.documentNumber,
          }),
        ),
      ).toMatchObject({
        items: [{ id: posted.id, status: 'posted', collected: '40.0000', outstanding: '60.0000' }],
      });
      const updatedPage = ok(
        await ordinary(prefix + '/sales-register', 'POST', receiptFilter),
      ) as TicketSaleRegister;
      expect(updatedPage.snapshot).toMatch(/^[0-9a-f]{32}$/);
      expect(updatedPage.snapshot).not.toBe(snapshotPage.snapshot);
      const cashAfterVoucher = await Promise.all(cashViews.map(readCash));
      cashAfterVoucher.forEach((report, index) => {
        expect(report.items).toContainEqual(
          expect.objectContaining({ journalId: voucher.journalId }),
        );
        const beforeVoucher = cashBeforeVoucher[index];
        if (!beforeVoucher) throw Error('Missing cash report before voucher posting');
        expect(report.totals.received).toBe(
          addFinancialDecimals(beforeVoucher.totals.received, '40').toFixed(4),
        );
      });

      const { customerId: _existingCustomer, ...walkIn } = input.draft;
      const walkInResult = ok(
        await ordinary(path, 'POST', {
          ...op(),
          recordReceipt: true,
          createWalkInCustomer: true,
          draft: {
            ...walkIn,
            lines: walkIn.lines.map((line) => ({ ...line, ticketNumber: '0000987600103' })),
          },
        }),
        201,
      ) as Result;
      expect(walkInResult.journalId).toMatch(/^[0-9a-f-]{36}$/);
      expect((ok(await ordinary(document(walkInResult.id))) as TicketDetail).document.status).toBe(
        'posted',
      );

      const legacy = ok(
        await maker(path, 'POST', { ...op(), draft: sale('0000987600102') }),
        201,
      ) as Result;
      expect((ok(await maker(document(legacy.id))) as TicketDetail).document.status).toBe('draft');

      const authority = sql(
        "SELECT jsonb_build_array(a.approved_by_id IS NULL,a.ticket_sale_policy_id IS NOT NULL,(SELECT sum(base_debit)=sum(base_credit) FROM accounting.journal_lines l WHERE l.journal_id=j.id)) FROM accounting.journal_entries j JOIN accounting.posting_authorizations a ON a.id=j.authorization_id WHERE j.id='" +
          posted.journalId +
          "'",
      );
      expect(JSON.parse(authority)).toEqual([true, true, true]);
    },
  );

  it.skipIf(process.env.ERP_TEST_CONFIRMED_TICKET_COLLECTION !== '1')(
    'posts cash, bank and split collections on Submit without a second voucher action',
    async () => {
      const ordinary = await session('preparer', false);
      const [source] = ok(await ordinary(prefix + '/masters?kind=source')) as { id: string }[];
      if (!source) throw Error('Missing configured receipt source');
      const configuration = ok(await checker('accounting/configuration')) as {
        policyVersions: { id: string; status: string }[];
      };
      const activePolicy = configuration.policyVersions.find(
        (version) => version.status === 'approved',
      );
      if (!activePolicy) throw Error('Missing approved sale policy');
      const approvalRoute = prefix + '/collection-policy/approval';
      const approval = {
        ...op(),
        policyVersionId: activePolicy.id,
        enabled: true,
        reason: 'Synthetic independent collection approval',
      };
      await expectProtectedWriteDenied('checker', approvalRoute, approval);
      const approvalResult = ok(await checker(approvalRoute, 'POST', approval), 201);
      expect(ok(await checker(approvalRoute, 'POST', approval), 201)).toEqual(approvalResult);
      expect(
        sql(
          `SELECT approved_assurance FROM config.ticket_collection_approvals
            WHERE operation_id='${approval.operationId}' AND company_id='${fixture.company}'`,
        ),
      ).toBe(passwordTransactions ? 'aal1' : 'aal2');
      const day = companyToday();
      const period = '?from=' + day + '&to=' + day + '&asOf=' + day;
      const path = prefix + '/documents';
      const payment = (method: 'cash' | 'bank', amount: string) => ({
        method,
        amount,
        accountId: method === 'cash' ? cash : bank,
        currency: fixtureCurrency,
        valueDate: day,
        ...(method === 'bank' && { reference: 'SYNTH-BANK-ADR-034' }),
      });
      const command = (number: string, payments: ReturnType<typeof payment>[]) => {
        const {
          supplierId: _supplier,
          settlementReference: _reference,
          ...draft
        } = sale(number, day, direct);
        return {
          ...op(),
          recordReceipt: true,
          draft: { ...draft, sourceId: source.id },
          ...(payments.length && { collectionPlan: { payments } }),
        };
      };

      const beforeBoard = ok(
        await ordinary(prefix + '/reports/dashboard' + period),
      ) as TicketDashboard;
      const cashBookPath = 'accounting/ledger/management?view=cash-book&from=' + day + '&to=' + day;
      const beforeCashBook = ok(await ordinary(cashBookPath)) as LedgerManagementReport;
      const split = command('0090003400001', [
        payment('cash', '20.0000'),
        payment('bank', '40.0000'),
      ]);
      const before = accountingCounts();
      const invalid = command('0090003400002', [payment('cash', '101')]);
      expectCode(await ordinary(path, 'POST', invalid), 422, 'TICKET_OVERALLOCATION');
      expectCode(
        await ordinary(
          path,
          'POST',
          command('0090003400003', [{ ...payment('bank', '40'), accountId: cash }]),
        ),
        422,
        'TICKET_RECEIVING_ACCOUNT_INELIGIBLE',
      );
      expect(accountingCounts()).toBe(before);
      sql(
        "CREATE FUNCTION travel.fixture_reject_collection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rejects collection commit'; END $$; CREATE TRIGGER fixture_reject_collection BEFORE UPDATE ON travel.ticket_documents FOR EACH ROW WHEN (NEW.kind='receipt' AND NEW.direct_posting AND NEW.status='posted') EXECUTE FUNCTION travel.fixture_reject_collection()",
      );
      try {
        expect((await ordinary(path, 'POST', split)).status).toBe(500);
        expect(accountingCounts()).toBe(before);
        expect(ok(await ordinary(prefix + '/operations/' + split.operationId))).toEqual({
          outcome: 'absent',
        });
      } finally {
        sql(
          'DROP TRIGGER fixture_reject_collection ON travel.ticket_documents; DROP FUNCTION travel.fixture_reject_collection()',
        );
      }

      const [first, replay] = await Promise.all([
        ordinary(path, 'POST', split),
        ordinary(path, 'POST', split),
      ]);
      const posted = ok(first, 201) as Result & { documentNumber: string };
      expect(ok(replay, 201)).toMatchObject({ id: posted.id, journalId: posted.journalId });
      const detail = ok(await ordinary(document(posted.id))) as TicketDetail;
      expect(detail.document).toMatchObject({ status: 'posted', outstanding: '40.0000' });
      const voucherId = detail.collectionPlan?.voucherId;
      if (!voucherId) throw Error('Posted collection not linked to its sale');
      const voucher = ok(await ordinary(document(voucherId))) as TicketDetail;
      expect(voucher.document).toMatchObject({
        kind: 'receipt',
        status: 'posted',
        amount: '60.0000',
      });
      expect(voucher.draft).toMatchObject({
        payments: split.collectionPlan?.payments,
        allocations: [{ itemId: posted.id, amount: '60.0000' }],
      });
      expect(
        ok(
          await ordinary(prefix + '/sales-register', 'POST', {
            receiptNumber: posted.documentNumber,
          }),
        ),
      ).toMatchObject({ items: [{ id: posted.id, collected: '60.0000', outstanding: '40.0000' }] });
      const reports = ok(await ordinary(prefix + '/reports/dashboard' + period)) as TicketDashboard;
      expect(reports.sales).toEqual({
        count: beforeBoard.sales.count + 1,
        amount: addFinancialDecimals(beforeBoard.sales.amount, '100').toFixed(4),
      });
      expect(reports.collections).toEqual({
        count: beforeBoard.collections.count + 1,
        amount: addFinancialDecimals(beforeBoard.collections.amount, '60').toFixed(4),
      });
      expect(reports).toMatchObject({
        cashBankBalance: addFinancialDecimals(beforeBoard.cashBankBalance ?? '0', '60').toFixed(4),
        customerReceivables: addFinancialDecimals(beforeBoard.customerReceivables, '40').toFixed(4),
        outstandingPayables: addFinancialDecimals(beforeBoard.outstandingPayables, '80').toFixed(4),
        reconciliation: { arDifference: '0.0000', apDifference: '0.0000' },
      });
      const cashBook = ok(await ordinary(cashBookPath)) as LedgerManagementReport;
      expect(cashBook.totals.received).toBe(
        addFinancialDecimals(beforeCashBook.totals.received, '60').toFixed(4),
      );
      expect(cashBook.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ journalId: voucher.document.journalId }),
        ]),
      );
      expect(
        sql(
          `SELECT count(*) FROM travel.ticket_documents WHERE plan_sale_id='${posted.id}' AND status='posted'`,
        ),
      ).toBe('1');

      for (const [number, payments, due] of [
        ['0090003400004', [payment('cash', '100')], '0.0000'],
        ['0090003400005', [payment('bank', '30')], '70.0000'],
        ['0090003400006', [], '100.0000'],
      ] as const) {
        const result = ok(
          await ordinary(path, 'POST', command(number, [...payments])),
          201,
        ) as Result;
        const receipt = ok(await ordinary(document(result.id))) as TicketDetail;
        expect(receipt.document).toMatchObject({ status: 'posted', outstanding: due });
        expect(Boolean(receipt.collectionPlan?.voucherId)).toBe(payments.length > 0);
      }

      // Revocation affects new paid submissions only. An exact replay still recovers its original pair.
      ok(
        await checker(approvalRoute, 'POST', {
          ...approval,
          ...op(),
          enabled: false,
          reason: 'Synthetic collection revocation',
        }),
        201,
      );
      try {
        const counts = accountingCounts();
        expect(ok(await ordinary(path, 'POST', split), 201)).toMatchObject({
          id: posted.id,
          journalId: posted.journalId,
        });
        const blocked = command('0090003400007', [payment('bank', '40')]);
        expectCode(await ordinary(path, 'POST', blocked), 422, 'TICKET_COLLECTION_NOT_ENABLED');
        expect(ok(await ordinary(prefix + '/operations/' + blocked.operationId))).toEqual({
          outcome: 'absent',
        });
        expect(accountingCounts()).toBe(counts);
      } finally {
        ok(await checker(approvalRoute, 'POST', { ...approval, ...op() }), 201);
      }
    },
  );

  it.skipIf(process.env.ERP_LOCAL_AUTHENTICATOR !== '1')(
    'honours workspace Off for calendar changes and independent finance posting',
    async () => {
      const owner = await session('administrator');
      const ordinary = await session('preparer', false);
      const reviewer = await session('checker', false);
      const rules = 'workspace-authenticator';
      ok(
        await owner(rules, 'PATCH', {
          mode: 'off',
          verifyDraftPeriods: false,
          version: 1,
          reason: 'Isolated policy acceptance',
        }),
      );
      try {
        const newYear = ok(
          await ordinary('accounting/financial-years', 'POST', {
            code: 'AUTH2099',
            name: 'Synthetic future calendar',
            startDate: '2099-01-01',
            endDate: '2099-12-31',
          }),
          201,
        ) as { id: string; version: number };
        const yearRoute = 'accounting/financial-years/' + newYear.id;
        const generated = ok(
          await ordinary(yearRoute + '/generate-periods', 'POST', {
            initialStatus: 'draft',
          }),
          201,
        ) as { items: { id: string; version: number }[] };
        const period = generated.items[0];
        if (!period) throw Error('Expected a generated period');
        const openYear = ok(
          await ordinary(yearRoute + '/status', 'PATCH', {
            status: 'open',
            version: newYear.version,
            reason: 'Synthetic local fiscal setup',
          }),
        );
        expect(openYear).toMatchObject({ status: 'open' });
        expect(
          ok(
            await ordinary('accounting/periods/' + period.id + '/status', 'PATCH', {
              status: 'open',
              version: period.version,
              reason: 'Independent synthetic period acceptance',
            }),
          ),
        ).toMatchObject({ status: 'open' });

        const proposed = ok(
          await ordinary(prefix + '/documents', 'POST', {
            ...op(),
            draft: sale('0000990000331'),
          }),
          201,
        ) as Result;
        const salePath = document(proposed.id);
        ok(await ordinary(salePath + '/submit', 'POST', { ...op(), expectedVersion: 1 }));
        ok(await reviewer(salePath + '/check', 'POST', { ...op(), expectedVersion: 2 }));
        const reviewed = ok(await reviewer(salePath)) as TicketDetail;
        const application = {
          ...op(),
          expectedVersion: 2,
          digest: reviewed.document.reviewDigest,
          executor: 'preparer',
        };
        expectCode(
          await ordinary(salePath + '/approve', 'POST', application),
          403,
          'JOURNAL_SELF_APPROVAL',
        );
        ok(await reviewer(salePath + '/approve', 'POST', application));
        const posted = ok(
          await ordinary(salePath + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        ) as Result;
        expect(posted.journalId).toMatch(/^[a-f0-9-]{36}$/);

        const config = 'accounting/configuration';
        const previous = ok(await ordinary(config)) as {
          policyVersions: { status: string; policyPayload: object }[];
        };
        const approved = previous.policyVersions.find((policy) => policy.status === 'approved');
        if (!approved) throw Error('Expected the synthetic initial approved policy');
        ok(
          await ordinary(config, 'PATCH', {
            policyPayload: approved.policyPayload,
            reason: 'Exercise independent local sign-off',
          }),
        );
        const submitted = ok(
          await ordinary(config + '/submit', 'POST', {
            effectiveFrom: date('11'),
            changeReason: 'Exercise independent local sign-off',
          }),
        ) as { policyVersions: { id: string; status: string }[] };
        const pending = submitted.policyVersions.find(
          (policy) => policy.status === 'pending_approval',
        );
        if (!pending) throw Error('Expected a pending policy');
        const decision = {
          policyVersionId: pending.id,
          professionalApprovalStatus: 'approved',
          professionalApprovalRef: 'DISPOSABLE-ADR-033',
          reason: 'Synthetic independent policy acceptance',
        };
        expectCode(
          await ordinary(config + '/approve', 'POST', decision),
          403,
          'SOD_SELF_APPROVAL_PROHIBITED',
        );
        expect(ok(await reviewer(config + '/approve', 'POST', decision))).toMatchObject({
          configurationStatus: 'approved',
        });

        const privileged = await session('administrator', false);
        const check = ok(await privileged('me/permissions')) as { mfaLevel: string };
        expect(check.mfaLevel).toBe('aal1');
        const evidence = sql(
          "SELECT metadata->>'assurance' FROM audit.security_events WHERE action='identity.authenticator_policy.changed' ORDER BY occurred_at DESC LIMIT 1",
        );
        expect(evidence).toBe('aal2');
      } finally {
        ok(
          await owner(rules, 'PATCH', {
            mode: 'on',
            verifyDraftPeriods: true,
            version: 2,
            reason: 'Restore isolated policy after verification',
          }),
        );
      }
    },
  );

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
        draft: { ...filing, pnr: 'CHANGD' },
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
      404,
      'TICKET_NOT_FOUND',
    );
    expectCode(await reader(document(created.id)), 404, 'TICKET_NOT_FOUND');
    await authorise(created.id);
    expectCode(
      await other(document(created.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
      404,
      'TICKET_NOT_FOUND',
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
    const saved = (ok(await maker(document(created.id))) as TicketDetail).document;
    expectCode(
      await maker(document(created.id), 'PATCH', {
        ...op(),
        expectedVersion: saved.version,
        draft: { ...filing, pnr: 'EDIT01' },
      }),
      409,
      'WORKFLOW_TRANSITION_INVALID',
    );
    expect((ok(await maker(document(created.id))) as TicketDetail).document).toEqual(saved);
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
      {
        method: 'cash',
        accountId: cash,
        currency: fixtureCurrency,
        amount: '20',
        valueDate: date('12'),
      },
      {
        method: 'bank',
        accountId: bank,
        currency: fixtureCurrency,
        amount: '30',
        valueDate: date('12'),
        reference: 'SYNTHETIC-SPLIT-01',
      },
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
      currency: fixtureCurrency,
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
    for (const [draft, code] of [
      [
        receipt([{ itemId: a.id, amount: '1' }], '1', date('13'), direct),
        'TICKET_ALLOCATION_INELIGIBLE',
      ],
      [receipt([{ itemId: b.id, amount: '10' }], '20'), 'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED'],
      [
        { ...receipt([{ itemId: b.id, amount: '10' }], '10'), currency: 'USD' },
        'TICKET_BASE_CURRENCY_ONLY',
      ],
      [
        {
          ...receipt([{ itemId: b.id, amount: '10' }], '10'),
          payments: [
            {
              method: 'bank',
              accountId: bank,
              currency: fixtureCurrency,
              amount: '10',
              valueDate: date('12'),
            },
          ],
        },
        'TICKET_BANK_REFERENCE',
      ],
    ] as const) {
      expectCode(await maker(prefix + '/documents', 'POST', { ...op(), draft }), 422, code);
    }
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
      currency: fixtureCurrency,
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
    const secondary = ok(
      await maker(prefix + '/lookups', 'GET', undefined, fixture.second),
    ) as TicketLookups;
    const secondBranch = secondary.branches?.[0]?.id;
    if (!secondBranch || secondBranch === issuingBranch)
      throw Error('Missing separate issuing branch for the secondary company');
    const gated = ok(
      await maker(
        prefix + '/documents',
        'POST',
        {
          ...op(),
          draft: {
            ...sale('0000010234567', date('10'), secondCustomer, secondSupplier),
            branchId: secondBranch,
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
        'packages/database/prisma/migrations/20261202040000_trade_debt_reconciliation/migration.sql',
      ),
      'utf8',
    );
    const reportSql =
      /CREATE OR REPLACE FUNCTION travel\.ticket_dashboard[\s\S]*?AS \$\$\s*([\s\S]*?)\s*\$\$;/.exec(
        migration,
      )?.[1];
    if (!reportSql) throw Error('Missing report query for local plan inspection');
    const params = { t: '$1', c: '$2', as_of: '$3', first_day: '$4', last_day: '$5' };
    const prepared = reportSql
      .replaceAll('disclose_cash', 'true')
      .replace(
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
    for (const [route, kind, expectedTotal] of [
      ['receivables', 'receivable', '1200.0000'],
      ['payables', 'payable', '954.0000'],
    ] as const) {
      let next: string | null = null;
      const rows: TicketStatement['items'] = [];
      const versions = new Set<string>();
      do {
        const part = ok(
          await maker(
            prefix +
              '/reports/' +
              route +
              query +
              (next ? '&cursor=' + encodeURIComponent(next) : ''),
          ),
        ) as TicketStatement;
        versions.add(part.version);
        rows.push(...part.items);
        next = part.nextCursor;
      } while (next);
      expect(versions.size).toBe(1);
      expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
      // Independently identify positive parties from the stored documents and dated allocation tables.
      const ids = sql(
        "SELECT string_agg(party_id::text,',' ORDER BY party_id) FROM (SELECT i.party_id FROM finance.ticket_open_items i WHERE i.company_id='" +
          fixture.company +
          "' AND i.kind='" +
          kind +
          "' AND i.accounting_date<='" +
          date('31') +
          "' GROUP BY i.party_id HAVING sum(i.amount)>coalesce((SELECT sum(a.amount) FROM finance.ticket_receipt_allocations a JOIN finance.ticket_open_items o ON o.id=a.item_id WHERE o.party_id=i.party_id AND a.accounting_date<='" +
          date('31') +
          "'),0)+coalesce((SELECT sum(a.amount) FROM finance.ticket_supplier_allocations a JOIN finance.ticket_open_items o ON o.id=a.item_id WHERE o.party_id=i.party_id AND a.accounting_date<='" +
          date('31') +
          "'),0)) parties",
      );
      expect(rows.map((r) => r.id).sort()).toEqual(ids.split(','));
      const total = rows
        .reduce((v, r) => addFinancialDecimals(v, r.balance), parseFinancialDecimal('0'))
        .toFixed(4);
      expect(total).toBe(expectedTotal);
      const side = report.debtCoverage[kind];
      expect(side.ticket).toBe(total);
      expect(
        Object.values(side.ageing)
          .reduce((v, n) => addFinancialDecimals(v, n), parseFinancialDecimal('0'))
          .toFixed(4),
      ).toBe(total);
      for (let n = 1; n < rows.length; n++) {
        const prev = rows[n - 1],
          curr = rows[n];
        if (!prev || !curr) throw Error('Missing rank row');
        const comparison = compareDecimals(prev.balance, curr.balance);
        expect(comparison >= 0).toBe(true);
        if (!comparison) expect(prev.id < curr.id).toBe(true);
      }
    }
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
    const beforeCatalog = ok(
      await maker(prefix + '/reports/receivables' + query),
    ) as TicketStatement;
    if (!beforeCatalog.nextCursor) throw Error('Expected populated debt cursor');
    ok(
      await checker('accounting/accounts', 'POST', {
        code: 'VOL-AR',
        name: 'Synthetic debtor control',
        classification: 'asset',
        reportingSubcategory: 'current_asset',
        normalBalance: 'debit',
        accountSubtype: 'corporate_receivables',
        isPostingAccount: true,
      }),
      201,
    );
    expectCode(
      await maker(
        prefix +
          '/reports/receivables' +
          query +
          '&cursor=' +
          encodeURIComponent(beforeCatalog.nextCursor),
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
  }, 150_000);

  // The high-volume ranking fixture consumes its API request budget. Give ordinary desk operations a fresh company and server.
  describe('independent daily desk fixture', () => {
    beforeAll(async () => {
      await stopFixture();
      await startFixture();
    }, fixtureSetupTimeoutMs);
    // These desk workflows post their own sales. Keep them out of the earlier
    // zero-opening ledger used for allocation races and ranked balance checks.
    it('records ticket change and agent advance drafts without changing the ledger', async () => {
      const currency = currencyRehearsal === 'BDT' ? 'BDT' : 'MYR';
      const original = '0000000009413';
      const posted = await post({ ...sale(original), currency });
      const path = document(posted.id) + '/ticket-changes';
      const ledger = () => sql('SELECT count(*) FROM accounting.journal_entries');
      const before = ledger();
      const change = {
        kind: 'reissue',
        originalTicket: original,
        linkedTicket: '0000000009414',
        reference: 'Synthetic airline reissue',
        changeDate: date('15'),
        fareDifference: '20.0001',
        taxDifference: '-1.0040',
        airlinePenalty: '8',
        penaltyBearer: 'agency',
        agencyFee: '5',
      };
      const input = { ...op(), change };
      const saved = ok(await maker(path, 'POST', input), 201);
      expect(saved).toMatchObject({ details: change, customerChange: '23.9961', currency });
      expect(ok(await maker(path, 'POST', input), 201)).toEqual(saved);
      expect(ok(await maker(path))).toEqual({ items: [saved] });
      expectCode(
        await maker(path, 'POST', {
          ...op(),
          change: { ...change, originalTicket: '0000000000009' },
        }),
        422,
        'TICKET_CHANGE_SOURCE_MISMATCH',
      );
      const lookups = ok(await maker(prefix + '/lookups')) as {
        customers: { id: string; code: string }[];
      };
      const agent = lookups.customers.find(({ id }) => id === customer);
      if (!agent) throw Error('Expected the synthetic agent');
      const advances = prefix + '/parties/' + agent.id + '/advance-drafts';
      const deposit = {
        ...op(),
        code: agent.code,
        advance: {
          date: date('15'),
          reference: 'Synthetic advance',
          cash: '12.0002',
          bank: '38.0021',
        },
      };
      const advance = ok(await maker(advances, 'POST', deposit), 201);
      expect(advance).toMatchObject({ amount: '50.0023', currency });
      expect(ok(await maker(advances, 'POST', deposit), 201)).toEqual(advance);
      expect(ok(await maker(advances + '?code=' + encodeURIComponent(agent.code)))).toEqual({
        items: [advance],
      });
      expect(ledger()).toBe(before);
    });

    it('saves and reloads exact split bank confirmations without posting adjustments', async () => {
      const currency = currencyRehearsal === 'BDT' ? 'BDT' : 'MYR';
      const day = date('20');
      const owner = maker;
      const saleResult = await post({ ...sale('0000000009415', day), currency });
      const collectionJournals = new Set<string>();
      for (const amount of ['25', '35']) {
        const paid = await post({
          ...receipt([{ itemId: saleResult.id, amount }], amount, day),
          currency,
          payments: [
            {
              method: 'bank',
              accountId: bank,
              amount,
              currency,
              valueDate: day,
              reference: 'Synthetic bank ' + amount,
            },
          ],
        });
        if (!paid.journalId) throw Error('Receipt journal was not posted');
        collectionJournals.add(paid.journalId);
      }
      const path = 'accounting/bank-reconciliations/' + bank;
      const ledger = ok(await owner(path + '/ledger?from=' + day + '&to=' + day)) as {
        ledgerVersion: string;
        items: { id: string; journalId: string }[];
      };
      const lineIds = ledger.items
        .filter(({ journalId }) => collectionJournals.has(journalId))
        .map(({ id }) => id);
      expect(lineIds).toHaveLength(2);
      const before = accountingCounts();
      const input = {
        statementHash: 'a'.repeat(64),
        expectedRevision: 0,
        from: day,
        to: day,
        currency,
        ledgerVersion: ledger.ledgerVersion,
        matches: [{ rowHash: 'b'.repeat(64), date: day, amount: '60', lineIds }],
      };
      expectCode(
        await owner(path, 'POST', {
          ...input,
          matches: [{ ...input.matches[0], lineIds: [...lineIds, randomUUID()] }],
        }),
        422,
        'BANK_REVIEW_ENTRY_UNAVAILABLE',
      );
      expectCode(
        await owner(path, 'POST', {
          ...input,
          matches: [{ ...input.matches[0], amount: '60.01' }],
        }),
        422,
        'BANK_REVIEW_AMOUNT_MISMATCH',
      );
      const review = ok(await owner(path, 'POST', input), 201);
      expect(review).toMatchObject({ revision: 1, currency, matches: input.matches });
      expect(ok(await owner(path + '?statementHash=' + input.statementHash))).toEqual({ review });
      expectCode(await owner(path, 'POST', input), 409, 'BANK_REVIEW_CHANGED');
      expectCode(
        await owner(path, 'POST', { ...input, statementHash: 'c'.repeat(64) }),
        409,
        'BANK_REVIEW_DUPLICATE_MATCH',
      );
      expectCode(
        await owner(path, 'POST', { ...input, expectedRevision: 1, ledgerVersion: '0' }),
        409,
        'BANK_REVIEW_LEDGER_CHANGED',
      );
      expect(
        ok(
          await owner(
            path + '?statementHash=' + input.statementHash,
            'GET',
            undefined,
            fixture.second,
          ),
        ),
      ).toEqual({ review: null });
      expect(accountingCounts()).toEqual(before);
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
      const statement = ok(
        await maker(prefix + '/statements/' + direct + query),
      ) as TicketStatement;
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

    it('checks receiving eligibility and retains the paid walk-in bank snapshot', async () => {
      const day = date('15');
      const customer = ok(
        await maker(prefix + '/parties', 'POST', {
          ...op(),
          kind: 'direct',
          code: 'WALKIN-WC01',
          name: 'Synthetic walk-in paid by bank',
          termsDays: 0,
          creditLimit: null,
        }),
        201,
      ) as Result;
      const sold = await post(sale('0000000870112', day, customer.id, supplier, '99', '40'));
      const original = receipt([{ itemId: sold.id, amount: '99' }], '99', day, customer.id);
      const row = original.payments[0];
      if (!row) throw Error('Missing payment test row');
      const accountDraft = {
        code: '118955',
        name: 'Synthetic scoped bank desk',
        classification: 'asset',
        reportingSubcategory: 'current_asset',
        normalBalance: 'debit',
        accountSubtype: 'bank_account',
        isPostingAccount: true,
      };
      const foreignChart = ok(
        await maker('accounting/accounts?search=9001', 'GET', undefined, fixture.second),
      ) as { items: { id: string; code: string }[] };
      const foreign = foreignChart.items.find((entry) => entry.code === '9001');
      if (!foreign) throw Error('Missing second-company bank fixture');
      const dedicated = ok(await maker('accounting/accounts', 'POST', accountDraft), 201) as {
        id: string;
      };
      ok(
        await maker(prefix + '/receiving-accounts', 'POST', {
          ...op(),
          accountId: dedicated.id,
          effectiveFrom: day,
          defaultCash: false,
        }),
        201,
      );
      row.accountId = dedicated.id;
      expect(foreign.id).toBeTruthy();
      const counts = accountingCounts();
      for (const [payment, code] of [
        [{ ...row, accountId: foreign.id }, 'TICKET_RECEIVING_ACCOUNT_INELIGIBLE'],
        [{ ...row, accountId: cash }, 'TICKET_RECEIVING_ACCOUNT_INELIGIBLE'],
        [{ ...row, currency: 'USD' }, 'TICKET_BASE_CURRENCY_ONLY'],
      ] as const) {
        expectCode(
          await maker(prefix + '/documents', 'POST', {
            ...op(),
            draft: { ...original, payments: [payment] },
          }),
          422,
          code,
        );
      }
      expect(accountingCounts()).toBe(counts);
      const paid = await post(original);
      const historical = (ok(await maker(document(paid.id))) as TicketDetail).accountLabels?.[
        dedicated.id
      ];
      expect(historical).toBeTruthy();
      const chart = ok(await checker('accounting/accounts?search=118955')) as {
        items: { id: string; version: number }[];
      };
      const version = chart.items.find((item) => item.id === dedicated.id)?.version;
      expect(version).toBeDefined();
      ok(
        await checker('accounting/accounts/' + dedicated.id + '/deactivate', 'POST', {
          version,
          targetStatus: 'inactive',
          reason: 'Synthetic receiving desk retired',
        }),
      );
      expect(
        (ok(await maker(document(paid.id))) as TicketDetail).accountLabels?.[dedicated.id],
      ).toBe(historical);
      const unpaid = await post(sale('0000000870113', day, customer.id, supplier, '99', '40'));
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...original, allocations: [{ itemId: unpaid.id, amount: '99' }] },
        }),
        422,
        'TICKET_RECEIVING_ACCOUNT_INELIGIBLE',
      );
    });

    it('isolates master entries, allows authorised password saves and snapshots scoped ticket references', async () => {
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
      expectCode(await readOnly(path, 'POST', route), 403, 'INSUFFICIENT_PERMISSIONS');
      const created = ok(await ordinary(path, 'POST', route), 201) as Result;
      const operation = path + '/operations/' + route.operationId;
      expect(ok(await ordinary(operation))).toEqual({ outcome: 'committed', id: created.id });
      expectCode(await readOnly(operation), 403, 'INSUFFICIENT_PERMISSIONS');
      expectCode(
        await ordinary(prefix + '/parties', 'POST', {
          ...op(),
          kind: 'supplier',
          code: 'MFA-SUPPLIER',
          name: 'Protected supplier',
          termsDays: 0,
          creditLimit: null,
        }),
        403,
        'MFA_ASSURANCE_REQUIRED',
      );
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
      expectCode(
        await maker(path, 'POST', { ...route, ...op() }),
        409,
        'TICKET_MASTER_CODE_EXISTS',
      );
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
          details: { supplierId: supplier },
        }),
        201,
      ) as Result;
      expect(ok(await maker(prefix + '/lookups?supplierDirectory=true'))).toMatchObject({
        supplierAccount: { id: expect.any(String) },
        supplierSources: expect.arrayContaining([
          expect.objectContaining({ id: source.id, supplierId: supplier, approved: false }),
        ]),
      });
      expectCode(
        await maker(path, 'POST', {
          ...op(),
          kind: 'source',
          code: 'INVALID-PARTY',
          name: 'Customer link',
          details: { supplierId: customer },
        }),
        422,
        'TICKET_SUPPLIER_INELIGIBLE',
      );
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

    it('settles a separate walk-in sale on the issue date and rejects a generic ticket-control payment', async () => {
      const person = ok(
        await maker(prefix + '/parties', 'POST', {
          ...op(),
          kind: 'direct',
          code: 'WALK-IN-D01',
          name: 'Synthetic walk-in',
          termsDays: 0,
          creditLimit: null,
        }),
        201,
      ) as Result;
      const day = date('24');
      const sold = await post(sale('0000000800101', day, person.id, supplier, '55', '40'));
      const collection = receipt([{ itemId: sold.id, amount: '55' }], '55', day, person.id);
      const paid = await post({
        ...collection,
        payments: [
          { method: 'cash', accountId: cash, currency: 'MYR', amount: '55', valueDate: day },
        ],
      });
      if (!sold.journalId || !paid.journalId) throw Error('Missing posted journal links');
      const balances = sql(`SELECT jsonb_object_agg(code,amount) FROM
      (SELECT a.code,sum(l.base_debit-l.base_credit)::text amount FROM accounting.journal_lines l
       JOIN accounting.accounts a ON a.id=l.account_id
       WHERE l.journal_id IN ('${sold.journalId}','${paid.journalId}') GROUP BY a.code) x`);
      expect(JSON.parse(balances)).toEqual({
        '1011': '55.0000',
        '1212': '0.0000',
        '2111': '-40.0000',
        '4111': '-55.0000',
        '5111': '40.0000',
      });
      const payable = sql(
        `SELECT control_account_id FROM finance.ticket_open_items WHERE document_id='${sold.id}' AND kind='payable'`,
      );
      const before = accountingCounts();
      const rejected = await maker('accounting/journal-workflows', 'POST', {
        ...op(),
        draft: {
          voucherKind: 'payment',
          businessDate: day,
          accountingDate: day,
          backdateReason,
          description: 'Isolated generic voucher control check',
          lines: [
            {
              accountId: payable,
              classification: 'liability',
              direction: 'debit',
              currency: 'MYR',
              amount: '40',
              payee: 'Synthetic supplier',
            },
            {
              accountId: bank,
              classification: 'asset',
              direction: 'credit',
              currency: 'MYR',
              amount: '40',
            },
          ],
        },
      });
      expectCode(rejected, 422, 'PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE');
      expect(accountingCounts()).toBe(before);
      const accounts = ok(await checker('accounting/accounts?search=1011')) as {
        items: { id: string; version: number }[];
      };
      const cashAccount = accounts.items.find((account) => account.id === cash);
      if (!cashAccount) throw Error('Expected the mapped cash account in the chart');
      const historical = await dashboard(day);
      const priorCash = historical.cashAccounts.find((entry) => entry.id === cash);
      expect(priorCash).toBeDefined();
      ok(
        await checker('accounting/accounts/' + cash + '/deactivate', 'POST', {
          version: cashAccount.version,
          reason: 'Synthetic inactive bank and cash history check',
          targetStatus: 'inactive',
        }),
      );
      const after = await dashboard(day);
      expect(after.cashAccounts.find((entry) => entry.id === cash)).toEqual({
        ...priorCash,
        active: false,
      });
      expect(after.version).not.toBe(historical.version);
      expect(after.cashBankBalance).toEqual(historical.cashBankBalance);
    });
  });

  it.skipIf(process.env.ERP_TEST_TICKETING_UPGRADE !== '1')(
    'preserves a populated ticketing upgrade from 33 to the settings boundary at 34',
    async () => {
      const count = () =>
        sql(
          'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        );
      expect(count()).toBe('33');
      const sold = await post(sale('0000000800801', date('22'), customer, supplier, '120', '100'));
      const collected = await post(receipt([{ itemId: sold.id, amount: '70' }], '70', date('23')));
      const tables = [
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'travel.issued_ticket_occurrences',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'accounting.posting_authorizations',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'finance.ticket_receipt_payments',
        'accounting.document_number_counters',
        'audit.ticketing_events',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const manifest = () =>
        sql(
          tables
            .map(
              (table) => `SELECT '${table}',count(*),md5(string_agg(to_jsonb(r)::text,
      chr(10) ORDER BY to_jsonb(r)::text)) FROM ${table} r`,
            )
            .join(' UNION ALL '),
        );
      const before = manifest();
      for (const row of before.split(/\r?\n/)) expect(row).toMatch(/\|[1-9]\d*\|[a-f0-9]{32}$/);
      expect(child?.connected).toBe(true);
      if (!child) throw Error('Missing owned fixture IPC');
      const reply = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await reply)[0]).toEqual({ upgraded: true });
      const chain = readdirSync(resolve('packages/database/prisma/migrations'), {
        withFileTypes: true,
      })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      expect(
        sql(
          'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
        ).split(/\r?\n/),
      ).toEqual(chain.slice(0, 34));
      expect(count()).toBe('34');
      expect(manifest()).toBe(before);
      for (const row of [sold, collected])
        expect((ok(await maker(document(row.id))) as TicketDetail).document.journalId).toBe(
          row.journalId,
        );
      expect(await dashboard()).toMatchObject({
        customerReceivables: '50.0000',
        outstandingPayables: '100.0000',
        cashBankBalance: '70.0000',
      });
    },
  );

  it.skipIf(process.env.ERP_TEST_SUPPLIER_UPGRADE !== '1')(
    'upgrades the populated pre-settlement release and pays its original supplier obligation',
    async () => {
      const count = () =>
        sql(
          'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        );
      expect(count()).toBe('34');
      const saleA = await post(sale('0000000882021', date('20'), direct, supplier, '160', '100'));
      const saleB = await post(sale('0000000882022', date('20'), direct, supplier, '40', '20'));
      await post(
        receipt(
          [
            { itemId: saleA.id, amount: '80' },
            { itemId: saleB.id, amount: '40' },
          ],
          '120',
          date('21'),
          direct,
        ),
      );
      const tables = [
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const manifest = () =>
        tables.map((name) =>
          sql(
            'SELECT md5(string_agg((to_jsonb(r) - ' +
              (name === 'travel.ticket_documents' ? "'supplier_id'" : "'__no_such_column'") +
              ')::text,chr(10) ORDER BY r.id)) FROM ' +
              name +
              ' r',
          ),
        );
      const before = manifest();
      if (!child?.connected) throw Error('Missing owned fixture IPC');
      const reply = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await reply)[0]).toEqual({ upgraded: true });
      expect(count()).toBe('35');
      expect(manifest()).toEqual(before);
      expect(sql('SELECT count(*) FROM finance.ticket_supplier_allocations')).toBe('0');
      expect(
        sql(
          "SELECT relrowsecurity AND relforcerowsecurity AND NOT has_table_privilege('erp_app_runtime',oid,'INSERT,UPDATE,DELETE') FROM pg_class WHERE oid='finance.ticket_supplier_allocations'::regclass",
        ),
      ).toBe('t');
      sql(
        "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.is_system AND r.code='senior_accountant' AND p.code='travel.ticketing.pay' ON CONFLICT DO NOTHING",
      );
      const items = ok(
        await maker(prefix + '/supplier-items/' + supplier),
      ) as SupplierPayableItem[];
      const item = items.find((i) => i.documentId === saleA.id);
      if (!item) throw Error('Missing pre-upgrade obligation');
      for (const [day, amount] of [
        ['24', '40'],
        ['25', '60'],
      ] as const) {
        const prepared = await prepare(
          supplierPayment([{ itemId: item.id, amount }], amount, date(day)),
        );
        await authorise(prepared.id);
        const request = { ...op(), expectedVersion: 3 };
        const endpoint = document(prepared.id) + '/post';
        const paid = ok(await maker(endpoint, 'POST', request)) as Result;
        expect(ok(await maker(prefix + '/operations/' + request.operationId))).toMatchObject({
          outcome: 'committed',
          id: prepared.id,
          journalId: paid.journalId,
        });
        expect(ok(await maker(endpoint, 'POST', request))).toMatchObject({
          id: prepared.id,
          journalId: paid.journalId,
          replayed: true,
        });
        expect((ok(await maker(document(paid.id))) as TicketDetail).document.journalId).toBe(
          paid.journalId,
        );
      }
      expect((await dashboard(date('23'))).outstandingPayables).toBe('120.0000');
      expect((await dashboard(date('24'))).outstandingPayables).toBe('80.0000');
      expect((await dashboard(date('25'))).outstandingPayables).toBe('20.0000');
      expect((await dashboard(date('25'))).customerReceivables).toBe('80.0000');
    },
  );

  function supplierPayment(
    items: { itemId: string; amount: string }[],
    amount: string,
    day = date('25'),
    vendor = supplier,
  ): SupplierPaymentDraft {
    return {
      kind: 'supplier_payment',
      supplierId: vendor,
      currency: fixtureCurrency,
      accountingDate: day,
      businessDate: day,
      backdateReason,
      payments: [
        {
          accountId: bank,
          method: 'bank',
          amount,
          currency: fixtureCurrency,
          valueDate: day,
          reference: 'SYNTHETIC-SHARED-REFERENCE',
        },
      ],
      allocations: items,
    };
  }

  describe('independent supplier payment fixture', () => {
    beforeAll(async () => {
      await stopFixture();
      await startFixture();
    }, fixtureSetupTimeoutMs);

    it('settles supplier items under independent approval, exact replay, rollback and competing allocations', async () => {
      const vendor = (
        ok(
          await maker(prefix + '/parties', 'POST', {
            ...op(),
            kind: 'supplier',
            code: 'SETTLE-V',
            name: 'Synthetic settlement supplier',
            termsDays: 2,
            creditLimit: null,
          }),
          201,
        ) as Result
      ).id;
      const buyer = (
        ok(
          await maker(prefix + '/parties', 'POST', {
            ...op(),
            kind: 'direct',
            code: 'SETTLE-B',
            name: 'Synthetic settlement buyer',
            termsDays: 0,
            creditLimit: null,
          }),
          201,
        ) as Result
      ).id;
      const a = await post(sale('0000000882001', date('20'), buyer, vendor, '200', '100'));
      const b = await post(sale('0000000882002', date('20'), buyer, vendor, '200', '80'));
      await post(
        receipt(
          [
            { itemId: a.id, amount: '200' },
            { itemId: b.id, amount: '200' },
          ],
          '400',
          date('21'),
          buyer,
        ),
      );
      const path = prefix + '/supplier-items/' + vendor;
      const items = ok(await maker(path)) as SupplierPayableItem[];
      const x = items.find((i) => i.documentId === a.id)?.id,
        y = items.find((i) => i.documentId === b.id)?.id;
      if (!x || !y) throw Error('Missing supplier items');
      const draft = supplierPayment(
        [
          { itemId: x, amount: '40' },
          { itemId: y, amount: '30' },
        ],
        '70',
        date('25'),
        vendor,
      );
      const created = await prepare(draft);
      await authorise(created.id);
      const input = { ...op(), expectedVersion: 3 };
      const noMfa = await session('preparer', false);
      expect((await noMfa(document(created.id) + '/post', 'POST', input)).status).toBe(403);
      expect((await reader(path)).status).toBe(403);
      const foreignSupplier = await maker(path, 'GET', undefined, fixture.second);
      expectCode(foreignSupplier, 404, 'TICKET_NOT_FOUND');
      expect(foreignSupplier.data).not.toHaveProperty('items');
      const posted = await postAfterForcedRollback(created.id, input);
      if (!posted.journalId) throw Error('Posted supplier payment has no journal link.');
      expectCode(
        await reader('accounting/ledger/journals/' + posted.journalId),
        403,
        'TICKET_LEDGER_COST_RESTRICTED',
      );
      expect(
        ok(await reader('accounting/ledger/journals/search?search=' + posted.journalId)),
      ).toEqual({ items: [] });
      expectCode(
        await maker('accounting/journal-workflows/reversals', 'POST', {
          ...op(),
          originalJournalId: posted.journalId,
          draft: { accountingDate: date('26'), reason },
        }),
        422,
        'TICKET_SOURCE_REVERSAL_REQUIRED',
      );
      expect(ok(await maker(document(created.id) + '/post', 'POST', input))).toMatchObject({
        id: created.id,
        journalId: posted.journalId,
        replayed: true,
      });
      expectCode(
        await maker(document(created.id) + '/post', 'POST', { ...input, expectedVersion: 4 }),
        409,
        'TICKET_OPERATION_MISMATCH',
      );
      expect(ok(await maker(prefix + '/operations/' + input.operationId))).toMatchObject({
        outcome: 'committed',
        id: created.id,
        journalId: posted.journalId,
      });
      const residual = () =>
        maker(path).then((r) =>
          (ok(r) as SupplierPayableItem[]).map((i) => [i.documentId, i.remaining]).sort(),
        );
      expect(await residual()).toEqual(
        [
          [a.id, '60.0000'],
          [b.id, '50.0000'],
        ].sort(),
      );
      const historical = async (day: string) =>
        ok(
          await maker(
            prefix +
              '/statements/' +
              vendor +
              '?asOf=' +
              date(day) +
              '&from=' +
              date('01') +
              '&to=' +
              date(day),
          ),
        ) as TicketStatement;
      expect((await historical('24')).party?.balance).toBe('180.0000');
      expect((await historical('25')).party?.balance).toBe('110.0000');

      for (const [invalid, code] of [
        [
          supplierPayment([{ itemId: x, amount: '61' }], '61', date('23'), vendor),
          'TICKET_OVERALLOCATION',
        ],
        [
          supplierPayment([{ itemId: x, amount: '10' }], '10', date('19'), vendor),
          'TICKET_ALLOCATION_INELIGIBLE',
        ],
        [
          supplierPayment([{ itemId: x, amount: '10' }], '10', date('26'), supplier),
          'TICKET_ALLOCATION_INELIGIBLE',
        ],
        [
          supplierPayment(
            [
              { itemId: x, amount: '10' },
              { itemId: x, amount: '10' },
            ],
            '20',
            date('26'),
            vendor,
          ),
          'TICKET_DUPLICATE_ALLOCATION',
        ],
        [
          supplierPayment([{ itemId: x, amount: '10' }], '11', date('26'), vendor),
          'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED',
        ],
        [{ ...draft, currency: 'USD' }, 'TICKET_BASE_CURRENCY_ONLY'],
      ] as const) {
        const candidate = await prepare(invalid);
        expectCode(
          await maker(document(candidate.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
          422,
          code,
        );
      }
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...draft, allocations: [{ itemId: x, amount: '1.00001' }] },
        }),
        422,
        'VALIDATION_ERROR',
      );
      const mappingCandidate = await prepare(draft);
      const mappingScope =
        " WHERE company_id='" +
        fixture.company +
        "' AND purpose='trade_payables' AND scope_qualifier='default'";
      sql("UPDATE accounting.control_account_mappings SET status='inactive'" + mappingScope);
      try {
        expectCode(
          await maker(document(mappingCandidate.id) + '/submit', 'POST', {
            ...op(),
            expectedVersion: 1,
          }),
          422,
          'TICKET_CONTROL_REMEDIATION_REQUIRED',
        );
      } finally {
        sql("UPDATE accounting.control_account_mappings SET status='active'" + mappingScope);
      }
      const withdrawn = await prepare(draft);
      await authorise(withdrawn.id);
      const workflow = document(withdrawn.id);
      ok(await checker(workflow + '/withdraw', 'POST', { ...op(), expectedVersion: 3 }));
      expectCode(
        await maker(workflow + '/post', 'POST', { ...op(), expectedVersion: 4 }),
        403,
        'JOURNAL_EXECUTOR_INELIGIBLE',
      );
      ok(
        await maker(workflow, 'PATCH', {
          ...op(),
          expectedVersion: 4,
          draft: { ...draft, notes: 'Revised settlement' },
        }),
      );
      ok(await maker(workflow + '/submit', 'POST', { ...op(), expectedVersion: 5 }));
      ok(await checker(workflow + '/check', 'POST', { ...op(), expectedVersion: 6 }));
      expectCode(
        await checker(workflow + '/approve', 'POST', {
          ...op(),
          expectedVersion: 6,
          digest: '0'.repeat(64),
          executor: 'preparer',
        }),
        409,
        'JOURNAL_REVIEW_STALE',
      );
      ok(await maker(workflow + '/cancel', 'POST', { ...op(), expectedVersion: 6 }));
      const expired = await prepare(draft);
      await authorise(expired.id);
      expireTicketApproval(expired.id);
      expectCode(
        await maker(document(expired.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        409,
        'WORKFLOW_TRANSITION_INVALID',
      );
      const postedView = (ok(await maker(document(created.id))) as TicketDetail).document;
      expectCode(
        await maker(document(created.id), 'PATCH', {
          ...op(),
          expectedVersion: postedView.version,
          draft,
        }),
        409,
        'WORKFLOW_TRANSITION_INVALID',
      );
      const contenders = await Promise.all([
        prepare(
          supplierPayment(
            [
              { itemId: x, amount: '60' },
              { itemId: y, amount: '50' },
            ],
            '110',
            date('26'),
            vendor,
          ),
        ),
        prepare(
          supplierPayment(
            [
              { itemId: y, amount: '50' },
              { itemId: x, amount: '60' },
            ],
            '110',
            date('26'),
            vendor,
          ),
        ),
      ]);
      for (const w of contenders) await authorise(w.id);
      const results = await Promise.all(
        contenders.map((w) =>
          maker(document(w.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      expect(results.find((r) => r.status === 422)?.data).toMatchObject({
        code: 'TICKET_OVERALLOCATION',
      });
      expect(await residual()).toEqual([]);
      expect((await historical('26')).party?.balance).toBe('0.0000');
      expect((await historical('25')).party?.balance).toBe('110.0000');
    });
    it('requires explicit confirmation of a direct supplier correction without partial postings', async () => {
      const sold = await post(sale('0010029897001', date('02'), direct, supplier, '2400', '1000'));
      const item = await payableFor(sold.id);
      const paid = await post(
        supplierPayment([{ itemId: item, amount: '1000' }], '1000', date('10')),
      );
      const allocation = await allocationFor(paid.id);
      const draft = correction(
        paid.id,
        [{ allocationId: allocation.id, amount: '1000' }],
        date('15'),
        'full_remaining',
      );
      const saved = await prepare(draft);
      const before = accountingCounts();
      const path = document(saved.id) + '/submit';
      const confirmation = { kind: 'supplier_correction', amount: '1000.00', reason: draft.reason };
      for (const incomplete of [{}, { ownerConfirmation: { ...confirmation, amount: '999.99' } }]) {
        expectCode(
          await maker(path, 'POST', { ...op(), expectedVersion: 1, ...incomplete }),
          422,
          'OWNER_POST_CONFIRMATION_REQUIRED',
        );
        expect(accountingCounts()).toBe(before);
      }
      const count = () => sql('SELECT count(*) FROM accounting.journal_entries');
      const original = count();
      const submit = { ...op(), expectedVersion: 1, ownerConfirmation: confirmation };
      ok(await maker(path, 'POST', submit));
      const posted = accountingCounts();
      expect(BigInt(count())).toBe(BigInt(original) + 1n);
      expect(await payableFor(sold.id)).toBe(item);
      const postedDetail = ok(await maker(document(saved.id))) as TicketDetail;
      expect(postedDetail.document.status).toBe('posted');
      ok(await maker(path, 'POST', submit));
      expect(accountingCounts()).toBe(posted);
    });
  });

  function correction(
    payment: string,
    allocations: SupplierCorrectionDraft['allocations'],
    day: string,
    mode: SupplierCorrectionDraft['mode'] = 'partial',
  ): SupplierCorrectionDraft {
    return {
      kind: 'supplier_correction',
      originalPaymentId: payment,
      accountingDate: day,
      backdateReason,
      reason: 'Synthetic overstatement in payment recording',
      evidenceReference: 'LOCAL-CORRECTION-REGISTER',
      mode,
      allocations,
    };
  }
  async function payableFor(id: string) {
    const items = ok(await maker(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[];
    const item = items.find((i) => i.documentId === id);
    if (!item) throw Error('Original payable missing');
    return item.id;
  }
  async function allocationFor(id: string) {
    const detail = ok(await maker(document(id))) as TicketDetail;
    const a = detail.correctable?.[0];
    if (!a) throw Error('Missing original allocation');
    return a;
  }

  async function reconcileAgeing(day: string, snapshot: TicketDashboard) {
    const query = new URLSearchParams({ from: date('01'), to: day, asOf: day });
    for (const side of ['receivable', 'payable'] as const) {
      const report = ok(
        await maker(prefix + '/reports/' + side + 's?' + query.toString()),
      ) as TicketStatement;
      const balance =
        side === 'receivable' ? snapshot.customerReceivables : snapshot.outstandingPayables;
      expect(report.nextCursor).toBeNull();
      expect(report.sideCoverage).toEqual(snapshot.debtCoverage[side]);
      expect(report.sideCoverage.numerical).toBe('matched');
      const rows = report.items.reduce(
        (sum, item) => sum.plus(item.balance),
        parseFinancialDecimal('0'),
      );
      const ageing = Object.values(report.sideCoverage.ageing).reduce(
        (sum, amount) => sum.plus(amount),
        parseFinancialDecimal('0'),
      );
      expect(rows.eq(balance)).toBe(true);
      expect(ageing.eq(balance)).toBe(true);
    }
  }

  async function reconcileClosingReports(
    from: string,
    to: string,
    expected: { cash: string; bank: string; total: string; profit: string },
  ) {
    const range = 'from=' + from + '&to=' + to;
    const comparison = 'from=' + comparativeDate(from) + '&to=' + comparativeDate(to);
    const path = 'accounting/ledger/';
    const report = ok(
      await checker(path + 'financial-statements?' + range),
    ) as FinancialStatementsReport;
    expect(report.current).toMatchObject({
      positionDifference: '0.0000',
      cashDifference: '0.0000',
      cashPositionDifference: '0.0000',
      cashClosing: expected.total,
      cashPositionClosing: expected.total,
      mixedCurrency: false,
      negativeCash: false,
    });
    for (const [code, closing] of [
      ['1011', expected.cash],
      ['1111', expected.bank],
    ]) {
      expect(report.cashAccounts.find((account) => account.code === code)).toMatchObject({
        closing,
        positionClosing: closing,
      });
    }
    expect(
      report.position.find((row) => row.code === '' && row.category === 'retained_earnings')
        ?.current,
    ).toBe(expected.profit);
    const book = verifyCashReport(await cashReportPages('cash-book', range), true);
    const payments = verifyCashReport(
      await cashReportPages('receipts-and-payments', range),
      false,
      book.report,
    );
    for (const snapshot of [book, payments]) {
      expect(compareDecimals(snapshot.opening, '0')).toBe(0);
      expect(snapshot.closing).toBe(expected.total);
    }
    const profitLoss = async (dates: string) =>
      ok(
        await checker(path + 'management?view=profit-loss&limit=1&' + dates),
      ) as LedgerManagementReport;
    const grouped = async (dates: string) =>
      ok(await checker(path + 'trial-balance?grouped=true&limit=25&' + dates)) as Trial;
    const income = verifyIncomeStatement(
      await profitLoss(range),
      await profitLoss(comparison),
      await grouped(range),
      await grouped(comparison),
    );
    expect(incomeStatementLines(income.current).at(-1)?.amount.toFixed(4)).toBe(expected.profit);
    return report;
  }

  async function cashReportPages(view: 'cash-book' | 'receipts-and-payments', range: string) {
    const pages: LedgerManagementReport[] = [];
    let cursor: string | null = null;
    do {
      const path =
        'accounting/ledger/management?view=' +
        view +
        '&' +
        range +
        '&limit=1' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const page = ok(await checker(path)) as LedgerManagementReport;
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    return pages;
  }

  async function reconciledPartyExport(
    id: string,
    from: string,
    to: string,
    supplierSide: boolean,
  ) {
    const selection = { id, from, to };
    const query = new URLSearchParams({ from, to, asOf: to });
    const pages: TicketStatement[] = [];
    let cursor: string | null = null;
    do {
      if (cursor) query.set('cursor', cursor);
      const page = ok(
        await checker(prefix + '/statements/' + id + '?' + query.toString()),
      ) as TicketStatement;
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    const snapshot = verifyPartyStatement(pages, selection, fixture.company, supplierSide);
    const sign = supplierSide ? '-1' : '1';
    const subledger = supplierSide ? 'ticket_supplier' : 'ticket_customer';
    const posted = JSON.parse(
      sql(`
      SELECT json_build_object(
        'opening',coalesce(sum((l.base_debit-l.base_credit)*${sign})
          FILTER(WHERE j.accounting_date<'${from}'),0)::text,
        'debit',coalesce(sum(l.base_debit) FILTER(WHERE j.accounting_date>='${from}'),0)::text,
        'credit',coalesce(sum(l.base_credit) FILTER(WHERE j.accounting_date>='${from}'),0)::text,
        'closing',coalesce(sum((l.base_debit-l.base_credit)*${sign}),0)::text)
      FROM finance.ticket_open_items i JOIN accounting.journal_lines l
        ON (l.tenant_id,l.company_id,l.account_id)=(i.tenant_id,i.company_id,i.control_account_id)
        AND l.subledger_id=i.id::text AND l.subledger_type='${subledger}'
      JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
      WHERE (i.tenant_id,i.company_id,i.party_id)=('${fixture.tenant}','${fixture.company}','${id}')
        AND j.accounting_date<='${to}'`),
    ) as Record<string, string>;
    for (const key of ['opening', 'debit', 'credit', 'closing'] as const) {
      expect(compareDecimals(snapshot[key], posted[key] ?? '0')).toBe(0);
    }
    const first = pages[0];
    if (first?.entries.length) {
      const [head, ...rest] = first.entries;
      if (!head) throw new Error('The statement entry is missing.');
      expect(() =>
        verifyPartyStatement(
          [
            { ...first, entries: [{ ...head, runningBalance: '9999999999.0000' }, ...rest] },
            ...pages.slice(1),
          ],
          selection,
          fixture.company,
          supplierSide,
        ),
      ).toThrow();
    }
    return snapshot;
  }

  async function postApproved(id: string) {
    return ok(
      await maker(document(id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
    ) as Result;
  }

  async function postReviewedJournal(draft: JournalDraft) {
    interface State {
      workflow: JournalWorkflowSummary;
      review: { id: string; digest: string };
    }
    const path = 'accounting/journal-workflows';
    const created = ok(await maker(path, 'POST', { ...op(), draft }), 201) as State;
    const url = path + '/' + created.workflow.id;
    const act = async (user: Request, action: string, body: object) => {
      const result = await user(url + '/' + action, 'POST', { ...op(), ...body });
      expect([200, 201], JSON.stringify(result.data)).toContain(result.status);
      return result.data as State;
    };
    const submit = await act(maker, 'submit', { expectedVersion: created.workflow.version });
    const review = await act(checker, 'review', { expectedVersion: submit.workflow.version });
    const approved = await act(checker, 'approve', {
      expectedVersion: submit.workflow.version,
      revision: submit.workflow.revision,
      reviewId: review.review.id,
      expectedDigest: review.review.digest,
      executor: 'preparer',
    });
    await act(maker, 'post', { expectedVersion: approved.workflow.version });
    return created.workflow.id;
  }

  function manualJournal(equity: string, liabilities: string[] = []) {
    return async (
      day: string,
      debit: string,
      credit: string,
      amount: string,
      currency: string = fixtureCurrency,
    ) => {
      const kind = (id: string) =>
        id === equity ? 'equity' : liabilities.includes(id) ? 'liability' : 'asset';
      return postReviewedJournal({
        accountingDate: day,
        businessDate: day,
        description: 'Synthetic cash coverage witness',
        backdateReason,
        lines: [
          { accountId: debit, classification: kind(debit), direction: 'debit', currency, amount },
          {
            accountId: credit,
            classification: kind(credit),
            direction: 'credit',
            currency,
            amount,
          },
        ],
      });
    };
  }

  it('reconciles both financial statements to posted journals and excludes internal transfers from cash flow', async () => {
    const range = 'from=' + date('04') + '&to=' + date('09');
    const url = 'accounting/ledger/financial-statements?' + range + '&compareTo=' + date('03');
    const ledgerPath = 'accounting/ledger/';
    const readIncome = async (dates: string) =>
      ok(
        await checker(ledgerPath + 'management?view=profit-loss&limit=1&' + dates),
      ) as LedgerManagementReport;
    const readTrial = async (dates: string, cursor?: string) =>
      ok(
        await checker(
          ledgerPath +
            'trial-balance?' +
            dates +
            (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        ),
      ) as Trial;
    const baseline = ok(await checker(url)) as FinancialStatementsReport;
    const previousIncome = await readIncome(range);
    const equity = sql(
      "SELECT id FROM accounting.accounts WHERE company_id='" +
        fixture.company +
        "' AND code='3111'",
    );
    const asset = ok(
      await checker('accounting/accounts', 'POST', {
        code: '1597',
        name: 'Synthetic statement equipment',
        classification: 'asset',
        reportingSubcategory: 'non_current_asset',
        normalBalance: 'debit',
        accountSubtype: 'fixed_asset',
      }),
      201,
    ) as Account;
    const capital = ok(
      await checker('accounting/accounts', 'POST', {
        code: '3197',
        name: 'Synthetic issued share capital',
        classification: 'equity',
        reportingSubcategory: 'share_capital_reserves',
        normalBalance: 'credit',
        accountSubtype: 'share_capital',
      }),
      201,
    ) as Account;
    const journal = manualJournal(equity);
    await journal(date('03'), bank, equity, '300');
    await journal(date('05'), asset.id, bank, '75');
    await journal(date('06'), cash, bank, '20');
    const sold = await post(sale('0012026123410', date('07')));
    const collection = await post(receipt([{ itemId: sold.id, amount: '50' }], '50', date('07')));
    await journal(date('08'), bank, equity, '25');
    await manualJournal(capital.id)(date('08'), bank, capital.id, '10');
    const before = accountingCounts();
    const report = ok(await checker(url)) as FinancialStatementsReport;
    const delta = (value: string | undefined, starting: string | undefined) =>
      parseFinancialDecimal(value ?? '0')
        .minus(starting ?? '0')
        .toFixed(4);
    expect(report.current).toMatchObject({
      positionDifference: '0.0000',
      cashDifference: '0.0000',
      cashPositionDifference: '0.0000',
      unclassifiedCount: baseline.current.unclassifiedCount + 1,
      hasCashHistory: true,
    });
    expect(delta(report.current.cashOpening, baseline.current.cashOpening)).toBe('300.0000');
    expect(delta(report.current.cashClosing, baseline.current.cashClosing)).toBe('310.0000');
    expect(report.current.cashClosing).toBe(report.current.cashPositionClosing);
    expect(
      delta(report.current.movements.assetPurchases, baseline.current.movements.assetPurchases),
    ).toBe('-75.0000');
    expect(
      delta(report.current.movements.ticketCustomers, baseline.current.movements.ticketCustomers),
    ).toBe('50.0000');
    expect(
      delta(report.current.movements.shareIssues, baseline.current.movements.shareIssues),
    ).toBe('10.0000');
    expect(
      delta(report.current.movements.unclassified, baseline.current.movements.unclassified),
    ).toBe('25.0000');
    expect(report.comparative).toMatchObject({
      positionDate: date('03'),
      hasPositionHistory: true,
    });
    expect(
      delta(report.comparative.cashPositionClosing, baseline.comparative.cashPositionClosing),
    ).toBe('300.0000');
    expect(report.position).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: '1597', current: '75.0000', comparative: '0' }),
        expect.objectContaining({ category: 'retained_earnings', code: '' }),
      ]),
    );
    expect(report.exceptions).toContainEqual(
      expect.objectContaining({ date: date('08'), amount: '25.0000' }),
    );
    const bookPages = await cashReportPages('cash-book', range);
    const receiptPages = await cashReportPages('receipts-and-payments', range);
    const book = verifyCashReport(bookPages, true);
    const receipts = verifyCashReport(receiptPages, false, book.report);
    for (const snapshot of [book, receipts]) {
      expect(snapshot.opening).toBe(report.current.cashOpening);
      expect(snapshot.closing).toBe(report.current.cashClosing);
      expect(snapshot.rows).not.toContainEqual(
        expect.objectContaining({ journalId: sold.journalId }),
      );
    }
    const transfer = book.rows.find(
      (row) => row.day === date('06') && row.cash === '20.0000' && row.bank === '0.0000',
    );
    expect(transfer).toBeDefined();
    expect(book.rows).toContainEqual(
      expect.objectContaining({ journalId: transfer?.journalId, bank: '-20.0000' }),
    );
    expect(receipts.rows).not.toContainEqual(
      expect.objectContaining({ journalId: transfer?.journalId }),
    );
    expect(() => verifyCashReport(bookPages.slice(1), true)).toThrow();
    expect(() => verifyCashReport(receiptPages.slice(1), false, book.report)).toThrow();
    const agentExport = await reconciledPartyExport(customer, date('04'), date('09'), false);
    expect(agentExport.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ documentId: sold.id, debit: '100.0000' }),
        expect.objectContaining({ documentId: collection.id, credit: '50.0000' }),
      ]),
    );
    await reconciledPartyExport(customer, date('08'), date('09'), false);
    const comparison = 'from=' + comparativeDate(date('04')) + '&to=' + comparativeDate(date('09'));
    const income = verifyIncomeStatement(
      await readIncome(range),
      await readIncome(comparison),
      await readTrial(range + '&grouped=true&limit=25'),
      await readTrial(comparison + '&grouped=true&limit=25'),
    );
    const baselineProfit = incomeStatementLines(previousIncome).at(-1)?.amount.toFixed(4);
    expect(
      delta(incomeStatementLines(income.current).at(-1)?.amount.toFixed(4), baselineProfit),
    ).toBe('20.0000');

    const pages: Trial[] = [];
    let cursor: string | null = null;
    do {
      const page = await readTrial(range + '&limit=1', cursor ?? undefined);
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages.length).toBeGreaterThan(1);
    const trial = verifyTrialBalance(pages, false);
    expect(trial.totals.closingDebit).toBe(trial.totals.closingCredit);
    expect(trial.items).toContainEqual(
      expect.objectContaining({ code: asset.code, closingDebit: '75.0000' }),
    );
    expect(() => verifyTrialBalance(pages.slice(1), false)).toThrow();
    const category = await readTrial(range + '&subgroup=non_current_asset&limit=25');
    expect(verifyTrialBalance([category], true).totals.closingDebit).toBe(
      category.totals.closingDebit,
    );
    expect(() => verifyTrialBalance([category], false)).toThrow();
    expect((await reader(url)).status).toBe(403);
    expect((await checker(url, 'GET', undefined, fixture.second)).status).toBe(403);
    expect(
      (
        await checker(
          'accounting/ledger/financial-statements?from=' + date('09') + '&to=' + date('04'),
        )
      ).status,
    ).toBe(422);
    expect(accountingCounts()).toBe(before);
  });

  it.skipIf(process.env.ERP_TEST_DEBT_UPGRADE !== '1')(
    'reconciles dated AR and AP by original account across the populated reporting upgrade',
    async () => {
      const equity = sql(
        "SELECT id FROM accounting.accounts WHERE company_id='" +
          fixture.company +
          "' AND code='3111'",
      );
      async function createAccount(
        code: string,
        subtype: string,
        classification: 'asset' | 'liability',
        control = false,
      ) {
        return ok(
          await checker('accounting/accounts', 'POST', {
            code,
            name: 'Synthetic ' + code,
            classification,
            reportingSubcategory:
              classification === 'asset' ? 'current_asset' : 'current_liability',
            normalBalance: classification === 'asset' ? 'debit' : 'credit',
            accountSubtype: subtype,
            isPostingAccount: true,
            isControlAccount: control,
          }),
          201,
        ) as { id: string; version: number };
      }
      const plus = await createAccount('DAR1', 'corporate_receivables', 'asset');
      const minus = await createAccount('DAR2', 'corporate_receivables', 'asset');
      const debitVendor = await createAccount('DAP1', 'trade_payables', 'liability');
      const manual = manualJournal(equity, [debitVendor.id]);
      const previous = String(parseInt(year, 10) - 1) + '-12-20';
      await manual(previous, plus.id, minus.id, '100');
      const sold = await post(sale('0000000960001', date('03'), direct, supplier, '150', '100'));
      const coll = await post(
        receipt([{ itemId: sold.id, amount: '50' }], '50', date('04'), direct),
      );
      const payable = await payableFor(sold.id);
      const paid = await post(
        supplierPayment([{ itemId: payable, amount: '60' }], '60', date('05')),
      );
      const allocation = await allocationFor(paid.id);
      await post(correction(paid.id, [{ allocationId: allocation.id, amount: '25' }], date('06')));
      await manual(date('07'), debitVendor.id, equity, '40');
      sql(
        "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=(SELECT prepared_by FROM travel.ticket_documents WHERE id='" +
          sold.id +
          "') WHERE company_id='" +
          fixture.company +
          "' AND code='CBPRE'",
      );
      const tableNames = [
        'accounting.accounts',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'accounting.posting_authorizations',
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'finance.ticket_receipt_payments',
        'finance.ticket_supplier_allocations',
        'finance.ticket_supplier_corrections',
        'audit.ticketing_events',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const digests = () =>
        Object.fromEntries(
          tableNames.map((t) => [
            t,
            sql('SELECT md5(string_agg(to_jsonb(r)::text,chr(10) ORDER BY id)) FROM ' + t + ' r'),
          ]),
        );
      const original = digests();
      if (!child?.connected) throw Error('Isolated upgrade requires an IPC fixture');
      const response = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await response)[0]).toEqual({ upgraded: true });
      const preserved = digests();
      expect(preserved).toEqual(original);
      const originalAR = sql(
        "SELECT control_account_id FROM finance.ticket_open_items WHERE document_id='" +
          sold.id +
          "' AND kind='receivable'",
      );
      const originalAP = sql(
        "SELECT control_account_id FROM finance.ticket_open_items WHERE document_id='" +
          sold.id +
          "' AND kind='payable'",
      );
      const raw = (id: string, day: string, sign: 1 | -1) =>
        sql(
          'SELECT coalesce(sum((l.base_debit-l.base_credit)*' +
            String(sign) +
            "),0)::text FROM accounting.journal_lines l JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id) WHERE l.company_id='" +
            fixture.company +
            "' AND l.account_id='" +
            id +
            "' AND j.accounting_date<='" +
            day +
            "'",
        );
      const stages = [];
      for (const [day, ar, ap, apBook] of [
        ['03', '150.0000', '100.0000', '100.0000'],
        ['05', '100.0000', '40.0000', '40.0000'],
        ['06', '100.0000', '65.0000', '65.0000'],
        ['07', '100.0000', '65.0000', '25.0000'],
      ] as const) {
        const r = await dashboard(date(day));
        const sides = r.debtCoverage;
        expect(sides.receivable).toMatchObject({
          book: ar,
          ticket: ar,
          numerical: 'difference',
          difference: '0.0000',
        });
        expect(sides.payable).toMatchObject({
          book: apBook,
          ticket: ap,
          numerical: day === '07' ? 'difference' : 'matched',
        });
        const rows = r.debtAccounts ?? [];
        expect(new Set(rows.map((a) => a.id)).size).toBe(rows.length);
        for (const [id, expected] of [
          [plus.id, '100.0000'],
          [minus.id, '-100.0000'],
        ] as const) {
          expect(rows.find((a) => a.id === id)).toMatchObject({
            opening: expected,
            closing: raw(id, date(day), 1),
            difference: expected,
            matched: false,
          });
        }
        for (const [id, expected, sign] of [
          [originalAR, ar, 1],
          [originalAP, ap, -1],
        ] as const) {
          expect(raw(id, date(day), sign)).toBe(expected);
          expect(rows.find((a) => a.id === id)).toMatchObject({
            ticket: expected,
            closing: expected,
            matched: true,
          });
        }
        stages.push({
          day: date(day),
          expected: { ar, ap, apBook },
          observed: sides,
          accounts: rows,
        });
      }
      const query = '?from=' + date('01') + '&to=' + date('06') + '&asOf=' + date('07');
      const statement = async (id: string) =>
        ok(await maker(prefix + '/statements/' + id + query)) as TicketStatement;
      expect(await statement(direct)).toMatchObject({
        closing: '100.0000',
        companyNumerical: 'difference',
      });
      expect(await statement(supplier)).toMatchObject({
        closing: '65.0000',
        companyNumerical: 'difference',
      });
      const onSix = ok(
        await maker(
          prefix +
            '/statements/' +
            supplier +
            query.replace('asOf=' + date('07'), 'asOf=' + date('06')),
        ),
      ) as TicketStatement;
      expect(onSix).toMatchObject({ companyNumerical: 'matched', complete: true });
      const wrong = await maker(
        prefix + '/statements/' + direct + query,
        'GET',
        undefined,
        fixture.second,
      );
      expectCode(wrong, 404, 'TICKET_NOT_FOUND');
      expect(wrong.data).not.toHaveProperty('entries');
      const full = ok(await maker(prefix + '/reports/dashboard' + query)) as TicketDashboard;
      expect((await statement(direct)).sideCoverage).toEqual(full.debtCoverage.receivable);
      expect((await statement(supplier)).sideCoverage).toEqual(full.debtCoverage.payable);
      for (const side of ['receivable', 'payable'] as const) {
        const sideReport = ok(
          await maker(prefix + '/reports/' + side + 's' + query),
        ) as TicketStatement;
        expect(sideReport.sideCoverage).toEqual(full.debtCoverage[side]);
        expect(sideReport).not.toHaveProperty('salesInsights');
        expect(sideReport).not.toHaveProperty('branchDebt');
      }
      const denied = ok(await reader(prefix + '/reports/dashboard' + query)) as TicketDashboard;
      expect(denied.debtAccounts).toBeNull();
      expect(denied.debtCoverage.receivable.book).toBeNull();
      expect(denied.reconciliation.arGl).toBeNull();
      const restricted = ok(
        await reader(prefix + '/reports/receivables' + query),
      ) as TicketStatement;
      expect(restricted.sideCoverage).toEqual(denied.debtCoverage.receivable);
      expect(restricted.sideCoverage.book).toBeNull();
      const pending = await prepare(
        receipt([{ itemId: sold.id, amount: '5' }], '5', date('12'), direct),
      );
      await authorise(pending.id);
      // Hold this fixture's writer after the allocation insert and before transaction commit.
      // Release immediately after the visible snapshot has been inspected.
      const barrier = 721906;
      const lock = spawn(
        'docker',
        [
          'exec',
          '-i',
          fixture.container,
          'psql',
          '-X',
          '-Atq',
          '-U',
          'postgres',
          '-d',
          'erp_phase07_browser',
        ],
        { windowsHide: true },
      );
      const ready = once(lock.stdout, 'data');
      lock.stdin.write('SELECT pg_advisory_lock(' + String(barrier) + '); SELECT 1;\n');
      await ready;
      const trigger =
        'CREATE FUNCTION finance.debt_test_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(' +
        String(barrier) +
        '); RETURN NEW; END $$; CREATE TRIGGER debt_test_barrier AFTER INSERT ON finance.ticket_receipt_allocations FOR EACH ROW EXECUTE FUNCTION finance.debt_test_barrier()';
      sql(trigger);
      const posting = maker(document(pending.id) + '/post', 'POST', {
        ...op(),
        expectedVersion: 3,
      });
      const pair = (r: TicketDashboard) => [r.debtCoverage.receivable.book, r.customerReceivables];
      let during: (string | null)[];
      let observedWait = false;
      try {
        for (let attempt = 0; attempt < 12; attempt++) {
          observedWait =
            sql(
              "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=" +
                String(barrier) +
                ' AND NOT granted)',
            ) === 't';
          if (observedWait) break;
          await new Promise<void>((resolve) => setTimeout(resolve, 35));
        }
        expect(observedWait).toBe(true);
        during = pair(await dashboard(date('12')));
        expect(during).toEqual(['100.0000', '100.0000']);
      } finally {
        lock.stdin.end('\\q\n');
      }
      const crossing = dashboard(date('12'));
      ok(await posting);
      const atRelease = pair(await crossing);
      expect([
        ['100.0000', '100.0000'],
        ['95.0000', '95.0000'],
      ]).toContainEqual(atRelease);
      expect(pair(await dashboard(date('12')))).toEqual(['95.0000', '95.0000']);
      sql(
        'DROP TRIGGER debt_test_barrier ON finance.ticket_receipt_allocations; DROP FUNCTION finance.debt_test_barrier()',
      );
      await manual(date('13'), minus.id, plus.id, '100');
      const separate = (await dashboard(date('13'))).debtCoverage;
      expect(separate.receivable.numerical).toBe('matched');
      expect(separate.payable.numerical).toBe('difference');
      expect(
        (
          ok(
            await maker(
              prefix +
                '/statements/' +
                direct +
                '?from=' +
                date('01') +
                '&to=' +
                date('13') +
                '&asOf=' +
                date('13'),
            ),
          ) as TicketStatement
        ).complete,
      ).toBe(true);
      const ageChecks = [];
      for (const [days, bucket] of [
        [-1, 'notDue'],
        [0, 'dueToday'],
        [1, 'days1To30'],
        [30, 'days1To30'],
        [31, 'days31To60'],
        [60, 'days31To60'],
        [61, 'over60'],
      ] as const) {
        const cutoff = sql(
          'SELECT (due_date+' +
            String(days) +
            ")::text FROM finance.ticket_open_items WHERE id='" +
            payable +
            "'",
        );
        const coverage = (await dashboard(cutoff)).debtCoverage.payable;
        expect(coverage.ticket).toBe('65.0000');
        for (const [label, value] of Object.entries(coverage.ageing))
          expect(parseFinancialDecimal(value).toFixed(4)).toBe(
            label === bucket ? '65.0000' : '0.0000',
          );
        ageChecks.push({ cutoff, days, bucket, amount: coverage.ticket });
      }
      const oldVersion = (await dashboard(date('07'))).version;
      ok(
        await checker('accounting/accounts/' + plus.id + '/deactivate', 'POST', {
          version: plus.version,
          reason: 'Retired synthetic debtor account',
          targetStatus: 'inactive',
        }),
      );
      const inactive = await dashboard(date('07'));
      expect(inactive.version).not.toBe(oldVersion);
      expect(inactive.debtAccounts?.find((a) => a.id === plus.id)).toMatchObject({
        closing: '100.0000',
        status: 'inactive',
      });
      const nextControl = await createAccount('DAR3', 'trade_receivables', 'asset', true);
      sql(
        "UPDATE accounting.control_account_mappings SET account_id='" +
          nextControl.id +
          "' WHERE company_id='" +
          fixture.company +
          "' AND purpose='trade_receivables' AND scope_qualifier='default'",
      );
      const shifted = await dashboard(date('07'));
      expect(shifted.debtAccounts?.find((a) => a.id === originalAR)?.ticket).toBe('100.0000');
      expect(shifted.debtAccounts?.find((a) => a.id === nextControl.id)?.ticket).toBe('0');
      // Opposing-purpose subtype on an otherwise valid, unused liability demonstrates a classification conflict.
      const conflict = await createAccount('DCON', 'trade_receivables', 'liability', true);
      sql(
        "UPDATE accounting.control_account_mappings SET account_id='" +
          conflict.id +
          "' WHERE company_id='" +
          fixture.company +
          "' AND purpose='trade_payables' AND scope_qualifier='default'",
      );
      const unresolved = await dashboard(date('07'));
      expect(unresolved.debtAccounts?.find((a) => a.id === conflict.id)).toMatchObject({
        side: 'conflict',
        ticket: null,
        difference: null,
      });
      expect(unresolved.totalBalance).toBeNull();
      expect(unresolved.debtCoverage.payable.book).toBeNull();
      expect((await dashboard(date('07'))).debtCoverage.payable.numerical).toBe(
        'classification_conflict',
      );
      // A stored foreign-currency amount and two individually valid large journals retain their exact base totals.
      await manual(date('08'), equity, minus.id, '10', 'USD');
      const fx = raw(minus.id, date('08'), 1);
      expect(fx).toBe('-144.2500');
      sql(
        "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) SELECT '" +
          randomUUID() +
          "',tenant_id,company_id,'USD','MYR',5,'" +
          date('07') +
          "','debt_fixture','approved',true,created_by_user_id,approved_by_user_id,now(),now() FROM config.exchange_rates WHERE company_id='" +
          fixture.company +
          "' LIMIT 1",
      );
      expect(
        (await dashboard(date('08'))).debtAccounts?.find((a) => a.id === minus.id)?.closing,
      ).toBe(fx);
      await manual(date('09'), equity, minus.id, '6000000000000000');
      await manual(date('10'), equity, minus.id, '6000000000000000');
      const wide = raw(minus.id, date('10'), 1);
      expect(wide).toBe('-12000000000000144.2500');
      expect(
        (await dashboard(date('10'))).debtAccounts?.find((a) => a.id === minus.id)?.closing,
      ).toBe(wide);
      expect(
        sql(
          "SELECT has_function_privilege('erp_app_runtime','travel.trade_debt_catalog(uuid,uuid,date)','EXECUTE')",
        ),
      ).toBe('f');
      sql(
        "DELETE FROM platform.role_permissions WHERE role_id IN (SELECT id FROM platform.roles WHERE code IN ('senior_accountant','finance_controller')) AND permission_id IN (SELECT id FROM platform.permissions WHERE code='accounting.ledger.read')",
      );
      expect(await dashboard(date('07'))).toMatchObject({
        debtAccounts: null,
        netAfterPayables: null,
        debtCoverage: {
          receivable: { numerical: 'unavailable', book: null },
          payable: { book: null, difference: null },
        },
      });
      expect(await statement(direct)).toMatchObject({
        companyNumerical: 'unavailable',
        sideCoverage: { book: null },
      });
      process.stdout.write(
        'DEBT_COVERAGE ' +
          JSON.stringify({
            original,
            preserved,
            stages,
            wide,
            fx,
            during,
            atRelease,
            ageChecks,
            separate,
            receipt: coll.id,
            originalAR,
            originalAP,
          }) +
          '\n',
      );
    },
  );

  it.skipIf(process.env.ERP_TEST_CASH_UPGRADE !== '1')(
    'preserves populated cash history through upgrade and reconciles the full book',
    async () => {
      const account = async (
        code: string,
        name: string,
        classification: string,
        subtype: string,
        posting = true,
      ) =>
        (
          ok(
            await checker('accounting/accounts', 'POST', {
              code,
              name,
              classification,
              reportingSubcategory:
                classification === 'expense' ? 'operating_expense' : 'current_asset',
              normalBalance: 'debit',
              accountSubtype: subtype,
              isPostingAccount: posting,
            }),
            201,
          ) as { id: string }
        ).id;
      const extra = await account('CB02', 'Second bank', 'asset', 'bank_account');
      const petty = await account('CB03', 'Petty cash', 'asset', 'petty_cash');
      const group = await account('CB04', 'Bank group', 'asset', 'bank_account', false);
      const misleading = await account('CB05', 'Cash at bank', 'expense', 'bank_account');
      const equity = sql(
        "SELECT id FROM accounting.accounts WHERE company_id='" +
          fixture.company +
          "' AND code='3111'",
      );
      const prior = String(parseInt(year, 10) - 1) + '-12-20';
      const manual = manualJournal(equity);
      await manual(prior, extra, equity, '8000');
      await manual(date('02'), bank, equity, '8000');
      const sold = await post(sale('0000000950001', date('03'), direct, supplier, '150', '100'));
      await post(receipt([{ itemId: sold.id, amount: '150' }], '150', date('04'), direct));
      const payment = await post(
        supplierPayment([{ itemId: await payableFor(sold.id), amount: '60' }], '60', date('05')),
      );
      const a = await allocationFor(payment.id);
      await post(correction(payment.id, [{ allocationId: a.id, amount: '25' }], date('06')));
      sql(
        "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=(SELECT prepared_by FROM travel.ticket_documents WHERE id='" +
          sold.id +
          "') WHERE company_id='" +
          fixture.company +
          "' AND code='CBPRE'",
      );
      const tables = [
        'accounting.accounts',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'finance.ticket_open_items',
        'finance.ticket_receipt_payments',
        'finance.ticket_receipt_allocations',
        'finance.ticket_supplier_allocations',
        'finance.ticket_supplier_corrections',
        'audit.ticketing_events',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const hashes = () =>
        Object.fromEntries(
          tables.map((t) => [
            t,
            sql('SELECT md5(string_agg(to_jsonb(r)::text,chr(10) ORDER BY id)) FROM ' + t + ' r'),
          ]),
        );
      const before = hashes();
      expect((await dashboard(date('02'))).cashBankBalance).toBe('8000.0000');
      if (!child?.connected) throw Error('Missing isolated upgrade fixture');
      const reply = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await reply)[0]).toEqual({ upgraded: true });
      const preserved = hashes();
      expect(preserved).toEqual(before);
      expect(
        sql(
          'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        ),
      ).toBe('37');
      const asOf = await dashboard(date('02'));
      expect(asOf.cashBankBalance).toBe('16000.0000');
      expect(asOf.cashAccounts.find((x) => x.id === extra)).toMatchObject({
        opening: '8000.0000',
        debit: '0.0000',
        balance: '8000.0000',
        mapped: false,
      });
      expect(
        sql("SELECT has_posted_activity FROM accounting.accounts WHERE id='" + extra + "'"),
      ).toBe('t');
      const lockCheck = sql(
        "DO $probe$ BEGIN UPDATE accounting.accounts SET account_subtype='other' WHERE id='" +
          extra +
          "'; RAISE EXCEPTION 'Expected first-posting protection'; EXCEPTION WHEN check_violation THEN IF SQLERRM <> 'POSTED_ACCOUNT_STRUCTURE_IMMUTABLE' THEN RAISE; END IF; END $probe$; SELECT account_subtype FROM accounting.accounts WHERE id='" +
          extra +
          "'",
      );
      expect(lockCheck).toBe('bank_account');
      expect(asOf.cashAccounts.map((x) => x.id)).not.toContain(group);
      expect(asOf.cashAccounts.map((x) => x.id)).not.toContain(misleading);
      const after = await dashboard(date('06'));
      expect(after).toMatchObject({
        cashBankBalance: '16115.0000',
        customerReceivables: '0',
        outstandingPayables: '65.0000',
      });
      expect(after.cashAccounts.find((x) => x.id === bank)?.correction).toBe('25.0000');
      await manual(date('08'), petty, extra, '9000');
      const moved = await dashboard(date('08'));
      expect(moved.sales).toEqual(after.sales);
      expect(moved.cashBankBalance).toBe(after.cashBankBalance);
      expect(moved.cashAccounts.find((x) => x.id === extra)?.balance).toBe('-1000.0000');
      expect(moved.cashAccounts.find((x) => x.id === petty)?.balance).toBe('9000.0000');
      await manual(date('09'), extra, equity, '10', 'USD');
      const fx = await dashboard(date('09'));
      expect(fx.cashAccounts.find((x) => x.id === extra)?.balance).toBe('-955.7500');
      sql(
        "INSERT INTO config.exchange_rates(id,tenant_id,company_id,source_currency_code,target_currency_code,rate,effective_date,source,status,is_immutable,created_by_user_id,approved_by_user_id,approved_at,updated_at) SELECT '" +
          randomUUID() +
          "',tenant_id,company_id,'USD','MYR',5,'" +
          date('08') +
          "','fixture_later','approved',true,created_by_user_id,approved_by_user_id,now(),now() FROM config.exchange_rates WHERE company_id='" +
          fixture.company +
          "' LIMIT 1",
      );
      expect((await dashboard(date('09'))).cashBankBalance).toBe(fx.cashBankBalance);
      const book =
        'accounting/ledger/management?view=cash-book&from=' +
        date('01') +
        '&to=' +
        date('31') +
        '&limit=1';
      const first = ok(await maker(book)) as { nextCursor: string; cashClosing: string };
      expect(first.cashClosing).toBe('16159.2500');
      expect(first.nextCursor).toBeTruthy();
      await account('CB06', 'New cash at counter', 'asset', 'cash_in_hand');
      expectCode(
        await maker(book + '&cursor=' + encodeURIComponent(first.nextCursor)),
        409,
        'STALE_LEDGER_CURSOR',
      );
      expect((await dashboard(date('09'))).version).not.toBe(fx.version);
      const byDate = await dashboard(date('09'));
      sql(
        "UPDATE config.ticketing_cash_accounts SET effective_from='" +
          date('15') +
          "' WHERE company_id='" +
          fixture.company +
          "'",
      );
      const futureMapped = await dashboard(date('09'));
      expect(futureMapped.cashBankBalance).toBe(byDate.cashBankBalance);
      expect(futureMapped.cashAccounts.every((row) => !row.mapped)).toBe(true);
      sql("DELETE FROM config.ticketing_cash_accounts WHERE company_id='" + fixture.company + "'");
      const unmapped = await dashboard(date('09'));
      expect(unmapped.cashBankBalance).toBe(fx.cashBankBalance);
      expect(unmapped.cashAccounts.every((row) => !row.mapped)).toBe(true);
      expect((ok(await maker(prefix + '/lookups')) as TicketLookups).accounts).toHaveLength(0);
      await manual(date('10'), extra, equity, '6000000000000000');
      await manual(date('11'), extra, equity, '6000000000000000');
      const big = await dashboard(date('11'));
      expect(big.cashBankBalance).toBe('12000000000016159.2500');
      const gl = sql(
        "SELECT sum(l.base_debit-l.base_credit)::text FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id WHERE l.company_id='" +
          fixture.company +
          "' AND l.account_id IN ('" +
          [cash, bank, extra, petty].join("','") +
          "') AND j.accounting_date<='" +
          date('11') +
          "'",
      );
      expect(big.cashBankBalance).toBe(gl);
      expect((ok(await maker(book)) as { cashClosing: string }).cashClosing).toBe(gl);
      const denied = ok(
        await (
          await session('reader', false)
        )(
          prefix +
            '/reports/dashboard?asOf=' +
            date('11') +
            '&from=' +
            date('01') +
            '&to=' +
            date('11'),
        ),
      ) as TicketDashboard;
      expect(denied).toMatchObject({
        cashBankBalance: null,
        cashAccounts: [],
        netAfterPayables: null,
        totalBalance: null,
      });
      expect(
        sql(
          "SELECT has_function_privilege('erp_app_runtime','travel.ticket_dashboard(uuid,uuid,date,date,date,boolean)','EXECUTE')",
        ),
      ).toBe('f');
      expect(
        sql(
          "BEGIN; SET LOCAL app.current_scope_level='branch'; SET LOCAL app.current_tenant_id='" +
            fixture.tenant +
            "'; SET LOCAL app.current_company_id='" +
            fixture.company +
            "'; SELECT count(*) FROM accounting.cash_book_accounts('" +
            fixture.tenant +
            "','" +
            fixture.company +
            "'); ROLLBACK;",
          'erp_app_runtime',
        ),
      ).toBe('0');
      const foreignLedger = await maker(
        'accounting/ledger/account?accountId=' +
          extra +
          '&from=' +
          date('01') +
          '&to=' +
          date('11'),
        'GET',
        undefined,
        fixture.second,
      );
      expectCode(foreignLedger, 404, 'ACCOUNT_NOT_FOUND');
      expect(foreignLedger.data).not.toHaveProperty('totals');
      sql(
        "UPDATE accounting.control_account_mappings SET status='inactive' WHERE company_id='" +
          fixture.company +
          "' AND purpose='trade_payables'",
      );
      const partialCoverage = await dashboard(date('11'));
      expect(partialCoverage).toMatchObject({
        cashBankBalance: gl,
        configured: false,
        totalBalance: null,
        netAfterPayables: null,
      });
      sql(
        "DELETE FROM platform.role_permissions WHERE role_id IN (SELECT id FROM platform.roles WHERE code IN ('senior_accountant','finance_controller')) AND permission_id IN (SELECT id FROM platform.permissions WHERE code='accounting.ledger.read')",
      );
      expect(await dashboard(date('11'))).toMatchObject({
        cashAccounts: [],
        cashBankBalance: null,
        totalBalance: null,
        netAfterPayables: null,
      });
      expectCode(await maker(book), 403, 'INSUFFICIENT_PERMISSIONS');
      process.stdout.write(
        'CASH_COVERAGE ' +
          JSON.stringify({
            before,
            after: preserved,
            preservedAtUpgrade: true,
            primary: asOf.cashAccounts,
            afterCorrection: after.cashBankBalance,
            afterTransfer: moved.cashBankBalance,
            afterFx: fx.cashBankBalance,
            wideAggregate: gl,
          }) +
          '\n',
      );
    },
  );

  it.skipIf(process.env.ERP_TEST_CORRECTION_UPGRADE !== '1')(
    'upgrades the populated supplier payment release and corrects an original allocation',
    async () => {
      const count = () =>
        sql(
          'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        );
      expect(count()).toBe('35');
      const saleIds: string[] = [];
      for (const n of ['0000000882451', '0000000882452', '0000000882453'])
        saleIds.push((await post(sale(n, date('02'), direct, supplier, '150', '100'))).id);
      await post(
        receipt(
          saleIds.map((itemId) => ({ itemId, amount: '150' })),
          '450',
          date('03'),
          direct,
        ),
      );
      const [fullItem, partialItem] = saleIds;
      if (!fullItem || !partialItem) throw Error('Expected full and partial historic items');
      const paid = await post(
        supplierPayment(
          [
            { itemId: await payableFor(fullItem), amount: '100' },
            { itemId: await payableFor(partialItem), amount: '40' },
          ],
          '140',
          date('04'),
        ),
      );
      const tables = [
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'finance.ticket_open_items',
        'finance.ticket_supplier_allocations',
        'finance.ticket_receipt_allocations',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'audit.financial_posting_events',
        'audit.ticketing_events',
        'integration.outbox_events',
      ];
      const hashes = () =>
        tables.map((n) =>
          sql(
            "SELECT md5(string_agg((to_jsonb(r)-'original_payment_id')::text,chr(10) ORDER BY r.id)) FROM " +
              n +
              ' r',
          ),
        );
      const original = hashes();
      if (!child?.connected) throw Error('Missing owned fixture IPC');
      const upgraded = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await upgraded)[0]).toEqual({ upgraded: true });
      expect(count()).toBe('36');
      expect(
        sql(
          "SELECT count(*) FROM pg_constraint WHERE conrelid='finance.ticket_supplier_corrections'::regclass AND contype='f'",
        ),
      ).toBe('3');
      expect(
        sql(
          "SELECT count(*) FROM pg_trigger WHERE tgrelid='finance.ticket_supplier_corrections'::regclass AND NOT tgisinternal AND tgname IN ('ticketing_immutable','ticketing_no_truncate')",
        ),
      ).toBe('2');
      expect(
        sql(
          "SELECT NOT has_function_privilege('erp_app_runtime','travel.ticket_supplier_capacity(uuid,uuid,uuid,numeric,date)','EXECUTE')",
        ),
      ).toBe('t');
      expect(hashes()).toEqual(original);
      expect(sql('SELECT count(*) FROM finance.ticket_supplier_corrections')).toBe('0');
      expect(
        sql(
          "SELECT relrowsecurity AND relforcerowsecurity AND NOT has_table_privilege('erp_app_runtime',oid,'INSERT,UPDATE,DELETE') FROM pg_class WHERE oid='finance.ticket_supplier_corrections'::regclass",
        ),
      ).toBe('t');
      sql(
        "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.code='senior_accountant' AND r.is_system AND p.code='travel.ticketing.correct' ON CONFLICT DO NOTHING",
      );
      const d = ok(await maker(document(paid.id))) as TicketDetail;
      const a = d.correctable?.find((v) => v.amount === '100.0000');
      if (!a) throw Error('Missing historic allocation');
      for (const [day, amt] of [
        ['06', '25'],
        ['07', '75'],
      ] as const)
        await post(correction(paid.id, [{ allocationId: a.id, amount: amt }], date(day)));
      expect((await dashboard(date('05'))).outstandingPayables).toBe('160.0000');
      expect((await dashboard(date('06'))).outstandingPayables).toBe('185.0000');
      expect((await dashboard(date('07'))).outstandingPayables).toBe('260.0000');
      expect(
        sql(
          'SELECT array_agg(amount ORDER BY accounting_date)::text FROM finance.ticket_supplier_corrections',
        ),
      ).toBe('{25.0000,75.0000}');
    },
  );

  it.skipIf(process.env.ERP_TEST_SUPPLIER_PERIODS !== '1')(
    'corrects a closed-period supplier payment only in a permitted following period',
    async () => {
      const s = await post(sale('0000000882493', date('01'), direct, supplier, '100', '75'));
      await post(receipt([{ itemId: s.id, amount: '100' }], '100', date('02'), direct));
      const paid = await post(
        supplierPayment([{ itemId: await payableFor(s.id), amount: '75' }], '75', date('03')),
      );
      const a = await allocationFor(paid.id);
      sql(
        "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=(SELECT prepared_by FROM travel.ticket_documents WHERE id='" +
          s.id +
          "') WHERE company_id='" +
          fixture.company +
          "' AND period_number=1",
      );
      const within = await prepare(
        correction(paid.id, [{ allocationId: a.id, amount: '25' }], date('04')),
      );
      expectCode(
        await maker(document(within.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'POSTING_PERIOD_NOT_OPEN',
      );
      expect(
        (await post(correction(paid.id, [{ allocationId: a.id, amount: '25' }], date('15'))))
          .journalId,
      ).toBeTruthy();
    },
  );

  describe.runIf(process.env.ERP_TEST_SUPPLIER_PERIODS === '1')('supplier period isolation', () => {
    beforeAll(async () => {
      // The correction scenario permanently locks period 1. Never reopen it
      // or reuse its ledger for the next scenario's initial sale.
      const firstPeriod = sql(
        "SELECT status FROM accounting.accounting_periods WHERE company_id='" +
          fixture.company +
          "' AND period_number=1",
      );
      if (firstPeriod === 'hard_locked') {
        await stopFixture();
        await startFixture();
      }
    }, fixtureSetupTimeoutMs);
    it('pays an earlier locked period obligation only from an open payment period', async () => {
      const sold = await post(sale('0000000889012', date('02'), direct, supplier, '200', '100'));
      await post(receipt([{ itemId: sold.id, amount: '200' }], '200', date('03'), direct));
      const item = (
        ok(await maker(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[]
      ).find((i) => i.documentId === sold.id);
      if (!item) throw Error('Missing original obligation');
      sql(
        "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now(),locked_by_user_id=(SELECT prepared_by FROM travel.ticket_documents WHERE id='" +
          sold.id +
          "') WHERE company_id='" +
          fixture.company +
          "' AND period_number=1;",
      );
      const closed = await prepare(
        supplierPayment([{ itemId: item.id, amount: '100' }], '100', date('04')),
      );
      expectCode(
        await maker(document(closed.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'POSTING_PERIOD_NOT_OPEN',
      );
      const paid = await post(
        supplierPayment([{ itemId: item.id, amount: '100' }], '100', date('15')),
      );
      expect(paid.journalId).toBeTruthy();
      expect(
        (ok(await maker(prefix + '/supplier-items/' + supplier)) as SupplierPayableItem[]).some(
          (i) => i.id === item.id,
        ),
      ).toBe(false);
    });
  });

  it.skipIf(process.env.ERP_TEST_EXCEPTION_UPGRADE !== '1')(
    'upgrades populated migration 45 without changing financial records',
    async () => {
      const history = () =>
        sql(
          "SELECT migration_name || ':' || checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name",
        ).split(/\r?\n/);
      const old = history();
      expect(old).toHaveLength(45);
      expect(old.at(-1)).toMatch(/^20261205020000_daily_ticket_issuance:/);
      const sold = await post(
        sale('0010000998845', date('10'), customer, supplier, '1200', '1000'),
      );
      await post(receipt([{ itemId: sold.id, amount: '700' }], '700', date('11')));
      const tables = [
        'travel.ticket_documents',
        'travel.ticket_revisions',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'accounting.journal_entries',
        'accounting.journal_lines',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const snapshot = (legacy = false) =>
        tables.map((name) => {
          // Confirmed ticket posting adds this flag. Every existing document must remain non-direct.
          const row =
            legacy && name === 'travel.ticket_documents'
              ? `('{"direct_posting":false}'::jsonb || to_jsonb(r))`
              : 'to_jsonb(r)';
          return sql(
            `SELECT count(*) || ':' || md5(coalesce(string_agg(${row}::text,chr(10) ORDER BY r.id),'')) FROM ${name} r`,
          );
        });
      const before = snapshot(true);
      expect(before.every((table) => !table.startsWith('0:'))).toBe(true);
      const preparedUpgrade = process.env.ERP_TEST_PREPARED_EXCEPTION_UPGRADE;
      if (preparedUpgrade) {
        if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(preparedUpgrade))
          throw new Error('Prepared upgrade callback must use loopback');
        const response = await fetch(preparedUpgrade, {
          method: 'POST',
          headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' },
          signal: AbortSignal.timeout(240_000),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ upgraded: true });
      } else {
        if (!child?.connected) throw Error('Missing owned fixture IPC');
        const reply = once(child, 'message');
        child.send('deploy-current-migrations');
        expect((await reply)[0]).toEqual({ upgraded: true });
      }
      const all = history();
      expect(all.slice(0, 45)).toEqual(old);
      expect(all.slice(45).length).toBeGreaterThan(0);
      expect(all.some((row) => row.startsWith('20261205030000_exception_management:'))).toBe(true);
      expect(snapshot()).toEqual(before);
      const manager = await session('developer');
      const req = createRequire(resolve('package.json'));
      const { ExceptionScanWorkerService } = req(
        resolve('apps/worker/dist/exception-scan-worker.service.js'),
      ) as typeof ExceptionWorkerModule;
      const ownedAuth = req(resolve('tests/browser/auth-fixture.mjs')) as { password: string };
      const worker = new ExceptionScanWorkerService({ WORKER_MODE: 'active', NODE_ENV: 'test' });
      const previousRelay = process.env.ERP_EXCEPTION_SCAN_RELAY;
      process.env.ERP_EXCEPTION_SCAN_RELAY = JSON.stringify({
        apiOrigin: fixture.api,
        authOrigin: fixture.auth,
        publishableKey: 'local-fixture-publishable-only',
        email: 'developer@workspace.example.invalid',
        password: ownedAuth.password,
        tenantId: fixture.tenant,
        companyId: fixture.company,
        intervalSeconds: 30,
      });
      try {
        worker.onModuleInit();
        await expect
          .poll(
            async () => {
              const balances = ok(await manager('operations/exceptions?view=all&pageSize=100')) as {
                items: { amount: string | null; sourceCondition: string }[];
              };
              return balances.items.some(
                (item) =>
                  item.amount !== null &&
                  compareDecimals(item.amount, '500') === 0 &&
                  item.sourceCondition === 'active',
              );
            },
            { timeout: 40000, interval: 1500 },
          )
          .toBe(true);
      } finally {
        worker.onModuleDestroy();
        if (previousRelay === undefined) delete process.env.ERP_EXCEPTION_SCAN_RELAY;
        else process.env.ERP_EXCEPTION_SCAN_RELAY = previousRelay;
      }
      expect(snapshot()).toEqual(before);
      const inbox = 'operations/exceptions';
      const found = (
        ok(await manager(inbox + '?category=receivables')) as ExceptionPage
      ).items.find((item) => item.amount !== null && compareDecimals(item.amount, '500') === 0);
      if (!found) throw Error('Missing the migrated customer balance case');
      const path = inbox + '/' + found.id;
      const future = new Date(Date.now() + 86_400_000).toISOString();
      let task = ok(
        await maker(path, 'PATCH', {
          action: 'claim',
          expectedVersion: found.version,
          deadline: future,
        }),
      ) as ExceptionDetail;
      task = ok(
        await maker(path, 'PATCH', {
          action: 'snooze',
          expectedVersion: task.version,
          snoozedUntil: future,
          note: 'Waiting for the supporting source record',
        }),
      ) as ExceptionDetail;
      expect(task.activity.some((entry) => entry.action === 'snooze')).toBe(true);

      // Move only the disposable task's timing across expiry. The ordinary
      // authenticated scan still owns detection, persistence and deduplication.
      const scope = "tenant_id='" + fixture.tenant + "' AND company_id='" + fixture.company + "'";
      sql(
        "UPDATE business.exception_cases SET snoozed_until=now()-interval '1 second', " +
          "deadline=now()-interval '1 day' WHERE " +
          scope +
          " AND id='" +
          found.id +
          "'",
      );
      const reminders = () =>
        sql(
          "SELECT kind || ':' || count(*) FROM business.exception_reminders WHERE " +
            scope +
            " AND case_id='" +
            found.id +
            "' GROUP BY kind ORDER BY kind",
        ).split(/\r?\n/);
      const scan = async () => ok(await manager(inbox + '/scan', 'POST', {}), 201);
      await scan();
      const firstReminders = reminders();
      expect(firstReminders).toEqual(
        expect.arrayContaining(['snooze_expired:1', 'task_overdue:1']),
      );
      await scan();
      expect(reminders()).toEqual(firstReminders);
      const summary = ok(await maker(inbox + '/summary')) as {
        reminders: { type: string; count: number }[];
      };
      expect(summary.reminders).toEqual(
        expect.arrayContaining([
          { type: 'snooze_expired', count: 1 },
          { type: 'task_overdue', count: 1 },
        ]),
      );

      task = ok(await maker(path)) as ExceptionDetail;
      const requested = ok(
        await maker(path, 'PATCH', {
          action: 'request_verification',
          expectedVersion: task.version,
        }),
      ) as ExceptionDetail;
      expectCode(
        await manager(path, 'PATCH', { action: 'resolve', expectedVersion: requested.version }),
        409,
        'EXCEPTION_SOURCE_ACTIVE',
      );
      expect(ok(await manager(path))).toMatchObject({
        status: 'awaiting_verification',
        sourceCondition: 'active',
        disposition: null,
        version: requested.version,
      });
      await scan();
      expect(reminders()).toContain('verification_due:1');
      await scan();
      expect(reminders()).toContain('verification_due:1');
      expect(snapshot()).toEqual(before);
    },
    // Allow the owned migration replay (up to 240s) and the 40s worker check to finish.
    300_000,
  );

  it.runIf(
    process.env.ERP_TEST_EXCEPTIONS === '1' && process.env.ERP_TEST_EXCEPTION_DISPOSITION === '1',
  )(
    'revalidates acceptance against committed evidence and separates closure dispositions',
    async () => {
      const inbox = 'operations/exceptions';
      const manager = await session('developer');
      const withoutMfa = await session('developer', false);
      const riskSale = await post(
        sale('0010000998871', date('10'), customer, supplier, '1200', '80'),
      );
      const clearedSale = await post(
        sale('0010000998872', date('10'), customer, supplier, '240', '80'),
      );
      const cancelledSale = await post(
        sale('0010000998873', date('10'), customer, supplier, '360', '80'),
      );
      const evidenceTables = [
        'accounting.journal_entries',
        'accounting.journal_lines',
        'accounting.document_number_counters',
        'accounting.company_ledger_versions',
        'accounting.posting_authorizations',
        'finance.ticket_open_items',
        'finance.ticket_receipt_allocations',
        'finance.ticket_supplier_allocations',
        'finance.ticket_supplier_corrections',
        'audit.financial_posting_events',
        'integration.outbox_events',
      ];
      const books = () =>
        sql(
          'SELECT jsonb_build_array(' +
            evidenceTables
              .map(
                (table) =>
                  "(SELECT count(*)||':'||md5(coalesce(string_agg(to_jsonb(row)::text,chr(10) ORDER BY to_jsonb(row)::text),'')) FROM " +
                  table +
                  ' row)',
              )
              .join(',') +
            ')',
        );
      const documentNumber = async (sold: Result) => {
        const { document: posted } = ok(await maker(document(sold.id))) as TicketDetail;
        if (!posted.documentNumber) throw Error('Expected the posted document number');
        return posted.documentNumber;
      };
      const riskNumber = await documentNumber(riskSale);
      const clearedNumber = await documentNumber(clearedSale);
      const cancelledNumber = await documentNumber(cancelledSale);
      const beforeScan = books();
      let scan: ExceptionScanResult | undefined;
      for (let page = 0; page < 128; page++) {
        scan = ok(await manager(inbox + '/scan', 'POST', {}), 201) as ExceptionScanResult;
        if (!scan.more) break;
      }
      expect(scan?.more).toBe(false);
      expect(books()).toBe(beforeScan);

      const find = async (number: string) => {
        const { items } = ok(
          await maker(inbox + '?category=receivables&search=' + encodeURIComponent(number)),
        ) as ExceptionPage;
        expect(items).toHaveLength(1);
        const entry = items[0];
        if (!entry) throw Error('Expected an authorized posted sale exception');
        return entry;
      };
      const riskCase = await find(riskNumber);
      const clearedCase = await find(clearedNumber);
      const cancelledCase = await find(cancelledNumber);
      expect(riskCase).toMatchObject({
        sourceReference: riskNumber,
        sourcePath: '/ticketing/' + riskSale.id,
        sourceLinkKind: 'record',
        disposition: null,
        reassignmentRequired: false,
      });
      expect(riskCase.sourceId).toBe(riskSale.id);

      const riskPath = inbox + '/' + riskCase.id;
      const claim = ok(
        await checker(riskPath, 'PATCH', { action: 'claim', expectedVersion: riskCase.version }),
      ) as ExceptionDetail;
      const review = ok(
        await checker(riskPath, 'PATCH', {
          action: 'request_verification',
          expectedVersion: claim.version,
        }),
      ) as ExceptionDetail;
      expect(review).toMatchObject({
        evidenceKind: 'customer_debt',
        expected: '1200.0000',
        observed: '0.0000',
        difference: '1200.0000',
      });
      const decision = {
        action: 'accept_risk',
        expectedVersion: review.version,
        note: 'Finance approved a documented collection exception',
      };
      if (!review.assigneeId) throw Error('Expected an assigned reviewer');
      const scopedReviewerGrant =
        'SELECT a.id FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id ' +
        "WHERE r.code='finance_controller' AND a.status='active' AND a.tenant_id='" +
        fixture.tenant +
        "' AND a.company_id='" +
        fixture.company +
        "' AND a.user_id='" +
        review.assigneeId +
        "'";
      const reviewerGrantId = sql(scopedReviewerGrant);
      expect(reviewerGrantId).toMatch(/^[a-f0-9-]{36}$/);
      sql(
        "UPDATE platform.role_assignments SET status='revoked',revoked_at=now() WHERE id='" +
          reviewerGrantId +
          "'",
      );
      try {
        expectCode(await checker(riskPath), 404, 'EXCEPTION_NOT_FOUND');
        expect(ok(await manager(riskPath))).toMatchObject({
          reassignmentRequired: true,
          assigneeName: null,
        });
        expect(
          ok(
            await manager(
              inbox +
                '?view=unassigned&category=receivables&search=' +
                encodeURIComponent(riskNumber),
            ),
          ),
        ).toMatchObject({
          total: 1,
          items: [{ id: riskCase.id, reassignmentRequired: true }],
        });
        expectCode(await checker(riskPath, 'PATCH', decision), 404, 'EXCEPTION_NOT_FOUND');
      } finally {
        sql(
          "UPDATE platform.role_assignments SET status='active',revoked_at=NULL WHERE id='" +
            reviewerGrantId +
            "'",
        );
      }
      expectCode(await checker(riskPath, 'PATCH', decision), 409, 'EXCEPTION_INVALID_TRANSITION');
      expectCode(await withoutMfa(riskPath, 'PATCH', decision), 403, 'MFA_ASSURANCE_REQUIRED');
      expect(books()).toBe(beforeScan);

      await post(receipt([{ itemId: riskSale.id, amount: '700' }], '700'));
      const afterPartial = books();
      expectCode(await manager(riskPath, 'PATCH', decision), 409, 'EXCEPTION_RISK_CHANGED');
      const renewed = ok(await manager(riskPath)) as ExceptionDetail;
      expect(renewed).toMatchObject({
        status: 'awaiting_verification',
        disposition: null,
        sourceCondition: 'active',
        expected: '1200.0000',
        observed: '700.0000',
        difference: '500.0000',
      });
      expect(renewed.version).toBeGreaterThan(review.version);
      expect(renewed.activity.some((event) => event.action === 'accept_risk')).toBe(false);
      expectCode(await manager(riskPath, 'PATCH', decision), 409, 'EXCEPTION_VERSION_CHANGED');
      const accepted = ok(
        await manager(riskPath, 'PATCH', { ...decision, expectedVersion: renewed.version }),
      ) as ExceptionDetail;
      expect(accepted).toMatchObject({
        status: 'resolved',
        disposition: 'accepted_risk',
        sourceCondition: 'active',
        difference: '500.0000',
      });
      expect(accepted.activity).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: 'accept_risk', note: decision.note }),
        ]),
      );
      expect(books()).toBe(afterPartial);

      const activeCase = async (entry: typeof riskCase) => {
        const path = inbox + '/' + entry.id;
        const assigned = ok(
          await maker(path, 'PATCH', { action: 'claim', expectedVersion: entry.version }),
        ) as ExceptionDetail;
        return ok(
          await maker(path, 'PATCH', {
            action: 'request_verification',
            expectedVersion: assigned.version,
          }),
        ) as ExceptionDetail;
      };
      const verifiedWork = await activeCase(clearedCase);
      await post(receipt([{ itemId: clearedSale.id, amount: '240' }], '240'));
      await post(receipt([{ itemId: cancelledSale.id, amount: '360' }], '360'));
      const afterCollection = books();
      const verified = ok(
        await manager(inbox + '/' + clearedCase.id, 'PATCH', {
          action: 'resolve',
          expectedVersion: verifiedWork.version,
        }),
      ) as ExceptionDetail;
      expect(verified).toMatchObject({ disposition: 'verified', sourceCondition: 'cleared' });
      for (let page = 0; page < 128; page++) {
        scan = ok(await manager(inbox + '/scan', 'POST', {}), 201) as ExceptionScanResult;
        if (!scan.more) break;
      }
      expect(scan?.more).toBe(false);
      const checkedCancelled = ok(await manager(inbox + '/' + cancelledCase.id)) as ExceptionDetail;
      expect(checkedCancelled.sourceCondition).toBe('cleared');
      expect(
        ok(
          await manager(inbox + '/' + cancelledCase.id, 'PATCH', {
            action: 'cancel',
            expectedVersion: checkedCancelled.version,
            note: 'Close the duplicate administrative follow up',
          }),
        ),
      ).toMatchObject({ disposition: 'cancelled', sourceCondition: 'cleared' });

      expect(ok(await manager(inbox + '/summary'))).toMatchObject({
        resolvedToday: 1,
        acceptedRiskToday: 1,
        cancelledToday: 1,
      });
      for (const [disposition, entry, condition] of [
        ['verified', clearedCase, 'cleared'],
        ['accepted_risk', riskCase, 'active'],
        ['cancelled', cancelledCase, 'cleared'],
      ] as const) {
        const filter = '?view=resolved&closedToday=true&disposition=' + disposition;
        expect(ok(await manager(inbox + filter))).toMatchObject({
          total: 1,
          items: [
            expect.objectContaining({ id: entry.id, disposition, sourceCondition: condition }),
          ],
        });
      }
      expect(ok(await manager(inbox + '?resolvedToday=true'))).toMatchObject({
        total: 1,
        items: [expect.objectContaining({ id: clearedCase.id, disposition: 'verified' })],
      });
      const csvFilter = '?view=resolved&disposition=accepted_risk&search=Accepted%20risk';
      const { csv, count } = ok(await manager(inbox + '/export' + csvFilter)) as ExceptionExport;
      expect(count).toBe(1);
      for (const cell of [
        'Closure disposition',
        'Source document reference',
        riskNumber,
        'Accepted risk',
        'Active source requiring follow-up',
      ]) {
        expect(csv).toContain('"' + cell + '"');
      }
      expect((await checker(inbox + '/export' + csvFilter)).status).toBe(403);
      expectCode(
        await manager(riskPath, 'GET', undefined, fixture.second),
        404,
        'EXCEPTION_NOT_FOUND',
      );
      expect(books()).toBe(afterCollection);
    },
  );

  it.runIf(process.env.ERP_TEST_EXCEPTIONS === '1' && process.env.ERP_TEST_SABRE_ENS === '1')(
    'tracks verified Sabre ENS issuance until an authorized original sale link',
    async () => {
      const ens = prefix + '/sabre/ens';
      const inbox = 'operations/exceptions';
      const manager = await session('developer');
      const saleDraft = sale('0090000019511', date('16'), direct, supplier, '100', '80');
      saleDraft.pnr = 'ENDIR1';
      const line = saleDraft.lines[0];
      if (!line) throw Error('Expected issued ticket line');
      line.issuer = '009';
      const sold = await post(saleDraft);
      const financialSnapshot = accountingCounts();
      const list = async (staff: Request, company?: string) =>
        (
          ok(
            await staff(inbox + '?category=ticketing&pageSize=100', 'GET', undefined, company),
          ) as ExceptionPage
        ).items.filter((item) => item.sourceType === 'sabre-ens');
      const scan = async () =>
        ok(await maker(inbox + '/scan', 'POST', {}), 201) as ExceptionScanResult;
      await scan();
      expect(await list(maker)).toEqual([]);

      const notification = {
        messageId: 'inbox-ens-' + randomUUID(),
        subscriptionId: '01937000-0000-7000-8005-000000000101',
        subscriberPcc: 'T9ST',
        ownerPcc: 'T9ST',
        references: ['ENDIR1'],
      };
      expectCode(
        await maker(ens + '/notify', 'POST', { ...notification, ownerPcc: 'FAKE' }),
        403,
        'SABRE_ENS_SCOPE_DENIED',
      );
      expect((await manager(ens + '/notify', 'POST', notification)).status).toBe(403);
      expect((await maker(ens + '/notify', 'POST', notification, fixture.second)).status).toBe(403);
      for (const delivery of [
        notification,
        notification,
        { ...notification, messageId: 'inbox-ens-' + randomUUID() },
        { ...notification, messageId: 'inbox-ens-' + randomUUID(), references: ['DENIED'] },
      ]) {
        ok(await maker(ens + '/notify', 'POST', delivery), 202);
      }
      for (let index = 0; index < 3; index++) {
        ok(await maker(ens + '/process', 'POST', {}));
      }
      const readQueue = async () => ok(await maker(ens + '/status')) as SabreEnsQueue;
      await expect.poll(async () => (await readQueue()).failed).toBe(1);
      const queue = await readQueue();
      expect(queue.items.filter((item) => item.reference === 'ENDIR1')).toHaveLength(1);
      const observed = queue.items.find((item) => item.reference === 'ENDIR1');
      if (!observed) throw Error('Expected the locally verified issuance observation');
      expect(observed.customer).toMatchObject({ id: direct, kind: 'direct' });
      expect(
        sql(`
        SELECT string_agg(status || ':' || total,',' ORDER BY status)
        FROM (SELECT status,count(*) AS total FROM integration.sabre_ens_events
              WHERE company_id='${fixture.company}' AND pcc='T9ST' GROUP BY status) events
      `),
      ).toBe('confirmed:1,duplicate:1,failed:1');

      const scanned = await Promise.all([scan(), scan()]);
      expect(scanned.some((page) => page.state !== 'busy')).toBe(true);
      const entries = await list(maker);
      expect(entries).toHaveLength(1);
      expect(await list(manager)).toEqual([]);
      expect(await list(manager, fixture.second)).toEqual([]);
      const item = entries[0];
      if (!item) throw Error('Expected an ENS exception');
      expect(item).toMatchObject({ sourceCondition: 'active', sourcePath: '/ticketing/sabre' });
      expect(item.sourceRevision).toContain(observed.observationId);
      expect(JSON.stringify(item)).not.toContain('ENDIR1');
      expect((await manager(inbox + '/' + item.id)).status).toBe(404);
      expect((await manager(inbox + '/' + item.id, 'GET', undefined, fixture.second)).status).toBe(
        404,
      );
      const failures = (
        ok(await maker(inbox + '?category=integrations&pageSize=100')) as ExceptionPage
      ).items;
      expect(failures.filter((entry) => entry.sourceType === 'sabre-ens')).toEqual([
        expect.objectContaining({
          title: 'Sabre ENS processing failed',
          sourceCondition: 'active',
        }),
      ]);
      const comparison = ok(
        await maker(prefix + '/sabre/' + observed.observationId),
      ) as SabreDetail;
      expect(comparison.linkedSaleId).toBeNull();
      expect(comparison.candidates).toContainEqual(
        expect.objectContaining({ id: sold.id, exact: true, status: 'posted' }),
      );
      expect(accountingCounts()).toBe(financialSnapshot);

      const eventId = item.sourceId;
      expect(eventId).toMatch(/^[a-f0-9-]{36}$/);
      const validation = sql(
        "SELECT evidence FROM integration.sabre_ens_events WHERE id='" + eventId + "'",
      );
      expect(validation).toMatch(/^[a-f0-9]{64}$/);
      try {
        // Simulate a provider observation losing its usable issuance evidence.
        sql(
          "UPDATE integration.sabre_ens_events SET status='unticketed',observation_id=NULL,evidence=NULL WHERE id='" +
            eventId +
            "'",
        );
        await scan();
        expect(ok(await maker(inbox + '/' + item.id))).toMatchObject({
          sourceCondition: 'unavailable',
          status: 'open',
        });
      } finally {
        sql(
          "UPDATE integration.sabre_ens_events SET status='confirmed',observation_id='" +
            observed.observationId +
            "',evidence='" +
            validation +
            "' WHERE id='" +
            eventId +
            "'",
        );
      }

      ok(
        await maker(prefix + '/sabre/' + observed.observationId + '/link', 'POST', {
          documentId: sold.id,
        }),
      );
      await scan();
      const checked = ok(await maker(inbox + '/' + item.id)) as ExceptionDetail;
      expect(checked).toMatchObject({
        sourceCondition: 'cleared',
        status: 'awaiting_verification',
      });
      expect(checked.activity.some((event) => event.action === 'source_cleared')).toBe(true);
      expect(accountingCounts()).toBe(financialSnapshot);
    },
  );

  it.runIf(process.env.ERP_TEST_EXCEPTIONS === '1' && process.env.ERP_TEST_SABRE_IUR === '1')(
    'tracks authorized IUR billing selection and a posted sale independently',
    async () => {
      const iur = prefix + '/iur';
      const inbox = 'operations/exceptions';
      const manager = await session('developer');
      const received = async () => ok(await maker(iur)) as IurPage;
      // The worker processes seven files (including a duplicate) asynchronously.
      await expect.poll(async () => (await received()).items.length, { timeout: 15_000 }).toBe(6);
      const archived = await received();
      const known = archived.items.filter((item) => item.record.reference === 'IUR001');
      expect(known).toHaveLength(1);
      expect(known[0]?.customer).toMatchObject({ kind: 'direct', id: direct });
      const unresolved = archived.items.find((item) => item.record.reference === 'IUR003');
      const issued = unresolved?.record.tickets[0];
      if (!unresolved || !issued)
        throw Error('Expected a synthetic IUR needing billed-party identification');
      expect(unresolved).toMatchObject({ customer: null, saleId: null });
      expectCode(
        await maker(iur + '/receive', 'POST', { ...unresolved.record, pcc: 'FAKE' }),
        403,
        'SABRE_SCOPE_DENIED',
      );
      expect((await manager(iur + '/receive', 'POST', unresolved.record)).status).toBe(403);
      expect(
        (await maker(iur + '/receive', 'POST', unresolved.record, fixture.second)).status,
      ).toBe(403);
      expect(ok(await maker(iur + '/receive', 'POST', unresolved.record))).toMatchObject({
        id: unresolved.id,
      });
      expect((await received()).items).toHaveLength(6);
      expect((ok(await manager(iur)) as IurPage).items).toEqual([]);
      expect(ok(await manager(iur, 'GET', undefined, fixture.second))).toMatchObject({
        enabled: false,
        items: [],
      });

      const list = async (staff: Request) =>
        (ok(await staff(inbox + '?category=ticketing&pageSize=100')) as ExceptionPage).items.filter(
          (item) => item.sourceType === 'sabre-iur',
        );
      const scan = async () =>
        ok(await maker(inbox + '/scan', 'POST', {}), 201) as ExceptionScanResult;
      // Even with a posted sale in this company, an unlinked record and a
      // linked draft must both remain active until their own sale posts.
      await post(sale('0010000019578', date('16'), direct, supplier, '100', '80'));
      const beforeScan = accountingCounts();
      await scan();
      expect(accountingCounts()).toBe(beforeScan);
      const row = (await list(maker)).find((item) => item.sourceId === unresolved.id);
      if (!row) throw Error('Expected the authorized IUR exception');
      expect(row).toMatchObject({
        sourceCondition: 'active',
        title: 'IUR sale needs billed-party identification',
      });
      expect(await list(manager)).toEqual([]);
      expect((await manager(inbox + '/' + row.id)).status).toBe(404);

      const draft = sale('001' + issued.serial, date('16'), direct, supplier, '100', '80');
      draft.pnr = 'IUR003';
      const draftLine = draft.lines[0];
      if (!draftLine) throw Error('Expected an IUR ticket line');
      Object.assign(draftLine, {
        passenger: issued.passenger,
        carrier: issued.carrier,
        category: issued.category,
      });
      const saved = ok(
        await maker(iur + '/' + unresolved.id + '/draft', 'POST', {
          ...op(),
          originalIssueConfirmed: true,
          draft,
        }),
      ) as Result;
      expect(ok(await maker(iur + '/' + unresolved.id))).toMatchObject({ saleId: saved.id });
      expect(ok(await maker(document(saved.id)))).toMatchObject({ document: { status: 'draft' } });
      const unpostedSnapshot = accountingCounts();
      await scan();
      expect(ok(await maker(inbox + '/' + row.id))).toMatchObject({
        sourceCondition: 'active',
        title: 'IUR file awaiting a sale',
      });
      expect(accountingCounts()).toBe(unpostedSnapshot);

      await authorise(saved.id);
      ok(await maker(document(saved.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }));
      const postedSnapshot = accountingCounts();
      expect(postedSnapshot).not.toBe(unpostedSnapshot);
      await scan();
      expect(ok(await maker(inbox + '/' + row.id))).toMatchObject({
        sourceCondition: 'cleared',
        status: 'awaiting_verification',
      });
      expect(accountingCounts()).toBe(postedSnapshot);
    },
  );

  it('summarises posted ticket issues by airline, billed agent and recorded issuing staff', async () => {
    const issueDay = year + '-02-23',
      providerDay = year + '-02-22',
      path = prefix + '/reports/ticket-issuance?date=';
    const party = async (kind: 'agent' | 'direct') =>
      (
        ok(
          await maker(prefix + '/parties', 'POST', {
            ...op(),
            kind,
            code: kind === 'agent' ? 'ISSUE-AGENT' : 'ISSUE-DIRECT',
            name: kind === 'agent' ? 'Issuance test agent' : 'Issuance test direct customer',
            termsDays: 0,
            creditLimit: null,
          }),
          201,
        ) as Result
      ).id;
    const billedAgent = await party('agent'),
      directCustomer = await party('direct');
    const first = sale('0010000122401', date('20'), billedAgent, supplier, '12', '10');
    const sampleLine = first.lines[0];
    if (!sampleLine) throw Error('Missing fixture ticket line');
    first.businessDate = issueDay;
    first.issuedByStaff = 'Alice   Tan';
    first.lines.push({
      ...sampleLine,
      carrier: 'OD',
      ticketNumber: '0020000122402',
      issuer: '002',
    });
    const linked = await post(first);
    await post({
      ...sale('0030000122403', date('20'), directCustomer, supplier, '12', '10'),
      businessDate: issueDay,
      issuedByStaff: 'alice tan',
    });
    await post({
      ...sale('0040000122404', date('20'), directCustomer, supplier, '12', '10'),
      businessDate: issueDay,
      salesperson: 'A salesperson with no recorded issuing role',
    });
    await prepare({
      ...sale('0050000122405', date('20'), billedAgent, supplier, '12', '10'),
      businessDate: issueDay,
      issuedByStaff: 'Draft operator',
    });

    // Attach a disposable original-issue match to one of the posted tickets.
    sql(`
      WITH source AS (
        SELECT * FROM travel.ticket_documents WHERE id = '${linked.id}'
      ), observation AS (
        INSERT INTO integration.sabre_observations(
          id, tenant_id, company_id, connection_id, environment, pcc, credential_version, reference,
          kind, service, actor_id, correlation, auth_verified, booking
        )
        SELECT gen_random_uuid(), tenant_id, company_id, gen_random_uuid(), 'PROD', 'T9ST',
          'fixture', 'DEMO', 'booking', 'getBooking', prepared_by, 'issuance-fixture', true, '{}'::jsonb
        FROM source RETURNING *
      )
      INSERT INTO integration.sabre_sale_claims(
        id, tenant_id, company_id, observation_id, sale_id, number, issued_on, issuing_pcc,
        actor_id, correlation, selection
      )
      SELECT gen_random_uuid(), source.tenant_id, source.company_id, observation.id, source.id,
        '0010000122401', '${providerDay}'::date, observation.pcc, source.prepared_by,
        'issuance-fixture', '{}'::jsonb
      FROM source CROSS JOIN observation;
    `);

    const companyBranches = (company: string): unknown =>
      JSON.parse(
        sql(`
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name) ORDER BY code,id),'[]')
        FROM platform.branches WHERE tenant_id='${fixture.tenant}' AND company_id='${company}'
      `),
      );
    const state = accountingCounts();
    // The local read-only password session deliberately expires after 18 seconds.
    const issuanceReader = await session('reader', false);
    expect(ok(await issuanceReader(path + issueDay))).toEqual({
      branches: companyBranches(fixture.company),
      date: issueDay,
      total: 3,
      bookings: { FIT: 0, GROUP: 0, unclassified: 3 },
      airlines: [
        { code: 'MH', count: 2 },
        { code: 'OD', count: 1 },
      ],
      agents: [
        {
          id: billedAgent,
          kind: 'agent',
          label: 'ISSUE-AGENT · Issuance test agent',
          total: 1,
          airlines: [{ code: 'OD', count: 1 }],
        },
        {
          id: null,
          kind: 'direct',
          label: 'Direct customers',
          total: 2,
          airlines: [{ code: 'MH', count: 2 }],
        },
      ],
      staff: [
        {
          label: 'Alice Tan',
          total: 2,
          airlines: [
            { code: 'MH', count: 1 },
            { code: 'OD', count: 1 },
          ],
        },
        { label: null, total: 1, airlines: [{ code: 'MH', count: 1 }] },
      ],
    });
    expect(ok(await issuanceReader(path + providerDay))).toMatchObject({
      date: providerDay,
      total: 1,
      bookings: { FIT: 0, GROUP: 0, unclassified: 1 },
      airlines: [{ code: 'MH', count: 1 }],
      staff: [{ label: 'Alice Tan', total: 1, airlines: [{ code: 'MH', count: 1 }] }],
    });
    expect(ok(await maker(path + issueDay, 'GET', undefined, fixture.second))).toEqual({
      branches: companyBranches(fixture.second),
      date: issueDay,
      total: 0,
      bookings: { FIT: 0, GROUP: 0, unclassified: 0 },
      airlines: [],
      agents: [],
      staff: [],
    });
    if (process.env.ERP_TEST_DISCLOSURE !== '1') {
      const administrator = await session('administrator');
      expectCode(await administrator(path + issueDay), 403, 'INSUFFICIENT_PERMISSIONS');
    }
    expectCode(await issuanceReader(path + '2026-02-30'), 422, 'VALIDATION_ERROR');
    expect((await issuanceReader(path + issueDay, 'GET', undefined, randomUUID())).status).toBe(
      403,
    );
    expect(
      JSON.parse(
        sql(`
          SELECT jsonb_build_array(
            has_function_privilege('erp_app_runtime', 'travel.ticket_issuance_summary(text,date,text)', 'EXECUTE'),
            has_function_privilege('anon', 'travel.ticket_issuance_summary(text,date,text)', 'EXECUTE'),
            has_function_privilege('authenticated', 'travel.ticket_issuance_summary(text,date,text)', 'EXECUTE'),
            has_function_privilege('erp_app_runtime', 'travel.ticket_issuance_summary(text,date,text,text)', 'EXECUTE'),
            has_function_privilege('anon', 'travel.ticket_issuance_summary(text,date,text,text)', 'EXECUTE'),
            has_function_privilege('authenticated', 'travel.ticket_issuance_summary(text,date,text,text)', 'EXECUTE'),
            has_table_privilege('erp_app_runtime', 'travel.issued_ticket_occurrences', 'SELECT')
          )
        `),
      ),
    ).toEqual([true, false, false, true, false, false, false]);
    expect(accountingCounts()).toBe(state);
  });

  it('reconciles dashboard sales trends and ranked shares with posted ticket documents', async () => {
    const cutoff = date('19');
    const booking = sale('0010000836409', cutoff, customer, supplier, '123.45', '102.35');
    const first = booking.lines[0];
    if (!first) throw Error('Missing first test ticket');
    booking.lines.push({ ...first, ticketNumber: '0010000836410', carrier: 'OD', sell: '175.50' });
    await post({ ...booking, issuedByStaff: 'Sales desk' });
    const before = accountingCounts();
    const report = await dashboard(cutoff);
    const periods = report.salesInsights;
    if (!periods) throw Error('Missing dashboard sales periods');
    for (const period of [periods.weekly, periods.monthly, periods.yearly]) {
      const expected = sql(`
        SELECT json_build_object('amount', coalesce(sum(amount),0)::text,
          'tickets',coalesce(sum(ticket_count),0)) FROM travel.ticket_documents
        WHERE (tenant_id,company_id,status,kind)=('${fixture.tenant}','${fixture.company}','posted','sale')
          AND accounting_date BETWEEN '${period.from}' AND '${cutoff}'
      `);
      expect(period).toMatchObject(JSON.parse(expected) as { amount: string; tickets: number });
      expect(period.buckets.reduce((total, bucket) => total + bucket.tickets, 0)).toBe(
        period.tickets,
      );
      for (const slices of [period.staff, period.airlines]) {
        expect(slices.reduce((total, row) => total + row.tickets, 0)).toBe(period.tickets);
        expect(slices.at(-1)?.through).toBe('100.0000');
      }
      expect(period.to).toBe(cutoff);
    }
    expect(periods.weekly.buckets.length).toBeLessThanOrEqual(7);
    expect(periods.monthly.buckets).toHaveLength(19);
    const buyers = (from: string) =>
      JSON.parse(
        sql(`
      SELECT json_build_object('customers',count(distinct d.customer_id) filter(where p.kind='direct'),
        'buyingAgents',count(distinct d.customer_id) filter(where p.kind='agent'))
      FROM travel.ticket_documents d JOIN travel.ticket_parties p
        ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
      WHERE (d.tenant_id,d.company_id,d.status,d.kind)=('${fixture.tenant}','${fixture.company}','posted','sale')
        AND d.accounting_date BETWEEN '${from}' AND '${cutoff}'
    `),
      ) as { customers: number; buyingAgents: number };
    expect(periods.monthly).toMatchObject(buyers(periods.monthly.from));
    expect(periods.monthly.buckets.at(-1)).toMatchObject(buyers(cutoff));
    expect(periods.yearly.buckets).toHaveLength(1);
    expect(periods.yearly.amount).toBe(report.sales.amount);
    expect(accountingCounts()).toBe(before);
  });

  it.skipIf(process.env.ERP_TEST_FINANCE_RULE !== '1')(
    'reviews the company refund proposal without ticket costs, policy edits or ledger postings',
    async () => {
      const prepare = await session('policy-preparer');
      const review = await session('policy-reviewer');
      const rule = prefix + '/refunds/rule';
      const financeRule = rule + '/finance-review';
      const ledger = accountingCounts();
      const { version } = ok(await prepare(financeRule)) as { version: number };
      const proposal = {
        penaltyBearer: 'per_contract',
        agencyFee: 'documented',
        fixedFee: null,
        creditHandling: 'outstanding_first',
        effectiveFrom: null,
        supplierEvidence: 'Retain airline evidence.',
        customerEvidence: 'Document each deduction.',
        partialAndFull: 'Check unused coupons.',
        taxAndFx: 'Pending finance review.',
        approvals: 'Independent review required.',
        correction: 'Link the original claim.',
      };
      const payload = { expectedVersion: version, operationId: randomUUID(), proposal };
      const lowAssurance = await session('policy-preparer', false);
      expect((await lowAssurance(rule, 'PATCH', payload)).status).toBe(403);
      const saved = ok(await prepare(rule, 'PATCH', payload));
      expect(saved).toEqual({ version: version + 1, proposal });
      expect(ok(await prepare(rule, 'PATCH', payload))).toEqual(saved);
      expect(ok(await review(financeRule))).toEqual(saved);
      expect((await review(rule, 'PATCH', payload)).status).toBe(403);
      expect((await review(rule)).status).toBe(403);
      expect((await review(prefix + '/refunds/options')).status).toBe(403);
      expect((await prepare(prefix + '/refunds/options')).status).toBe(403);
      expect((await review(financeRule, 'GET', undefined, fixture.second)).status).toBe(403);
      const restrictedOfficer = await session('policy-only-officer');
      expect(ok(await restrictedOfficer(financeRule))).toEqual(saved);
      expect((await restrictedOfficer(rule, 'PATCH', payload)).status).toBe(403);
      expect((await restrictedOfficer(prefix + '/refunds/options')).status).toBe(403);
      expect(
        (await restrictedOfficer('accounting/ledger/journals?from=2026-01-01&to=2026-12-31'))
          .status,
      ).toBe(403);
      expect((await reader(financeRule)).status).toBe(403);
      expect(accountingCounts()).toBe(ledger);
    },
  );

  it('manages subgroups directly under account types and preserves posted balances', async () => {
    const ordinary = await session('preparer', false);
    const groups = 'accounting/accounts/groups';
    const listGroups = async () => (ok(await ordinary(groups)) as { items: Group[] }).items;
    const action = (input: object) => ordinary(groups, 'POST', input);
    const marker = randomUUID().slice(0, 8);
    async function createGroup(name: string, classification: Group['classification']) {
      ok(await action({ action: 'create', name: marker + ' ' + name, classification }));
      const group = (await listGroups()).find((item) => item.name === marker + ' ' + name);
      if (!group) throw new Error('Saved subgroup was not listed.');
      return group;
    }
    const source = await createGroup('Till', 'asset');
    const destination = await createGroup('Banking', 'asset');
    expect(
      (await listGroups()).filter((item) => item.classification === 'asset').map((item) => item.id),
    ).toEqual(expect.arrayContaining([source.id, destination.id]));
    expectCode(
      await action({ action: 'create', classification: 'asset', name: source.name.toUpperCase() }),
      409,
      'ACCOUNT_GROUP_DUPLICATE',
    );
    const anotherType = await createGroup('Till', 'liability');
    expect(anotherType.name).toBe(source.name);
    expect(
      (
        await action({
          action: 'create',
          classification: 'asset',
          name: marker + ' nested',
          parentId: source.id,
        })
      ).status,
    ).toBe(422);

    const day = date('15');
    const sold = await post(sale('0012026123401', day));
    const collection = receipt([{ itemId: sold.id, amount: '50' }], '50', day);
    await post({
      ...collection,
      payments: [
        { method: 'cash', accountId: cash, currency: 'MYR', amount: '50', valueDate: day },
      ],
    });
    const range = 'from=' + date('01') + '&to=' + date('31') + '&limit=1';
    const trial = async () =>
      ok(await checker('accounting/ledger/trial-balance?' + range)) as Trial;
    const management = async (view: string, limit = '50') =>
      ok(
        await checker(
          'accounting/ledger/management?view=' +
            view +
            '&' +
            range.replace('limit=1', 'limit=' + limit),
        ),
      ) as LedgerManagementReport;
    const originalTrial = await trial();
    const originalSheet = await management('balance-sheet');
    const originalProfit = await management('profit-loss');
    const cashBalance = originalSheet.items.find(
      (item) => 'accountId' in item && item.accountId === cash,
    );
    if (!cashBalance || !('accountId' in cashBalance))
      throw new Error('Posted cash account missing.');
    const originalCounts = accountingCounts();
    async function assign(accountId: string, groupId: string) {
      const row = (
        ok(await checker('accounting/accounts?limit=100')) as { items: Account[] }
      ).items.find((item) => item.id === accountId);
      if (!row) throw new Error('Fixture account missing.');
      return ordinary('accounting/accounts/' + accountId, 'PATCH', {
        version: row.version,
        reason,
        accountGroupId: groupId,
      });
    }
    const income = originalProfit.items.find(
      (item) => 'accountId' in item && item.classification === 'income',
    );
    if (!income || !('accountId' in income)) throw new Error('Posted income account missing.');
    const salesGroup = await createGroup('Sales', 'income');
    expectCode(await assign(cash, salesGroup.id), 422, 'ACCOUNT_GROUP_NOT_ASSIGNABLE');
    ok(await assign(cash, source.id));
    ok(await assign(income.accountId, salesGroup.id));
    expect((await listGroups()).find((item) => item.id === source.id)?.accountCount).toBe(1);
    expectCode(
      await action({ action: 'delete', id: source.id, version: source.version }),
      409,
      'ACCOUNT_GROUP_IN_USE',
    );

    async function accountsMatching(filters: string) {
      return ok(await ordinary('accounting/accounts?limit=1&' + filters)) as {
        items: Account[];
        pagination: { total: number };
      };
    }
    for (const filters of [
      'subgroupId=' + source.id,
      'classification=asset&subgroupId=' + source.id,
    ]) {
      const matches = await accountsMatching(filters);
      expect(matches.pagination.total).toBe(1);
      expect(matches.items.map((account) => account.id)).toEqual([cash]);
    }
    expect((await accountsMatching('subgroupId=' + destination.id)).pagination.total).toBe(0);

    const groupedTrial = await trial();
    const groupedSheet = await management('balance-sheet', '1');
    const groupedProfit = await management('profit-loss', '1');
    expect(groupedTrial.totals).toEqual(originalTrial.totals);
    expect(
      groupedTrial.accountGroupBreakdown?.find((item) => item.subgroupId === source.id)?.debit,
    ).toBe(cashBalance.debit);
    expect(groupedSheet.groups).toEqual(originalSheet.groups);
    expect(
      groupedSheet.accountGroupBreakdown?.find((item) => item.subgroupId === source.id)?.closing,
    ).toBe(cashBalance.closing);
    expect(groupedProfit.groups).toEqual(originalProfit.groups);
    expect(
      groupedProfit.accountGroupBreakdown?.find((item) => item.subgroupId === salesGroup.id)
        ?.closing,
    ).toBe(income.closing);

    ok(await action({ action: 'archive', id: source.id, version: source.version }));
    expect((await trial()).accountGroupBreakdown).toEqual(groupedTrial.accountGroupBreakdown);
    expectCode(await assign(bank, source.id), 422, 'ACCOUNT_GROUP_NOT_ASSIGNABLE');
    ok(await action({ action: 'restore', id: source.id, version: source.version + 1 }));
    ok(
      await action({
        action: 'move',
        id: source.id,
        version: source.version + 2,
        targetId: destination.id,
      }),
    );
    expect((await accountsMatching('subgroupId=' + source.id)).pagination.total).toBe(0);
    expect(
      (await accountsMatching('subgroupId=' + destination.id)).items.map((account) => account.id),
    ).toEqual([cash]);
    expect(
      (await trial()).accountGroupBreakdown?.find((item) => item.subgroupId === destination.id)
        ?.debit,
    ).toBe(cashBalance.debit);
    expect((await trial()).totals).toEqual(originalTrial.totals);
    ok(await action({ action: 'delete', id: source.id, version: source.version + 3 }));
    expect((await listGroups()).some((item) => item.id === source.id)).toBe(false);
    expect(accountingCounts()).toEqual(originalCounts);
  });

  it('matches printed voucher totals and source lines to the four posted journal types', async () => {
    const expense = sql(
      "SELECT id FROM accounting.accounts WHERE company_id='" +
        fixture.company +
        "' AND code='7100'",
    );
    const day = date('18');
    const money = { amount: '72.15', currency: fixtureCurrency };
    for (const kind of ['contra', 'payment', 'receive', 'journal'] as const) {
      const receive = kind === 'receive';
      const transfer = kind === 'contra' || kind === 'journal';
      const id = await postReviewedJournal({
        ...(kind !== 'journal' && { voucherKind: kind }),
        accountingDate: day,
        businessDate: day,
        backdateReason,
        description: 'Synthetic voucher print ' + kind,
        lines: [
          {
            ...money,
            accountId: transfer ? cash : expense,
            classification: transfer ? 'asset' : 'expense',
            direction: receive ? 'credit' : 'debit',
            ...(receive && { payer: 'Example customer' }),
            ...(kind === 'payment' && { payee: 'Example supplier' }),
          },
          {
            ...money,
            accountId: bank,
            classification: 'asset',
            direction: receive ? 'debit' : 'credit',
          },
        ],
      });
      const { workflow, currentRevision } = ok(
        await maker('accounting/journal-workflows/' + id),
      ) as { workflow: JournalWorkflowSummary; currentRevision: { draft: JournalDraft } };
      if (!workflow.postedJournalId) throw new Error('Missing posted journal');
      const ledger = ok(
        await maker('accounting/ledger/journals/' + workflow.postedJournalId),
      ) as VoucherLedger;
      expect(voucherPrintTotal(workflow, ledger), kind).toBe('72.1500');
      expect(ledger.lines.map(({ accountId, direction }) => ({ accountId, direction }))).toEqual(
        currentRevision.draft.lines.map(({ accountId, direction }) => ({ accountId, direction })),
      );
    }
  });

  // Run separately from the reassignment and section tests. The branch and
  // company reports must stay distinct even when they reuse pooled connections.
  const loadProfile = process.env.ERP_TEST_BRANCH_LOAD;
  it.runIf(currencyRehearsal && loadProfile)(
    'sustains scoped staff and consolidated dashboard traffic',
    async () => {
      if (
        !issuingBranch ||
        !child?.connected ||
        passwordTransactions ||
        (loadProfile !== 'baseline' && loadProfile !== 'sustained')
      ) {
        throw new Error('Expected an isolated dashboard rehearsal');
      }
      expect(
        sql(
          "SELECT EXISTS (SELECT 1 FROM public._prisma_migrations WHERE migration_name='20261221122000_branch_lookup_plans' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)",
        ),
      ).toBe(loadProfile === 'baseline' ? 'f' : 't');
      const owner = await session('administrator');
      const staffId = (ok(await maker('me')) as { id: string }).id;
      const directory = 'users/branch-access';
      const branches = (ok(await owner(directory)) as BranchAccessDirectory).branches;
      const first = issuingBranch;
      const second =
        branches.find((b) => b.status === 'active' && b.id !== first)?.id ??
        (
          ok(
            await owner('branches', 'POST', {
              companyId: fixture.company,
              code: 'QA-EAST',
              name: 'Synthetic second office',
            }),
            201,
          ) as Result
        ).id;
      expect(second).not.toBe(first);
      const day = date('20');
      const period = '?from=' + day + '&to=' + day;
      const board = prefix + '/reports/dashboard' + period + '&asOf=' + day;
      const tickets = [];
      for (let i = 0; i < 20; i++) {
        const local = i % 2 === 0;
        const posted = await post({
          ...sale(
            '00191000000' + String(30 + i),
            day,
            customer,
            supplier,
            local ? '100' : '220',
            local ? '70' : '160',
          ),
          branchId: local ? first : second,
        });
        if (local) tickets.push(posted.id);
      }
      const version = (
        ok(
          await owner(directory, 'POST', {
            userId: staffId,
            version: 0,
            branchIds: [first],
          }),
        ) as BranchAccessDirectory
      ).items.find((member) => member.userId === staffId)?.version;
      if (!version) throw Error('Staff assignment failed');
      const expected = tickets.sort();
      const before = accountingCounts();
      const probes = [
        {
          name: 'staff',
          run: async () => {
            expect(ok(await maker(board))).toMatchObject({
              sales: { count: 10, amount: '1000.0000' },
              customerReceivables: '1000.0000',
              outstandingPayables: '700.0000',
            });
          },
        },
        {
          name: 'owner',
          run: async () => {
            expect(ok(await owner(board))).toMatchObject({
              sales: { count: 20, amount: '3200.0000' },
              customerReceivables: '3200.0000',
              outstandingPayables: '2300.0000',
            });
          },
        },
        {
          name: 'register',
          run: async () => {
            const result = ok(
              await maker(prefix + '/sales-register', 'POST', { from: day, to: day }),
            ) as TicketSaleRegister;
            expect(result.items.map((item) => item.id).sort()).toEqual(expected);
          },
        },
        {
          name: 'trial',
          run: async () => {
            expect(ok(await maker('accounting/ledger/trial-balance' + period))).toMatchObject({
              baseCurrency: fixtureCurrency,
              totals: { periodDebit: '1700.0000', periodCredit: '1700.0000' },
            });
          },
        },
      ].map((entry) => ({ ...entry, times: [] as number[] }));
      for (let i = 0; i < 3; i++) await Promise.all(probes.map((p) => p.run()));
      const start = performance.now();
      // Four in flight, at most eight requests/s, below the fixture's API limit.
      let rounds = 0;
      do {
        const tick = performance.now();
        await Promise.all(
          probes.map(async (probe) => {
            const t = performance.now();
            await probe.run();
            probe.times.push(performance.now() - t);
          }),
        );
        rounds++;
        if (loadProfile === 'sustained') {
          const delay = tick + 500 - performance.now();
          if (delay > 0) await new Promise((done) => setTimeout(done, delay));
        }
      } while (loadProfile === 'baseline' ? rounds < 20 : performance.now() - start < 180_000);
      const elapsedMs = Math.round(performance.now() - start);
      const timings = probes.map(({ name, times }) => {
        expect(times.length).toBe(rounds);
        const sorted = times.toSorted((a, b) => a - b);
        const ms = (ratio: number) => Math.round(sorted[Math.ceil(rounds * ratio) - 1] ?? NaN);
        return { name, median: ms(0.5), p95: ms(0.95), p99: ms(0.99), max: ms(1) };
      });
      expect(accountingCounts()).toBe(before);
      ok(await owner(directory, 'POST', { userId: staffId, version, branchIds: [second] }));
      expect(ok(await maker(board))).toMatchObject({
        sales: { count: 10, amount: '2200.0000' },
        customerReceivables: '2200.0000',
        outstandingPayables: '1600.0000',
      });
      await probes[1]?.run();
      expect(accountingCounts()).toBe(before);
      process.stdout.write(
        'COUNTRY_LOAD ' +
          JSON.stringify({ currency: fixtureCurrency, loadProfile, rounds, elapsedMs, timings }) +
          '\n',
      );
    },
    390_000,
  );

  it.runIf(currencyRehearsal && process.env.ERP_TEST_BRANCH_RECOVERY === '1')(
    'isolates two populated branches through staff reassignment, restore and concurrent reporting',
    async () => {
      if (!issuingBranch || !child?.connected || passwordTransactions) {
        throw new Error('Expected an owned, MFA-enabled country fixture');
      }
      // Use the installed demo's owner profile, with the authenticator enabled.
      const owner = await session('administrator');
      const colleague = await session('developer');
      const staffId = (ok(await maker('me')) as { id: string }).id;
      const directory = 'users/branch-access';
      const readDirectory = async () => ok(await owner(directory)) as BranchAccessDirectory;
      const primary = issuingBranch;
      const alternate =
        (await readDirectory()).branches.find((b) => b.status === 'active' && b.id !== primary)
          ?.id ??
        (
          ok(
            await owner('branches', 'POST', {
              companyId: fixture.company,
              code: 'QA-EAST',
              name: 'Synthetic second office',
            }),
            201,
          ) as Result
        ).id;
      expect(alternate).toBeTruthy();
      const day = date('20');
      const period = '?from=' + day + '&to=' + day;
      const board = prefix + '/reports/dashboard' + period + '&asOf=' + day;
      const register = prefix + '/sales-register';
      const permissions = ok(await owner('me/permissions')) as {
        permissions: string[];
        mfaLevel: string;
      };
      expect(permissions.mfaLevel).toBe('aal2');
      expect(permissions.permissions).toContain('travel.ticketing.supervise_sales');
      const trialPath = 'accounting/ledger/trial-balance' + period;
      const list = async (actor: Request) =>
        ok(await actor(register, 'POST', { from: day, to: day })) as TicketSaleRegister;
      const a = await post({
        ...sale('0019100000011', day, customer, supplier, '100', '70'),
        branchId: primary,
      });
      const b = await post({
        ...sale('0019100000012', day, customer, supplier, '220', '160'),
        branchId: alternate,
      });
      const all = async () => {
        expect((await list(owner)).items.map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
        expect(ok(await owner(board))).toMatchObject({
          sales: { count: 2, amount: '320.0000' },
          customerReceivables: '320.0000',
          outstandingPayables: '230.0000',
        });
        expect(ok(await owner(trialPath))).toMatchObject({
          baseCurrency: fixtureCurrency,
          totals: { periodDebit: '550.0000', periodCredit: '550.0000' },
        });
      };
      // Finance access alone does not grant the sales of other preparers.
      expect((await list(colleague)).items).toHaveLength(0);
      await all();
      const change = (version: number, branchIds: string[]) =>
        owner(directory, 'POST', { userId: staffId, version, branchIds });
      const assign = async (version: number, branchIds: string[]) => {
        const saved = ok(await change(version, branchIds)) as BranchAccessDirectory;
        const member = saved.items.find((row) => row.userId === staffId);
        expect(member?.branchIds).toEqual(branchIds);
        if (!member || member.version <= version) throw Error('Branch version did not advance');
        return member.version;
      };
      const first = await assign(0, [primary]);
      const chatPath = 'operations/chat';
      const chatSync = { channel: 'staff', action: 'sync' };
      const fromOwner = { peer: staffId, branchId: primary };
      const toOwner = { peer: (ok(await owner('me')) as { id: string }).id, branchId: primary };
      const notification = {
        channel: 'staff',
        action: 'send',
        target: fromOwner,
        clientId: randomUUID(),
        text: 'Primary only',
      };
      ok(await owner(chatPath, 'POST', notification));
      const roomCommand = {
        channel: 'staff',
        action: 'room',
        name: 'Dispatch',
        members: [staffId],
        branchId: primary,
        announcement: true,
        clientId: randomUUID(),
      };
      const roomList = ok(await owner(chatPath, 'POST', roomCommand)) as StaffChatResponse;
      const dispatch = roomList.contacts.find((x) => x.name === 'Dispatch');
      if (!dispatch) throw Error('Missing branch dispatch room');
      const primaryRoom = { peer: dispatch.peer, branchId: primary };
      ok(
        await owner(chatPath, 'POST', {
          ...notification,
          target: primaryRoom,
          clientId: randomUUID(),
        }),
      );
      expect(
        (
          await maker(chatPath, 'POST', {
            ...notification,
            target: primaryRoom,
            clientId: randomUUID(),
          })
        ).status,
      ).toBe(403);
      expect(ok(await maker(chatPath, 'POST', { ...chatSync, target: primaryRoom }))).toMatchObject(
        { messages: [{ text: 'Primary only' }] },
      );
      expect(ok(await maker(chatPath, 'POST', { ...chatSync, target: toOwner }))).toMatchObject({
        messages: [{ text: 'Primary only', mine: false }],
      });
      const differentBranch = await session('administrator', true, alternate);
      expect(ok(await differentBranch(chatPath, 'POST', chatSync))).not.toMatchObject({
        contacts: expect.arrayContaining([expect.objectContaining({ peer: staffId })]),
      });
      expect((await differentBranch(chatPath, 'POST', notification)).status).toBe(403);
      expectCode(await change(0, [alternate]), 409, 'ACCESS_VERSION_CONFLICT');
      const peerBranch = await session('preparer', true, alternate);
      expectCode(await peerBranch(board), 403, 'BRANCH_ACCESS_DENIED');
      const checkStaff = async (
        visible: string,
        hidden: string,
        amount: string,
        cost: string,
        turnover: string,
      ) => {
        expect((await list(maker)).items.map((row) => row.id)).toEqual([visible]);
        expect(ok(await maker(document(visible)))).toMatchObject({ document: { id: visible } });
        const denied = await maker(document(hidden));
        expectCode(denied, 403, 'SECTION_ACCESS_DENIED');
        for (const key of ['document', 'draft', 'lines', 'history'])
          expect(denied.data).not.toHaveProperty(key);
        expect(ok(await maker(board))).toMatchObject({
          sales: { count: 1, amount },
          salesInsights: {
            monthly: {
              buckets: expect.arrayContaining([
                expect.objectContaining({ date: day, tickets: 1, amount }),
              ]),
            },
          },
          customerReceivables: amount,
          outstandingPayables: cost,
        });
        const tb = verifyTrialBalance([ok(await maker(trialPath)) as Trial], false);
        expect(tb.totals).toMatchObject({ periodDebit: turnover, periodCredit: turnover });
        expect(tb.items.find((row) => row.code === '4111')?.periodCredit).toBe(amount);
      };
      await checkStaff(a.id, b.id, '100.0000', '70.0000', '170.0000');
      const original = accountingCounts();
      // Reuse the same authenticated staff session throughout. A cached membership
      // must never reveal the old branch after a supervisor changes the assignment.
      const next = await assign(first, [alternate]);
      expect((await maker(chatPath, 'POST', { ...chatSync, target: toOwner })).status).toBe(403);
      expect((await maker(chatPath, 'POST', { ...chatSync, target: primaryRoom })).status).toBe(
        403,
      );
      expect((await owner(chatPath, 'POST', notification)).status).toBe(403);
      expect(
        ok(
          await maker(chatPath, 'POST', {
            ...chatSync,
            target: { ...toOwner, branchId: alternate },
          }),
        ),
      ).toMatchObject({ messages: [] });
      await checkStaff(b.id, a.id, '220.0000', '160.0000', '380.0000');
      await all();
      const primaryView = await session('administrator', true, primary);
      const samples = [
        {
          name: 'staff-dashboard',
          run: async () => {
            expect(ok(await maker(board))).toMatchObject({
              sales: { count: 1, amount: '220.0000' },
            });
          },
        },
        {
          name: 'owner-dashboard',
          run: async () => {
            expect(ok(await owner(board))).toMatchObject({
              sales: { count: 2, amount: '320.0000' },
            });
          },
        },
        {
          name: 'primary-register',
          run: async () => {
            expect((await list(primaryView)).items.map((row) => row.id)).toEqual([a.id]);
          },
        },
        {
          name: 'staff-trial',
          run: async () => {
            expect(ok(await maker(trialPath))).toMatchObject({
              totals: { periodDebit: '380.0000', periodCredit: '380.0000' },
            });
          },
        },
      ].map((task) => ({ ...task, times: [] as number[] }));
      await Promise.all(samples.map((task) => task.run()));
      const started = performance.now();
      for (let round = 0; round < 20; round++) {
        await Promise.all(
          samples.map(async (task) => {
            const start = performance.now();
            await task.run();
            task.times.push(performance.now() - start);
          }),
        );
      }
      const elapsedMs = Math.round(performance.now() - started);
      const timings = samples.map(({ name, times }) => {
        times.sort((x, y) => x - y);
        const percentile = (ratio: number) =>
          Math.round(times[Math.ceil(times.length * ratio) - 1] ?? NaN);
        return {
          name,
          n: times.length,
          median: percentile(0.5),
          p95: percentile(0.95),
          max: percentile(1),
        };
      });
      process.stdout.write(
        'BRANCH_PERFORMANCE ' +
          JSON.stringify({ currency: fixtureCurrency, elapsedMs, timings }) +
          '\n',
      );
      expect(accountingCounts()).toBe(original);
      const { checkCountryRecovery } = await import('./country-branch-recovery.js');
      await checkCountryRecovery({
        ...fixture,
        staffId,
        branch: alternate,
        visible: b.id,
        currency: fixtureCurrency,
      });
      await assign(next, []);
      expectCode(await peerBranch(board), 403, 'BRANCH_ACCESS_DENIED');
      const blocked = await maker(register, 'POST', { from: day, to: day });
      if (blocked.status === 200) expect(blocked.data).toMatchObject({ items: [] });
      else expect(blocked.status).toBe(403);
      await all();
      expect(accountingCounts()).toBe(original);
    },
    180_000,
  );

  it('restricts a company member by section across the existing roles, reports and posting routes', async () => {
    const owner = await session('administrator');
    const target = (ok(await maker('me')) as { id: string }).id;
    const admin = (ok(await owner('me')) as { id: string }).id;
    const url = 'users/' + target + '/sections';
    const baseline = ok(await maker('me/permissions')) as { permissions: string[] };
    const workflows = 'accounting/journal-workflows';
    const today = companyToday();
    const reports = 'accounting/ledger/financial-statements?from=' + today + '&to=' + today;
    const unfiltered = ok(await maker(reports)) as {
      current: { positionDifference: string; cashPositionDifference: string };
    };
    expect(unfiltered.current.positionDifference).toMatch(/^0(?:\.0+)?$/);
    expect(unfiltered.current.cashPositionDifference).toMatch(/^0(?:\.0+)?$/);
    const create = async (voucherKind?: 'contra') => {
      const response = ok(
        await maker(workflows, 'POST', {
          ...op(),
          draft: {
            voucherKind,
            businessDate: today,
            accountingDate: today,
            description: 'Permissions test',
            lines: [
              {
                accountId: bank,
                direction: 'debit',
                classification: 'asset',
                currency: fixtureCurrency,
                amount: '25.00',
              },
              {
                accountId: cash,
                direction: 'credit',
                classification: 'asset',
                currency: fixtureCurrency,
                amount: '25.00',
              },
            ],
          },
        }),
        201,
      ) as { workflow: { id: string } };
      return workflows + '/' + response.workflow.id;
    };
    const contraUrl = await create('contra');
    const journalUrl = await create();
    const access = {
      sections: { '/ticketing': ['view'], '/calendar': ['view'], '/contra-vouchers': ['view'] },
      scope: 'company',
      privateFields: [],
      expiresAt: null,
    };
    expect(ok(await owner(url))).toEqual({ items: [] });
    let restoreVersion = 0;
    const save = async (version: number, policy: unknown) => {
      const response = await owner(url, 'POST', { version, policy });
      if (response.status === 200) restoreVersion = policy === null ? 0 : version + 1;
      return response;
    };
    try {
      expect(
        (await owner('users/' + admin + '/sections', 'POST', { version: 0, policy: access }))
          .status,
      ).toBe(403);
      expect((await maker(url, 'POST', { version: 0, policy: access })).status).toBe(403);
      expect((await save(0, { ...access, sections: { '/invented': ['edit'] } })).status).toBe(422);
      expect(ok(await save(0, access))).toMatchObject({
        items: [{ version: 1, userId: target, policy: access }],
      });
      expect((await save(0, access)).status).toBe(409);
      const effective = ok(await maker('me/permissions')) as {
        sectionAccess: unknown;
        permissions: string[];
      };
      expect(effective.sectionAccess).toMatchObject({ ...access, version: 1 });
      expect(effective.permissions).not.toContain('travel.ticketing.cost');
      expect(ok(await maker('accounting/journal-workflows?voucherKind=contra'))).toHaveProperty(
        'items',
      );
      expectCode(
        await maker('accounting/journal-workflows?voucherKind=payment'),
        403,
        'SECTION_ACCESS_DENIED',
      );
      expect(ok(await maker(contraUrl))).toHaveProperty('workflow');
      expectCode(await maker(journalUrl), 403, 'SECTION_ACCESS_DENIED');
      expectCode(await maker('accounting/ledger/trial-balance'), 403, 'SECTION_ACCESS_DENIED');
      expectCode(
        await maker('accounting/journal-workflows/direct', 'POST', {
          ...op(),
          draft: { voucherKind: 'contra' },
        }),
        403,
        'SECTION_ACCESS_DENIED',
      );
      expectCode(await maker('operations/calendar', 'POST', {}), 403, 'SECTION_ACCESS_DENIED');
      expect(ok(await maker(prefix + '/sales-register', 'POST', {}))).toHaveProperty('items');
      expect(ok(await owner('users/section-history'))).toMatchObject({
        items: expect.arrayContaining([expect.objectContaining({ userId: target, version: 1 })]),
      });
      expect(ok(await save(1, { ...access, scope: 'own' }))).toHaveProperty('items');
      expect(ok(await maker(prefix + '/sales-register', 'POST', {}))).toHaveProperty('items');
      expect(ok(await maker(contraUrl))).toHaveProperty('workflow');
      expect(
        ok(await save(2, { ...access, expiresAt: '2021-01-01T00:00:00.000Z' })),
      ).toHaveProperty('items');
      expectCode(await maker(prefix + '/sales-register', 'POST', {}), 403, 'SECTION_ACCESS_DENIED');
      expect(
        ok(
          await save(3, {
            ...access,
            privateFields: ['bankBalance', 'cost'],
            sections: { '/cash-flow': ['view'] },
          }),
        ),
      ).toHaveProperty('items');
      expect(ok(await maker(reports))).toMatchObject({
        position: [],
        current: { positionDifference: unfiltered.current.positionDifference },
      });
      expect(
        ok(
          await save(4, {
            ...access,
            privateFields: ['bankBalance', 'profit', 'cost'],
            sections: { '/balance-sheet': ['view'] },
          }),
        ),
      ).toHaveProperty('items');
      expect(ok(await maker(reports))).toMatchObject({
        cashAccounts: [],
        current: {
          cashPositionDifference: unfiltered.current.cashPositionDifference,
          cashClosing: null,
          movements: {},
        },
      });
      const saleAccess = {
        ...access,
        privateFields: ['cost'],
        sections: { '/ticketing': ['view', 'create'] },
      };
      const confirmed = { ...op(), draft: { kind: 'sale' }, recordReceipt: true };
      expect(ok(await save(5, saleAccess))).toHaveProperty('items');
      expectCode(
        await maker(prefix + '/documents', 'POST', confirmed),
        403,
        'SECTION_ACCESS_DENIED',
      );
      expect(
        ok(
          await save(6, {
            ...saleAccess,
            sections: {
              '/ticketing': ['view', 'create', 'post'],
              '/ticketing/new-receipt': ['view', 'create'],
            },
          }),
        ),
      ).toHaveProperty('items');
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...confirmed,
          collectionPlan: { payments: [] },
        }),
        403,
        'SECTION_ACCESS_DENIED',
      );
      expect(ok(await save(7, null))).toHaveProperty('items');
      expect((ok(await maker('me/permissions')) as { permissions: string[] }).permissions).toEqual(
        baseline.permissions,
      );
      expect(
        sql(
          "SELECT count(*) FROM platform.company_access_revisions WHERE user_id='" + target + "'",
        ),
      ).toBe('8');
    } finally {
      if (restoreVersion) ok(await save(restoreVersion, null));
    }
  });

  it.skipIf(process.env.ERP_TEST_OWNER_POSTING !== '1')(
    'posts owner-managed sales, split collections and all four vouchers with no second user',
    async () => {
      const day = companyToday();
      const route = 'accounting/journal-workflows/direct';
      const kinds = ['contra', 'payment', 'receive', 'journal'];
      expect(ok(await maker(route))).toMatchObject({
        kinds: [...kinds, 'receipt', 'supplier_payment'],
      });
      expect(ok(await checker(route))).toMatchObject({ kinds: [] });
      const [source] = ok(await maker(prefix + '/masters?kind=source')) as { id: string }[];
      if (!source) throw Error('Expected owner source');
      const {
        supplierId: _supplier,
        settlementReference: _ref,
        ...draft
      } = sale('0090003600001', day, direct);
      const cmd = {
        ...op(),
        recordReceipt: true,
        draft: { ...draft, sourceId: source.id },
        collectionPlan: {
          payments: [
            {
              method: 'cash',
              amount: '20',
              accountId: cash,
              currency: fixtureCurrency,
              valueDate: day,
            },
            {
              method: 'bank',
              amount: '40',
              accountId: bank,
              currency: fixtureCurrency,
              valueDate: day,
              reference: 'SYNTH-036',
            },
          ],
        },
      };
      const submit = () => maker(prefix + '/documents', 'POST', cmd);
      const posted = ok(await submit(), 201) as Result;
      expect(ok(await submit(), 201)).toMatchObject({ id: posted.id, journalId: posted.journalId });
      const saleRecord = ok(await maker(document(posted.id))) as TicketDetail;
      expect(saleRecord.document).toMatchObject({ status: 'posted', outstanding: '40.0000' });
      expect(saleRecord.collectionPlan?.voucherId).toBeTruthy();
      const payable = sql(
        "SELECT payable_item_id FROM travel.ticket_documents WHERE id='" + posted.id + "'",
      );
      const vendor = sql(
        "SELECT party_id FROM finance.ticket_open_items WHERE id='" + payable + "'",
      );
      for (const kind of ['receipt', 'supplier_payment']) {
        const supplierPayment = kind === 'supplier_payment';
        const input = {
          ...op(),
          postVoucher: true,
          draft: {
            kind,
            ...(supplierPayment ? { supplierId: vendor } : { customerId: direct }),
            businessDate: day,
            accountingDate: day,
            currency: fixtureCurrency,
            payments: [
              {
                method: 'bank',
                accountId: bank,
                amount: '20',
                currency: fixtureCurrency,
                valueDate: day,
                reference: 'TEST-' + kind,
              },
            ],
            allocations: [{ itemId: supplierPayment ? payable : posted.id, amount: '20' }],
          },
        };
        const result = ok(await maker(prefix + '/documents', 'POST', input), 201) as Result;
        expect(result.journalId).toBeTruthy();
        expect(ok(await maker(prefix + '/documents', 'POST', input), 201)).toMatchObject({
          id: result.id,
          journalId: result.journalId,
        });
        expect(ok(await maker(document(result.id)))).toMatchObject({
          document: { status: 'posted', kind },
        });
      }
      expect(ok(await maker(document(posted.id)))).toMatchObject({
        document: { outstanding: '20.0000' },
      });

      const expense = sql(
        "SELECT id FROM accounting.accounts WHERE code='7100' AND company_id='" +
          fixture.company +
          "'",
      );
      const line = (accountId: string, direction: string) => ({
        accountId,
        direction,
        amount: '8.49',
        currency: fixtureCurrency,
        classification: accountId === expense ? 'expense' : 'asset',
      });
      const voucher = (kind: string) => ({
        ...op(),
        draft: {
          accountingDate: day,
          businessDate: day,
          description: 'Owner test',
          ...(kind !== 'journal' && { voucherKind: kind }),
          lines: [
            {
              ...line(kind === 'contra' ? cash : expense, kind === 'receive' ? 'credit' : 'debit'),
              ...(kind === 'receive' && { payer: 'Synthetic buyer' }),
              ...(kind === 'payment' && { payee: 'Synthetic vendor' }),
            },
            line(bank, kind === 'receive' ? 'debit' : 'credit'),
          ],
        },
      });
      for (const kind of kinds) {
        const input = voucher(kind);
        const result = ok(await maker(route, 'POST', input)) as { journalId: string };
        expect(result.journalId).toBeTruthy();
        expect(ok(await maker(route, 'POST', input))).toEqual(result);
      }
      expect(
        sql(
          "SELECT count(*) FROM accounting.posting_authorizations WHERE company_id='" +
            fixture.company +
            "' AND approved_by_id IS NULL",
        ),
      ).toBe('8');
      expect(
        sql(
          `SELECT count(*) FROM accounting.journal_entries
            WHERE company_id='${fixture.company}' AND base_currency='${fixtureCurrency}'`,
        ),
      ).toBe('8');
      expect(
        sql(
          'SELECT count(*) FROM (SELECT journal_id FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) x',
        ),
      ).toBe('0');
      // Collect the last 20 and settle the remaining 60 using two single-account
      // supplier vouchers. Every repeat of the original command must be a replay.
      const partial = await dashboard(day);
      expect(partial).toMatchObject({
        complete: true,
        customerReceivables: '20.0000',
        outstandingPayables: '60.0000',
        cashBankBalance: '51.5100',
      });
      await reconcileAgeing(day, partial);
      for (const [kind, method, amount] of [
        ['receipt', 'bank', '20'],
        ['supplier_payment', 'cash', '25'],
        ['supplier_payment', 'bank', '35'],
      ] as const) {
        const isSupplier = kind === 'supplier_payment';
        const input = {
          ...op(),
          postVoucher: true,
          draft: {
            kind,
            businessDate: day,
            accountingDate: day,
            currency: fixtureCurrency,
            ...(isSupplier ? { supplierId: vendor } : { customerId: direct }),
            payments: [
              {
                method,
                accountId: method === 'cash' ? cash : bank,
                amount,
                currency: fixtureCurrency,
                valueDate: day,
                reference: 'CLOSE-' + kind + '-' + method,
              },
            ],
            allocations: [{ itemId: isSupplier ? payable : posted.id, amount }],
          },
        };
        const send = () => maker(prefix + '/documents', 'POST', input);
        const result = ok(await send(), 201) as Result;
        expect(result.journalId).toBeTruthy();
        expect(ok(await send(), 201)).toMatchObject({ id: result.id, journalId: result.journalId });
      }
      const closed = accountingCounts();
      const final = await dashboard(day);
      expect(final).toMatchObject({
        complete: true,
        cashBankBalance: '11.5100',
        debtCoverage: { receivable: { numerical: 'matched' }, payable: { numerical: 'matched' } },
      });
      for (const remaining of [final.customerReceivables, final.outstandingPayables]) {
        expect(compareDecimals(remaining, '0')).toBe(0);
      }
      expect(ok(await maker(document(posted.id)))).toMatchObject({
        document: { outstanding: '0.0000' },
      });
      await reconcileAgeing(day, final);
      const customerStatement = await reconciledPartyExport(direct, day, day, false);
      const supplierStatement = await reconciledPartyExport(vendor, day, day, true);
      for (const [statement, amount] of [
        [customerStatement, '100.0000'],
        [supplierStatement, '80.0000'],
      ] as const) {
        expect(statement).toMatchObject({ debit: amount, credit: amount, controlMatched: true });
        expect(compareDecimals(statement.closing, '0')).toBe(0);
      }
      const statements = await reconcileClosingReports(day, day, {
        cash: '3.4900',
        bank: '8.0200',
        total: '11.5100',
        profit: '11.5100',
      });
      expect(statements.current.movements).toMatchObject({
        ticketCustomers: '100.0000',
        ticketSuppliers: '-80.0000',
      });
      // The receive voucher intentionally credits an expense. It must stay visible
      // for classification rather than being silently treated as new sales revenue.
      expect(statements.current.unclassifiedCount).toBe(1);
      expect(statements.exceptions).toEqual([expect.objectContaining({ amount: '8.4900' })]);
      expect(statements.current.movements.unclassified).toBe('8.4900');
      expect(
        sql(`SELECT count(*),bool_and(dr=cr),sum(dr),sum(cr)
        FROM (SELECT journal_id,sum(base_debit) dr,sum(base_credit) cr
          FROM accounting.journal_lines WHERE company_id='${fixture.company}' GROUP BY journal_id) totals`),
      ).toBe('11|t|393.9600|393.9600');
      expect(accountingCounts()).toBe(closed);
      sql(
        "INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref) SELECT accounting.journal_uuid_v7(),tenant_id,company_id,policy_version_id,effective_from,roles,'{}','{}','revoked' FROM config.voucher_posting_rules WHERE company_id='" +
          fixture.company +
          "'",
      );
      expect(ok(await maker(route))).toMatchObject({ kinds: [] });
      expectCode(await maker(route, 'POST', voucher('contra')), 422, 'VOUCHER_POLICY_UNAVAILABLE');
      const before = accountingCounts();
      expect(
        (
          await maker(prefix + '/documents', 'POST', {
            ...cmd,
            ...op(),
            draft: {
              ...cmd.draft,
              lines: [{ ...cmd.draft.lines[0], ticketNumber: '0090003600002' }],
            },
          })
        ).status,
      ).toBeGreaterThanOrEqual(400);
      expect(accountingCounts()).toBe(before);
    },
  );

  it('posts all confirmed vouchers directly, with exact replay, rollback and linked invoices', async () => {
    const path = 'accounting/journal-workflows/direct';
    const today = companyToday();
    const amount = '83.21';
    const expense = sql(
      "SELECT id FROM accounting.accounts WHERE code='7100' AND company_id='" +
        fixture.company +
        "'",
    );
    const line = (accountId: string, direction: 'debit' | 'credit') => ({
      accountId,
      direction,
      classification: accountId === expense ? 'expense' : 'asset',
      currency: fixtureCurrency,
      amount,
    });
    const common = {
      businessDate: today,
      accountingDate: today,
      description: 'Synthetic direct voucher',
    };
    const contra = {
      ...op(),
      draft: {
        ...common,
        voucherKind: 'contra',
        lines: [line(bank, 'debit'), line(cash, 'credit')],
      },
    };
    const count = () =>
      sql(
        "SELECT concat_ws('|',(SELECT count(*) FROM accounting.journal_entries),(SELECT count(*) FROM accounting.journal_workflows),(SELECT count(*) FROM travel.commercial_voucher_revisions),(SELECT count(*) FROM accounting.posting_authorizations),(SELECT sum(last_value) FROM accounting.document_number_counters))",
      );
    const before = count();
    expectCode(await maker(path, 'POST', contra), 422, 'VOUCHER_POLICY_UNAVAILABLE');
    sql(readFileSync(resolve('tests/browser/confirmed-voucher-fixture.sql'), 'utf8'));
    expect(ok(await maker(path))).toMatchObject({
      kinds: expect.arrayContaining([
        'contra',
        'journal',
        'payment',
        'receive',
        'incentive',
        'hotel',
      ]),
    });
    expect((await reader(path, 'POST', contra)).status).toBe(403);
    expect((await maker(path, 'POST', contra, fixture.second)).status).toBeGreaterThanOrEqual(400);
    expectCode(
      await maker(path, 'POST', { ...contra, checkOnly: true }),
      404,
      'VOUCHER_POSTING_ABSENT',
    );
    const invalid = {
      ...contra,
      ...op(),
      draft: { ...contra.draft, lines: [line(expense, 'debit'), line(cash, 'credit')] },
    };
    expect((await maker(path, 'POST', invalid)).status).toBe(422);
    const outside = '1999-01-01';
    expect(
      (
        await maker(path, 'POST', {
          ...contra,
          ...op(),
          draft: {
            ...contra.draft,
            accountingDate: outside,
            businessDate: outside,
            backdateReason,
          },
        })
      ).status,
    ).toBe(422);
    expect(count()).toBe(before);
    const post = async (input: object) =>
      ok(await maker(path, 'POST', input)) as {
        workflowId: string;
        journalId: string;
        journalNumber: string;
        invoiceId?: string;
      };
    const [first, replay] = await Promise.all([post(contra), post(contra)]);
    expect(replay).toEqual(first);
    expect(await post({ ...contra, checkOnly: true })).toEqual(first);
    expectCode(
      await maker(path, 'POST', {
        ...contra,
        draft: { ...contra.draft, description: 'Different' },
      }),
      409,
      'WORKFLOW_IDEMPOTENCY_MISMATCH',
    );
    const results = [first];
    for (const kind of ['payment', 'receive', 'journal']) {
      const receive = kind === 'receive';
      results.push(
        await post({
          ...op(),
          draft: {
            ...common,
            ...(kind !== 'journal' && { voucherKind: kind }),
            lines: [
              {
                ...line(expense, receive ? 'credit' : 'debit'),
                ...(receive && { payer: 'Example buyer' }),
                ...(kind === 'payment' && { payee: 'Example vendor' }),
              },
              line(bank, receive ? 'debit' : 'credit'),
            ],
          },
        }),
      );
    }
    const hotel = ok(
      await maker(prefix + '/masters', 'POST', {
        ...op(),
        kind: 'hotel',
        code: 'DIRECT-HOTEL',
        name: 'Example property',
      }),
      201,
    ) as Result;
    const hotelInvoice = {
      kind: 'hotel',
      entryDate: today,
      clientName: 'Example guest',
      hotelId: hotel.id,
      rooms: '1',
      checkIn: date('03'),
      checkOut: date('05'),
      sellingAmount: '120',
      costAmount: '80',
    };
    const beforeInvalid = count();
    expect(
      (await maker(path, 'POST', { ...op(), invoice: { ...hotelInvoice, costAccountId: expense } }))
        .status,
    ).toBe(422);
    expect(count()).toBe(beforeInvalid);
    const incentive = {
      kind: 'incentive',
      entryDate: today,
      name: 'Example party',
      paymentReported: true,
      lines: [{ description: 'Example', quantity: '2', unitAmount: '40', taxAmount: '1.50' }],
    };
    for (const invoice of [hotelInvoice, incentive]) {
      const input = { ...op(), invoice };
      const receipt = await post(input);
      expect(await post(input)).toEqual(receipt);
      results.push(receipt);
      const url = prefix + '/vouchers';
      if (!receipt.invoiceId) throw new Error('Missing posted invoice');
      expect(ok(await maker(url + '/' + receipt.invoiceId))).toMatchObject({
        status: 'posted',
        workflowId: receipt.workflowId,
        journalNumber: receipt.journalNumber,
      });
      expect(ok(await maker(url + '?kind=' + invoice.kind))).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ id: receipt.invoiceId, status: 'posted' }),
        ]),
      });
      expect(
        (
          await maker(url, 'POST', {
            ...op(),
            documentId: receipt.invoiceId,
            expectedRevision: 1,
            draft: invoice,
          })
        ).status,
      ).toBeGreaterThanOrEqual(400);
      const totals = sql(
        "SELECT jsonb_object_agg(a.code,(l.base_debit-l.base_credit)::text) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE l.journal_id='" +
          receipt.journalId +
          "'",
      );
      expect(JSON.parse(totals)).toEqual(
        invoice.kind === 'hotel'
          ? { '1261': '120.0000', '4261': '-120.0000', '2261': '-80.0000', '5261': '80.0000' }
          : { '1262': '81.5000', '4262': '-80.0000', '2262': '-1.5000' },
      );
    }
    expect(new Set(results.map((r) => r.journalNumber)).size).toBe(6);
    for (const result of results) {
      expect(result.journalId).toMatch(/^[0-9a-f-]{36}$/);
      expect(ok(await maker('accounting/journal-workflows/' + result.workflowId))).toMatchObject({
        workflow: {
          status: 'posted',
          postedJournalId: result.journalId,
          journalNumber: result.journalNumber,
        },
      });
      expect(
        sql(
          `SELECT count(*) FROM accounting.journal_entries j
           JOIN accounting.posting_authorizations a ON a.id = j.authorization_id
           JOIN integration.outbox_events e ON e.journal_id = j.id
           WHERE j.id = '${result.journalId}' AND j.company_id = '${fixture.company}'
             AND a.approved_by_id IS NULL AND a.voucher_rule_id IS NOT NULL
             AND j.base_currency = '${fixtureCurrency}'
             AND (SELECT sum(base_debit) = sum(base_credit)
                  FROM accounting.journal_lines l WHERE l.journal_id = j.id)`,
        ),
      ).toBe('1');
    }
    const range = 'from=' + today + '&to=' + today;
    const book = verifyCashReport(await cashReportPages('cash-book', range), true);
    const receipts = verifyCashReport(
      await cashReportPages('receipts-and-payments', range),
      false,
      book.report,
    );
    const postedIds = results.map((row) => row.journalId);
    const movements = book.rows.filter((row) => postedIds.includes(row.journalId));
    expect(movements).toHaveLength(5);
    expect(movements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ journalId: first.journalId, bank: '83.2100' }),
        expect.objectContaining({ journalId: first.journalId, cash: '-83.2100' }),
        expect.objectContaining({ journalId: postedIds[1], bank: '-83.2100' }),
        expect.objectContaining({ journalId: postedIds[2], bank: '83.2100' }),
        expect.objectContaining({ journalId: postedIds[3], bank: '-83.2100' }),
      ]),
    );
    expect(
      receipts.rows
        .filter((row) => postedIds.includes(row.journalId))
        .map((row) => row.journalId)
        .sort(),
    ).toEqual(postedIds.slice(1, 4).sort());
    const beforeLock = count();
    sql(
      "UPDATE accounting.accounting_periods SET status='hard_locked',locked_at=now()," +
        "locked_by_user_id=(SELECT prepared_by_id FROM accounting.posting_authorizations WHERE voucher_operation_id='" +
        contra.operationId +
        "') WHERE company_id='" +
        fixture.company +
        "' AND '" +
        today +
        "' BETWEEN start_date AND end_date",
    );
    expectCode(await maker(path, 'POST', { ...contra, ...op() }), 422, 'POSTING_PERIOD_NOT_OPEN');
    expect(count()).toBe(beforeLock);
    sql(
      "INSERT INTO config.voucher_posting_rules SELECT accounting.journal_uuid_v7(),tenant_id,company_id,policy_version_id,effective_from,clock_timestamp(),roles,ARRAY[]::text[],accounts,'Revocation test' FROM config.voucher_posting_rules LIMIT 1",
    );
    expectCode(
      await maker(path, 'POST', { ...contra, ...op() }),
      422,
      'VOUCHER_POLICY_UNAVAILABLE',
    );
    expect(await post({ ...contra, checkOnly: true })).toEqual(first);
  });

  it('returns unavailable readiness during a disposable database outage and recovers scoped reads', async () => {
    const health = (probe: string) => json(fixture.api, '/api/v1/health/' + probe);
    expect((await health('live')).status).toBe(200);
    expect((await health('ready')).status).toBe(200);
    execFileSync('docker', ['pause', fixture.container]);
    try {
      expect((await health('ready')).status).toBe(503);
      expect((await health('live')).status).toBe(200);
    } finally {
      execFileSync('docker', ['unpause', fixture.container]);
    }
    expect((await health('ready')).status).toBe(200);
    expect((await maker(prefix + '/lookups')).status).toBe(200);
  });

  // Upgrade existing sales in an independent-review company. Enrolling an owner
  // here would select Approval OFF and route corrections to direct confirmation.
  describe('reviewed supplier corrections after receipt upgrade', () => {
    let full: Result, firstSplit: Result, secondSplit: Result, replacement: Result;
    beforeAll(async () => {
      if (process.env.ERP_TEST_PREPARED_EXCEPTION_FIXTURE)
        throw Error('An owned disposable database is required for this upgrade');
      await stopFixture();
      await startFixture(true);
      if (!child?.connected) throw Error('Expected a fresh owned integration fixture');
      expect(sql('SELECT count(*) FROM platform.company_owner_history')).toBe('0');
      full = await post(sale('0000000882401', date('02'), direct, supplier, '2400', '1000'));
      firstSplit = await post(sale('0000000882402', date('02'), direct, supplier, '700', '600'));
      secondSplit = await post(sale('0000000882403', date('02'), direct, supplier, '500', '400'));
      replacement = await post(sale('0000000882471', date('02'), direct, supplier, '900', '600'));
      const before = accountingCounts();
      const reply = once(child, 'message');
      child.send('deploy-current-migrations');
      expect((await reply)[0]).toEqual({ upgraded: true });
      expect(sql("SELECT to_regclass('config.receipt_user_rules') IS NOT NULL")).toBe('t');
      expect(accountingCounts()).toBe(before);
      for (const entry of [full, firstSplit, secondSplit, replacement]) {
        expect(entry.journalId).toBeTruthy();
        expect(ok(await maker(document(entry.id)))).toMatchObject({
          document: { status: 'posted', journalId: entry.journalId },
        });
      }
    }, fixtureSetupTimeoutMs);
    it('bounds original allocations, validates every dated cutoff, and reconciles source corrections', async () => {
      const sold = full;
      await post(receipt([{ itemId: sold.id, amount: '2400' }], '2400', date('03'), direct));
      const item = await payableFor(sold.id);
      const p = await prepare(
        supplierPayment([{ itemId: item, amount: '1000' }], '1000', date('10')),
      );
      await authorise(p.id);
      const first = { ...op(), expectedVersion: 3 };
      const payment = ok(await maker(document(p.id) + '/post', 'POST', first)) as Result;
      const a = await allocationFor(p.id),
        feb = year + '-02-10';
      const draft = correction(
        p.id,
        [{ allocationId: a.id, amount: '1000' }],
        feb,
        'full_remaining',
      );
      const c = await prepare(draft);
      await authorise(c.id);
      const request = { ...op(), expectedVersion: 3 };
      await expectProtectedWriteDenied('preparer', document(c.id) + '/post', request);
      const restricted = await session('reader', false);
      expectCode(await restricted(document(c.id)), 404, 'TICKET_NOT_FOUND');
      const denied = await maker(document(c.id), 'GET', undefined, fixture.second);
      expectCode(denied, 404, 'TICKET_NOT_FOUND');
      for (const field of ['document', 'allocations', 'draft', 'amount', 'correctable', 'history'])
        expect(denied.data).not.toHaveProperty(field);
      const corrected = await postAfterForcedRollback(c.id, request);
      const period = 'from=' + feb + '&to=' + feb;
      const bookPages = await cashReportPages('cash-book', period);
      const book = verifyCashReport(bookPages, true);
      const receipts = verifyCashReport(
        await cashReportPages('receipts-and-payments', period),
        false,
        book.report,
      );
      for (const snapshot of [book, receipts]) {
        expect(snapshot.rows).toContainEqual(
          expect.objectContaining({
            journalId: corrected.journalId,
            adjustment: '1000.0000',
            received: '0.0000',
            paid: '0.0000',
          }),
        );
      }
      expect(receipts.closing).toBe(book.closing);
      const sourceExport = await reconciledPartyExport(supplier, date('10'), feb, true);
      expect(sourceExport.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ documentId: payment.id, debit: '1000.0000' }),
          expect.objectContaining({
            documentId: corrected.id,
            credit: '1000.0000',
            kind: 'supplier_correction',
          }),
        ]),
      );
      expect(ok(await maker(prefix + '/operations/' + request.operationId))).toMatchObject({
        outcome: 'committed',
        journalId: corrected.journalId,
      });
      expect(ok(await maker(document(c.id) + '/post', 'POST', request))).toMatchObject({
        journalId: corrected.journalId,
        replayed: true,
      });
      expectCode(
        await maker(document(c.id) + '/post', 'POST', { ...request, expectedVersion: 4 }),
        409,
        'TICKET_OPERATION_MISMATCH',
      );
      expect(ok(await maker(document(p.id) + '/post', 'POST', first))).toMatchObject({
        journalId: payment.journalId,
        replayed: true,
      });
      expect((await allocationFor(p.id)).available).toBe('0.0000');
      const earlier = await prepare(
        supplierPayment([{ itemId: item, amount: '1000' }], '1000', date('20')),
      );
      expectCode(
        await maker(document(earlier.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_OVERALLOCATION',
      );
      expect(
        sql("SELECT income.amount FROM finance.ticket_open_items income WHERE id='" + item + "'"),
      ).toBe('1000.0000');
      const after = year + '-02-11';
      const next = await post(supplierPayment([{ itemId: item, amount: '1000' }], '1000', after));
      expect(next.journalId).toBeTruthy();
      const foreignAllocation = await prepare(
        correction(next.id, [{ allocationId: a.id, amount: '1' }], after),
      );
      expectCode(
        await maker(document(foreignAllocation.id) + '/submit', 'POST', {
          ...op(),
          expectedVersion: 1,
        }),
        422,
        'TICKET_CORRECTION_INVALID',
      );
      const grant =
        "SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.code IN ('senior_accountant','finance_controller') AND r.is_system AND p.code='travel.ticketing.correct'";
      expect(
        sql(
          'SELECT count(*) FROM platform.role_permissions WHERE (role_id,permission_id) IN (' +
            grant +
            ')',
        ),
      ).toBe('2');
      sql('DELETE FROM platform.role_permissions WHERE (role_id,permission_id) IN (' + grant + ')');
      try {
        expect(
          (
            await maker(prefix + '/documents', 'POST', {
              ...op(),
              draft: correction(
                next.id,
                [{ allocationId: (await allocationFor(next.id)).id, amount: '1' }],
                after,
              ),
            })
          ).status,
        ).toBe(403);
      } finally {
        sql('INSERT INTO platform.role_permissions(role_id,permission_id) ' + grant);
      }
      const invalid = await prepare(
        correction(p.id, [{ allocationId: a.id, amount: '0.01' }], after),
      );
      expectCode(
        await maker(document(invalid.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_CORRECTION_LIMIT',
      );
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...draft, originalPaymentId: c.id },
        }),
        422,
        'TICKET_CORRECTION_INVALID',
      );
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...draft, supplierId: supplier },
        }),
        422,
        'VALIDATION_ERROR',
      );
      expectCode(
        await maker(prefix + '/documents', 'POST', {
          ...op(),
          draft: { ...draft, allocations: [{ allocationId: a.id, amount: '1.00001' }] },
        }),
        422,
        'VALIDATION_ERROR',
      );
      expectCode(
        await maker(document(c.id), 'PATCH', { ...op(), expectedVersion: 4, draft }),
        409,
        'WORKFLOW_TRANSITION_INVALID',
      );
    });

    it('corrects explicitly selected allocations, rejects stale full remaining and serialises competing corrections', async () => {
      const x = firstSplit;
      const y = secondSplit;
      await post(
        receipt(
          [
            { itemId: x.id, amount: '700' },
            { itemId: y.id, amount: '500' },
          ],
          '1200',
          date('03'),
          direct,
        ),
      );
      const xi = await payableFor(x.id),
        yi = await payableFor(y.id);
      const paid = await post(
        supplierPayment(
          [
            { itemId: xi, amount: '600' },
            { itemId: yi, amount: '400' },
          ],
          '1000',
          date('10'),
        ),
      );
      const detail = ok(await maker(document(paid.id))) as TicketDetail;
      const a = detail.correctable?.find((r) => r.itemId === xi),
        b = detail.correctable?.find((r) => r.itemId === yi);
      if (!a || !b) throw Error('Expected both original allocations');
      const partial = correction(paid.id, [{ allocationId: a.id, amount: '200' }], date('13'));
      const all = correction(
        paid.id,
        [
          { allocationId: a.id, amount: '600' },
          { allocationId: b.id, amount: '400' },
        ],
        date('15'),
        'full_remaining',
      );
      const stale = await prepare(all);
      await authorise(stale.id);
      const firstPartial = await prepare(partial);
      // The first partial posts; a competing full-remaining command still carries the approved amounts.
      await authorise(firstPartial.id);
      await postApproved(firstPartial.id);
      expectCode(
        await maker(document(stale.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        422,
        'TICKET_CORRECTION_LIMIT',
      );
      const wrongDate = await prepare({ ...partial, accountingDate: date('09') });
      expectCode(
        await maker(document(wrongDate.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_CORRECTION_INVALID',
      );
      const limits = await allocationFor(paid.id);
      expect(limits).toBeTruthy();
      const remaining = correction(
        paid.id,
        [
          { allocationId: a.id, amount: '400' },
          { allocationId: b.id, amount: '400' },
        ],
        date('16'),
        'full_remaining',
      );
      const rivals = await Promise.all([
        prepare(remaining),
        prepare({ ...partial, allocations: [{ allocationId: a.id, amount: '400' }] }),
      ]);
      for (const entry of rivals) await authorise(entry.id);
      const results = await Promise.all(
        rivals.map((entry) =>
          maker(document(entry.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      const hist = ok(await maker(document(paid.id))) as TicketDetail;
      expect(hist.correctable?.find((r) => r.id === a.id)?.available).toBe('0.0000');
      const failed = await prepare(partial);
      expectCode(
        await maker(document(failed.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_CORRECTION_LIMIT',
      );
    });
    it('revalidates correction approvals, dated replacement races and exact remaining capacity', async () => {
      const sold = replacement;
      await post(receipt([{ itemId: sold.id, amount: '900' }], '900', date('03'), direct));
      const item = await payableFor(sold.id);
      const paid = await post(
        supplierPayment([{ itemId: item, amount: '600' }], '600', date('10')),
      );
      const a = await allocationFor(paid.id);
      const first = correction(paid.id, [{ allocationId: a.id, amount: '200' }], date('13'));
      const invalid = await prepare({
        ...first,
        allocations: [{ allocationId: randomUUID(), amount: '200' }],
      });
      expectCode(
        await maker(document(invalid.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_CORRECTION_INVALID',
      );
      const candidate = await prepare(first);
      await authorise(candidate.id);
      const route = document(candidate.id);
      ok(await checker(route + '/withdraw', 'POST', { ...op(), expectedVersion: 3 }));
      expectCode(
        await maker(route + '/post', 'POST', { ...op(), expectedVersion: 4 }),
        403,
        'JOURNAL_EXECUTOR_INELIGIBLE',
      );
      ok(
        await maker(route, 'PATCH', {
          ...op(),
          expectedVersion: 4,
          draft: { ...first, evidenceReference: 'REVISED-SYNTHETIC-REFERENCE' },
        }),
      );
      ok(await maker(route + '/submit', 'POST', { ...op(), expectedVersion: 5 }));
      ok(await checker(route + '/check', 'POST', { ...op(), expectedVersion: 6 }));
      expectCode(
        await checker(route + '/approve', 'POST', {
          ...op(),
          expectedVersion: 6,
          digest: '0'.repeat(64),
          executor: 'preparer',
        }),
        409,
        'JOURNAL_REVIEW_STALE',
      );
      ok(await maker(route + '/cancel', 'POST', { ...op(), expectedVersion: 6 }));
      const exp = await prepare(first);
      await authorise(exp.id);
      expireTicketApproval(exp.id);
      expectCode(
        await maker(document(exp.id) + '/post', 'POST', { ...op(), expectedVersion: 3 }),
        409,
        'WORKFLOW_TRANSITION_INVALID',
      );
      const ledger =
        'accounting/ledger/management?view=cash-book&from=' +
        date('01') +
        '&to=' +
        date('31') +
        '&limit=1';
      const page = ok(await maker(ledger)) as { nextCursor: string | null };
      if (!page.nextCursor) throw Error('Expected ledger continuation');
      const partial = await post(first);
      if (!partial.journalId) throw Error('Posted correction has no journal');
      expectCode(
        await maker(ledger + '&cursor=' + encodeURIComponent(page.nextCursor)),
        409,
        'STALE_LEDGER_CURSOR',
      );
      expectCode(
        await (
          await session('reader', false)
        )('accounting/ledger/journals/' + partial.journalId),
        403,
        'TICKET_LEDGER_COST_RESTRICTED',
      );
      expectCode(
        await maker('accounting/journal-workflows/reversals', 'POST', {
          ...op(),
          originalJournalId: partial.journalId,
          draft: { accountingDate: date('14'), reason },
        }),
        422,
        'TICKET_SOURCE_REVERSAL_REQUIRED',
      );
      expect((await allocationFor(paid.id)).available).toBe('400.0000');
      const remaining = await prepare(
        correction(paid.id, [{ allocationId: a.id, amount: '400' }], date('16'), 'full_remaining'),
      );
      const payment = await prepare(
        supplierPayment([{ itemId: item, amount: '200' }], '200', date('15')),
      );
      for (const doc of [remaining, payment]) await authorise(doc.id);
      await Promise.all([postApproved(remaining.id), postApproved(payment.id)]);
      expect((await allocationFor(paid.id)).available).toBe('0.0000');
      expect(
        sql(
          "SELECT array_agg(amount ORDER BY accounting_date)::text FROM finance.ticket_supplier_corrections WHERE allocation_id='" +
            a.id +
            "'",
        ),
      ).toBe('{200.0000,400.0000}');
      expect(
        sql(
          "SELECT sum(amount) FROM finance.ticket_supplier_allocations WHERE item_id='" +
            item +
            "'",
        ),
      ).toBe('800.0000');
      const extra = await prepare(
        correction(paid.id, [{ allocationId: a.id, amount: '0.01' }], date('17')),
      );
      expectCode(
        await maker(document(extra.id) + '/submit', 'POST', { ...op(), expectedVersion: 1 }),
        422,
        'TICKET_CORRECTION_LIMIT',
      );
    });
  });
});
