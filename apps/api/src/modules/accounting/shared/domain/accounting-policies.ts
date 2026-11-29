import type {
  AccountClassification,
  AccountingPeriodStatus,
  AccountReportingSubcategory,
  ControlAccountPurpose,
  FinancialYearStatus,
} from '@erp/contracts';
import { MAX_COA_IMPORT_ROWS } from '@erp/contracts';

/**
 * Pure domain policies for Phase 04 Financial Configuration, Fiscal Calendar, COA,
 * Control Accounts, Document Numbering & CSV Import/Export.
 *
 * STRICT DOMAIN PURITY: ZERO imports of NestJS, Fastify, Prisma, pg, or infrastructure.
 */

export interface DomainPolicyResult {
  readonly valid: boolean;
  readonly code?: string;
  readonly message?: string;
}

const VALID_SUBCATEGORIES_BY_CLASSIFICATION: Readonly<
  Record<AccountClassification, ReadonlySet<AccountReportingSubcategory>>
> = {
  asset: new Set(['current_asset', 'non_current_asset']),
  liability: new Set(['current_liability', 'non_current_liability']),
  equity: new Set(['share_capital_reserves', 'retained_earnings']),
  income: new Set(['operating_revenue', 'other_income']),
  expense: new Set([
    'direct_cost',
    'operating_expense',
    'finance_cost',
    'other_expense',
    'tax_expense',
  ]),
};

export function validateSubcategoryForClassification(
  classification: AccountClassification,
  subcategory: AccountReportingSubcategory,
): DomainPolicyResult {
  const allowed = VALID_SUBCATEGORIES_BY_CLASSIFICATION[classification];
  if (!allowed.has(subcategory)) {
    return {
      valid: false,
      code: 'INCOMPATIBLE_ACCOUNT_SUBCATEGORY',
      message: `Reporting subcategory "${subcategory}" is not valid for root classification "${classification}".`,
    };
  }
  return { valid: true };
}

export const EXPECTED_CLASSIFICATION_BY_CONTROL_PURPOSE: Readonly<
  Partial<Record<ControlAccountPurpose, AccountClassification>>
> = {
  trade_receivables: 'asset',
  b2b_agent_receivables: 'asset',
  airline_deposits: 'asset',
  airline_refunds_receivable: 'asset',
  payment_gateway_clearing: 'asset',
  bank_clearing: 'asset',
  trade_payables: 'liability',
  agent_wallet_liabilities: 'liability',
  customer_advances: 'liability',
  iata_bsp_payable: 'liability',
  direct_airline_payable: 'liability',
  customer_refunds_payable: 'liability',
  payroll_payable: 'liability',
  statutory_liabilities: 'liability',
  tax_payable: 'liability',
  fx_gains: 'income',
  fx_losses: 'expense',
  retained_earnings: 'equity',
};

export function validateControlAccountClassification(
  purpose: ControlAccountPurpose,
  actualClassification: AccountClassification,
): DomainPolicyResult {
  const expected = EXPECTED_CLASSIFICATION_BY_CONTROL_PURPOSE[purpose];
  if (expected && actualClassification !== expected) {
    return {
      valid: false,
      code: 'INVALID_CONTROL_ACCOUNT_CLASSIFICATION',
      message: `Control account purpose "${purpose}" requires root classification "${expected}", received "${actualClassification}".`,
    };
  }
  return { valid: true };
}

/**
 * Controlled Financial Year status transitions (Phase 04 Section 8).
 * Explicitly blocks transitioning to `closed` in Phase 04 — year-end closing workflows belong to later phases.
 */
export function validateFinancialYearTransition(
  current: FinancialYearStatus,
  next: FinancialYearStatus,
): DomainPolicyResult {
  if (next === 'closed') {
    return {
      valid: false,
      code: 'YEAR_END_CLOSING_WORKFLOW_REQUIRED',
      message:
        'A financial year cannot be declared closed via a status toggle; formal year-end closing workflows belong to later phases.',
    };
  }
  if (current === next) {
    return { valid: true };
  }
  const allowed: Record<FinancialYearStatus, readonly FinancialYearStatus[]> = {
    draft: ['open'],
    open: ['closing_pending'],
    closing_pending: ['open'],
    closed: [],
  };
  if (!allowed[current].includes(next)) {
    return {
      valid: false,
      code: 'INVALID_FINANCIAL_YEAR_TRANSITION',
      message: `Cannot transition financial year from "${current}" to "${next}".`,
    };
  }
  return { valid: true };
}

/**
 * Controlled Accounting Period status transitions (Phase 04 Section 9).
 * Explicitly blocks transitioning to `closed` in Phase 04 without full closing/reconciliation workflow.
 */
export function validateAccountingPeriodTransition(
  current: AccountingPeriodStatus,
  next: AccountingPeriodStatus,
): {
  readonly valid: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly requiredPermission?:
    'accounting.period.manage' | 'accounting.period.lock' | 'accounting.period.reopen';
  readonly isReopen?: boolean;
} {
  if (next === 'closed') {
    return {
      valid: false,
      code: 'PERIOD_CLOSING_WORKFLOW_REQUIRED',
      message:
        'An accounting period cannot be declared fully closed merely by updating its status; full closing and reconciliation belong to later phases.',
    };
  }
  if (current === next) {
    return { valid: true, requiredPermission: 'accounting.period.manage', isReopen: false };
  }
  if (current === 'draft' && next === 'open') {
    return { valid: true, requiredPermission: 'accounting.period.manage', isReopen: false };
  }
  if (
    (current === 'open' && next === 'soft_locked') ||
    (current === 'soft_locked' && next === 'hard_locked')
  ) {
    return { valid: true, requiredPermission: 'accounting.period.lock', isReopen: false };
  }
  if ((current === 'soft_locked' || current === 'hard_locked') && next === 'open') {
    return { valid: true, requiredPermission: 'accounting.period.reopen', isReopen: true };
  }
  return {
    valid: false,
    code: 'INVALID_ACCOUNTING_PERIOD_TRANSITION',
    message: `Cannot transition accounting period from "${current}" to "${next}".`,
  };
}

export interface GeneratedPeriodSlice {
  readonly periodNumber: number;
  readonly code: string;
  readonly name: string;
  readonly periodType: 'ordinary' | 'adjustment';
  readonly startDate: string;
  readonly endDate: string;
}

function parseUtcDate(iso: string): Date {
  const parts = iso.split('-');
  return new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
}

function formatUtcDate(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function lastDayOfUtcMonth(year: number, monthZeroBased: number): Date {
  return new Date(Date.UTC(year, monthZeroBased + 1, 0));
}

function addUtcDays(d: Date, days: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days));
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Generates gapless, non-overlapping monthly ordinary periods strictly within [fyStart, fyEnd].
 * Correctly handles leap years (2024-02-29, 2028-02-29), non-calendar FYs (e.g. Jul-Jun, Apr-Mar),
 * mid-month start dates, and Malaysian SSM short/extended initial transition financial years (up to 18 months).
 */
export function generateMonthlyAccountingPeriods(params: {
  readonly fyCode: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly includeAdjustmentPeriod?: boolean;
}): readonly GeneratedPeriodSlice[] {
  const start = parseUtcDate(params.startDate);
  const end = parseUtcDate(params.endDate);
  if (start.getTime() > end.getTime()) {
    throw new Error('Financial year startDate cannot be after endDate.');
  }

  const slices: GeneratedPeriodSlice[] = [];
  let cursor = start;
  let periodNum = 1;

  while (cursor.getTime() <= end.getTime()) {
    if (periodNum > 23) {
      throw new Error('Financial year span exceeds maximum supported 23 ordinary monthly periods.');
    }
    const monthEnd = lastDayOfUtcMonth(cursor.getUTCFullYear(), cursor.getUTCMonth());
    const sliceEnd = monthEnd.getTime() <= end.getTime() ? monthEnd : end;
    const monthLabel = MONTH_SHORT_NAMES[cursor.getUTCMonth()] ?? 'M';
    const pCode = `${params.fyCode}-P${String(periodNum).padStart(2, '0')}`;

    slices.push({
      periodNumber: periodNum,
      code: pCode,
      name: `${monthLabel} ${String(cursor.getUTCFullYear())}`,
      periodType: 'ordinary',
      startDate: formatUtcDate(cursor),
      endDate: formatUtcDate(sliceEnd),
    });

    cursor = addUtcDays(sliceEnd, 1);
    periodNum += 1;
  }

  if (params.includeAdjustmentPeriod) {
    slices.push({
      periodNumber: periodNum,
      code: `${params.fyCode}-ADJ${String(periodNum).padStart(2, '0')}`,
      name: `${params.fyCode} Year-End Adjustment Period`,
      periodType: 'adjustment',
      startDate: params.endDate,
      endDate: params.endDate,
    });
  }

  return slices;
}

/**
 * Pure non-consuming document numbering format preview (Phase 04 Section 23).
 * NEVER consumes or increments any database counter.
 */
export function formatDocumentNumberPreview(params: {
  readonly prefix: string;
  readonly separator: string;
  readonly sequenceLength: number;
  readonly startingValue: number;
  readonly includeFinancialYear: boolean;
  readonly includeBranchCode: boolean;
  readonly financialYearLabel?: string;
  readonly branchCode?: string;
  readonly sampleSequenceOffset?: number;
}): string {
  const parts: string[] = [params.prefix];
  if (params.includeBranchCode && params.branchCode) {
    parts.push(params.branchCode.toUpperCase());
  }
  if (params.includeFinancialYear) {
    parts.push(params.financialYearLabel ?? '2026');
  }
  const seqNum = params.startingValue + (params.sampleSequenceOffset ?? 0);
  parts.push(String(seqNum).padStart(params.sequenceLength, '0'));
  return parts.join(params.separator);
}

/**
 * Spreadsheet formula-injection protection for exported CSV cells (OWASP CSV Injection mitigation).
 * Neutralises leading `=`, `+`, `-`, `@`, `\t`, `\r` characters and applies RFC 4180 escaping.
 */
export function sanitizeCsvExportCell(
  rawValue: string | number | boolean | null | undefined,
): string {
  if (rawValue === null || rawValue === undefined) {
    return '';
  }
  let text = String(rawValue);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export interface ParsedCsvResult {
  readonly headers: readonly string[];
  readonly rows: readonly Record<string, string>[];
}

/**
 * Safe bounded RFC 4180 CSV parser for Chart of Accounts migration imports (Section 20).
 * Strips UTF-8 BOM, enforces `MAX_COA_IMPORT_ROWS`, rejects malformed unclosed quotes.
 */
export function parseSafeCsv(csvInput: string): ParsedCsvResult {
  const content = csvInput.startsWith('\uFEFF') ? csvInput.slice(1) : csvInput;
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i] ?? '';
    const next = content[i + 1] ?? '';

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length > 0) {
        throw new Error('Malformed CSV: unexpected quote character inside unquoted field.');
      }
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quoted string.');
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    records.push(row);
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const headerRow = records[0] ?? [];
  const normalizedHeaders = headerRow.map((h) => h.trim().toLowerCase());
  const dataRecords = records.slice(1);

  if (dataRecords.length > MAX_COA_IMPORT_ROWS) {
    throw new Error(
      `CSV import exceeds maximum allowed batch limit of ${String(MAX_COA_IMPORT_ROWS)} rows.`,
    );
  }

  const rows = dataRecords.map((cells) => {
    const obj: Record<string, string> = {};
    for (let c = 0; c < normalizedHeaders.length; c += 1) {
      const key = normalizedHeaders[c];
      if (key) {
        obj[key] = cells[c] ?? '';
      }
    }
    return obj;
  });

  return { headers: normalizedHeaders, rows };
}

/**
 * Normalises a date value (Prisma Date or string) to canonical `YYYY-MM-DD`.
 */
export function toIsoDateString(value: Date | string): string {
  if (typeof value === 'string') {
    return value.slice(0, 10);
  }
  return value.toISOString().slice(0, 10);
}
