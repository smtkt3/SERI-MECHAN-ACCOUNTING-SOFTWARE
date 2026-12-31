import { chooseOption, openChoices } from './fixtures/record-choice';
import { addFinancialDecimals, parseFinancialDecimal } from '@erp/financial-math';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exerciseRefundPolicy } from './refund-policy-review';
import {
  test,
  expect,
  type Browser,
  type APIResponse,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  ticketSaleDraftSchema,
  recordWalkInSaleSchema,
  type RefundRuleDraft,
  type CalendarList,
} from '@erp/contracts';
import type {
  BspDetail,
  BspOverview,
  BspReviewResult,
  SabreIndex,
  IurPage,
  SabreObservation,
  TicketCompareDatabase,
  TicketDashboard,
  ExceptionPage,
  ExceptionDetail,
  ExceptionAction,
  ExceptionExport,
  ExceptionScanResult,
  ExceptionSummary,
  TicketStatement,
  TicketDetail,
  TicketLookups,
  TicketReceiptDraft,
  SupplierPayableItem,
  SupplierPaymentDraft,
  SupplierCorrectionDraft,
  TicketRefundCompareDatabase,
  TicketRefundDraft,
  TicketRefundSource,
  TicketRefundOptions,
  TicketRefundPage,
  TicketRefundRecord,
  TicketSaleDraft,
  TicketSaleRegister,
  TicketMasterEntry,
  AccountLedgerReport,
  TrialBalanceReport,
  LedgerManagementReport,
  PartyProfileRecord,
  AccountDto,
  ExchangeRateDto,
  OffsetPaginatedResult,
  WorkspaceEvent,
  UserSummaryDto,
  RoleDto,
} from '@erp/contracts';

function ticketSourcePdf(ticket: string) {
  const cover = 'BT /F1 11 Tf 50 750 Td (Statement cover) Tj ET\n';
  const table =
    [
      'BT /F1 11 Tf 50 750 Td (Ticket Number) Tj ET',
      'BT /F1 11 Tf 320 750 Td (Cost Price) Tj ET',
      'BT /F1 11 Tf 50 730 Td (' + ticket + ') Tj ET',
      'BT /F1 11 Tf 320 730 Td (80.0200) Tj ET',
    ].join('\n') + '\n';
  const stream = (content: string) =>
    '<< /Length ' + String(content.length) + ' >>\nstream\n' + content + 'endstream';
  const page = (content: number) =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents ' +
    String(content) +
    ' 0 R >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    page(6),
    page(7),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(cover),
    stream(table),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += String(index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(
    pdf +
      'xref\n0 8\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' +
      String(pdf.length) +
      '\n%%EOF\n',
    'ascii',
  );
}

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

test('New Receipt keeps the workspace navigation and matches the register inputs', async ({
  browser,
}, info) => {
  const { page, base, context } = await actor(browser, 'preparer', true);
  try {
    await page.setViewportSize({ width: 1272, height: 800 });
    await page.goto(base + '/ticketing');
    await expect(page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
    const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true });
    const registerDate = page.getByLabel('Entry date from', { exact: true });
    const [registerNavBox, registerDateBox] = await Promise.all([
      nav.boundingBox(),
      registerDate.boundingBox(),
    ]);
    if (!registerNavBox || !registerDateBox)
      throw new Error('Expected the receipt register and sidebar.');

    const catalogRequests = new Set<string>();
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/erp/' + trade + '/masters')) catalogRequests.add(path);
    });
    const optionsResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/erp/' + trade + '/masters/receipt-options',
    );
    await page.getByRole('link', { name: 'New Receipt', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New Receipt', exact: true })).toBeVisible();
    expect((await optionsResponse).ok()).toBe(true);
    expect([...catalogRequests]).toEqual(['/api/erp/' + trade + '/masters/receipt-options']);
    const branch = page.getByRole('combobox', { name: 'Issuing branch' });
    await expect((await openChoices(branch)).getByRole('option', { name: /KUL-HQ/ })).toBeVisible();
    await branch.press('Escape');
    await expect(page.getByLabel('Fiscal year', { exact: true })).not.toHaveAttribute(
      'placeholder',
      'From entry date',
    );

    const picker = page.getByRole('combobox', { name: 'Billed customer', exact: true });
    const walkIn = page.getByRole('checkbox', { name: 'Walk-in customer', exact: true });
    await picker.focus();
    await expect(picker).toHaveAttribute('aria-expanded', 'false');
    await picker.press('ArrowDown');
    await expect(page.getByRole('listbox', { name: 'Agents', exact: true })).toBeVisible();
    await picker.press('Escape');
    await walkIn.check();
    await expect(page.getByRole('listbox', { name: 'Cash customers', exact: true })).toHaveCount(0);
    await picker.click();
    await expect(page.getByRole('listbox', { name: 'Cash customers', exact: true })).toBeVisible();
    await walkIn.uncheck();
    await expect(picker).toHaveAttribute('aria-expanded', 'false');

    const editor = page.locator('.ticket-sale-editor');
    const receipt = editor.locator('.ticket-sale-main > .panel').first();
    const tickets = editor.locator('.ticket-sale-main > .panel').nth(1);
    const rail = editor.getByRole('complementary', { name: 'Sale totals and collection' });
    const account = rail.getByLabel('Receiving account', { exact: true });
    const ticketNumber = tickets.getByLabel('Ticket number 1', { exact: true });
    await expect(nav).toBeVisible();
    expect((await nav.boundingBox())?.width).toBeCloseTo(registerNavBox.width, 0);
    for (const group of [
      'Branch & Source',
      'Receipt',
      'Dates',
      'Agent & Balance',
      'Route & Sector',
      'Ticket Meta',
    ]) {
      await expect(receipt.getByRole('heading', { name: group, exact: true })).toBeVisible();
    }
    await expect(tickets.getByRole('button', { name: 'Submit', exact: true })).toBeVisible();
    await expect(tickets.getByRole('button', { name: 'Save draft', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Business date', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Backdate reason', { exact: true })).toHaveCount(0);
    await expect(
      tickets.getByRole('button', { name: 'Accounting details for ticket 1' }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print Receipt', exact: true })).toHaveCount(0);
    const controls = [
      receipt.getByLabel('Accounting date', { exact: true }),
      receipt.getByRole('combobox', { name: 'Issuing branch', exact: true }),
      receipt.getByRole('combobox', { name: 'Source', exact: true }),
      receipt.getByLabel('PNR', { exact: true }),
      receipt.getByLabel('Notes', { exact: true }),
      ticketNumber,
      rail.getByLabel('Fare', { exact: true }),
      account,
    ];
    for (const control of controls) {
      await expect(control).toBeVisible();
      expect((await control.boundingBox())?.height).toBeCloseTo(registerDateBox.height, 0);
    }

    const [receiptBox, railBox, ticketBox] = await Promise.all([
      receipt.boundingBox(),
      rail.boundingBox(),
      tickets.boundingBox(),
    ]);
    if (!receiptBox || !railBox || !ticketBox) throw new Error('Expected the receipt panels.');
    expect(receiptBox.y).toBeCloseTo(railBox.y, 0);
    expect(receiptBox.x + receiptBox.width).toBeLessThan(railBox.x);
    expect(ticketBox.y).toBeGreaterThanOrEqual(receiptBox.y + receiptBox.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1272,
    );
    await page.screenshot({ path: info.outputPath('new-receipt-desktop.png'), fullPage: true });

    const payment = rail.locator('#sale-payment-plan');
    await expect(payment).toBeHidden();
    await account.focus();
    await expect(account).toHaveAttribute('aria-expanded', 'false');
    await expect(payment).toBeHidden();
    const accounts = await openChoices(account);
    await expect(accounts.getByText('Cash', { exact: true })).toBeVisible();
    await expect(accounts.getByText('Bank', { exact: true })).toBeVisible();
    await expect(payment).toBeHidden();
    await chooseOption(account, { index: 1 });
    await expect(rail.getByLabel('Payment amount 1', { exact: true })).toBeVisible();
    const [receiptWithPayment, ticketsWithPayment, openRail] = await Promise.all([
      receipt.boundingBox(),
      tickets.boundingBox(),
      rail.boundingBox(),
    ]);
    if (!receiptWithPayment || !ticketsWithPayment || !openRail)
      throw new Error('Expected the receipt and expanded payment panels.');
    expect(openRail.height).toBeGreaterThan(railBox.height);
    expect(ticketsWithPayment.y - receiptWithPayment.y).toBeCloseTo(ticketBox.y - receiptBox.y, 0);
    await rail.locator('#sale-payment-plan > summary').click();
    await expect(rail.getByLabel('Payment amount 1', { exact: true })).toBeHidden();

    await page.getByRole('button', { name: 'Collapse navigation', exact: true }).click();
    await expect(nav).toBeVisible();
    await expect
      .poll(async () => (await nav.boundingBox())?.width ?? 0)
      .toBeLessThan(registerNavBox.width);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('link', { name: 'Data List', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Expand navigation', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('link', { name: 'New Receipt', exact: true }).click();

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(nav).toBeVisible();
    await expect(ticketNumber).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1024,
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(receipt).toBeVisible();
    await expect(ticketNumber).toBeVisible();
    expect((await ticketNumber.boundingBox())?.height).toBeCloseTo(registerDateBox.height, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click();
    await expect(nav).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await page.screenshot({ path: info.outputPath('new-receipt-mobile.png'), fullPage: true });
  } finally {
    await context.close();
  }
});

test('saving a walk-in sale creates one direct customer with the receipt', async ({
  browser,
}, info) => {
  const maker = await actor(browser, 'preparer', true);
  const { page, base, context, api } = maker;
  try {
    const { customer, supplier, bank } = await lookups(maker);
    const dashboardBefore = await reports(maker, jan('20'));
    page.setDefaultTimeout(12_000);
    const source = await createSaleSource(maker, 'WALKIN-TEST', 'Walk-in test source');
    await value(
      await api(trade + '/masters', 'POST', {
        operationId: randomUUID(),
        kind: 'carrier',
        code: 'WX',
        name: '232',
      }),
    );
    const passenger = 'Synthetic Walk-in Traveller';
    const phone = '+60 12-000 7788';
    const findCustomers = (name: string) =>
      api(trade + '/lookups?' + new URLSearchParams({ search: name }).toString()).then((response) =>
        value<TicketLookups>(response),
      );

    await page.goto(base + '/ticketing/new-sale');
    await chooseOption(page.getByLabel('Issuing branch'), { index: 1 });
    await chooseOption(page.getByLabel('Source', { exact: true }), source);
    await page.getByRole('checkbox', { name: 'Walk-in customer' }).check();
    await expect(page.getByLabel('Billed customer')).toHaveValue('');
    await expect(page.getByLabel('Billed customer')).toHaveAttribute(
      'placeholder',
      'Create customer on save',
    );
    await page.getByLabel('Sector', { exact: true }).fill('KUL-DAC');
    await chooseOption(page.getByLabel('Default carrier'), 'WX');
    await page.getByLabel('PNR', { exact: true }).fill('WALK01');
    await page.getByLabel('Ticket number 1').fill('232000012345');
    await page.getByLabel('Passenger 1').fill(passenger);
    await page.getByLabel('Supplier cost 1').fill('1200');
    await page.getByLabel('Selling amount 1').fill('1300');

    await chooseOption(page.getByLabel('Receiving account', { exact: true }), bank.id);
    await page.getByLabel('Payment reference 1').fill('WALKIN-BANK-01');
    await page.getByLabel('Payment amount 1').fill('1300');
    expect((await findCustomers(passenger)).customers).toHaveLength(0);
    // Validation and lookup messages can also appear inside the phone label.
    const customerPhone = page.getByRole('textbox', { name: /^Customer phone\b/ });
    await expect(customerPhone).toHaveAttribute('type', 'tel');
    await customerPhone.fill('1234');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(
      page.getByText('Enter a customer phone number with 7 to 15 digits.'),
    ).toBeVisible();
    await customerPhone.fill(phone);

    const saveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/erp/' + trade + '/documents',
    );
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const response = await saveResponse;
    if (!response.ok()) throw new Error('Walk-in receipt save failed: ' + (await response.text()));
    const input = recordWalkInSaleSchema.parse(response.request().postDataJSON());
    await page.waitForURL(/\/ticketing\/[a-f0-9-]{36}$/);
    await expect(page.getByRole('heading', { name: /^TR-\d{4}-\d{6,}$/ })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Supplier settlement' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Print Receipt', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Intended Collection' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Document and Posting Details' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Issued Tickets' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Customer statement' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add settlement details' })).toBeVisible();
    const refund = page
      .locator('.ticket-action-row')
      .getByRole('button', { name: 'Refund', exact: true });
    await refund.click();
    await expect(
      page.getByText('Add settlement details and post this receipt before issuing a refund.'),
    ).toBeVisible();
    await refund.click();
    await expect(refund).toHaveAttribute('aria-expanded', 'false');
    const workflow = page.getByRole('heading', { name: 'Workflow Actions' });
    const history = page.getByRole('heading', { name: 'Action History' });
    await page.getByRole('button', { name: 'Collapse navigation' }).click();
    await page.setViewportSize({ width: 1286, height: 760 });
    const workflowDesktop = await workflow.boundingBox();
    const historyDesktop = await history.boundingBox();
    expect(workflowDesktop?.y).toBe(historyDesktop?.y);
    expect(historyDesktop?.x).toBeGreaterThan(workflowDesktop?.x ?? 0);
    await page.screenshot({ path: info.outputPath('saved-receipt-desktop.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    const workflowMobile = await workflow.boundingBox();
    const historyMobile = await history.boundingBox();
    expect(historyMobile?.y).toBeGreaterThan(workflowMobile?.y ?? 0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('saved-receipt-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 960 });
    const id = new URL(page.url()).pathname.split('/').at(-1);
    if (!id) throw new Error('Missing walk-in receipt ID');

    const saved = await value<TicketDetail>(await api(trade + '/documents/' + id));
    const matches = (await findCustomers(passenger)).customers;
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      id: saved.document.customerId,
      kind: 'direct',
      name: passenger,
      phone,
    });
    expect(saved.document).toMatchObject({ customer: passenger, status: 'draft', journalId: null });
    expect(saved.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'create',
          actorId: saved.document.preparedBy,
          actorName: 'Demo preparer',
        }),
      ]),
    );
    await expect(page.getByRole('cell', { name: 'Demo preparer', exact: true })).toBeVisible();
    expect(saved.draft).toMatchObject({ settlementReference: '', customerPhone: phone });
    await expect(page.getByText(phone, { exact: true })).toBeVisible();
    if (saved.draft.kind !== 'sale') throw new Error('Expected a recorded sale');
    expect(saved.draft.supplierId).toBeUndefined();
    expect(saved.collectionPlan?.payments).toMatchObject([
      { accountId: bank.id, amount: '1300.0000' },
    ]);

    const replays = await Promise.all([
      api(trade + '/documents', 'POST', input),
      api(trade + '/documents', 'POST', input),
    ]);
    for (const response of replays) {
      expect(await value<Outcome>(response)).toMatchObject({
        id,
        documentNumber: saved.document.documentNumber,
      });
    }
    expect((await findCustomers(passenger)).customers).toHaveLength(1);

    const receiptNumber = saved.document.documentNumber;
    if (!receiptNumber) throw new Error('Missing recorded receipt number');
    const matchedPhone = await value<TicketSaleRegister>(
      await api(trade + '/sales-register', 'POST', {
        phone: '120007788',
        receiptNumber,
      }),
    );
    expect(matchedPhone.items).toEqual([expect.objectContaining({ id, contactPhone: phone })]);
    await page.goto(base + '/ticketing');
    await expect(
      page
        .getByRole('table', { name: 'Sale receipts', exact: true })
        .getByRole('link', { name: receiptNumber }),
    ).toBeVisible();

    await page.goto(base + '/cash-customer');
    const cashPending = page.getByRole('table', { name: 'Receipts pending accounting' });
    await expect(cashPending.getByRole('link', { name: receiptNumber })).toBeVisible();

    const entryDate = jan('20');
    const {
      supplierId: _supplier,
      settlementReference: _settlement,
      ...agentDraft
    } = sale(customer.id, supplier.id, entryDate, '0010000477221', '500', '320');
    const agentPhone = '+60 10-000 5566';
    const agentReceipt = await value<Outcome & { documentNumber: string }>(
      await api(trade + '/documents', 'POST', {
        operationId: randomUUID(),
        recordReceipt: true,
        draft: { ...agentDraft, customerPhone: agentPhone },
      }),
    );
    const agentNumber = agentReceipt.documentNumber;
    if (!agentNumber) throw new Error('Missing recorded agent receipt number');
    const agentRegister = await value<TicketSaleRegister>(
      await api(trade + '/sales-register', 'POST', {
        receiptNumber: agentNumber,
        phone: '100005566',
      }),
    );
    expect(agentRegister.items).toEqual([
      expect.objectContaining({ id: agentReceipt.id, contactPhone: agentPhone }),
    ]);
    expect((await lookups(maker)).customer.phone).toBe(customer.phone);

    const otherDraft = await value<Outcome>(
      await api(trade + '/documents', 'POST', {
        operationId: randomUUID(),
        draft: sale(customer.id, supplier.id, entryDate, '0010000477222'),
      }),
    );
    const register = await value<TicketSaleRegister>(
      await api(trade + '/sales-register', 'POST', {
        status: 'pending_accounting',
        customerId: customer.id,
      }),
    );
    expect(register.items.map((row) => row.id)).toContain(agentReceipt.id);
    expect(register.items.map((row) => row.id)).not.toContain(otherDraft.id);

    await page.goto(base);
    const activity = page.getByRole('table', { name: 'Receipts pending accounting' });
    await expect(activity.getByRole('link', { name: receiptNumber })).toBeVisible();
    await expect(activity.getByRole('link', { name: agentNumber })).toBeVisible();
    expect((await reports(maker, entryDate)).sales).toEqual(dashboardBefore.sales);

    await page.goto(
      base +
        '/agent-statement?' +
        new URLSearchParams({ from: entryDate, to: entryDate }).toString(),
    );
    await chooseOption(page.getByRole('combobox', { name: 'Agent', exact: true }), customer.id);
    await page.getByRole('button', { name: 'Date View' }).click();
    await expect(activity.getByRole('link', { name: agentNumber })).toBeVisible();
    await expect(activity.getByRole('link', { name: receiptNumber })).toHaveCount(0);
    await expect(page.getByText('No posted transactions in this date range.')).toBeVisible();

    await page.getByRole('link', { name: /View all .* in Receipt/ }).click();
    const receiptHistory = page.getByRole('table', { name: 'Sale receipts', exact: true });
    await expect(receiptHistory.getByRole('link', { name: agentNumber })).toBeVisible();
    await expect(receiptHistory.getByRole('link', { name: receiptNumber })).toHaveCount(0);
    await expect(page.getByLabel('Search by', { exact: true })).toHaveValue('receiptNumber');
    await page.getByLabel('Receipt number', { exact: true }).fill(agentNumber);
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'List View', exact: true }).click();
    await expect(page.getByLabel('Applied filters')).toContainText(agentNumber);
    await expect(receiptHistory.getByRole('row')).toHaveCount(2);

    const failedName = 'Synthetic Walk-in Rollback';
    // Exercise the overpayment check independently of duplicate customer and ticket checks.
    const failed = await api(trade + '/documents', 'POST', {
      ...input,
      operationId: randomUUID(),
      collectionPlan: {
        payments: input.collectionPlan?.payments.map((payment) => ({ ...payment, amount: '1400' })),
      },
      draft: {
        ...input.draft,
        customerPhone: '+60 12-000 7799',
        pnr: 'WALK02',
        lines: input.draft.lines.map((line) => ({
          ...line,
          passenger: failedName,
          ticketNumber: '232000012346',
        })),
      },
    });
    expect(failed.status()).toBe(422);
    expect((await findCustomers(failedName)).customers).toHaveLength(0);
  } finally {
    await context.close();
  }
});

test('Receipt filters stay in place as their fields open and close', async ({ browser }, info) => {
  const { page, base, context } = await actor(browser, 'developer');
  try {
    await page.goto(base + '/ticketing');
    await expect(page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Sale receipts', exact: true })).toBeVisible();
    await expect(page.getByLabel('Applied filters')).not.toContainText('Entry date');
    const options = page.getByRole('group', { name: 'Optional filters' });
    await expect(options).toBeHidden();
    await page.getByRole('button', { name: 'More filters', exact: true }).click();
    await expect(options).toBeVisible();
    const fields = page.getByRole('group', { name: 'Filter values', includeHidden: true });
    const carrier = options.getByRole('checkbox', { name: 'Filter by Carrier' });
    const customer = options.getByRole('checkbox', { name: 'Filter by Agent / customer' });
    const carrierValue = page.getByLabel('Carrier', { exact: true });
    const positions = () =>
      options.getByRole('checkbox').evaluateAll((inputs) =>
        inputs.map((input) => {
          const bounds = input.getBoundingClientRect();
          return [
            bounds.x + window.scrollX,
            bounds.y + window.scrollY,
            bounds.width,
            bounds.height,
          ];
        }),
      );

    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(fields).toBeHidden();
      const before = await positions();
      await carrier.focus();
      await page.keyboard.press('Space');
      await expect(carrier).toBeChecked();
      await expect(carrier).toBeFocused();
      await customer.check();
      await expect(carrierValue).toBeVisible();
      await expect(page.getByLabel('Agent / customer', { exact: true })).toBeVisible();
      expect(await positions()).toEqual(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      if (width !== 820) {
        await page.screenshot({
          path: info.outputPath('receipt-filters-' + String(width) + '.png'),
        });
      }
      await customer.uncheck();
      await carrier.uncheck();
    }

    await carrier.check();
    await carrierValue.fill('MH');
    await carrier.uncheck();
    await carrier.check();
    await expect(carrierValue).toHaveValue('MH');
    await carrier.uncheck();
    await options.getByRole('checkbox', { name: 'Filter by PNR' }).check();
    const pnr = page.getByLabel('PNR', { exact: true });
    await pnr.fill('VISUI12');
    const submitted = page.waitForResponse(
      (response) =>
        response.url().includes('/sales-register') &&
        response.request().method() === 'POST' &&
        response.request().postData()?.includes('VISUI12') === true,
    );
    await pnr.press('Enter');
    const result = await submitted;
    expect(result.status()).toBe(200);
    expect(result.request().postDataJSON()).toMatchObject({ pnr: 'VISUI12' });
    expect(result.request().postDataJSON()).not.toHaveProperty('carrier');
    expect(result.request().postDataJSON()).not.toHaveProperty('customerId');
    await expect(page.getByLabel('Applied filters')).toContainText('PNR \u00b7 VISUI12');
    await expect(page.getByText('No receipts match these filters')).toBeVisible();
    await page.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await expect(fields).toBeHidden();
    await expect(page.getByLabel('Applied filters')).not.toContainText('VISUI12');
    await expect(options).toBeHidden();
    await page.getByLabel('Search by', { exact: true }).selectOption('ticket');
    await page.getByLabel('Ticket', { exact: true }).fill('12');
    await page.getByRole('button', { name: 'List View', exact: true }).click();
    await expect(page.getByLabel('Ticket', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  } finally {
    await context.close();
  }
});

test('finance review compares airline billing and split bank receipts, then exports close and MyInvois evidence', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const [maker, checker, reader] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
    actor(browser, 'reader'),
  ]);
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank } = await lookups(maker);
    const date = jan('20');
    const ticket = '0000000992001';
    const saleResult = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, date, ticket, '200', '120'),
    );
    await postTicket(maker, checker, voucher(customer.id, bank.id, date, saleResult.id, '40'));
    await postTicket(maker, checker, voucher(customer.id, bank.id, date, saleResult.id, '60'));
    const ledger = await value<AccountLedgerReport>(
      await maker.api(`accounting/ledger/account?accountId=${bank.id}&from=${date}&to=${date}`),
    );
    expect(ledger.items).toHaveLength(2);

    const { page, base } = maker;
    page.setDefaultTimeout(15_000);
    await page.goto(base + '/airline-review');
    await page.getByLabel('From', { exact: true }).fill(date);
    await page.getByLabel('To', { exact: true }).fill(date);
    await page.getByRole('button', { name: 'Load ERP records' }).click();
    await page.getByLabel('ERP purchase source').selectOption('Synthetic booking desk');
    const airlineFile = {
      name: 'bsp.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'reference,date,kind,ticket,carrier,currency,amount,expected_commission,billed_commission,expected_override,billed_override,dispute_deadline,evidence',
          `BSP-1,${date},sale,${ticket},001,MYR,125,10,8,5,0,,Billing page 4 and contract`,
          `ADM-1,${date},debit_memo,,001,MYR,60,,,,,${jan('28')},ADM notice 1`,
        ].join('\n'),
      ),
    };
    await page.getByLabel('Airline billing CSV').setInputFiles(airlineFile);
    const airlineGrid = page.getByRole('table', { name: 'Airline billing review' });
    await expect(airlineGrid).toContainText('5 variance');
    await expect(airlineGrid).toContainText('Commission 2');
    await expect(airlineGrid).toContainText('Override 5');
    await expect(airlineGrid).toContainText(jan('28'));
    await page.getByLabel('Memo status').selectOption('resolved');
    await page.getByLabel('Dispute or resolution evidence').fill('Carrier resolution ref 1');
    await expect(page.getByText('2 billing lines · 1 open exceptions')).toBeVisible();
    const airlineDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export evidence', exact: true }).click();
    const airlineExport = await airlineDownload;
    await page.getByLabel('Memo status').selectOption('open');
    await expect(page.getByText('2 billing lines · 2 open exceptions')).toBeVisible();
    await page.getByLabel('Restore debit memo evidence').setInputFiles(await airlineExport.path());
    await expect(page.getByText('2 billing lines · 1 open exceptions')).toBeVisible();

    await expect(page.getByRole('link', { name: 'Open BSPlink settings' })).toHaveAttribute(
      'href',
      base + '/settings/bsplink',
    );
    const bspUpload = page.getByLabel('BSPlink report file');
    const readReport = page.getByRole('button', { name: 'Read report columns' });
    const amountColumn = page.getByRole('combobox', {
      name: 'Billing amount to compare',
      exact: true,
    });
    await bspUpload.setInputFiles(join(__dirname, 'fixtures/ticket-compare.xlsx'));
    await readReport.click();
    await expect(amountColumn).toHaveValue('');
    await amountColumn.selectOption({ label: '2 · Net Cost' });
    await expect(page.getByRole('table', { name: 'Report mapping preview' })).toContainText(
      '80.0200',
    );

    await bspUpload.setInputFiles({
      name: 'agent-billing.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Agent Billing Details',
          'Document Type,Document Number,Airline Code,Issue Date,Currency,Net Cost',
          `TKTT,${ticket},001,20/01/${year},MYR,120.0200`,
          `ACMM,MEMO-101,001,20/01/${year},MYR,5.0000`,
          'Totals,,,,,125.0200',
        ].join('\n'),
      ),
    });
    await readReport.click();
    await expect(page.getByLabel('Header row')).toHaveValue('2');
    await page.getByLabel('Last data row').fill('4');
    await page.getByRole('combobox', { name: 'Text date format' }).selectOption('day-first');
    await expect(amountColumn).toHaveValue('');
    await amountColumn.selectOption({ label: '6 · Net Cost' });
    await page.getByRole('button', { name: 'Use report for reconciliation' }).click();
    await expect(page.getByText('agent-billing.csv · 1 mapped transactions')).toBeVisible();
    await expect(airlineGrid).toContainText('0.02 variance');
    await expect(page.getByText('row 4 · ACMM · MEMO-101')).toBeVisible();
    await expect(page.getByText('1 billing lines · 2 open exceptions')).toBeVisible();

    await reader.page.goto(reader.base + '/airline-review');
    await expect(reader.page.getByText('Access restricted', { exact: true })).toBeVisible();

    await page.goto(base + '/bank-review');
    await page.getByLabel('From', { exact: true }).fill(date);
    await page.getByLabel('To', { exact: true }).fill(date);
    await chooseOption(page.getByRole('combobox', { name: 'Bank account', exact: true }), bank.id);
    await page.getByLabel('Bank statement CSV').setInputFiles({
      name: 'bank.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'reference,date,currency,amount,ledger_references,evidence',
          `BANK-1,${date},MYR,100,,Statement line 1`,
          `BANK-2,${date},MYR,7,,Statement line 2`,
        ].join('\n'),
      ),
    });
    await page.getByText('Gateway payout matching (optional)').click();
    await page.getByLabel('Gateway payout CSV (optional)').setInputFiles({
      name: 'payout.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'reference,payout_reference,date,currency,kind,amount,bank_reference,evidence',
          `CAP-1,PAY-1,${date},MYR,capture,120,,Batch row 1`,
          `REF-1,PAY-1,${date},MYR,refund,-10,,Batch row 2`,
          `FEE-1,PAY-1,${date},MYR,fee,-10,,Batch row 3`,
          `OUT-1,PAY-1,${date},MYR,payout,100,BANK-1,Batch row 4`,
        ].join('\n'),
      ),
    });
    await expect(page.getByText('payout.csv · 4 rows')).toBeVisible();
    await page.getByRole('button', { name: 'Find matches' }).click();
    await expect(page.getByRole('table', { name: 'Bank match review' })).toContainText(
      'Unique split deposit on the same date',
    );
    await expect(page.getByRole('table', { name: 'Gateway payouts' })).toContainText(
      'Gateway breakdown agrees',
    );
    await expect(page.getByRole('table', { name: 'Bank match review' })).toContainText(
      'No corresponding posted bank entry',
    );
    await page.getByRole('checkbox', { name: 'Confirm BANK-1' }).check();
    await page.getByRole('checkbox', { name: 'Confirm PAY-1' }).check();
    const bankDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export evidence' }).click();
    const bankExport = await bankDownload;
    const bankExportPath = await bankExport.path();
    const stored = JSON.parse(await readFile(bankExportPath, 'utf8')) as {
      payload: { outstanding: number };
    };
    expect(stored.payload.outstanding).toBe(1);

    await page.goto(base + '/close-review');
    await page.getByLabel('Fiscal year').selectOption({ label: 'Browser fixture financial year' });
    await page
      .getByRole('combobox', { name: 'Accounting period', exact: true })
      .selectOption({ label: 'Browser fixture period · open' });
    await expect(
      page.getByText(/Opening, period and closing debits and credits agree/),
    ).toBeVisible();
    await page.getByLabel('Add bank or airline review exports').setInputFiles({
      name: bankExport.suggestedFilename(),
      mimeType: 'application/json',
      buffer: await readFile(bankExportPath),
    });
    await expect(page.getByText(/bank-review.*1 open items/)).toBeVisible();
    const closeDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export close evidence pack' }).click();
    const pack = JSON.parse(await readFile(await (await closeDownload).path(), 'utf8')) as {
      payload: { attestation: unknown; unverifiedItems: number };
    };
    expect(pack.payload.attestation).toBeNull();
    expect(pack.payload.unverifiedItems).toBe(1);
    for (const [label, reference] of [
      ['Statement coverage', 'Synthetic bank coverage list'],
      ['Outstanding reconciliations', 'Finance timing item review 01'],
      ['MyInvois validation and corrections', 'Synthetic review reporting reference'],
      ['Independent finance sign-off', 'Synthetic independent approval reference'],
    ] as const) {
      await page.getByLabel(label).fill(reference);
    }
    await page.getByRole('checkbox', { name: 'Attest to the referenced close review' }).check();
    const signedDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export close evidence pack' }).click();
    const signedPack = JSON.parse(await readFile(await (await signedDownload).path(), 'utf8')) as {
      payload: { attestation: { ledgerVersion: string }; accountingPeriod: { status: string } };
    };
    expect(signedPack.payload.attestation.ledgerVersion).toBe(ledger.ledgerVersion);
    expect(signedPack.payload.accountingPeriod.status).toBe('open');

    const invoice = await value<Outcome>(
      await maker.api(trade + '/vouchers', 'POST', {
        operationId: randomUUID(),
        draft: {
          kind: 'tax-invoice',
          entryDate: date,
          status: 'ready_for_review',
          passengerName: 'Synthetic traveller',
          discount: '0',
          taxAmount: '0',
          advanceAmount: '0',
          lines: [{ description: 'Synthetic service', quantity: '1', unitAmount: '100' }],
        },
      }),
    );
    await page.goto(base + '/tax-invoices/' + invoice.id);
    await expect(page.getByRole('link', { name: 'Open MyInvois settings' })).toHaveAttribute(
      'href',
      base + '/settings/myinvois',
    );
    const logStatus = async (state: string, document: string, submission: string) => {
      await page.getByLabel('Reported portal status').selectOption(state);
      await page.getByLabel('Submission ID').fill(submission);
      await page
        .getByLabel(state === 'correction' ? 'Correction document UUID' : 'Document UUID', {
          exact: true,
        })
        .fill(document);
      await page.getByLabel('Portal evidence reference').fill('Synthetic portal reference');
      if (state === 'correction') {
        await page.getByLabel('Correction type').selectOption('credit_note');
        await page.getByLabel('Reason', { exact: true }).fill('Synthetic billing correction');
      }
      await page.getByRole('button', { name: 'Record portal evidence' }).click();
    };
    await logStatus('submitted', '', 'SUBMIT-1234568');
    await logStatus('valid', 'DOC-12345678', 'WRONG-111111');
    await expect(page.getByText('Portal evidence could not be recorded')).toBeVisible();
    await logStatus('valid', 'DOC-12345678', 'SUBMIT-1234568');
    await logStatus('correction', 'REPLACEMENT-1234', 'SUBMIT-1234569');
    const history = page.getByRole('table', { name: 'Reported MyInvois history' });
    await expect(history).toContainText('Validated correction');
    await expect(history).toContainText('Original DOC-12345678');
    const portalDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export evidence', exact: true }).click();
    const portalExport = await portalDownload;
    await page.reload();
    await page
      .getByLabel('Restore exported portal evidence')
      .setInputFiles(await portalExport.path());
    await expect(history).toContainText('REPLACEMENT-1234');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
  }
});
test('Settings isolates provider pages and saves the MyInvois environment per legal company', async ({
  browser,
}) => {
  const [developer, finance] = await Promise.all([
    actor(browser, 'developer'),
    actor(browser, 'checker'),
  ]);
  const path = 'integrations/portal-settings';
  try {
    const { page, base } = developer;
    const change = { version: 0, myInvoisEnvironment: 'production' };
    expect((await developer.api(path, 'PATCH', change)).status()).toBe(403);
    expect((await finance.api(path, 'PATCH', change)).status()).toBe(403);

    const navigation = page.getByRole('navigation', { name: 'Accounting navigation' });
    await navigation.locator('summary[aria-label="Settings"]').click();
    const openSetting = async (name: string, route: string) => {
      const link = navigation.getByRole('link', { name, exact: true });
      await link.click();
      await expect(page).toHaveURL(base + '/settings/' + route);
      await expect(link).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeInViewport();
      await expect(page.locator('main #bsplink, main #sabre, main #myinvois')).toHaveCount(1);
      await expect(page.locator('main #' + route)).toBeVisible();
    };
    await openSetting('BSPlink', 'bsplink');
    await expect(page.getByRole('link', { name: 'Sign in to BSPlink via IATA' })).toHaveAttribute(
      'href',
      'https://portal.iata.org/',
    );
    await openSetting('Sabre', 'sabre');
    await expect(page.getByRole('link', { name: 'Sign in to Sabre Central' })).toHaveAttribute(
      'href',
      'https://central.sabre.com/marketplace',
    );
    await openSetting('MyInvois', 'myinvois');
    await expect(page.getByRole('link', { name: 'Sign in to BSPlink via IATA' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Sign in to Sabre Central' })).toHaveCount(0);
    const environment = page.getByRole('combobox', { name: 'MyInvois environment' });
    await expect(environment).toHaveValue('sandbox');
    await environment.selectOption('production');
    const save = page.getByRole('button', { name: 'Save environment' });
    await save.click();
    const mfa = page.getByRole('dialog', { name: 'Verify your authenticator' });
    await mfa.getByLabel('Verification code').fill('417825');
    await mfa.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(mfa).toBeHidden();
    await save.click();
    await expect(
      page.getByRole('link', { name: 'Sign in to MyInvois Production' }),
    ).toHaveAttribute('href', 'https://myinvois.hasil.gov.my/');
    await page.reload();
    await expect(environment).toHaveValue('production');
    expect((await developer.api(path, 'PATCH', change)).status()).toBe(409);

    const second = await page
      .getByLabel('Legal company')
      .locator('option')
      .evaluateAll(
        (options, current) =>
          options
            .map((option) => (option as HTMLOptionElement).value)
            .find((option) => Boolean(option && option !== current)),
        base,
      );
    if (!second) throw new Error('The other legal company fixture is missing.');
    await page.goto(second + '/settings/myinvois');
    await expect(environment).toHaveValue('sandbox');
    await expect(page.getByRole('link', { name: 'Sign in to MyInvois Sandbox' })).toHaveAttribute(
      'href',
      'https://preprod.myinvois.hasil.gov.my/',
    );

    const invoice = await value<Outcome>(
      await developer.api(trade + '/vouchers', 'POST', {
        operationId: randomUUID(),
        draft: {
          kind: 'tax-invoice',
          entryDate: jan('21'),
          status: 'ready_for_review',
          passengerName: 'Synthetic settings check',
          discount: '0',
          taxAmount: '0',
          advanceAmount: '0',
          lines: [{ description: 'Synthetic service', quantity: '1', unitAmount: '100' }],
        },
      }),
    );
    await page.goto(base + '/tax-invoices/' + invoice.id);
    await expect(page.getByText('Portal environment Production')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'MyInvois environment' })).toHaveCount(0);

    await finance.page.goto(finance.base + '/settings#myinvois');
    await expect(finance.page).toHaveURL(finance.base + '/settings/myinvois');
    await expect(
      finance.page.getByRole('combobox', { name: 'MyInvois environment' }),
    ).toBeDisabled();
    await value(await developer.api(path, 'PATCH', { version: 1, myInvoisEnvironment: 'sandbox' }));
  } finally {
    await Promise.all([developer.context.close(), finance.context.close()]);
  }
});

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
test('staff chat keeps private messages and drafts separate from ticketing', async ({
  browser,
}) => {
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'checker', true);
  try {
    const a = maker.page;
    const b = checker.page;
    const launch = (tab: Page) => tab.getByRole('button', { name: /Open staff chat/ });
    const panel = (tab: Page) => tab.getByRole('region', { name: 'Staff chat' });
    const message = 'Dummy message ' + randomUUID();
    await launch(a).click();
    await panel(a).getByRole('searchbox').fill('checker');
    await panel(a)
      .getByRole('button', { name: /Demo checker/i })
      .first()
      .click();
    const box = panel(a).getByRole('textbox', { name: 'Message' });
    await box.fill(message);
    await panel(a).getByRole('button', { name: 'Minimize chat' }).click();
    await launch(a).click();
    await expect(box).toHaveValue(message);
    await box.press('Enter');
    await expect(panel(a).getByText(message, { exact: true })).toHaveCount(1);
    await b.bringToFront();
    await expect(launch(b)).toHaveAccessibleName(/unread/, { timeout: 25000 });
    await launch(b).click();
    await panel(b)
      .getByRole('button', { name: /Demo preparer/i })
      .first()
      .click();
    await expect(panel(b).getByText(message, { exact: true })).toBeVisible();
    await expect(panel(a).getByLabel('Read').last()).toBeVisible({ timeout: 18000 });
    await panel(b)
      .getByRole('textbox', { name: 'Message' })
      .fill('Reply ' + message);
    await panel(b).getByRole('button', { name: 'Send message' }).click();
    await a.bringToFront();
    await expect(panel(a).getByText('Reply ' + message, { exact: true })).toBeVisible();
    await a.reload();
    await launch(a).click();
    await panel(a)
      .getByRole('button', { name: /Demo checker/i })
      .first()
      .click();
    await expect(panel(a).getByText(message, { exact: true })).toHaveCount(1);
    await panel(a).getByRole('button', { name: 'Back to staff' }).click();
    await panel(a)
      .getByRole('button', { name: /Groups/ })
      .click();
    await panel(a)
      .getByRole('button', { name: /New group/ })
      .click();
    await panel(a).getByLabel('Group name').fill('Operations desk');
    await panel(a)
      .getByRole('checkbox', { name: /Demo checker/i })
      .check();
    await panel(a).getByRole('button', { name: 'Create group' }).click();
    await panel(a)
      .getByRole('button', { name: /Operations desk/ })
      .click();
    await panel(a)
      .locator('input[type=file]')
      .setInputFiles({
        name: 'demo.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Test only'),
      });
    await expect(panel(a).getByText(/demo.txt/)).toBeVisible();
    await box.fill('Group note');
    await box.press('Enter');
    await expect(panel(a).getByText('Group note', { exact: true })).toBeVisible();
    await panel(a).getByRole('button', { name: 'React to message' }).click();
    await panel(a).getByRole('button', { name: '👍' }).click();
    await expect(panel(a).getByText('👍 1')).toBeVisible();
    await panel(a).getByRole('button', { name: 'Reply to message' }).click();
    await box.fill('Follow-up');
    await box.press('Enter');
    await expect(panel(a).locator('blockquote')).toHaveText('Group note');
    await panel(a).getByRole('button', { name: 'Add to Calendar' }).last().click();
    await expect(panel(a).getByLabel('Title', { exact: true })).toHaveValue('Follow-up');
    await panel(a).getByRole('button', { name: 'Save to Calendar' }).click();
    await expect(panel(a).getByText('Saved to Calendar')).toBeVisible({ timeout: 20000 });
    await panel(a).getByRole('button', { name: 'Prepare link in chat' }).click();
    await expect(box).toHaveValue(/^Workspace link · \/calendar\?entry=/);
    await box.press('Enter');
    await expect(panel(a).getByRole('link', { name: 'Open Calendar entry' })).toBeVisible();
    await panel(a).getByRole('button', { name: 'Back to staff' }).click();
    await panel(a).getByRole('button', { name: 'Support' }).click();
    await panel(a).getByRole('button', { name: 'New request' }).click();
    await panel(a).getByLabel('Subject').fill('Local trial');
    await panel(a).getByLabel('Describe the issue').fill('Synthetic test only');
    await panel(a).getByRole('button', { name: 'Save request' }).click();
    await expect(panel(a).getByText('Synthetic test only')).toBeVisible();
    await panel(a).getByRole('button', { name: 'Close request' }).click();
    await panel(a).getByRole('button', { name: 'Reopen request' }).click();
    await expect(panel(a).getByText('Reopened by staff')).toBeVisible();
    await panel(a)
      .getByRole('button', { name: /^Seri AI/ })
      .click();
    const assistant = panel(a).getByRole('region', { name: 'Seri AI' });
    await assistant.getByText('Daily schedule').click();
    await assistant.getByLabel('09:00').check();
    await assistant.getByLabel('18:00').check();
    await assistant.getByRole('button', { name: /briefing/i }).click();
    await expect(assistant.getByText('EMAIL PREVIEW · LOCAL ONLY')).toBeVisible({ timeout: 30000 });
    await expect(assistant).not.toContainText(message);
    await assistant.getByLabel('Ask Seri AI').fill('Delete all tickets');
    await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(assistant.getByText(/Only posted ticket sales/)).toBeVisible();
    await expect(assistant.getByRole('link')).toHaveCount(0);
    await panel(a)
      .getByRole('button', { name: /^Staff(?: •)?$/ })
      .click();
    await panel(a)
      .getByRole('button', { name: /Demo checker/i })
      .first()
      .click();
    await a.setViewportSize({ width: 375, height: 690 });
    await expect(panel(a)).toBeInViewport({ ratio: 1 });
    await panel(a).getByRole('textbox', { name: 'Message' }).press('Escape');
    await expect(panel(a)).toHaveCount(0);
    await a.emulateMedia({ media: 'print' });
    await expect(launch(a)).toBeHidden();
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});
async function actor(browser: Browser, who: string, recoverUnavailableWorkspace = false) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1440, height: 960 },
  });
  const page = await context.newPage();
  await page.goto('/sign-in');
  await page
    .getByLabel('Username or email address', { exact: true })
    .fill(who + '@workspace.example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('Local-accounting-demo-only!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const legalCompany = page.getByLabel('Legal company');
  if (recoverUnavailableWorkspace) {
    const unavailable = page.getByText('Service unavailable', { exact: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(legalCompany.or(unavailable).first()).toBeVisible({ timeout: 25_000 });
      if (!(await unavailable.isVisible())) break;
      await page.reload();
    }
  }
  await expect(legalCompany).not.toHaveValue('');
  await page.waitForURL(/\/workspace\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/i);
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

test('Calendar saves multiple entries on one date and time with separate reminders', async ({
  browser,
}) => {
  const { context, page, base, api } = await actor(browser, 'administrator', true);
  page.setDefaultTimeout(12_000);
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const query = 'operations/calendar?from=' + date + '&to=' + date;
  const marker = randomUUID().slice(0, 8);
  const timedTitle = 'Timed task ' + marker;
  const allDayTitle = 'All-day note ' + marker;
  const otherTimedTitle = 'Another timed entry ' + marker;
  const extraTitle = 'Another all-day entry ' + marker;
  const formattedDate = new Intl.DateTimeFormat('en-MY', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'));
  const row = (table: Locator, time: string) =>
    table.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: time, exact: true }),
    });
  try {
    const initial = await value<{ assignees: { id: string }[] }>(await api(query));
    await value(
      await api('operations/calendar', 'POST', {
        operationId: randomUUID(),
        kind: 'note',
        title: allDayTitle,
        notes: '',
        dueDate: date,
        assigneeId: initial.assignees[0]?.id,
        billId: null,
        state: 'open',
        remind: false,
      }),
    );
    await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/erp/operations/calendar' && response.ok(),
      ),
      page.goto(base + '/calendar'),
    ]);
    const switcher = page.getByRole('group', { name: 'Calendar view' });
    await expect(switcher.getByRole('button', { name: 'Month', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await switcher.getByRole('button', { name: 'Day', exact: true }).click();
    const day = page.getByRole('table', { name: 'Day schedule' });
    await expect(day.getByRole('rowheader', { name: /^\d{2}:00$/ })).toHaveCount(24);
    await expect(row(day, 'All day')).toContainText(allDayTitle);
    const slot = row(day, '23:00').getByRole('button', { name: /add entry .* at 23:00/i });
    await slot.click();
    const form = page.locator('form.calendar-form');
    await expect(form.getByLabel('Due date', { exact: true })).toHaveValue(date);
    await expect(form.getByLabel('Time (MYT, optional)', { exact: true })).toHaveValue('23:00');
    await expect(form.getByRole('checkbox', { name: /9:00 AM Malaysia time/ })).toBeChecked();
    await form.getByRole('combobox', { name: 'Type', exact: true }).selectOption('task');
    await form.getByLabel('Title', { exact: true }).fill(timedTitle);
    await form.getByRole('button', { name: 'Save entry' }).click();
    await expect(row(day, '23:00')).toContainText(timedTitle);

    await slot.click();
    await expect(form.getByLabel('Title', { exact: true })).toHaveValue('');
    await expect(form.getByLabel('Due date', { exact: true })).toHaveValue(date);
    await expect(form.getByLabel('Time (MYT, optional)', { exact: true })).toHaveValue('23:00');
    await form.getByLabel('Title', { exact: true }).fill(otherTimedTitle);
    await form.getByRole('button', { name: 'Save entry' }).click();
    await expect(row(day, '23:00')).toContainText(otherTimedTitle);
    await expect(row(day, '23:00')).toContainText(timedTitle);

    const saved = await value<{
      items: {
        id: string;
        title: string;
        dueTime: string | null;
        reminderAt: string;
        delivery: string | null;
      }[];
    }>(await api(query));
    const timed = saved.items.find((entry) => entry.title === timedTitle);
    const otherTimed = saved.items.find((entry) => entry.title === otherTimedTitle);
    expect(timed?.dueTime).toBe('23:00');
    expect(otherTimed?.dueTime).toBe('23:00');
    expect(otherTimed?.id).toBeDefined();
    expect(otherTimed?.id).not.toBe(timed?.id);
    const expectedReminder = new Date(date + 'T01:00:00.000Z');
    expectedReminder.setUTCDate(expectedReminder.getUTCDate() - 1);
    expect(new Date(timed?.reminderAt ?? '').toISOString()).toBe(expectedReminder.toISOString());
    expect(new Date(otherTimed?.reminderAt ?? '').toISOString()).toBe(
      expectedReminder.toISOString(),
    );
    // Both were first scheduled on their due date. No late mail and no false worker failure.
    expect(timed?.delivery).toBe('suppressed');
    expect(otherTimed?.delivery).toBe('suppressed');
    expect(saved.items.find((entry) => entry.title === allDayTitle)?.delivery).toBeNull();

    await switcher.getByRole('button', { name: 'Week', exact: true }).click();
    const week = page.getByRole('table', { name: 'Week schedule' });
    await expect(week.getByRole('columnheader')).toHaveCount(8);
    await expect(row(week, '23:00')).toContainText(timedTitle);
    await row(week, '23:00')
      .getByRole('button', { name: new RegExp(timedTitle) })
      .click();
    await expect(form.getByLabel('Time (MYT, optional)', { exact: true })).toHaveValue('23:00');
    await form.getByLabel('Time (MYT, optional)', { exact: true }).fill('00:15');
    await form.getByRole('button', { name: 'Save entry' }).click();
    await expect(row(week, '00:00')).toContainText(timedTitle);
    await expect(row(week, '23:00')).not.toContainText(timedTitle);
    await expect(row(week, '23:00')).toContainText(otherTimedTitle);
    await switcher.getByRole('button', { name: 'Day', exact: true }).click();
    await expect(row(day, '00:00')).toContainText(timedTitle);

    await switcher.getByRole('button', { name: 'Month', exact: true }).click();
    await page
      .getByRole('button', { name: 'View entries on ' + formattedDate, exact: true })
      .click();
    const agenda = page.locator('.calendar-agenda');
    await expect(agenda.getByRole('article')).toHaveCount(3);
    const filter = page.getByRole('combobox', { name: 'Calendar entry type' });
    await filter.selectOption('task');
    const monthCell = page.locator('.calendar-day[data-today]');
    await expect(
      monthCell.getByRole('button', { name: 'Add entry on ' + formattedDate }),
    ).toHaveAttribute('aria-current', 'date');
    const todayColor = await monthCell.evaluate((cell) => getComputedStyle(cell).backgroundColor);
    const otherColor = await page
      .locator('.calendar-day:not([data-today]):not([data-outside])')
      .first()
      .evaluate((cell) => getComputedStyle(cell).backgroundColor);
    expect(todayColor).not.toBe(otherColor);
    const cell = await monthCell.boundingBox();
    if (!cell) throw new Error('Today slot missing from the month view');
    await monthCell.click({ position: { x: 10, y: cell.height - 9 } });
    await expect(form.getByLabel('Due date', { exact: true })).toHaveValue(date);
    await expect(form.getByLabel('Time (MYT, optional)', { exact: true })).toHaveValue('');
    await form.getByLabel('Title', { exact: true }).fill(extraTitle);
    await form.getByRole('button', { name: 'Save entry' }).click();
    await expect(filter).toHaveValue('all');
    await page
      .getByRole('button', { name: 'View all 4 entries on ' + formattedDate, exact: true })
      .click();
    await expect(agenda.getByRole('article')).toHaveCount(4);
    for (const title of [allDayTitle, timedTitle, otherTimedTitle, extraTitle]) {
      await expect(agenda.getByRole('button', { name: title, exact: true })).toBeVisible();
    }
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await monthCell.getByRole('button', { name: 'View 4 entries on ' + formattedDate }).click();
    await expect(agenda.getByRole('article')).toHaveCount(4);
    await expect(agenda.getByRole('button', { name: allDayTitle, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.setViewportSize(desktop ?? { width: 1366, height: 768 });
    await monthCell.getByRole('button', { name: allDayTitle, exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(form.getByLabel('Title', { exact: true })).toHaveValue(allDayTitle);
    const editedTitle = allDayTitle + ' changed';
    await form.getByLabel('Title', { exact: true }).fill(editedTitle);
    const discardPrompt = page.waitForEvent('dialog');
    const closeEntry = form.getByRole('button', { name: 'Close', exact: true }).click();
    const dialog = await discardPrompt;
    await dialog.dismiss();
    await closeEntry;
    expect(dialog.message()).toContain('unsaved calendar changes');
    await expect(form.getByLabel('Title', { exact: true })).toHaveValue(editedTitle);
  } finally {
    await context.close();
  }
});

test('workspace authenticator Off mode removes prompts and preserves the protected workflows', async ({
  browser,
}) => {
  test.skip(
    process.env.ERP_LOCAL_AUTHENTICATOR !== '1',
    'Requires isolated authenticator Settings',
  );
  test.setTimeout(180_000);
  const owner = await actor(browser, 'administrator', true);
  const maker = await actor(browser, 'preparer', true);
  const policyPath = 'workspace-authenticator';
  const draftPeriods = { initialStatus: 'draft', includeAdjustmentPeriod: false };
  const years = 'accounting/financial-years';

  async function fiscalYear(code: string, datePrefix: string) {
    return value<{ id: string; version: number }>(
      await maker.api(years, 'POST', {
        code,
        name: 'Authenticator acceptance ' + code,
        startDate: datePrefix + '-01-01',
        endDate: datePrefix + '-12-31',
        isInitialTransitionYear: false,
      }),
    );
  }

  try {
    expect(owner.company).toBe(maker.company);
    const fiscal = await fiscalYear('MFA2027', '2027');
    const periodPath = years + '/' + fiscal.id + '/generate-periods';
    const protectedParty = {
      operationId: randomUUID(),
      kind: 'supplier',
      code: 'AUTH-TEST-SUPPLIER',
      name: 'Synthetic authenticator test supplier',
      termsDays: 15,
      creditLimit: null,
    };
    expect((await maker.api(periodPath, 'POST', draftPeriods)).status()).toBe(403);
    expect(
      (
        await owner.api(policyPath, 'PATCH', {
          mode: 'off',
          version: 1,
          verifyDraftPeriods: false,
          reason: 'Synthetic test of initial verification',
        })
      ).status(),
    ).toBe(403);

    await owner.stepUp();
    await owner.page.goto(owner.base + '/settings/sign-in');
    const panel = owner.page.getByRole('region', { name: 'Workspace authenticator' });
    const draftVerification = panel.getByLabel(
      'Verify when generating ordinary draft fiscal periods',
    );
    await expect(async () => {
      await panel.getByLabel('Authenticator mode').selectOption('selected', { timeout: 2_000 });
      await expect(draftVerification).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await draftVerification.uncheck({ timeout: 5_000 });
    await panel
      .getByLabel('Reason for the change')
      .fill('Exercise password-only draft period creation');
    await panel.getByRole('button', { name: 'Save authenticator mode' }).click();
    await expect(panel.getByLabel('Authenticator mode')).toHaveValue('selected');
    await expect(panel.getByRole('button', { name: 'Save authenticator mode' })).toBeDisabled();
    const periods = await value<{ items: { status: string; startDate: string }[] }>(
      await maker.api(periodPath, 'POST', draftPeriods),
    );
    expect(periods.items).toHaveLength(12);
    expect(periods.items[0]).toMatchObject({ status: 'draft', startDate: '2027-01-01' });
    expect((await maker.api(trade + '/parties', 'POST', protectedParty)).status()).toBe(403);

    await panel.getByLabel('Authenticator mode').selectOption('off');
    await panel.getByLabel('Reason for the change').fill('Exercise password-only workspace mode');
    await panel.getByRole('button', { name: 'Save authenticator mode' }).click();
    await expect(panel.getByText('Password-only access is active')).toBeVisible();
    await expect(
      owner.page.getByRole('button', { name: 'Set up or verify authenticator' }),
    ).toHaveCount(0);

    const { mfaLevel } = await value<{ mfaLevel: string }>(await maker.api('me/permissions'));
    expect(mfaLevel).toBe('aal1');
    await value(await maker.api(trade + '/parties', 'POST', protectedParty));
    expect(
      (
        await maker.api(policyPath, 'PATCH', {
          mode: 'on',
          verifyDraftPeriods: true,
          version: 3,
          reason: 'Only the installation administrator may save',
        })
      ).status(),
    ).toBe(403);
    await maker.page.goto(maker.base + '/ticket-parties');
    await expect(maker.page.getByText(protectedParty.name)).toBeVisible({ timeout: 15_000 });
    await expect(maker.page.getByRole('dialog', { name: 'Verify your authenticator' })).toHaveCount(
      0,
    );

    const passwordOwner = await actor(browser, 'administrator', true);
    try {
      await value(
        await passwordOwner.api(policyPath, 'PATCH', {
          mode: 'on',
          version: 3,
          verifyDraftPeriods: true,
          reason: 'Restore protected-action verification',
        }),
      );
    } finally {
      await passwordOwner.context.close();
    }
    expect(
      (
        await maker.api(trade + '/parties', 'POST', {
          ...protectedParty,
          operationId: randomUUID(),
          code: 'AUTH-TEST-ON',
        })
      ).status(),
    ).toBe(403);
  } finally {
    await Promise.all([owner.context.close(), maker.context.close()]);
  }
});

test('finance prepares a draft calendar and the officer reviews the refund rules in Settings', async ({
  browser,
}) => {
  test.skip(
    process.env.ERP_TEST_FINANCE_RULE !== '1',
    'Requires the isolated finance staff fixture',
  );
  test.setTimeout(180_000);
  const preparer = await actor(browser, 'policy-preparer', true);
  try {
    await preparer.stepUp();
    const years = 'accounting/financial-years';
    const calendar = await value<{ id: string; status: string }>(
      await preparer.api(years, 'POST', {
        code: 'FY2026',
        name: 'Financial Year 2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        isInitialTransitionYear: false,
      }),
    );
    expect(calendar.status).toBe('draft');
    const periodsPath = years + '/' + calendar.id;
    await value(
      await preparer.api(periodsPath + '/generate-periods', 'POST', {
        strategy: 'monthly',
        initialStatus: 'draft',
        includeAdjustmentPeriod: false,
      }),
    );
    const periods = await value<{ items: { status: string }[] }>(
      await preparer.api(periodsPath + '/periods'),
    );
    expect(periods.items).toHaveLength(12);
    expect(periods.items.every((period) => period.status === 'draft')).toBe(true);

    await preparer.page.goto(preparer.base + '/settings/refund-rules');
    const editor = preparer.page.locator('#refund-rules');
    await editor.getByLabel('Who bears the airline penalty?').selectOption('per_contract');
    await editor.getByLabel('Agency service fee').selectOption('documented');
    await editor
      .getByLabel('Partial and full refunds')
      .fill('Check remaining coupons before any partial or full refund.');
    await editor.getByRole('button', { name: 'Save proposal' }).click();
    await expect(editor.getByText('Refund rule proposal saved')).toBeVisible();

    const checker = await actor(browser, 'policy-only-officer', true);
    try {
      expect(checker.company).toBe(preparer.company);
      await checker.page.goto(checker.base + '/settings/refund-rules');
      const reviewed = checker.page.locator('#refund-rules');
      await expect(reviewed.getByText('Draft revision 1')).toBeVisible();
      await expect(reviewed.getByLabel('Who bears the airline penalty?')).toHaveValue(
        'per_contract',
      );
      await expect(reviewed.getByLabel('Partial and full refunds')).toBeDisabled();
      await expect(reviewed.getByRole('button', { name: 'Save proposal' })).toHaveCount(0);
      expect((await checker.api('travel/ticketing/refunds/options')).status()).toBe(403);
      expect(
        (await checker.api('accounting/ledger/journals?from=2026-01-01&to=2026-12-31')).status(),
      ).toBe(403);
    } finally {
      await checker.context.close();
    }
  } finally {
    await preparer.context.close();
  }
});

test('BSP feed Settings and durable review are scoped and available from the workspace', async ({
  browser,
}, info) => {
  test.skip(
    process.env.ERP_TEST_BSP_EVIDENCE !== '1',
    'Requires owned evidence storage and worker',
  );
  const admin = await actor(browser, 'developer');
  try {
    await admin.stepUp();
    const { page, base } = admin;
    await page.goto(base + '/settings/bsplink');
    const panel = page
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'BSP file receiver' }) });
    await expect(panel.getByText('Not configured', { exact: true })).toBeVisible();
    const values = {
      Publisher: 'LOCAL',
      'Feed identifier': 'TEST',
      'Agency identifier': 'SYNTHETIC',
      'Ticket source key': 'legacy:Isolated booking desk',
      'Approved host': '127.0.0.1',
      'Filename suffix': '.bsp',
      'Trusted SHA256 host fingerprint': 'SHA256:' + 'A'.repeat(43),
      'Authentication secret reference': 'BSP_SFTP_FIXTURE',
    };
    for (const [label, value] of Object.entries(values))
      await panel.getByLabel(label, { exact: true }).fill(value);
    await panel.getByLabel('Parser version').selectOption('synthetic-v1');
    await panel.getByRole('button', { name: 'Save feed settings' }).click();
    await expect(panel.getByText('Feed settings saved.')).toBeVisible();
    await panel.screenshot({ path: info.outputPath('bsp-settings.png') });
    await page.goto(base + '/airline-review');
    const evidence = page
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'Received BSP evidence' }) });
    const row = {
      event: 'EXAMPLE',
      kind: 'sale',
      issuer: '001',
      ticket: '0010000000000',
      coupon: 'ALL',
      document: 'UNKNOWN',
      date: jan('10'),
      currency: 'MYR',
      amount: '1000.0000',
    };
    await evidence.getByLabel('Upload original BSP evidence').setInputFiles({
      name: 'owned.bsp',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'synthetic-v1',
          publisher: 'LOCAL',
          feed: 'TEST',
          agency: 'SYNTHETIC',
          cycle: 'JAN',
          document: 'DEMO',
          revision: 1,
          periodFrom: jan('01'),
          periodTo: jan('31'),
          rows: [row],
          count: 1,
          totals: { MYR: row.amount },
        }),
      ),
    });
    await expect(evidence.getByText('Original received for validation.')).toBeVisible();
    await expect(async () => {
      await evidence.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(evidence.getByRole('button', { name: 'Inspect' })).toBeVisible({ timeout: 700 });
    }).toPass({ timeout: 16000 });
    await evidence.getByRole('button', { name: 'Inspect' }).click();
    await expect(evidence.getByRole('cell', { name: 'unmatched' })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1150 });
    await evidence.evaluate((el) => {
      el.scrollIntoView({ block: 'center' });
    });
    await evidence.screenshot({ path: info.outputPath('bsp-review.png') });
  } finally {
    await admin.context.close();
  }
});

test('BSP review refreshes sources, persists deliberate commands and recovers from stale evidence', async ({
  browser,
}, info) => {
  test.skip(
    process.env.ERP_TEST_BSP_EVIDENCE !== '1',
    'Requires the local BSP storage and worker fixture',
  );
  const admin = await actor(browser, 'developer'),
    maker = await actor(browser, 'preparer'),
    reviewer = await actor(browser, 'checker');
  const path = 'integrations/bsp';
  const page = reviewer.page;
  const panel = page
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Received BSP evidence' }) });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const action = async (name: string, reason: string) => {
    await panel.getByLabel('Review reason').fill(reason);
    await button(name).click();
  };
  try {
    for (const person of [admin, maker, reviewer]) await person.stepUp();
    await value(
      await admin.api(path + '/settings', 'PATCH', {
        version: 0,
        config: {
          publisher: 'LOCAL',
          feed: 'TEST',
          agency: 'SYNTHETIC',
          source: 'legacy:Synthetic booking desk',
          host: '127.0.0.1',
          port: 22,
          directory: '/',
          suffix: '.bsp',
          fingerprint: 'SHA256:' + 'A'.repeat(43),
          secretRef: 'BSP_SFTP_FIXTURE',
          authMode: 'password',
          parser: 'synthetic-v1',
          completion: 'unverified',
          encryption: 'none',
          pollSeconds: 15,
          overlapDays: 7,
          enabled: false,
        },
      }),
    );
    const { customer, supplier } = await lookups(maker);
    const ticket = '0010000040962',
      draft = await draftTicket(
        maker,
        sale(customer.id, supplier.id, jan('10'), ticket, '1200', '1000'),
      );
    const upload = async (revision: number) => {
      const row = {
        event: 'BROWSER-SALE',
        kind: 'sale',
        ticket,
        issuer: '001',
        coupon: 'ALL',
        document: draft.id,
        date: jan('10'),
        currency: 'MYR',
        amount: '1000.0000',
      };
      const bytes = Buffer.from(
        JSON.stringify({
          format: 'synthetic-v1',
          publisher: 'LOCAL',
          feed: 'TEST',
          agency: 'SYNTHETIC',
          cycle: 'JAN',
          document: 'BROWSER',
          revision,
          periodFrom: jan('01'),
          periodTo: jan('31'),
          rows: [row],
          count: 1,
          totals: { MYR: row.amount },
        }),
      );
      await value(
        await maker.api(path + '/manual', 'POST', {
          version: 1,
          name: 'browser.bsp',
          bytes: bytes.toString('base64'),
        }),
      );
      await expect
        .poll(
          async () =>
            (await value<BspOverview>(await maker.api(path))).revisions.some(
              (r) => r.number === revision,
            ),
          { timeout: 12000 },
        )
        .toBe(true);
    };
    await upload(1);
    await page.goto(reviewer.base + '/airline-review');
    await button('Inspect').click();
    await expect(panel.getByRole('cell', { name: 'unmatched', exact: true })).toBeVisible();
    await page.route(
      '**/api/erp/integrations/bsp/review?*',
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort('failed');
      },
      { times: 1 },
    );
    await action('Flag for investigation', 'Missing posted source');
    await expect(button('Flag for investigation')).toBeEnabled();
    await button('Flag for investigation').click();
    await expect(panel.getByRole('status')).toContainText('Previously recorded review confirmed');
    await action('Flag for investigation', 'Second investigation reason');
    await expect(panel.getByRole('status')).toContainText(
      'Review recorded · Second investigation reason',
    );
    const rev = (await value<BspOverview>(await maker.api(path))).revisions[0];
    if (!rev) throw Error('Missing test revision');
    const detailPath = path + '/revisions/' + rev.id;
    const getDetail = async () => value<BspDetail>(await reviewer.api(detailPath));
    const original = await getDetail();
    const command = {
      commandId: randomUUID(),
      revision: rev.id,
      snapshot: original.snapshot,
      decision: 'flag',
      reason: 'Concurrent browser review',
    };
    const responses = await Promise.all([
      reviewer.api(path + '/review', 'POST', command),
      reviewer.api(path + '/review', 'POST', command),
    ]);
    const commands = await Promise.all(responses.map((r) => value<BspReviewResult>(r)));
    expect(commands.map((r) => r.outcome).sort()).toEqual(['recorded', 'replayed']);
    expect(commands[0]?.record).toEqual(commands[1]?.record);
    const conflict = await reviewer.api(path + '/review', 'POST', {
      ...command,
      reason: 'Changed during replay',
    });
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'BSP_REVIEW_COMMAND_CONFLICT' });
    const detailRoute = '**/api/erp/' + detailPath + '?*';
    await page.route(detailRoute, async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ code: 'ERP_UNAVAILABLE' }),
      });
    });
    await button('Refresh').click();
    await expect(panel.getByText(/Current revision/)).toHaveCount(0);
    await expect(button('Accept match')).toHaveCount(0);
    await expect(panel.getByText('Service unavailable', { exact: true }).first()).toBeVisible();
    await page.unroute(detailRoute);
    await button('Refresh').click();
    await expect(panel.getByRole('cell', { name: 'unmatched', exact: true })).toBeVisible();
    const v = await approveTicket(maker, reviewer, draft.id);
    await value(
      await maker.api(trade + '/documents/' + draft.id + '/post', 'POST', {
        operationId: randomUUID(),
        expectedVersion: v,
      }),
    );
    await button('Refresh').click();
    await expect(panel.getByRole('cell', { name: 'matched', exact: true })).toBeVisible();
    await expect(panel.getByText(/Second investigation reason.*Stale/)).toBeVisible();
    for (const [name, reason] of [
      ['Accept match', 'Ticket now posted'],
      ['Flag for investigation', 'Investigate once more'],
      ['Accept match', 'Reconsidered and confirmed'],
    ] as const) {
      await action(name, reason);
      await expect(panel.getByRole('status')).toContainText('Review recorded · ' + reason);
    }
    const history = (await getDetail()).decisions;
    expect(history.map((d) => d.reason)).toEqual([
      'Missing posted source',
      'Second investigation reason',
      'Concurrent browser review',
      'Ticket now posted',
      'Investigate once more',
      'Reconsidered and confirmed',
    ]);
    await panel.screenshot({ path: info.outputPath('review-history.png') });
    await upload(2);
    const stale = page.waitForResponse(
      (r) => r.url().includes('/integrations/bsp/review?') && r.status() === 409,
    );
    await action('Accept match', 'Check old revision');
    expect(await (await stale).json()).toMatchObject({ code: 'BSP_REVIEW_STALE' });
    await expect(panel.getByText(/Superseded ·/)).toBeVisible();
    await expect(button('Accept match')).toHaveCount(0);
    await panel
      .locator('p')
      .filter({ hasText: 'JAN · BROWSER · revision 2' })
      .getByRole('button', { name: 'Inspect' })
      .click();
    await expect(panel.getByText(/Current revision ·/)).toBeVisible();
    await upload(3);
    await button('Refresh').click();
    await expect(panel.getByText(/Superseded ·/)).toBeVisible();
    await panel.screenshot({ path: info.outputPath('superseded-review.png') });
    await writeFile(
      info.outputPath('review-browser.json'),
      JSON.stringify({
        commands,
        history,
        lateSource: 'matched',
        failedDetailRefresh: 'actions hidden',
        conflict: 409,
        selectedAfterRefresh: 'superseded',
      }),
    );
  } finally {
    await Promise.all([admin.context.close(), maker.context.close(), reviewer.context.close()]);
  }
});

async function approveTicket(
  maker: Actor,
  checker: Actor,
  id: string,
  revision = 1,
  executor: 'preparer' | 'approver' = 'preparer',
) {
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
      executor,
    }),
  );
  return revision + 2;
}
type PostingDraft =
  TicketReceiptDraft | TicketSaleDraft | SupplierPaymentDraft | SupplierCorrectionDraft;
async function draftTicket(maker: Actor, draft: PostingDraft) {
  return value<Outcome>(
    await maker.api(trade + '/documents', 'POST', { operationId: randomUUID(), draft }),
  );
}
async function ticketWitness(maker: Actor, sourceId: string) {
  const port = parseInt(process.env.ERP_DEMO_PORT ?? '3417', 10) + 1;
  const response = await maker.context.request.post(
    'http://127.0.0.1:' + String(port) + '/ticket-witness/' + sourceId,
    { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    allocated: { item: string; amount: string }[] | null;
    journals: {
      code: string;
      debit: string;
      credit: string;
      approval: string;
      audit: string;
      outbox: string;
    }[];
    items: {
      id: string;
      number: string;
      party: string;
      date: string;
      kind: string;
      amount: string;
    }[];
  };
}
async function postTicket(maker: Actor, checker: Actor, draft: PostingDraft) {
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

test('Calendar reads linked payable amounts and updates both balances after another user posts', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'checker', true);
  const { page } = checker;
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank } = await lookups(maker);
    const sold = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('02'), '0000000950991', '150', '100'),
    );
    const items = await value<SupplierPayableItem[]>(
      await maker.api(trade + '/supplier-items/' + supplier.id),
    );
    const item = items.find((entry) => entry.documentId === sold.id);
    if (!item) throw new Error('Posted supplier bill missing from fixture');

    await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/erp/operations/calendar' && response.ok(),
      ),
      page.goto(checker.base + '/calendar'),
    ]);
    const create = page.getByRole('button', { name: 'New entry', exact: true });
    const form = page.locator('form.calendar-form');
    const accountTitle = 'Supplier balance reminder';
    const billTitle = 'Individual payable reminder';
    const agenda = (title: string) =>
      page.locator('.calendar-agenda-entry').filter({
        has: page.getByRole('button', { name: title, exact: true }),
      });
    await create.click();
    await form
      .getByRole('combobox', { name: 'Type', exact: true })
      .selectOption('payable', { timeout: 12_000 });
    const account = form.getByRole('combobox', { name: 'Payable account', exact: true });
    await expect(account).toHaveAttribute('aria-expanded', 'false');
    await account.click();
    await account.fill('2111');
    const accountChoices = page.getByRole('listbox', { name: 'Payable account choices' });
    await expect(
      accountChoices.getByRole('option', { name: '2111 · Ticket supplier control' }),
    ).toBeVisible();
    await account.press('ArrowDown');
    await account.press('Enter');
    await expect(account).toHaveValue('2111 · Ticket supplier control');
    await expect(account).toHaveAttribute('aria-expanded', 'false');
    const accountResult = await value<{ items: { id: string; code: string }[] }>(
      await checker.api('operations/calendar/accounts?search=2111'),
    );
    const accountId = accountResult.items.find(({ code }) => code === '2111')?.id;
    if (!accountId) throw new Error('Payable account option has no ID');
    await expect(form.locator('dd')).toHaveText(['MYR 100.0000', 'MYR 100.0000']);
    await form.getByLabel('Title', { exact: true }).fill(accountTitle);
    await form.getByLabel('Due date', { exact: true }).fill(item.dueDate);
    await form.getByRole('button', { name: 'Save entry', exact: true }).click();
    await expect(agenda(accountTitle).locator('dd')).toHaveText(['MYR 100.0000', 'MYR 100.0000']);

    await create.click();
    await form.getByRole('combobox', { name: 'Type', exact: true }).selectOption('bill');
    const bills = form.getByRole('combobox', { name: 'Supplier bill', exact: true });
    await bills.click();
    await bills.fill(item.documentNumber);
    await page
      .getByRole('listbox', { name: 'Supplier bill choices' })
      .getByRole('option', { name: item.documentNumber })
      .click({ timeout: 12_000 });
    await expect(bills).toHaveValue(new RegExp(item.documentNumber));
    const staff = form.getByRole('combobox', { name: 'Assigned to', exact: true });
    const staffName = await staff.inputValue();
    expect(staffName).toBeTruthy();
    await staff.click();
    await staff.fill(staffName);
    await page
      .getByRole('listbox', { name: 'Assigned to choices' })
      .getByRole('option', { name: staffName, exact: true })
      .click();
    await expect(staff).toHaveValue(staffName);
    await expect(form.getByLabel('Due date', { exact: true })).toHaveValue(item.dueDate);
    await expect(form.locator('dd')).toHaveText(['MYR 100.0000', 'MYR 100.0000']);
    await form.getByLabel('Title', { exact: true }).fill(billTitle);
    await form.getByRole('button', { name: 'Save entry', exact: true }).click();
    await expect(agenda(billTitle).locator('dd')).toHaveText(['MYR 100.0000', 'MYR 100.0000']);

    const response = await value<{
      items: { title: string; reminderAt: string; payable?: { id: string } }[];
    }>(await checker.api('operations/calendar?from=' + item.dueDate + '&to=' + item.dueDate));
    const reminder = new Date(item.dueDate + 'T01:00:00.000Z');
    reminder.setUTCDate(reminder.getUTCDate() - 1);
    const linked = response.items.find((entry) => entry.title === accountTitle);
    expect(linked?.payable?.id).toBe(accountId);
    expect(new Date(linked?.reminderAt ?? '').toISOString()).toBe(reminder.toISOString());

    await postTicket(maker, checker, {
      kind: 'supplier_payment',
      currency: 'MYR',
      supplierId: supplier.id,
      businessDate: jan('04'),
      accountingDate: jan('04'),
      backdateReason,
      payments: [
        {
          method: 'bank',
          accountId: bank.id,
          currency: 'MYR',
          amount: '40',
          valueDate: jan('04'),
          reference: 'CALENDAR-PARTIAL',
        },
      ],
      allocations: [{ itemId: item.id, amount: '40' }],
    });
    await expect(agenda(accountTitle).locator('dd')).toHaveText(['MYR 60.0000', 'MYR 60.0000'], {
      timeout: 20_000,
    });
    await expect(agenda(billTitle).locator('dd')).toHaveText(['MYR 100.0000', 'MYR 60.0000']);
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});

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
    branchId: '01937000-0000-7000-8002-000000000001',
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
    payments: [
      {
        method: 'bank',
        accountId,
        valueDate: day,
        currency: 'MYR',
        amount,
        reference: 'SYN-BANK-' + day,
      },
    ],
    allocations: [{ itemId, amount }],
  };
}
test('password-only staff can add and edit an agent during the directory rehearsal', async ({
  browser,
}) => {
  test.skip(process.env.ERP_TEST_DIRECTORY_REHEARSAL !== '1');
  const maker = await actor(browser, 'preparer', true);
  try {
    maker.page.setDefaultTimeout(12_000);
    const nav = maker.page.locator('#workspace-navigation');
    await nav.locator('summary').getByText('Contacts', { exact: true }).click();
    await nav.getByRole('link', { name: 'Agent Info' }).click();
    await maker.page.getByRole('button', { name: 'Add agent' }).click();
    await expect(maker.page.getByLabel('Code', { exact: true })).not.toBeEditable();
    await maker.page.getByLabel('Name', { exact: true }).fill('Sample directory agent');
    const page = maker.page;
    const fields = {
      'Terms in days': '14',
      'Contact phone': '0123456789',
      Email: 'desk@example.test',
      Address: 'Test office',
      Fax: '0123456788',
      Website: 'https://example.test',
      Margin: '5',
    };
    for (const [label, val] of Object.entries(fields)) {
      await page.getByLabel(label, { exact: true }).fill(val);
    }
    await page.getByLabel(/Credit limit/).fill('2500');
    await page.getByLabel('Special agent').check();
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().includes('/masters/routine/parties'),
      ),
      page.getByRole('button', { name: 'Save changes' }).click(),
    ]);
    expect(created.status()).toBe(201);
    const createdParty = (await created.json()) as { id: string };
    const directory = await value<TicketLookups>(
      await maker.api(trade + '/lookups?search=Sample%20directory%20agent'),
    );
    const savedAgent = directory.customers.find((p) => p.id === createdParty.id);
    expect(savedAgent).toMatchObject({ code: expect.stringMatching(/^AGT-/), termsDays: 14 });
    if (!savedAgent) throw new Error('Saved agent missing');
    const row = maker.page.getByRole('row').filter({ hasText: savedAgent.code });
    await expect(page.getByRole('heading', { name: 'New agent', exact: true })).toHaveCount(0);
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: /edit/i }).click();
    for (const [label, val] of Object.entries(fields)) {
      const field = label === 'Terms in days' ? 'spinbutton' : 'textbox';
      await expect(page.getByRole(field, { name: label, exact: true })).toHaveValue(val);
    }
    await expect(page.getByLabel(/Credit limit/)).toHaveValue(/^2500(?:\.0+)?$/);
    await expect(page.getByLabel('Special agent')).toBeChecked();
    await maker.page.getByLabel('Name', { exact: true }).fill('Updated directory agent');
    await maker.page.getByRole('button', { name: 'Save changes' }).click();
    await expect(row).toContainText('Updated directory agent');
    const receiptSource = await createSaleSource(maker, 'RH-DESK', 'Synthetic desk');
    await value(
      await maker.api(trade + '/masters', 'POST', {
        operationId: randomUUID(),
        kind: 'carrier',
        code: 'RH',
        name: 'Synthetic carrier',
      }),
    );
    await page.goto(maker.base + '/ticketing');
    await page.getByRole('link', { name: 'New Receipt' }).click();
    await chooseReceiptCustomer(page, savedAgent.code);
    const customerId = createdParty.id;
    await chooseOption(page.getByLabel('Issuing branch'), { index: 1 });
    await chooseOption(page.getByLabel('Source', { exact: true }), receiptSource);
    await page.getByLabel('Sector', { exact: true }).fill('KUL-PEN');
    await page.getByLabel('PNR', { exact: true }).fill('RH123');
    await chooseOption(page.getByLabel('Default carrier', { exact: true }), 'RH');
    for (const [label, val] of Object.entries({
      'Ticket number 1': '0010000001234',
      'Passenger 1': 'Synthetic Traveller',
      'Supplier cost 1': '80',
      'Selling amount 1': '100',
    }))
      await page.getByLabel(label, { exact: true }).fill(val);
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByRole('heading', { name: /^TR-/ })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    if (!id) throw new Error('Missing receipt ID after submit');
    const saved = await value<TicketDetail>(await maker.api(trade + '/documents/' + id));
    expect(saved.document).toMatchObject({ status: 'draft', journalId: null, customerId });
    expect(saved.draft).toMatchObject({ customerId, lines: [{ ticketNumber: '0010000001234' }] });
  } finally {
    await maker.page.context().close();
  }
});

async function sourceSupplier(api: Actor['api'], id?: string) {
  const directory = await value<TicketLookups>(
    await api(trade + '/lookups?supplierDirectory=true'),
  );
  const supplier = directory.suppliers.find(
    (item) => item.active && item.kind === 'supplier' && (id ? item.id === id : !!item.control),
  );
  if (!supplier?.control)
    throw new Error('Missing active synthetic supplier with a payable account');
  return { ...supplier, payable: supplier.control.code + ' · ' + supplier.control.name };
}

async function chooseSourceSupplier(
  page: Page,
  supplier: Awaited<ReturnType<typeof sourceSupplier>>,
) {
  const field = page.getByRole('combobox', { name: 'Supplier', exact: true });
  const payable = page.getByLabel('Payable account', { exact: true });
  await expect(field).toHaveAttribute('aria-required', 'true');
  await expect(payable).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveCount(0);
  await chooseOption(field, supplier.id, supplier.code);
  await expect(field).toHaveValue(supplier.name);
  await expect(payable).toHaveValue(supplier.payable);
  await expect(payable).not.toBeEditable();
  await expect(page.getByRole('combobox', { name: 'Reference account' })).toHaveCount(0);
}

test('password-only staff can add and edit all requested Master Entry records', async ({
  browser,
}) => {
  const { page, context, api } = await actor(browser, 'preparer', true);
  page.setDefaultTimeout(12_000);
  const nav = page.locator('#workspace-navigation');
  const sourceParty = await sourceSupplier(api);
  try {
    await nav.locator('summary').getByText('Master Entry', { exact: true }).click();

    const catalogs = [
      {
        kind: 'sector',
        title: 'Sectors Info',
        name: 'Rehearsal sector',
        fields: ['Reference tax rate (%)'],
      },
      {
        kind: 'carrier',
        title: 'Carriers Info',
        code: 'RHC',
        name: 'Rehearsal carrier',
        fields: [],
      },
      {
        kind: 'route',
        title: 'Route Info',
        name: 'Rehearsal route',
        fields: ['Commission %', 'Reference tax amount'],
      },
      { kind: 'source', title: 'Sources Info', name: 'Rehearsal source', fields: ['Supplier'] },
    ];
    for (const { kind, title, code, name, fields } of catalogs) {
      const subject = kind.charAt(0).toUpperCase() + kind.slice(1);
      await nav.getByRole('link', { name: title, exact: true }).click();
      await page.getByRole('button', { name: 'Add ' + kind, exact: true }).click();
      const save = page.getByRole('button', { name: 'Save ' + kind, exact: true });
      await expect(save).toBeEnabled();
      for (const label of [...fields, 'Active']) {
        const input =
          label === 'Supplier'
            ? page.getByRole('combobox', { name: label, exact: true })
            : page.getByLabel(label, { exact: true });
        await expect(input).toBeVisible();
        await expect(input).toBeEnabled();
      }
      if (code) await page.getByLabel('Airline code', { exact: true }).fill(code);
      else await expect(page.getByLabel(subject + ' code', { exact: true })).not.toBeEditable();
      const nameField = page.getByLabel(subject + ' name', { exact: true });
      await nameField.fill(name);
      if (kind === 'sector') await page.getByLabel('Flight type').selectOption('domestic');
      if (kind === 'carrier') await page.getByLabel('Carrier full name').fill('Rehearsal Airways');
      if (kind === 'route') {
        const sector = page.getByRole('combobox', { name: 'Sector', exact: true });
        const sectors = await openChoices(sector);
        await expect(page.getByLabel('Find sector', { exact: true })).toHaveCount(0);
        await sector.fill('Updated Rehearsal sector');
        await expect(
          sectors.getByRole('option', { name: 'Updated Rehearsal sector' }),
        ).toBeVisible();
        await sector.press('ArrowDown');
        await sector.press('Enter');
        await expect(sector).toHaveValue('Updated Rehearsal sector');
        await expect(sector).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByLabel('Find carrier', { exact: true })).toHaveCount(0);
        await chooseOption(page.getByRole('combobox', { name: 'Carrier', exact: true }), {
          label: 'RHC · Updated Rehearsal carrier',
        });
      }
      if (kind === 'source') await chooseSourceSupplier(page, sourceParty);
      await save.click();
      await expect(page.getByText(subject + ' saved.', { exact: true })).toBeVisible();
      const row = page.getByRole('row').filter({ hasText: name });
      const edit = row.getByRole('button', { name: /^Edit / });
      const savedLabel = (await edit.innerText()).trim();
      await edit.click();
      await expect(nameField).toHaveValue(name);
      if (kind === 'source') {
        await expect(page.getByLabel('Payable account', { exact: true })).toHaveValue(
          sourceParty.payable,
        );
        await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveCount(0);
      }
      await nameField.fill('Updated ' + name);
      await save.click();
      const renamed = page.getByRole('row').filter({ hasText: 'Updated ' + name });
      await expect(renamed).toBeVisible();
      await expect(renamed.getByRole('button', { name: savedLabel, exact: true })).toBeVisible();
      if (kind === 'source') {
        await expect(renamed).toContainText(sourceParty.name);
        await expect(renamed).toContainText(sourceParty.payable);
      }
    }

    await nav.locator('summary').getByText('Contacts', { exact: true }).click();
    await nav.getByRole('link', { name: 'Customer Info', exact: true }).click();
    await page.getByRole('button', { name: 'New customer', exact: true }).click();
    for (const label of [
      'Registration date',
      'Date of birth',
      'Father, spouse or guardian',
      'Mother’s name',
      'Profession',
      'Present address',
      'Permanent address',
      'Note',
      'Save national ID',
      'Save passport details',
      'Save visa details',
    ])
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    for (const name of ['Sector', 'Relation', 'Gender']) {
      await expect(page.getByRole('combobox', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByLabel('Code', { exact: true })).not.toBeEditable();
    await page.getByLabel('Name', { exact: true }).fill('Rehearsal customer');
    await page.getByLabel('Email', { exact: true }).fill('customer@example.test');
    await chooseOption(
      page.getByRole('combobox', { name: 'Sector', exact: true }),
      { label: 'Updated Rehearsal sector' },
      'Rehearsal sector',
    );
    const saveCustomer = page.getByRole('button', { name: 'Save changes', exact: true });
    await saveCustomer.click();
    const row = page.getByRole('row').filter({ hasText: 'Rehearsal customer' });
    await expect(saveCustomer).toHaveCount(0);
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue('customer@example.test');
    await page.getByLabel('Email', { exact: true }).fill('updated@example.test');
    await saveCustomer.click();
    await expect(saveCustomer).toHaveCount(0);
    const lookups = await value<TicketLookups>(
      await api(trade + '/lookups?search=Rehearsal%20customer'),
    );
    const customer = lookups.customers.find((party) => party.name === 'Rehearsal customer');
    expect(customer?.code).toMatch(/^CUS-/);
    if (!customer?.id) throw new Error('Missing customer ID');
    expect(
      await value<PartyProfileRecord>(
        await api(trade + '/masters/routine/parties/' + customer.id + '/profile'),
      ),
    ).toMatchObject({
      version: 2,
      profile: { email: 'updated@example.test', sectorId: expect.any(String) },
    });
  } finally {
    await context.close();
  }
});

test('Master Entry can correct a bank account and make it selectable on New Receipt', async ({
  browser,
}) => {
  const maker = await actor(browser, 'preparer', true);
  const { page, base, context, api } = maker;
  const accountName = 'Synthetic receipt bank correction';
  try {
    const registerLoaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/erp/accounting/accounts') &&
        response.request().method() === 'GET' &&
        response.ok(),
    );
    await page.goto(base + '/master-entry/account');
    await registerLoaded;
    await page.getByRole('button', { name: 'New account', exact: true }).click();
    await expect(page.getByLabel('Account code', { exact: true })).not.toBeEditable();
    await page.getByLabel('Account name', { exact: true }).fill(accountName);
    const save = page.getByRole('button', { name: 'Save account', exact: true });
    await save.click();
    await expect(save).toBeHidden();
    const matches = await value<OffsetPaginatedResult<AccountDto>>(
      await api('accounting/accounts?search=' + encodeURIComponent(accountName)),
    );
    const code = matches.items.find((account) => account.name === accountName)?.code;
    if (!code) throw new Error('Generated bank code missing');
    expect(code).toMatch(/^1\d{7}$/);
    await page.getByLabel('Search by account code or name').fill(code);
    await page.getByRole('button', { name: 'Edit ' + code, exact: true }).click();
    const assetType = page.getByLabel('Asset account type', { exact: true });
    await expect(assetType).toHaveValue('');
    await assetType.selectOption('bank_account');
    await page.getByLabel('Reason for change').fill('Correct the account type to Bank');
    await save.click();
    await expect(save).toBeHidden();
    const setup = page.getByRole('button', { name: 'Save receiving account', exact: true });
    await expect(setup).toBeVisible();
    expect((await value<TicketLookups>(await api(trade + '/lookups'))).accounts).not.toContainEqual(
      expect.objectContaining({ code }),
    );
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Set up receipt account ' + code, exact: true }).click();
    await page.getByLabel('Effective from').fill(jan('01'));
    await setup.click();
    await expect(setup).toBeHidden();

    await page.getByRole('button', { name: 'Edit ' + code, exact: true }).click();
    await expect(assetType).toHaveValue('bank_account');

    const { cash } = await lookups(maker);
    await page.goto(base + '/ticketing');
    await page.getByRole('link', { name: 'New Receipt', exact: true }).click();
    const picker = page.getByLabel('Receiving account', { exact: true });
    const accountChoices = await openChoices(picker);
    await expect(accountChoices.getByText('Cash', { exact: true })).toBeVisible();
    await expect(accountChoices.locator('[data-value="' + cash.id + '"]')).toBeVisible();
    await expect(picker).toBeVisible();
    await expect(page.locator('#sale-payment-plan')).toBeHidden();
    for (const name of ['Supplier', 'Settlement reference', 'Purchase source']) {
      await expect(page.getByLabel(name, { exact: true })).toHaveCount(0);
    }
    await expect(page.getByLabel('Source', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Backdate reason', { exact: true })).toBeHidden();
    await expect(page.getByText('Accounting details', { exact: true })).toHaveCount(0);
    await chooseOption(picker, { label: code + ' · ' + accountName });
    await expect(page.getByLabel('Payment method 1')).toHaveCount(0);
    await expect(page.getByLabel('Payment amount 1')).toBeFocused();
    await expect(page.getByLabel('Actual payer')).toHaveCount(0);
    await expect(picker).toHaveValue(code + ' · ' + accountName);
    await expect(page.getByText('Bank reference (required)', { exact: true })).toBeVisible();

    const accounts = await Promise.all(
      ['Parallel asset A', 'Parallel asset B'].map(async (name) =>
        value<AccountDto>(
          await api('accounting/accounts', 'POST', {
            name,
            classification: 'asset',
            reportingSubcategory: 'current_asset',
            normalBalance: 'debit',
          }),
        ),
      ),
    );
    expect(new Set(accounts.map((account) => account.code)).size).toBe(2);
    expect(accounts.every((account) => /^1\d{7}$/.test(account.code))).toBe(true);
  } finally {
    await context.close();
  }
});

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
async function chooseReceiptCustomer(page: Page, code: string) {
  const field = page.getByRole('combobox', { name: 'Billed customer', exact: true });
  await field.click();
  await field.fill(code);
  await page.getByRole('listbox').getByRole('option').filter({ hasText: code }).click();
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

async function createSaleSource(maker: Actor, code: string, name: string) {
  await value(
    await maker.api(trade + '/masters', 'POST', {
      operationId: randomUUID(),
      kind: 'source',
      code,
      name,
    }),
  );
  return { label: name + ' · ' + code };
}

async function confirmSaleSettlement(
  page: Page,
  reference: string,
  supplierId?: string,
  reason?: string,
) {
  const settlement = page.getByRole('dialog', { name: 'Supplier settlement', exact: true });
  await expect(settlement).toBeVisible();
  if (supplierId) {
    await chooseOption(
      settlement.getByRole('combobox', { name: 'Supplier', exact: true }),
      supplierId,
    );
  }
  await settlement.getByLabel('Settlement reference', { exact: true }).fill(reference);
  if (reason) await settlement.getByLabel('Backdate reason', { exact: true }).fill(reason);
  await settlement.getByRole('button', { name: 'Save draft', exact: true }).click();
}

async function openReceiptVoucherOptions(page: Page) {
  const options = page.getByText('More options', { exact: true });
  await expect(options).toBeVisible();
  if (!(await options.evaluate((summary) => summary.closest('details')?.open)))
    await options.click();
}

async function finishUi(maker: Actor, checker: Actor, loseResponse = false) {
  await maker.page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Resolved accounting review' }),
  ).toBeVisible();
  await maker.page.getByRole('button', { name: /^(Submit|Send for accounting review)$/ }).click();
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
  await expect(
    maker.page.getByRole('heading', { name: /^(?:(TS|RV|SP|SC)-DEMO-J|TR-)/ }),
  ).toBeVisible();
  return url;
}

test('the operations workspace traces a saved sale and surfaces supplier exceptions', async ({
  browser,
}) => {
  test.setTimeout(135_000);
  const maker = await actor(browser, 'preparer');
  const checker = await actor(browser, 'checker');
  const auditor = await actor(browser, 'reader');
  const page = maker.page;
  const serial = '001' + randomUUID().replace(/\D/g, '').slice(0, 10).padEnd(10, '0');
  const day = jan('20');
  try {
    const { customer, supplier } = await lookups(maker);
    await maker.stepUp();
    await checker.stepUp();
    const receiptSource = await createSaleSource(
      maker,
      'OPS-DESK',
      'Synthetic reconciliation desk',
    );
    await page.goto(maker.base + '/ticketing/new-sale');
    await chooseOption(page.getByLabel('Issuing branch'), '01937000-0000-7000-8002-000000000001');
    const backdate = page.getByLabel('Backdate reason', { exact: true });
    await expect(backdate).toBeHidden();
    await page.getByLabel('Accounting date', { exact: true }).fill(day);
    await expect(backdate).toHaveCount(0);
    await chooseReceiptCustomer(page, customer.code);
    await page.getByLabel('Travel date').fill(jan('28'));
    await page.getByLabel('PNR', { exact: true }).fill('OPS' + serial.slice(-3));
    await page.getByLabel('Sector', { exact: true }).fill('KUL-BKI');
    await chooseOption(page.getByLabel('Source', { exact: true }), receiptSource);
    await page.getByRole('button', { name: 'Paste ticket rows' }).click();
    const paste = page.getByLabel('Spreadsheet rows');
    const pasted = ['Synthetic Passenger', 'Adult', '001', 'MH', 'MH333', serial, '100', '80', '0'];
    await paste.fill([...pasted.slice(0, 8), '81'].join('\t'));
    await page.getByRole('button', { name: 'Validate and add rows' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Check pasted rows' })).toContainText(
      'Row 1 — Supplier tax exceeds',
    );
    await paste.fill(pasted.join('\t'));
    await page.getByRole('button', { name: 'Validate and add rows' }).click();
    await expect(page.getByLabel('Ticket number 1', { exact: true })).toHaveValue(serial);
    await page.getByLabel('Selling amount 1').press('Control+Enter');
    await expect(page.getByRole('heading', { name: /^TR-/ })).toBeVisible();
    await page.getByRole('button', { name: 'Add settlement details' }).click();
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await confirmSaleSettlement(page, 'OPS-' + serial, supplier.id, backdateReason);
    await expect(page.getByRole('button', { name: 'Send for accounting review' })).toBeVisible();
    await page.waitForURL(/\/ticketing\/[a-f0-9-]{36}$/);
    const draftUrl = page.url();
    const draftId = new URL(draftUrl).pathname.split('/').at(-1);
    if (!draftId) throw new Error('Expected a saved ticket draft.');
    const recorded = await value<TicketDetail>(await maker.api(trade + '/documents/' + draftId));
    const recordedNumber = recorded.document.documentNumber;
    if (!recordedNumber) throw new Error('Missing receipt number after submission.');
    await page.goto(maker.base + '/ticketing?status=draft&preparer=me');
    await expect(page.getByText('My saved ticket drafts', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: recordedNumber, exact: true })).toBeVisible();
    const pinReceipt = page.getByRole('button', { name: 'Pin receipt number' });
    await page.getByRole('button', { name: 'View options' }).click();
    await pinReceipt.click();
    await expect(pinReceipt).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Save current view' }).click();
    await expect(
      page.getByText('Current filters and layout saved.', { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByRole('link', { name: recordedNumber, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View options' }).click();
    await page.getByRole('button', { name: 'Load saved view' }).click();
    await expect(page.getByText('Saved view applied.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View options' }).click();
    await expect(pinReceipt).toHaveAttribute('aria-pressed', 'true');

    const version = await approveTicket(maker, checker, draftId, recorded.document.version);
    const posted = await value<Outcome>(
      await maker.api(trade + '/documents/' + draftId + '/post', 'POST', {
        operationId: randomUUID(),
        expectedVersion: version,
      }),
    );
    if (!posted.journalId) throw new Error('Expected posted journal evidence.');
    await page.keyboard.press('Control+k');
    const search = page.getByRole('dialog', { name: 'Search records' });
    await search.getByLabel('Transaction reference').fill(serial);
    await search.getByRole('button', { name: 'Search', exact: true }).click();
    await search.getByRole('button', { name: /Ticket sale/ }).click();
    const passport = page.getByRole('dialog', { name: 'Transaction Passport' });
    await expect(passport.getByText(serial, { exact: true })).toBeVisible();
    await expect(passport.getByRole('table', { name: 'Posted journal lines' })).toBeVisible();
    await expect(passport.getByText('Outstanding', { exact: true })).toBeVisible();
    await passport.getByRole('button', { name: 'Search results' }).click();
    await search.getByLabel('Transaction reference').fill(posted.journalId);
    await search.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(search.getByRole('button', { name: /Posted journal/ })).toBeVisible();
    const restricted = await value<{ items: unknown[] }>(
      await auditor.api('accounting/ledger/journals/search?search=' + posted.journalId),
    );
    expect(restricted.items).toHaveLength(0);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Exception Inbox', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Exception Inbox' })).toBeVisible();
    await page.getByText('Compare a supplier file', { exact: true }).click();
    await page.getByLabel('Accounting date from').fill(day);
    await page.getByLabel('Accounting date to').fill(day);
    await page.getByRole('button', { name: 'Load posted tickets' }).click();
    await page.getByRole('radio', { name: 'Paste rows' }).check();
    await page.getByLabel('Ticket rows').fill(serial + '\t81.01');
    await page.getByRole('button', { name: 'Load pasted rows' }).click();
    await page.getByRole('button', { name: 'Compare tickets' }).click();
    const exception = page
      .getByRole('table', { name: 'Local comparison findings' })
      .getByRole('row')
      .filter({ hasText: serial });
    await expect(exception).toContainText('Supplier cost differs');
    await expect(exception.getByRole('link', { name: 'Open sale receipt' })).toHaveAttribute(
      'href',
      maker.base + '/ticketing/' + draftId,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Search records' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  } finally {
    await maker.context.close();
    await checker.context.close();
    await auditor.context.close();
  }
});

test('ticket sale, split voucher, later collection and reconciled dashboard', async ({
  browser,
}, testInfo) => {
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  if (process.env.ERP_TEST_SUPPLIER_CORRECTION) {
    for (const actor of [maker, checker]) {
      actor.page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (!path.startsWith('/api/erp/') || response.status() < 400) return;
        const correlation = response.headers()['x-correlation-id'];
        testInfo.annotations.push({
          type: 'bff-response',
          description: [
            response.request().method(),
            path,
            response.status(),
            correlation && /^[a-f0-9-]{36}$/i.test(correlation) ? correlation : 'unavailable',
          ].join(' '),
        });
      });
    }
  }
  const { customer, supplier, bank, cash, data } = await lookups(maker);
  const direct = data.customers.find((party) => party.kind === 'direct' && party.active);
  if (!direct) throw new Error('Missing active synthetic walk-in customer');
  test.setTimeout(240_000);
  await maker.stepUp();
  await checker.stepUp();
  const verifyBdt = process.env.ERP_TEST_RECEIPT_BDT === '1';
  if (verifyBdt) {
    const exchangeRates = 'accounting/exchange-rates';
    await value(
      await maker.api('accounting/currencies', 'PUT', {
        currencyCode: 'BDT',
        isTransactionEnabled: false,
        isSettlementEnabled: false,
        isReportingEnabled: true,
        reason: 'Synthetic receipt BDT reporting regression',
      }),
    );
    const draftRate = await value<ExchangeRateDto>(
      await maker.api(exchangeRates, 'POST', {
        sourceCurrencyCode: 'MYR',
        targetCurrencyCode: 'BDT',
        effectiveDate: jan('15'),
        rate: '31.875',
        source: 'synthetic_receipt',
      }),
    );
    const approvedRate = await value<ExchangeRateDto>(
      await checker.api(exchangeRates + '/' + draftRate.id + '/approve', 'POST', {
        version: draftRate.version,
        reason: 'Independently approve the synthetic receipt rate',
      }),
    );
    expect(approvedRate).toMatchObject({ status: 'approved', effectiveDate: jan('15') });
    const pendingRate = await value<ExchangeRateDto>(
      await maker.api(exchangeRates, 'POST', {
        sourceCurrencyCode: 'MYR',
        targetCurrencyCode: 'BDT',
        effectiveDate: jan('19'),
        rate: '36.5',
        source: 'synthetic_receipt',
      }),
    );
    expect(pendingRate.status).toBe('draft');
  }
  await value(
    await maker.api(trade + '/receiving-accounts', 'POST', {
      operationId: randomUUID(),
      accountId: cash.id,
      effectiveFrom: cash.effectiveFrom ?? jan('01'),
      defaultCash: true,
    }),
  );
  await maker.page.goto(maker.base);
  const nav = maker.page.getByRole('navigation', { name: 'Accounting navigation' });
  await expect(nav.getByRole('link').first()).toHaveText('Dashboard');
  await expect(nav.getByRole('link', { name: /dashboard/i })).toHaveCount(1);
  await expect(nav.getByRole('link', { name: 'Approvals', exact: true })).toHaveAttribute(
    'href',
    maker.base + '/approvals',
  );
  await expect(nav.locator('a[href$="/ticketing/sabre"], a[href$="/airline-review"]')).toHaveCount(
    0,
  );
  await expect(nav.locator('a[href*="/user-access/"]')).toHaveCount(0);
  await expect(maker.page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  const menus = [
    ['Ticketing', ['Compare', 'Receipt', 'Refund', 'Refund Compare']],
    [
      'Invoices',
      [
        'Quotation',
        'Hotel Invoice',
        'Incentive Invoice',
        'Tax Invoice',
        'Service Invoices',
        '＋ Create voucher type',
      ],
    ],
    ['Collections', ['Receipt Voucher', 'Receive Voucher']],
    ['Expenses', ['Payment Voucher', 'Supplier payments']],
    [
      'Banking',
      [
        'Contra Voucher',
        'Cheque Deposit',
        'Cheque Payment',
        'Cheque Receive',
        'Bank Reconciliation',
        'Cash Book',
      ],
    ],
    [
      'Accounting',
      ['Journal Voucher', 'Posted journals', 'General Ledger', 'Trial Balance', 'Month-end close'],
    ],
    ['Contacts', ['Agent Info', 'Customer Info', 'Hotel Info']],
    [
      'Reports',
      [
        'Ticket reporting',
        'Service Sales & Balances',
        'General Statement',
        'Agent Statement',
        'Source Statement',
        'Balance Sheet',
        'Cash Flow',
        'Cash Customer',
        'Income & Expense',
        'Receipts and Payments',
      ],
    ],
    [
      'Master Entry',
      [
        'Account',
        'Asset Info',
        'Carriers Info',
        'Fiscal Year',
        'Route Info',
        'Sectors Info',
        'Sources Info',
        'Supplier Info',
      ],
    ],
    [
      'Settings',
      [
        'Overview',
        'Account and sign-in',
        'Client walkthrough',
        'Accounting Setup',
        'Currencies',
        'Accounting settings',
        'Voucher Management',
        'Approval Rules',
        'Refund posting policy',
        'Refund rules',
        'MyInvois',
        'BSPlink',
        'Sabre',
      ],
    ],
  ] as const;
  await expect(nav.locator('summary')).toHaveText(menus.map(([title]) => title));
  for (const [index, [, entries]] of menus.entries()) {
    const menu = nav.locator('details').nth(index);
    const summary = menu.locator('summary');
    await summary.press('Enter');
    await expect(menu).toHaveAttribute('open', '');
    await expect(menu.locator('li')).toHaveText([...entries]);
    await summary.press('Enter');
    await expect(menu.locator('ul')).toBeHidden();
  }
  await nav.locator('summary').getByText('Ticketing', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Refund', exact: true })).toHaveAttribute(
    'href',
    maker.base + '/ticketing/refund',
  );
  await expect(nav.getByRole('link', { name: 'Refund Compare', exact: true })).toHaveAttribute(
    'href',
    maker.base + '/ticketing/refund-compare',
  );
  await nav.locator('summary').getByText('Collections', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Receipt Voucher', exact: true })).toHaveAttribute(
    'href',
    maker.base + '/ticketing/new-receipt',
  );
  await maker.page
    .locator('#workspace-navigation')
    .screenshot({ path: testInfo.outputPath('workspace-navigation.png') });
  await nav.locator('summary').getByText('Contacts', { exact: true }).click();
  await nav.getByRole('link', { name: 'Agent Info' }).click();
  await maker.page.getByRole('button', { name: 'Add agent' }).click();
  await expect(maker.page.getByLabel('Code', { exact: true })).not.toBeEditable();
  await maker.page.getByLabel('Name', { exact: true }).fill('New Master Agent');
  await maker.page.getByRole('button', { name: 'Save changes' }).click();
  await expect(maker.page.getByRole('row').filter({ hasText: 'New Master Agent' })).toBeVisible();
  await nav.locator('summary').getByText('Master Entry', { exact: true }).click();
  await nav.getByRole('link', { name: 'Sources Info' }).click();
  await maker.page.getByRole('button', { name: 'Add source' }).click();
  await expect(maker.page.getByLabel('Source code')).not.toBeEditable();
  await maker.page.getByLabel('Source name').fill('Synthetic issuing desk');
  const issuingSupplier = await sourceSupplier(maker.api, supplier.id);
  await chooseSourceSupplier(maker.page, issuingSupplier);
  await maker.page.getByRole('button', { name: 'Save source' }).click();
  await expect(maker.page.getByText('Synthetic issuing desk', { exact: true })).toBeVisible();
  await expect(
    maker.page.getByRole('row').filter({ hasText: 'Synthetic issuing desk' }),
  ).toContainText(issuingSupplier.payable);
  await nav.getByRole('link', { name: 'Sectors Info' }).click();
  await maker.page.getByRole('button', { name: 'Add sector' }).click();
  await expect(maker.page.getByLabel('Sector code')).not.toBeEditable();
  await maker.page.getByLabel('Sector name').fill('KUL-BKI');
  await maker.page.getByRole('button', { name: 'Save sector' }).click();
  await expect(maker.page.getByRole('row').filter({ hasText: 'KUL-BKI' })).toBeVisible();
  await nav.getByRole('link', { name: 'Carriers Info' }).click();
  await maker.page.getByRole('button', { name: 'Add carrier' }).click();
  await maker.page.getByLabel('Airline code').fill('ZX');
  await maker.page.getByLabel('Carrier name', { exact: true }).fill('232');
  await maker.page.getByRole('button', { name: 'Save carrier' }).click();
  await expect(maker.page.getByRole('row').filter({ hasText: 'ZX' })).toBeVisible();
  await nav.getByRole('link', { name: 'Route Info' }).click();
  await maker.page.getByRole('button', { name: 'Add route' }).click();
  await expect(maker.page.getByLabel('Route code')).not.toBeEditable();
  await maker.page.getByLabel('Route name').fill('Kuala Lumpur to Kota Kinabalu');
  await chooseOption(
    maker.page.getByRole('combobox', { name: 'Sector', exact: true }),
    { label: 'KUL-BKI' },
    'KUL-BKI',
  );
  await chooseOption(maker.page.getByRole('combobox', { name: 'Carrier', exact: true }), {
    label: 'ZX · 232',
  });
  await expect(maker.page.getByLabel('Cost price', { exact: true })).toHaveCount(0);
  await expect(maker.page.getByLabel('Sell price', { exact: true })).toHaveCount(0);
  await expect(maker.page.getByLabel('Agency fee mode')).toHaveCount(0);
  await maker.page.getByLabel('Commission %', { exact: true }).fill('4.4');
  await maker.page.getByLabel('Reference tax amount', { exact: true }).fill('12');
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
    await maker.api(trade + '/lookups?search=New%20Master%20Agent'),
  );
  const agent = refreshed.customers.find((party) => party.name === 'New Master Agent');
  if (!agent) throw new Error('The saved master agent is unavailable in ticket lookups');
  const exactZero = expect.stringMatching(/^0(?:\.0+)?$/);
  const emptyOpening = process.env.ERP_TEST_EMPTY_OPENING === '1';
  async function captureStage(day: string, sourceId: string) {
    if (!emptyOpening || !agent || process.env.ERP_TEST_STAGE_WITNESS !== '1') return;
    const oracle: Record<string, string[]> = {
      '20': ['0', '0', '1200', '1000', '1200', '200'],
      '21': ['400', '300', '500', '1000', '1200', '200'],
      '22': ['400', '800', '0', '1000', '1200', '200'],
      '23': ['200', '1000', '0', '1000', '1200', '200'],
      '24': ['200', '600', '0', '600', '800', '200'],
      '25': ['200', '0', '0', '0', '200', '200'],
    };
    const oracleRow = oracle[day];
    if (!oracleRow) throw Error('Unknown stage');
    const expected = oracleRow.map((v) => parseFinancialDecimal(v).toFixed(4));
    const query = new URLSearchParams({ from: jan('20'), to: jan(day), asOf: jan(day) }).toString();
    const dates = new URLSearchParams({ from: jan('20'), to: jan(day) }).toString();
    const dashboard = await reports(maker, jan(day), jan('20'));
    const statements: TicketStatement[] = [];
    for (const path of [
      '/statements/' + agent.id,
      '/statements/' + supplier.id,
      '/reports/receivables',
      '/reports/payables',
    ]) {
      statements.push(await value<TicketStatement>(await maker.api(trade + path + '?' + query)));
    }
    const ledgers: AccountLedgerReport[] = [];
    for (const account of [cash, bank, newBank])
      ledgers.push(
        await value<AccountLedgerReport>(
          await checker.api('accounting/ledger/account?accountId=' + account.id + '&' + dates),
        ),
      );
    const management: Record<string, LedgerManagementReport> = {};
    for (const view of ['cash-book', 'receipts-and-payments', 'profit-loss', 'balance-sheet'])
      management[view] = await value<LedgerManagementReport>(
        await checker.api('accounting/ledger/management?view=' + view + '&' + dates),
      );
    const trial = await value<TrialBalanceReport>(
      await checker.api('accounting/ledger/trial-balance?limit=100&' + dates),
    );
    const raw = await ticketWitness(maker, sourceId);
    expect(trial.nextCursor).toBeNull();
    expect(trial.totals.periodDebit).toBe(trial.totals.periodCredit);
    for (const field of [
      'openingDebit',
      'openingCredit',
      'periodDebit',
      'periodCredit',
      'closingDebit',
      'closingCredit',
    ] as const) {
      expect(
        trial.items
          .reduce((total, row) => total.plus(row[field]), parseFinancialDecimal('0'))
          .toFixed(4),
      ).toBe(trial.totals[field]);
    }
    for (const [i, kind] of ['receivable', 'payable'].entries()) {
      const balance = raw.items
        .filter((item) => item.kind === kind)
        .reduce((total, item) => {
          const settled = (raw.allocated ?? [])
            .filter((a) => a.item === item.id)
            .reduce((sum, a) => sum.plus(a.amount), parseFinancialDecimal('0'));
          return total.plus(item.amount).minus(settled);
        }, parseFinancialDecimal('0'))
        .toFixed(4);
      expect(balance).toBe(expected[i + 2]);
    }
    const observed = [
      dashboard.cashAccounts.find((a) => a.id === cash.id)?.balance ?? '0',
      dashboard.cashAccounts
        .filter((a) => a.id === bank.id || a.id === newBank.id)
        .reduce((sum, a) => sum.plus(a.balance), parseFinancialDecimal('0'))
        .toFixed(4),
      dashboard.customerReceivables,
      dashboard.outstandingPayables,
      dashboard.totalBalance,
      dashboard.netAfterPayables,
    ].map((v) => (v === null ? null : parseFinancialDecimal(v).toFixed(4)));
    await writeFile(
      testInfo.outputPath('stage-' + day + '.json'),
      JSON.stringify({
        date: jan(day),
        sourceId,
        expected,
        observed,
        raw,
        trial,
        statements,
        ledgers,
        management,
        dashboard,
      }),
    );
    expect(observed).toEqual(expected);
    expect([
      ledgers[0]?.totals.closing,
      ledgers
        .slice(1)
        .reduce((sum, l) => sum.plus(l.totals.closing), parseFinancialDecimal('0'))
        .toFixed(4),
    ]).toEqual(expected.slice(0, 2));
    expect(
      statements.map((r) =>
        parseFinancialDecimal(r.party?.balance ?? r.sideCoverage.ticket).toFixed(4),
      ),
    ).toEqual([expected[2], expected[3], expected[2], expected[3]]);
    expect(management['cash-book']?.cashClosing).toBe(
      addFinancialDecimals(oracleRow[0] ?? '', oracleRow[1] ?? '').toFixed(4),
    );
    expect(dashboard.sales.amount).toBe('1200.0000');
    const profit = management['profit-loss']?.groups;
    expect(profit?.find((g) => g.classification === 'income')?.closing).toBe('-1200.0000');
    expect(profit?.find((g) => g.classification === 'expense')?.closing).toBe('1000.0000');
    expect(management['receipts-and-payments']?.totals).toMatchObject({
      received: parseFinancialDecimal(day === '20' ? '0' : day === '21' ? '700' : '1200').toFixed(
        4,
      ),
      paid: parseFinancialDecimal(day < '24' ? '0' : day === '24' ? '400' : '1000').toFixed(4),
    });
    const balance = management['balance-sheet']?.groups ?? [];
    expect(
      balance.reduce((sum, g) => sum.plus(g.closing), parseFinancialDecimal('0')).toFixed(4),
    ).toBe('0.0000');
    expect(raw.journals.every((l) => l.approval && l.audit && l.outbox)).toBe(true);
    for (const [code, expectedNet] of Object.entries({
      '1011': expected[0],
      '1111': parseFinancialDecimal(oracleRow[1] ?? '0')
        .minus(dailyOperations && day >= '21' ? '300' : '0')
        .toFixed(4),
      ...(dailyOperations && { [newBank.code]: day >= '21' ? '300.0000' : '0.0000' }),
      '1211': expected[2],
      '2111': parseFinancialDecimal(oracleRow[3] ?? '')
        .neg()
        .toFixed(4),
      '4111': '-1200.0000',
      '5111': '1000.0000',
    })) {
      const net = raw.journals
        .filter((l) => l.code === code)
        .reduce((a, l) => a.plus(l.debit).minus(l.credit), parseFinancialDecimal('0'))
        .toFixed(4);
      expect(net).toBe(expectedNet);
    }
  }
  if (!emptyOpening) {
    await opening(maker, checker, bank.id);
    const earlier = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('03'), '0000000900001'),
    );
    await postTicket(maker, checker, voucher(customer.id, bank.id, jan('04'), earlier.id, '2000'));
  }
  const baseline = await reports(maker, jan('19'));
  expect(baseline).toMatchObject({
    cashBankBalance: emptyOpening ? exactZero : '10000.0000',
    customerReceivables: emptyOpening ? exactZero : '3000.0000',
    outstandingPayables: emptyOpening ? exactZero : '4000.0000',
    totalBalance: emptyOpening ? exactZero : '13000.0000',
    netAfterPayables: emptyOpening ? exactZero : '9000.0000',
    complete: true,
  });
  // Reload the shell after raising AAL so company capabilities reflect the provider session.
  await maker.page.goto(maker.base + '/ticketing');
  await expect(maker.page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
  await expect(maker.page.getByRole('table', { name: 'Sale receipts' })).toBeVisible();
  await maker.page.getByRole('link', { name: 'New Receipt', exact: true }).click();
  await expect(maker.page.getByRole('heading', { name: 'New Receipt', exact: true })).toBeVisible();
  await expect(maker.page.getByRole('link', { name: 'Data List', exact: true })).toHaveAttribute(
    'href',
    maker.base + '/ticketing?return=1',
  );
  await maker.page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(maker.page.getByText('Check the entered details', { exact: true })).toBeVisible();
  await chooseOption(
    maker.page.getByLabel('Issuing branch'),
    '01937000-0000-7000-8002-000000000001',
  );
  const billedCustomer = maker.page.getByLabel('Billed customer', { exact: true });
  const walkIn = maker.page.getByRole('checkbox', { name: 'Walk-in customer', exact: true });
  await chooseReceiptCustomer(maker.page, agent.code);
  await walkIn.check();
  await expect(billedCustomer).toHaveValue('');
  await expect(billedCustomer).toHaveAttribute('aria-expanded', 'false');
  await expect(maker.page.getByRole('listbox', { name: 'Cash customers' })).toHaveCount(0);
  await chooseReceiptCustomer(maker.page, direct.code);
  await expect(billedCustomer).toHaveValue(direct.code + ' · ' + direct.name);
  await walkIn.uncheck();
  await expect(billedCustomer).toHaveValue('');
  await chooseReceiptCustomer(maker.page, agent.code);
  await maker.page.getByLabel('Accounting date', { exact: true }).fill(jan('20'));
  await maker.page.getByLabel('Travel date').fill(jan('28'));
  await maker.page.getByLabel('PNR', { exact: true }).fill('MULTI1');
  await chooseOption(maker.page.getByLabel('Source', { exact: true }), {
    label: 'Synthetic issuing desk',
  });
  const defaultCarrier = maker.page.getByLabel('Default carrier', { exact: true });
  await expect((await openChoices(defaultCarrier)).locator('[data-value="ZX"]')).toHaveCount(1);
  await defaultCarrier.press('Escape');
  await chooseOption(maker.page.getByLabel('Route', { exact: true }), {
    label: 'Kuala Lumpur to Kota Kinabalu',
  });
  await expect(maker.page.getByLabel('Sector', { exact: true })).toHaveValue('KUL-BKI');
  await expect(defaultCarrier).toHaveAttribute('data-selected-value', 'ZX');
  const addTicket = maker.page.getByRole('button', { name: 'Add ticket', exact: true });
  await addTicket.click();
  await expect(maker.page.getByLabel('Ticket number 2', { exact: true })).toBeFocused();
  const ticketCount = maker.page.getByLabel('Ticket count', { exact: true });
  await expect(ticketCount).toBeEditable();
  await ticketCount.fill('9');
  await ticketCount.press('Enter');
  await expect(maker.page.getByLabel('Ticket number 9', { exact: true })).toBeVisible();
  await expect(addTicket).toBeDisabled();
  await ticketCount.fill('10');
  await ticketCount.press('Enter');
  await expect(ticketCount).toHaveAttribute('aria-invalid', 'true');
  await expect(maker.page.getByLabel('Ticket number 10', { exact: true })).toHaveCount(0);
  await maker.page.getByRole('radio', { name: 'Group', exact: true }).check();
  await ticketCount.fill('250');
  await ticketCount.press('Enter');
  await expect(addTicket).toBeDisabled();
  const ticketPages = maker.page.getByRole('navigation', { name: 'Ticket pages' });
  await expect(ticketPages).toContainText('of 250');
  await ticketPages.getByRole('button', { name: 'Next' }).click();
  await expect(maker.page.getByLabel('Ticket number 21', { exact: true })).toBeVisible();
  await ticketCount.fill('2');
  await ticketCount.press('Enter');
  await expect(ticketPages).toHaveCount(0);
  await maker.page.getByRole('radio', { name: 'FIT', exact: true }).check();
  const printSecondTicket = maker.page.getByRole('button', {
    name: 'Print ticket 2',
    exact: true,
  });
  await expect(printSecondTicket).toBeDisabled();
  for (const n of [1, 2]) {
    await maker.page
      .getByLabel('Passenger ' + String(n), { exact: true })
      .fill('Synthetic Traveller ' + String(n));
    await maker.page
      .getByLabel('Ticket number ' + String(n), { exact: true })
      .fill(n === 1 ? '232000001001' : '0000000010002');
    if (n === 2) {
      await maker.page.getByLabel('Supplier cost ' + String(n), { exact: true }).fill('500');
      await maker.page.getByLabel('Selling amount ' + String(n), { exact: true }).fill('600');
    }
  }
  await maker.page.getByLabel('Prefix 2', { exact: true }).selectOption('Ms.');
  await expect(maker.page.getByLabel('Passenger 2', { exact: true })).toHaveValue(
    'Synthetic Traveller 2',
  );
  await expect(printSecondTicket).toBeEnabled();
  await maker.page.evaluate(() => {
    const originalPrint = window.print.bind(window);
    window.print = () => {
      const copy = document.querySelector('.sale-ticket-print-copy');
      document.body.dataset.printedTicket = copy?.textContent ?? '';
      window.print = originalPrint;
    };
  });
  await printSecondTicket.click();
  const printedTicket = maker.page.locator('body');
  await expect(printedTicket).toHaveAttribute('data-printed-ticket', /Synthetic Traveller 2/);
  const printedText = await printedTicket.getAttribute('data-printed-ticket');
  expect(printedText).toContain('0000000010002');
  expect(printedText).toContain('Ms. Synthetic Traveller 2');
  expect(printedText).not.toMatch(
    /232000001001|Synthetic Traveller 1|Supplier cost|Supplier tax|Margin/i,
  );
  await maker.page.evaluate(() => {
    window.dispatchEvent(new Event('afterprint'));
    delete document.body.dataset.printedTicket;
  });
  await expect(maker.page.locator('.sale-ticket-print-copy')).toHaveCount(0);

  await addTicket.click();
  const thirdTicket = maker.page.getByLabel('Ticket number 3', { exact: true });
  await expect(thirdTicket).toBeFocused();
  await expect(thirdTicket).toHaveValue('232000001003');
  await thirdTicket.fill('0000010003');
  await ticketCount.fill('4');
  await ticketCount.press('Enter');
  await expect(maker.page.getByLabel('Ticket number 4', { exact: true })).toHaveValue(
    '232000001004',
  );
  await expect(thirdTicket).toHaveValue('0000010003');
  maker.page.once('dialog', (dialog) => dialog.accept());
  await ticketCount.fill('3');
  await ticketCount.press('Enter');
  await expect(maker.page.getByLabel('Ticket issuer 3', { exact: true })).toHaveCount(0);
  await maker.page.getByLabel('Passenger 3', { exact: true }).fill('Temporary test traveller');
  maker.page.once('dialog', (dialog) => dialog.dismiss());
  await ticketCount.fill('2');
  await ticketCount.press('Enter');
  await expect(ticketCount).toHaveValue('3');
  await expect(thirdTicket).toHaveValue('0000010003');
  maker.page.once('dialog', (dialog) => dialog.accept());
  await maker.page.getByRole('button', { name: 'Remove ticket 3', exact: true }).click();
  await expect(thirdTicket).toHaveCount(0);
  await expect(maker.page.getByLabel('Ticket count', { exact: true })).toHaveValue('2');
  await expect(maker.page.getByLabel('Ticket number 1', { exact: true })).toHaveValue(
    '232000001001',
  );
  await expect(maker.page.getByLabel('Ticket number 2', { exact: true })).toHaveValue(
    '0000000010002',
  );
  await expect(maker.page.getByLabel('Passenger 2', { exact: true })).toHaveValue(
    'Synthetic Traveller 2',
  );

  await expect(
    maker.page.getByRole('heading', { name: 'Route cost & sell calculator', exact: true }),
  ).toBeVisible();
  await expect(maker.page.getByLabel('Fare', { exact: true })).toHaveValue('');
  await expect(maker.page.getByLabel('Commission (%)', { exact: true })).toHaveValue('4.4');
  await expect(maker.page.getByLabel('Supplier cost 1', { exact: true })).toHaveValue('');
  await maker.page.getByLabel('Calculator ticket line').selectOption('0');
  await expect(
    maker.page.getByRole('button', { name: 'Apply prices to all 2 tickets' }),
  ).toBeVisible();
  await maker.page.getByLabel('Fare', { exact: true }).fill('500');
  await maker.page.getByLabel('Calculator selling amount').fill('610');
  await expect(maker.page.getByLabel('Calculator agency fee')).toHaveValue('120.00');
  await maker.page.getByRole('button', { name: 'Apply to ticket' }).click();
  await expect(maker.page.getByLabel('Supplier cost 1', { exact: true })).toHaveValue(
    /^490(?:\.0+)?$/,
  );
  await expect(maker.page.getByLabel('Selling amount 1', { exact: true })).toHaveValue(
    /^610(?:\.0+)?$/,
  );
  await expect(maker.page.getByLabel('Calculator included tax', { exact: true })).toHaveValue(
    /^12(?:\.0+)?$/,
  );
  await expect(maker.page.getByLabel('Supplier cost 2', { exact: true })).toHaveValue('500');
  await expect(maker.page.getByLabel('Selling amount 2', { exact: true })).toHaveValue('600');
  await maker.page.getByLabel('Fare', { exact: true }).fill('500');
  await maker.page.getByLabel('Commission (%)').fill('0');
  await maker.page.getByLabel('Calculator included tax').fill('0');
  await maker.page.getByLabel('Calculator selling amount').fill('600');
  await maker.page.getByRole('button', { name: 'Apply to ticket' }).click();
  await expect(maker.page.getByLabel('Supplier cost 1')).toHaveValue('500.0000');
  await maker.page.getByLabel('Fare', { exact: true }).fill('625.00');
  await maker.page.getByLabel('Commission (%)', { exact: true }).fill('20');
  await expect(maker.page.getByLabel('Calculator supplier cost')).toHaveValue('500.0000');
  await maker.page.getByRole('button', { name: 'Apply to ticket' }).click();
  await expect(maker.page.getByLabel('Supplier cost 1')).toHaveValue('500.0000');
  if (verifyBdt) {
    const entryDate = maker.page.getByLabel('Accounting date', { exact: true });
    const rate = maker.page.getByLabel('BDT exchange rate', { exact: true });
    const firstPrice = maker.page.getByLabel('BDT price 1', { exact: true });
    const secondPrice = maker.page.getByLabel('BDT price 2', { exact: true });
    const total = maker.page.getByText('Total BDT', { exact: true }).locator('..').locator('dd');
    await expect(rate).toContainText('1 MYR = 31.875 BDT (15 Jan ' + year + ')');
    await expect(firstPrice).toHaveAttribute('readonly', '');
    await expect(firstPrice).toHaveValue('19,125.00');
    await expect(secondPrice).toHaveValue('19,125.00');
    await expect(total).toHaveText('38,250.00');

    await entryDate.fill(jan('14'));
    await expect(rate).toContainText('No approved BDT rate for the entry date');
    await expect(firstPrice).toHaveValue('');
    await expect(secondPrice).toHaveValue('');
    await expect(total).toHaveText('\u2014');

    await entryDate.fill(jan('20'));
    await expect(rate).toContainText('1 MYR = 31.875 BDT (15 Jan ' + year + ')');
    await expect(total).toHaveText('38,250.00');
  }
  const receivingAccount = maker.page.getByLabel('Receiving account', { exact: true });
  await expect(receivingAccount).toBeVisible();
  await expect(maker.page.locator('#sale-payment-plan')).toBeHidden();
  await chooseOption(receivingAccount, cash.id);
  await expect(maker.page.getByLabel('Payment amount 1')).toBeFocused();
  await expect(maker.page.getByLabel('Actual payer')).toHaveCount(0);
  await maker.page.locator('.ticket-sale-rail').screenshot({
    path: testInfo.outputPath('receipt-right-column.png'),
  });
  await expect(maker.page.getByLabel('PNR', { exact: true })).toHaveValue('MULTI1');
  await maker.page.getByLabel('Payment amount 1').fill('400');
  await maker.page.getByRole('button', { name: 'Split cash and bank', exact: true }).click();
  await expect(maker.page.getByLabel('Payment method 2')).toHaveValue('bank');
  await expect(receivingAccount).toHaveAttribute('data-selected-value', cash.id);
  await expect(maker.page.getByLabel('Payment amount 1')).toHaveValue('400');
  const dailyOperations = process.env.ERP_TEST_DAILY_OPERATIONS === '1';
  let newBank = bank;
  if (!verifyBdt || dailyOperations) {
    const catalog = await maker.context.newPage();
    const registerLoaded = catalog.waitForResponse(
      (response) =>
        response.url().includes('/api/erp/accounting/accounts') &&
        response.request().method() === 'GET' &&
        response.ok(),
    );
    await catalog.goto(maker.base + '/master-entry/account');
    await registerLoaded;
    await catalog.getByRole('button', { name: 'New account' }).click();
    await expect(catalog.getByLabel('Account code', { exact: true })).not.toBeEditable();
    await catalog.getByLabel('Account name', { exact: true }).fill('Synthetic collection bank');
    await catalog.getByLabel('Asset account type').selectOption('bank_account');
    await catalog.getByRole('button', { name: 'Save account', exact: true }).click();
    await expect(catalog.getByRole('button', { name: 'Save receiving account' })).toBeVisible();
    await catalog.getByLabel('Effective from').fill(jan('01'));
    await catalog.screenshot({
      path: testInfo.outputPath('master-receiving-account.png'),
      fullPage: true,
    });
    await catalog.getByRole('button', { name: 'Save receiving account' }).click();
    await expect(catalog.getByRole('button', { name: 'Save receiving account' })).toBeHidden();
    const bankPicker = maker.page.getByLabel('Receiving account 2', { exact: true });
    await chooseOption(
      bankPicker,
      { label: 'Synthetic collection bank' },
      'Synthetic collection bank',
    );
    const bankChoice = await bankPicker.getAttribute('data-selected-value');
    if (!bankChoice) throw new Error('Generated collection bank was not selected');
    await expect(maker.page.getByLabel('PNR', { exact: true })).toHaveValue('MULTI1');
    await expect(maker.page.getByLabel('Payment amount 1')).toHaveValue('400');
    await maker.page.screenshot({
      path: testInfo.outputPath('refreshed-receiving-accounts.png'),
      fullPage: true,
    });
    const configuredBank = (
      await value<TicketLookups>(await maker.api(trade + '/lookups'))
    ).accounts.find((item) => item.id === bankChoice);
    if (!configuredBank) throw new Error('Configured bank missing from persisted lookup');
    newBank = configuredBank;
    await catalog.close();
  }
  const splitBank = dailyOperations ? newBank : bank;
  if (!dailyOperations) await chooseOption(maker.page.getByLabel('Receiving account 2'), bank.id);
  const bankDate = maker.page.getByLabel('Value date 2', { exact: true });
  const bankAccount = maker.page.getByLabel('Receiving account 2', { exact: true });
  await bankDate.fill(jan('21'));
  await expect(bankDate).toHaveAccessibleDescription(
    'Use a transaction date on or before the receipt entry date.',
  );
  await expect(bankAccount).toBeDisabled();
  await bankDate.fill(jan('20'));
  await expect(bankAccount).toBeEnabled();
  await expect(bankAccount).toHaveAttribute('data-selected-value', splitBank.id);
  await maker.page.getByLabel('Payment amount 2').fill('300');
  const bankReference = maker.page.getByLabel('Payment reference 2', { exact: true });
  await expect(maker.page.getByText('Bank reference (required)', { exact: true })).toBeVisible();
  await expect(bankReference).toHaveAttribute('aria-required', 'true');
  await expect(bankReference).toHaveAccessibleDescription(
    'Enter the actual bank transaction reference.',
  );
  await bankReference.fill('SYN-BANK-300');
  await expect(bankReference).not.toHaveAttribute('aria-invalid', 'true');
  await maker.page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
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
  const layout = await maker.page.getByLabel('Ticket lines', { exact: true }).evaluate((grid) => {
    const fields = [
      'Category 1',
      'Ticket number 1',
      'Prefix 1',
      'Passenger 1',
      'BDT price 1',
      'Supplier cost 1',
      'Selling amount 1',
      'Print ticket 1',
      'Category 2',
      'Ticket number 2',
    ].map((label) => {
      const field = grid.querySelector('[aria-label="' + label + '"]');
      if (!field) throw new Error('Missing ticket control ' + label);
      const { top, bottom } = field.getBoundingClientRect();
      return { label, top, bottom };
    });
    const gridBounds = grid.getBoundingClientRect();
    const lastVisibleField = grid.querySelector('[aria-label="Print ticket 2"]');
    if (!lastVisibleField) throw new Error('Missing the final ticket detail');
    return {
      fields,
      visibleBottom: gridBounds.bottom,
      lastFieldBottom: lastVisibleField.getBoundingClientRect().bottom,
      horizontalOverflow: grid.scrollWidth - grid.clientWidth,
    };
  });
  expect(
    layout.fields
      .slice(1)
      .every((box, index) => box.top >= (layout.fields[index]?.bottom ?? Infinity)),
    JSON.stringify(layout),
  ).toBe(true);
  expect(layout.lastFieldBottom).toBeLessThanOrEqual(layout.visibleBottom);
  expect(layout.horizontalOverflow).toBeLessThanOrEqual(0);
  await maker.page.setViewportSize({ width: 1440, height: 1000 });
  await maker.page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(maker.page.getByRole('heading', { name: /^TR-\d{4}-\d{6,}$/ })).toBeVisible();
  await expect(maker.page.getByRole('dialog', { name: 'Supplier settlement' })).toHaveCount(0);
  const draftId = new URL(maker.page.url()).pathname.split('/').at(-1);
  if (!draftId) throw new Error('Missing saved sale draft');
  const savedSale = await value<TicketDetail>(await maker.api(trade + '/documents/' + draftId));
  expect(savedSale.draft).toMatchObject({
    businessDate: jan('20'),
    issuedByStaff: 'Demo preparer',
    settlementReference: '',
    lines: [
      { ticketNumber: '232000001001', issuer: '232', carrier: 'ZX', supplierTax: '0.0000' },
      { issuer: '000', carrier: 'ZX', supplierTax: '0.0000' },
    ],
  });
  await maker.page.evaluate(() => {
    const originalPrint = window.print.bind(window);
    window.print = () => {
      document.body.dataset.printedReceipt = 'yes';
      window.print = originalPrint;
    };
  });
  await maker.page.getByRole('button', { name: 'Print Receipt', exact: true }).click();
  await expect(maker.page.locator('body')).toHaveAttribute('data-printed-receipt', 'yes');
  await maker.page.emulateMedia({ media: 'print' });
  const draftCopy = maker.page.locator('.customer-print-copy');
  await expect(draftCopy.getByRole('heading')).toContainText(
    savedSale.document.documentNumber ?? 'missing receipt number',
  );
  await expect(draftCopy.getByRole('heading')).toContainText('Pending accounting');
  await expect(draftCopy).toContainText('232000001001');
  await expect(draftCopy).toContainText('0000000010002');
  await expect(draftCopy).toContainText('1,200.0000');
  await expect(draftCopy).not.toContainText(/supplier cost|margin/i);
  await maker.page.emulateMedia({ media: 'screen' });
  await maker.page.getByRole('button', { name: 'Add settlement details' }).click();
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await confirmSaleSettlement(maker.page, 'SUP-ABC-01', supplier.id, backdateReason);
  await expect(
    maker.page.getByRole('button', { name: 'Send for accounting review' }),
  ).toBeVisible();
  const saleUrl = await finishUi(maker, checker);
  const postedSale = await value<TicketDetail>(await maker.api(trade + '/documents/' + draftId));
  expect(postedSale.document.documentNumber).toBe(savedSale.document.documentNumber);
  expect(postedSale.document.journalId).toBeTruthy();
  expect(postedSale.history).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'create', actorName: 'Demo preparer' }),
      expect.objectContaining({ action: 'approve', actorName: 'Demo checker' }),
    ]),
  );
  const approvalRow = maker.page.getByRole('row').filter({
    has: maker.page.getByRole('cell', { name: /^approve$/i }),
  });
  await expect(approvalRow.getByRole('cell', { name: 'Demo checker', exact: true })).toBeVisible();
  const saleId = new URL(saleUrl).pathname.split('/').at(-1);
  if (!saleId) throw new Error('Missing posted sale link');
  if (dailyOperations) {
    const invalidBank = voucher(agent.id, cash.id, jan('21'), saleId, '100');
    const refused = await maker.api(trade + '/documents', 'POST', {
      operationId: randomUUID(),
      draft: invalidBank,
    });
    expect(refused.status()).toBe(422);
  }
  await captureStage('20', saleId);
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('1,200.0000');
  const afterSale = await reports(maker, jan('20'), jan('20'));
  expect(afterSale).toMatchObject({
    cashBankBalance: emptyOpening ? exactZero : '10000.0000',
    customerReceivables: emptyOpening ? '1200.0000' : '4200.0000',
    outstandingPayables: emptyOpening ? '1000.0000' : '5000.0000',
    totalBalance: emptyOpening ? '1200.0000' : '14200.0000',
    netAfterPayables: emptyOpening ? '200.0000' : '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
  });
  await maker.page.getByRole('button', { name: 'Receipt voucher', exact: true }).click();
  await expect(maker.page.getByRole('dialog', { name: 'Receipt voucher' })).toBeVisible();
  await expect(
    maker.page.getByRole('dialog').getByLabel('Posted balance', { exact: true }),
  ).toHaveValue(/^1,200\.0{2,4}$/);
  await openReceiptVoucherOptions(maker.page);
  for (const label of ['Accounting date', 'Payment date', 'Value date 1']) {
    await maker.page.getByRole('dialog').getByLabel(label, { exact: true }).fill(jan('21'));
  }
  await maker.page.getByRole('dialog').getByLabel('Backdate reason').fill(backdateReason);
  await expect(maker.page.getByLabel('Actual payer')).toHaveValue('');
  await expect(maker.page.getByLabel('Receiving account 1')).toHaveAttribute(
    'data-selected-value',
    cash.id,
  );
  await expect(maker.page.getByLabel('Payment amount 1')).toHaveValue(/^400(?:\.0+)?$/);
  await expect(maker.page.getByLabel('Receiving account 2')).toHaveAttribute(
    'data-selected-value',
    splitBank.id,
  );
  await expect(maker.page.getByLabel('Payment amount 2')).toHaveValue(/^300(?:\.0+)?$/);
  await expect(maker.page.getByLabel('Payment reference 2')).toHaveValue('SYN-BANK-300');
  await maker.page.getByLabel('Value date 2').fill(jan('21'));
  await expect(maker.page.getByLabel('Allocation amount 1')).toHaveValue(/^700(?:\.0+)?$/);
  await maker.page.screenshot({ path: testInfo.outputPath('split-voucher.png'), fullPage: true });
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Receipt voucher', exact: true }),
  ).toBeVisible();
  await finishUi(maker, checker, true);
  await maker.page.emulateMedia({ media: 'print' });
  const customerCopy = maker.page.locator('.customer-print-copy');
  await expect(customerCopy).toBeVisible();
  await expect(customerCopy).toContainText('SYN-BANK-300');
  await expect(customerCopy).toContainText(splitBank.code);
  await expect(customerCopy).toContainText('700.0000');
  await expect(customerCopy).not.toContainText(/supplier cost|margin/i);
  await maker.page.screenshot({ path: testInfo.outputPath('printed-receipt.png'), fullPage: true });
  await maker.page.emulateMedia({ media: 'screen' });
  await maker.page.goto(saleUrl);
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('500.0000');
  await expect(maker.page.getByText('Partially paid', { exact: true })).toBeVisible();
  await maker.page.screenshot({
    path: testInfo.outputPath('partially-paid-sale.png'),
    fullPage: true,
  });
  await captureStage('21', saleId);
  const afterSplit = await reports(maker, jan('21'), jan('20'));
  expect(afterSplit).toMatchObject({
    cashBankBalance: emptyOpening ? '700.0000' : '10700.0000',
    customerReceivables: emptyOpening ? '500.0000' : '3500.0000',
    outstandingPayables: emptyOpening ? '1000.0000' : '5000.0000',
    totalBalance: emptyOpening ? '1200.0000' : '14200.0000',
    netAfterPayables: emptyOpening ? '200.0000' : '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
    collections: { count: 1, amount: '700.0000' },
  });
  await postTicket(maker, checker, voucher(agent.id, bank.id, jan('22'), saleId, '500'));
  await maker.page.reload();
  await expect(maker.page.getByTestId('sale-balance')).toHaveText('0.0000');
  await expect(maker.page.getByText('Settled', { exact: true })).toBeVisible();
  await maker.page.screenshot({ path: testInfo.outputPath('settled-sale.png'), fullPage: true });
  await captureStage('22', saleId);
  const final = await reports(maker, jan('22'), jan('20'));
  const fixturePort = parseInt(process.env.ERP_DEMO_PORT ?? '3417', 10) + 1;
  const witness = await maker.context.request.post(
    'http://127.0.0.1:' + String(fixturePort) + '/ticket-witness/' + saleId,
    { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
  );
  expect(witness.status()).toBe(200);
  const evidence: unknown = await witness.json();
  const journal = { approved: true, linked: true, balanced: true, audited: true, outbox: true };
  expect(evidence).toMatchObject({
    documents: [
      { ...journal, kind: 'sale', amount: '1200.0000', day: jan('20') },
      { ...journal, kind: 'receipt', amount: '700.0000', day: jan('21') },
      { ...journal, kind: 'receipt', amount: '500.0000', day: jan('22') },
    ],
    ledger: {
      '1011': '400.0000',
      '1111': dailyOperations ? '500.0000' : '800.0000',
      ...(dailyOperations && { [newBank.code]: '300.0000' }),
      '1211': '0.0000',
      '2111': '-1000.0000',
      '4111': '-1200.0000',
      '5111': '1000.0000',
    },
    tenders: [
      ['cash', '400.0000'],
      ['bank', '300.0000'],
      ['bank', '500.0000'],
    ],
    allocations: ['700.0000', '500.0000'],
    openItems: { receivable: '1200.0000', payable: '1000.0000' },
    tickets: 2,
  });
  expect(final).toMatchObject({
    cashBankBalance: emptyOpening ? '1200.0000' : '11200.0000',
    customerReceivables: emptyOpening ? exactZero : '3000.0000',
    outstandingPayables: emptyOpening ? '1000.0000' : '5000.0000',
    totalBalance: emptyOpening ? '1200.0000' : '14200.0000',
    netAfterPayables: emptyOpening ? '200.0000' : '9200.0000',
    sales: { count: 2, amount: '1200.0000' },
    collections: { count: 2, amount: '1200.0000' },
    complete: true,
    reconciliation: { arDifference: '0.0000', apDifference: '0.0000' },
  });
  const historical = await reports(maker, jan('20'), jan('20'));
  expect(historical).toMatchObject({
    customerReceivables: emptyOpening ? '1200.0000' : '4200.0000',
    cashBankBalance: emptyOpening ? exactZero : '10000.0000',
  });
  const evidencePath = testInfo.outputPath('posted-cycle.json');
  await writeFile(
    evidencePath,
    JSON.stringify({ evidence, baseline, afterSale, afterSplit, final, historical }, null, 2),
  );
  await testInfo.attach('posted-cycle.json', {
    path: evidencePath,
    contentType: 'application/json',
  });
  if (process.env.ERP_TEST_STAGE_WITNESS !== '1' || dailyOperations) {
    await maker.page.goto(maker.base + '/ticket-dashboard');
    await expect(maker.page.getByTestId('ticket-total')).toHaveText(
      emptyOpening ? '1,200.00' : '14,200.00',
    );
    await maker.page.getByRole('button', { name: 'After Payables', exact: true }).click();
    await expect(
      maker.page.getByRole('heading', { name: 'Net After Payables', exact: true }),
    ).toBeVisible();
    await expect(maker.page.getByTestId('ticket-total')).toHaveText(
      emptyOpening ? '200.00' : '9,200.00',
    );
    await maker.page.screenshot({
      path: testInfo.outputPath('ticketing-dashboard.png'),
      fullPage: true,
    });
    const drillParty = emptyOpening ? supplier : customer;
    await maker.page.getByRole('link', { name: drillParty.name, exact: true }).first().click();
    await expect(
      maker.page.getByRole('heading', { name: 'Counterparty statement', exact: true }),
    ).toBeVisible();
    await expect(
      maker.page.getByText(emptyOpening ? 'payable' : 'collection', { exact: true }),
    ).toHaveCount(1);
    await maker.page.screenshot({
      path: testInfo.outputPath('customer-statement.png'),
      fullPage: true,
    });
    await maker.page.goto(maker.base + '/ticket-dashboard/' + agent.id);
    await expect(maker.page.getByText('collection', { exact: true })).toHaveCount(2);
    await maker.page.goto(maker.base + '/ticket-dashboard/' + supplier.id);
    await expect(maker.page.getByText('payable', { exact: true })).toHaveCount(
      emptyOpening ? 1 : 2,
    );
    await maker.page.screenshot({
      path: testInfo.outputPath('supplier-statement.png'),
      fullPage: true,
    });
    const period = new URLSearchParams({ from: jan('20'), to: jan('22') });
    const bankStatement =
      maker.base + '/general-statement?' + period.toString() + '&accountId=' + bank.id;
    const movements = maker.page.getByRole('table', { name: 'General Ledger movements' });
    await expect(async () => {
      await maker.page.goto(bankStatement);
      await expect(movements).toContainText('500.0000', { timeout: 12_000 });
    }).toPass({ timeout: 40_000 });
    if (dailyOperations) {
      await expect(movements).not.toContainText('300.0000');
      await maker.page.goto(
        maker.base + '/general-statement?' + period.toString() + '&accountId=' + splitBank.id,
      );
    }
    await expect(movements).toContainText('300.0000');
    await maker.page.goto(maker.base + '/trial-balance?' + period.toString());
    const trial = maker.page.getByRole('table', { name: 'Trial balance movements' });
    await expect(trial.getByRole('row').filter({ hasText: '4111' })).toContainText('1,200.0000');
    for (const [path, label, id, amount] of [
      ['agent-statement', 'Agent', agent.id, '1,200.0000'],
      ['source-statement', 'Supplier', supplier.id, '1,000.0000'],
    ] as const) {
      await maker.page.goto(maker.base + '/' + path + '?' + period.toString());
      await chooseOption(maker.page.getByRole('combobox', { name: label, exact: true }), id);
      await maker.page.getByRole('button', { name: 'Date View' }).click();
      const grid = maker.page.getByRole('table', {
        name: label === 'Agent' ? 'Agent Statement transactions' : 'Source Statement transactions',
      });
      await expect(
        grid
          .getByRole('link')
          .filter({ hasText: /T[RS]-/ })
          .first(),
      ).toHaveAttribute('href', maker.base + '/ticketing/' + saleId);
      await expect(grid).toContainText(amount);
    }
    const saleSearch = {
      from: jan('20'),
      to: jan('22'),
      pnr: 'MULTI1',
      status: 'posted',
      preparer: 'me',
      page: '2',
    };
    const registered = await value<TicketSaleRegister>(
      await maker.api(trade + '/sales-register', 'POST', saleSearch),
    );
    expect(registered).toMatchObject({
      page: 1,
      total: 1,
      items: [
        {
          id: saleId,
          source: 'Synthetic issuing desk',
          customer: 'New Master Agent',
          preparedBy: 'Demo preparer',
          collected: '1200.0000',
          outstanding: '0.0000',
          selling: '1200.0000',
          cost: '1000.0000',
        },
      ],
    });
    const initialRegister = maker.page.waitForResponse(
      (response) =>
        response.url().includes('/sales-register') &&
        response.request().method() === 'POST' &&
        response.ok(),
    );
    await maker.page.goto(maker.base + '/ticketing');
    await initialRegister;
    await maker.page.getByRole('checkbox', { name: 'Entry date', exact: true }).check();
    await maker.page.getByLabel('Entry date from').fill(jan('20'));
    await maker.page.getByLabel('Entry date to').fill(jan('22'));
    await maker.page.getByLabel('Search by', { exact: true }).selectOption('pnr');
    await maker.page.getByLabel('PNR', { exact: true }).fill('MULTI1');
    await maker.page.getByRole('button', { name: 'List View', exact: true }).click();
    const receiptRow = maker.page.getByRole('row').filter({ hasText: 'MULTI1' });
    await expect(receiptRow.getByText('MYR 1,200.0000', { exact: true })).toHaveCount(2);
    await expect(receiptRow.getByText('MYR 0.0000', { exact: true })).toBeVisible();
    await maker.page.screenshot({
      path: testInfo.outputPath('receipt-register.png'),
      fullPage: true,
    });
    await maker.page.getByRole('button', { name: 'List Details View', exact: true }).click();
    const ticketDetails = maker.page.getByRole('table', { name: 'Receipt ticket details' });
    await expect(ticketDetails.getByRole('row')).toHaveCount(3);
    await expect(ticketDetails.getByText('0000000010002', { exact: true })).toBeVisible();
    await maker.page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printedTable =
          document.querySelector('.sale-register-table > table')?.getAttribute('aria-label') ?? '';
      };
    });
    await maker.page.getByRole('button', { name: 'Print', exact: true }).click();
    await maker.page.getByRole('button', { name: 'List Print · all matches', exact: true }).click();
    await expect(maker.page.locator('body')).toHaveAttribute('data-printed-table', 'Sale receipts');
    await maker.page.getByRole('button', { name: 'Print', exact: true }).click();
    await maker.page
      .getByRole('button', { name: 'List Details Print · all matches', exact: true })
      .click();
    await expect(maker.page.locator('body')).toHaveAttribute(
      'data-printed-table',
      'Receipt ticket details',
    );
    await maker.page.getByRole('button', { name: 'List View', exact: true }).click();
    await maker.page.getByLabel('Receipts per page').selectOption('25');
    await expect(maker.page.getByRole('status').filter({ hasText: 'Page 1 of 1' })).toBeVisible();
    await maker.page.setViewportSize({ width: 390, height: 844 });
    expect(
      await maker.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  }
  if (emptyOpening && !dailyOperations) {
    await maker.page.setViewportSize({ width: 1440, height: 960 });
    await maker.page.goto(maker.base + '/contra-vouchers/new');
    await maker.page.getByLabel('Date', { exact: true }).fill(jan('23'));
    await maker.page.getByLabel('Backdate reason').fill(backdateReason);
    const account = maker.page.getByRole('combobox', { name: 'Account', exact: true });
    for (const [code, id, side] of [
      ['1111', bank.id, 'Debit amount'],
      ['1011', cash.id, 'Credit amount'],
    ] as const) {
      await maker.page.getByLabel('Account', { exact: true }).fill(code);
      await chooseOption(account, id);
      await maker.page
        .getByLabel('Details', { exact: true })
        .fill('Cash desk transfer to settlement bank');
      await maker.page.getByLabel(side).fill('200');
      await maker.page.getByRole('button', { name: 'Add line' }).click();
    }
    await maker.page.getByRole('button', { name: 'Save draft' }).click();
    await maker.page.getByRole('button', { name: 'Submit journal' }).click();
    await expect(maker.page.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
    await checker.page.goto(maker.page.url());
    await checker.page.getByRole('button', { name: 'Generate review' }).click();
    await checker.page.getByLabel('Nominated executor').selectOption('approver');
    await checker.page.getByRole('button', { name: 'Approve journal', exact: true }).click();
    await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
    await expect(checker.page.getByText(/^Posted as /)).toBeVisible();

    await captureStage('23', saleId);
    for (const [day, amount] of [
      ['24', '400'],
      ['25', '600'],
    ] as const) {
      await maker.page.goto(maker.base + '/payment-vouchers');
      await maker.page.getByRole('link', { name: 'Supplier payments', exact: true }).click();
      await maker.page.getByRole('link', { name: 'New supplier payment' }).click();
      await chooseOption(
        maker.page.getByRole('combobox', { name: 'Supplier', exact: true }),
        supplier.id,
      );
      await maker.page.getByLabel('Accounting date').fill(jan(day));
      await maker.page.getByLabel('Payment date').fill(jan(day));
      await maker.page.getByLabel('Backdate reason').fill(backdateReason);
      await maker.page
        .getByRole('combobox', { name: 'Funding account', exact: true })
        .selectOption(bank.id);
      await maker.page.getByLabel('Payment reference').fill('SYNTHETIC-PAY-' + day);
      const payment = maker.page.getByLabel('Payment Amount');
      const outstanding = maker.page.getByLabel('Total outstanding');
      const remaining = maker.page.getByLabel('Remaining balance');
      const before = day === '24' ? '1,000.00' : '600.00';
      await expect(outstanding).toHaveValue(before);
      await expect(remaining).toHaveValue(before);
      await payment.fill('1000.0001');
      await expect(maker.page.getByText(/Exceeds total outstanding by/)).toBeVisible();
      await expect(remaining).toHaveValue('—');
      await payment.fill(amount);
      await expect(maker.page.getByText(/Exceeds total outstanding by/)).toHaveCount(0);
      await expect(remaining).toHaveValue(day === '24' ? '600.00' : '0.00');
      await expect(outstanding).toHaveValue(before);
      await maker.page.getByLabel(/^Allocate T[RS]-/).fill(amount);
      await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await finishUi(maker, checker, day === '24');
      await captureStage(day, saleId);
      await expect(maker.page.getByRole('link', { name: 'Posted journal' })).toBeVisible();
      await maker.page.screenshot({
        path: testInfo.outputPath('supplier-payment-' + amount + '.png'),
        fullPage: true,
      });
    }
    const history = [];
    for (const [day, cashAmount, bankAmount, apAmount, total] of [
      ['22', '400.0000', '800.0000', '1000.0000', '1200.0000'],
      ['23', '200.0000', '1000.0000', '1000.0000', '1200.0000'],
      ['24', '200.0000', '600.0000', '600.0000', '800.0000'],
      ['25', '200.0000', '0.0000', '0.0000', '200.0000'],
    ] as const) {
      const rpt = await reports(maker, jan(day));
      expect(rpt).toMatchObject({
        totalBalance: total,
        netAfterPayables: '200.0000',
        customerReceivables: exactZero,
        outstandingPayables: apAmount === '0.0000' ? exactZero : apAmount,
        sales: { amount: '1200.0000' },
        complete: true,
      });
      expect(rpt.cashAccounts.find((a) => a.id === cash.id)?.balance).toBe(cashAmount);
      expect(
        rpt.cashAccounts
          .filter((a) => a.id === bank.id || a.id === newBank.id)
          .reduce((sum, a) => sum.plus(a.balance), parseFinancialDecimal('0'))
          .toFixed(4),
      ).toBe(bankAmount);
      history.push({
        date: jan(day),
        cash: rpt.cashAccounts.find((a) => a.id === cash.id)?.balance,
        bank: rpt.cashAccounts.find((a) => a.id === bank.id)?.balance,
        ar: rpt.customerReceivables,
        ap: rpt.outstandingPayables,
        total: rpt.totalBalance,
        net: rpt.netAfterPayables,
      });
    }
    const settled = await maker.context.request.post(
      'http://127.0.0.1:' + String(fixturePort) + '/ticket-witness/' + saleId,
      { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
    );
    expect(settled.status()).toBe(200);
    const persisted: unknown = await settled.json();
    expect(persisted).toMatchObject({
      payments: [
        { ...journal, amount: '400.0000', date: jan('24') },
        { ...journal, amount: '600.0000', date: jan('25') },
      ],
      book: {
        '1011': '200.0000',
        '1111': '0.0000',
        '1211': '0.0000',
        '2111': '0.0000',
        '4111': '-1200.0000',
        '5111': '1000.0000',
      },
      openItems: { payable: '1000.0000', receivable: '1200.0000' },
    });
    const fixedIncome = { '1211': '0.0000', '4111': '-1200.0000', '5111': '1000.0000' };
    expect(persisted).toMatchObject({
      cutoffs: [
        {
          ledger: { ...fixedIncome, '1011': '400.0000', '1111': '800.0000', '2111': '-1000.0000' },
        },
        {
          ledger: { ...fixedIncome, '1011': '200.0000', '1111': '1000.0000', '2111': '-1000.0000' },
        },
        { ledger: { ...fixedIncome, '1011': '200.0000', '1111': '600.0000', '2111': '-600.0000' } },
        { ledger: { ...fixedIncome, '1011': '200.0000', '1111': '0.0000', '2111': '0.0000' } },
      ],
    });
    await maker.page.goto(maker.base + '/source-statement?from=' + jan('20') + '&to=' + jan('25'));
    await chooseOption(
      maker.page.getByRole('combobox', { name: 'Supplier', exact: true }),
      supplier.id,
    );
    await maker.page.getByRole('button', { name: 'Date View' }).click();
    const statement = maker.page.getByRole('table', { name: 'Source Statement transactions' });
    await expect(statement.getByRole('link').filter({ hasText: /SP-/ })).toHaveCount(2);
    await maker.page.goto(maker.base + '/ticket-dashboard');
    await expect(maker.page.getByTestId('ticket-total')).toHaveText('200.00');
    await maker.page.screenshot({
      path: testInfo.outputPath('settled-dashboard.png'),
      fullPage: true,
    });
    await writeFile(
      testInfo.outputPath('supplier-settlement.json'),
      JSON.stringify({ history, persisted }, null, 2),
    );
    const scenario = process.env.ERP_TEST_SUPPLIER_CORRECTION;
    if (scenario === 'A' || scenario === 'B') {
      const partial = scenario === 'A';
      await maker.page.goto(
        maker.base + '/source-statement?from=' + jan('20') + '&to=' + jan('25'),
      );
      await chooseOption(
        maker.page.getByRole('combobox', { name: 'Supplier', exact: true }),
        supplier.id,
      );
      await maker.page.getByRole('button', { name: 'Date View' }).click();
      await maker.page.getByRole('link', { name: /SP-DEMO-J.*000006/ }).click();
      await maker.page.getByRole('link', { name: 'Correct accounting entry' }).click();
      await maker.page.getByLabel('Correction date').fill(jan('26'));
      if (partial) await maker.page.getByLabel(/^Correction for T[RS]-/).fill('100');
      else await maker.page.getByLabel('Correction mode').selectOption('full_remaining');
      await maker.page
        .getByLabel('Correction reason')
        .fill(
          partial
            ? 'Recorded 600 although only 500 was paid'
            : 'The recorded 600 payment was never made',
        );
      await maker.page.getByLabel('Evidence reference').fill('SYNTHETIC-BOOKS-' + scenario);
      await maker.page.getByLabel('Backdate reason').fill(backdateReason);
      await maker.page.getByRole('button', { name: 'Save correction draft' }).click();
      const correctionUrl = await finishUi(maker, checker, true);
      const correctionNumber = await maker.page.getByRole('heading', { name: /^SC-/ }).innerText();
      await expect(maker.page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText(
        'Supplier payments',
      );
      await maker.page.screenshot({
        path: testInfo.outputPath('correction-' + scenario + '.png'),
        fullPage: true,
      });
      await maker.page.getByRole('link', { name: 'Prepare replacement payment' }).click();
      await maker.page.getByLabel('Accounting date').fill(jan('27'));
      await maker.page.getByLabel('Payment date').fill(jan('27'));
      await maker.page.getByLabel('Backdate reason').fill(backdateReason);
      await maker.page
        .getByRole('combobox', { name: 'Funding account', exact: true })
        .selectOption(bank.id);
      await expect(maker.page.getByLabel('Payment reference')).toHaveValue(correctionNumber);
      const replacement = partial ? '100' : '400';
      await maker.page.getByLabel('Payment Amount').fill(replacement);
      await maker.page.getByLabel(/^Allocate T[RS]-/).fill(replacement);
      await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
      const replacementUrl = await finishUi(maker, checker);
      const stages = [];
      for (const [day, bal, total] of [
        ['25', '0', '200'],
        ['26', partial ? '100' : '600', partial ? '300' : '800'],
        ['27', partial ? '0' : '200', partial ? '200' : '400'],
      ] as const) {
        const r = await reports(maker, jan(day));
        const norm = (v: string | null | undefined) => v?.replace(/\.0+$/, '');
        const actual = [
          r.cashAccounts.find((a) => a.id === cash.id)?.balance,
          r.cashAccounts.find((a) => a.id === bank.id)?.balance,
          r.customerReceivables,
          r.outstandingPayables,
          r.totalBalance,
          r.netAfterPayables,
          r.sales.amount,
        ].map(norm);
        const expected = ['200', bal, '0', bal, total, '200', '1200'];
        expect(actual).toEqual(expected);
        expect(norm(r.payables.find((p) => p.id === supplier.id)?.balance) ?? '0').toBe(bal);
        stages.push({ date: jan(day), expected, actual });
      }
      await maker.page.goto(
        maker.base + '/source-statement?from=' + jan('20') + '&to=' + jan('27'),
      );
      await chooseOption(
        maker.page.getByRole('combobox', { name: 'Supplier', exact: true }),
        supplier.id,
      );
      await maker.page.getByRole('button', { name: 'Date View' }).click();
      const sourceTable = maker.page.getByRole('table', { name: 'Source Statement transactions' });
      await expect(sourceTable.getByText('Supplier payment', { exact: true })).toHaveCount(3);
      await expect(
        sourceTable.getByText('Supplier payment accounting correction', { exact: true }),
      ).toHaveCount(1);
      const movementReports = [];
      for (const view of ['cash-book', 'receipts-and-payments'] as const) {
        for (const [day, adjustment, paid] of [
          ['26', partial ? '100.0000' : '600.0000', '0.0000'],
          ['27', '0.0000', partial ? '100.0000' : '400.0000'],
        ] as const) {
          const report = await value<LedgerManagementReport>(
            await checker.api(
              'accounting/ledger/management?' +
                new URLSearchParams({ view, from: jan(day), to: jan(day) }).toString(),
            ),
          );
          expect(report.totals).toMatchObject({ received: '0.0000', paid, adjustment });
          movementReports.push({ day, view, totals: report.totals });
        }
      }
      const persistedResponse = await maker.context.request.post(
        'http://127.0.0.1:' + String(fixturePort) + '/ticket-witness/' + saleId,
        { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
      );
      expect(persistedResponse.status()).toBe(200);
      const witness: unknown = await persistedResponse.json();
      expect(witness).toMatchObject({
        cutoffs: [
          ...(
            [
              ['400.0000', '800.0000', '-1000.0000'],
              ['200.0000', '1000.0000', '-1000.0000'],
              ['200.0000', '600.0000', '-600.0000'],
              ['200.0000', '0.0000', '0.0000'],
              ['200.0000', partial ? '100.0000' : '600.0000', partial ? '-100.0000' : '-600.0000'],
              ['200.0000', partial ? '0.0000' : '200.0000', partial ? '0.0000' : '-200.0000'],
            ] as const
          ).map(([cashBalance, bankBalance, ap]) => ({
            ledger: { ...fixedIncome, '1011': cashBalance, '1111': bankBalance, '2111': ap },
          })),
        ],
      });
      expect(witness).toMatchObject({
        corrections: [
          {
            number: correctionNumber,
            amount: partial ? '100.0000' : '600.0000',
            originalAmount: '600.0000',
            face: '1000.0000',
            approved: true,
            audited: true,
            outbox: true,
            linked: true,
            lines: [
              { code: '1111', debit: partial ? '100.0000' : '600.0000', credit: '0.0000' },
              { code: '2111', debit: '0.0000', credit: partial ? '100.0000' : '600.0000' },
            ],
          },
        ],
        book: {
          '1011': '200.0000',
          '1111': partial ? '0.0000' : '200.0000',
          '1211': '0.0000',
          '2111': partial ? '0.0000' : '-200.0000',
          '4111': '-1200.0000',
          '5111': '1000.0000',
        },
      });
      await writeFile(
        testInfo.outputPath('correction-' + scenario + '.json'),
        JSON.stringify(
          {
            scenario,
            correction: correctionUrl.split('/').at(-1),
            replacement: replacementUrl.split('/').at(-1),
            stages,
            movementReports,
            witness,
          },
          null,
          2,
        ),
      );
    }
  }
  await maker.context.close();
  await checker.context.close();
});

test('shows restricted ledger disclosure separately from a verified control difference', async ({
  browser,
}, testInfo) => {
  test.skip(process.env.ERP_TEST_DISCLOSURE !== '1', 'Dedicated local reader grants');
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker'),
    reader = await actor(browser, 'reader');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const extra = await value<AccountDto>(
      await checker.api('accounting/accounts', 'POST', {
        code: 'AR07',
        name: 'Synthetic corporate control',
        classification: 'asset',
        normalBalance: 'debit',
        reportingSubcategory: 'current_asset',
        accountSubtype: 'corporate_receivables',
        isPostingAccount: true,
      }),
    );
    await opening(maker, checker, extra.id);
    const url = '/ticket-dashboard?from=' + jan('01') + '&to=' + jan('05') + '&asOf=' + jan('05');
    await checker.page.goto(checker.base + url);
    await expect(
      checker.page.getByText('Control reconciliation difference', { exact: true }),
    ).toBeVisible();
    const privileged = await reports(checker, jan('05'));
    expect(privileged.debtCoverage.receivable.difference).toBe('8000.0000');
    await reader.page.goto(reader.base + url);
    await expect(
      reader.page.getByText('Ledger reconciliation restricted', { exact: true }),
    ).toBeVisible();
    await expect(
      reader.page.getByText('Control reconciliation difference', { exact: true }),
    ).toHaveCount(0);
    const limited = await reports(reader, jan('05'));
    expect(limited.debtAccounts).toBeNull();
    await writeFile(
      testInfo.outputPath('disclosure.json'),
      JSON.stringify({
        account: extra.id,
        privileged: privileged.debtCoverage,
        limited: limited.debtCoverage,
        rows: limited.debtAccounts,
      }),
    );
  } finally {
    await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
  }
});
test('refreshes a stale full correction draft before independent reapproval', async ({
  browser,
}) => {
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { customer, supplier, bank } = await lookups(maker);
    const sold = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('02'), '0000000950002', '150', '100'),
    );
    const items = await value<SupplierPayableItem[]>(
      await maker.api(trade + '/supplier-items/' + supplier.id),
    );
    const item = items.find((v) => v.documentId === sold.id);
    if (!item) throw Error('Missing synthetic supplier item');
    const paid = await postTicket(maker, checker, {
      kind: 'supplier_payment',
      currency: 'MYR',
      supplierId: supplier.id,
      businessDate: jan('04'),
      accountingDate: jan('04'),
      backdateReason,
      payments: [
        {
          method: 'bank',
          accountId: bank.id,
          currency: 'MYR',
          amount: '60',
          valueDate: jan('04'),
          reference: 'SYNTHETIC-PAY',
        },
      ],
      allocations: [{ itemId: item.id, amount: '60' }],
    });
    const doc = await value<TicketDetail>(await maker.api(trade + '/documents/' + paid.id));
    const allocation = doc.correctable?.[0];
    if (!allocation) throw Error('Missing synthetic allocation');
    const proposal: SupplierCorrectionDraft = {
      kind: 'supplier_correction',
      originalPaymentId: paid.id,
      accountingDate: jan('06'),
      backdateReason,
      mode: 'full_remaining',
      reason: 'Refresh synthetic correction evidence',
      evidenceReference: 'SYNTHETIC-DRAFT',
      allocations: [{ allocationId: allocation.id, amount: '60' }],
    };
    const draft = await draftTicket(maker, proposal);
    await maker.page.goto(maker.base + '/payment-vouchers/supplier/' + draft.id);
    await maker.page.getByRole('button', { name: 'Edit draft' }).click();
    const amount = maker.page.getByLabel(/^Correction for /);
    await expect(amount).toHaveValue(/^60(?:\.0+)?$/);
    await postTicket(maker, checker, {
      ...proposal,
      mode: 'partial',
      accountingDate: jan('05'),
      allocations: [{ allocationId: allocation.id, amount: '25' }],
    });
    await maker.page.getByRole('button', { name: 'Refresh remaining amounts' }).click();
    await expect(amount).toHaveValue('35.0000');
    await expect(maker.page.getByLabel('Correction reason')).toHaveValue(proposal.reason);
    await expect(maker.page.getByLabel('Correction date')).toHaveValue(jan('06'));
    await expect(maker.page.getByLabel('Evidence reference')).toHaveValue(
      proposal.evidenceReference,
    );
    const before = await value<TicketDetail>(await maker.api(trade + '/documents/' + draft.id));
    expect(before.document).toMatchObject({ status: 'draft', version: 1, journalId: null });
    await maker.page.getByRole('button', { name: 'Save correction draft' }).click();
    await expect(maker.page.getByRole('button', { name: 'Edit draft' })).toBeVisible();
    const revised = await value<TicketDetail>(await maker.api(trade + '/documents/' + draft.id));
    expect(revised.document).toMatchObject({ status: 'draft', version: 2, journalId: null });
    expect(revised.draft).toMatchObject({
      allocations: [{ allocationId: allocation.id, amount: '35.0000' }],
    });
    if (!paid.journalId) throw Error('Missing posted payment journal');
    await maker.page.goto(maker.base + '/posted/' + paid.journalId);
    await expect(maker.page.getByRole('link', { name: 'Open source document' })).toHaveAttribute(
      'href',
      maker.base + '/payment-vouchers/supplier/' + paid.id,
    );
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('exports the complete ranked receivables across API pages', async ({ browser }, testInfo) => {
  test.skip(process.env.ERP_TEST_RANK_EXPORT !== '1', 'Dedicated populated export fixture');
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { supplier } = await lookups(maker);
    const ids = new Set<string>();
    for (let start = 0; start < 51; start += 3) {
      await Promise.all(
        Array.from({ length: Math.min(3, 51 - start) }, async (_, i) => {
          const n = start + i;
          const party = await value<Outcome>(
            await maker.api(trade + '/parties', 'POST', {
              operationId: randomUUID(),
              kind: 'direct',
              code: 'EXP' + String(n),
              name: 'Synthetic export debtor ' + String(n),
              termsDays: 5,
              creditLimit: null,
            }),
          );
          ids.add(party.id);
          await postTicket(
            maker,
            checker,
            sale(
              party.id,
              supplier.id,
              jan('03'),
              '8000000' + String(n).padStart(6, '0'),
              '10',
              '7',
            ),
          );
        }),
      );
    }
    const page = maker.page;
    const dates = '?from=' + jan('01') + '&to=' + jan('05') + '&asOf=' + jan('05');
    await page.goto(maker.base + '/ticket-dashboard/receivables' + dates);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export full report' }).click();
    const file = await (await download).path();
    if (!file) throw Error('Missing ranked export');
    const report = JSON.parse(await readFile(file, 'utf8')) as TicketStatement;
    expect(report.items.length).toBe(51);
    expect(new Set(report.items.map((p) => p.id))).toEqual(ids);
    expect(report.items.map((p) => p.id)).toEqual([...ids].sort());
    const sum = report.items
      .reduce((v, p) => addFinancialDecimals(v, p.balance), parseFinancialDecimal('0'))
      .toFixed(4);
    expect(sum).toBe('510.0000');
    expect(report.sideCoverage.book).toBe(sum);
    expect(report.sideCoverage.ticket).toBe(sum);
    expect(report.nextCursor).toBeNull();
    await writeFile(
      testInfo.outputPath('rank-export.json'),
      JSON.stringify({ expectedIds: [...ids].sort(), total: sum, report }, null, 2),
    );
    if (process.env.ERP_TEST_FULL_STATEMENT === '1') {
      const customerId = [...ids][0];
      if (!customerId) throw Error('Missing synthetic debtor');
      const before = await postTicket(
        maker,
        checker,
        sale(customerId, supplier.id, jan('02'), '8000000999991', '20', '14'),
      );
      await postTicket(
        maker,
        checker,
        sale(customerId, supplier.id, jan('06'), '8000000999992', '30', '21'),
      );
      const raw = await ticketWitness(maker, before.id);
      const rows = raw.items.filter(
        (i) => i.party === supplier.id && i.date === jan('03') && i.kind === 'payable',
      );
      expect(rows).toHaveLength(51);
      expect(rows.every((i) => i.amount === '7.0000')).toBe(true);
      const url =
        maker.base +
        '/ticket-dashboard/' +
        supplier.id +
        '?from=' +
        jan('03') +
        '&to=' +
        jan('05') +
        '&asOf=' +
        jan('06');
      await page.goto(url);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
      await page.evaluate(() => {
        window.print = () => {
          document.documentElement.dataset.printRequested = '1';
        };
      });
      await page.getByRole('button', { name: 'Print full statement' }).click();
      const copy = page.locator('.full-ticket-print');
      await expect(copy.locator('tr[data-entry-id]')).toHaveCount(51);
      const printed = await copy.locator('tr[data-entry-id]').evaluateAll((nodes) =>
        nodes.map((node) => ({
          id: node.getAttribute('data-entry-id'),
          number: node.children[1]?.textContent,
        })),
      );
      expect(printed.map((i) => i.id).sort()).toEqual(rows.map((i) => i.id).sort());
      expect(printed.map((i) => i.number).sort()).toEqual(rows.map((i) => i.number).sort());
      await expect(copy.locator('dd')).toHaveText([
        '14.0000',
        /^0(?:\.0+)?$/,
        '357.0000',
        '371.0000',
        '392.0000',
      ]);
      await writeFile(
        testInfo.outputPath('print-source.json'),
        JSON.stringify({
          company: maker.company,
          party: supplier.id,
          rows,
          opening: '14.0000',
          debit: '0.0000',
          credit: '357.0000',
          closing: '371.0000',
          asOf: '392.0000',
          title: await copy.innerText(),
        }),
      );
      await page.pdf({
        path: testInfo.outputPath('full-statement.pdf'),
        printBackground: true,
        preferCSSPageSize: true,
      });
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      async function holdContinuation() {
        let release!: () => void, started!: () => void;
        const gate = new Promise<void>((done) => {
          release = done;
        });
        const inFlight = new Promise<void>((done) => {
          started = done;
        });
        await page.route('**/api/erp/**/statements/**', async (route) => {
          if (new URL(route.request().url()).searchParams.has('cursor')) {
            started();
            await gate;
          }
          await route.continue().catch(() => undefined);
        });
        return { release, inFlight };
      }
      const changing = await holdContinuation();
      await page.evaluate(() => {
        delete document.documentElement.dataset.printRequested;
      });
      const rejected = page.waitForResponse(
        (r) =>
          r.url().includes('/statements/') &&
          r.status() >= 400 &&
          new URL(r.url()).searchParams.has('cursor'),
      );
      await page.getByRole('button', { name: 'Print full statement' }).click();
      await changing.inFlight;
      try {
        await postTicket(
          maker,
          checker,
          sale(customerId, supplier.id, jan('07'), '8000000999993', '10', '7'),
        );
      } finally {
        changing.release();
      }
      const stale = await rejected;
      const staleProblem = (await stale.json()) as { code: string; correlationId?: string };
      expect(stale.status()).toBe(409);
      expect(staleProblem.code).toBe('TICKET_REPORT_STALE');
      await expect(copy).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.dataset.printRequested),
      ).toBeUndefined();
      await writeFile(
        testInfo.outputPath('changed-version.json'),
        JSON.stringify({
          status: stale.status(),
          code: staleProblem.code,
          correlationId: staleProblem.correlationId,
          printRequested: false,
        }),
      );
      await page.unrouteAll({ behavior: 'wait' });
      await page.goto(url);
      const { release, inFlight } = await holdContinuation();
      const downloads: string[] = [];
      page.on('download', (d) => downloads.push(d.suggestedFilename()));
      try {
        await page.getByRole('button', { name: 'Export full report' }).click();
        await inFlight;
        const switcher = page.getByRole('combobox', { name: 'Legal company' });
        const other = await switcher
          .locator('option')
          .evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).value).filter(Boolean));
        const destination = other.find((v) => v !== maker.base);
        if (!destination) throw Error('Missing second synthetic company');
        await switcher.selectOption(destination);
        await page.waitForURL((url) => url.pathname.startsWith(destination));
      } finally {
        release();
      }
      await expect(copy).toHaveCount(0);
      await page.unrouteAll({ behavior: 'wait' });
      expect(downloads).toEqual([]);
      await writeFile(
        testInfo.outputPath('scope-switch.json'),
        JSON.stringify({
          secondPageHeld: true,
          before: maker.base,
          after: new URL(page.url()).pathname,
          downloads,
          printCopies: await copy.count(),
        }),
      );
    }
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('exports trade debt across pages and clears a statement after a denied refresh', async ({
  browser,
}, testInfo) => {
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { customer, supplier } = await lookups(maker);
    await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('03'), '0000000961001', '150', '100'),
    );
    const expected = new Set<string>();
    for (const code of ['1211', '1212', '2111']) {
      const results = await value<{ items: AccountDto[] }>(
        await maker.api('accounting/accounts?search=' + code),
      );
      const row = results.items.find((a) => a.code === code);
      if (!row) throw Error('Control missing');
      expected.add(row.id);
    }
    for (let i = 0; i < 11; i++) {
      const account = await value<AccountDto>(
        await checker.api('accounting/accounts', 'POST', {
          code: 'DR' + String(i),
          name: 'Synthetic corporate debtor ' + String(i),
          classification: 'asset',
          reportingSubcategory: 'current_asset',
          normalBalance: 'debit',
          accountSubtype: 'corporate_receivables',
          isPostingAccount: true,
        }),
      );
      expected.add(account.id);
    }
    const dates = '?from=' + jan('01') + '&to=' + jan('05') + '&asOf=' + jan('05');
    const page = maker.page;
    await page.goto(maker.base + '/ticket-dashboard' + dates);
    await expect(page.getByTestId('ticket-ar')).toHaveText('150.00');
    await page.getByRole('button', { name: 'Next accounts' }).click();
    await expect(page.getByText('Page 2 of 2', { exact: true })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export full report' }).click();
    const file = await (await download).path();
    if (!file) throw Error('No debt export');
    const exported = JSON.parse(await readFile(file, 'utf8')) as {
      accounts: NonNullable<TicketDashboard['debtAccounts']>;
      coverage: TicketDashboard['debtCoverage'];
      version: string;
      companyId: string;
      currency: string;
    };
    expect(exported.accounts.length).toBe(expected.size);
    expect(new Set(exported.accounts.map((a) => a.id))).toEqual(expected);
    for (const side of ['receivable', 'payable'] as const) {
      const rows = exported.accounts.filter((a) => a.side === side);
      const sum = (key: 'closing' | 'ticket' | 'difference') =>
        rows
          .reduce((n, a) => {
            const amount = a[key];
            if (amount === null) throw Error('Missing classified balance');
            return addFinancialDecimals(n, amount);
          }, parseFinancialDecimal('0'))
          .toFixed(4);
      expect(sum('closing')).toBe(exported.coverage[side].book);
      expect(sum('ticket')).toBe(exported.coverage[side].ticket);
      expect(sum('difference')).toBe('0.0000');
    }
    await writeFile(testInfo.outputPath('debt-export.json'), JSON.stringify(exported, null, 2));
    await page.getByRole('button', { name: 'Previous accounts' }).click();
    await page
      .getByLabel('Trade debt accounts')
      .screenshot({ path: testInfo.outputPath('debt-accounts.png') });
    await page.goto(maker.base + '/ticket-dashboard/' + customer.id + dates);
    const entries = page.getByLabel('Statement entries');
    await expect(entries).toBeVisible();
    await page.route('**/api/erp/**/statements/**', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Forbidden', status: 403, code: 'INSUFFICIENT_PERMISSIONS' }),
      }),
    );
    await page.getByRole('button', { name: 'Apply dates' }).click();
    await expect(entries).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export full report' })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Print full statement', exact: true }),
    ).toHaveCount(0);
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('reconciles mapped and unmapped bank balances to Cash Book and posted GL', async ({
  browser,
}, testInfo) => {
  const maker = await actor(browser, 'preparer');
  const checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { bank } = await lookups(maker);
    const extra = await value<AccountDto>(
      await checker.api('accounting/accounts', 'POST', {
        code: '1188',
        name: 'Synthetic unmapped bank',
        classification: 'asset',
        normalBalance: 'debit',
        reportingSubcategory: 'current_asset',
        accountSubtype: 'bank_account',
        isPostingAccount: true,
      }),
    );
    await opening(maker, checker, bank.id);
    await opening(maker, checker, extra.id);
    const asOf = jan('03');
    const report = await reports(maker, asOf);
    expect(report.cashBankBalance).toBe('16000.0000');
    const balances = report.cashAccounts.filter((a) => a.id === bank.id || a.id === extra.id);
    expect(balances.map((a) => [a.id, a.opening, a.debit, a.credit, a.balance, a.mapped])).toEqual([
      [bank.id, '0.0000', '8000.0000', '0.0000', '8000.0000', true],
      [extra.id, '0.0000', '8000.0000', '0.0000', '8000.0000', false],
    ]);
    const ledgers = [];
    for (const { id } of balances) {
      const account = await value<AccountLedgerReport>(
        await checker.api(
          'accounting/ledger/account?' +
            new URLSearchParams({ accountId: id, from: jan('01'), to: asOf }).toString(),
        ),
      );
      expect(account.totals).toMatchObject({
        opening: '0.0000',
        periodDebit: '8000.0000',
        periodCredit: '0.0000',
        closing: '8000.0000',
      });
      ledgers.push({ code: account.account.code, ...account.totals });
    }
    const book = async () =>
      value<LedgerManagementReport>(
        await checker.api(
          'accounting/ledger/management?' +
            new URLSearchParams({ view: 'cash-book', from: jan('01'), to: jan('03') }).toString(),
        ),
      );
    const expected = expect.arrayContaining([
      expect.objectContaining({ accountId: bank.id, closing: '8000.0000' }),
      expect.objectContaining({ accountId: extra.id, closing: '8000.0000' }),
    ]);
    const cashBook = await book();
    expect(cashBook.groups).toEqual(expected);
    expect(cashBook.cashClosing).toBe('16000.0000');
    const expectedCashIds = new Set(report.cashAccounts.map((a) => a.id));
    for (let i = 0; i < 10; i++)
      expectedCashIds.add(
        (
          await value<AccountDto>(
            await checker.api('accounting/accounts', 'POST', {
              code: 'ZCB' + String(i),
              name: 'Synthetic reserve ' + String(i),
              classification: 'asset',
              normalBalance: 'debit',
              reportingSubcategory: 'current_asset',
              accountSubtype: 'petty_cash',
              isPostingAccount: true,
            }),
          )
        ).id,
      );
    await maker.page.goto(
      maker.base +
        '/ticket-dashboard?' +
        new URLSearchParams({ from: jan('01'), to: asOf, asOf }).toString(),
    );
    await expect(maker.page.getByTestId('ticket-cash')).toHaveText('16,000.00');
    await maker.page.getByRole('button', { name: 'View account breakdown' }).click();
    const ledgerLink = maker.page.getByRole('link', { name: /1188 · Synthetic unmapped bank/ });
    await expect(ledgerLink).toHaveAttribute('href', new RegExp('accountId=' + extra.id));
    await maker.page.screenshot({
      path: testInfo.outputPath('cash-breakdown.png'),
      fullPage: true,
    });
    await maker.page.getByRole('button', { name: 'Next accounts' }).click();
    await expect(maker.page.getByText(/Page 2 of 2/)).toBeVisible();
    const download = maker.page.waitForEvent('download');
    await maker.page.getByRole('button', { name: 'Export all accounts' }).click();
    const file = await (await download).path();
    if (!file) throw Error('Export is missing');
    const exported = JSON.parse(await readFile(file, 'utf8')) as {
      accounts: TicketDashboard['cashAccounts'];
      closing: string;
      version: string;
    };
    expect(exported.accounts).toHaveLength(13);
    expect(new Set(exported.accounts.map((a) => a.id))).toEqual(expectedCashIds);
    expect(
      exported.accounts
        .reduce((sum, a) => addFinancialDecimals(sum, a.balance), parseFinancialDecimal('0'))
        .toFixed(4),
    ).toBe(exported.closing);
    expect(exported.closing).toBe('16000.0000');
    expect(exported.version).not.toBe(report.version);
    const switcher = maker.page.getByRole('combobox', { name: 'Legal company' });
    const alternate = await switcher
      .locator('option')
      .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
    const otherCompany = alternate.find((path) => path !== maker.base);
    if (!otherCompany) throw Error('Missing second synthetic company');
    await switcher.selectOption(otherCompany);
    await expect(switcher.locator('option:checked')).toContainText('SGD');
    await expect(maker.page.getByTestId('ticket-cash')).toHaveText('0.0000');
    await expect(maker.page.getByText('Synthetic unmapped bank')).toHaveCount(0);
    await writeFile(
      testInfo.outputPath('cash-coverage.json'),
      JSON.stringify(
        {
          asOf,
          expected: '16000.0000',
          dashboard: report.cashBankBalance,
          cashBook: cashBook.cashClosing,
          ledgers,
          balances,
          exported,
        },
        null,
        2,
      ),
    );
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('Master Entry saves scoped catalog data, customer profiles, account, fiscal year and asset drafts', async ({
  browser,
}, testInfo) => {
  test.setTimeout(150_000);
  const maker = await actor(browser, 'preparer');
  const controller = await actor(browser, 'checker');
  const reader = await actor(browser, 'reader');
  const page = maker.page;
  page.setDefaultTimeout(12000);
  controller.page.setDefaultTimeout(12000);
  async function openEntry(actor: Actor, entry: string, apiPath: string) {
    const loaded = actor.page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname.endsWith('/api/erp/' + apiPath),
    );
    await actor.page.goto(actor.base + '/master-entry/' + entry);
    await loaded;
  }
  const actorSuffix = randomUUID().slice(0, 8).toUpperCase();
  const generated = (prefix: string) => prefix + '-' + actorSuffix;
  const createCatalog = async (
    kind: 'carrier' | 'hotel' | 'sector' | 'source' | 'route',
    name: string,
    details?: () => Promise<void>,
  ) => {
    await openEntry(maker, kind, trade + '/masters');
    await page.getByRole('button', { name: 'Add ' + kind }).click();
    const title = kind.charAt(0).toUpperCase() + kind.slice(1);
    if (kind === 'carrier') await page.getByLabel('Airline code', { exact: true }).fill('YA');
    else await expect(page.getByLabel(title + ' code', { exact: true })).not.toBeEditable();
    await page.getByLabel(title + ' name', { exact: true }).fill(name);
    await details?.();
    await page.getByRole('button', { name: 'Save ' + kind, exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
    const [record] = await value<TicketMasterEntry[]>(
      await maker.api(trade + '/masters?kind=' + kind + '&search=' + encodeURIComponent(name)),
    );
    if (!record) throw new Error('Saved catalog record was missing from active choices');
    return record;
  };
  const carrier = await createCatalog('carrier', 'Synthetic Local Air', async () => {
    await page.getByLabel('Carrier full name').fill('Synthetic Local Airlines');
  });
  const sector = await createCatalog('sector', 'Synthetic Sector', async () => {
    await page.getByLabel('Reference tax rate (%)').fill('0.75');
    await page.getByRole('combobox', { name: 'Flight type', exact: true }).selectOption('domestic');
  });
  expect(sector.details).toEqual({ taxPercent: '0.75', flightType: 'domestic' });
  const hotel = await createCatalog('hotel', 'Synthetic Business Hotel', async () => {
    await page.getByLabel('Email', { exact: true }).fill('hotel@example.invalid');
    await page.getByLabel('Contact address').fill('Synthetic address');
  });
  await page.getByRole('button', { name: 'Edit ' + hotel.code }).click();
  await expect(page.getByLabel('Contact address')).toHaveValue('Synthetic address');
  await page.getByLabel('Hotel name', { exact: true }).fill('Renamed Synthetic Hotel');
  await page.getByRole('button', { name: 'Save hotel' }).click();
  await expect(page.getByRole('row').filter({ hasText: hotel.code })).toContainText(
    'Renamed Synthetic Hotel',
  );
  const staleHotel = await maker.api(trade + '/masters', 'PATCH', {
    operationId: randomUUID(),
    id: hotel.id,
    expectedVersion: hotel.version,
    kind: 'hotel',
    code: hotel.code,
    name: 'Stale edit',
    details: hotel.details,
  });
  expect(staleHotel.status()).toBe(409);
  const route = await createCatalog('route', 'Synthetic Domestic Route', async () => {
    await chooseOption(page.getByRole('combobox', { name: 'Sector', exact: true }), sector.id);
    await chooseOption(page.getByRole('combobox', { name: 'Carrier', exact: true }), carrier.id);
    await page.getByLabel('Sell price').fill('120.00');
  });
  expect(route.details).toMatchObject({
    carrierId: carrier.id,
    sectorId: sector.id,
    sellPrice: '120.00',
  });

  const choices = await value<TicketLookups>(await maker.api(trade + '/lookups'));
  const bank = choices.accounts.find((item) => item.method === 'bank');
  if (!bank) throw new Error('Synthetic bank missing');
  const mapped = await controller.api(trade + '/receiving-accounts', 'POST', {
    operationId: randomUUID(),
    accountId: bank.id,
    effectiveFrom: bank.effectiveFrom ?? jan('01'),
    defaultCash: false,
  });
  expect(mapped.status(), await mapped.text()).toBe(201);
  const sourceParty = await sourceSupplier(maker.api);
  const source = await createCatalog('source', 'Synthetic Booking Desk', async () => {
    await chooseSourceSupplier(page, sourceParty);
  });
  expect(source.details).toMatchObject({ supplierId: sourceParty.id });
  expect(source.details).not.toHaveProperty('accountId');
  await expect(page.getByRole('row').filter({ hasText: source.code })).toContainText(
    sourceParty.payable,
  );
  await page.getByRole('button', { name: 'Edit ' + source.code }).click();
  await expect(page.getByLabel('Payable account', { exact: true })).toHaveValue(
    sourceParty.payable,
  );
  await expect(page.getByRole('combobox', { name: 'Supplier', exact: true })).toHaveValue(
    sourceParty.name,
  );
  await page.getByRole('checkbox', { name: 'Active', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page.getByRole('row').filter({ hasText: source.code })).toContainText('Inactive');
  expect(
    await value<TicketMasterEntry[]>(
      await maker.api(trade + '/masters?kind=source&search=' + source.code),
    ),
  ).toEqual([]);

  await openEntry(maker, 'agent', trade + '/lookups');
  await page.getByRole('button', { name: 'Add agent' }).click();
  await expect(page.getByLabel('Code', { exact: true })).not.toBeEditable();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic Master Agent');
  await page.getByLabel('Margin', { exact: true }).fill('4.50');
  await page.getByLabel('Address', { exact: true }).fill('Synthetic agent address');
  await page.getByRole('checkbox', { name: 'Special agent' }).check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Synthetic Master Agent' })).toBeVisible();

  await openEntry(maker, 'customer', trade + '/lookups');
  await page.getByRole('button', { name: 'New customer' }).click();
  await expect(page.getByLabel('Code', { exact: true })).not.toBeEditable();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic Profile Customer');
  await chooseOption(page.getByRole('combobox', { name: 'Sector', exact: true }), sector.id);
  await expect(page.getByLabel('Passport number')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Save passport details' }).check();
  await page.getByLabel('Passport number').fill(generated('TEST-PASSPORT'));
  await page.getByLabel('Passport issue date').fill('2024-01-01');
  await page.getByLabel('Passport expiry date').fill('2034-01-01');
  await expect(page.getByLabel('Visa number')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save changes' }).click();
  const customerRow = page.getByRole('row').filter({ hasText: 'Synthetic Profile Customer' });
  await expect(customerRow).toBeVisible();
  const customer = (
    await value<TicketLookups>(
      await maker.api(trade + '/lookups?search=Synthetic%20Profile%20Customer'),
    )
  ).customers[0];
  if (!customer) throw new Error('Synthetic customer was missing');
  const profilePath = trade + '/parties/' + customer.id + '/profile';
  expect((await reader.api(profilePath)).status()).toBe(403);
  expect(JSON.stringify(customer)).not.toContain('TEST-PASSPORT');
  await customerRow.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('checkbox', { name: 'Show and update passport details' }).check();
  await expect(page.getByLabel('Passport number')).toHaveValue(generated('TEST-PASSPORT'));
  await page.getByRole('checkbox', { name: 'Show and update passport details' }).uncheck();
  await page.getByLabel('Note', { exact: true }).fill('Synthetic customer follow-up');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Synthetic Profile Customer' })).toBeHidden();
  expect((await maker.api(profilePath)).status()).toBe(403);
  const masterProfilePath = trade + '/masters/routine/parties/' + customer.id + '/profile';
  expect(await value<PartyProfileRecord>(await maker.api(masterProfilePath))).toMatchObject({
    version: 2,
    profile: {
      passport: { number: generated('TEST-PASSPORT') },
      note: 'Synthetic customer follow-up',
    },
  });
  expect(
    (await maker.api(profilePath, 'GET', undefined, '01937000-0000-7000-8001-000000000002')).ok(),
  ).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('customer-register.png'), fullPage: true });

  const finance = controller.page;
  await openEntry(controller, 'account', 'accounting/accounts');
  await finance.getByRole('button', { name: 'New account' }).click();
  await expect(finance.getByLabel('Account code', { exact: true })).not.toBeEditable();
  await finance.getByLabel('Account name', { exact: true }).fill('Synthetic Equipment');
  await finance
    .getByRole('combobox', { name: 'Financial Statement Category', exact: true })
    .selectOption('non_current_asset');
  await finance.getByRole('button', { name: 'Save account' }).click();
  await finance.getByLabel('Search by account code or name').fill('Synthetic Equipment');
  const accountRow = finance.getByRole('row').filter({ hasText: 'Synthetic Equipment' });
  const accountCode = (await accountRow.getByRole('cell').first().innerText()).trim();
  expect(accountCode).toMatch(/^1\d{7}$/);
  await finance.getByLabel('Search by account code or name').fill(accountCode);
  await accountRow.getByRole('button', { name: 'Edit ' + accountCode }).click();
  await finance.getByLabel('Account name', { exact: true }).fill('Synthetic Office Equipment');
  await finance.getByLabel('Reason for change').fill('Synthetic governance verification');
  await finance.getByRole('button', { name: 'Save account' }).click();
  await expect(finance.getByRole('row').filter({ hasText: accountCode })).toContainText(
    'Synthetic Office Equipment',
  );
  const account = (
    await value<OffsetPaginatedResult<AccountDto>>(
      await maker.api('accounting/accounts?search=' + accountCode),
    )
  ).items[0];
  if (!account) throw new Error('Synthetic asset account was missing');

  await openEntry(controller, 'fiscal-year', 'accounting/financial-years');
  await finance.getByRole('button', { name: 'New fiscal year' }).click();
  const future = String(Number(year) + 3);
  const yearCode = future;
  await expect(finance.getByLabel('Fiscal year code')).not.toBeEditable();
  await finance.getByLabel('Fiscal year name').fill('Synthetic Future Financial Year');
  await finance.getByLabel('From month').fill(future + '-01');
  await finance.getByLabel('To month').fill(future + '-12');
  await finance.getByRole('button', { name: 'Save fiscal year' }).click();
  const yearRow = finance.getByRole('row').filter({ hasText: yearCode });
  await expect(yearRow).toContainText('31 Dec ' + future);
  await expect(yearRow).toContainText('draft');
  await yearRow.getByRole('button', { name: 'View periods' }).click();
  await controller.stepUp();
  await finance.getByRole('button', { name: 'Generate draft periods' }).click();
  await expect(finance.locator('[aria-label="Accounting periods"]').getByRole('row')).toHaveCount(
    13,
  );

  await openEntry(maker, 'asset', 'assets/register');
  const assetForm = page
    .locator('section.panel')
    .filter({ has: page.getByRole('heading', { name: 'Asset details', exact: true }) });
  await assetForm.getByRole('button', { name: 'New', exact: true }).click();
  await assetForm
    .getByRole('textbox', { name: 'Asset name', exact: true })
    .fill('Synthetic Workstation');
  await assetForm.getByRole('textbox', { name: 'Purchase date', exact: true }).fill(jan('01'));
  await assetForm.getByRole('textbox', { name: 'Purchase cost', exact: true }).fill('99.25');
  await assetForm.getByRole('textbox', { name: 'Depreciation rate', exact: true }).fill('10.125');
  await chooseOption(
    page.getByRole('combobox', { name: 'Debit account', exact: true }),
    account.id,
    account.code,
  );
  await chooseOption(page.getByRole('combobox', { name: 'Credit account', exact: true }), bank.id);
  await assetForm.getByRole('button', { name: 'Save', exact: true }).click();
  const assetRow = page.getByRole('row').filter({ hasText: 'Synthetic Workstation' });
  await expect(assetRow).toContainText('99.25');
  await assetRow.getByRole('button', { name: 'Edit' }).click();
  await assetForm.getByRole('combobox', { name: 'Status', exact: true }).selectOption('archived');
  await assetForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(assetRow).toContainText(/archived/i);

  await maker.context.close();
  await controller.context.close();
  await reader.context.close();
});

test('User Accessibility manages scoped event labels, invitations and company roles', async ({
  browser,
}) => {
  test.setTimeout(135_000);
  const admin = await actor(browser, 'administrator');
  const maker = await actor(browser, 'preparer');
  const reader = await actor(browser, 'reader');
  const page = admin.page;
  const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
  await nav.getByText('User Accessibility', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Users', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Permissions', exact: true })).toBeVisible();
  const key = randomUUID().slice(0, 8);
  const eventName = 'Company receipt check ' + key;
  const labelBody = { name: eventName, workflow: 'receipt' };
  expect((await admin.api('workspace-events', 'POST', labelBody)).status()).toBe(403);
  expect((await maker.api('workspace-events')).status()).toBe(403);
  const makerNav = maker.page.getByRole('navigation', { name: 'Accounting navigation' });
  const group = makerNav.getByText('User Accessibility', { exact: true });
  if (await group.isVisible()) await group.click();
  for (const name of ['Users', 'Permissions', 'Events']) {
    await expect(makerNav.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  await maker.page.goto(maker.base + '/user-access/events');
  await expect(maker.page.getByText('Access restricted', { exact: true })).toBeVisible();
  await expect(maker.page.getByText(/requires user-management permissions/)).toBeVisible();
  await admin.stepUp();

  await page.goto(admin.base + '/user-access/events');
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'Receipt', exact: true }) })
    .getByRole('button', { name: /^Edit / })
    .click();
  await page.getByRole('textbox', { name: 'Event name' }).fill(eventName);
  await page.getByRole('button', { name: 'Save event' }).click();
  await expect(page.getByText('Event saved.', { exact: true })).toBeVisible();
  const events = await value<OffsetPaginatedResult<WorkspaceEvent>>(
    await admin.api('workspace-events?linked=true'),
  );
  const event = events.items.find((item) => item.name === eventName);
  if (!event) throw new Error('Saved receipt event label was missing.');
  const second = '01937000-0000-7000-8001-000000000002';
  const isolated = await value<OffsetPaginatedResult<WorkspaceEvent>>(
    await admin.api('workspace-events?linked=true', 'GET', undefined, second),
  );
  expect(isolated.items.some((item) => item.id === event.id)).toBe(false);
  expect(
    (
      await admin.api(
        'workspace-events/' + event.id,
        'PATCH',
        {
          ...labelBody,
          version: event.version,
          name: 'Cross-company edit',
        },
        second,
      )
    ).status(),
  ).toBe(404);
  const renamed = eventName + ' updated';
  await page.getByRole('button', { name: 'Edit ' + eventName }).click();
  await page.getByRole('textbox', { name: 'Event name' }).fill(renamed);
  const [updated] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname.endsWith('/workspace-events/' + event.id) &&
        response.ok(),
    ),
    page.getByRole('button', { name: 'Save event' }).click(),
  ]);
  const auditReference = updated.headers()['x-correlation-id'];
  if (!auditReference) throw new Error('Missing workspace event audit reference.');
  await expect(page.getByRole('row').filter({ hasText: renamed })).toBeVisible();
  expect(
    (
      await admin.api('workspace-events/' + event.id, 'PATCH', {
        ...labelBody,
        version: event.version,
      })
    ).status(),
  ).toBe(409);
  await page.getByRole('button', { name: 'New event', exact: true }).click();
  await page.getByRole('textbox', { name: 'Event name' }).fill('Unlinked workflow ' + key);
  await page.getByRole('button', { name: 'Save event' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Unlinked workflow ' + key })).toBeVisible();
  await page.getByRole('button', { name: 'Security activity' }).click();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: 'workspace_event.updated' })
      .filter({ hasText: auditReference }),
  ).toBeVisible();

  await page.goto(admin.base + '/user-access/register');
  const address = 'user-access-' + key + '@workspace.example.invalid';
  await page.getByRole('textbox', { name: 'Account email' }).fill(address);
  await page
    .getByRole('combobox', { name: 'Company role' })
    .selectOption({ label: 'Company Administrator' });
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const invitation = page.getByRole('row').filter({ hasText: address });
  await expect(invitation).toContainText('Captured locally');
  await invitation.getByRole('button', { name: 'Cancel invitation' }).click();
  await invitation.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(invitation).toContainText('cancelled');

  const available = await value<OffsetPaginatedResult<UserSummaryDto>>(await admin.api('users'));
  const target = available.items.find(
    (item) => item.primaryEmail === 'executor@workspace.example.invalid',
  );
  const self = available.items.find(
    (item) => item.primaryEmail === 'administrator@workspace.example.invalid',
  );
  if (!target || !self) throw new Error('Missing synthetic company access user.');
  const catalog = await value<{ items: RoleDto[] }>(await admin.api('roles'));
  const companyAdmin = catalog.items.find((role) => role.code === 'company_admin');
  if (!companyAdmin) throw new Error('Expected company administrator role in registry.');
  expect(
    (
      await admin.api('role-assignments', 'POST', {
        userId: self.id,
        roleId: companyAdmin.id,
        companyId: admin.company,
        scopeLevel: 'company',
      })
    ).status(),
  ).toBe(403);
  expect(
    (await admin.api('users/' + target.id + '/company-access', 'GET', undefined, second)).status(),
  ).toBe(404);

  await page.goto(admin.base + '/user-access/accessibility');
  await page.getByRole('combobox', { name: 'User', exact: true }).selectOption(target.id);
  await page.getByText('Assign another company role', { exact: true }).click();
  await page.getByText('Role permissions before section limits', { exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: renamed })).toBeVisible();
  const register = page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Register', exact: true }) });
  await expect(register.getByRole('cell').first()).toHaveText('Restricted');
  await page.getByRole('checkbox', { name: 'Company Administrator', exact: true }).check();
  await expect(register.getByRole('cell').first()).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(register.getByRole('cell').first()).toHaveText('Restricted');
  await page.getByRole('checkbox', { name: 'Company Administrator', exact: true }).check();
  await page.getByRole('button', { name: 'Assign role', exact: true }).click();
  await expect(page.getByText('Company role assigned.', { exact: true })).toBeVisible();
  await expect(register.getByRole('cell').first()).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Revoke Company Administrator' }).click();
  await page
    .getByRole('textbox', { name: /Reason for revoking/ })
    .fill('End of scoped browser test');
  await page.getByRole('button', { name: 'Confirm revocation' }).click();
  await expect(page.getByText('Company role revoked.', { exact: true })).toBeVisible();
  await expect(register.getByRole('cell').first()).toHaveText('Restricted');

  await reader.stepUp();
  await reader.page.goto(reader.base + '/user-access/events');
  await expect(reader.page.getByRole('heading', { name: 'Events', exact: true })).toBeVisible();
  await expect(reader.page.getByRole('button', { name: 'New event' })).toHaveCount(0);
  expect(
    (
      await reader.api('workspace-events', 'POST', { name: 'Auditor write', workflow: null })
    ).status(),
  ).toBe(403);
  await admin.context.close();
  await maker.context.close();
  await reader.context.close();
});

test('tenant administrator saves workflow checkboxes and company administrator assigns the role', async ({
  browser,
}) => {
  test.setTimeout(135_000);
  const developer = await actor(browser, 'developer');
  const administrator = await actor(browser, 'administrator');
  const recipient = await actor(browser, 'executor');
  const name = 'Event viewer ' + randomUUID().slice(0, 8);
  const screen = '/user-access/accessibility';
  const page = developer.page;
  try {
    await developer.stepUp();
    await page.goto(developer.base + '/user-access/roles');
    await page.getByRole('button', { name: 'New role', exact: true }).click();
    await page.getByLabel('Role name', { exact: true }).fill(name);
    await expect(page.getByLabel('Role code', { exact: true })).not.toBeEditable();
    await page.getByRole('checkbox', { name: 'Account View', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Events View', exact: true }).check();
    await page.getByRole('button', { name: 'Save role', exact: true }).click();
    await expect(
      page.getByText('Role saved. Assign it under User Accessibility → Permissions.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Edit role', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Account View', exact: true })).toBeChecked();
    await page.getByRole('checkbox', { name: 'Account View', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save role', exact: true }).click();
    await expect(
      page.getByText('Role saved. Assign it under User Accessibility → Permissions.'),
    ).toBeVisible();

    await administrator.stepUp();
    const assignPage = administrator.page;
    await assignPage.goto(administrator.base + screen);
    await expect(assignPage.getByRole('button', { name: 'New role', exact: true })).toHaveCount(0);
    await assignPage.getByRole('combobox', { name: 'User', exact: true }).selectOption({
      label: 'Demo executor · executor@workspace.example.invalid',
    });
    await assignPage.getByText('Assign another company role', { exact: true }).click();
    await assignPage.getByRole('checkbox', { name, exact: true }).check();
    await assignPage.getByRole('button', { name: 'Assign role', exact: true }).click();
    await expect(assignPage.getByText('Company role assigned.', { exact: true })).toBeVisible();
    await recipient.page.goto(recipient.base + '/user-access/events');
    await expect(
      recipient.page.getByRole('heading', { name: 'Events', exact: true }),
    ).toBeVisible();
    expect((await recipient.api('workspace-events')).status()).toBe(200);
    expect((await recipient.api('invitations')).status()).toBe(403);
  } finally {
    await developer.context.close();
    await administrator.context.close();
    await recipient.context.close();
  }
});

test('Exception Inbox persists scoped work and verifies settlement against committed allocations', async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  const manager = await actor(browser, 'developer', true);
  const maker = await actor(browser, 'preparer', true);
  await maker.page.close();
  const checker = await actor(browser, 'checker', true);
  await checker.page.close();
  const limited = await actor(browser, 'operator-a', true);
  await limited.page.close();
  try {
    await Promise.all([manager.stepUp(), maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank } = await lookups(maker);
    const saleResult = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('10'), '0010000998810', '1200', '1000'),
    );
    const inbox = 'operations/exceptions';
    const timings: { action: string; milliseconds: number }[] = [];
    async function timed<T>(action: string, run: () => Promise<T>) {
      const start = performance.now();
      const result = await run();
      timings.push({ action, milliseconds: performance.now() - start });
      return result;
    }
    const readPage = (query = 'view=all&pageSize=100') =>
      timed('register ' + query, async () =>
        value<ExceptionPage>(await manager.api(inbox + '?' + query)),
      );
    const readCase = (id: string) =>
      timed('detail request', async () =>
        value<ExceptionDetail>(await manager.api(inbox + '/' + id)),
      );
    const scan = async () =>
      timed('source scan', async () =>
        value<ExceptionScanResult>(await manager.api(inbox + '/scan', 'POST', {})),
      );
    async function completeScan() {
      for (let attempt = 0; attempt < 15; attempt++) {
        if (!(await scan()).more) return;
      }
      throw new Error('The bounded synthetic fixture was not scanned.');
    }
    const update = (actor: Actor, id: string, input: ExceptionAction) =>
      timed('task ' + input.action, () => actor.api(inbox + '/' + id, 'PATCH', input));
    const amountMatches = (row: ExceptionPage['items'][number], target: string) =>
      row.amount !== null && parseFinancialDecimal(row.amount).eq(target);

    const pending = await draftTicket(
      maker,
      sale(customer.id, supplier.id, jan('12'), '0010000998811', '80', '40'),
    );
    await value(
      await maker.api(trade + '/documents/' + pending.id + '/submit', 'POST', {
        operationId: randomUUID(),
        expectedVersion: 1,
      }),
    );
    await completeScan();
    const approvals = await value<ExceptionPage>(await checker.api(inbox + '?category=approvals'));
    expect(approvals.items.some((item) => item.sourceId === pending.id)).toBe(true);

    await Promise.all([scan(), scan()]);
    await completeScan();
    const cases = await readPage();
    const candidates = cases.items.filter((row) => amountMatches(row, '1200'));
    expect(candidates).toHaveLength(1);
    const found = candidates[0];
    if (!found) throw new Error('No overdue customer balance exception was detected.');
    expect(found.sourceCondition).toBe('active');
    expect(found.currency).toBe('MYR');
    expect(found.sourceDueDate).not.toBeNull();
    const reportBefore = await ticketWitness(manager, saleResult.id);
    const repeated = (await readPage()).items.filter((row) => amountMatches(row, '1200'));
    expect(repeated.map((row) => row.id)).toEqual([found.id]);

    const publicList = await value<ExceptionPage>(await limited.api(inbox + '?view=all'));
    expect(publicList.items.some((item) => item.id === found.id)).toBe(false);
    expect([403, 404]).toContain((await limited.api(inbox + '/' + found.id)).status());
    const foreignCompany = '01937000-0000-7000-8001-000000000002';
    const foreignScope = await value<ExceptionPage>(
      await manager.api(inbox + '?view=all', 'GET', undefined, foreignCompany),
    );
    expect(foreignScope.items.some((item) => item.id === found.id)).toBe(false);
    expect(
      (await manager.api(inbox + '/' + found.id, 'GET', undefined, foreignCompany)).status(),
    ).toBe(404);

    const { page, base } = manager;
    const requests: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.includes('/api/erp/operations/exceptions')) requests.push(url.pathname);
    });
    const navigationStart = performance.now();
    await page.goto(base + '/exceptions', { waitUntil: 'domcontentloaded' });
    const heading = page.getByRole('heading', { name: 'Exception Inbox', exact: true });
    await expect(
      heading.or(page.getByText('Opening Exception Inbox…', { exact: true })).first(),
    ).toBeVisible();
    timings.push({
      action: 'browser cold route feedback',
      milliseconds: performance.now() - navigationStart,
    });
    const register = page.getByRole('table', { name: 'Exception register' });
    await expect(register).toBeVisible();
    timings.push({
      action: 'browser navigation to register',
      milliseconds: performance.now() - navigationStart,
    });
    await page.screenshot({
      path: info.outputPath('exception-register.png'),
      animations: 'disabled',
    });
    await expect(page.getByRole('button', { name: 'Scan sources' })).toBeVisible();
    const open = register.getByRole('button', { name: 'Open exception ' + found.reference });
    const source = await value<TicketDetail>(
      await manager.api(trade + '/documents/' + saleResult.id),
    );
    const sourceReference = source.document.documentNumber;
    if (!sourceReference) throw new Error('Expected the posted synthetic receipt number');
    expect(found.sourceReference).toBe(sourceReference);
    await expect(
      register
        .getByRole('row')
        .filter({
          has: page.getByRole('button', { name: 'Open exception ' + found.reference }),
        })
        .getByRole('link', { name: sourceReference }),
    ).toHaveAttribute('href', base + '/ticketing/' + saleResult.id);
    const drawerStart = performance.now();
    await open.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    timings.push({
      action: 'browser detail drawer feedback',
      milliseconds: performance.now() - drawerStart,
    });
    await expect(drawer.getByRole('heading', { name: found.title, exact: true })).toBeVisible();
    timings.push({ action: 'browser open detail', milliseconds: performance.now() - drawerStart });
    await expect(drawer.getByRole('link', { name: 'Open ' + sourceReference })).toHaveAttribute(
      'href',
      base + '/ticketing/' + saleResult.id,
    );
    await expect(drawer.getByText('Original amount', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Committed collections', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Outstanding amount', { exact: true })).toBeVisible();
    await page.screenshot({
      path: info.outputPath('exception-details.png'),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(open).toBeFocused();

    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Accounting' })
      .click();
    await page.waitForURL(origin + base);
    const inboxLink = page.getByRole('link', { name: 'Exception Inbox', exact: true });
    await expect(inboxLink).toBeVisible();
    const warmNavigationStart = performance.now();
    await inboxLink.click();
    await expect(register).toBeVisible();
    timings.push({
      action: 'browser warm navigation to register',
      milliseconds: performance.now() - warmNavigationStart,
    });
    const warmDrawerStart = performance.now();
    await open.click();
    await expect(drawer).toBeVisible();
    timings.push({
      action: 'browser warm detail drawer feedback',
      milliseconds: performance.now() - warmDrawerStart,
    });
    await expect(drawer.getByText('Outstanding amount', { exact: true })).toBeVisible();
    timings.push({
      action: 'browser warm detail evidence ready',
      milliseconds: performance.now() - warmDrawerStart,
    });
    const browserResources = await page.evaluate(() =>
      performance.getEntriesByType('resource').flatMap((entry) => {
        if (!(entry instanceof PerformanceResourceTiming)) return [];
        const route = new URL(entry.name).pathname;
        if (!route.includes('/api/erp/') && !route.startsWith('/_next/static/')) return [];
        return [
          {
            path: route,
            duration: entry.duration,
            transferSize: entry.transferSize,
            responseStart: entry.responseStart,
          },
        ];
      }),
    );
    await writeFile(
      info.outputPath('exception-timings.json'),
      JSON.stringify({ timings, requests, browserResources }),
    );
    await drawer.getByRole('button', { name: 'Close exception details' }).click();

    let detail = await readCase(found.id);
    const preparer = detail.assignees.find((assignee) =>
      assignee.name.toLowerCase().includes('preparer'),
    );
    if (!preparer) throw new Error('Authorized synthetic assignee missing.');
    const future = new Date(Date.now() + 86400000).toISOString();
    await value(
      await update(manager, detail.id, {
        action: 'assign',
        expectedVersion: detail.version,
        assigneeId: preparer.id,
        deadline: future,
        note: 'Investigate the open customer amount.',
      }),
    );
    expect([409, 412]).toContain(
      (
        await update(manager, detail.id, {
          action: 'comment',
          expectedVersion: detail.version,
          note: 'A concurrent old version.',
        })
      ).status(),
    );
    detail = await readCase(detail.id);
    expect(detail.assigneeId).toBe(preparer.id);
    await value(
      await update(maker, detail.id, { action: 'start', expectedVersion: detail.version }),
    );
    detail = await readCase(detail.id);
    await value(
      await update(maker, detail.id, {
        action: 'comment',
        expectedVersion: detail.version,
        note: 'Customer contact recorded.',
      }),
    );
    detail = await readCase(detail.id);
    await value(
      await update(maker, detail.id, {
        action: 'snooze',
        expectedVersion: detail.version,
        note: 'Wait for a response.',
        snoozedUntil: future,
      }),
    );
    await page.reload();
    expect((await readPage('view=snoozed')).items.some((row) => row.id === detail.id)).toBe(true);
    detail = await readCase(detail.id);
    expect(detail.activity.map((item) => item.note)).toContain('Customer contact recorded.');
    expect(await ticketWitness(manager, saleResult.id)).toEqual(reportBefore);

    const pageOne = await readPage('view=all&pageSize=1');
    const pageTwo = await readPage('view=all&pageSize=1&page=2');
    const exportInfo = await value<ExceptionExport>(await manager.api(inbox + '/export?view=all'));
    expect(exportInfo.count).toBe(pageOne.total);
    expect(pageOne.total).toBeGreaterThan(1);
    expect(pageTwo.total).toBe(pageOne.total);
    expect(pageTwo.items[0]?.id).not.toBe(pageOne.items[0]?.id);
    const filtered = await readPage('view=all&search=' + encodeURIComponent(found.reference));
    expect(filtered.items.map((row) => row.id)).toEqual([found.id]);

    await postTicket(
      maker,
      checker,
      voucher(customer.id, bank.id, jan('11'), saleResult.id, '700'),
    );
    const afterPartial = await ticketWitness(manager, saleResult.id);
    await completeScan();
    detail = await readCase(detail.id);
    expect(detail.sourceCondition).toBe('active');
    expect(amountMatches(detail, '500')).toBe(true);
    expect(await ticketWitness(manager, saleResult.id)).toEqual(afterPartial);
    await value(
      await update(maker, detail.id, {
        action: 'request_verification',
        expectedVersion: detail.version,
      }),
    );
    detail = await readCase(detail.id);
    expect(detail.status).toBe('awaiting_verification');
    const refused = await update(manager, detail.id, {
      action: 'resolve',
      expectedVersion: detail.version,
    });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'EXCEPTION_SOURCE_ACTIVE' });

    await page.goto(base + '/exceptions');
    await open.click();
    const action = drawer.getByRole('combobox', { name: 'Action', exact: true });
    await action.selectOption({ label: 'Accept risk' }, { timeout: 12_000 });
    await expect(action).toHaveValue('accept_risk');
    const accept = drawer.getByRole('button', { name: 'Accept risk', exact: true });
    await expect(accept).toBeDisabled();
    const staleReason = 'Synthetic reason for accepting the previously reviewed MYR 500 balance';
    await drawer.getByLabel('Reason', { exact: true }).fill(staleReason);
    await drawer.getByRole('checkbox', { name: /reviewed the current source evidence/ }).check();
    await expect(accept).toBeEnabled();

    await postTicket(
      maker,
      checker,
      voucher(customer.id, bank.id, jan('12'), saleResult.id, '500'),
    );
    const settled = await ticketWitness(manager, saleResult.id);
    const changedRisk = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === '/api/erp/' + inbox + '/' + detail.id,
    );
    await accept.click();
    const rejectedRisk = await changedRisk;
    expect(rejectedRisk.status()).toBe(409);
    expect(await rejectedRisk.json()).toMatchObject({ code: 'EXCEPTION_RISK_CHANGED' });
    await expect(drawer.getByText('Source evidence changed', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Source verified cleared', { exact: true })).toBeVisible();
    await expect(
      drawer.getByRole('checkbox', { name: /reviewed the current source evidence/ }),
    ).toHaveCount(0);
    const refreshed = await readCase(detail.id);
    expect(refreshed.disposition).not.toBe('accepted_risk');
    expect(refreshed.activity.map((event) => event.note)).not.toContain(staleReason);
    await drawer.getByRole('button', { name: 'Close exception details' }).click();
    await completeScan();
    detail = await readCase(detail.id);
    expect(detail.sourceCondition).toBe('cleared');
    if (detail.status !== 'resolved') {
      if (detail.status !== 'awaiting_verification') {
        await value(
          await update(maker, detail.id, {
            action: 'request_verification',
            expectedVersion: detail.version,
          }),
        );
        detail = await readCase(detail.id);
      }
      await value(
        await update(manager, detail.id, { action: 'resolve', expectedVersion: detail.version }),
      );
    }
    expect(await readCase(detail.id)).toMatchObject({
      status: 'resolved',
      sourceCondition: 'cleared',
      disposition: 'verified',
    });
    const summary = await timed('exception summary request', async () =>
      value<ExceptionSummary>(await manager.api(inbox + '/summary')),
    );
    const openCases = await readPage('view=all&openOnly=true');
    expect(openCases.items.some((item) => item.id === detail.id)).toBe(false);
    expect(openCases.total).toBe(summary.open);
    const resolvedToday = await readPage('view=resolved&resolvedToday=true');
    expect(resolvedToday.items.some((item) => item.id === detail.id)).toBe(true);
    expect(resolvedToday.total).toBe(summary.resolvedToday);
    expect(await ticketWitness(manager, saleResult.id)).toEqual(settled);
    await page.goto(base);
    await expect(page.getByRole('link', { name: /Exception notifications/ })).toBeVisible();
    await page.getByRole('link', { name: /My open tasks/ }).click();
    await expect(page).toHaveURL(/\/exceptions\?.*openOnly=true/);
    await writeFile(
      info.outputPath('exception-timings.json'),
      JSON.stringify({ timings, requests, browserResources }),
    );
    await writeFile(
      info.outputPath('exception-financial-witness.json'),
      JSON.stringify({
        caseId: found.id,
        initial: '1200.0000',
        afterPartial: '500.0000',
        finalSource: 'cleared',
        financialEffectsUnchangedByScansAndTaskActions: true,
        staleWriteDenied: true,
        foreignSourceHidden: true,
        crossCompanyDetailDenied: true,
        pendingApprovalFoundByReviewer: true,
        postgres: {
          initial: reportBefore,
          afterCommittedCollection700: afterPartial,
          afterCommittedCollection500: settled,
        },
        exportCount: exportInfo.count,
      }),
    );
  } finally {
    await Promise.all([
      manager.context.close(),
      maker.context.close(),
      checker.context.close(),
      limited.context.close(),
    ]);
  }
});

test('Exception Inbox removes revoked evidence and discards pending company exports', async ({
  browser,
}, info) => {
  test.skip(process.env.ERP_TEST_EXCEPTIONS !== '1', 'Requires the isolated Inbox access fixture');
  test.setTimeout(240_000);
  const manager = await actor(browser, 'developer', true);
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'checker', true);
  const probe = await actor(browser, 'inbox-probe', true);
  const inbox = 'operations/exceptions';
  const { page, base } = probe;
  const fixturePort = Number(process.env.ERP_DEMO_PORT ?? '3417') + 1;
  async function control(path: string) {
    const response = await probe.context.request.post(
      'http://127.0.0.1:' + String(fixturePort) + '/exception-probe/' + path,
      { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
    );
    expect(response.status(), await response.text()).toBe(204);
  }

  try {
    await Promise.all([manager.stepUp(), maker.stepUp(), checker.stepUp()]);
    await Promise.all([maker.page.close(), checker.page.close()]);
    const { customer, supplier } = await lookups(maker);
    const posted = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('10'), '0010000976124', '872.2500', '700.0000'),
    );
    const scanResults: ExceptionScanResult[] = [];
    do {
      scanResults.push(
        await value<ExceptionScanResult>(await manager.api(inbox + '/scan', 'POST', {})),
      );
    } while (scanResults.at(-1)?.more && scanResults.length < 15);
    expect(scanResults.at(-1)?.more).toBe(false);

    const cases = await value<ExceptionPage>(
      await manager.api(inbox + '?view=all&category=receivables&pageSize=100'),
    );
    const row = cases.items.find((item) => item.sourceId === posted.id);
    if (!row) throw new Error('Missing scoped outstanding case.');
    const search = '?view=all&search=' + encodeURIComponent(row.reference);
    const detailPath = inbox + '/' + row.id;
    const visible = await value<ExceptionDetail>(await probe.api(detailPath));
    expect(visible.sourceCondition).toBe('active');
    const note = 'Synthetic case note for scoped evidence revocation';
    await value(
      await probe.api(detailPath, 'PATCH', { action: 'claim', expectedVersion: visible.version }),
    );
    const assigned = await value<ExceptionDetail>(await probe.api(detailPath));
    await value(
      await probe.api(detailPath, 'PATCH', {
        action: 'comment',
        expectedVersion: assigned.version,
        note,
      }),
    );
    const exportRecords = async () =>
      value<ExceptionExport>(await probe.api(inbox + '/export' + search));
    expect((await exportRecords()).count).toBe(1);
    const beforeSummary = await value<ExceptionSummary>(await probe.api(inbox + '/summary'));

    const dialog = page.getByRole('dialog');
    const visibleCase = page.getByRole('button', { name: 'Open exception ' + row.reference });
    async function openCase() {
      await page.goto(base + '/exceptions');
      await visibleCase.click();
      await expect(dialog.getByText(visible.description, { exact: true })).toBeVisible();
      await expect(dialog.getByText(note, { exact: true })).toBeVisible();
      await expect(dialog.getByText('Outstanding amount', { exact: true })).toBeVisible();
    }
    async function expectHidden() {
      await expect(page.getByText(visible.description, { exact: true })).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(page.getByText(note, { exact: true })).toHaveCount(0);
      await expect(page.getByText('Outstanding amount', { exact: true })).toHaveCount(0);
      await expect(visibleCase).toHaveCount(0);
    }
    async function deny(kind: 'source' | 'inbox' | 'membership') {
      await openCase();
      await control(kind + '/revoke');
      expect([403, 404]).toContain((await probe.api(detailPath)).status());
      await expectHidden();
    }

    await deny('source');
    expect((await exportRecords()).count).toBe(0);
    const afterSource = await value<ExceptionSummary>(await probe.api(inbox + '/summary'));
    expect(afterSource.open).toBeLessThan(beforeSummary.open);
    expect((await value<ExceptionPage>(await probe.api(inbox + search))).total).toBe(0);
    await page.screenshot({ path: info.outputPath('exception-source-revoked.png') });
    await manager.page.goto(manager.base + '/exceptions');
    const managerCase = manager.page.getByRole('button', {
      name: 'Open exception ' + row.reference,
    });
    await expect(manager.page.getByRole('row').filter({ has: managerCase })).toContainText(
      'Reassignment required',
    );
    await managerCase.click();
    const managerDrawer = manager.page.getByRole('dialog');
    await expect(managerDrawer.getByText('Reassignment required', { exact: true })).toBeVisible();
    await managerDrawer.getByRole('button', { name: 'Close exception details' }).click();
    await control('source/restore');

    await deny('inbox');
    expect((await probe.api(inbox + '/export' + search)).status()).toBe(403);
    await control('inbox/restore');

    await deny('membership');
    expect([403, 404]).toContain((await probe.api(inbox + '/export' + search)).status());
    await control('membership/restore');

    await openCase();
    await control('session/expire');
    await expect(page).toHaveURL(/\/sign-in\?expired=1/, { timeout: 30_000 });
    await expectHidden();

    const company = '01937000-0000-7000-8001-000000000002';
    const [root, tenant] = manager.base.split('/').slice(1);
    if (!root || !tenant) throw new Error('Expected the authenticated workspace path');
    const foreign = '/' + root + '/' + tenant + '/' + company;
    let releaseExport!: () => void;
    let observeResponse!: (status: number) => void;
    const exportHeld = new Promise<void>((resolve) => {
      releaseExport = resolve;
    });
    const oldResponse = new Promise<number>((resolve) => {
      observeResponse = resolve;
    });
    const matchesExport = (url: URL) => url.pathname === '/api/erp/' + inbox + '/export';
    const downloads: string[] = [];
    manager.page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await manager.page.route(matchesExport, async (route) => {
      const response = await route.fetch();
      observeResponse(response.status());
      await exportHeld;
      await route.fulfill({ response }).catch(() => undefined);
    });
    try {
      await manager.page.goto(manager.base + '/exceptions');
      await manager.page.getByRole('button', { name: 'Export exceptions' }).click();
      expect(await oldResponse).toBe(200);
      await manager.page.getByLabel('Legal company').selectOption(foreign);
      await expect(manager.page).toHaveURL(origin + foreign);
      releaseExport();
      await manager.page.unrouteAll({ behavior: 'wait' });
      expect(downloads).toEqual([]);
      await expect(manager.page.getByText(visible.description, { exact: true })).toHaveCount(0);
      await expect(manager.page.getByText(note, { exact: true })).toHaveCount(0);
      await expect(manager.page.getByRole('dialog')).toHaveCount(0);
      expect((await manager.api(detailPath, 'GET', undefined, company)).status()).toBe(404);
    } finally {
      releaseExport();
    }
  } finally {
    await Promise.all([
      manager.context.close(),
      maker.context.close(),
      checker.context.close(),
      probe.context.close(),
    ]);
  }
});

test('Dashboard opens ticket issuance and classified due lists on demand', async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const [maker, checker] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
  ]);
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, data } = await lookups(maker);
    const direct = data.customers.find((party) => party.kind === 'direct');
    if (!direct) throw new Error('Fixture direct customer missing.');

    const agentSale = sale(customer.id, supplier.id, jan('12'), '0010000987601', '500', '350');
    const [agentLine] = agentSale.lines;
    if (!agentLine) throw new Error('Fixture ticket line missing.');
    await postTicket(maker, checker, {
      ...agentSale,
      businessDate: jan('11'),
      issuedByStaff: 'Synthetic Ticketing Staff',
      lines: [...agentSale.lines, { ...agentLine, carrier: 'BG', ticketNumber: '0010000987602' }],
    });
    await postTicket(maker, checker, {
      ...sale(direct.id, supplier.id, jan('12'), '0010000987603', '200', '100'),
      branchId: '01937000-0000-7000-8002-000000000002',
      businessDate: jan('11'),
    });
    await draftTicket(maker, {
      ...sale(customer.id, supplier.id, jan('12'), '0010000987604'),
      businessDate: jan('11'),
    });

    const { page, base } = maker;
    const dateQuery = new URLSearchParams({ asOf: jan('13'), from: jan('01'), to: jan('13') });
    const summaryRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/reports/ticket-issuance')) summaryRequests.push(request.url());
    });
    await page.goto(base + '/ticket-dashboard?' + dateQuery.toString());

    const ticketButton = page.getByRole('button', { name: 'Ticket Summary', exact: true });
    const dueButton = page.getByRole('button', { name: 'Due List', exact: true });
    await expect(ticketButton).toBeVisible();
    await expect(dueButton).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(summaryRequests).toEqual([]);

    await ticketButton.click();
    const summary = page.getByRole('dialog', { name: 'Ticket Summary' });
    await summary.getByLabel('Issue date', { exact: true }).fill(jan('11'));
    await summary.getByRole('button', { name: 'Show tickets' }).click();
    await expect(summary.getByText('3 tickets issued', { exact: true })).toBeVisible();
    const office = summary.getByLabel('Issuing branch');
    await office.selectOption('01937000-0000-7000-8002-000000000002');
    await expect(summary.getByText('1 tickets issued', { exact: true })).toBeVisible();
    await office.selectOption('01937000-0000-7000-8002-000000000001');
    await expect(summary.getByText('2 tickets issued', { exact: true })).toBeVisible();
    await office.selectOption('');
    await expect(summary.getByText('3 tickets issued', { exact: true })).toBeVisible();
    const agents = summary.getByRole('table', { name: 'Tickets by B2B agent and airline' });
    const staff = summary.getByRole('table', { name: 'Tickets by issuing staff and airline' });
    await expect(agents.getByRole('columnheader', { name: 'BG', exact: true })).toBeVisible();
    await expect(agents.getByRole('columnheader', { name: 'MH', exact: true })).toBeVisible();
    await expect(
      agents.getByRole('row', { name: new RegExp(customer.code) }).getByRole('cell'),
    ).toHaveText(['1', '1', '2']);
    await expect(
      agents.getByRole('row', { name: /Direct customers/ }).getByRole('cell'),
    ).toHaveText(['0', '1', '1']);
    await expect(
      staff.getByRole('row', { name: /Synthetic Ticketing Staff/ }).getByRole('cell'),
    ).toHaveText(['1', '1', '2']);
    await expect(
      staff.getByRole('row', { name: /Staff not recorded/ }).getByRole('cell'),
    ).toHaveText(['0', '1', '1']);
    await summary.screenshot({ path: info.outputPath('dashboard-ticket-summary.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await summary.evaluate(
        (element) => element.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBeTruthy();
    await page.keyboard.press('Escape');
    await expect(summary).toHaveCount(0);
    await expect(ticketButton).toBeFocused();

    await dueButton.click();
    const due = page.getByRole('dialog', { name: 'Due List' });
    await expect(due.getByRole('region', { name: 'Receivables accounts' })).toBeVisible();
    await expect(due.getByRole('region', { name: 'Payables accounts' })).toBeVisible();
    await expect(due.getByText('MYR 1,200.00', { exact: true })).toBeVisible();
    await expect(due.getByText('MYR 800.00', { exact: true })).toBeVisible();
    await due.screenshot({ path: info.outputPath('dashboard-due-list-mobile.png') });
    await due.getByRole('button', { name: 'Ticket counterparties' }).click();
    await expect(due.getByRole('link', { name: /view all receivables/i })).toBeVisible();
    await due.getByRole('button', { name: 'Due documents' }).click();
    await expect(
      due.getByText('Up to 50 open ticket items due on or before this date.'),
    ).toBeVisible();
    await due.getByRole('button', { name: 'Close' }).click();
    await expect(due).toHaveCount(0);
    await expect(dueButton).toBeFocused();
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});

test('reports reconcile posted sales, receipts, cash and trial balance', async ({ browser }) => {
  test.setTimeout(135_000);
  const [maker, checker] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
  ]);
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank, data } = await lookups(maker);
    const direct = data.customers.find((party) => party.kind === 'direct');
    if (!direct) throw new Error('Fixture direct customer missing.');
    await opening(maker, checker, bank.id);
    const agent = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('03'), '0010000842021', '1000', '700'),
    );
    const posted = await postTicket(
      maker,
      checker,
      sale(direct.id, supplier.id, jan('03'), '0010000842022', '200', '100'),
    );
    const receipt = await value<TicketDetail>(await maker.api(trade + '/documents/' + posted.id));
    await postTicket(maker, checker, voucher(direct.id, bank.id, jan('04'), posted.id, '50'));

    const { page, base } = maker;
    page.setDefaultTimeout(18_000);
    const dates = new URLSearchParams({ from: jan('01'), to: jan('04') });
    await page.goto(
      base +
        '/general-statement?' +
        new URLSearchParams({ ...Object.fromEntries(dates), accountId: bank.id }).toString(),
    );
    await expect(page.getByRole('heading', { name: 'General Statement' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'General Ledger movements' })).toContainText(
      '8,050.0000',
    );

    for (const [path, heading, expected] of [
      ['balance-sheet', 'Balance Sheet', '9,200.0000'],
      ['profit-loss', 'Profit & Loss Statement', '400.0000'],
      ['cash-book', 'Cash Book', '8,050.0000'],
      ['receipts-and-payments', 'Receipts and Payments', '8,050.0000'],
    ] as const) {
      await page.goto(base + '/' + path);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expect(page.locator('main').getByText(expected, { exact: true }).first()).toBeVisible();
    }
    await page.goto(base + '/trial-balance');
    await page.getByRole('checkbox', { name: 'Group by subgroup' }).check();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByRole('table', { name: 'Trial balance movements' })).toContainText(
      'operating revenue',
    );
    await expect(page.getByRole('table', { name: 'Trial balance movements' })).toContainText(
      '1,200.0000',
    );

    await page.goto(base + '/agent-statement?' + dates.toString());
    await chooseOption(page.getByRole('combobox', { name: 'Agent', exact: true }), customer.id);
    await page.getByRole('button', { name: 'Date View' }).click();
    const agentGrid = page.getByRole('table', { name: 'Agent Statement transactions' });
    await expect(agentGrid.getByRole('link')).toHaveAttribute(
      'href',
      base + '/ticketing/' + agent.id,
    );
    await expect(agentGrid.getByRole('row').last()).toContainText('1,000.0000');

    await page.goto(base + '/source-statement?' + dates.toString());
    await chooseOption(page.getByRole('combobox', { name: 'Supplier', exact: true }), supplier.id);
    await page.getByRole('button', { name: 'Date View' }).click();
    await expect(page.getByRole('table', { name: 'Source Statement transactions' })).toContainText(
      '800.0000',
    );

    await page.goto(base + '/cash-customer');
    await page
      .getByLabel('Receipt no.', { exact: true })
      .fill(receipt.document.documentNumber ?? '');
    await page.getByRole('button', { name: 'Due List', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Amounts due' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Cash customer receipts' })).toContainText(
      '150.0000',
    );
    await expect(page.getByRole('table', { name: 'Cash customer receipts' })).toContainText(
      '50.0000',
    );
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.reportPrinted = 'yes';
      };
    });
    await page.getByRole('button', { name: 'Due List Print' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-report-printed', 'yes');

    await page.goto(base + '/report-settings');
    await expect(page.getByLabel('Ticket income', { exact: true })).toHaveValue(/4111/);
    await expect(page.getByLabel('Ticket cost', { exact: true })).toHaveValue(/5111/);
    await expect(page.getByRole('link', { name: 'Manage currencies', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});

test('Currencies settings apply saved receipt rates by entry date', async ({ browser }) => {
  test.setTimeout(160_000);
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'currency-approver', true);
  const { page, base } = maker;
  try {
    await page.goto(base + '/settings');
    const currencies = page
      .getByRole('navigation', { name: 'Accounting navigation' })
      .getByRole('link', { name: 'Currencies', exact: true });
    await currencies.click();
    await expect(page.getByRole('heading', { name: 'Currencies', exact: true })).toBeVisible();
    await expect(currencies).toHaveAttribute('aria-current', 'page');
    const priority = page.getByRole('table', { name: 'Company currencies', exact: true });
    for (const [index, code] of ['MYR', 'BDT', 'USD'].entries()) {
      await expect(
        priority
          .getByRole('row')
          .nth(index + 1)
          .getByRole('cell')
          .first(),
      ).toHaveText(code);
    }

    const bdt = page.getByRole('table', { name: 'MYR → BDT rate history' });
    for (const [date, rate] of [
      ['10', '31.5'],
      ['20', '31.875'],
      ['20', '32.125'],
    ] as const) {
      await page.getByLabel('Effective date', { exact: true }).fill(jan(date));
      await page.getByLabel('BDT per MYR', { exact: true }).fill(rate);
      await page.getByRole('button', { name: 'Save rate', exact: true }).click();
      await expect(bdt.getByRole('row').filter({ hasText: rate })).toBeVisible();
      await expect(page.getByText('Receipt rate saved', { exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await expect(page.getByLabel('Rate awaiting approval')).toHaveCount(0);
    await page.getByRole('button', { name: 'View USD rates', exact: true }).click();
    await page.getByLabel('Effective date', { exact: true }).fill(jan('20'));
    await page.getByLabel('USD per MYR', { exact: true }).fill('0.223');
    await page.getByRole('button', { name: 'Save rate', exact: true }).click();
    await expect(page.getByRole('table', { name: 'MYR → USD rate history' })).toContainText(
      '0.2230000000',
    );

    // A receipt rate never appears in the general exchange rate approval queue.
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const ledgerInput = {
      sourceCurrencyCode: 'MYR',
      targetCurrencyCode: 'BDT',
      rate: '30.25',
      effectiveDate: jan('09'),
      enableReportingCurrencies: true,
    };
    const invalid = await maker.api('accounting/exchange-rates', 'POST', {
      ...ledgerInput,
      targetCurrencyCode: 'ZZZ',
    });
    expect(invalid.status(), await invalid.text()).toBe(422);
    const ledgerDraft = await maker.api('accounting/exchange-rates', 'POST', ledgerInput);
    expect(ledgerDraft.status(), await ledgerDraft.text()).toBe(201);
    await checker.page.goto(checker.base + '/settings/currencies');
    await checker.page.getByRole('button', { name: 'Ledger rates', exact: true }).click();
    const pending = checker.page.getByRole('combobox', {
      name: 'Rate awaiting approval',
      exact: true,
    });
    const checkerHistory = checker.page.getByRole('table', { name: 'MYR → BDT rate history' });
    await expect(checkerHistory).not.toContainText('31.5000000000');
    const option = pending.getByRole('option').filter({ hasText: '30.25' });
    await expect(option).toBeAttached();
    await pending.selectOption((await option.getAttribute('value')) ?? '');
    await checker.page
      .getByLabel('Approval reason')
      .fill('Independent test approval for ledger FX');
    await checker.page.getByRole('button', { name: 'Approve rate', exact: true }).click();
    await expect(checkerHistory.getByRole('row').filter({ hasText: '30.25' })).toContainText(
      'approved',
    );

    const initialRate = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/accounting/exchange-rates/receipt') &&
        response.ok(),
    );
    await page.goto(base + '/ticketing/new-sale');
    await initialRate;
    const entryDate = page.getByLabel('Accounting date', { exact: true });
    const badge = page.getByLabel('BDT exchange rate', { exact: true });
    await entryDate.fill(jan('08'));
    await expect(badge).toContainText('No BDT rate for the entry date');
    await entryDate
      .locator('..')
      .getByRole('button', { name: 'Open calendar', exact: true })
      .click();
    const picker = page.getByRole('dialog', { name: 'Choose date', exact: true });
    const nextDate = new Intl.DateTimeFormat('en-MY', {
      dateStyle: 'full',
      timeZone: 'UTC',
    }).format(new Date(jan('09') + 'T00:00:00Z'));
    await picker.getByRole('button', { name: nextDate, exact: true }).click();
    await expect(entryDate).toHaveValue(jan('09'));
    await expect(badge).toContainText('1 MYR = 30.25 BDT');
    await entryDate.fill(jan('10'));
    await expect(badge).toContainText('1 MYR = 31.5 BDT');
    await page.getByLabel('Selling amount 1', { exact: true }).fill('100');
    await expect(page.getByLabel('BDT price 1', { exact: true })).toHaveValue('3,150.00');
    await entryDate.fill(jan('19'));
    await expect(badge).toContainText('1 MYR = 31.5 BDT');
    await entryDate.fill(jan('20'));
    await expect(badge).toContainText('1 MYR = 32.125 BDT');
    await entryDate.fill(jan('28'));
    await expect(page.getByLabel('BDT price 1', { exact: true })).toHaveValue('3,212.50');
    page.once('dialog', (dialog) => void dialog.accept());
    await badge.getByRole('link', { name: 'Manage currencies', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Receipt exchange rates', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'From currency', exact: true })).toHaveValue(
      'MYR',
    );
    await expect(page.getByRole('combobox', { name: 'To currency', exact: true })).toHaveValue(
      'BDT',
    );
    await expect(page.getByLabel('Effective date', { exact: true })).toHaveValue(jan('28'));
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});

test('Receipt Voucher finds a posted receipt, allocates a collection and lists saved vouchers', async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const maker = await actor(browser, 'preparer');
  const checker = await actor(browser, 'checker');
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank, cash } = await lookups(maker);
    const original = sale(customer.id, supplier.id, jan('24'), '0010000088022', '250.0400', '200');
    original.pnr = 'VRC200';
    const posted = await postTicket(maker, checker, original);
    const sold = await value<TicketDetail>(await maker.api(trade + '/documents/' + posted.id));
    const { page } = maker;
    await page.setViewportSize({ width: 1440, height: 900 });
    const navigation = page.getByRole('navigation', { name: 'Accounting navigation' });
    const link = navigation.getByRole('link', { name: 'Receipt Voucher', exact: true });
    if (!(await link.isVisible()))
      await navigation.getByText('Collections', { exact: true }).click();
    await link.click();
    await expect(page.getByRole('heading', { name: 'Receipt Voucher', exact: true })).toBeVisible();
    await chooseOption(
      page.getByRole('combobox', { name: 'Find a receipt', exact: true }),
      posted.id,
      'VRC200',
    );
    const receiptNumber = sold.document.documentNumber;
    if (!receiptNumber) throw new Error('Missing posted receipt number');
    const matchedReceipt = page.getByLabel('Receipt number', { exact: true });
    await expect(matchedReceipt).toContainText(receiptNumber);
    await expect(page.getByLabel('PNR', { exact: true })).toHaveValue('VRC200');
    const due = page.getByLabel('Posted balance', { exact: true });
    const account = page.getByRole('combobox', { name: 'Receiving account 1', exact: true });
    const amount = page.getByLabel('Payment amount 1', { exact: true });
    const note = page.getByLabel('Note', { exact: true });
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    const allocation = page.getByLabel('Allocation amount 1', { exact: true });
    const net = page.getByLabel('Net total', { exact: true });
    const paid = page.getByLabel('Previously received', { exact: true });
    await expect(net).toHaveValue(/^250\.040{0,2}$/);
    await expect(paid).toHaveValue(/^0\.0{2,4}$/);
    await expect(due).toHaveValue(/^250\.040{0,2}$/);
    const paymentDate = page.getByLabel('Value date 1', { exact: true });
    const paymentReference = page.getByLabel('Payment reference 1', { exact: true });
    await chooseOption(account, bank.id);
    await expect(paymentDate).toBeVisible();
    await expect(paymentReference).toBeVisible();
    await expect(paymentReference).toHaveAttribute('aria-required', 'true');
    await paymentReference.fill('SYN-BANK-COMPACT');
    await chooseOption(account, cash.id);
    await expect(paymentDate).toBeHidden();
    await expect(paymentReference).toBeHidden();
    await amount.fill('125.02');
    await expect(allocation).toBeHidden();
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    for (const field of [
      page.getByLabel('Find a receipt', { exact: true }),
      matchedReceipt,
      page.getByLabel('Accounting date', { exact: true }),
      page.getByLabel('Billed customer', { exact: true }),
      net,
      paid,
      due,
      account,
      amount,
      note,
      save,
    ]) {
      await expect(field).toBeInViewport({ ratio: 1 });
    }
    await page.screenshot({ path: testInfo.outputPath('receipt-voucher-desktop.png') });

    await openReceiptVoucherOptions(page);
    await expect(page.getByLabel('Open document 1')).toHaveAttribute(
      'data-selected-value',
      posted.id,
    );
    await expect(allocation).toHaveValue('125.0200');
    await allocation.fill('125.01');
    await save.click();
    await expect(
      page.getByText('Allocate the full received amount to open receipts.'),
    ).toBeVisible();
    await expect(amount).toHaveValue('125.02');
    await allocation.fill('125.02');
    await page.getByText('More options', { exact: true }).click();
    await expect(allocation).toBeHidden();
    await note.fill('Synthetic counter receipt');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
    await page.screenshot({
      path: testInfo.outputPath('receipt-voucher-mobile.png'),
      fullPage: true,
    });
    await save.click();
    await expect(page.getByRole('heading', { name: 'Receipt voucher', exact: true })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    if (!id) throw new Error('Missing saved receipt voucher ID');
    const saved = await value<TicketDetail>(await maker.api(trade + '/documents/' + id));
    expect(saved.document.status).toBe('draft');
    expect(saved.draft).toMatchObject({
      notes: 'Synthetic counter receipt',
      payments: [{ method: 'cash', amount: '125.0200', accountId: cash.id }],
      allocations: [{ amount: '125.0200', itemId: posted.id }],
    });
    await page.getByRole('link', { name: /Data List/ }).click();
    await expect(page.getByRole('heading', { name: 'Receipt Voucher Register' })).toBeVisible();
    await expect(
      page
        .locator('table')
        .getByRole('link')
        .filter({ hasText: 'Draft ' + id.slice(-6) }),
    ).toBeVisible();
    await expect(
      page.locator('table').getByRole('link').filter({ hasText: 'TS-DEMO' }),
    ).toHaveCount(0);
    await page.getByRole('link', { name: 'New Voucher', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Receipt Voucher', exact: true })).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(maker.base + '/ticketing/' + id);
    await finishUi(maker, checker);
    const collected = await value<TicketDetail>(await maker.api(trade + '/documents/' + posted.id));
    expect(collected.document.outstanding).toBe('125.0200');
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});

test('Sabre imports preserve source evidence, reconcile manual sales and avoid duplicate balances', async ({
  browser,
}, testInfo) => {
  const [maker, checker, reader] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
    actor(browser, 'reader'),
  ]);
  await Promise.all([maker.stepUp(), checker.stepUp()]);
  const { customer, supplier, bank, cash } = await lookups(maker);
  await value(
    await maker.api(trade + '/masters', 'POST', {
      operationId: randomUUID(),
      kind: 'source',
      code: 'SBR-REVIEW',
      name: 'Sabre reviewed source',
    }),
  );
  await value(
    await maker.api(trade + '/masters', 'POST', {
      operationId: randomUUID(),
      kind: 'route',
      code: 'SBR-ROUTE',
      name: 'Sabre reviewed route',
      sector: 'KUL-BKI',
    }),
  );
  const fetchIndex = await value<SabreIndex>(await maker.api(trade + '/sabre/search', 'POST', {}));
  const connection = fetchIndex.capabilities.connection;
  if (!connection) throw new Error('The synthetic Sabre connection did not load.');
  const request = (reference: string) => ({
    connectionId: connection.id,
    pcc: connection.pcc,
    kind: 'booking',
    reference,
  });
  const retrieve = async (reference: string) =>
    value<SabreObservation>(await maker.api(trade + '/sabre/retrieve', 'POST', request(reference)));
  expect(
    (
      await maker.api(trade + '/sabre/retrieve', 'POST', { ...request('SBR123'), pcc: 'X9XX' })
    ).status(),
  ).toBe(403);
  expect((await reader.api(trade + '/sabre/retrieve', 'POST', request('SBR123'))).status()).toBe(
    403,
  );
  const asOf = jan('28');
  const baseline = await reports(maker, asOf);
  const missing = await retrieve('NOAMT1');
  expect(missing.booking?.documents[0]?.total).toBeNull();
  const mappedParty = await value<Outcome>(
    await maker.api(trade + '/parties', 'POST', {
      operationId: randomUUID(),
      kind: 'direct',
      code: 'MATCH1',
      name: 'Synthetic DK Customer',
      termsDays: 0,
      creditLimit: null,
    }),
  );
  const mapped = await retrieve('MAPDK1');
  expect(await value(await maker.api(trade + '/sabre/' + mapped.id))).toMatchObject({
    suggestedCustomerId: mappedParty.id,
  });
  expect((await retrieve('DENIED')).error).toBe('SABRE_ACCESS_DENIED');
  expect((await retrieve('PART99')).error).toBe('SABRE_PARTIAL');
  expect((await retrieve('EXPIR1')).error).toBeNull();
  const unticketed = await retrieve('NOTKT1');
  const unticketedDetail = await value<{ readyForDraft: boolean }>(
    await maker.api(trade + '/sabre/' + unticketed.id),
  );
  expect(unticketedDetail.readyForDraft).toBe(false);

  const { page } = maker;
  await page.goto(maker.base + '/ticketing/new-sale');
  await page.getByRole('link', { name: 'Import from Sabre' }).click();
  await expect(page.getByRole('heading', { name: 'Sabre Imports', exact: true })).toBeVisible();
  await page.getByLabel('PNR or order reference').fill('SBR123');
  await page.getByRole('button', { name: 'Fetch booking' }).click();
  await expect(page.getByRole('heading', { name: 'Review SBR123' })).toBeVisible();
  const observed = page.getByLabel('Observed Sabre documents').getByRole('table');
  await expect(observed.getByRole('row').filter({ hasText: 'Synthetic One' })).toHaveCount(1);
  await expect(observed.getByRole('row').filter({ hasText: 'Synthetic Two' })).toHaveCount(2);
  await expect(observed.getByText('EMD', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('sabre-preview.png'), fullPage: true });
  const stage = (
    await value<SabreIndex>(
      await maker.api(trade + '/sabre/search', 'POST', { reference: 'SBR123' }),
    )
  ).items[0];
  if (!stage) throw new Error('The Sabre preview was not persisted.');
  expect((await reader.api(trade + '/sabre/' + stage.id + '/diagnostic')).status()).toBe(403);
  expect((await reader.api(trade + '/sabre/' + stage.id)).status()).toBe(404);
  await page.getByRole('link', { name: 'Review in New Receipt' }).click();
  await chooseOption(page.getByRole('combobox', { name: 'Issuing branch', exact: true }), {
    label: 'KUL-HQ - Kuala Lumpur HQ (Synthetic)',
  });
  await expect(page.getByLabel('Ticket number 1')).toHaveValue('0090000019011');
  await expect(page.getByLabel('Ticket number 2')).toHaveValue('0090000019012');
  await expect(page.getByLabel('Billed customer')).toHaveValue('');
  await expect(page.getByLabel('Supplier cost 1')).toHaveValue('');
  await page.screenshot({ path: testInfo.outputPath('sabre-mapping-review.png'), fullPage: true });

  await chooseReceiptCustomer(page, customer.code);
  await chooseOption(page.getByLabel('Source', { exact: true }), {
    label: 'SBR-REVIEW · Sabre reviewed source',
  });
  await chooseOption(page.getByLabel('Route', { exact: true }), {
    label: 'SBR-ROUTE · Sabre reviewed route',
  });
  await page.getByLabel('Accounting date', { exact: true }).fill(jan('24'));
  await page.getByLabel('Travel date').fill(jan('28'));
  for (const row of [1, 2]) {
    await page.getByLabel('Supplier cost ' + String(row), { exact: true }).fill('500');
    await page.getByLabel('Selling amount ' + String(row), { exact: true }).fill('600');
  }
  await page.screenshot({ path: testInfo.outputPath('sabre-new-receipt.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await confirmSaleSettlement(page, 'SYN-SABRE-SALE', supplier.id, backdateReason);
  await expect(page.getByRole('heading', { name: 'Ticket sale', exact: true })).toBeVisible();
  const saleId = new URL(page.url()).pathname.split('/').at(-1);
  if (!saleId) throw new Error('The imported draft did not open.');
  const draft = ticketSaleDraftSchema.parse(
    (await value<TicketDetail>(await maker.api(trade + '/documents/' + saleId))).draft,
  );
  expect(draft.lines.map((row) => row.sell)).toEqual(['600.0000', '600.0000']);
  const duplicateReplies = await Promise.all(
    [randomUUID(), randomUUID()].map((operationId) =>
      maker.api(trade + '/sabre/' + stage.id + '/draft', 'POST', { operationId, draft }),
    ),
  );
  for (const reply of duplicateReplies)
    expect(await value<Outcome>(reply)).toMatchObject({ id: saleId });
  const competingManual = await maker.api(trade + '/documents', 'POST', {
    operationId: randomUUID(),
    draft,
  });
  expect(competingManual.status()).toBe(409);

  const manualDraft = sale(customer.id, supplier.id, jan('24'), '0090000019001', '100', '80');
  const manual = await draftTicket(maker, {
    ...manualDraft,
    pnr: 'MANUAL',
    lines: manualDraft.lines.map((row) => ({ ...row, issuer: '009' })),
  });
  const manualImport = await retrieve('MANUAL');
  await page.goto(maker.base + '/ticketing/sabre');
  await page
    .getByRole('row')
    .filter({ hasText: 'MANUAL' })
    .getByRole('button', { name: 'Review', exact: true })
    .click();
  await page.getByRole('button', { name: 'Link Existing Sale' }).click();
  await expect(page.getByRole('link', { name: 'Open linked sale' })).toHaveAttribute(
    'href',
    maker.base + '/ticketing/' + manual.id,
  );
  expect(
    (await value<SabreObservation>(await maker.api(trade + '/sabre/' + manualImport.id)))
      .linkedSaleId,
  ).toBe(manual.id);
  await page.screenshot({ path: testInfo.outputPath('sabre-existing-sale.png'), fullPage: true });
  const adjustment = await retrieve('ADJUST');
  const adjustmentView = await value<{
    readyForDraft: boolean;
    review: string[];
    linkedSaleId: string;
  }>(await maker.api(trade + '/sabre/' + adjustment.id));
  expect(adjustmentView).toMatchObject({ readyForDraft: false, linkedSaleId: manual.id });
  expect(adjustmentView.review).toContain('ADJUSTMENT_REVIEW_REQUIRED');
  expect(await reports(maker, asOf)).toMatchObject({
    cashBankBalance: baseline.cashBankBalance,
    customerReceivables: baseline.customerReceivables,
    outstandingPayables: baseline.outstandingPayables,
    sales: baseline.sales,
  });

  await page
    .getByRole('navigation', { name: 'Accounting navigation' })
    .getByRole('link', { name: 'Developer Hub', exact: true })
    .click();
  await expect(page.getByRole('row').filter({ hasText: 'PART99' })).toContainText(
    'Sabre returned an incomplete response.',
  );
  await page
    .getByRole('row')
    .filter({ hasText: 'SBR123' })
    .getByRole('button', { name: 'View response' })
    .click();
  const raw = page.getByLabel('Redacted Sabre JSON');
  await expect(raw).toContainText('"flightTickets"');
  await expect(raw).toContainText('[redacted]');
  await expect(raw).not.toContainText(/EXCLUDE_|excluded-contact|synthetic-sabre-token/);
  await page.screenshot({ path: testInfo.outputPath('sabre-developer-hub.png'), fullPage: true });

  const postingVersion = await approveTicket(maker, checker, saleId);
  await value(
    await maker.api(trade + '/documents/' + saleId + '/post', 'POST', {
      operationId: randomUUID(),
      expectedVersion: postingVersion,
    }),
  );
  const collection = voucher(customer.id, bank.id, jan('25'), saleId, '700');
  await postTicket(maker, checker, {
    ...collection,
    payments: [
      { method: 'cash', accountId: cash.id, valueDate: jan('25'), currency: 'MYR', amount: '400' },
      {
        method: 'bank',
        accountId: bank.id,
        valueDate: jan('25'),
        currency: 'MYR',
        amount: '300',
        reference: 'SYN-SABRE-COLLECTION',
      },
    ],
  });
  const refresh = await retrieve('SBR123');
  expect(refresh.linkedSaleId).toBe(saleId);
  const settled = await value<TicketDetail>(await maker.api(trade + '/documents/' + saleId));
  expect(settled.saleItem?.remaining).toBe('500.0000');
  expect(settled.draft).toEqual(draft);
  await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
});

test('Refund drafts use posted receipt tickets and keep supplier and customer amounts separate', async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'checker', true);
  const reader = await actor(browser, 'reader', true);
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank, cash } = await lookups(maker);
    const ticketSuffix = randomUUID().replace(/\D/g, '').slice(0, 9).padStart(9, '0');
    const firstTicket = '0011' + ticketSuffix;
    const original = sale(customer.id, supplier.id, jan('15'), firstTicket, '120', '80.1200');
    original.pnr = 'REF001';
    const firstLine = original.lines[0];
    if (!firstLine) throw new Error('Missing first ticket in sale fixture');
    original.lines.push({
      ...firstLine,
      ticketNumber: '0012' + ticketSuffix,
      passenger: 'Second Synthetic Passenger',
    });
    const posted = await postTicket(maker, checker, original);
    await postTicket(maker, checker, voucher(customer.id, bank.id, jan('15'), posted.id, '240'));
    const pendingSale = await draftTicket(maker, { ...original, pnr: 'REF002' });
    const base = trade + '/refunds';
    const secondCompany = '01937000-0000-7000-8001-000000000002';
    expect((await reader.api(base + '/search', 'POST', {})).status()).toBe(403);
    expect((await maker.api(base + '/sources/' + pendingSale.id)).status()).toBe(404);
    expect(
      (await maker.api(base + '/sources/' + posted.id, 'GET', undefined, secondCompany)).status(),
    ).toBe(404);
    const before = await reports(maker, jan('31'));
    const { page } = maker;
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(maker.base + '/ticketing/' + posted.id);
    const workflowRefund = page
      .locator('.ticket-action-row')
      .getByRole('link', { name: 'Refund', exact: true });
    await expect(workflowRefund).toHaveAttribute(
      'href',
      maker.base + '/ticketing/refund-new-' + posted.id,
    );
    await workflowRefund.click();
    await expect(page.getByRole('heading', { name: 'New Refund', exact: true })).toBeVisible();
    await expect(page.getByLabel('PNR', { exact: true })).toHaveValue('REF001');
    await expect(
      page.getByRole('checkbox', { name: 'Refund ticket ' + firstTicket }),
    ).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
    const refundLink = nav.getByRole('link', { name: 'Refund', exact: true });
    if (!(await refundLink.isVisible())) await nav.getByText('Ticketing', { exact: true }).click();
    await refundLink.click();
    await page.getByRole('link', { name: 'New Refund', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New Refund', exact: true })).toBeVisible();
    await chooseOption(
      page.getByRole('combobox', { name: 'Posted receipt', exact: true }),
      posted.id,
      'REF001',
    );
    await expect(page.getByLabel('PNR', { exact: true })).toHaveValue('REF001');
    await expect(page.getByLabel('Billing type')).toHaveValue('Agent');
    await page.getByRole('checkbox', { name: 'Refund ticket ' + firstTicket, exact: true }).check();
    await expect(page.getByLabel('Tickets selected')).toHaveValue('1 / 2');
    await page.getByLabel('Entry Date', { exact: true }).fill(jan('20'));
    await page.getByLabel('RA Number').fill('SYN-RA-01');
    await page
      .getByRole('combobox', { name: 'Action', exact: true })
      .selectOption('applied', { timeout: 10000 });
    await page.getByLabel('Supplier refund date', { exact: true }).fill(jan('21'));
    await page.getByLabel('Customer refund date', { exact: true }).fill(jan('22'));
    const supplierCredit = page.getByLabel('Net supplier credit ' + firstTicket, { exact: true });
    await supplierCredit.fill('73.1234');
    await page
      .getByLabel('Eligible customer amount ' + firstTicket, { exact: true })
      .fill('100.0025');
    await expect(page.getByLabel('Supplier refund amount')).toHaveValue('73.1234');
    await expect(page.getByLabel('Customer refund amount')).toHaveValue('100.0025');
    await page.getByLabel('Confirmed payout reference').fill('Synthetic refund payout');
    await page.getByLabel('Backdate reason', { exact: true }).fill(backdateReason);
    await page
      .getByRole('combobox', { name: 'Receive From Account', exact: true })
      .selectOption(bank.id, { timeout: 10000 });
    await page
      .getByRole('combobox', { name: 'Credit Account', exact: true })
      .selectOption(cash.id, { timeout: 10000 });
    await page.getByLabel('Supplier refund note').fill('Synthetic supplier reference');
    await page.getByLabel('Customer refund note').fill('Synthetic customer reference');
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    for (const field of [
      page.getByLabel('Posted receipt', { exact: true }),
      page.getByLabel('RA Number', { exact: true }),
      page.getByRole('checkbox', { name: 'Refund ticket ' + firstTicket, exact: true }),
      page.getByRole('button', { name: 'Save Draft', exact: true }),
    ]) {
      await expect(field).toBeInViewport({ ratio: 1 });
    }
    const supplierAmount = page.getByLabel('Supplier refund amount', { exact: true });
    await supplierAmount.scrollIntoViewIfNeeded();
    await expect(supplierAmount).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('Customer refund amount', { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.screenshot({ path: testInfo.outputPath('refund-entry-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath('refund-entry-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await supplierCredit.fill('73.12345');
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
    await expect(page.getByText(/Amounts accept up to four decimal places/)).toBeVisible();
    await expect(page.getByLabel('Customer refund amount')).toHaveValue('100.0025');
    await expect(page.getByLabel('RA Number')).toHaveValue('SYN-RA-01');
    await supplierCredit.fill('73.1234');
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Refund', exact: true })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-1)?.slice('refund-'.length);
    if (!id) throw new Error('Missing saved refund ID');
    const endpoint = base + '/' + id;
    const saved = await value<TicketRefundRecord>(await maker.api(endpoint));
    expect(saved).toMatchObject({
      status: 'draft',
      version: 1,
      draft: {
        saleId: posted.id,
        tickets: [1],
        raNumber: 'SYN-RA-01',
        supplier: { amount: '73.1234', accountId: bank.id },
        customer: { amount: '100.0025', accountId: cash.id },
      },
    });
    expect((await maker.api(endpoint, 'GET', undefined, secondCompany)).status()).toBe(404);
    expect(
      (await maker.api(base, 'POST', { operationId: randomUUID(), draft: saved.draft })).status(),
    ).toBe(409);
    const invalidTicket = { ...saved.draft, tickets: [3] };
    expect(
      (await maker.api(base, 'POST', { operationId: randomUUID(), draft: invalidTicket })).status(),
    ).toBe(422);
    const options = await value<TicketRefundOptions>(await maker.api(base + '/options'));
    const otherAccount = options.receiveAccounts.find(
      (account) => !options.paymentAccounts.some((payment) => payment.id === account.id),
    );
    if (!otherAccount) throw new Error('Missing a synthetic non-cash account');
    const invalidPlan = { date: jan('20'), amount: '1.0000', accountId: otherAccount.id };
    expect(
      (
        await maker.api(base, 'POST', {
          operationId: randomUUID(),
          draft: {
            ...saved.draft,
            tickets: [2],
            supplier: invalidPlan,
            customer: invalidPlan,
          },
        })
      ).status(),
    ).toBe(422);
    const revision = {
      operationId: randomUUID(),
      expectedVersion: 1,
      draft: { ...saved.draft, raNumber: 'SYN-RA-02' },
    };
    for (const response of await Promise.all([
      maker.api(endpoint, 'PATCH', revision),
      maker.api(endpoint, 'PATCH', revision),
    ]))
      expect(await value<Outcome>(response)).toMatchObject({ id });
    expect(
      (await maker.api(endpoint, 'PATCH', { ...revision, operationId: randomUUID() })).status(),
    ).toBe(409);
    expect(
      await value<Outcome>(await maker.api(base + '/operations/' + revision.operationId)),
    ).toMatchObject({ id, outcome: 'committed' });
    await page.getByRole('link', { name: 'Data List', exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: saved.reference })).toContainText(
      '73.1234',
    );
    await page.getByLabel('Find refund').fill('SYN-RA-02');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const listed = await value<TicketRefundPage>(
      await maker.api(base + '/search', 'POST', { search: 'SYN-RA-02' }),
    );
    expect(listed.items.map((item) => item.id)).toEqual([id]);
    await page.getByRole('link', { name: saved.reference }).click();
    await expect(page.getByLabel('RA Number')).toHaveValue('SYN-RA-02');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: 'Discard Draft', exact: true }).click();
    await expect(page.getByLabel('RA Number')).toHaveValue('SYN-RA-02');
    expect((await value<TicketRefundRecord>(await maker.api(endpoint))).status).toBe('draft');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Discard Draft', exact: true }).click();
    await expect(page.getByText(/^discarded$/i)).toBeVisible();
    expect(
      (await maker.api(base, 'POST', { operationId: randomUUID(), draft: saved.draft })).status(),
    ).toBe(201);
    const after = await reports(maker, jan('31'));
    for (const key of [
      'sales',
      'collections',
      'customerReceivables',
      'outstandingPayables',
      'cashBankBalance',
    ] as const)
      expect(after[key]).toEqual(before[key]);
  } finally {
    await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
  }
});

test('Refund Compare matches current refund tickets and flags combined or missing amounts', async ({
  browser,
}) => {
  const [maker, checker, reader] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
    actor(browser, 'reader'),
  ]);
  try {
    await Promise.all([maker.stepUp(), checker.stepUp()]);
    const { customer, supplier, bank } = await lookups(maker);
    const ticket = (line: number) => '815000003941' + String(line);
    const original = sale(customer.id, supplier.id, jan('15'), ticket(1), '120', '80');
    original.pnr = 'RFC001';
    const firstLine = original.lines[0];
    if (!firstLine) throw new Error('Missing first ticket in comparison fixture');
    original.lines = Array.from({ length: 8 }, (_, index) => ({
      ...firstLine,
      issuer: '815',
      ticketNumber: ticket(index + 1),
    }));
    const posted = await postTicket(maker, checker, original);
    const date = jan('21');
    const refundPath = trade + '/refunds';
    const pending = (
      tickets: number[],
      supplierAmount?: string,
      entryDate = date,
    ): TicketRefundDraft => ({
      saleId: posted.id,
      entryDate,
      tickets,
      action: 'applied',
      supplier: { date, ...(supplierAmount && { amount: supplierAmount, accountId: bank.id }) },
      customer: { date, amount: '105.0000', accountId: bank.id },
    });
    const saveRefund = async (draft: TicketRefundDraft) =>
      value<Outcome>(await maker.api(refundPath, 'POST', { draft, operationId: randomUUID() }));
    const first = await saveRefund(pending([1], '73.1234', jan('20')));
    await value(
      await maker.api(refundPath + '/' + first.id, 'PATCH', {
        operationId: randomUUID(),
        expectedVersion: 1,
        draft: pending([1], '73.1235'),
      }),
    );
    await saveRefund(pending([2], '50'));
    await saveRefund(pending([3]));
    await saveRefund(pending([4, 5], '90'));
    const discarded = await saveRefund(pending([6], '95'));
    await value(
      await maker.api(refundPath + '/' + discarded.id + '/discard', 'POST', {
        operationId: randomUUID(),
        expectedVersion: 1,
      }),
    );
    await saveRefund(pending([7], '10'));

    const compare = refundPath + '/compare?from=' + date + '&to=' + date;
    const database = await value<TicketRefundCompareDatabase>(await maker.api(compare));
    expect(database.rows.map((row) => [row.ticketNumber, row.cost, row.amountIssue])).toEqual([
      [ticket(1), '73.1235', null],
      [ticket(2), '50.0000', null],
      [ticket(3), null, 'missing'],
      [ticket(4), null, 'combined'],
      [ticket(5), null, 'combined'],
      [ticket(7), '10.0000', null],
    ]);
    expect(database.rows[0]?.refundId).toBe(first.id);
    const priorDate = jan('20');
    expect(
      (
        await value<TicketRefundCompareDatabase>(
          await maker.api(refundPath + '/compare?from=' + priorDate + '&to=' + priorDate),
        )
      ).rows,
    ).toEqual([]);
    expect((await reader.api(compare)).status()).toBe(403);
    const otherCompany = '01937000-0000-7000-8001-000000000002';
    expect(
      (
        await value<TicketRefundCompareDatabase>(
          await maker.api(compare, 'GET', undefined, otherCompany),
        )
      ).rows,
    ).toEqual([]);

    const { page } = maker;
    const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
    const link = nav.getByRole('link', { name: 'Refund Compare', exact: true });
    if (!(await link.isVisible())) await nav.getByText('Ticketing', { exact: true }).click();
    await link.click();
    await expect(
      page.getByRole('heading', { name: 'Refund Ticket Compare', exact: true }),
    ).toBeVisible();
    await page.getByLabel('Refund entry date from').fill(date);
    await page.getByLabel('Refund entry date to').fill(date);
    await page.getByRole('button', { name: 'Load refund tickets' }).click();
    await expect(page.getByText('6 refund tickets loaded')).toBeVisible();
    const statements = [
      'Ticket Number,Supplier Refund Amount',
      ticket(1) + ',73.1235',
      ticket(2) + ',49.8888',
      ticket(3) + ',0',
      ticket(4) + ',45',
      ticket(5) + ',45',
      ticket(8) + ',20',
      ticket(9) + ',15',
      ticket(9) + ',15',
    ];
    await page.getByLabel('Source file').setInputFiles({
      name: 'refund-statement.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(statements.join('\n')),
    });
    await page.getByRole('button', { name: 'Import source' }).click();
    await expect(page.getByText('8 source rows loaded')).toBeVisible();
    await page.getByRole('button', { name: 'Compare tickets', exact: true }).click();
    const filters = page.getByRole('group', { name: 'Filter comparison results' });
    for (const label of [
      'Matched 1',
      'Cost difference 1',
      'DB only 1',
      'Source only 1',
      'Duplicate 1',
      'Amount needs review 3',
    ])
      await expect(filters.getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(page.getByText('-0.1112 source − DB', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'DB to Source', exact: true }).click();
    const dbTable = page.getByRole('table', { name: 'Database tickets' });
    await expect(dbTable.getByText(ticket(7), { exact: true })).toBeVisible();
    await expect(dbTable.getByText(ticket(1), { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Source to DB', exact: true }).click();
    await expect(dbTable.getByText('Missing from DB', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reset highlights', exact: true }).click();
    await expect(dbTable.getByText(ticket(1), { exact: true })).toBeVisible();
    await expect(dbTable.getByRole('link').first()).toHaveAttribute(
      'href',
      maker.base + '/ticketing/refund-' + first.id,
    );
    await page
      .getByRole('textbox', { name: 'Comparison notes' })
      .fill('Check combined supplier amount.');
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printRequested = 'true';
      };
    });
    await page.getByRole('button', { name: 'Print current view', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-print-requested', 'true');
    await page.emulateMedia({ media: 'print' });
    const printNotes = page.locator('.refund-compare-print-notes');
    await expect(printNotes).toHaveText('Check combined supplier amount.');
    await expect(printNotes).toBeVisible();
    await expect(page.getByText(/Refund entry dates/)).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  } finally {
    await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
  }
});

test('IUR folder delivers once, classifies parties and saves a reviewed receipt', async ({
  browser,
}) => {
  test.skip(process.env.ERP_TEST_SABRE_IUR !== '1', 'Requires the local IUR folder fixture');
  const maker = await actor(browser, 'preparer');
  try {
    await maker.page.goto(maker.base + '/ticketing');
    const panel = maker.page.getByRole('row').filter({ hasText: 'IUR001' });
    await expect(panel).toHaveCount(1);
    await expect(panel).toContainText('Cash customer');
    await expect(maker.page.getByRole('row').filter({ hasText: 'IUR002' })).toContainText('Agent');
    await expect(maker.page.getByRole('row').filter({ hasText: 'IUR003' })).toContainText(
      'Needs review',
    );
    await expect(maker.page.getByRole('row').filter({ hasText: 'IUR006' })).toContainText(
      'Needs review',
    );
    const list = await value<IurPage>(await maker.api(trade + '/iur'));
    expect(list.items.length).toBe(6);
    const row = list.items.find((item) => item.record.reference === 'IUR001');
    if (!row?.customer) throw new Error('Missing synthetic customer');
    await panel.getByRole('link', { name: 'Review IUR' }).click();
    await maker.page.getByRole('checkbox', { name: /original ticket sale/ }).check();
    await expect(maker.page.getByLabel('Billed customer')).toHaveValue(/^DEMO-DIRECT · /);
    await expect(maker.page.getByLabel('Ticket number 1', { exact: true })).toHaveValue(
      '0000012345',
    );
    const transaction = trade + '/iur/' + row.id + '/draft';
    const { supplier } = await lookups(maker);
    const today = await maker.page.getByLabel('Accounting date', { exact: true }).inputValue();
    const draft = sale(row.customer.id, supplier.id, today, '0010000012345');
    draft.pnr = 'IUR001';
    const firstLine = draft.lines[0];
    if (!firstLine) throw new Error('Missing issued ticket line in IUR fixture');
    firstLine.passenger = 'EXAMPLE/PASSENGER';
    const command = { operationId: randomUUID(), originalIssueConfirmed: true, draft };
    const emd = list.items.find((item) => item.record.transaction === 'A');
    const exchange = list.items.find((item) => item.record.warnings.includes('exchange'));
    expect(emd).toBeDefined();
    expect(exchange).toBeDefined();
    if (!emd || !exchange) throw new Error('Missing held EMD or exchange fixture');
    for (const held of [emd, exchange])
      expect(
        (await maker.api(trade + '/iur/' + held.id + '/draft', 'POST', command)).status(),
      ).toBe(422);
    const other = await value<IurPage>(
      await maker.api(trade + '/iur', 'GET', undefined, '01937000-0000-7000-8001-000000000002'),
    );
    expect(other.enabled).toBe(false);
    expect(
      (
        await maker.api(
          trade + '/iur/' + row.id,
          'GET',
          undefined,
          '01937000-0000-7000-8001-000000000002',
        )
      ).status(),
    ).toBe(403);
    await maker.stepUp();
    const otherCustomer = list.items.find((item) => item.customer?.kind === 'agent')?.customer;
    expect(otherCustomer).toBeTruthy();
    if (!otherCustomer) throw new Error('Missing agent in IUR fixture');
    const wrongBillTo = { ...command, draft: { ...draft, customerId: otherCustomer.id } };
    expect((await maker.api(transaction, 'POST', wrongBillTo)).status()).toBe(422);
    const saved = await Promise.all([
      maker.api(transaction, 'POST', command),
      maker.api(transaction, 'POST', command),
    ]);
    const first = await value<Outcome>(saved[0]);
    expect((await value<Outcome>(saved[1])).id).toBe(first.id);
    const duplicate = { operationId: randomUUID(), draft };
    expect((await maker.api(trade + '/documents', 'POST', duplicate)).status()).toBe(409);
    await maker.page.goto(maker.base + '/ticketing');
    await expect(panel.getByRole('link', { name: 'Open receipt' })).toBeVisible();
    await panel.getByRole('link', { name: 'Open receipt' }).click();
    await expect(maker.page.getByText('IUR001', { exact: true }).first()).toBeVisible();
    const receiptSource = await createSaleSource(maker, 'IUR-DESK', 'Synthetic issuing desk');
    await maker.page.goto(maker.base + '/ticketing');
    await maker.page
      .getByRole('row')
      .filter({ hasText: 'IUR002' })
      .getByRole('link', { name: 'Review IUR' })
      .click();
    await maker.page.getByRole('checkbox', { name: /original ticket sale/ }).check();
    await chooseOption(maker.page.getByRole('combobox', { name: 'Issuing branch', exact: true }), {
      label: 'KUL-HQ - Kuala Lumpur HQ (Synthetic)',
    });
    await expect(maker.page.getByLabel('Billed customer')).toBeDisabled();
    await chooseOption(maker.page.getByLabel('Source', { exact: true }), receiptSource);
    for (const [label, amount] of Object.entries({
      'Ticket number 1': '0010000012346',
      'Supplier cost 1': '75',
      'Selling amount 1': '85',
      Sector: 'KUL-BKI',
      'Accounting date': today,
      'Travel date': today,
    }))
      await maker.page.getByLabel(label, { exact: true }).fill(amount);
    await maker.page.getByRole('button', { name: 'Check details', exact: true }).click();
    await expect(maker.page.getByText('Receipt details checked', { exact: true })).toBeVisible();
    await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await confirmSaleSettlement(maker.page, 'SYN-IUR-AGENT', supplier.id);
    await expect(
      maker.page.getByRole('heading', { name: 'Ticket sale', exact: true }),
    ).toBeVisible();
    await expect(maker.page.getByText('IUR002', { exact: true })).toBeVisible();
    await maker.page.goto(maker.base + '/ticketing');
    const register = maker.page.getByRole('table', { name: 'Sale receipts' });
    await expect(register.getByText('IUR001', { exact: true })).toBeVisible();
    await expect(register.getByText('IUR002', { exact: true })).toBeVisible();
  } finally {
    await maker.context.close();
  }
});

const ensFixtureNotification = (reference: string, message = randomUUID(), owner = 'T9ST') => `
    <s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:eb="http://www.ebxml.org/namespaces/messageHeader"
      xmlns:swse="http://wse.sabre.com/eventing" xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing"
      xmlns:wse="http://schemas.xmlsoap.org/ws/2004/08/eventing">
      <s:Header><eb:MessageHeader><wse:MySubscription>T9ST</wse:MySubscription>
        <swse:EventTopic>WSE.QUEUE.CCC.PNRCHNG</swse:EventTopic></eb:MessageHeader>
        <wsa:Action>http://wse.sabre.com/EventSource/notification</wsa:Action>
        <wsa:MessageID>wsev1-${message}</wsa:MessageID>
        <wse:Identifier>01937000-0000-7000-8005-000000000101</wse:Identifier>
      </s:Header><s:Body><swse:CCC.PNRCHNG><swse:OWNPCC>${owner}</swse:OWNPCC>
        <swse:Locator>${reference}</swse:Locator></swse:CCC.PNRCHNG></s:Body>
    </s:Envelope>`;

test('one issued ticket stays posted once across manual, ENS, known reference and IUR intake', async ({
  browser,
}) => {
  test.skip(
    process.env.ERP_TEST_SABRE_ENS !== '1' || process.env.ERP_TEST_SABRE_IUR !== '1',
    'Requires both local feed fixtures',
  );
  const maker = await actor(browser, 'preparer'),
    checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const iur = async () => value<IurPage>(await maker.api(trade + '/iur'));
    await expect
      .poll(async () => (await iur()).items.some((i) => i.record.reference === 'IUR001'))
      .toBe(true);
    const file = (await iur()).items.find((i) => i.record.reference === 'IUR001');
    if (!file?.customer) throw Error('Missing synthetic original issue');
    const { supplier } = await lookups(maker);
    const draft = sale(file.customer.id, supplier.id, jan('24'), '0010000012345', '100', '80');
    draft.pnr = 'IUR001';
    const line = draft.lines[0];
    if (!line) throw Error('Missing issued ticket line');
    line.passenger = 'EXAMPLE/PASSENGER';
    const original = await postTicket(maker, checker, draft);
    const index = async () =>
      value<SabreIndex>(await maker.api(trade + '/sabre/search', 'POST', {}));
    const connection = (await index()).capabilities.connection;
    if (!connection) throw Error('Synthetic connection missing');
    const controlKey = process.env.ERP_BROWSER_CONTROL_KEY;
    if (!controlKey) throw Error('Missing ENS fixture key');
    const response = await maker.context.request.post('/api/sabre/ens/' + controlKey, {
      headers: { 'content-type': 'text/xml' },
      data: ensFixtureNotification('IUR001'),
    });
    expect(response.status()).toBe(202);
    await expect
      .poll(async () => (await index()).items.some((o) => o.reference === 'IUR001'))
      .toBe(true);
    const observed = (await index()).items.find((o) => o.reference === 'IUR001');
    if (!observed) throw Error('Missing ENS observation');
    const known = await value<SabreObservation>(
      await maker.api(trade + '/sabre/retrieve', 'POST', {
        connectionId: connection.id,
        pcc: connection.pcc,
        kind: 'booking',
        reference: 'IUR001',
      }),
    );
    for (const id of new Set([observed.id, known.id])) {
      const path = trade + '/sabre/' + id;
      const detail = await value<{
        candidates: { id: string; exact: boolean }[];
        linkedSaleId: string | null;
      }>(await maker.api(path));
      if (detail.linkedSaleId !== original.id) {
        expect(detail.candidates).toContainEqual(
          expect.objectContaining({ id: original.id, exact: true }),
        );
        await value(await maker.api(path + '/link', 'POST', { documentId: original.id }));
      }
      expect((await value<SabreObservation>(await maker.api(path))).linkedSaleId).toBe(original.id);
    }
    const duplicate = await maker.api(trade + '/iur/' + file.id + '/draft', 'POST', {
      operationId: randomUUID(),
      originalIssueConfirmed: true,
      draft,
    });
    expect(duplicate.status()).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: 'SABRE_DUPLICATE_CANDIDATE' });
    expect(await reports(maker, jan('24'))).toMatchObject({
      sales: { count: 1, amount: '100.0000' },
      customerReceivables: '100.0000',
      outstandingPayables: '80.0000',
    });
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('Sabre PCC notification verifies tickets and classifies cash and agent customers', async ({
  browser,
}) => {
  test.skip(
    process.env.ERP_TEST_SABRE_ENS !== '1',
    'Requires the isolated Sabre ENS relay fixture',
  );
  const maker = await actor(browser, 'preparer');
  const controlKey = process.env.ERP_BROWSER_CONTROL_KEY;
  if (!controlKey) throw new Error('ENS fixture control key missing');
  const callback = '/api/sabre/ens/' + controlKey;
  const payload = ensFixtureNotification;
  const send = (xml: string, path = callback) =>
    maker.context.request.post(path, {
      headers: { 'content-type': 'text/xml' },
      data: xml,
    });
  try {
    expect((await maker.context.request.get(callback)).status()).toBe(202);
    expect((await send(payload('ENDIR1'), '/api/sabre/ens/' + '0'.repeat(64))).status()).toBe(404);
    expect((await send(payload('ENDIR1', randomUUID(), 'FAKE'))).status()).toBe(403);
    expect((await send('<!DOCTYPE x><x/>')).status()).toBe(400);
    const { page } = maker;
    await page.goto(maker.base + '/ticketing');
    await expect(page.getByRole('heading', { name: 'New Sabre sales to review' })).toHaveCount(0);
    const receiptCount = page.getByText(/Total receipts/).locator('b');
    await expect(receiptCount).toHaveText(/^\d+$/);
    const beforeIntake = await receiptCount.innerText();
    const original = payload('ENDIR1');
    for (const xml of [
      original,
      original,
      payload('ENDIR1'),
      payload('ENAGT1'),
      payload('ENUNK1'),
      payload('NOTKT1'),
    ])
      expect((await send(xml)).status()).toBe(202);
    const cash = page.getByRole('row').filter({ hasText: 'ENDIR1' });
    await expect(cash).toHaveCount(1);
    await expect(cash).toContainText('Cash customer');
    await expect(cash).toContainText('DEMO-DIRECT');
    await expect(page.getByRole('row').filter({ hasText: 'ENAGT1' })).toContainText('Agent');
    await expect(page.getByRole('row').filter({ hasText: 'ENAGT1' })).toContainText('DEMO-AGENT');
    await expect(page.getByRole('row').filter({ hasText: 'ENUNK1' })).toContainText('Needs review');
    await expect(page.getByRole('row').filter({ hasText: 'NOTKT1' })).toHaveCount(0);
    await expect(receiptCount).toHaveText(beforeIntake);

    await cash.getByRole('link', { name: 'Review Sabre sale' }).click();
    await expect(page.getByRole('heading', { name: 'Review ENDIR1' })).toBeVisible();
    await page.getByRole('link', { name: 'Review in New Receipt' }).click();
    await expect(page.getByLabel('Billed customer')).toHaveValue(/^DEMO-DIRECT · /);
    await expect(page.getByLabel('Selling amount 1')).toHaveValue('');
  } finally {
    await maker.context.close();
  }
});

test('Ticket Compare reconciles posted costs and source files in both directions', async ({
  browser,
}, testInfo) => {
  const [maker, checker, reader] = await Promise.all([
    actor(browser, 'preparer'),
    actor(browser, 'checker'),
    actor(browser, 'reader'),
  ]);
  await Promise.all([maker.stepUp(), checker.stepUp()]);
  const { customer, supplier } = await lookups(maker);
  const date = jan('26');
  const [matched, difference, dbOnly, draftOnly, sourceOnly, duplicate] = [
    '0000000020011',
    '0000000020012',
    '0000000020013',
    '0000000020014',
    '0000000020015',
    '0000000020016',
  ] as const;
  const master = await value<Outcome>(
    await maker.api(trade + '/masters', 'POST', {
      operationId: randomUUID(),
      kind: 'source',
      code: 'COMPARE-TEST',
      name: 'Comparison partner',
    }),
  );
  const original = sale(customer.id, supplier.id, date, matched, '100', '80.0200');
  const [detail] = original.lines;
  if (!detail) throw new Error('Missing synthetic ticket line.');
  await postTicket(maker, checker, {
    ...original,
    sourceId: master.id,
    lines: [
      detail,
      { ...detail, ticketNumber: difference, cost: '80.0200' },
      { ...detail, ticketNumber: dbOnly },
    ],
  });
  await postTicket(
    maker,
    checker,
    sale(customer.id, supplier.id, date, '0000000020017', '100', '80'),
  );
  await draftTicket(maker, sale(customer.id, supplier.id, date, draftOnly, '100', '80'));
  const query = '/compare?from=' + date + '&to=' + date;
  expect((await reader.api(trade + query)).status()).toBe(403);
  expect((await reader.api(trade + '/compare/sources?from=' + date + '&to=' + date)).status()).toBe(
    403,
  );
  const choices = await value<{ key: string }[]>(
    await maker.api(trade + '/compare/sources?from=' + date + '&to=' + date),
  );
  expect(choices.map((choice) => choice.key)).toEqual(
    expect.arrayContaining(['master:' + master.id, 'legacy:Synthetic booking desk']),
  );
  const { rows, currency } = await value<TicketCompareDatabase>(
    await maker.api(trade + query + '&source=master:' + master.id),
  );
  expect(currency).toBe('MYR');
  expect(rows.map((row) => [row.ticketNumber, row.cost])).toEqual([
    [matched, '80.0200'],
    [difference, '80.0200'],
    [dbOnly, '80.0200'],
  ]);
  const allPosted = await value<TicketCompareDatabase>(await maker.api(trade + query));
  expect(allPosted.rows.map((row) => row.ticketNumber)).toEqual([
    matched,
    difference,
    dbOnly,
    '0000000020017',
  ]);
  const legacy = await value<TicketCompareDatabase>(
    await maker.api(trade + query + '&source=legacy:Synthetic%20booking%20desk'),
  );
  expect(legacy.rows.map((row) => row.ticketNumber)).toEqual(['0000000020017']);
  const companies = await maker.page
    .getByLabel('Legal company')
    .locator('option')
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value.split('/').at(-1)),
    );
  const second = companies.find((id) => id && id !== maker.company);
  if (!second) throw new Error('Missing second synthetic company.');
  const scoped = await value<TicketCompareDatabase>(
    await maker.api(trade + query, 'GET', undefined, second),
  );
  expect(scoped.rows).toEqual([]);
  const registerFilter = { from: date, to: date, category: 'adult', carrier: 'MH' };
  const restrictedRegister = await value<TicketSaleRegister>(
    await reader.api(trade + '/sales-register', 'POST', registerFilter),
  );
  expect(restrictedRegister).toMatchObject({ total: 0, items: [] });
  const otherRegister = await value<TicketSaleRegister>(
    await maker.api(trade + '/sales-register', 'POST', registerFilter, second),
  );
  expect(otherRegister).toMatchObject({ total: 0, items: [] });

  const { page } = maker;
  const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
  const compareLink = nav.getByRole('link', { name: 'Compare', exact: true });
  if (!(await compareLink.isVisible())) await nav.getByText('Ticketing', { exact: true }).click();
  await compareLink.click();
  await expect(page.getByRole('heading', { name: 'Ticket Compare', exact: true })).toBeVisible();
  await page.getByLabel('Accounting date from').fill(date);
  await page.getByLabel('Accounting date to').fill(date);
  await chooseOption(
    page.getByRole('combobox', { name: 'Source', exact: true }),
    'master:' + master.id,
  );
  await page.getByRole('button', { name: 'Load posted tickets' }).click();
  await expect(page.getByText('3 posted tickets loaded')).toBeVisible();

  const upload = page.getByLabel('Source file');
  const importFile = page.getByRole('button', { name: 'Import source' });
  const compare = page.getByRole('button', { name: 'Compare tickets' });
  await upload.setInputFiles({
    name: 'supplier.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'Ticket Number,Cost Price,Currency',
        matched + ',80.02,MYR',
        difference + ',80.0301,MYR',
        sourceOnly + ',90,MYR',
        duplicate + ',80,MYR',
        duplicate + ',81,MYR',
      ].join('\n'),
    ),
  });
  await importFile.click();
  await expect(page.getByText('5 source rows loaded')).toBeVisible();
  await compare.click();
  const filters = page.getByRole('group', { name: 'Filter comparison results' });
  for (const label of ['Matched', 'Cost difference', 'DB only', 'Source only', 'Duplicate'])
    await expect(filters.getByRole('button', { name: label + ' 1', exact: true })).toBeVisible();
  await expect(page.getByText('0.0101 source − DB')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('ticket-compare.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Ticket Compare', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 960 });
  await filters.getByRole('button', { name: 'Source only 1' }).click();
  await expect(
    page.getByRole('table', { name: 'Database tickets' }).getByText('Missing from DB'),
  ).toBeVisible();
  await expect(
    page.getByRole('table', { name: 'Source tickets' }).getByText(sourceOnly),
  ).toBeVisible();

  await upload.setInputFiles(join(__dirname, 'fixtures/ticket-compare.xlsx'));
  await page.getByLabel(/Worksheet name/).fill('Ticket costs');
  await importFile.click();
  await expect(page.getByText('1 source row loaded')).toBeVisible();
  await compare.click();
  await expect(filters.getByRole('button', { name: 'Matched 1' })).toBeVisible();

  await upload.setInputFiles({
    name: 'supplier.pdf',
    mimeType: 'application/pdf',
    buffer: ticketSourcePdf(matched),
  });
  await page.getByLabel('First PDF page').fill('2');
  await page.getByLabel('Last PDF page').fill('3');
  await importFile.click();
  await expect(page.getByText('Enter a page range within this 2-page PDF.')).toBeVisible();
  await page.getByLabel('Last PDF page').fill('2');
  await importFile.click();
  await expect(page.getByText('1 source row loaded')).toBeVisible();
  await compare.click();
  await expect(filters.getByRole('button', { name: 'Matched 1' })).toBeVisible();

  await page.getByRole('radio', { name: 'Paste rows' }).check();
  await page.getByLabel('Ticket rows').fill('Ticket Number,Cost Price\n' + matched + ',1,000.00');
  await page.getByRole('button', { name: 'Load pasted rows' }).click();
  await expect(
    page.getByText('quote amounts that contain a delimiter', { exact: false }),
  ).toBeVisible();
  await expect(compare).toBeDisabled();
  await page.getByLabel('Ticket rows').fill('Ticket Number,Cost Price\n' + matched + ',USD 80.02');
  await page.getByRole('button', { name: 'Load pasted rows' }).click();
  await expect(page.getByText('The source cost must be in MYR.', { exact: false })).toBeVisible();
  await expect(compare).toBeDisabled();
  await page
    .getByLabel('Ticket rows')
    .fill(matched.slice(0, 3) + '-' + matched.slice(3) + '\t80.0200');
  await page.getByRole('button', { name: 'Load pasted rows' }).click();
  await expect(page.getByText('1 source row loaded')).toBeVisible();
  await compare.click();
  await expect(filters.getByRole('button', { name: 'Matched 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset data' }).click();
  await expect(compare).toBeDisabled();
  await expect(filters).toHaveCount(0);
  await Promise.all([maker.context.close(), checker.context.close(), reader.context.close()]);
});

test('daily operator register and full print use persisted scope on every page', async ({
  browser,
}, info) => {
  test.skip(
    process.env.ERP_TEST_DAILY_OPERATIONS !== '1',
    'Requires the isolated operator fixture',
  );
  test.setTimeout(250_000);
  const a = await actor(browser, 'operator-a'),
    b = await actor(browser, 'operator-b'),
    other = await actor(browser, 'outside'),
    reviewer = await actor(browser, 'checker');
  try {
    await Promise.all([a.stepUp(), b.stepUp(), reviewer.stepUp()]);
    const { customer, supplier } = await lookups(a);
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kuala_Lumpur',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const draft = (index: number, pnr: string) => ({
      ...sale(customer.id, supplier.id, day, String(index).padStart(13, '0'), '12', '8'),
      pnr,
      travelDate: day,
    });
    const hidden = await draftTicket(b, {
      ...draft(901, 'PRIVATE'),
      accountingDate: jan('20'),
      businessDate: jan('20'),
      travelDate: jan('28'),
    });
    const filter = { pnr: 'DAILY1' };
    const ids: string[] = [];
    for (let i = 1; i <= 101; i++) ids.push((await draftTicket(a, draft(i, 'DAILY1'))).id);
    const register = async (user: Actor, input: object) =>
      value<TicketSaleRegister>(await user.api(trade + '/sales-register', 'POST', input));
    expect((await register(a, {})).total).toBe(101);
    expect((await register(b, {})).total).toBe(1);
    expect((await register(a, { pnr: 'PRIVATE' })).total).toBe(0);
    const invalidFilter = await a.api(trade + '/sales-register', 'POST', { preparer: hidden.id });
    expect(invalidFilter.status()).toBe(422);
    expect(await invalidFilter.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    const privateDraft = await a.api(trade + '/documents/' + hidden.id);
    expect(privateDraft.status()).toBe(404);
    expect(await privateDraft.json()).toMatchObject({ code: 'TICKET_NOT_FOUND' });
    expect(await privateDraft.json()).not.toHaveProperty('draft');
    const ownId = ids[0];
    if (!ownId) throw Error('Missing operator receipt');
    const foreign = await other.api(trade + '/documents/' + ownId, 'GET', undefined, a.company);
    expect(foreign.status()).toBe(403);
    expect(await foreign.json()).toMatchObject({ code: 'UNAUTHORISED_COMPANY_SCOPE' });
    expect(await foreign.json()).not.toHaveProperty('draft');
    expect(
      (await value<{ items: unknown[] }>(await a.api(trade + '/documents?search=PRIVATE'))).items,
    ).toHaveLength(0);
    expect((await reviewer.api(trade + '/documents/' + hidden.id)).status()).toBe(404);
    const selected = await register(a, {
      ...filter,
      sector: 'KUL-BKI',
      ticket: '0000000000101',
      category: 'adult',
      status: 'draft',
    });
    expect(selected.items.map((item) => item.id)).toEqual([ids[100]]);
    const page = a.page;
    await page.goto(a.base + '/ticketing');
    const user = page.getByRole('checkbox', { name: 'Filter by User' });
    await expect(user).toBeChecked();
    await expect(user).toBeDisabled();
    await expect(
      page.getByRole('table', { name: 'Sale receipts' }).locator('tbody tr'),
    ).toHaveCount(50);
    await expect(page.getByLabel('PNR', { exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'More filters', exact: true }).click();
    await page.getByLabel('Filter by PNR').check();
    await page.getByLabel('PNR', { exact: true }).fill('PRIVATE');
    await page.getByRole('button', { name: 'List View', exact: true }).click();
    await expect(page.getByText('No receipts match these filters')).toBeVisible();
    await expect(page.getByLabel('Applied filters')).toContainText('PRIVATE');
    await page.getByLabel('Filter by PNR').uncheck();
    await page.getByRole('button', { name: 'List View', exact: true }).click();
    await expect(
      page.getByRole('table', { name: 'Sale receipts' }).locator('tbody tr'),
    ).toHaveCount(50);
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(user).toBeDisabled();
    await page.screenshot({ path: info.outputPath('locked-user-register.png'), fullPage: true });
    const filterInputs = [
      ['Sector', 'sector', 'NO-MATCH'],
      ['Carrier', 'carrier', 'ZZ'],
      ['Source', 'source', 'Absent desk'],
      ['Flight', 'flight', 'ZZ901'],
      ['Phone', 'phone', '99999998231'],
      ['Ticket', 'ticket', '9999999999999'],
      ['Passenger type', 'category', 'infant'],
      ['Status', 'status', 'cancelled'],
      ['Agent / customer', 'customerId', customer.id],
    ] as const;
    await page.getByRole('button', { name: 'More filters', exact: true }).click();
    for (const [label, key, example] of filterInputs) {
      const activation = page.getByLabel('Filter by ' + label, { exact: true });
      await activation.check();
      const field = page.getByLabel(label, { exact: true });
      if (['category', 'status', 'customerId'].includes(key)) await chooseOption(field, example);
      else await field.fill(example);
      const run = async () => {
        const [request] = await Promise.all([
          page.waitForRequest(
            (req) => req.method() === 'POST' && req.url().includes('/sales-register'),
          ),
          page.getByRole('button', { name: 'List View', exact: true }).click(),
        ]);
        return request.postDataJSON() as Record<string, unknown>;
      };
      expect(await run()).toHaveProperty(key, example);
      if (key === 'customerId')
        await expect(
          page.getByRole('table', { name: 'Sale receipts' }).locator('tbody tr'),
        ).toHaveCount(50);
      else await expect(page.getByText('No receipts match these filters')).toBeVisible();
      await activation.uncheck();
      expect(await run()).not.toHaveProperty(key);
      await expect(
        page.getByRole('table', { name: 'Sale receipts' }).locator('tbody tr'),
      ).toHaveCount(50);
    }
    const combined = await register(a, {
      from: day,
      to: day,
      sector: 'KUL-BKI',
      carrier: 'MH',
      source: 'Synthetic booking desk',
      pnr: 'DAILY1',
      customerId: customer.id,
      category: 'adult',
      status: 'draft',
      ticket: '0000000000001',
    });
    expect(combined.items.map((row) => row.id)).toEqual([ownId]);
    await page.evaluate(() => {
      window.print = () => {
        const rows = [...document.querySelectorAll('.sale-register table tbody tr')];
        document.body.dataset.printCount = String(rows.length);
        document.body.dataset.privateRows = String(
          rows.filter((x) => x.textContent.includes('PRIVATE')).length,
        );
      };
    });
    for (const label of ['List Print · all matches', 'List Details Print · all matches']) {
      await page.locator('body').evaluate((el) => {
        delete el.dataset.printCount;
      });
      await page.getByRole('button', { name: 'Print', exact: true }).click();
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(page.locator('body')).toHaveAttribute('data-print-count', '101');
      await expect(page.locator('body')).toHaveAttribute('data-private-rows', '0');
    }
    await b
      .api(trade + '/documents/' + hidden.id + '/submit', 'POST', {
        operationId: randomUUID(),
        expectedVersion: 1,
      })
      .then(value);
    expect((await reviewer.api(trade + '/documents/' + hidden.id)).ok()).toBe(true);
    const limited = await actor(browser, 'limited-reviewer');
    try {
      const result = await value<TicketDetail>(
        await limited.api(trade + '/documents/' + hidden.id),
      );
      if (result.draft.kind !== 'sale') throw Error('Expected submitted sale');
      expect(result.draft.lines[0]).not.toHaveProperty('cost');
      expect(result.draft.lines[0]).not.toHaveProperty('supplierTax');
      expect(result.document).not.toHaveProperty('supplierAmount');
      const exportRows = await register(limited, { pnr: 'PRIVATE' });
      expect(exportRows.total).toBe(1);
      expect(exportRows.items[0]?.tickets).toHaveLength(1);
      expect(exportRows.items[0]?.tickets[0]?.cost).toBeNull();
      expect(exportRows.items[0]?.cost).toBeNull();
      expect(exportRows.items[0]?.contactPhone ?? null).toBeNull();
    } finally {
      await limited.context.close();
    }
    expect((await a.api(trade + '/documents/' + hidden.id)).status()).toBe(404);
    await writeFile(
      info.outputPath('operator-evidence.json'),
      JSON.stringify({
        ownCount: 101,
        otherMakerCount: 1,
        printedRows: [101, 101],
        foreignPrinted: 0,
        reviewerDraft: 404,
        reviewerSubmitted: 200,
        forgedFilterRejected: true,
      }),
    );
    if (process.env.ERP_TEST_DAILY_OUTAGE === '1') {
      const port = parseInt(process.env.ERP_DEMO_PORT ?? '3417', 10) + 1;
      const stop = await a.context.request.post(
        'http://127.0.0.1:' + String(port) + '/stop-database',
        { headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' } },
      );
      expect(stop.status()).toBe(204);
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(page.getByRole('table', { name: 'Sale receipts' })).toHaveCount(0, {
        timeout: 45_000,
      });
      await expect(
        page.getByText(/service unavailable|temporarily unavailable/i).first(),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath('dependency-unavailable.png') });
    }
  } finally {
    await Promise.all([a, b, other, reviewer].map((x) => x.context.close()));
  }
});

test('daily navigation inventory visits every sidebar destination', async ({ browser }, info) => {
  test.skip(
    process.env.ERP_TEST_DAILY_OPERATIONS !== '1',
    'Requires the isolated operator fixture',
  );
  test.setTimeout(240_000);
  const developer = await actor(browser, 'developer');
  try {
    await developer.stepUp();
    await developer.page.goto(developer.base);
    const nav = developer.page.getByRole('navigation', { name: 'Accounting navigation' });
    await expect(nav.getByRole('link').first()).toBeVisible();
    await expect.poll(() => nav.locator('a[href]').count()).toBeGreaterThan(39);
    const links = await nav.locator('a[href]').evaluateAll((nodes) =>
      nodes.map((el) => ({
        label: el.textContent.trim(),
        href: el.getAttribute('href') ?? '',
      })),
    );
    const inventory = [];
    for (const link of links) {
      const url = new URL(link.href, origin);
      if (url.origin !== origin || !url.pathname.startsWith('/workspace/')) continue;
      const previous = new URL(developer.page.url());
      const response = await developer.page.goto(link.href);
      const sameDocument = Boolean(url.hash && previous.pathname === url.pathname);
      if (response) expect(response.status()).toBe(200);
      else expect(sameDocument).toBe(true);
      await developer.page.locator('main h1,main h2').first().waitFor();
      if (url.hash) {
        const target = developer.page.locator(url.hash);
        await expect(target).toHaveCount(1);
        await expect(target).toBeInViewport();
      }
      const main = developer.page.locator('main').last();
      inventory.push({
        screen: link.label,
        route: url.pathname.split('/').slice(4).join('/') || '/',
        http: response?.status(),
        headings: (await main.locator('h1,h2,h3').allTextContents()).slice(0, 14),
        actions: (await main.locator('button').allTextContents())
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 25),
      });
    }
    expect(inventory.length).toBeGreaterThan(39);
    await writeFile(info.outputPath('navigation.json'), JSON.stringify(inventory, null, 2));
  } finally {
    await developer.context.close();
  }
});

test('operational handoff through posted receipt and supplier payment screens', async ({
  browser,
}, info) => {
  test.skip(
    process.env.ERP_TEST_HANDOFF !== '1',
    'Requires separate synthetic operational identities',
  );
  test.setTimeout(250000);
  const [a, b, c, d, supervisor, checker, finance] = await Promise.all([
    actor(browser, 'operator-a'),
    actor(browser, 'operator-b'),
    actor(browser, 'cashier-c'),
    actor(browser, 'accounts-d'),
    actor(browser, 'supervisor'),
    actor(browser, 'checker'),
    actor(browser, 'preparer'),
  ]);
  try {
    for (const staff of [a, b, c, d, supervisor, checker, finance])
      staff.page.setDefaultTimeout(15000);
    await Promise.all([a, c, d, checker, finance].map((x) => x.stepUp()));
    const { customer, supplier, cash, bank } = await lookups(a);
    const payments = [
      { method: 'cash', accountId: cash.id, currency: 'MYR', amount: '400', valueDate: jan('20') },
      {
        method: 'bank',
        accountId: bank.id,
        currency: 'MYR',
        amount: '300',
        valueDate: jan('20'),
        reference: 'HANDOFF-300',
      },
    ];
    const sold = await value<Outcome>(
      await a.api(trade + '/documents', 'POST', {
        operationId: randomUUID(),
        draft: sale(customer.id, supplier.id, jan('20'), '0010000948201', '1200', '1000'),
        collectionPlan: { payer: 'Synthetic handoff payer', payments },
      }),
    );
    const sign = async (staff: Actor, id: string) => {
      const version = await approveTicket(staff, checker, id, 1, 'approver');
      const result = await value<Outcome>(
        await checker.api(trade + '/documents/' + id + '/post', 'POST', {
          operationId: randomUUID(),
          expectedVersion: version,
        }),
      );
      expect(result.journalId).toBeTruthy();
    };
    const shot = async (staff: Actor, name: string) => {
      await staff.page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      return staff.page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true });
    };
    const showRegister = async (staff: Actor, wide: boolean) => {
      const page = staff.page;
      await page.goto(staff.base + '/ticketing');
      const filter = page.getByLabel('Filter by User');
      if (wide) {
        await expect(filter).toBeEnabled();
        await filter.uncheck();
      } else {
        await expect(filter).toBeChecked();
        await expect(filter).toBeDisabled();
      }
      await page.getByRole('checkbox', { name: 'Entry date', exact: true }).check();
      await page.getByLabel('Entry date from').fill(jan('20'));
      await page.getByLabel('Entry date to').fill(jan('20'));
      await page.getByRole('button', { name: 'List View', exact: true }).click();
      await expect(page.getByRole('table', { name: 'Sale receipts' })).toContainText('DEMO98');
      await shot(staff, wide ? 'supervisor-register' : 'operator-locked-populated-register');
    };
    await showRegister(a, false);
    const restricted = b.page.waitForResponse(
      (r) => r.url().includes('/documents/' + sold.id) && r.status() === 404,
    );
    await b.page.goto(b.base + '/ticketing/' + sold.id);
    expect(await (await restricted).json()).toMatchObject({ code: 'TICKET_NOT_FOUND' });
    await expect(b.page.getByText('Synthetic Traveller', { exact: true })).toHaveCount(0);
    await shot(b, 'restricted-detail');
    await sign(a, sold.id);
    await showRegister(supervisor, true);
    const openSavedPlan = async () => {
      await c.page.goto(c.base + '/ticketing/new-receipt');
      await chooseOption(c.page.getByLabel('Billed customer'), customer.id);
      await chooseOption(c.page.getByLabel('Open document 1'), sold.id);
      await c.page.getByRole('button', { name: 'Use saved payer and payment rows' }).click();
      await openReceiptVoucherOptions(c.page);
      for (const label of ['Accounting date', 'Payment date', 'Value date 1', 'Value date 2'])
        await c.page.getByLabel(label, { exact: true }).fill(jan('21'));
      await c.page.getByLabel('Backdate reason').fill(backdateReason);
      await expect(c.page.getByLabel('Actual payer')).toHaveValue('Synthetic handoff payer');
      await expect(c.page.getByLabel('Payment amount 2')).toHaveValue(/^300(?:\.0+)?$/);
    };
    const saveDraft = async (staff: Actor) => {
      await staff.page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await staff.page.waitForURL(/\/[a-f0-9-]{36}$/, { timeout: 15000 });
      const id = new URL(staff.page.url()).pathname.split('/').at(-1);
      if (!id) throw Error('Missing saved draft identity');
      return id;
    };
    const save = async (staff: Actor) => {
      const id = await saveDraft(staff);
      await sign(staff, id);
      return id;
    };
    await openSavedPlan();
    const cancelledVoucher = await saveDraft(c);
    c.page.once('dialog', (dialog) => dialog.accept());
    await c.page.getByRole('button', { name: 'Cancel document', exact: true }).click();
    await expect
      .poll(async () => {
        const saleDetail = await value<{ collectionPlan: { hasActiveVoucher: boolean } }>(
          await a.api(trade + '/documents/' + sold.id),
        );
        return saleDetail.collectionPlan.hasActiveVoucher;
      })
      .toBe(false);
    await openSavedPlan();
    await shot(c, 'cashier-split');
    const replacementVoucher = await saveDraft(c);
    expect(replacementVoucher).not.toBe(cancelledVoucher);
    const source = await value<{ originalCollectionPlan: { payer: string } }>(
      await c.api(trade + '/documents/' + replacementVoucher),
    );
    expect(source.originalCollectionPlan.payer).toBe('Synthetic handoff payer');
    await sign(c, replacementVoucher);
    const balance = await draftTicket(c, voucher(customer.id, bank.id, jan('22'), sold.id, '500'));
    await sign(c, balance.id);
    await finance.page.goto(finance.base + '/contra-vouchers/new');
    await finance.page.getByLabel('Date', { exact: true }).fill(jan('23'));
    await finance.page.getByLabel('Backdate reason').fill(backdateReason);
    const account = finance.page.getByRole('combobox', { name: 'Account', exact: true });
    for (const [code, id, side] of [
      ['1111', bank.id, 'Debit amount'],
      ['1011', cash.id, 'Credit amount'],
    ] as const) {
      await finance.page.getByLabel('Account', { exact: true }).fill(code);
      await chooseOption(account, id);
      await finance.page
        .getByLabel('Details', { exact: true })
        .fill('Cash desk transfer to settlement bank');
      await finance.page.getByLabel(side).fill('200');
      await finance.page.getByRole('button', { name: 'Add line' }).click();
    }
    await finance.page.getByRole('button', { name: 'Save draft' }).click();
    await finance.page.getByRole('button', { name: 'Submit journal' }).click();
    await expect(
      finance.page.getByText('Awaiting approval', { exact: true }).first(),
    ).toBeVisible();
    await checker.page.goto(finance.page.url());
    await checker.page.getByRole('button', { name: 'Generate review' }).click();
    await checker.page.getByLabel('Nominated executor').selectOption('approver');
    await checker.page.getByRole('button', { name: 'Approve journal', exact: true }).click();
    await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
    await expect(checker.page.getByText(/^Posted as /)).toBeVisible();

    for (const [day, amount] of [
      ['24', '400'],
      ['25', '600'],
    ] as const) {
      await d.page.goto(d.base);
      const nav = d.page.getByRole('navigation', { name: 'Accounting navigation' });
      const supplierLink = nav.getByRole('link', { name: 'Supplier payments', exact: true });
      if (!(await supplierLink.isVisible()))
        await nav.getByText('Expenses', { exact: true }).click();
      await supplierLink.click();
      await d.page.getByRole('link', { name: 'New supplier payment' }).click();
      await chooseOption(
        d.page.getByRole('combobox', { name: 'Supplier', exact: true }),
        supplier.id,
      );
      await d.page.getByLabel('Accounting date').fill(jan(day));
      await d.page.getByLabel('Payment date').fill(jan(day));
      await d.page.getByLabel('Backdate reason').fill(backdateReason);
      await d.page
        .getByRole('combobox', { name: 'Funding account', exact: true })
        .selectOption(bank.id);
      await d.page.getByLabel('Payment reference').fill('HANDOFF-' + amount);
      await d.page.getByLabel('Payment Amount').fill(amount);
      await d.page.getByLabel(/^Allocate T[RS]-/).fill(amount);
      const id = await save(d);
      const payment = await value<TicketDetail>(await d.api(trade + '/documents/' + id));
      expect(payment.document.status).toBe('posted');
      await d.page.goto(d.base + '/payment-vouchers/supplier/' + id);
      await expect(
        d.page.getByRole('heading', { name: 'Supplier payment allocations' }),
      ).toBeVisible();
      await shot(d, 'supplier-settlement-' + amount);
    }
    await finance.page.goto(finance.base + '/master-entry/account');
    await finance.page.getByLabel('Search by account code or name').fill('1111');
    await expect(
      finance.page.getByRole('button', { name: 'Configure receiving 1111' }),
    ).toBeVisible();
    await shot(finance, 'master-account');
    for (const [day, total] of [
      ['21', '1200.0000'],
      ['25', '200.0000'],
    ] as const) {
      const result = await reports(finance, jan(day));
      expect(result).toMatchObject({ totalBalance: total, netAfterPayables: '200.0000' });
      await finance.page.goto(
        finance.base +
          '/ticket-dashboard?from=' +
          jan('01') +
          '&to=' +
          jan(day) +
          '&asOf=' +
          jan(day),
      );
      await expect(finance.page.getByTestId('ticket-total')).toContainText(
        day === '21' ? '1,200.00' : '200.00',
      );
      await shot(finance, 'balance-' + day);
    }
  } finally {
    await Promise.allSettled(
      [a, b, c, d, supervisor, checker, finance].map((x) => x.context.close()),
    );
  }
});

test('A finance reviewer can revise the company refund proposal without activating it', async ({
  browser,
}) => {
  const reviewer = await actor(browser, 'developer', true);
  const path = trade + '/refunds/rule';
  try {
    const before = await value<RefundRuleDraft>(await reviewer.api(path));
    await reviewer.stepUp();
    await reviewer.page.goto(reviewer.base + '/settings/refund-rules');
    const panel = reviewer.page.locator('#refund-rules');
    const bearer = before.proposal?.penaltyBearer === 'per_contract' ? 'review' : 'per_contract';
    await panel.getByLabel('Who bears the airline penalty?').selectOption(bearer);
    await panel.getByRole('button', { name: 'Save proposal' }).click();
    await expect(panel.getByText('Refund rule proposal saved')).toBeVisible();
    const first = await value<RefundRuleDraft>(await reviewer.api(path));
    expect(first.version).toBe(before.version + 1);
    expect(first.proposal?.penaltyBearer).toBe(bearer);
    const change = {
      expectedVersion: first.version,
      operationId: randomUUID(),
      proposal: { ...first.proposal, agencyFee: 'none', fixedFee: null },
    };
    const next = await value<RefundRuleDraft>(await reviewer.api(path, 'PATCH', change));
    expect(next.version).toBe(first.version + 1);
    expect(await value(await reviewer.api(path, 'PATCH', change))).toEqual(next);
    const stale = await reviewer.api(path, 'PATCH', { ...change, operationId: randomUUID() });
    expect(stale.status()).toBe(409);
    await reviewer.page.reload();
    await expect(panel.getByLabel('Agency service fee')).toHaveValue('none');
  } finally {
    await reviewer.context.close();
  }
});

test('Partial and full refunds apply the selected penalty bearer, offset dues and post once', async ({
  browser,
}) => {
  test.skip(
    process.env.ERP_TEST_REFUND_POSTING !== '1',
    'Requires the approved synthetic refund policy fixture.',
  );
  const maker = await actor(browser, 'preparer', true);
  const checker = await actor(browser, 'checker', true);
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { customer, supplier, cash, bank } = await lookups(maker);
    const day = jan('20');
    const path = trade + '/refunds';
    const cases = [
      {
        bearer: 'customer',
        ticket: '0000000998651',
        gross: '80',
        penalty: '10',
        fee: '5',
        recovery: '45',
        applied: '50.0000',
        payout: '15.0000',
        paid: '50',
      },
      {
        bearer: 'agency',
        ticket: '0000000998652',
        gross: '100',
        penalty: '15',
        fee: '5',
        recovery: '55',
        applied: '0.0000',
        payout: '95.0000',
        paid: '100',
      },
    ] as const;
    for (const c of cases) {
      const receipt = await postTicket(
        maker,
        checker,
        sale(customer.id, supplier.id, day, c.ticket, '100', '70'),
      );
      await postTicket(maker, checker, voucher(customer.id, bank.id, day, receipt.id, c.paid));
      const source = await value<TicketRefundSource>(
        await maker.api(path + '/sources/' + receipt.id),
      );
      const draft: TicketRefundDraft = {
        saleId: receipt.id,
        entryDate: day,
        tickets: [1],
        action: 'applied',
        raNumber: 'SYN-' + c.ticket,
        supplier: { date: day, amount: c.recovery, accountId: source.supplierControlAccount },
        customer: { date: day, amount: c.payout, accountId: cash.id },
        pricing: {
          lines: [{ line: 1, gross: c.gross, supplierCredit: c.recovery }],
          airlinePenalty: c.penalty,
          agencyFee: c.fee,
          penaltyBearer: c.bearer,
          payoutReference: 'Synthetic cash voucher ' + c.ticket,
          backdateReason,
        },
      };
      const { id } = await value<Outcome>(
        await maker.api(path, 'POST', { operationId: randomUUID(), draft }),
      );
      const detail = path + '/' + id;
      const transition = (expectedVersion: number) => ({
        expectedVersion,
        operationId: randomUUID(),
      });
      const saved = await value<TicketRefundRecord>(await maker.api(detail));
      expect(saved.breakdown).toMatchObject({
        dueOffset: c.applied,
        payout: c.payout,
        dueAfter: '0.0000',
      });
      if (process.env.ERP_TEST_REFUND_POLICY_SETTINGS === '1' && c.bearer === 'customer') {
        await exerciseRefundPolicy(maker, checker, day, async () => {
          expect((await maker.api(detail + '/submit', 'POST', transition(1))).status()).toBe(422);
        });
      }
      await value(await maker.api(detail + '/submit', 'POST', transition(1)));
      expect((await maker.api(detail + '/approve', 'POST', transition(2))).ok()).toBe(false);
      await value(await checker.api(detail + '/approve', 'POST', transition(2)));
      const op = transition(3);
      const posted = await value<Outcome>(await checker.api(detail + '/post', 'POST', op));
      expect(posted.journalId).toBeTruthy();
      expect(await value(await checker.api(detail + '/post', 'POST', op))).toEqual(posted);
      expect(await value<TicketRefundRecord>(await maker.api(detail))).toMatchObject({
        status: 'posted',
        journalId: posted.journalId,
      });
      const updated = await value<TicketRefundSource>(
        await maker.api(path + '/sources/' + receipt.id),
      );
      expect(updated.due).toBe('0.0000');
      expect(updated.tickets[0]?.grossRemaining).toBe(c.bearer === 'agency' ? '0.0000' : '20.0000');
    }
  } finally {
    await maker.context.close();
    await checker.context.close();
  }
});

test('Calendar links a posted supplier bill and reflects its settlement', async ({ browser }) => {
  const maker = await actor(browser, 'preparer');
  const checker = await actor(browser, 'checker');
  try {
    await maker.stepUp();
    await checker.stepUp();
    const { customer, supplier, bank } = await lookups(maker);
    const document = await postTicket(
      maker,
      checker,
      sale(customer.id, supplier.id, jan('02'), '0000000950194', '150', '100'),
    );
    const path = 'operations/calendar';
    const get = async () =>
      value<CalendarList>(await maker.api(path + '?from=' + jan('01') + '&to=' + jan('31')));
    const before = await get();
    const bill = before.bills.find((item) => item.documentId === document.id);
    const user = before.assignees.find((candidate) => candidate.name === 'Demo preparer');
    if (!bill || !user) throw new Error('Missing linked bill or assigned staff member');
    const saved = await value<{ id: string }>(
      await maker.api(path, 'POST', {
        operationId: randomUUID(),
        kind: 'bill',
        title: 'Calendar linked supplier bill',
        notes: '',
        dueDate: jan('03'),
        assigneeId: user.id,
        billId: bill.id,
        state: 'open',
        remind: true,
      }),
    );
    expect((await get()).items.find((entry) => entry.id === saved.id)).toMatchObject({
      dueDate: bill.dueDate,
      bill: { id: bill.id, settled: false },
    });
    await postTicket(maker, checker, {
      kind: 'supplier_payment',
      currency: 'MYR',
      supplierId: supplier.id,
      businessDate: jan('04'),
      accountingDate: jan('04'),
      backdateReason,
      payments: [
        {
          method: 'bank',
          accountId: bank.id,
          currency: 'MYR',
          amount: '100',
          valueDate: jan('04'),
          reference: 'CALENDAR-SYNTHETIC-PAY',
        },
      ],
      allocations: [{ itemId: bill.id, amount: '100' }],
    });
    const settled = await get();
    expect(settled.items.find((entry) => entry.id === saved.id)).toMatchObject({
      bill: { id: bill.id, settled: true },
      delivery: null,
    });
    expect(settled.bills.some((item) => item.id === bill.id)).toBe(false);
  } finally {
    await Promise.all([maker.context.close(), checker.context.close()]);
  }
});
