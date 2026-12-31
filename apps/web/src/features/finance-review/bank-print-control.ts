import { allowsSection, type BankReviewRevision } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { Capabilities } from '@/entities/workspace';
import type { BankRow } from './statement-files';

export function canPrintBankReview(caps: Capabilities) {
  return (
    caps.permissions.includes('accounting.ledger.read') &&
    caps.permissions.includes('accounting.account.read') &&
    allowsSection(caps.sectionAccess, '/bank-review') &&
    allowsSection(caps.sectionAccess, '/bank-review', 'print') &&
    (!caps.branchView ||
      (caps.branchView.id
        ? caps.branchView.choices.some((b) => b.id === caps.branchView?.id)
        : caps.branchView.companyWide))
  );
}

export function bankRowsVerified(
  control: BankReviewRevision['control'],
  rows: readonly Pick<BankRow, 'date' | 'amount' | 'reference'>[],
  hashes: ReadonlyMap<string, string>,
) {
  if (control?.rows.length !== rows.length) return false;
  const saved = new Map(control.rows.map((row) => [row.rowHash, row]));
  for (const row of rows) {
    const key = hashes.get(row.reference);
    const record = key && saved.get(key);
    if (!record || record.date !== row.date || !parseFinancialDecimal(record.amount).eq(row.amount))
      return false;
    saved.delete(record.rowHash);
  }
  return saved.size === 0;
}
