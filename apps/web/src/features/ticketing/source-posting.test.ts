import { expect, it } from 'vitest';
import { sourcePostingIssues } from './source-posting';

const sale = {
  sourceId: 'one',
  purchaseSource: 'IATA KUL',
  extraBookings: [
    {
      sourceId: 'two',
      purchaseSource: 'IATA US BANGLA',
      sector: 'KUL/DAC',
      pnr: 'FG1234',
      travelDate: '2026-12-26',
    },
  ],
};
it('identifies the additional booking, never the configured primary', () => {
  const issues = sourcePostingIssues(sale, { one: 'ready', two: 'pending' });
  expect(issues).toHaveLength(1);
  expect(issues[0]?.field).toBe('extraBookings.0.sourceId');
  expect(issues[0]?.message).toContain('Booking 2 · IATA US BANGLA');
});
it('flags every affected booking and clears only the corrected fields', () => {
  expect(
    sourcePostingIssues(sale, { one: 'inactive', two: 'payable' }).map((x) => x.field),
  ).toEqual(['sourceId', 'extraBookings.0.sourceId']);
  expect(sourcePostingIssues(sale, { one: 'conflict', two: 'ready' }).map((x) => x.field)).toEqual([
    'sourceId',
  ]);
  expect(sourcePostingIssues(sale, { one: 'ready', two: 'ready' })).toEqual([]);
  expect(sourcePostingIssues(sale, { one: 'policy', two: 'policy' })).toEqual([]);
  expect(sourcePostingIssues(sale, undefined)).toEqual([]);
  expect(
    sourcePostingIssues({ ...sale, extraBookings: undefined }, { one: 'unlinked' })[0]?.message,
  ).toMatch(/IATA KUL.*Link a supplier/);
});
