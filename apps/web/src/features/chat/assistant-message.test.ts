import { it, expect } from 'vitest';
import { messageParts, readableAmount } from '../../shared/assistant-message';
it('displays dates, amounts and warnings without losing ledger precision', () => {
  expect(readableAmount('MYR 1,000.0000')).toBe('MYR 1,000.00');
  expect(readableAmount('BDT 12.0901')).toBe('BDT 12.0901');
  expect(readableAmount('USD -19.0200')).toBe('USD -19.02');
  expect(
    messageParts('Today\n2026-12-22\nGross sales · MYR 1,000.0000\nToday may still be incomplete.'),
  ).toMatchObject([
    { kind: 'heading', label: 'Today', value: '22 Dec 2026' },
    { kind: 'measure', keyFigure: true, value: 'MYR 1,000.00' },
    { kind: 'caution' },
  ]);
});
it('keeps the full route, amount and margin together in a ranking', () => {
  expect(
    messageParts('1. A · Very long route · 3 tickets · BDT 400.0000 · Margin BDT 25.3310')[0],
  ).toEqual({
    kind: 'leader',
    label: '1. A · Very long route',
    value: 'BDT 400.00',
    detail: '3 tickets · Margin BDT 25.3310',
  });
  expect(messageParts('Collections · 2026-01-02 – 2026-01-05 · MYR 19.0210')[0]).toMatchObject({
    detail: '2 Jan 2026 – 5 Jan 2026',
    value: 'MYR 19.0210',
  });
  expect(messageParts('মোট বিক্রি · BDT 100.0000')[0]).toMatchObject({
    keyFigure: true,
    value: 'BDT 100.00',
  });
});
