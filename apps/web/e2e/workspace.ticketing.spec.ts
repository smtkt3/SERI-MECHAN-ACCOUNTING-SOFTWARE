import { randomUUID } from 'node:crypto';
import { test, expect, type Browser, type APIResponse } from '@playwright/test';
import type {
  TicketDashboard,
  TicketDetail,
  TicketLookups,
  TicketReceiptDraft,
  TicketSaleDraft,
} from '@erp/contracts';

const origin = process.env.ERP_BROWSER_HTTPS_PORT
  ? 'https://127.0.0.1:' + process.env.ERP_BROWSER_HTTPS_PORT
  : 'http://127.0.0.1:' + (process.env.ERP_DEMO_PORT ?? '3417');
const trade = 'travel/ticketing';
const journals = 'accounting/journal-workflows';
const year = new Intl.DateTimeFormat('en-MY', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
}).format(new Date());
const jan = (day: string) => year + '-01-' + day;
const backdateReason = 'Synthetic acceptance accounting evidence';
interface Outcome {
  id: string;
  journalId?: string;
}
interface JournalState {
  workflow: { id: string; version: number; revision: number };
  review?: { id: string; digest: string };
}
async function value<T>(response: Pick<APIResponse, 'ok' | 'text' | 'json'>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}
async function actor(browser: Browser, who: string) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1440, height: 960 },
  });
  const page = await context.newPage();
  await page.goto('/sign-in');
  await page.getByLabel('Email address').fill(who + '@workspace.example.invalid');
  await page.getByLabel('Password').fill('Local-accounting-demo-only!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByLabel('Legal company')).not.toHaveValue('');
  const base = new URL(page.url()).pathname;
  const [, , tenant, company] = base.split('/');
  if (!tenant || !company) throw new Error('No scoped demo company');
  const session = await value<{ generation: string }>(await context.request.get('/api/session'));
  const headers = {
    origin,
    'x-workspace-session': session.generation,
    'x-erp-action': 'same-origin',
  };
  const api = (path: string, method = 'GET', data?: object, companyId = company) => {
    const url = new URL('/api/erp/' + path, origin);
    url.searchParams.set('tenant', tenant);
    url.searchParams.set('company', companyId);
    return context.request.fetch(url.href, { method, headers, data });
  };
  const stepUp = async () => {
    const factors = await value<{ factors: { id: string }[] }>(
      await context.request.post('/api/session', { headers, data: { action: 'factors' } }),
    );
    const factorId = factors.factors[0]?.id;
    if (!factorId) throw new Error('Missing test authenticator');
    await value(
      await context.request.post('/api/session', {
        headers,
        data: { action: 'verify', factorId, code: '417825' },
      }),
    );
  };
  return { context, page, base, api, stepUp, company };
}
type Actor = Awaited<ReturnType<typeof actor>>;
async function approveTicket(maker: Actor, checker: Actor, id: string, revision = 1) {
  await value(
    await maker.api(trade + '/documents/' + id + '/submit', 'POST', {
      operationId: randomUUID(),
      expectedVersion: revision,
    }),
  );
  await value(
    await checker.api(trade + '/documents/' + id + '/check', 'POST', {
      operationId: randomUUID(),
      expectedVersion: revision + 1,
    }),
  );
  const review = await value<TicketDetail>(await checker.api(trade + '/documents/' + id));
  expect(review.review?.lines.length).toBeGreaterThan(1);
  await value(
    await checker.api(trade + '/documents/' + id + '/approve', 'POST', {
      operationId: randomUUID(),
      expectedVersion: revision + 1,
      digest: review.document.reviewDigest,
      executor: 'preparer',
    }),
  );
  return revision + 2;
}
async function draftTicket(maker: Actor, draft: TicketReceiptDraft | TicketSaleDraft) {
  return value<Outcome>(
    await maker.api(trade + '/documents', 'POST', { operationId: randomUUID(), draft }),
  );
}
async function postTicket(
  maker: Actor,
  checker: Actor,
  draft: TicketReceiptDraft | TicketSaleDraft,
) {
  const { id } = await draftTicket(maker, draft);
  const version = await approveTicket(maker, checker, id);
  const result = await value<Outcome>(
    await maker.api(trade + '/documents/' + id + '/post', 'POST', {
      operationId: randomUUID(),
      expectedVersion: version,
    }),
  );
  expect(result.journalId).toBeTruthy();
  return result;
}

function sale(
  customerId: string,
  supplierId: string,
  day: string,
  ticket: string,
  sell = '5000',
  cost = '4000',
): TicketSaleDraft {
  return {
    kind: 'sale',
    customerId,
    supplierId,
    settlement: 'supplier_credit',
    purchaseSource: 'Synthetic booking desk',
    settlementReference: 'SUP-' + ticket,
    pnr: 'DEMO98',
    sector: 'KUL-BKI',
    businessDate: day,
    accountingDate: day,
    travelDate: jan('28'),
    currency: 'MYR',
    backdateReason,
    lines: [
      {
        passenger: 'Synthetic Traveller',
        category: 'adult',
        issuer: '001',
        carrier: 'MH',
        ticketNumber: ticket,
        sell,
        cost,
        supplierTax: '0',
      },
    ],
  };
}
function voucher(
  customerId: string,
  accountId: string,
  day: string,
  itemId: string,
  amount: string,
): TicketReceiptDraft {
  return {
    kind: 'receipt',
    customerId,
    businessDate: day,
    accountingDate: day,
    currency: 'MYR',
    backdateReason,
    payments: [{ method: 'bank', accountId, valueDate: day, currency: 'MYR', amount }],
    allocations: [{ itemId, amount }],
  };
}
async function opening(maker: Actor, checker: Actor, bankId: string) {
  const accounts = await value<{ items: { id: string; code: string }[] }>(
    await maker.api('accounting/accounts?search=3111'),
  );
  const equity = accounts.items.find((item) => item.code === '3111')?.id;
  expect(equity).toBeTruthy();
  const initial = await value<JournalState>(
    await maker.api(journals, 'POST', {
      operationId: randomUUID(),
      draft: {
        businessDate: jan('02'),
        accountingDate: jan('02'),
        description: 'Synthetic starting cash funding',
        backdateReason,
        lines: [
          {
            accountId: bankId,
            classification: 'asset',
            direction: 'debit',
            currency: 'MYR',
            amount: '8000',
          },
          {
            accountId: equity,
            classification: 'equity',
            direction: 'credit',
            currency: 'MYR',
            amount: '8000',
          },
        ],
      },
    }),
  );
  const path = journals + '/' + initial.workflow.id;
  const submitted = await value<JournalState>(
    await maker.api(path + '/submit', 'POST', {
      operationId: randomUUID(),
      expectedVersion: initial.workflow.version,
    }),
  );
  const snapshot = await value<JournalState>(
    await checker.api(path + '/review', 'POST', {
      operationId: randomUUID(),
      expectedVersion: submitted.workflow.version,
    }),
  );
  if (!snapshot.review) throw new Error('No independent opening snapshot');
  const approved = await value<JournalState>(
    await checker.api(path + '/approve', 'POST', {
      operationId: randomUUID(),
      expectedVersion: submitted.workflow.version,
      revision: submitted.workflow.revision,
      reviewId: snapshot.review.id,
      expectedDigest: snapshot.review.digest,
      executor: 'preparer',
    }),
  );
  await value(
    await maker.api(path + '/post', 'POST', {
      operationId: randomUUID(),
      expectedVersion: approved.workflow.version,
    }),
  );
}
async function lookups(maker: Actor) {
  const data = await value<TicketLookups>(await maker.api(trade + '/lookups'));
  const customer = data.customers.find((p) => p.kind === 'agent');
  const supplier = data.suppliers[0];
  const bank = data.accounts.find((a) => a.method === 'bank');
  const cash = data.accounts.find((a) => a.method === 'cash');
  if (!customer || !supplier || !bank || !cash)
    throw new Error('Missing synthetic ticket configuration');
  return { customer, supplier, bank, cash, data };
}
async function reports(maker: Actor, asOf: string, from = jan('01')) {
  return value<TicketDashboard>(
    await maker.api(
      trade + '/reports/dashboard?' + new URLSearchParams({ asOf, from, to: asOf }).toString(),
    ),
  );
}

async function finishUi(maker: Actor, checker: Actor, loseResponse = false) {
  await maker.page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Resolved accounting review' }),
  ).toBeVisible();
  await maker.page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
  const url = maker.page.url();
  await checker.page.goto(url);
  await checker.page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(
    checker.page.getByRole('heading', { name: 'Resolved accounting review' }),
  ).toBeVisible();
  await checker.page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(checker.page.getByText('approved', { exact: true }).first()).toBeVisible();
  await maker.page.getByRole('button', { name: 'Refresh', exact: true }).click();
  const routePattern = '**/api/erp/travel/ticketing/documents/*/post?*';
  let committed: Outcome | undefined;
  if (loseResponse) {
    await maker.page.route(
      routePattern,
      async (route) => {
        committed = await value<Outcome>(await route.fetch());
        await route.abort('failed');
      },
      { times: 1 },
    );
  }
  const finalise = maker.page.getByRole('button', { name: 'Finalise', exact: true });
  if (loseResponse) {
    await finalise.click();
  } else {
    const [response] = await Promise.all([
      maker.page.waitForResponse(
        (result) =>
          new URL(result.url()).pathname.endsWith('/post') &&
          result.url().includes('/api/erp/travel/ticketing/documents/') &&
          result.request().method() === 'POST',
      ),
      finalise.click(),
    ]);
    expect((await value<Outcome>(response)).journalId).toBeTruthy();
  }
  if (loseResponse) {
    await expect(
      maker.page.getByText('Operation outcome is unconfirmed', { exact: true }),
    ).toBeVisible();
    await maker.page.reload();
    await expect(maker.page.getByRole('button', { name: 'Reconcile operation' })).toBeVisible();
    await maker.page.getByRole('button', { name: 'Reconcile operation' }).click();
    await expect(
      maker.page.getByText('The original operation was committed.', { exact: true }),
    ).toBeVisible();
    const receiptId = new URL(url).pathname.split('/').at(-1);
    if (!receiptId) throw new Error('Missing receipt document identity');
    const receipt = await value<TicketDetail>(await maker.api(trade + '/documents/' + receiptId));
    expect(receipt.document.journalId).toBe(committed?.journalId);
  }
  await expect(maker.page.getByRole('heading', { name: /^(TS|RV)-DEMO-J/ })).toBeVisible();
  return url;
}

test('ticket sale, split voucher, later collection and reconciled dashboard', async ({
  browser,
}, testInfo) => {
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  const { customer, supplier, bank, cash } = await lookups(maker);
  await maker.stepUp();
  await checker.stepUp();
  await maker.page.goto(maker.base);
  const nav = maker.page.getByRole('navigation', { name: 'Accounting navigation' });
  await expect(nav.getByRole('link').first()).toHaveText('Dashboard');
  await expect(nav.getByRole('link', { name: /dashboard/i })).toHaveCount(1);
  await expect(maker.page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await nav.getByText('Master Entry', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Route Info' })).toBeHidden();
  await nav.getByText('Master Entry', { exact: true }).click();
  await expect(nav.locator('.master-navigation a')).toHaveText([
    'Account',
    'Agent Info',
    'Carriers Info',
    'Route Info',
    'Sectors Info',
    'Sources Info',
  ]);
  await nav.getByRole('link', { name: 'Agent Info' }).click();
  await maker.page.getByRole('button', { name: 'Add agent' }).click();
  await maker.page.getByLabel('Code', { exact: true }).fill('MASTER-AGENT');
  await maker.page.getByLabel('Name', { exact: true }).fill('New Master Agent');
  await maker.page.getByRole('button', { name: 'Save changes' }).click();
  await expect(maker.page.getByRole('row').filter({ hasText: 'New Master Agent' })).toBeVisible();
  await nav.getByRole('link', { name: 'Sources Info' }).click();
  await maker.page.getByRole('button', { name: 'Add source' }).click();
  await maker.page.getByLabel('Source code').fill('MASTER-SOURCE');
  await maker.page.getByLabel('Source name').fill('Synthetic issuing desk');
  await maker.page.getByRole('button', { name: 'Save source' }).click();
  await expect(maker.page.getByText('Synthetic issuing desk', { exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Route Info' }).click();
  await maker.page.getByRole('button', { name: 'Add route' }).click();
  await maker.page.getByLabel('Route code').fill('MASTER-ROUTE');
  await maker.page.getByLabel('Route name').fill('Kuala Lumpur to Kota Kinabalu');
  await maker.page.getByLabel('Sector', { exact: true }).fill('KUL-BKI');
  await maker.page.getByRole('button', { name: 'Save route' }).click();
  await expect(
    maker.page.getByText('Kuala Lumpur to Kota Kinabalu', { exact: true }),
  ).toBeVisible();
  await maker.page.reload();
  await expect(
    maker.page.getByText('Kuala Lumpur to Kota Kinabalu', { exact: true }),
  ).toBeVisible();
  await maker.page.screenshot({ path: testInfo.outputPath('master-entry.png'), fullPage: true });
  const refreshed = await value<TicketLookups>(
    await maker.api(trade + '/lookups?search=MASTER-AGENT'),
  );
  const agent = refreshed.customers.find((party) => party.code === 'MASTER-AGENT');
  if (!agent) throw new Error('The saved master agent is unavailable in ticket lookups');
  await opening(maker, checker, bank.id);
  const earlier = await postTicket(
    maker,
    checker,
    sale(customer.id, supplier.id, jan('03'), '0000000900001'),
  );
  await postTicket(maker, checker, voucher(customer.id, bank.id, jan('04'), earlier.id, '2000'));
  const baseline = await reports(maker, jan('19'));
  expect(baseline).toMatchObject({
    cashBankBalance: '10000.0000',
    customerReceivables: '3000.0000',
    outstandingPayables: '4000.0000',
    totalBalance: '13000.0000',
    netAfterPayables: '9000.0000',
    complete: true,
  });
  // Reload the shell after raising AAL so company capabilities reflect the provider session.
  await maker.page.goto(maker.base + '/ticketing');
  await maker.page.getByRole('link', { name: 'New ticket sale', exact: true }).click();
  await maker.page.getByLabel('Billed customer').selectOption(agent.id);
  await maker.page.getByLabel('Supplier', { exact: true }).selectOption(supplier.id);
  await maker.page.getByLabel('Accounting date', { exact: true }).fill(jan('20'));
  await maker.page.getByLabel('Business date', { exact: true }).fill(jan('20'));
  await maker.page.getByLabel('Backdate reason').fill(backdateReason);
  await maker.page.getByLabel('Travel date').fill(jan('28'));
  await maker.page.getByLabel('PNR', { exact: true }).fill('MULTI1');
  await maker.page
    .getByLabel('Source', { exact: true })
    .selectOption({ label: 'MASTER-SOURCE · Synthetic issuing desk' });
  await maker.page.getByLabel('Settlement reference').fill('SUP-ABC-01');
  await maker.page
    .getByLabel('Route', { exact: true })
    .selectOption({ label: 'MASTER-ROUTE · Kuala Lumpur to Kota Kinabalu' });
  await expect(maker.page.getByLabel('Sector', { exact: true })).toHaveValue('KUL-BKI');
  await maker.page.getByRole('button', { name: 'Add ticket', exact: true }).click();
  for (const n of [1, 2]) {
    await maker.page
      .getByLabel('Passenger ' + String(n), { exact: true })
      .fill('Synthetic Traveller ' + String(n));
    await maker.page.getByLabel('Issuer ' + String(n), { exact: true }).fill('001');
    await maker.page.getByLabel('Carrier ' + String(n), { exact: true }).fill('MH');
    await maker.page
      .getByLabel('Ticket number ' + String(n), { exact: true })
      .fill('000000001000' + String(n));
    if (n === 2) {
      await maker.page.getByLabel('Supplier cost ' + String(n), { exact: true }).fill('500');
      await maker.page.getByLabel('Supplier tax ' + String(n), { exact: true }).fill('0');
      await maker.page.getByLabel('Selling amount ' + String(n), { exact: true }).fill('600');
    }
  }
  await maker.page.getByLabel('Calculator supplier cost').fill('500');
  await maker.page.getByLabel('Calculator included tax').fill('0');
  await maker.page.getByLabel('Calculator selling amount').fill('600');
  await maker.page.getByRole('button', { name: 'Apply to ticket' }).click();
  await expect(maker.page.getByLabel('Supplier cost 1')).toHaveValue('500.0000');
  await maker.page.screenshot({ path: testInfo.outputPath('ticket-entry.png'), fullPage: true });
  await maker.page.setViewportSize({ width: 390, height: 844 });
  await maker.page.getByRole('button', { name: 'Add ticket', exact: true }).focus();
  await maker.page.getByLabel('Ticket lines', { exact: true }).evaluate((grid) => {
    grid.scrollLeft = 0;
  });
  await maker.page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  expect(await maker.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    390,
  );
  await maker.page.screenshot({
    path: testInfo.outputPath('ticket-entry-mobile.png'),
    fullPage: true,
  });
  await maker.page.setViewportSize({ width: 1440, height: 1000 });
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(maker.page.getByRole('heading', { name: 'Ticket sale', exact: true })).toBeVisible();
  const saleUrl = await finishUi(maker, checker);
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('1,200.0000');
  expect(await reports(maker, jan('20'), jan('20'))).toMatchObject({
    cashBankBalance: '10000.0000',
    customerReceivables: '4200.0000',
    outstandingPayables: '5000.0000',
    totalBalance: '14200.0000',
    netAfterPayables: '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
  });
  await maker.page.getByRole('button', { name: 'Receipt voucher', exact: true }).click();
  await expect(maker.page.getByRole('dialog', { name: 'Receipt voucher' })).toBeVisible();
  for (const label of ['Accounting date', 'Payment date', 'Value date 1']) {
    await maker.page.getByRole('dialog').getByLabel(label, { exact: true }).fill(jan('21'));
  }
  await maker.page.getByRole('dialog').getByLabel('Backdate reason').fill(backdateReason);
  await maker.page.getByLabel('Actual payer').fill('Synthetic Payer');
  await maker.page.getByLabel('Receiving account 1').selectOption(cash.id);
  await maker.page.getByLabel('Payment amount 1').fill('400');
  await maker.page.getByRole('button', { name: 'Add payment', exact: true }).click();
  await maker.page.getByLabel('Payment method 2').selectOption('bank');
  await maker.page.getByLabel('Receiving account 2').selectOption(bank.id);
  await maker.page.getByLabel('Payment amount 2').fill('300');
  await maker.page.getByLabel('Value date 2').fill(jan('21'));
  await maker.page.getByLabel('Payment reference 2').fill('SYN-BANK-300');
  await maker.page.getByLabel('Allocation amount 1').fill('700');
  await maker.page.screenshot({ path: testInfo.outputPath('split-voucher.png'), fullPage: true });
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Receipt voucher', exact: true }),
  ).toBeVisible();
  await finishUi(maker, checker, true);
  await maker.page.goto(saleUrl);
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('500.0000');
  await expect(maker.page.getByText('Partially paid', { exact: true })).toBeVisible();
  await maker.page.screenshot({
    path: testInfo.outputPath('partially-paid-sale.png'),
    fullPage: true,
  });
  expect(await reports(maker, jan('21'), jan('20'))).toMatchObject({
    cashBankBalance: '10700.0000',
    customerReceivables: '3500.0000',
    outstandingPayables: '5000.0000',
    totalBalance: '14200.0000',
    netAfterPayables: '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
    collections: { count: 1, amount: '700.0000' },
  });
  const saleId = new URL(saleUrl).pathname.split('/').at(-1);
  if (!saleId) throw new Error('Missing posted sale link');
  await postTicket(maker, checker, voucher(agent.id, bank.id, jan('22'), saleId, '500'));
  await maker.page.reload();
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('0.0000');
  await expect(maker.page.getByText('Settled', { exact: true })).toBeVisible();
  await maker.page.screenshot({ path: testInfo.outputPath('settled-sale.png'), fullPage: true });
  const final = await reports(maker, jan('22'), jan('20'));
  expect(final).toMatchObject({
    cashBankBalance: '11200.0000',
    customerReceivables: '3000.0000',
    outstandingPayables: '5000.0000',
    totalBalance: '14200.0000',
    netAfterPayables: '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
    collections: { count: 2, amount: '1200.0000' },
    complete: true,
    reconciliation: { arDifference: '0.0000', apDifference: '0.0000' },
  });
  expect(await reports(maker, jan('20'), jan('20'))).toMatchObject({
    customerReceivables: '4200.0000',
    cashBankBalance: '10000.0000',
  });
  await maker.page.goto(maker.base + '/ticket-dashboard');
  await expect(maker.page.getByTestId('ticket-total')).toHaveText('14,200.0000');
  await maker.page.getByRole('button', { name: 'After Payables', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Net After Payables', exact: true }),
  ).toBeVisible();
  await expect(maker.page.getByTestId('ticket-total')).toHaveText('9,200.0000');
  await maker.page.screenshot({
    path: testInfo.outputPath('ticketing-dashboard.png'),
    fullPage: true,
  });
  await maker.page.getByRole('link', { name: customer.name, exact: true }).first().click();
  await expect(
    maker.page.getByRole('heading', { name: 'Counterparty statement', exact: true }),
  ).toBeVisible();
  await expect(maker.page.getByText('collection', { exact: true })).toHaveCount(1);
  await maker.page.screenshot({
    path: testInfo.outputPath('customer-statement.png'),
    fullPage: true,
  });
  await maker.page.goto(maker.base + '/ticket-dashboard/' + agent.id);
  await expect(maker.page.getByText('collection', { exact: true })).toHaveCount(2);
  await maker.page.goto(maker.base + '/ticket-dashboard/' + supplier.id);
  await expect(maker.page.getByText('payable', { exact: true })).toHaveCount(2);
  await maker.page.screenshot({
    path: testInfo.outputPath('supplier-statement.png'),
    fullPage: true,
  });
  await maker.context.close();
  await checker.context.close();
});
