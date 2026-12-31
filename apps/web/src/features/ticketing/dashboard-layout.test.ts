import { describe, expect, it } from 'vitest';
import type { DebtCoverage } from '@erp/contracts';
import {
  collectionStatus,
  movement,
  overdue,
  precedingDates,
  readLayout,
  reorder,
  sections,
} from './dashboard-layout';

describe('Dashboard layout and comparisons', () => {
  it('restores only known sections, normalises saved state and appends missing sections', () => {
    const prefs = readLayout(
      '[{"id":"controls","hidden":true},{"id":"fake"},{"id":"controls"},{"id":"overview","collapsed":true},3,null]',
    );
    expect(prefs).toHaveLength(sections.length);
    expect(prefs[0]).toEqual({ id: 'controls', hidden: true, collapsed: false });
    expect(prefs[1]).toEqual({ id: 'overview', hidden: false, collapsed: true });
    expect(readLayout('not json')).toEqual(readLayout(null));
    expect(readLayout(JSON.stringify(prefs.map((s) => ({ ...s, hidden: true }))))).toEqual(
      readLayout(null),
    );
  });
  it('reorders allowed panels without dropping a role-specific section or mutating the original', () => {
    const initial = readLayout(null);
    const allowed = sections.filter((s) => s !== 'actions');
    const moved = reorder(initial, 'sales', -1, allowed);
    expect(moved.map((s) => s.id).slice(0, 3)).toEqual(['sales', 'actions', 'overview']);
    expect(initial.map((s) => s.id)).toEqual(sections);
    expect(reorder(initial, 'actions', 1, allowed)).toEqual(initial);
    expect(reorder(initial, 'controls', 1, allowed)).toEqual(initial);
  });
  it('uses the preceding equally long interval including leap days and year boundaries', () => {
    expect(precedingDates({ from: '2024-03-01', to: '2024-03-02', asOf: '2024-03-05' })).toEqual({
      from: '2024-02-28',
      to: '2024-02-29',
      asOf: '2024-02-29',
    });
    expect(precedingDates({ from: '2026-01-01', to: '2026-01-01', asOf: '2026-01-01' })).toEqual({
      from: '2025-12-31',
      to: '2025-12-31',
      asOf: '2025-12-31',
    });
    expect(precedingDates({ from: '2024-02-01', to: '2024-01-01', asOf: '2024-02-01' })).toBeNull();
  });
  it('preserves precision in signed comparisons including zero and negative values', () => {
    expect(movement('9007199254740993.01', '9007199254740993.02')).toEqual({
      sign: '−',
      value: '0.01',
    });
    expect(movement('1', '-1')).toEqual({ sign: '+', value: '2' });
    expect(movement('0.0000', '0')).toEqual({ sign: '', value: '0' });
  });
  it('excludes future items, unknown due dates and today from overdue', () => {
    const side: DebtCoverage = {
      book: null,
      configured: true,
      numerical: 'unavailable',
      ticket: '0',
      difference: null,
      sourceCoverage: 'ticket_only',
      catalogueOpening: 'unverified',
      ageing: {
        notDue: '44',
        dueToday: '8',
        days1To30: '0.10',
        days31To60: '0.20',
        over60: '1.05',
        unknown: '24',
      },
    };
    expect(overdue(side).toFixed(2)).toBe('1.35');
  });
  it('distinguishes withheld balances, partial payments and credits', () => {
    expect(collectionStatus({ outstanding: null, collected: null })).toBe('Unavailable');
    expect(collectionStatus({ outstanding: '0', collected: '100' })).toBe('Settled');
    expect(collectionStatus({ outstanding: '10', collected: '1' })).toBe('Part paid');
    expect(collectionStatus({ outstanding: '0.0001', collected: '0' })).toBe('Due');
    expect(collectionStatus({ outstanding: '-1', collected: '12' })).toBe('Credit');
  });
});
