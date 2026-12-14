import { z } from 'zod';
import { CurrencyCodeSchema, ExchangeRateStringSchema, MonetaryAmountStringSchema } from './money';
import { OffsetPaginationQuerySchema } from './pagination';

/**
 * Validates a canonical ISO-8601 calendar date (`YYYY-MM-DD`) including real month lengths and leap years.
 */
export const IsoDateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in canonical YYYY-MM-DD format.')
  .refine(
    (val) => {
      const parts = val.split('-');
      const year = Number(parts[0]);
      const month = Number(parts[1]);
      const day = Number(parts[2]);
      if (month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
      }
      const d = new Date(Date.UTC(year, month - 1, day));
      return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
    },
    { error: 'Date must be a valid calendar date.' },
  );

export const AccountCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/,
    'Account code must start with an alphanumeric character and use only letters, digits, ".", "-" or "_".',
  );

export const FinancialCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}[A-Za-z0-9]$/,
    'Code must start and end with an alphanumeric character and use only letters, digits, ".", "-" or "_".',
  );

// --- Phase 04 Domain Enumerations ---

export const AccountingFrameworkSchema = z.enum(['unconfigured', 'mpers', 'mfrs']);
export type AccountingFramework = z.infer<typeof AccountingFrameworkSchema>;

export const MonetaryRoundingModeSchema = z.enum(['half_up', 'half_even']);
export type MonetaryRoundingModeContract = z.infer<typeof MonetaryRoundingModeSchema>;

export const FxRatePolicyModeSchema = z.enum([
  'unconfigured',
  'spot_daily',
  'bnm_middle',
  'iata_roe',
  'monthly_average',
  'contract_custom',
]);
export type FxRatePolicyMode = z.infer<typeof FxRatePolicyModeSchema>;

export const PrincipalAgentPolicyModeSchema = z.enum([
  'unconfigured',
  'agent_net_commission',
  'principal_gross',
  'hybrid_by_product_line',
]);
export type PrincipalAgentPolicyMode = z.infer<typeof PrincipalAgentPolicyModeSchema>;

export const FinancialConfigStatusSchema = z.enum([
  'draft',
  'pending_approval',
  'approved',
  'superseded',
]);
export type FinancialConfigStatus = z.infer<typeof FinancialConfigStatusSchema>;

export const ProfessionalApprovalStatusSchema = z.enum([
  'unapproved',
  'pending_accountant_review',
  'approved',
]);
export type ProfessionalApprovalStatus = z.infer<typeof ProfessionalApprovalStatusSchema>;

export const FinancialYearStatusSchema = z.enum(['draft', 'open', 'closing_pending', 'closed']);
export type FinancialYearStatus = z.infer<typeof FinancialYearStatusSchema>;

export const AccountingPeriodTypeSchema = z.enum(['ordinary', 'adjustment']);
export type AccountingPeriodType = z.infer<typeof AccountingPeriodTypeSchema>;

export const AccountingPeriodStatusSchema = z.enum([
  'draft',
  'open',
  'soft_locked',
  'hard_locked',
  'closed',
]);
export type AccountingPeriodStatus = z.infer<typeof AccountingPeriodStatusSchema>;

export const CurrencyStatusSchema = z.enum(['active', 'inactive']);
export type CurrencyStatus = z.infer<typeof CurrencyStatusSchema>;

export const FxQuotationConventionSchema = z.enum(['direct']);
export type FxQuotationConvention = z.infer<typeof FxQuotationConventionSchema>;

export const FxRateTypeSchema = z.enum(['spot', 'closing', 'average', 'iata_roe', 'bank_contract']);
export type FxRateType = z.infer<typeof FxRateTypeSchema>;

export const FxRateStatusSchema = z.enum(['draft', 'approved', 'superseded']);
export type FxRateStatus = z.infer<typeof FxRateStatusSchema>;

export const AccountClassificationSchema = z.enum([
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
]);
export type AccountClassification = z.infer<typeof AccountClassificationSchema>;

export const AccountReportingSubcategorySchema = z.enum([
  'current_asset',
  'non_current_asset',
  'current_liability',
  'non_current_liability',
  'share_capital_reserves',
  'retained_earnings',
  'operating_revenue',
  'direct_cost',
  'operating_expense',
  'other_income',
  'finance_cost',
  'other_expense',
  'tax_expense',
]);
export type AccountReportingSubcategory = z.infer<typeof AccountReportingSubcategorySchema>;

export const NormalBalanceDirectionSchema = z.enum(['debit', 'credit']);
export type NormalBalanceDirection = z.infer<typeof NormalBalanceDirectionSchema>;

export const AccountStatusSchema = z.enum(['draft', 'active', 'inactive', 'archived']);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const CONTROL_ACCOUNT_PURPOSES = [
  'trade_receivables',
  'trade_payables',
  'b2b_agent_receivables',
  'agent_wallet_liabilities',
  'customer_advances',
  'iata_bsp_payable',
  'direct_airline_payable',
  'airline_deposits',
  'airline_refunds_receivable',
  'customer_refunds_payable',
  'payment_gateway_clearing',
  'bank_clearing',
  'payroll_payable',
  'statutory_liabilities',
  'tax_payable',
  'fx_gains',
  'fx_losses',
  'retained_earnings',
  'suspense',
  'opening_balance_clearing',
] as const;

export const ControlAccountPurposeSchema = z.enum(CONTROL_ACCOUNT_PURPOSES);
export type ControlAccountPurpose = z.infer<typeof ControlAccountPurposeSchema>;

export const POSTING_EVENT_CODES = [
  'b2b_credit_ticket_sale',
  'b2b_wallet_ticket_sale',
  'b2c_card_payment',
  'walk_in_cash_sale',
  'airline_settlement',
  'iata_bsp_remittance',
  'agent_deposit',
  'customer_refund',
  'airline_refund',
  'payroll',
  'office_rent',
  'fixed_asset_acquisition',
  'depreciation',
  'investment_income',
] as const;

export const PostingEventCodeSchema = z.enum(POSTING_EVENT_CODES);
export type PostingEventCode = z.infer<typeof PostingEventCodeSchema>;

export const DOCUMENT_NUMBERING_TYPES = [
  'sales_invoice',
  'purchase_bill',
  'official_receipt',
  'payment_voucher',
  'credit_note',
  'debit_note',
  'journal_entry',
  'refund_document',
  'purchase_order',
  'payroll_run',
] as const;

export const DocumentNumberingTypeSchema = z.enum(DOCUMENT_NUMBERING_TYPES);
export type DocumentNumberingType = z.infer<typeof DocumentNumberingTypeSchema>;

export const SequenceResetFrequencySchema = z.enum(['never', 'yearly', 'monthly']);
export type SequenceResetFrequency = z.infer<typeof SequenceResetFrequencySchema>;

export const NumberingPolicyStatusSchema = z.enum(['draft', 'active', 'inactive']);
export type NumberingPolicyStatus = z.infer<typeof NumberingPolicyStatusSchema>;

export const FINANCIAL_DIMENSION_TYPES = [
  'cost_centre',
  'profit_centre',
  'sales_channel',
  'product_line',
  'project',
] as const;

export const FinancialDimensionTypeSchema = z.enum(FINANCIAL_DIMENSION_TYPES);
export type FinancialDimensionType = z.infer<typeof FinancialDimensionTypeSchema>;

// --- 1. Company Financial Configuration & Policy Versions ---

const directTicketSalePolicySchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    postCollection: z.boolean().optional(),
    branchIds: z.array(z.uuid()).min(1).max(100),
    roleCodes: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
    sources: z
      .record(
        z.uuid(),
        z.strictObject({
          supplierId: z.uuid(),
          reference: z.literal('confirmed_ticket_digest_v1'),
        }),
      )
      .refine((values) => Object.keys(values).length > 0 && Object.keys(values).length <= 100),
  }),
]);

export const UpdateFinancialConfigurationRequestSchema = z
  .object({
    accountingFramework: AccountingFrameworkSchema.optional(),
    reportingCurrencyCode: CurrencyCodeSchema.nullable().optional(),
    financialYearEndMonth: z.number().int().min(1).max(12).nullable().optional(),
    financialYearEndDay: z.number().int().min(1).max(31).nullable().optional(),
    monetaryRoundingMode: MonetaryRoundingModeSchema.optional(),
    fxRatePolicy: FxRatePolicyModeSchema.optional(),
    principalVsAgentPolicy: PrincipalAgentPolicyModeSchema.optional(),
    effectiveFrom: IsoDateStringSchema.nullable().optional(),
    policyPayload: z
      .intersection(
        z.record(z.string(), z.unknown()),
        z.object({ ticketDirectSaleV1: directTicketSalePolicySchema.optional() }),
      )
      .optional(),
    reason: z.string().trim().min(5).max(500),
    version: z.number().int().positive().optional(),
  })
  .refine(
    (v) =>
      (v.financialYearEndMonth === undefined && v.financialYearEndDay === undefined) ||
      (v.financialYearEndMonth === null && v.financialYearEndDay === null) ||
      (typeof v.financialYearEndMonth === 'number' && typeof v.financialYearEndDay === 'number'),
    {
      error:
        'Both financialYearEndMonth and financialYearEndDay must be supplied together (or both null).',
    },
  );
export type UpdateFinancialConfigurationRequest = z.infer<
  typeof UpdateFinancialConfigurationRequestSchema
>;

export const SubmitFinancialConfigurationRequestSchema = z.object({
  effectiveFrom: IsoDateStringSchema,
  changeReason: z.string().trim().min(5).max(500),
});
export type SubmitFinancialConfigurationRequest = z.infer<
  typeof SubmitFinancialConfigurationRequestSchema
>;

export const ApproveFinancialConfigurationRequestSchema = z
  .object({
    policyVersionId: z.uuid().optional(),
    professionalApprovalStatus: ProfessionalApprovalStatusSchema.default(
      'pending_accountant_review',
    ),
    professionalApprovalRef: z.string().trim().min(3).max(150).nullable().optional(),
    reason: z.string().trim().min(5).max(500),
  })
  .refine(
    (v) =>
      v.professionalApprovalStatus !== 'approved' ||
      (typeof v.professionalApprovalRef === 'string' &&
        v.professionalApprovalRef.trim().length >= 3),
    {
      error:
        'Recording professionalApprovalStatus="approved" requires a qualified accountant sign-off reference (professionalApprovalRef). Internal approval alone does not constitute professional accounting approval.',
    },
  );
export type ApproveFinancialConfigurationRequest = z.infer<
  typeof ApproveFinancialConfigurationRequestSchema
>;

export interface AccountingPolicyVersionDto {
  readonly id: string;
  readonly policyVersion: number;
  readonly status: FinancialConfigStatus;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly accountingFramework: AccountingFramework;
  readonly baseCurrencyCode: string;
  readonly reportingCurrencyCode: string | null;
  readonly monetaryRoundingMode: MonetaryRoundingModeContract;
  readonly fxRatePolicy: FxRatePolicyMode;
  readonly principalVsAgentPolicy: PrincipalAgentPolicyMode;
  readonly policyPayload: Record<string, unknown>;
  readonly changeReason: string | null;
  readonly createdByUserId: string;
  readonly approvedByUserId: string | null;
  readonly approvedAt: string | null;
  readonly professionalApprovalRef: string | null;
  readonly createdAt: string;
}

export interface CompanyFinancialProfileDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly baseCurrency: string;
  readonly timezone: string;
  readonly accountingFramework: AccountingFramework;
  readonly reportingCurrencyCode: string | null;
  readonly financialYearEndMonth: number | null;
  readonly financialYearEndDay: number | null;
  readonly monetaryRoundingMode: MonetaryRoundingModeContract;
  readonly fxRatePolicy: FxRatePolicyMode;
  readonly principalVsAgentPolicy: PrincipalAgentPolicyMode;
  readonly configurationStatus: FinancialConfigStatus;
  readonly professionalApprovalStatus: ProfessionalApprovalStatus;
  readonly professionalApprovalRef: string | null;
  readonly effectiveFrom: string | null;
  readonly policyPayload: Record<string, unknown>;
  readonly currentPolicyVersion: number;
  readonly approvedByUserId: string | null;
  readonly approvedAt: string | null;
  readonly firstPostingLockedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly policyVersions: readonly AccountingPolicyVersionDto[];
}

export interface ReadinessCheckItemDto {
  readonly code: string;
  readonly category:
    | 'policy'
    | 'calendar'
    | 'currency'
    | 'coa'
    | 'control_accounts'
    | 'posting_mappings'
    | 'professional_approval';
  readonly severity: 'blocking' | 'warning';
  readonly passed: boolean;
  readonly message: string;
}

export interface FinancialConfigurationReadinessDto {
  readonly companyId: string;
  readonly technicallyConfigured: boolean;
  readonly professionallyApproved: boolean;
  readonly readyForFuturePosting: boolean;
  readonly checks: readonly ReadinessCheckItemDto[];
  readonly blockingIssues: readonly string[];
  readonly warnings: readonly string[];
}

// --- 2. Financial Years & Accounting Periods ---

export const CreateFinancialYearRequestSchema = z
  .object({
    code: FinancialCodeSchema.optional(),
    name: z.string().trim().min(2).max(120),
    startDate: IsoDateStringSchema,
    endDate: IsoDateStringSchema,
    isInitialTransitionYear: z.boolean().default(false),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.startDate <= v.endDate, {
    error: 'Financial year startDate cannot be after endDate.',
  });
export type CreateFinancialYearRequest = z.infer<typeof CreateFinancialYearRequestSchema>;

export const UpdateFinancialYearRequestSchema = z.strictObject({
  name: z.string().trim().min(2).max(120),
  notes: z.string().trim().max(500).optional(),
  version: z.number().int().positive(),
  calendar: z
    .strictObject({
      code: FinancialCodeSchema.max(32),
      startDate: IsoDateStringSchema,
      endDate: IsoDateStringSchema,
      isInitialTransitionYear: z.boolean().default(false),
    })
    .refine((year) => year.startDate <= year.endDate, {
      error: 'Financial year startDate cannot be after endDate.',
      path: ['endDate'],
    })
    .optional(),
});
export type UpdateFinancialYearRequest = z.infer<typeof UpdateFinancialYearRequestSchema>;

export const TransitionFinancialYearStatusRequestSchema = z.object({
  status: FinancialYearStatusSchema,
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type TransitionFinancialYearStatusRequest = z.infer<
  typeof TransitionFinancialYearStatusRequestSchema
>;

export interface FinancialYearDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly code: string;
  readonly name: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly status: FinancialYearStatus;
  readonly isInitialTransitionYear: boolean;
  readonly calendarEditable?: boolean;
  readonly notes: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const GenerateAccountingPeriodsRequestSchema = z.object({
  strategy: z.enum(['monthly']).default('monthly'),
  initialStatus: z.enum(['draft', 'open']).default('draft'),
  includeAdjustmentPeriod: z.boolean().default(false),
});
export type GenerateAccountingPeriodsRequest = z.infer<
  typeof GenerateAccountingPeriodsRequestSchema
>;

export const TransitionAccountingPeriodStatusRequestSchema = z.object({
  status: AccountingPeriodStatusSchema,
  version: z.number().int().positive(),
  reason: z.string().trim().min(10).max(500),
  approverUserId: z.uuid().optional(),
});
export type TransitionAccountingPeriodStatusRequest = z.infer<
  typeof TransitionAccountingPeriodStatusRequestSchema
>;

export interface AccountingPeriodDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly financialYearId: string;
  readonly periodNumber: number;
  readonly code: string;
  readonly name: string;
  readonly periodType: AccountingPeriodType;
  readonly startDate: string;
  readonly endDate: string;
  readonly status: AccountingPeriodStatus;
  readonly lockedByUserId: string | null;
  readonly lockedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// --- 3. Currencies & Historical Exchange Rates ---

export const ConfigureCompanyCurrencyRequestSchema = z.object({
  currencyCode: CurrencyCodeSchema,
  isTransactionEnabled: z.boolean().default(true),
  isSettlementEnabled: z.boolean().default(true),
  isReportingEnabled: z.boolean().default(false),
  status: CurrencyStatusSchema.default('active'),
  reason: z.string().trim().min(5).max(500),
});
export type ConfigureCompanyCurrencyRequest = z.infer<typeof ConfigureCompanyCurrencyRequestSchema>;

export interface CurrencyCatalogDto {
  readonly code: string;
  readonly numericCode: string;
  readonly name: string;
  readonly symbol: string;
  readonly minorUnitScale: number;
  readonly status: CurrencyStatus;
  readonly sourceStandard: string;
  readonly catalogVersion: string;
}

export interface CompanyCurrencyDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly currencyCode: string;
  readonly currencyName: string;
  readonly symbol: string;
  readonly minorUnitScale: number;
  readonly isBaseCurrency: boolean;
  readonly isTransactionEnabled: boolean;
  readonly isSettlementEnabled: boolean;
  readonly isReportingEnabled: boolean;
  readonly status: CurrencyStatus;
  readonly version: number;
}

export const CreateExchangeRateRequestSchema = z
  .object({
    sourceCurrencyCode: CurrencyCodeSchema,
    targetCurrencyCode: CurrencyCodeSchema,
    rate: ExchangeRateStringSchema,
    quotationConvention: FxQuotationConventionSchema.default('direct'),
    effectiveDate: IsoDateStringSchema,
    rateType: FxRateTypeSchema.default('spot'),
    source: z.string().trim().min(2).max(80).default('manual'),
    notes: z.string().trim().max(500).optional(),
    enableReportingCurrencies: z.boolean().optional(),
  })
  .refine((v) => v.sourceCurrencyCode !== v.targetCurrencyCode, {
    error:
      'Source and target currency codes must differ; same-currency conversion always uses exact rate 1.0000000000.',
  });
export type CreateExchangeRateRequest = z.infer<typeof CreateExchangeRateRequestSchema>;

export const ApproveExchangeRateRequestSchema = z.object({
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type ApproveExchangeRateRequest = z.infer<typeof ApproveExchangeRateRequestSchema>;

export const ExchangeRateListQuerySchema = OffsetPaginationQuerySchema.extend({
  sourceCurrencyCode: CurrencyCodeSchema.optional(),
  targetCurrencyCode: CurrencyCodeSchema.optional(),
  rateType: FxRateTypeSchema.optional(),
  status: FxRateStatusSchema.optional(),
  fromDate: IsoDateStringSchema.optional(),
  toDate: IsoDateStringSchema.optional(),
});
export type ExchangeRateListQuery = z.infer<typeof ExchangeRateListQuerySchema>;

export const CreateReceiptExchangeRateRequestSchema = z
  .strictObject({
    sourceCurrencyCode: CurrencyCodeSchema,
    targetCurrencyCode: CurrencyCodeSchema,
    rate: ExchangeRateStringSchema,
    effectiveDate: IsoDateStringSchema,
  })
  .refine((value) => value.sourceCurrencyCode !== value.targetCurrencyCode, {
    path: ['targetCurrencyCode'],
    error: 'Choose a different target currency.',
  });
export type CreateReceiptExchangeRateRequest = z.infer<
  typeof CreateReceiptExchangeRateRequestSchema
>;

export const ReceiptExchangeRateListQuerySchema = ExchangeRateListQuerySchema.pick({
  page: true,
  limit: true,
  toDate: true,
}).extend({
  sourceCurrencyCode: CurrencyCodeSchema,
  targetCurrencyCode: CurrencyCodeSchema,
});
export type ReceiptExchangeRateListQuery = z.infer<typeof ReceiptExchangeRateListQuerySchema>;

export type ReceiptExchangeRateDto = Pick<
  ExchangeRateDto,
  'id' | 'sourceCurrencyCode' | 'targetCurrencyCode' | 'rate' | 'effectiveDate' | 'createdAt'
>;

export const ExchangeRateConvertQuerySchema = z.object({
  amount: MonetaryAmountStringSchema,
  sourceCurrencyCode: CurrencyCodeSchema,
  targetCurrencyCode: CurrencyCodeSchema,
  effectiveDate: IsoDateStringSchema,
  rateType: FxRateTypeSchema.default('spot'),
  allowInverse: z
    .union([
      z.boolean(),
      z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1'),
    ])
    .default(false),
});
export type ExchangeRateConvertQuery = z.infer<typeof ExchangeRateConvertQuerySchema>;

export interface ExchangeRateDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly sourceCurrencyCode: string;
  readonly targetCurrencyCode: string;
  readonly rate: string;
  readonly reciprocalRate: string;
  readonly quotationConvention: FxQuotationConvention;
  readonly effectiveDate: string;
  readonly rateType: FxRateType;
  readonly source: string;
  readonly status: FxRateStatus;
  readonly isImmutable: boolean;
  readonly createdByUserId: string;
  readonly approvedByUserId: string | null;
  readonly approvedAt: string | null;
  readonly notes: string | null;
  readonly version: number;
  readonly createdAt: string;
}

// --- 4. Chart of Accounts, Hierarchy, Templates & Import/Export ---

export const CreateAccountRequestSchema = z
  .object({
    code: AccountCodeSchema.optional(),
    name: z.string().trim().min(2).max(200),
    description: z.string().trim().max(500).nullable().optional(),
    classification: AccountClassificationSchema,
    reportingSubcategory: AccountReportingSubcategorySchema,
    accountSubtype: z.string().trim().min(2).max(64).nullable().optional(),
    parentAccountId: z.uuid().nullable().optional(),
    accountGroupId: z.uuid().nullable().optional(),
    normalBalance: NormalBalanceDirectionSchema,
    isContra: z.boolean().default(false),
    isPostingAccount: z.boolean().default(true),
    isControlAccount: z.boolean().default(false),
    currencyCode: CurrencyCodeSchema.nullable().optional(),
    reportingGroupCode: z.string().trim().min(1).max(64).nullable().optional(),
    externalAccountRef: z.string().trim().min(1).max(100).nullable().optional(),
    status: z.enum(['draft', 'active']).default('active'),
    effectiveFrom: IsoDateStringSchema.nullable().optional(),
    effectiveTo: IsoDateStringSchema.nullable().optional(),
  })
  .refine((v) => !v.isControlAccount || v.isPostingAccount, {
    error: 'A control account must be an eligible posting account (isPostingAccount = true).',
  })
  .refine((v) => !v.effectiveFrom || !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    error: 'effectiveTo cannot be before effectiveFrom.',
  });
export type CreateAccountRequest = z.infer<typeof CreateAccountRequestSchema>;

export const MasterAssetAccountTypeSchema = z.enum([
  'cash_in_hand',
  'petty_cash',
  'bank_account',
  'fixed_asset',
]);

export const UpdateAccountRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    reportingSubcategory: AccountReportingSubcategorySchema.optional(),
    accountSubtype: z.string().trim().min(2).max(64).nullable().optional(),
    parentAccountId: z.uuid().nullable().optional(),
    accountGroupId: z.uuid().nullable().optional(),
    normalBalance: NormalBalanceDirectionSchema.optional(),
    isContra: z.boolean().optional(),
    isPostingAccount: z.boolean().optional(),
    isControlAccount: z.boolean().optional(),
    currencyCode: CurrencyCodeSchema.nullable().optional(),
    reportingGroupCode: z.string().trim().min(1).max(64).nullable().optional(),
    externalAccountRef: z.string().trim().min(1).max(100).nullable().optional(),
    status: z.enum(['draft', 'active']).optional(),
    effectiveFrom: IsoDateStringSchema.nullable().optional(),
    effectiveTo: IsoDateStringSchema.nullable().optional(),
    reason: z.string().trim().min(5).max(500),
    version: z.number().int().positive(),
  })
  .refine((v) => !v.effectiveFrom || !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    error: 'effectiveTo cannot be before effectiveFrom.',
  });
export type UpdateAccountRequest = z.infer<typeof UpdateAccountRequestSchema>;

export const DeactivateAccountRequestSchema = z.object({
  targetStatus: z.enum(['inactive', 'archived']).default('inactive'),
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type DeactivateAccountRequest = z.infer<typeof DeactivateAccountRequestSchema>;

export const AccountListQuerySchema = OffsetPaginationQuerySchema.extend({
  classification: AccountClassificationSchema.optional(),
  subgroupId: z.uuid().optional(),
  reportingSubcategory: AccountReportingSubcategorySchema.optional(),
  status: AccountStatusSchema.optional(),
  isPostingAccount: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  isControlAccount: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().max(100).optional(),
});
export type AccountListQuery = z.infer<typeof AccountListQuerySchema>;

export interface AccountDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly classification: AccountClassification;
  readonly reportingSubcategory: AccountReportingSubcategory;
  readonly accountSubtype: string | null;
  readonly parentAccountId: string | null;
  readonly accountGroupId?: string | null;
  readonly hierarchyDepth: number;
  readonly normalBalance: NormalBalanceDirection;
  readonly isContra: boolean;
  readonly isPostingAccount: boolean;
  readonly isControlAccount: boolean;
  readonly currencyCode: string | null;
  readonly reportingGroupCode: string | null;
  readonly externalAccountRef: string | null;
  readonly status: AccountStatus;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly hasPostedActivity: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const accountGroupName = z.string().trim().min(1).max(120);
const accountGroupRevision = { id: z.uuid(), version: z.number().int().positive() };
export const AccountGroupCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    classification: AccountClassificationSchema,
    name: accountGroupName,
  }),
  z.strictObject({ action: z.literal('rename'), ...accountGroupRevision, name: accountGroupName }),
  z.strictObject({ action: z.enum(['archive', 'restore', 'delete']), ...accountGroupRevision }),
  z.strictObject({ action: z.literal('move'), ...accountGroupRevision, targetId: z.uuid() }),
]);
export type AccountGroupCommand = z.infer<typeof AccountGroupCommandSchema>;

export interface AccountGroupDto {
  readonly id: string;
  readonly classification: AccountClassification;
  readonly name: string;
  readonly status: 'active' | 'archived';
  readonly version: number;
  readonly accountCount: number;
}

export interface AccountGroupBalance {
  readonly subgroupId: string;
  readonly subgroup: string;
  readonly classification: AccountClassification;
  readonly debit: string;
  readonly credit: string;
  readonly closing: string;
}

export interface AccountTreeNodeDto extends AccountDto {
  readonly children: readonly AccountTreeNodeDto[];
}

export const ApplyAccountTemplateRequestSchema = z.object({
  conflictStrategy: z.enum(['reject_on_conflict', 'skip_existing']).default('reject_on_conflict'),
  reason: z
    .string()
    .trim()
    .min(5)
    .max(500)
    .default('Apply illustrative travel agency COA template'),
});
export type ApplyAccountTemplateRequest = z.infer<typeof ApplyAccountTemplateRequestSchema>;

export const MAX_COA_IMPORT_CSV_BYTES = 524_288; // 512 KiB strict bound
export const MAX_COA_IMPORT_ROWS = 1_000;

export const ImportAccountsCsvRequestSchema = z.object({
  csvContent: z
    .string()
    .min(1, 'CSV content cannot be empty.')
    .refine((v) => Buffer.byteLength(v, 'utf8') <= MAX_COA_IMPORT_CSV_BYTES, {
      error: `CSV payload exceeds maximum allowed size (${String(MAX_COA_IMPORT_CSV_BYTES)} bytes).`,
    }),
  conflictStrategy: z.enum(['reject_on_conflict']).default('reject_on_conflict'),
  expectedValidationDigest: z
    .string()
    .regex(
      /^[a-f0-9]{64}$/,
      'expectedValidationDigest must be a lowercase 64-char SHA-256 hex digest.',
    )
    .optional(),
  reason: z.string().trim().min(5).max(500).default('Chart of Accounts CSV migration import'),
});
export type ImportAccountsCsvRequest = z.infer<typeof ImportAccountsCsvRequestSchema>;

// --- 5. Control Accounts & Posting Configuration ---

export const ControlAccountMappingItemRequestSchema = z.object({
  purpose: ControlAccountPurposeSchema,
  scopeQualifier: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-z0-9][a-z0-9:_-]{0,63}$/,
      'Scope qualifier must be lowercase alphanumeric/colon/dash.',
    )
    .default('default'),
  accountId: z.uuid(),
  status: z.enum(['active', 'inactive']).default('active'),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const UpsertControlAccountsRequestSchema = z.object({
  mappings: z.array(ControlAccountMappingItemRequestSchema).min(1).max(50),
  reason: z.string().trim().min(5).max(500),
});
export type UpsertControlAccountsRequest = z.infer<typeof UpsertControlAccountsRequestSchema>;

export interface ControlAccountMappingDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly purpose: ControlAccountPurpose;
  readonly scopeQualifier: string;
  readonly accountId: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly accountClassification: AccountClassification;
  readonly status: 'active' | 'inactive';
  readonly notes: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

export const PostingAccountMappingItemRequestSchema = z.object({
  eventCode: PostingEventCodeSchema,
  mappingRole: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9_]{1,63}$/, 'mappingRole must be lowercase snake_case.'),
  accountId: z.uuid(),
  isMandatory: z.boolean().default(true),
  status: z.enum(['active', 'inactive']).default('active'),
  effectiveFrom: IsoDateStringSchema.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const UpsertPostingMappingsRequestSchema = z.object({
  mappings: z.array(PostingAccountMappingItemRequestSchema).min(1).max(50),
  reason: z.string().trim().min(5).max(500),
});
export type UpsertPostingMappingsRequest = z.infer<typeof UpsertPostingMappingsRequestSchema>;

export interface PostingAccountMappingDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly eventCode: PostingEventCode;
  readonly mappingRole: string;
  readonly accountId: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly isMandatory: boolean;
  readonly status: 'active' | 'inactive';
  readonly effectiveFrom: string | null;
  readonly notes: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

// --- 6. Document Numbering & Financial Dimensions ---

export const CreateDocumentNumberingPolicyRequestSchema = z.object({
  documentType: DocumentNumberingTypeSchema,
  branchId: z.uuid().nullable().optional(),
  prefix: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, 'Prefix must be uppercase alphanumeric with "-" or "_".'),
  separator: z
    .string()
    .max(4)
    .regex(/^[-_/]?$/, 'Separator must be empty or one of "-", "_", "/".')
    .default('-'),
  sequenceLength: z.number().int().min(4).max(12).default(6),
  startingValue: z.number().int().min(1).max(999_999_999).default(1),
  includeFinancialYear: z.boolean().default(true),
  includeBranchCode: z.boolean().default(false),
  resetFrequency: SequenceResetFrequencySchema.default('yearly'),
  effectiveFrom: IsoDateStringSchema,
  status: NumberingPolicyStatusSchema.default('active'),
  reason: z.string().trim().min(5).max(500),
});
export type CreateDocumentNumberingPolicyRequest = z.infer<
  typeof CreateDocumentNumberingPolicyRequestSchema
>;

export const UpdateDocumentNumberingPolicyRequestSchema = z.object({
  prefix: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, 'Prefix must be uppercase alphanumeric with "-" or "_".')
    .optional(),
  separator: z
    .string()
    .max(4)
    .regex(/^[-_/]?$/, 'Separator must be empty or one of "-", "_", "/".')
    .optional(),
  sequenceLength: z.number().int().min(4).max(12).optional(),
  startingValue: z.number().int().min(1).max(999_999_999).optional(),
  includeFinancialYear: z.boolean().optional(),
  includeBranchCode: z.boolean().optional(),
  resetFrequency: SequenceResetFrequencySchema.optional(),
  effectiveFrom: IsoDateStringSchema.optional(),
  status: NumberingPolicyStatusSchema.optional(),
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type UpdateDocumentNumberingPolicyRequest = z.infer<
  typeof UpdateDocumentNumberingPolicyRequestSchema
>;

export const PreviewDocumentNumberQuerySchema = z.object({
  financialYearLabel: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,12}$/)
    .default('2026'),
  branchCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{2,16}$/)
    .optional(),
  sampleSequenceOffset: z.coerce.number().int().min(0).max(1000).default(0),
});
export type PreviewDocumentNumberQuery = z.infer<typeof PreviewDocumentNumberQuerySchema>;

export interface DocumentNumberingPolicyDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly branchId: string | null;
  readonly documentType: DocumentNumberingType;
  readonly prefix: string;
  readonly separator: string;
  readonly sequenceLength: number;
  readonly startingValue: number;
  readonly includeFinancialYear: boolean;
  readonly includeBranchCode: boolean;
  readonly resetFrequency: SequenceResetFrequency;
  readonly effectiveFrom: string;
  readonly status: NumberingPolicyStatus;
  readonly version: number;
  readonly samplePreview: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const CreateFinancialDimensionRequestSchema = z.object({
  dimensionType: FinancialDimensionTypeSchema,
  code: FinancialCodeSchema,
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(500).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  reason: z.string().trim().min(5).max(500).default('Create financial dimension'),
});
export type CreateFinancialDimensionRequest = z.infer<typeof CreateFinancialDimensionRequestSchema>;

export const UpdateFinancialDimensionRequestSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type UpdateFinancialDimensionRequest = z.infer<typeof UpdateFinancialDimensionRequestSchema>;

export const FinancialDimensionListQuerySchema = OffsetPaginationQuerySchema.extend({
  dimensionType: FinancialDimensionTypeSchema.optional(),
  status: z.enum(['active', 'inactive']).optional(),
});
export type FinancialDimensionListQuery = z.infer<typeof FinancialDimensionListQuerySchema>;

export interface FinancialDimensionDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly dimensionType: FinancialDimensionType;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: 'active' | 'inactive';
  readonly metadata: Record<string, unknown>;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const FinancialConfigAuditQuerySchema = OffsetPaginationQuerySchema.extend({
  entityType: z.string().trim().max(64).optional(),
  action: z.string().trim().max(100).optional(),
});
export type FinancialConfigAuditQuery = z.infer<typeof FinancialConfigAuditQuerySchema>;

export interface FinancialConfigAuditEventDto {
  readonly id: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly actorUserId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly action: string;
  readonly policyVersion: number | null;
  readonly previousValues: Record<string, unknown> | null;
  readonly newValues: Record<string, unknown> | null;
  readonly reason: string | null;
  readonly correlationId: string;
  readonly occurredAt: string;
}
