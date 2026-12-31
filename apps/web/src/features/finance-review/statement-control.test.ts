import { expect, it } from 'vitest';
import { statementCheck } from './statement-control';
import { reconcileBank } from './matching';
import type { LedgerMovement } from '@erp/contracts';
it.each(['MYR', 'BDT'])('checks statement totals and ambiguous lines in %s', (currency) => {
  const movement = (id: string) =>
    ({
      id,
      accountingDate: '2026-12-30',
      journalNumber: 'J-' + id,
      transactionAmount: '12.0000',
      transactionCurrency: currency,
      direction: 'debit',
    }) as LedgerMovement;
  const stmt = (reference: string, ledger_references = '') => ({
    reference,
    date: '2026-12-30',
    currency,
    amount: '12.00',
    ledger_references,
    evidence: 'Test',
  });
  const rows = [movement('a'), movement('b')];
  expect(reconcileBank([stmt('r1')], rows)[0]?.eligible).toBe(false);
  expect(reconcileBank([stmt('r1', 'a'), stmt('r2', 'b')], rows).every((m) => m.eligible)).toBe(
    true,
  );
  expect(reconcileBank([stmt('r1', 'a'), stmt('r2', 'a')], rows).some((m) => m.eligible)).toBe(
    false,
  );
  expect(statementCheck('-1.5', '10.4999', [stmt('r1')])?.difference).toBe('0.0001');
  expect(statementCheck('-1.5', '10.5', [stmt('r1')])?.difference).toBe('0.0000');
  expect(statementCheck('', '0', [])).toBeUndefined();
});
