import {
  AccountClassificationSchema,
  AccountCodeSchema,
  AccountReportingSubcategorySchema,
  NormalBalanceDirectionSchema,
  type AccountClassification,
  type AccountReportingSubcategory,
  type NormalBalanceDirection,
} from '@erp/contracts';
import {
  parseSafeCsv,
  sanitizeCsvExportCell,
  validateSubcategoryForClassification,
} from '../../shared/domain/accounting-policies';

/**
 * Pure Domain CSV Chart of Accounts Migration Validator & Formula-Safe Exporter (Section 20).
 *
 * Documented UTF-8 CSV Import Columns:
 *   Required: code, name, classification, reporting_subcategory, normal_balance
 *   Optional: parent_code, is_posting_account, is_control_account, is_contra,
 *             status, currency_code, external_account_ref, description, reporting_group_code
 */

export const REQUIRED_COA_CSV_HEADERS = [
  'code',
  'name',
  'classification',
  'reporting_subcategory',
  'normal_balance',
] as const;

export interface CoaCsvRowError {
  readonly rowNumber: number;
  readonly code: string;
  readonly field: string;
  readonly errorCode: string;
  readonly message: string;
}

export interface NormalizedCoaImportRow {
  readonly rowNumber: number;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly classification: AccountClassification;
  readonly reportingSubcategory: AccountReportingSubcategory;
  readonly parentCode: string | null;
  readonly normalBalance: NormalBalanceDirection;
  readonly isContra: boolean;
  readonly isPostingAccount: boolean;
  readonly isControlAccount: boolean;
  readonly status: 'draft' | 'active';
  readonly currencyCode: string | null;
  readonly externalAccountRef: string | null;
  readonly reportingGroupCode: string | null;
}

export interface CoaCsvValidationReport {
  readonly valid: boolean;
  readonly validationDigest?: string;
  readonly totalRows: number;
  readonly validRowCount: number;
  readonly invalidRowCount: number;
  readonly missingRequiredHeaders: readonly string[];
  readonly errors: readonly CoaCsvRowError[];
  readonly normalizedRows: readonly NormalizedCoaImportRow[];
}

export interface ExistingCompanyAccountSummary {
  readonly id: string;
  readonly code: string;
  readonly classification: AccountClassification;
  readonly isPostingAccount: boolean;
  readonly hierarchyDepth: number;
}

function parseBooleanCell(raw: string | undefined, defaultVal: boolean): boolean | null {
  if (raw === undefined || raw === '') return defaultVal;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  return null;
}

export function validateCoaImportCsv(params: {
  readonly csvContent: string;
  readonly existingAccounts: ReadonlyMap<string, ExistingCompanyAccountSummary>;
  readonly validCurrencies: ReadonlySet<string>;
}): CoaCsvValidationReport {
  let parsed: ReturnType<typeof parseSafeCsv>;
  try {
    parsed = parseSafeCsv(params.csvContent);
  } catch (err) {
    return {
      valid: false,
      totalRows: 0,
      validRowCount: 0,
      invalidRowCount: 0,
      missingRequiredHeaders: [],
      errors: [
        {
          rowNumber: 0,
          code: '',
          field: 'csv',
          errorCode: 'CSV_PARSE_ERROR',
          message: err instanceof Error ? err.message : 'Unable to parse CSV content.',
        },
      ],
      normalizedRows: [],
    };
  }

  const headerSet = new Set(parsed.headers);
  const missingRequiredHeaders = REQUIRED_COA_CSV_HEADERS.filter((h) => !headerSet.has(h));
  if (missingRequiredHeaders.length > 0) {
    return {
      valid: false,
      totalRows: parsed.rows.length,
      validRowCount: 0,
      invalidRowCount: parsed.rows.length,
      missingRequiredHeaders,
      errors: [
        {
          rowNumber: 1,
          code: '',
          field: 'headers',
          errorCode: 'MISSING_REQUIRED_HEADERS',
          message: `Missing required CSV header columns: ${missingRequiredHeaders.join(', ')}.`,
        },
      ],
      normalizedRows: [],
    };
  }

  if (parsed.rows.length === 0) {
    return {
      valid: false,
      totalRows: 0,
      validRowCount: 0,
      invalidRowCount: 0,
      missingRequiredHeaders: [],
      errors: [
        {
          rowNumber: 0,
          code: '',
          field: 'csv',
          errorCode: 'EMPTY_CSV_BATCH',
          message: 'CSV file contains headers only and no account rows.',
        },
      ],
      normalizedRows: [],
    };
  }

  const errors: CoaCsvRowError[] = [];
  const batchByCode = new Map<string, NormalizedCoaImportRow>();
  const invalidRowNumbers = new Set<number>();

  const recordError = (
    rowNumber: number,
    code: string,
    field: string,
    errorCode: string,
    message: string,
  ): void => {
    invalidRowNumbers.add(rowNumber);
    errors.push({ rowNumber, code, field, errorCode, message });
  };

  // Pass 1: Field, classification, uniqueness, currency & conflict validation (NEVER guess classifications!)
  for (let i = 0; i < parsed.rows.length; i += 1) {
    const raw = parsed.rows[i] ?? {};
    const rowNumber = i + 2; // 1-indexed with header row
    const code = (raw.code ?? '').trim();
    const name = (raw.name ?? '').trim();
    const rawClass = (raw.classification ?? '').trim().toLowerCase();
    const rawSubcat = (raw.reporting_subcategory ?? '').trim().toLowerCase();
    const rawNormal = (raw.normal_balance ?? '').trim().toLowerCase();
    const parentCode = (raw.parent_code ?? '').trim() || null;
    const currencyCode = (raw.currency_code ?? '').trim().toUpperCase() || null;
    const rawStatus = (raw.status ?? 'active').trim().toLowerCase();

    let rowHasError = false;

    const codeParse = AccountCodeSchema.safeParse(code);
    if (!codeParse.success) {
      recordError(
        rowNumber,
        code,
        'code',
        'INVALID_ACCOUNT_CODE',
        'Missing or invalid account code.',
      );
      rowHasError = true;
    }

    if (name.length < 2 || name.length > 200) {
      recordError(
        rowNumber,
        code,
        'name',
        'INVALID_ACCOUNT_NAME',
        'Account name must be between 2 and 200 characters.',
      );
      rowHasError = true;
    }

    const classParse = AccountClassificationSchema.safeParse(rawClass);
    if (!classParse.success) {
      recordError(
        rowNumber,
        code,
        'classification',
        'UNKNOWN_CLASSIFICATION',
        `Unknown account classification "${rawClass}". Must explicitly be asset, liability, equity, income, or expense (never guessed).`,
      );
      rowHasError = true;
    }

    const subcatParse = AccountReportingSubcategorySchema.safeParse(rawSubcat);
    if (!subcatParse.success) {
      recordError(
        rowNumber,
        code,
        'reporting_subcategory',
        'UNKNOWN_SUBCATEGORY',
        `Unknown reporting_subcategory "${rawSubcat}".`,
      );
      rowHasError = true;
    } else if (classParse.success) {
      const subCheck = validateSubcategoryForClassification(classParse.data, subcatParse.data);
      if (!subCheck.valid) {
        recordError(
          rowNumber,
          code,
          'reporting_subcategory',
          subCheck.code ?? 'INCOMPATIBLE_ACCOUNT_SUBCATEGORY',
          subCheck.message ?? 'Incompatible subcategory.',
        );
        rowHasError = true;
      }
    }

    const normalParse = NormalBalanceDirectionSchema.safeParse(rawNormal);
    if (!normalParse.success) {
      recordError(
        rowNumber,
        code,
        'normal_balance',
        'INVALID_NORMAL_BALANCE',
        `Invalid normal_balance "${rawNormal}"; must be debit or credit.`,
      );
      rowHasError = true;
    }

    const isPosting = parseBooleanCell(raw.is_posting_account, true);
    if (isPosting === null) {
      recordError(
        rowNumber,
        code,
        'is_posting_account',
        'INVALID_BOOLEAN',
        'is_posting_account must be true or false.',
      );
      rowHasError = true;
    }

    const isControl = parseBooleanCell(raw.is_control_account, false);
    if (isControl === null) {
      recordError(
        rowNumber,
        code,
        'is_control_account',
        'INVALID_BOOLEAN',
        'is_control_account must be true or false.',
      );
      rowHasError = true;
    }

    const isContra = parseBooleanCell(raw.is_contra, false);
    if (isContra === null) {
      recordError(
        rowNumber,
        code,
        'is_contra',
        'INVALID_BOOLEAN',
        'is_contra must be true or false.',
      );
      rowHasError = true;
    }

    if (isControl === true && isPosting === false) {
      recordError(
        rowNumber,
        code,
        'is_control_account',
        'CONTROL_MUST_BE_POSTING',
        'Control accounts must have is_posting_account = true.',
      );
      rowHasError = true;
    }

    if (rawStatus !== 'draft' && rawStatus !== 'active') {
      recordError(
        rowNumber,
        code,
        'status',
        'INVALID_IMPORT_STATUS',
        `Imported account status "${rawStatus}" must be "draft" or "active".`,
      );
      rowHasError = true;
    }

    if (currencyCode && !params.validCurrencies.has(currencyCode)) {
      recordError(
        rowNumber,
        code,
        'currency_code',
        'INVALID_CURRENCY_CODE',
        `Currency "${currencyCode}" is not in the active ISO 4217 currency registry.`,
      );
      rowHasError = true;
    }

    if (code && batchByCode.has(code)) {
      recordError(
        rowNumber,
        code,
        'code',
        'DUPLICATE_CSV_ACCOUNT_CODE',
        `Duplicate account code "${code}" inside CSV batch.`,
      );
      rowHasError = true;
    }

    if (code && params.existingAccounts.has(code)) {
      recordError(
        rowNumber,
        code,
        'code',
        'EXISTING_ACCOUNT_CONFLICT',
        `Account code "${code}" already exists in this legal company.`,
      );
      rowHasError = true;
    }

    if (parentCode && parentCode === code) {
      recordError(
        rowNumber,
        code,
        'parent_code',
        'SELF_PARENT_PROHIBITED',
        `Account "${code}" cannot reference itself as parent_code.`,
      );
      rowHasError = true;
    }

    if (!rowHasError && classParse.success && subcatParse.success && normalParse.success) {
      batchByCode.set(code, {
        rowNumber,
        code,
        name,
        description: (raw.description ?? '').trim() || null,
        classification: classParse.data,
        reportingSubcategory: subcatParse.data,
        parentCode,
        normalBalance: normalParse.data,
        isContra: isContra ?? false,
        isPostingAccount: isPosting ?? true,
        isControlAccount: isControl ?? false,
        status: rawStatus as 'draft' | 'active',
        currencyCode,
        externalAccountRef: (raw.external_account_ref ?? '').trim() || null,
        reportingGroupCode: (raw.reporting_group_code ?? '').trim() || null,
      });
    }
  }

  // Pass 2: Parent existence, parent group-account eligibility, classification match, cycle & depth validation
  for (const row of batchByCode.values()) {
    if (!row.parentCode) continue;

    const batchParent = batchByCode.get(row.parentCode);
    const existingParent = params.existingAccounts.get(row.parentCode);

    const resolvedParent = batchParent ?? existingParent;
    if (!resolvedParent) {
      recordError(
        row.rowNumber,
        row.code,
        'parent_code',
        'MISSING_PARENT_ACCOUNT',
        `Parent account code "${row.parentCode}" does not exist in this batch or company COA.`,
      );
      continue;
    }

    const parentPosting = resolvedParent.isPostingAccount;
    const parentClass = resolvedParent.classification;

    if (parentPosting) {
      recordError(
        row.rowNumber,
        row.code,
        'parent_code',
        'PARENT_MUST_BE_GROUP_ACCOUNT',
        `Parent account "${row.parentCode}" is a posting account; only group accounts can have children.`,
      );
    }

    if (parentClass !== row.classification) {
      recordError(
        row.rowNumber,
        row.code,
        'parent_code',
        'INCOMPATIBLE_PARENT_CLASSIFICATION',
        `Account "${row.code}" (${row.classification}) does not match parent "${row.parentCode}" (${parentClass}).`,
      );
    }

    // Cycle & max depth (8) detection walking ancestors
    const seen = new Set<string>([row.code]);
    let cursor: string | null = row.parentCode;
    let depth = 1;
    while (cursor) {
      if (seen.has(cursor)) {
        recordError(
          row.rowNumber,
          row.code,
          'parent_code',
          'CIRCULAR_HIERARCHY',
          `Circular parent_code hierarchy detected involving "${row.code}".`,
        );
        break;
      }
      seen.add(cursor);
      const nextBatch = batchByCode.get(cursor);
      if (nextBatch) {
        depth += 1;
        cursor = nextBatch.parentCode;
      } else {
        const nextExisting = params.existingAccounts.get(cursor);
        depth += nextExisting ? nextExisting.hierarchyDepth : 1;
        cursor = null;
      }
      if (depth > 8) {
        recordError(
          row.rowNumber,
          row.code,
          'parent_code',
          'COA_MAX_DEPTH_EXCEEDED',
          `Account "${row.code}" exceeds maximum hierarchy depth of 8 levels.`,
        );
        break;
      }
    }
  }

  // Topological sort (parents before children) for valid rows
  const validRows = [...batchByCode.values()].filter((r) => !invalidRowNumbers.has(r.rowNumber));
  const sorted: NormalizedCoaImportRow[] = [];
  const emitted = new Set<string>(params.existingAccounts.keys());
  const remaining = new Map(validRows.map((r) => [r.code, r]));

  let progressed = true;
  while (remaining.size > 0 && progressed) {
    progressed = false;
    for (const [code, row] of remaining) {
      if (!row.parentCode || emitted.has(row.parentCode)) {
        sorted.push(row);
        emitted.add(code);
        remaining.delete(code);
        progressed = true;
      }
    }
  }
  for (const leftover of remaining.values()) {
    sorted.push(leftover);
  }

  const invalidRowCount = invalidRowNumbers.size;
  const totalRows = parsed.rows.length;

  return {
    valid: errors.length === 0,
    totalRows,
    validRowCount: totalRows - invalidRowCount,
    invalidRowCount,
    missingRequiredHeaders: [],
    errors,
    normalizedRows: sorted,
  };
}

export function buildFormulaSafeAccountsCsv(
  accounts: readonly {
    readonly code: string;
    readonly name: string;
    readonly classification: string;
    readonly reportingSubcategory: string;
    readonly parentCode: string | null;
    readonly normalBalance: string;
    readonly isContra: boolean;
    readonly isPostingAccount: boolean;
    readonly isControlAccount: boolean;
    readonly status: string;
    readonly currencyCode: string | null;
    readonly externalAccountRef: string | null;
    readonly reportingGroupCode: string | null;
    readonly description: string | null;
  }[],
): string {
  const headers = [
    'code',
    'name',
    'classification',
    'reporting_subcategory',
    'parent_code',
    'normal_balance',
    'is_contra',
    'is_posting_account',
    'is_control_account',
    'status',
    'currency_code',
    'external_account_ref',
    'reporting_group_code',
    'description',
  ];

  const lines = [headers.join(',')];
  for (const a of accounts) {
    lines.push(
      [
        sanitizeCsvExportCell(a.code),
        sanitizeCsvExportCell(a.name),
        sanitizeCsvExportCell(a.classification),
        sanitizeCsvExportCell(a.reportingSubcategory),
        sanitizeCsvExportCell(a.parentCode),
        sanitizeCsvExportCell(a.normalBalance),
        sanitizeCsvExportCell(a.isContra),
        sanitizeCsvExportCell(a.isPostingAccount),
        sanitizeCsvExportCell(a.isControlAccount),
        sanitizeCsvExportCell(a.status),
        sanitizeCsvExportCell(a.currencyCode),
        sanitizeCsvExportCell(a.externalAccountRef),
        sanitizeCsvExportCell(a.reportingGroupCode),
        sanitizeCsvExportCell(a.description),
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
