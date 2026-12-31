import { expect, it } from 'vitest';
import { emptyAccess, type JournalDraft, type BankReviewRevision } from '@erp/contracts';
import { bankLink, canPrepareBankVoucher, bankPrefill, validBankDraft } from './bank-voucher';
const bankAccount = '01937000-0000-7000-8000-000000000001';
const rowHash = 'a'.repeat(64);
const date = '2026-11-15';
const link = { bankAccount, statementHash: 'b'.repeat(64), rowHash, revision: '3' };
const settings = { pay: 'expense', ...link };
it('requires complete, unambiguous account, revision and hash references in the correct mode', () => {
  expect(bankLink(new URLSearchParams('pay=expense'), 'payment')).toBeUndefined();
  expect(bankLink(new URLSearchParams(settings), 'payment')).toEqual(link);
  expect(bankLink(new URLSearchParams(settings), 'receive')).toBeNull();
  expect(bankLink(new URLSearchParams({ ...link, receive: 'income' }), 'receive')).toEqual(link);
  expect(bankLink(new URLSearchParams({ ...settings, revision: '0' }), 'payment')).toBeNull();
  const repeated = new URLSearchParams(settings);
  repeated.append('rowHash', rowHash);
  expect(bankLink(repeated, 'payment')).toBeNull();
  expect(bankLink(new URLSearchParams('pay=expense&statementHash=1234'), 'payment')).toBeNull();
});
it('requires both bank review and voucher creation grants', () => {
  const sectionAccess = { ...emptyAccess(), version: 1 };
  sectionAccess.scope = 'company';
  sectionAccess.privateFields = ['bankBalance'];
  sectionAccess.sections['/payment-vouchers'] = ['view', 'create'];
  const caps = {
    sectionAccess,
    roles: [],
    permissions: ['accounting.ledger.read', 'accounting.account.read', 'accounting.journal.create'],
  };
  expect(canPrepareBankVoucher(caps, 'payment')).toBe(false);
  sectionAccess.sections['/bank-review'] = ['view'];
  expect(canPrepareBankVoucher(caps, 'payment')).toBe(true);
  expect(canPrepareBankVoucher(caps, 'receive')).toBe(false);
  sectionAccess.privateFields = [];
  expect(canPrepareBankVoucher(caps, 'payment')).toBe(false);
});
it.each(['MYR', 'BDT'])(
  'binds saved rows, signed directions and immutable journal totals for %s',
  (currency) => {
    for (const kind of ['payment', 'receive'] as const) {
      const pay = kind === 'payment';
      const row = { rowHash, date, amount: pay ? '-10.2000' : '10.2000' };
      const review = {
        from: date,
        to: date,
        currency,
        revision: 3,
        ledgerVersion: '10',
        control: { rows: [row] },
        matches: [],
      } as unknown as BankReviewRevision;
      const source = bankPrefill(link, review, kind, currency);
      if (!source) throw Error('Expected prefill');
      expect(source.token).toBe('[BANK:' + bankAccount + ':' + rowHash + ']');
      expect(source.amount).toBe('10.2');
      const draft: JournalDraft = {
        voucherKind: kind,
        accountingDate: date,
        businessDate: date,
        description: source.description + ' · ' + source.token,
        lines: [
          {
            accountId: '01937000-0000-7000-8000-000000000002',
            amount: '10.2',
            currency,
            classification: pay ? 'expense' : 'income',
            direction: pay ? 'debit' : 'credit',
          },
          {
            accountId: bankAccount,
            amount: '10.20',
            currency,
            classification: 'asset',
            direction: pay ? 'credit' : 'debit',
          },
        ],
      };
      expect(validBankDraft(source, draft)).toBe(true);
      expect(validBankDraft(source, { ...draft, description: 'Other' })).toBe(false);
      expect(validBankDraft(source, { ...draft, accountingDate: '2026-11-16' })).toBe(false);
      expect(
        validBankDraft(source, {
          ...draft,
          lines: draft.lines.map((l) => ({ ...l, amount: '9' })),
        }),
      ).toBe(false);
      expect(
        validBankDraft(source, {
          ...draft,
          lines: draft.lines.map((l) => ({ ...l, accountId: 'other' })),
        }),
      ).toBe(false);
      expect(bankPrefill(link, review, pay ? 'receive' : 'payment', currency)).toBeUndefined();
      expect(bankPrefill(link, { ...review, revision: 4 }, kind, currency)).toBeUndefined();
      expect(bankPrefill(link, { ...review, currency: 'USD' }, kind, currency)).toBeUndefined();
      expect(
        bankPrefill(
          link,
          { ...review, matches: [{ ...row, lineIds: [bankAccount] }] },
          kind,
          currency,
        ),
      ).toBeUndefined();
      row.amount = pay ? '-1.2345' : '1.2345';
      expect(bankPrefill(link, review, kind, currency)).toBeUndefined();
    }
  },
);
