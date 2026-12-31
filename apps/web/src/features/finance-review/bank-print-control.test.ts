import { describe, expect, it } from 'vitest';
import type { Capabilities } from '@/entities/workspace';
import { bankRowsVerified, canPrintBankReview } from './bank-print-control';
import { accessPolicySchema, emptyAccess } from '@erp/contracts';

describe('bank statement print', () => {
  it('requires a permitted branch and explicit print rights for assigned staff', () => {
    const access = accessPolicySchema.parse({
      ...emptyAccess(),
      sections: { '/bank-review': ['view', 'print'] },
      privateFields: ['bankBalance'],
    });
    const caps = {
      permissions: ['accounting.ledger.read', 'accounting.account.read'],
      sectionAccess: { ...access, version: 1 },
    } as Capabilities;
    expect(canPrintBankReview(caps)).toBe(true);
    expect(canPrintBankReview({ ...caps, permissions: ['accounting.ledger.read'] })).toBe(false);
    expect(
      canPrintBankReview({ ...caps, branchView: { companyWide: false, id: null, choices: [] } }),
    ).toBe(false);
    expect(
      canPrintBankReview({
        ...caps,
        sectionAccess: {
          ...access,
          version: 1,
          sections: { '/bank-review': ['view'] },
        },
      }),
    ).toBe(false);
  });
  it('rejects unsaved, substituted or incomplete statement inputs', () => {
    const row = { reference: 'REF01', date: '2026-12-01', amount: '15.00' };
    const hashes = new Map([[row.reference, 'hash']]);
    const control = {
      opening: '0',
      closing: '15',
      note: '',
      state: 'reconciled' as const,
      ledgerOpening: '0',
      ledgerClosing: '15',
      statementDifference: '0',
      adjustedDifference: '0',
      rows: [{ rowHash: 'hash', date: row.date, amount: '15.0000' }],
    };
    expect(bankRowsVerified(control, [row], hashes)).toBe(true);
    expect(bankRowsVerified(undefined, [row], hashes)).toBe(false);
    expect(bankRowsVerified(control, [], hashes)).toBe(false);
    expect(bankRowsVerified(control, [{ ...row, amount: '15.0001' }], hashes)).toBe(false);
    expect(bankRowsVerified(control, [{ ...row, reference: 'Changed' }], hashes)).toBe(false);
  });
});
