import { describe, expect, it } from 'vitest';
import { groupReceiptRows, receiptWords, receiptSheets, type PrintRow } from './receipt-a5-data';

describe('A5 customer receipt', () => {
  it.each([
    ['0.00', 'MYR', 'Zero Malaysian ringgit only'],
    ['203.0500', 'BDT', 'Two hundred three Bangladeshi taka and five poisha only'],
    ['1019.70', 'MYR', 'One thousand nineteen Malaysian ringgit and seventy sen only'],
    ['999.9999', 'BDT', 'One thousand Bangladeshi taka only'],
    ['1000000000001.11', 'MYR', 'One trillion one Malaysian ringgit and eleven sen only'],
  ])('prints %s in %s without losing decimal precision', (amount, currency, words) => {
    expect(receiptWords(amount, currency)).toBe(words);
  });
  it('keeps tickets with extras across page boundaries and never drops a passenger', () => {
    const input: PrintRow[] = Array.from({ length: 250 }, (_, index) => ({
      kind: 'ticket',
      index,
      title: 'Passenger',
      description: '1234567890123',
      amount: '12.00',
    }));
    input.splice(10, 0, {
      kind: 'ancillary',
      index: 9,
      title: 'Seat',
      description: '23 Dec 2026',
      amount: '3.00',
    });
    const sheets = receiptSheets(input, false);
    expect(sheets[1]?.[0]?.index).toBe(9);
    expect(sheets[1]?.[1]?.kind).toBe('ancillary');
    expect(sheets.flat()).toEqual(input);
    expect(sheets.every((page) => page.length > 0 && page.length <= 10)).toBe(true);
  });
});

describe('Group summary', () => {
  const row = (
    index: number,
    amount: string,
    kind: PrintRow['kind'] = 'ticket',
    title = 'Passenger',
  ): PrintRow => ({ index, amount, kind, title, description: 'Private' });
  it('keeps each price band and separates services from base fares', () => {
    const lines = Array.from({ length: 3 }, () => ({ category: 'adult' as const }));
    expect(
      groupReceiptRows({ lines }, [
        row(0, '99.50'),
        row(1, '99.5000'),
        row(2, '88.75'),
        row(1, '15', 'ancillary', 'Bag'),
        row(2, '24', 'reissue'),
      ]),
    ).toEqual([
      { title: 'Adult', count: 2, unit: '99.5000', amount: '199.0000' },
      { title: 'Adult', count: 1, unit: '88.7500', amount: '88.7500' },
      { title: 'Bag', count: 1, unit: '15.0000', amount: '15.0000' },
      { title: 'Reissue', count: 1, unit: '24.0000', amount: '24.0000' },
    ]);
  });
  it('collapses 1001 different prices without dropping passengers or averaging', () => {
    const lines = Array.from({ length: 1001 }, () => ({ category: 'adult' as const }));
    const result = groupReceiptRows(
      { lines },
      lines.map((_, i) => row(i, String(i))),
    );
    expect(result).toEqual([{ title: 'Adult', count: 1001, unit: null, amount: '500500.0000' }]);
  });
});
