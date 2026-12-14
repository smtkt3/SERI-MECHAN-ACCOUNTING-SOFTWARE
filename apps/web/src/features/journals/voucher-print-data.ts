import type { JournalWorkflowSummary, PostedJournal, PostedJournalLine } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';

export interface VoucherLedger {
  journal: Pick<
    PostedJournal,
    | 'id'
    | 'journalNumber'
    | 'accountingDate'
    | 'description'
    | 'baseCurrency'
    | 'sourceModule'
    | 'sourceDocumentType'
    | 'sourceDocumentId'
  >;
  lines: Pick<
    PostedJournalLine,
    | 'id'
    | 'lineNumber'
    | 'accountId'
    | 'description'
    | 'direction'
    | 'baseDebit'
    | 'baseCredit'
    | 'transactionCurrency'
    | 'transactionAmount'
  >[];
  reversedById?: string | null;
}

export function voucherPrintTotal(workflow: JournalWorkflowSummary, entry: VoucherLedger) {
  const { journal, lines } = entry;
  if (
    workflow.status !== 'posted' ||
    workflow.kind !== 'post' ||
    !journal.journalNumber ||
    journal.id !== workflow.postedJournalId ||
    (workflow.accountingDate && workflow.accountingDate !== journal.accountingDate) ||
    journal.journalNumber !== workflow.journalNumber ||
    journal.sourceModule !== 'manual_journal' ||
    journal.sourceDocumentType !==
      (workflow.voucherKind ? workflow.voucherKind + '_voucher' : 'journal_workflow') ||
    journal.sourceDocumentId !== workflow.id ||
    lines.length < 2 ||
    new Set(lines.map((line) => line.id)).size !== lines.length
  )
    return null;
  try {
    let debit = parseFinancialDecimal('0');
    let credit = parseFinancialDecimal('0');
    for (const [index, line] of lines.entries()) {
      if (line.lineNumber !== index + 1) return null;
      const dr = parseFinancialDecimal(line.baseDebit);
      const cr = parseFinancialDecimal(line.baseCredit);
      if (line.direction === 'debit' && dr.gt(0) && cr.isZero()) debit = debit.plus(dr);
      else if (line.direction === 'credit' && cr.gt(0) && dr.isZero()) credit = credit.plus(cr);
      else return null;
    }
    return debit.eq(credit) ? debit.toFixed(4) : null;
  } catch {
    return null;
  }
}
