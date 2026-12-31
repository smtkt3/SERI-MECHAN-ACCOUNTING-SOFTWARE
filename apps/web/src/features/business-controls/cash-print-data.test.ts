import { describe, expect, it } from 'vitest';
import { controlPermissions, type ControlRow } from '@erp/contracts';
import { closingSnapshot, printScope } from './cash-print-data';
const day = '2026-12-31';
const account: ControlRow<'daily-cash'> = {
  id: 'one',
  name: 'Till',
  day,
  opening: '10.0001',
  received: '3',
  paid: '2',
  adjustment: '-0.0002',
  expected: '10.9999',
  counted: '11',
  variance: '0.0001',
  maker: 'a',
  staff: 'b',
  state: 'Approved',
  note: '',
  stamp: '1',
  version: 1,
};
const show = (...rows: (typeof account)[]) =>
  closingSnapshot(
    {
      area: 'daily-cash',
      today: day,
      actor: 'a',
      events: [],
      staff: [{ id: 'b', name: 'Receiver' }],
      rows,
    },
    day,
  );
describe('Daily cash print', () => {
  it('preserves sub-cent corrections, excludes stale and missing counts, and identifies recipients', () => {
    const result = show(
      account,
      { ...account, id: 'two', state: 'Changed' },
      { ...account, id: 'three', state: 'Open', counted: null, variance: null },
    );
    expect(result).toMatchObject({
      approved: 1,
      count: 1,
      expected: '32.9997',
      counted: '11.00',
      variance: '0.0001',
    });
    expect(result.accounts[0]).toMatchObject({ countedBy: 'Unavailable', handedTo: 'Receiver' });
  });
  it('refuses duplicate, stale-date, inconsistent ledger or incorrect variance', () => {
    expect(() => show(account, account)).toThrow();
    for (const patch of [{ day: '2026-12-30' }, { variance: '0' }, { received: '5' }])
      expect(() => show({ ...account, ...patch })).toThrow();
  });
  it('requires print access and a known branch', () => {
    const check = (print: boolean, id: string) =>
      printScope({
        permissions: controlPermissions('daily-cash'),
        branchView: {
          companyWide: false,
          id,
          choices: [{ id: 'a', code: 'HQ', name: 'Head office' }],
        },
        sectionAccess: {
          sections: { '/calendar': ['view'], '/cash-book': print ? ['view', 'print'] : ['view'] },
          scope: 'branch',
          privateFields: ['bankBalance'],
          branchIds: ['a', 'b'],
          expiresAt: null,
        },
      } as unknown as Parameters<typeof printScope>[0]);
    expect(check(true, 'a')).toBe('HQ · Head office');
    expect(check(false, 'a')).toBeNull();
    expect(check(true, 'b')).toBeNull();
    expect(check(true, '')).toBeNull();
  });
});
