import { describe, expect, it } from 'vitest';
import {
  buildFormulaSafeAccountsCsv,
  validateCoaImportCsv,
  type ExistingCompanyAccountSummary,
} from '../src/modules/accounting/account-import/domain/coa-csv-validator';
import {
  formatDocumentNumberPreview,
  generateMonthlyAccountingPeriods,
  parseSafeCsv,
  sanitizeCsvExportCell,
  validateAccountingPeriodTransition,
  validateControlAccountClassification,
  validateFinancialYearTransition,
  validateSubcategoryForClassification,
} from '../src/modules/accounting/shared/domain/accounting-policies';

describe('Phase 04 Accounting Domain Policies & CSV Migration Validator', () => {
  it('generates exact gapless monthly periods for leap years, non-calendar FYs, and short transition years', () => {
    // 1. Leap year 2024 calendar year
    const leap2024 = generateMonthlyAccountingPeriods({
      fyCode: 'FY2024',
      startDate: '2024-01-01',
      endDate: '2024-12-31',
      includeAdjustmentPeriod: true,
    });
    expect(leap2024).toHaveLength(13);
    expect(leap2024[1]).toMatchObject({
      periodNumber: 2,
      code: 'FY2024-P02',
      startDate: '2024-02-01',
      endDate: '2024-02-29',
      periodType: 'ordinary',
    });
    expect(leap2024[12]).toMatchObject({
      periodNumber: 13,
      code: 'FY2024-ADJ13',
      periodType: 'adjustment',
      startDate: '2024-12-31',
      endDate: '2024-12-31',
    });

    // 2. Non-calendar Jul 2026 -> Jun 2027 (common Malaysian Sdn Bhd FYE 30 June)
    const nonCal = generateMonthlyAccountingPeriods({
      fyCode: 'FY2027',
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      includeAdjustmentPeriod: false,
    });
    expect(nonCal).toHaveLength(12);
    expect(nonCal[0]).toMatchObject({ startDate: '2026-07-01', endDate: '2026-07-31' });
    expect(nonCal[7]).toMatchObject({ startDate: '2027-02-01', endDate: '2027-02-28' });
    expect(nonCal[11]).toMatchObject({ startDate: '2027-06-01', endDate: '2027-06-30' });

    // 3. Short transition year (e.g. 6 months upon incorporation)
    const shortFy = generateMonthlyAccountingPeriods({
      fyCode: 'FY2026S',
      startDate: '2026-07-15',
      endDate: '2026-12-31',
    });
    expect(shortFy).toHaveLength(6);
    expect(shortFy[0]).toMatchObject({ startDate: '2026-07-15', endDate: '2026-07-31' });
    expect(shortFy[5]).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-31' });

    // 4. Rejects inverted date ranges
    expect(() =>
      generateMonthlyAccountingPeriods({
        fyCode: 'BAD',
        startDate: '2026-12-31',
        endDate: '2026-01-01',
      }),
    ).toThrow(/startDate cannot be after endDate/i);
  });

  it('enforces Financial Year and Accounting Period state machines and explicitly blocks premature closed status', () => {
    expect(validateFinancialYearTransition('draft', 'open').valid).toBe(true);
    expect(validateFinancialYearTransition('open', 'closing_pending').valid).toBe(true);
    expect(validateFinancialYearTransition('draft', 'closing_pending').valid).toBe(false);

    const closedFy = validateFinancialYearTransition('open', 'closed');
    expect(closedFy.valid).toBe(false);
    expect(closedFy.code).toBe('YEAR_END_CLOSING_WORKFLOW_REQUIRED');

    expect(validateAccountingPeriodTransition('draft', 'open')).toMatchObject({
      valid: true,
      requiredPermission: 'accounting.period.manage',
      isReopen: false,
    });
    expect(validateAccountingPeriodTransition('open', 'soft_locked')).toMatchObject({
      valid: true,
      requiredPermission: 'accounting.period.lock',
      isReopen: false,
    });
    expect(validateAccountingPeriodTransition('soft_locked', 'hard_locked')).toMatchObject({
      valid: true,
      requiredPermission: 'accounting.period.lock',
      isReopen: false,
    });
    expect(validateAccountingPeriodTransition('hard_locked', 'open')).toMatchObject({
      valid: true,
      requiredPermission: 'accounting.period.reopen',
      isReopen: true,
    });
    // Cannot jump directly from open -> hard_locked or mark closed
    expect(validateAccountingPeriodTransition('open', 'hard_locked').valid).toBe(false);
    expect(validateAccountingPeriodTransition('hard_locked', 'closed')).toMatchObject({
      valid: false,
      code: 'PERIOD_CLOSING_WORKFLOW_REQUIRED',
    });
  });

  it('validates account classification/subcategory pairings and travel control-account rules', () => {
    expect(validateSubcategoryForClassification('asset', 'current_asset').valid).toBe(true);
    expect(validateSubcategoryForClassification('asset', 'operating_revenue').valid).toBe(false);
    expect(validateSubcategoryForClassification('expense', 'direct_cost').valid).toBe(true);
    expect(validateSubcategoryForClassification('income', 'direct_cost').valid).toBe(false);

    // Travel accounting separation invariants:
    // Customer advances & agent wallet liabilities MUST be liabilities, airline deposits MUST be assets
    expect(validateControlAccountClassification('customer_advances', 'liability').valid).toBe(true);
    expect(validateControlAccountClassification('customer_advances', 'income').valid).toBe(false);
    expect(
      validateControlAccountClassification('agent_wallet_liabilities', 'liability').valid,
    ).toBe(true);
    expect(validateControlAccountClassification('agent_wallet_liabilities', 'income').valid).toBe(
      false,
    );
    expect(validateControlAccountClassification('airline_deposits', 'asset').valid).toBe(true);
    expect(validateControlAccountClassification('airline_deposits', 'expense').valid).toBe(false);
    expect(validateControlAccountClassification('iata_bsp_payable', 'liability').valid).toBe(true);
    expect(validateControlAccountClassification('fx_gains', 'income').valid).toBe(true);
    expect(validateControlAccountClassification('fx_losses', 'expense').valid).toBe(true);
  });

  it('formats non-consuming document numbering previews and neutralizes OWASP CSV formula injection', () => {
    expect(
      formatDocumentNumberPreview({
        prefix: 'INV',
        separator: '-',
        sequenceLength: 6,
        startingValue: 1,
        includeFinancialYear: true,
        includeBranchCode: true,
        financialYearLabel: 'FY2026',
        branchCode: 'kul',
        sampleSequenceOffset: 41,
      }),
    ).toBe('INV-KUL-FY2026-000042');

    // Formula injection neutralization
    expect(sanitizeCsvExportCell('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(sanitizeCsvExportCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvExportCell('-1+1')).toBe("'-1+1");
    expect(sanitizeCsvExportCell('@HYPERLINK("http://evil")')).toBe(
      '"\'@HYPERLINK(""http://evil"")"',
    );
    expect(sanitizeCsvExportCell('Normal, "Quoted" Name')).toBe('"Normal, ""Quoted"" Name"');

    // Safe CSV parser handles UTF-8 BOM, CRLF, quoted commas and rejects unclosed quotes
    const parsed = parseSafeCsv('\uFEFFcode,name\r\n1000,"Assets, Current"\r\n');
    expect(parsed.headers).toEqual(['code', 'name']);
    expect(parsed.rows).toEqual([{ code: '1000', name: 'Assets, Current' }]);
    expect(() => parseSafeCsv('code,name\n1000,"unclosed')).toThrow(/unclosed quoted string/i);
  });

  it('validates COA CSV imports strictly without guessing classifications, catches cycles/conflicts, and exports formula-safe CSV', () => {
    const existing = new Map<string, ExistingCompanyAccountSummary>([
      [
        '1000',
        {
          id: '01937000-0000-7000-8000-000000009901',
          code: '1000',
          classification: 'asset',
          isPostingAccount: false,
          hierarchyDepth: 0,
        },
      ],
      [
        '1110',
        {
          id: '01937000-0000-7000-8000-000000009902',
          code: '1110',
          classification: 'asset',
          isPostingAccount: true,
          hierarchyDepth: 1,
        },
      ],
    ]);
    const validCurrencies = new Set(['MYR', 'USD', 'SGD']);

    // 1. Valid topological batch (child listed BEFORE parent in CSV, plus contra asset account)
    const validCsv = [
      'code,name,classification,reporting_subcategory,normal_balance,parent_code,is_posting_account,is_control_account,is_contra,currency_code',
      '1590,Accumulated Depreciation - Office Equipment,asset,non_current_asset,credit,1500,true,false,true,MYR',
      '1500,Property Plant and Equipment,asset,non_current_asset,debit,1000,false,false,false,',
    ].join('\n');

    const validReport = validateCoaImportCsv({
      csvContent: validCsv,
      existingAccounts: existing,
      validCurrencies,
    });
    expect(validReport.valid).toBe(true);
    expect(validReport.errors).toHaveLength(0);
    // Topological sort MUST place parent 1500 before child 1590
    expect(validReport.normalizedRows.map((r) => r.code)).toEqual(['1500', '1590']);
    expect(validReport.normalizedRows[1]?.isContra).toBe(true);

    // 2. Comprehensive invalid batch: unknown classification, existing conflict, duplicate code,
    //    missing parent, posting parent, circular cycle, invalid currency
    const invalidCsv = [
      'code,name,classification,reporting_subcategory,normal_balance,parent_code,is_posting_account,currency_code',
      '1000,Duplicate Existing,asset,current_asset,debit,,false,',
      '2001,Unknown Class,mystery_class,current_asset,debit,,true,',
      '2002,Duplicate In Batch,liability,current_liability,credit,,true,',
      '2002,Duplicate In Batch 2,liability,current_liability,credit,,true,',
      '2003,Orphan Account,asset,current_asset,debit,9999,true,',
      '2004,Child Of Posting,asset,current_asset,debit,1110,true,',
      '3001,Cycle A,equity,retained_earnings,credit,3002,false,',
      '3002,Cycle B,equity,retained_earnings,credit,3001,false,',
      '4001,Invalid Currency,income,operating_revenue,credit,,true,ZZZ',
    ].join('\n');

    const invalidReport = validateCoaImportCsv({
      csvContent: invalidCsv,
      existingAccounts: existing,
      validCurrencies,
    });
    expect(invalidReport.valid).toBe(false);
    const errorCodes = new Set(invalidReport.errors.map((e) => e.errorCode));
    expect(errorCodes.has('EXISTING_ACCOUNT_CONFLICT')).toBe(true);
    expect(errorCodes.has('UNKNOWN_CLASSIFICATION')).toBe(true);
    expect(errorCodes.has('DUPLICATE_CSV_ACCOUNT_CODE')).toBe(true);
    expect(errorCodes.has('MISSING_PARENT_ACCOUNT')).toBe(true);
    expect(errorCodes.has('PARENT_MUST_BE_GROUP_ACCOUNT')).toBe(true);
    expect(errorCodes.has('CIRCULAR_HIERARCHY')).toBe(true);
    expect(errorCodes.has('INVALID_CURRENCY_CODE')).toBe(true);

    // 3. Export neutralizes malicious account names
    const exported = buildFormulaSafeAccountsCsv([
      {
        code: '1111',
        name: '=IMPORTXML("http://evil.invalid","//a")',
        classification: 'asset',
        reportingSubcategory: 'current_asset',
        parentCode: '1000',
        normalBalance: 'debit',
        isContra: false,
        isPostingAccount: true,
        isControlAccount: false,
        status: 'active',
        currencyCode: 'MYR',
        externalAccountRef: null,
        reportingGroupCode: 'CASH',
        description: '+dangerous',
      },
    ]);
    expect(exported).toContain('"\'=IMPORTXML(');
    expect(exported).toContain("'+dangerous");
  });
});
