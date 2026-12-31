import { describe, expect, it } from 'vitest';
import {
  emptyAccess,
  ledgerManagementQuerySchema,
  type JournalDraft,
  type LedgerManagementReport,
} from '@erp/contracts';
import { canPreviewContra, previewContra, transferAmount } from './contra-balances';

const day = '2026-11-07';
const cash = '01937000-0000-7000-8000-000000000001';
const bank = '01937000-0000-7000-8000-000000000002';
const entry = { accountId: cash, debit: '', credit: '1.0040' };
function report(baseCurrency: string) {
  return {
    baseCurrency,
    from: day,
    to: day,
    groups: [
      {
        accountId: cash,
        cashKind: 'cash',
        opening: '100',
        debit: '20',
        credit: '1',
        adjustment: '-0.0001',
        closing: '118.9999',
      },
      {
        accountId: bank,
        cashKind: 'bank',
        opening: '40',
        debit: '0',
        credit: '0',
        adjustment: '0',
        closing: '40',
      },
    ],
    totals: { received: '20', paid: '1', adjustment: '-0.0001' },
    cashClosing: '158.9999',
  } as LedgerManagementReport;
}
describe('Contra voucher balances', () => {
  it('requires both ledger and account access plus the Cash Book and unmasked bank balances', () => {
    const permissions = ['accounting.account.read', 'accounting.ledger.read'];
    expect(canPreviewContra({ permissions })).toBe(true);
    expect(canPreviewContra({ permissions: ['accounting.account.read'] })).toBe(false);
    const sectionAccess = { ...emptyAccess(), version: 1 };
    sectionAccess.scope = 'company';
    sectionAccess.privateFields = ['bankBalance'];
    expect(canPreviewContra({ permissions, sectionAccess })).toBe(false);
    sectionAccess.sections['/cash-book'] = ['view'];
    expect(canPreviewContra({ permissions, sectionAccess })).toBe(true);
    expect(
      canPreviewContra({ permissions, sectionAccess: { ...sectionAccess, scope: 'own' } }),
    ).toBe(false);
    expect(
      canPreviewContra({ permissions, sectionAccess: { ...sectionAccess, privateFields: [] } }),
    ).toBe(false);
  });
  it.each(['MYR', 'BDT'])(
    'shows exact historical closing movements and running totals for %s',
    (currency) => {
      expect(
        ledgerManagementQuerySchema.safeParse({ view: 'cash-book', from: day, to: day, limit: '1' })
          .success,
      ).toBe(true);
      const lines: JournalDraft['lines'] = [
        {
          accountId: cash,
          direction: 'credit',
          amount: '10.9999',
          currency,
          classification: 'asset',
        },
        { accountId: bank, direction: 'debit', amount: '11', currency, classification: 'asset' },
        {
          accountId: cash,
          direction: 'credit',
          amount: '0.0001',
          currency,
          classification: 'asset',
        },
      ];
      const input = report(currency);
      const mismatched = { ...input, totals: { ...input.totals, received: '19.9999' } };
      expect(previewContra(mismatched, day, currency, lines, entry)).toBeUndefined();
      expect(previewContra(input, day, currency, lines, entry)).toEqual({
        steps: [
          { before: '118.9999', after: '108.00' },
          { before: '40.00', after: '51.00' },
          { before: '108.00', after: '107.9999' },
        ],
        before: '107.9999',
        after: '106.9959',
      });
      expect(input.groups[0]?.closing).toBe('118.9999');
      expect(previewContra(input, day, currency, [], { ...entry, credit: '120' })?.after).toBe(
        '-1.0001',
      );
      expect(
        previewContra(input, day, currency, lines, { ...entry, debit: '3', credit: '' })?.after,
      ).toBeUndefined();
      expect(
        previewContra(input, day, currency, [], { ...entry, debit: '3' })?.after,
      ).toBeUndefined();
    },
  );
  it('withholds mismatched statements and never substitutes zero for a missing account', () => {
    const input = report('MYR');
    expect(previewContra(input, '2026-11-08', 'MYR', [], entry)).toBeUndefined();
    expect(previewContra(input, day, 'BDT', [], entry)).toBeUndefined();
    expect(previewContra({ ...input, cashClosing: '1' }, day, 'MYR', [], entry)).toBeUndefined();
    expect(
      previewContra(input, day, 'MYR', [], { ...entry, accountId: 'other' })?.before,
    ).toBeUndefined();
    expect(transferAmount('12345678901234567.0001')).toBe('12,345,678,901,234,567.0001');
  });
});
