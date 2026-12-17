import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const { expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);

// Never insert a receipt, refund or journal into either installed company.
export async function checkReceiptRefund({ page, root, origin, bd, actorId }) {
  assert(actorId, 'A local preparer ID is required');
  const issueDate = '2026-12-01';
  const travelDate = '2026-12-20';
  const currency = bd ? 'BDT' : 'MYR';
  const customer = 'Synthetic agency';
  const pnr = bd ? 'BDTEST' : 'MYTEST';
  const sector = 'KUL-DAC';
  const line = {
    passenger: 'Synthetic traveller',
    category: 'adult',
    ticketNumber: '2320000000001',
    issuer: '232',
    carrier: 'BG',
    sell: '1350.0000',
    cost: '1200.0000',
    supplierTax: '0.0000',
  };
  const replies = new Map();
  function receipt(status, number) {
    const id = randomUUID();
    replies.set('GET documents/' + id, {
      document: {
        id,
        kind: 'sale',
        status,
        documentNumber: number,
        preparedBy: actorId,
        customer,
        currency,
        amount: line.sell,
        accountingDate: issueDate,
        createdAt: issueDate + 'T09:00:00Z',
        version: 1,
        revision: 1,
      },
      draft: {
        kind: 'sale',
        currency,
        travelDate,
        sector,
        pnr,
        purchaseSource: 'Synthetic desk',
        lines: [line],
      },
      executorChoices: [],
      history: [],
    });
    return id;
  }
  const pending = receipt('draft', 'TR-2026-000001');
  const cancelled = receipt('cancelled', 'TR-2026-000002');
  const draft = receipt('draft', null);
  const number = 'TR-2026-000003';
  const posted = receipt('posted', number);
  replies.set('GET documents/' + posted + '/ticket-changes', { items: [] });
  replies.set('GET refunds/options', { receiveAccounts: [], paymentAccounts: [], years: [] });
  replies.set('POST refunds/sources/search', []);
  replies.set('GET refunds/sources/' + posted, {
    id: posted,
    number,
    issueDate,
    travelDate,
    customer,
    customerKind: 'agent',
    pnr,
    sector,
    currency,
    source: 'Synthetic desk',
    due: line.sell,
    tickets: [
      {
        ...line,
        line: 1,
        number: line.ticketNumber,
        tax: line.supplierTax,
        grossRemaining: line.sell,
        supplierRemaining: line.cost,
      },
    ],
  });

  const requests = [];
  const intercept = async (route) => {
    const request = route.request();
    // BD wraps the same logical operations in Next server actions.
    const action = bd && request.headers()['next-action'] ? request.postData() : null;
    const path = action
      ? action.match(/"path":"travel\/ticketing\/([^"]+)"/)?.[1]
      : new URL(request.url()).pathname.split('/api/erp/travel/ticketing/')[1];
    if (!path) return route.fallback();
    const method = action ? action.match(/"method":"(\w+)"/)?.[1] : request.method();
    const key = method + ' ' + path;
    requests.push(key);
    if (!replies.has(key)) return route.abort();
    const data = replies.get(key);
    if (!action) return route.fulfill({ json: data });
    return route.fulfill({
      contentType: 'text/x-component',
      body: '0:' + JSON.stringify({ a: { ok: true, data } }) + '\n',
    });
  };
  const pattern = origin + '/**';
  await page.route(pattern, intercept);
  try {
    const workflow = page.locator('section.panel').filter({
      has: page.getByRole('heading', { name: 'Workflow Actions', exact: true }),
    });
    const refund = { name: 'Refund', exact: true };
    const button = workflow.getByRole('button', refund);
    const link = workflow.getByRole('link', refund);
    async function open(id) {
      await page.goto(origin + root + '/ticketing/' + id);
      await expect(workflow).toBeVisible();
    }
    await open(pending);
    await expect(workflow.getByRole('button', { name: 'Add settlement details' })).toBeVisible();
    await expect(link).toHaveCount(0);
    const steps = workflow.getByText(
      'Add settlement details and post this receipt before issuing a refund.',
    );
    await button.click();
    await expect(steps).toBeVisible();
    await button.click();
    await expect(steps).toBeHidden();
    for (const id of [cancelled, draft]) {
      await open(id);
      await expect(button.or(link)).toHaveCount(0);
    }
    await open(posted);
    const href = root + '/ticketing/refund-new-' + posted;
    await expect(link).toHaveAttribute('href', href);
    assert(!requests.some((key) => key.includes('refunds/')));
    await link.click();
    await page.waitForURL(origin + href);
    await expect(page.getByRole('heading', { name: 'New Refund', exact: true })).toBeVisible();
    await expect(page.getByLabel('PNR', { exact: true })).toHaveValue(pnr);
    await expect(
      page.getByRole('checkbox', { name: 'Refund ticket ' + line.ticketNumber }),
    ).toBeEnabled();
    assert.deepEqual(
      requests.filter((key) => !replies.has(key)),
      [],
    );
    process.stdout.write((bd ? 'BD' : 'MY') + ' receipt refund navigation passed\n');
  } finally {
    await page.unroute(pattern, intercept);
  }
}
