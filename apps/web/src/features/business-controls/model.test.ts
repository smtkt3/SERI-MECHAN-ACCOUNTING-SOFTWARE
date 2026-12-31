import { describe, expect, it } from 'vitest';
import {
  controlCommandSchema,
  controlPermissions,
  controlResultSchema,
  type ControlRow,
} from '@erp/contracts';
import {
  allowed,
  aging,
  alert,
  needsReview,
  stats,
  cashAmount,
  cashTotal,
  countDifference,
} from './model';
const uuid = '01937000-0000-7000-8000-000000000001';
const day = '2026-12-27';
const margin: ControlRow<'profit-leakage'> = {
  id: uuid,
  name: 'Test',
  reference: 'S-1',
  day,
  journal: uuid,
  version: 1,
  original: '200.0000',
  selling: '1000',
  cost: '800',
  credits: '0',
  recovered: '0',
  adjustments: '-230',
  margin: '-30',
  impact: '-230',
  evidence: [],
};
describe('Business controls in both local editions', () => {
  it('separates a margin drop from a loss and keeps exact totals', () => {
    const positive = { ...margin, margin: '120', impact: '-80' };
    expect(alert(margin, day)).toBe('Loss');
    expect(alert(positive, day)).toBe('Margin down');
    expect(needsReview(positive, day)).toBe(true);
    expect(needsReview({ ...positive, impact: '0' }, day)).toBe(false);
    const result = controlResultSchema.parse({
      area: 'profit-leakage',
      actor: uuid,
      today: day,
      staff: [],
      events: [],
      rows: [margin, positive],
    });
    expect(stats(result)).toEqual([
      ['Original margin', '400.00'],
      ['Posted margin', '90.00'],
      ['Margin lost', '310.00'],
      ['Loss-making', '1'],
    ]);
  });
  it('requires ticket cost permission for margin evidence', () => {
    expect(controlPermissions('profit-leakage')).toContain('travel.ticketing.cost');
    expect(controlPermissions('collections')).not.toContain('travel.ticketing.cost');
  });
  it('rejects client scope fields, negative zero and non-decimal amounts', () => {
    const count = {
      operationId: uuid,
      source: uuid,
      version: 0,
      note: '',
      action: 'count',
      day,
      counted: '12.50',
      staff: uuid,
      stamp: 'a'.repeat(32),
    };
    expect(controlCommandSchema.safeParse(count).success).toBe(true);
    for (const value of ['-0', '1e3', -1, '1,205.00', undefined])
      expect(controlCommandSchema.safeParse({ ...count, counted: value }).success).toBe(false);
    expect(controlCommandSchema.safeParse({ ...count, companyId: uuid }).success).toBe(false);
  });
  it('shows exact closing balances and variances without rounding away a fraction of a cent', () => {
    expect(cashAmount('1000.0000')).toBe('1,000.00');
    expect(cashAmount('1000.0040')).toBe('1,000.0040');
    expect(cashTotal(['-10.0040', '2.0050'])).toBe('-7.9990');
    expect(cashTotal(['9999999999999999.9900', '1.0010'])).toBe('10,000,000,000,000,000.9910');
    expect(countDifference('100.0040', '100.00')?.toFixed(4)).toBe('-0.0040');
    expect(countDifference('99.9999', '100.00')?.toFixed(4)).toBe('0.0001');
    expect(countDifference('100.0000', '100')?.isZero()).toBe(true);
    expect(countDifference('100.0000', '100.001')).toBeNull();
    expect(countDifference('100.0000', '')).toBeNull();
  });
  it('keeps aging boundaries distinct', () => {
    const row: ControlRow<'collections'> = {
      id: uuid,
      name: 'Test',
      version: 1,
      note: '',
      staff: null,
      document: uuid,
      party: uuid,
      reference: 'R-1',
      due: day,
      balance: '10',
      limit: null,
      exposure: '10',
      days: 0,
      next: null,
      promise: null,
      state: 'Current',
      task: null,
    };
    expect([0, 1, 30, 31, 60, 61, 90, 91].map((days) => aging({ ...row, days }))).toEqual([
      'Current',
      '1–30',
      '1–30',
      '31–60',
      '31–60',
      '61–90',
      '61–90',
      '91+',
    ]);
  });
});

it('keeps closing in the selected branch and requires cash visibility', () => {
  const check = (
    id: string,
    fields: string[],
    area: 'daily-cash' | 'fixed-assets' = 'daily-cash',
  ) =>
    allowed(
      {
        permissions: controlPermissions(area),
        branchView: { companyWide: false, id },
        sectionAccess: {
          sections: {
            '/calendar': ['view'],
            '/cash-book': ['view'],
            '/master-entry/asset': ['view'],
          },
          scope: 'branch',
          privateFields: fields,
          branchIds: [uuid],
          expiresAt: null,
        },
      } as unknown as Parameters<typeof allowed>[0],
      area,
    );
  expect(check(uuid, ['bankBalance'])).toBe(true);
  expect(check('', ['bankBalance'])).toBe(false);
  expect(check(uuid, [])).toBe(false);
  expect(check(uuid, ['bankBalance'], 'fixed-assets')).toBe(false);
});
