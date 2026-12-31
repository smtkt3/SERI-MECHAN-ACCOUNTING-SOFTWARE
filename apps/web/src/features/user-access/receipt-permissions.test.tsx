import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ReceiptUserPolicy } from '@erp/contracts';
import { receiptDateChange, ReceiptDateFields, ReceiptLossFields } from './receipt-permissions';

const userId = '019c30ec-1a25-7000-8000-000000000001';
const operationId = '019c30ec-1a25-7000-8000-000000000002';
const policy: ReceiptUserPolicy = {
  owner: false,
  today: '2026-12-31',
  mode: 'today',
  pastDays: 0,
  futureDays: 0,
  from: null,
  to: null,
  version: 9,
  history: [],
  sources: [
    { id: '019c30ec-1a25-7000-8000-000000000003', code: 'KUL', name: 'IATA KUL' },
    { id: '019c30ec-1a25-7000-8000-000000000004', code: 'DAC', name: 'IATA DAC' },
  ],
  losses: [
    {
      sourceId: '019c30ec-1a25-7000-8000-000000000003',
      from: '2026-11-01',
      to: '2027-01-01',
      maxAmount: '32.0000',
      maxPercent: null,
    },
  ],
};
const draft = {
  mode: 'limited',
  pastDays: '2',
  futureDays: '1',
  from: '2026-12-01',
  to: '2027-01-31',
} as const;
function fields(data: ReceiptUserPolicy) {
  return renderToStaticMarkup(
    <ReceiptDateFields policy={data} disabled={false} change={() => undefined} />,
  );
}
describe('owner receipt date permissions', () => {
  it('keeps the company owner on full access and normalizes hidden dates', () => {
    const owner = { ...policy, owner: true, mode: 'full' } as const;
    expect(fields(owner)).toContain('Company owner');
    expect(fields(owner)).not.toContain('<select');
    expect(receiptDateChange(owner, draft, userId, operationId)).toMatchObject({
      mode: 'full',
      pastDays: 0,
      futureDays: 0,
      from: null,
      to: null,
    });
  });
  it('offers every staff date mode, preserving the selected user, version and existing exceptions', () => {
    const html = fields(policy);
    expect(html).toContain('Today only');
    expect(html).toContain('Days before and after today');
    expect(html).toContain('Custom date range');
    expect(html).toContain('All dates');
    expect(html).toContain('Closed periods stay locked');
    expect(html).toContain('cannot post before');
    expect(receiptDateChange(policy, draft, userId, operationId)).toEqual({
      userId,
      operationId,
      version: 9,
      mode: 'limited',
      pastDays: 2,
      futureDays: 1,
      from: null,
      to: null,
      losses: policy.losses,
    });
    for (const mode of ['today', 'full'] as const) {
      expect(receiptDateChange(policy, { ...draft, mode }, userId, operationId)).toMatchObject({
        mode,
        pastDays: 0,
        futureDays: 0,
        from: null,
        to: null,
      });
    }
  });
  it('previews a rolling window from the server’s company day across the year boundary', () => {
    const html = fields({ ...policy, mode: 'limited', pastDays: 2, futureDays: 1 });
    expect(html).toContain('29 Dec 2026 – 01 Jan 2027');
    expect(html).toContain('Updates daily');
    expect(
      receiptDateChange(
        policy,
        { ...draft, pastDays: '0', futureDays: '365' },
        userId,
        operationId,
      ),
    ).toMatchObject({ pastDays: 0, futureDays: 365 });
    for (const value of ['366', '-1', '', '1.1', '1e2']) {
      expect(
        receiptDateChange(policy, { ...draft, pastDays: value }, userId, operationId),
      ).toBeNull();
      expect(
        receiptDateChange(policy, { ...draft, futureDays: value }, userId, operationId),
      ).toBeNull();
    }
  });
  it('allows a single day and blocks missing, impossible or reversed custom dates', () => {
    const range = { ...draft, mode: 'range', from: '2028-02-29', to: '2028-02-29' } as const;
    expect(receiptDateChange(policy, range, userId, operationId)).toMatchObject({
      from: range.from,
      to: range.to,
      pastDays: 0,
      futureDays: 0,
    });
    for (const to of ['', '2028-02-28', '2028-02-30']) {
      expect(receiptDateChange(policy, { ...range, to }, userId, operationId)).toBeNull();
    }
  });
});

const exception = {
  sourceId: '019c30ec-1a25-7000-8000-000000000003',
  from: policy.today,
  to: policy.today,
  maxAmount: null,
  maxPercent: null,
};
function losses(data: ReceiptUserPolicy, currency = 'MYR', disabled = false) {
  return renderToStaticMarkup(
    <ReceiptLossFields
      policy={data}
      losses={data.losses}
      currency={currency}
      disabled={disabled}
      change={() => undefined}
    />,
  );
}
describe('owner source exceptions', () => {
  it.each([true, false])('can grant and revoke per source with owner target %s', (owner) => {
    const target = { ...policy, owner };
    const second = {
      ...exception,
      sourceId: '019c30ec-1a25-7000-8000-000000000004',
      maxAmount: '22.0012',
      maxPercent: '1.2422',
    };
    const row = [exception, second];
    expect(receiptDateChange(target, draft, userId, operationId, row)).toMatchObject({
      mode: owner ? 'full' : 'limited',
      losses: row,
    });
    expect(receiptDateChange(target, draft, userId, operationId, [second])?.losses).toEqual([
      second,
    ]);
    expect(receiptDateChange(target, draft, userId, operationId, [])?.losses).toEqual([]);
    expect(
      receiptDateChange(target, draft, userId, operationId, [exception, exception]),
    ).toBeNull();
    expect(
      receiptDateChange({ ...target, sources: [] }, draft, userId, operationId, row),
    ).toBeNull();
  });
  it('allows one to 365 days inclusive across leap day, never 366', () => {
    for (const to of ['2028-01-01', '2028-12-30']) {
      expect(
        receiptDateChange(policy, draft, userId, operationId, [
          { ...exception, from: '2028-01-01', to },
        ]),
      ).toBeTruthy();
    }
    for (const to of ['2027-12-31', '2028-12-31', '2028-02-30', '']) {
      expect(
        receiptDateChange(policy, draft, userId, operationId, [
          { ...exception, from: '2028-01-01', to },
        ]),
      ).toBeNull();
    }
  });
  it('supports uncapped, amount, percentage or both with exact decimals', () => {
    for (const [maxAmount, maxPercent] of [
      [null, null],
      ['25.0001', null],
      [null, '100'],
      ['0.0001', '99.9999'],
    ] as const) {
      const rows = [{ ...exception, maxAmount, maxPercent }];
      expect(receiptDateChange(policy, draft, userId, operationId, rows)?.losses).toEqual(rows);
    }
    for (const bad of ['0', '-1', '1e2', '0.00001', '']) {
      expect(
        receiptDateChange(policy, draft, userId, operationId, [{ ...exception, maxAmount: bad }]),
      ).toBeNull();
      expect(
        receiptDateChange(policy, draft, userId, operationId, [{ ...exception, maxPercent: bad }]),
      ).toBeNull();
    }
    expect(
      receiptDateChange(policy, draft, userId, operationId, [
        { ...exception, maxPercent: '100.0001' },
      ]),
    ).toBeNull();
  });
  it.each(['MYR', 'BDT'])('shows company-local status and limits in %s', (currency) => {
    const markup = losses({ ...policy, owner: true, losses: [exception] }, currency);
    expect(markup).toContain('Add source');
    expect(markup).toContain('IATA KUL');
    expect(markup).toContain('Remove');
    expect(markup).toContain('No cap');
    expect(markup).toContain('Active');
    expect(markup).toContain('Max loss (' + currency + ')');
    expect(markup).toContain('Max loss (% of cost)');
    expect(markup).toContain('lower limit applies');
    expect(markup).toContain('receipt entry date and posting day');
    expect(losses({ ...policy, today: '2026-10-31' }, currency)).toContain('Scheduled');
    expect(losses({ ...policy, today: '2027-01-01' }, currency)).toContain('Active');
    expect(losses({ ...policy, today: '2027-01-02' }, currency)).toContain('Expired');
    expect(losses({ ...policy, losses: [] }, currency)).toContain('Selling below cost is blocked');
    expect(losses({ ...policy, sources: [] }, currency)).toContain('no longer active');
    expect(losses(policy, currency, true)).not.toContain('Add source');
    expect(losses(policy, currency, true)).not.toContain('Remove');
  });
});
