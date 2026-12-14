import { describe, expect, it } from 'vitest';
import type { JournalWorkflowSummary } from '@erp/contracts';
import { voucherPrintTotal, type VoucherLedger } from './voucher-print-data';

const workflow: JournalWorkflowSummary = {
  id: 'workflow',
  kind: 'post',
  status: 'posted',
  postedJournalId: 'journal',
  journalNumber: 'JV-2026-0001',
  accountingDate: '2026-12-14',
  originalJournalId: null,
  revision: 1,
  version: 5,
};

function ledger(): VoucherLedger {
  const line = (lineNumber: number, direction: 'debit' | 'credit', amount: string) => ({
    id: String(lineNumber),
    lineNumber,
    direction,
    description: 'Transfer',
    accountId: 'account-' + String(lineNumber),
    transactionCurrency: 'MYR',
    transactionAmount: amount,
    baseDebit: direction === 'debit' ? amount : '0.0000',
    baseCredit: direction === 'credit' ? amount : '0.0000',
  });
  return {
    journal: {
      id: 'journal',
      journalNumber: 'JV-2026-0001',
      accountingDate: '2026-12-14',
      description: 'Transfer',
      baseCurrency: 'MYR',
      sourceModule: 'manual_journal',
      sourceDocumentType: 'journal_workflow',
      sourceDocumentId: workflow.id,
    },
    lines: [
      line(1, 'debit', '9007199254740992.0001'),
      line(2, 'debit', '0.0002'),
      line(3, 'credit', '9007199254740992.0003'),
    ],
  };
}

describe('posted voucher print totals', () => {
  it.each(['contra', 'payment', 'receive'] as const)(
    'checks the %s voucher source',
    (voucherKind) => {
      const entry = ledger();
      const voucher = { ...workflow, voucherKind };
      expect(voucherPrintTotal(voucher, entry)).toBeNull();
      entry.journal = { ...entry.journal, sourceDocumentType: voucherKind + '_voucher' };
      expect(voucherPrintTotal(voucher, entry)).toBe('9007199254740992.0003');
    },
  );

  it('keeps exact fractional amounts, even on a reversed original', () => {
    expect(voucherPrintTotal(workflow, { ...ledger(), reversedById: 'reversal' })).toBe(
      '9007199254740992.0003',
    );
  });

  it('rejects drafts, reversals and mismatched documents', () => {
    for (const change of [
      { status: 'draft' },
      { kind: 'reverse' },
      { id: 'other' },
      { postedJournalId: 'other' },
      { journalNumber: 'other' },
      { accountingDate: '2026-12-15' },
    ] as const) {
      expect(voucherPrintTotal({ ...workflow, ...change }, ledger())).toBeNull();
    }
  });

  it('rejects unbalanced, duplicate, out-of-order and invalid lines', () => {
    for (const change of [
      { baseDebit: '0.0003' },
      { baseDebit: '0.00021' },
      { baseCredit: '1' },
      { id: '1' },
      { lineNumber: 4 },
    ]) {
      const entry = ledger();
      entry.lines = entry.lines.map((line) =>
        line.lineNumber === 2 ? { ...line, ...change } : line,
      );
      expect(voucherPrintTotal(workflow, entry)).toBeNull();
    }
  });
});
