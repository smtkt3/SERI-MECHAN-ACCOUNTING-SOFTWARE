import { z } from 'zod';
import {
  AccountReportingSubcategorySchema,
  IsoDateStringSchema,
  type AccountGroupBalance,
} from './accounting';
import { ledgerDateRangeSchema } from './journal-management';
import type { ReportContext } from './journal-ledger';

export const ledgerManagementQuerySchema = ledgerDateRangeSchema
  .safeExtend({
    accountId: z.uuid().optional(),
    view: z.enum(['balance-sheet', 'profit-loss', 'cash-book', 'receipts-and-payments']),
  })
  .refine((query) => !query.accountId || query.view === 'cash-book', {
    message: 'Account filtering requires Cash Book.',
  });
export type LedgerManagementQuery = z.output<typeof ledgerManagementQuerySchema>;
export type LedgerManagementView = LedgerManagementQuery['view'];

export const financialStatementsQuerySchema = z
  .strictObject({
    from: IsoDateStringSchema,
    to: IsoDateStringSchema,
    compareTo: IsoDateStringSchema.optional(),
    detail: z.enum(['position', 'cash']).optional(),
    line: z.string().trim().min(1).max(120).optional(),
    period: z.enum(['current', 'comparative']).optional(),
    page: z
      .string()
      .regex(/^[1-9][0-9]{0,5}$/)
      .optional(),
  })
  .refine((q) => (q.detail ? !!q.line && !!q.period : !q.line && !q.period && !q.page), {
    error: 'Choose a statement line and period.',
  })
  .refine(({ from, to, compareTo }) => from <= to && (!compareTo || compareTo <= to), {
    error: 'Choose dates in reporting order.',
  });
export type FinancialStatementsQuery = z.output<typeof financialStatementsQuerySchema>;

export interface StatementPositionLine {
  code: string;
  name: string;
  category: string;
  current: string;
  comparative: string;
}

export interface StatementCashAccount {
  code: string;
  name: string;
  opening: string;
  closing: string;
  positionClosing: string;
}

export type StatementCashLine =
  | 'ticketCustomers'
  | 'ticketSuppliers'
  | 'ticketRefunds'
  | 'operatingReceipts'
  | 'operatingPayments'
  | 'tax'
  | 'assetPurchases'
  | 'shareIssues'
  | 'unclassified';

export interface StatementPeriod {
  from: string;
  to: string;
  positionDate: string;
  hasPositionHistory: boolean;
  hasCashHistory: boolean;
  positionDifference: string;
  cashOpening: string;
  cashClosing: string;
  cashDifference: string;
  cashPositionDifference: string;
  cashPositionClosing: string;
  movements: Partial<Record<StatementCashLine, string>>;
  unclassifiedCount: number;
  mixedCurrency: boolean;
  negativeCash: boolean;
}

export interface FinancialStatementsReport extends ReportContext {
  legalName: string;
  registrationNumber: string | null;
  framework: 'mpers' | 'mfrs' | null;
  current: StatementPeriod;
  comparative: StatementPeriod;
  position: StatementPositionLine[];
  cashAccounts: StatementCashAccount[];
  activity?: {
    count: number;
    total: string;
    rows: {
      id: string;
      number: string;
      date: string;
      source: string;
      transactionKind?: string | null;
      amount: string;
    }[];
  } | null;
  exceptions: { id: string; number: string; date: string; amount: string }[];
}

export const trialBalanceQuerySchema = ledgerDateRangeSchema.safeExtend({
  subgroup: AccountReportingSubcategorySchema.optional(),
  grouped: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type TrialBalanceQuery = z.output<typeof trialBalanceQuerySchema>;

export interface ManagementAccount {
  /** Posted bank lines without a confirmed match in the requested period. Bank Review access only. */
  unmatchedBankLines?: number;
  cashKind?: 'cash' | 'bank';
  key: string;
  accountId: string;
  code: string;
  name: string;
  category: string;
  classification: string;
  opening: string;
  adjustment: string;
  debit: string;
  credit: string;
  closing: string;
  comparison: string;
}

export interface CashReportMovement {
  bankMatched?: boolean | null;
  transactionKind?: string | null;
  sourceDocumentType?: string | null;
  key: string;
  journalId: string;
  number: string;
  day: string;
  account: string | null;
  cash: string;
  bank: string;
  description: string;
  adjustment: string;
  received: string;
  paid: string;
}

export interface LedgerManagementReport extends ReportContext {
  readonly accountGroupBreakdown?: readonly AccountGroupBalance[];
  cashOpening?: string;
  cashClosing?: string;
  items: (ManagementAccount | CashReportMovement)[];
  groups: ManagementAccount[];
  totals: { received: string; paid: string; adjustment: string };
  nextCursor: string | null;
}

const money = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/);
export const cashCustomerQuerySchema = z
  .strictObject({
    from: IsoDateStringSchema.optional(),
    to: IsoDateStringSchema,
    receipt: z.string().trim().min(1).max(80).optional(),
    dueOnly: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    cursor: z
      .string()
      .regex(/^[0-9a-f]{32}:\d{4}-\d{2}-\d{2}:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
      .optional(),
  })
  .refine(({ from, to }) => !from || from <= to, 'Choose a valid date range.');
export type CashCustomerQuery = z.output<typeof cashCustomerQuerySchema>;
export const cashCustomerReportSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      number: z.string(),
      customer: z.string(),
      date: IsoDateStringSchema,
      dueDate: IsoDateStringSchema,
      amount: money,
      received: money,
      balance: money,
    }),
  ),
  totals: z.object({ amount: money, received: money, balance: money }),
  currency: z.string(),
  nextCursor: z.string().nullable(),
});
export type CashCustomerReport = z.output<typeof cashCustomerReportSchema>;

export const ticketReportDefaultsSchema = z.object({
  cost: z.string().nullable(),
  income: z.string().nullable(),
  effectiveFrom: IsoDateStringSchema.nullable(),
});
export type TicketReportDefaults = z.output<typeof ticketReportDefaultsSchema>;
