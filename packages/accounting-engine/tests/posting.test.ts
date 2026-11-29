import { describe, expect, it } from 'vitest';
import { postingCommandSchema, verifyJournalEffects, type JournalPostingReceipt } from '../src';

const id = '01937000-0000-7400-8001-000000000001';
const line = {
  direction: 'debit',
  currency: 'MYR',
  amount: '1000',
  classification: 'asset',
  target: { kind: 'account', accountId: id },
} as const;

const source = {
  kind: 'post',
  sourceModule: 'synthetic_tests',
  sourceDocumentType: 'fixture',
  sourceDocumentId: 'test-document',
  sourceEventId: 'test-event',
  sourceEventVersion: 1,
  idempotencyKey: 'phase05-test-fixture',
  approvalId: id,
  businessDate: '2024-02-29',
  accountingDate: '2024-02-29',
  description: 'Disposable accounting fixture',
} as const;

describe('Phase 05 exact posting domain', () => {
  it('normalises equivalent exact amounts and rejects client-supplied scope', () => {
    const lines = [line, { ...line, direction: 'credit' }];
    const good = postingCommandSchema.parse({ ...source, lines });
    const equivalent = postingCommandSchema.parse({
      ...source,
      lines: lines.map((x) => ({ ...x, amount: '1000.00' })),
    });
    expect(good).toEqual(equivalent);
    expect(postingCommandSchema.safeParse({ ...source, tenantId: id, lines }).success).toBe(false);
  });

  it.each(['0', '0.0000', '-0', '1.00001', '1e2', '-1', '10000000000000000', 'NaN'])(
    'rejects a nonpositive, invalid or overflowing amount %s',
    (amount) => {
      expect(
        postingCommandSchema.safeParse({
          ...source,
          lines: [
            { ...line, amount },
            { ...line, direction: 'credit' },
          ],
        }).success,
      ).toBe(false);
    },
  );

  it('rejects impossible dates, extra balance fields and invalid sides', () => {
    const lines = [line, { ...line, direction: 'credit' }];
    expect(
      postingCommandSchema.safeParse({ ...source, businessDate: '2023-02-29', lines }).success,
    ).toBe(false);
    expect(
      postingCommandSchema.safeParse({ ...source, lines: [line, { ...line, direction: 'both' }] })
        .success,
    ).toBe(false);
    expect(
      postingCommandSchema.safeParse({ ...source, lines: [line, { ...line, baseCredit: '1000' }] })
        .success,
    ).toBe(false);
  });

  it('accepts totals beyond one SQL money value while checking exact independent sums', () => {
    const amount = '9999999999999999.99';
    const debit = { ...line, amount };
    const credit = { ...line, amount, direction: 'credit' };
    const cmd = postingCommandSchema.parse({ ...source, lines: [debit, debit, credit, credit] });
    const receipt: JournalPostingReceipt = {
      journalId: id,
      journalNumber: 'J-1',
      baseCurrency: 'MYR',
      baseMinorUnits: 2,
      roundingMode: 'half_even',
      replayed: false,
      lines: [
        { direction: 'debit', baseDebit: amount, baseCredit: '0' },
        { direction: 'debit', baseDebit: amount, baseCredit: '0' },
        { direction: 'credit', baseDebit: '0', baseCredit: amount },
        { direction: 'credit', baseDebit: '0', baseCredit: amount },
      ].map((x) => ({
        ...x,
        direction: x.direction === 'debit' ? 'debit' : 'credit',
        currency: 'MYR',
        amount,
        appliedRate: '1',
      })),
    };
    expect(2n * BigInt(amount.replace('.', ''))).toBe(1999999999999999998n);
    expect(() => {
      verifyJournalEffects(cmd, receipt);
    }).not.toThrow();
    expect(() => {
      verifyJournalEffects(cmd, { ...receipt, lines: receipt.lines.slice(1) });
    }).toThrow();
  });

  it('validates explicit half-even FX rounding to the minor unit, and rejects a substituted amount', () => {
    const cmd = postingCommandSchema.parse({
      ...source,
      lines: [
        { ...line, currency: 'USD', amount: '1' },
        { ...line, direction: 'credit', amount: '4.42' },
      ],
    });
    const receipt: JournalPostingReceipt = {
      journalId: id,
      journalNumber: 'J-2',
      baseCurrency: 'MYR',
      baseMinorUnits: 2,
      roundingMode: 'half_even',
      replayed: false,
      lines: [
        {
          direction: 'debit',
          currency: 'USD',
          amount: '1',
          appliedRate: '4.425',
          baseDebit: '4.42',
          baseCredit: '0',
        },
        {
          direction: 'credit',
          currency: 'MYR',
          amount: '4.42',
          appliedRate: '1',
          baseDebit: '0',
          baseCredit: '4.42',
        },
      ],
    };
    expect(() => {
      verifyJournalEffects(cmd, receipt);
    }).not.toThrow();
    expect(() => {
      verifyJournalEffects(cmd, { ...receipt, roundingMode: 'half_up' });
    }).toThrow();
  });
});
