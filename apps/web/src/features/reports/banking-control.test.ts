import { describe, expect, it } from 'vitest';
import type { LedgerManagementReport } from '@erp/contracts';
import { verifyCashReport } from './ledger-print-data';
describe('Receipt and payment print control', () => {
  const snapshot = {
    from: '2026-12-30',
    to: '2026-12-30',
    baseCurrency: 'BDT',
    ledgerVersion: '1',
    cashOpening: '1.5501',
    cashClosing: '1.5501',
    items: [],
    groups: [],
    totals: { received: '0.0000', paid: '0.0000', adjustment: '0.0000' },
    nextCursor: null,
  } as LedgerManagementReport;
  it('ties to the scoped ledger without fetching cash book rows', () => {
    expect(verifyCashReport([snapshot], false).closing).toEqual('1.5501');
  });
  it('rejects even a 0.0001 imbalance and missing evidence', () => {
    expect(() => verifyCashReport([{ ...snapshot, cashClosing: '1.5500' }], false)).toThrow();
    expect(() => verifyCashReport([{ ...snapshot, cashOpening: undefined }], false)).toThrow();
  });
});
