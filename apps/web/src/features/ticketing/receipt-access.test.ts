import { it, expect } from 'vitest';
import type { ReceiptAccess } from '@erp/contracts';
import { receiptPriceError, entryDateError, receiptDateWindow } from './receipt-access';

const today = '2028-03-01';
const staff: ReceiptAccess = {
  owner: false,
  today,
  mode: 'today',
  pastDays: 0,
  futureDays: 0,
  from: null,
  to: null,
  losses: [],
};
it('defaults to today for staff and during loading', () => {
  for (const p of [staff, undefined]) {
    expect(receiptDateWindow(p, today).readOnly).toBe(true);
    expect(entryDateError(p, today, '2028-02-29', false)).toMatch(/today/);
  }
});
it('honours calendar days across leap dates and guards early posting', () => {
  const p = { ...staff, mode: 'limited' as const, pastDays: 2, futureDays: 1 };
  expect(receiptDateWindow(p, today)).toEqual({
    readOnly: false,
    min: '2028-02-28',
    max: '2028-03-02',
  });
  expect(entryDateError(p, today, '2028-02-27', true)).toBeTruthy();
  expect(entryDateError(p, today, '2028-03-02', true)).toMatch(/posted/);
  expect(entryDateError(p, today, '2028-03-02', false)).toBeUndefined();
});
it('preserves owner flexibility and inclusive custom staff ranges', () => {
  const p = { ...staff, mode: 'range' as const, from: '2028-02-27', to: '2028-02-29' };
  expect(entryDateError(p, today, p.to, true)).toBeUndefined();
  expect(entryDateError(p, today, today, true)).toBeTruthy();
  expect(entryDateError({ ...p, owner: true }, today, today, true)).toBeUndefined();
});

it('rejects each loss including owner, leaves unchanged history alone, permits break-even', () => {
  const p = { sourceId: 's', cost: '2360.0001', sell: '2360.0000' };
  for (const person of [staff, { ...staff, owner: true }, undefined]) {
    expect(receiptPriceError(person, today, today, p)).toMatch(/below cost/);
    expect(receiptPriceError(person, today, today, { ...p, sell: p.cost })).toBeUndefined();
    expect(receiptPriceError(person, today, today, p, p)).toBeUndefined();
    expect(receiptPriceError(person, today, today, p, { ...p, sourceId: 'b' })).toBeDefined();
  }
});

it('checks both limits at exact precision for this source on both dates', () => {
  const p = { sourceId: 's', cost: '15', sell: '13.5' };
  const g = {
    sourceId: 's',
    from: today,
    to: '2028-05-01',
    maxAmount: '1.5000',
    maxPercent: '10.0000',
  };
  const policy = { ...staff, losses: [g] };
  expect(receiptPriceError(policy, today, today, p)).toBeUndefined();
  expect(receiptPriceError(policy, today, today, { ...p, sell: '13.4999' })).toMatch(/1.5000/);
  expect(receiptPriceError(policy, today, today, { ...p, cost: '10', sell: '8.9999' })).toMatch(
    /%/,
  );
  expect(receiptPriceError(policy, today, today, { ...p, sourceId: 'another' })).toBeDefined();
  expect(receiptPriceError(policy, today, '2028-02-29', p)).toBeDefined();
  expect(receiptPriceError(policy, '2028-05-02', today, p)).toBeDefined();
  expect(
    receiptPriceError(
      { ...policy, losses: [{ ...g, maxAmount: null, maxPercent: null }] },
      today,
      today,
      { ...p, sell: '1' },
    ),
  ).toBeUndefined();
});
