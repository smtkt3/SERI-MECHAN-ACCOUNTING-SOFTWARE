import { describe, expect, it } from 'vitest';
import { allocationPreview, allocateInOrder, distributeReceipt } from './amounts';
import { ledgerType, moneyOptions } from './options';

describe('Receive Voucher', () => {
  it('keeps a split on one receipt and computes the first account exactly', () => {
    const rest = [
      { accountId: 'bank', amount: '54.88', description: 'Bank reference' },
      { accountId: 'desk', amount: '0.03' },
    ];
    expect(distributeReceipt('100.0000', 'cash', rest)).toEqual({
      first: '45.09',
      parts: [{ accountId: 'cash', amount: '45.09' }, ...rest],
    });
  });
  it.each([
    ['cash', '1'],
    ['bank', '100'],
    ['bank', '101'],
    ['bank', '-2'],
    ['bank', '3e1'],
    ['bank', '54.875'],
    ['bank', '0'],
    ['', '10'],
  ])('rejects invalid split %s %s', (accountId, amount) => {
    expect(distributeReceipt('100', 'cash', [{ accountId, amount }]).parts).toBeUndefined();
  });
  it('allocates across unique open receipts without overpaying', () => {
    expect(
      allocateInOrder(
        [
          { id: '1', remaining: '45.12' },
          { id: '1', remaining: '45.12' },
          { id: '2', remaining: '64.22' },
        ],
        '100',
      ),
    ).toEqual([
      { itemId: '1', amount: '45.1200' },
      { itemId: '2', amount: '54.8800' },
    ]);
    expect(allocationPreview('300', '400', '300')).toEqual({
      applied: '300.0000',
      remaining: '0.0000',
      excess: '100.0000',
    });
    expect(allocationPreview('300', '100.1', '100.1').remaining).toBe('199.9000');
  });
  it('keeps restricted actions out of the menu', () => {
    expect(moneyOptions([], undefined, false)).toEqual({ types: [], history: [] });
    expect(ledgerType('__proto__')).toBe('general');
    expect(ledgerType('commission')).toBe('commission');
  });
  it('offers three receiving flows and keeps shortcuts out of the dropdown', () => {
    const choices = moneyOptions(
      [
        'travel.ticketing.read',
        'travel.ticketing.collect',
        'travel.master.read',
        'travel.ticketing.cost',
        'accounting.ledger.read',
        'accounting.account.read',
        'accounting.journal.create',
        'accounting.journal.post',
      ],
      undefined,
      true,
    );
    expect(choices.types.map((row) => row.key)).toEqual(['collection', 'advance', 'general']);
    expect(choices.history.map((row) => row.title)).toContain('Advances');
    expect(ledgerType('capital')).toBe('capital');
    expect(ledgerType('loan')).toBe('loan');
    expect(ledgerType('income')).toBe('income');
  });
});
