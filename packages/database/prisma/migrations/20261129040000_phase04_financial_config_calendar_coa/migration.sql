-- =============================================================================
-- Migration 06: Phase 04 Financial Configuration, Fiscal Calendar, Currencies,
--               Exchange Rates, Chart of Accounts, Travel Template & Audit Tables
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Preserves Migrations 01-05 completely untouched (forward-only).
-- Zero PostgreSQL extensions required (100% compatible with hosted Supabase PG 17.12).
-- =============================================================================

-- 1. Config Schema Enumerations
CREATE TYPE "config"."currency_status" AS ENUM ('active', 'inactive');
CREATE TYPE "config"."accounting_framework_type" AS ENUM ('unconfigured', 'mpers', 'mfrs');
CREATE TYPE "config"."monetary_rounding_mode" AS ENUM ('half_up', 'half_even');
CREATE TYPE "config"."fx_rate_policy_mode" AS ENUM ('unconfigured', 'spot_daily', 'bnm_middle', 'iata_roe', 'monthly_average', 'contract_custom');
CREATE TYPE "config"."principal_agent_policy_mode" AS ENUM ('unconfigured', 'agent_net_commission', 'principal_gross', 'hybrid_by_product_line');
CREATE TYPE "config"."financial_config_status" AS ENUM ('draft', 'pending_approval', 'approved', 'superseded');
CREATE TYPE "config"."professional_approval_status" AS ENUM ('unapproved', 'pending_accountant_review', 'approved');
CREATE TYPE "config"."fx_quotation_convention" AS ENUM ('direct');
CREATE TYPE "config"."fx_rate_type" AS ENUM ('spot', 'closing', 'average', 'iata_roe', 'bank_contract');
CREATE TYPE "config"."fx_rate_status" AS ENUM ('draft', 'approved', 'superseded');
CREATE TYPE "config"."document_numbering_type" AS ENUM (
  'sales_invoice', 'purchase_bill', 'official_receipt', 'payment_voucher',
  'credit_note', 'debit_note', 'journal_entry', 'refund_document',
  'purchase_order', 'payroll_run'
);
CREATE TYPE "config"."sequence_reset_frequency" AS ENUM ('never', 'yearly', 'monthly');
CREATE TYPE "config"."numbering_policy_status" AS ENUM ('draft', 'active', 'inactive');
CREATE TYPE "config"."financial_dimension_type" AS ENUM ('cost_centre', 'profit_centre', 'sales_channel', 'product_line', 'project');
CREATE TYPE "config"."dimension_status" AS ENUM ('active', 'inactive');

-- 2. Accounting Schema Enumerations
CREATE TYPE "accounting"."financial_year_status" AS ENUM ('draft', 'open', 'closing_pending', 'closed');
CREATE TYPE "accounting"."accounting_period_type" AS ENUM ('ordinary', 'adjustment');
CREATE TYPE "accounting"."accounting_period_status" AS ENUM ('draft', 'open', 'soft_locked', 'hard_locked', 'closed');
CREATE TYPE "accounting"."account_classification" AS ENUM ('asset', 'liability', 'equity', 'income', 'expense');
CREATE TYPE "accounting"."account_reporting_subcategory" AS ENUM (
  'current_asset', 'non_current_asset',
  'current_liability', 'non_current_liability',
  'share_capital_reserves', 'retained_earnings',
  'operating_revenue', 'direct_cost', 'operating_expense',
  'other_income', 'finance_cost', 'other_expense', 'tax_expense'
);
CREATE TYPE "accounting"."normal_balance_direction" AS ENUM ('debit', 'credit');
CREATE TYPE "accounting"."account_status" AS ENUM ('draft', 'active', 'inactive', 'archived');
CREATE TYPE "accounting"."template_status" AS ENUM ('active', 'deprecated');
CREATE TYPE "accounting"."control_account_purpose" AS ENUM (
  'trade_receivables', 'trade_payables', 'b2b_agent_receivables',
  'agent_wallet_liabilities', 'customer_advances', 'iata_bsp_payable',
  'direct_airline_payable', 'airline_deposits', 'airline_refunds_receivable',
  'customer_refunds_payable', 'payment_gateway_clearing', 'bank_clearing',
  'payroll_payable', 'statutory_liabilities', 'tax_payable',
  'fx_gains', 'fx_losses', 'retained_earnings', 'suspense', 'opening_balance_clearing'
);
CREATE TYPE "accounting"."posting_event_code" AS ENUM (
  'b2b_credit_ticket_sale', 'b2b_wallet_ticket_sale', 'b2c_card_payment',
  'walk_in_cash_sale', 'airline_settlement', 'iata_bsp_remittance',
  'agent_deposit', 'customer_refund', 'airline_refund', 'payroll',
  'office_rent', 'fixed_asset_acquisition', 'depreciation', 'investment_income'
);
CREATE TYPE "accounting"."mapping_status" AS ENUM ('active', 'inactive');

-- =============================================================================
-- 3. Config Schema Tables (7)
-- =============================================================================

-- 3.1 Global ISO 4217 Currency Catalog (read-only for erp_app_runtime)
CREATE TABLE "config"."currencies" (
    "code" CHAR(3) NOT NULL,
    "numeric_code" CHAR(3) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "symbol" VARCHAR(12) NOT NULL,
    "minor_unit_scale" SMALLINT NOT NULL,
    "status" "config"."currency_status" NOT NULL DEFAULT 'active',
    "source_standard" VARCHAR(64) NOT NULL DEFAULT 'ISO-4217',
    "catalog_version" VARCHAR(32) NOT NULL DEFAULT '2026.1',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "currencies_pkey" PRIMARY KEY ("code"),
    CONSTRAINT "ck_currencies_code_iso" CHECK ("code" ~ '^[A-Z]{3}$'),
    CONSTRAINT "ck_currencies_numeric_iso" CHECK ("numeric_code" ~ '^[0-9]{3}$'),
    CONSTRAINT "ck_currencies_minor_scale" CHECK ("minor_unit_scale" BETWEEN 0 AND 4)
);

CREATE UNIQUE INDEX "uq_currencies_numeric_code" ON "config"."currencies"("numeric_code");
CREATE INDEX "idx_currencies_status" ON "config"."currencies"("status");

-- 3.2 Company Financial Profiles (1 per legal company; base_currency & timezone live authoritatively on platform.companies)
CREATE TABLE "config"."company_financial_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "accounting_framework" "config"."accounting_framework_type" NOT NULL DEFAULT 'unconfigured',
    "reporting_currency_code" CHAR(3),
    "financial_year_end_month" SMALLINT,
    "financial_year_end_day" SMALLINT,
    "monetary_rounding_mode" "config"."monetary_rounding_mode" NOT NULL DEFAULT 'half_up',
    "fx_rate_policy" "config"."fx_rate_policy_mode" NOT NULL DEFAULT 'unconfigured',
    "principal_vs_agent_policy" "config"."principal_agent_policy_mode" NOT NULL DEFAULT 'unconfigured',
    "configuration_status" "config"."financial_config_status" NOT NULL DEFAULT 'draft',
    "professional_approval_status" "config"."professional_approval_status" NOT NULL DEFAULT 'unapproved',
    "professional_approval_ref" VARCHAR(150),
    "effective_from" DATE,
    "current_policy_version" INTEGER NOT NULL DEFAULT 1,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "first_posting_locked_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "company_financial_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_fin_profile_fye_pair" CHECK (
      ("financial_year_end_month" IS NULL AND "financial_year_end_day" IS NULL)
      OR ("financial_year_end_month" BETWEEN 1 AND 12 AND "financial_year_end_day" BETWEEN 1 AND 31)
    ),
    CONSTRAINT "ck_fin_profile_version_positive" CHECK ("version" >= 1 AND "current_policy_version" >= 1)
);

CREATE UNIQUE INDEX "uq_company_financial_profiles_tenant_company" ON "config"."company_financial_profiles"("tenant_id", "company_id");
CREATE UNIQUE INDEX "uq_company_financial_profiles_tenant_company_id" ON "config"."company_financial_profiles"("tenant_id", "company_id", "id");
CREATE INDEX "idx_company_financial_profiles_status" ON "config"."company_financial_profiles"("tenant_id", "configuration_status");

ALTER TABLE "config"."company_financial_profiles"
    ADD CONSTRAINT "fk_company_financial_profiles_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."company_financial_profiles"
    ADD CONSTRAINT "fk_company_financial_profiles_reporting_currency"
    FOREIGN KEY ("reporting_currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3.3 Effective-Dated Version-Controlled Accounting Policy Snapshots
CREATE TABLE "config"."accounting_policy_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "policy_version" INTEGER NOT NULL,
    "status" "config"."financial_config_status" NOT NULL DEFAULT 'draft',
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "accounting_framework" "config"."accounting_framework_type" NOT NULL,
    "base_currency_code" CHAR(3) NOT NULL,
    "reporting_currency_code" CHAR(3),
    "monetary_rounding_mode" "config"."monetary_rounding_mode" NOT NULL,
    "fx_rate_policy" "config"."fx_rate_policy_mode" NOT NULL,
    "principal_vs_agent_policy" "config"."principal_agent_policy_mode" NOT NULL,
    "policy_payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "change_reason" VARCHAR(500),
    "created_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "professional_approval_ref" VARCHAR(150),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_policy_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_policy_version_num_positive" CHECK ("policy_version" >= 1),
    CONSTRAINT "ck_policy_effective_range" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
    CONSTRAINT "ck_policy_approver_sod" CHECK ("approved_by_user_id" IS NULL OR "approved_by_user_id" <> "created_by_user_id")
);

CREATE UNIQUE INDEX "uq_accounting_policy_versions_company_ver" ON "config"."accounting_policy_versions"("tenant_id", "company_id", "policy_version");
CREATE INDEX "idx_accounting_policy_versions_company_status" ON "config"."accounting_policy_versions"("tenant_id", "company_id", "status");

ALTER TABLE "config"."accounting_policy_versions"
    ADD CONSTRAINT "fk_accounting_policy_versions_profile"
    FOREIGN KEY ("tenant_id", "company_id", "profile_id") REFERENCES "config"."company_financial_profiles"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."accounting_policy_versions"
    ADD CONSTRAINT "fk_accounting_policy_versions_base_currency"
    FOREIGN KEY ("base_currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."accounting_policy_versions"
    ADD CONSTRAINT "fk_accounting_policy_versions_reporting_currency"
    FOREIGN KEY ("reporting_currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3.4 Company Currency Configuration
CREATE TABLE "config"."company_currencies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "is_base_currency" BOOLEAN NOT NULL DEFAULT false,
    "is_transaction_enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_settlement_enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_reporting_enabled" BOOLEAN NOT NULL DEFAULT false,
    "status" "config"."currency_status" NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "company_currencies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_company_currencies_base_active" CHECK (
      NOT "is_base_currency" OR ("status" = 'active' AND "is_transaction_enabled" = true)
    ),
    CONSTRAINT "ck_company_currencies_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_company_currencies_company_code" ON "config"."company_currencies"("tenant_id", "company_id", "currency_code");
CREATE INDEX "idx_company_currencies_company_status" ON "config"."company_currencies"("tenant_id", "company_id", "status");

ALTER TABLE "config"."company_currencies"
    ADD CONSTRAINT "fk_company_currencies_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."company_currencies"
    ADD CONSTRAINT "fk_company_currencies_currency"
    FOREIGN KEY ("currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3.5 Historical Foreign Exchange Rates (NUMERIC(20,10))
CREATE TABLE "config"."exchange_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "source_currency_code" CHAR(3) NOT NULL,
    "target_currency_code" CHAR(3) NOT NULL,
    "rate" DECIMAL(20, 10) NOT NULL,
    "quotation_convention" "config"."fx_quotation_convention" NOT NULL DEFAULT 'direct',
    "effective_date" DATE NOT NULL,
    "rate_type" "config"."fx_rate_type" NOT NULL DEFAULT 'spot',
    "source" VARCHAR(80) NOT NULL DEFAULT 'manual',
    "status" "config"."fx_rate_status" NOT NULL DEFAULT 'draft',
    "is_immutable" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_exchange_rates_positive" CHECK ("rate" > 0),
    CONSTRAINT "ck_exchange_rates_distinct_pair" CHECK ("source_currency_code" <> "target_currency_code"),
    CONSTRAINT "ck_exchange_rates_approver_sod" CHECK ("approved_by_user_id" IS NULL OR "approved_by_user_id" <> "created_by_user_id"),
    CONSTRAINT "ck_exchange_rates_version_positive" CHECK ("version" >= 1)
);

CREATE INDEX "idx_exchange_rates_pair_date" ON "config"."exchange_rates"("tenant_id", "company_id", "source_currency_code", "target_currency_code", "effective_date" DESC);
CREATE INDEX "idx_exchange_rates_status_date" ON "config"."exchange_rates"("tenant_id", "company_id", "status", "effective_date" DESC);

ALTER TABLE "config"."exchange_rates"
    ADD CONSTRAINT "fk_exchange_rates_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."exchange_rates"
    ADD CONSTRAINT "fk_exchange_rates_source_currency"
    FOREIGN KEY ("source_currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."exchange_rates"
    ADD CONSTRAINT "fk_exchange_rates_target_currency"
    FOREIGN KEY ("target_currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3.6 Document Numbering Policies (Configuration + Non-Consuming Preview Only in Phase 04)
CREATE TABLE "config"."document_numbering_policies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID,
    "document_type" "config"."document_numbering_type" NOT NULL,
    "prefix" VARCHAR(20) NOT NULL,
    "separator" VARCHAR(4) NOT NULL DEFAULT '-',
    "sequence_length" SMALLINT NOT NULL DEFAULT 6,
    "starting_value" INTEGER NOT NULL DEFAULT 1,
    "include_financial_year" BOOLEAN NOT NULL DEFAULT true,
    "include_branch_code" BOOLEAN NOT NULL DEFAULT false,
    "reset_frequency" "config"."sequence_reset_frequency" NOT NULL DEFAULT 'yearly',
    "effective_from" DATE NOT NULL,
    "status" "config"."numbering_policy_status" NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "document_numbering_policies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_doc_numbering_prefix_format" CHECK ("prefix" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
    CONSTRAINT "ck_doc_numbering_seq_len" CHECK ("sequence_length" BETWEEN 4 AND 12),
    CONSTRAINT "ck_doc_numbering_start_val" CHECK ("starting_value" >= 1),
    CONSTRAINT "ck_doc_numbering_version_positive" CHECK ("version" >= 1)
);

CREATE INDEX "idx_doc_numbering_policies_company_type" ON "config"."document_numbering_policies"("tenant_id", "company_id", "document_type", "status");

ALTER TABLE "config"."document_numbering_policies"
    ADD CONSTRAINT "fk_doc_numbering_policies_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "config"."document_numbering_policies"
    ADD CONSTRAINT "fk_doc_numbering_policies_branch"
    FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3.7 Financial Dimensions (Reuses platform.branches & platform.departments; adds company analytical dimensions)
CREATE TABLE "config"."financial_dimensions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "dimension_type" "config"."financial_dimension_type" NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(500),
    "status" "config"."dimension_status" NOT NULL DEFAULT 'active',
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "financial_dimensions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_fin_dimensions_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_fin_dimensions_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_financial_dimensions_tenant_company_id" ON "config"."financial_dimensions"("tenant_id", "company_id", "id");
CREATE UNIQUE INDEX "uq_financial_dimensions_company_type_code" ON "config"."financial_dimensions"("tenant_id", "company_id", "dimension_type", "code");
CREATE INDEX "idx_financial_dimensions_company_type_status" ON "config"."financial_dimensions"("tenant_id", "company_id", "dimension_type", "status");

ALTER TABLE "config"."financial_dimensions"
    ADD CONSTRAINT "fk_financial_dimensions_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =============================================================================
-- 4. Accounting Schema Tables (8)
-- =============================================================================

-- 4.1 Financial Years
CREATE TABLE "accounting"."financial_years" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "accounting"."financial_year_status" NOT NULL DEFAULT 'draft',
    "is_initial_transition_year" BOOLEAN NOT NULL DEFAULT false,
    "notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "financial_years_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_financial_years_date_order" CHECK ("start_date" <= "end_date"),
    CONSTRAINT "ck_financial_years_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_financial_years_tenant_company_id" ON "accounting"."financial_years"("tenant_id", "company_id", "id");
CREATE UNIQUE INDEX "uq_financial_years_company_code" ON "accounting"."financial_years"("tenant_id", "company_id", "code");
CREATE INDEX "idx_financial_years_company_dates" ON "accounting"."financial_years"("tenant_id", "company_id", "start_date", "end_date");

ALTER TABLE "accounting"."financial_years"
    ADD CONSTRAINT "fk_financial_years_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.2 Accounting Periods
CREATE TABLE "accounting"."accounting_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "financial_year_id" UUID NOT NULL,
    "period_number" SMALLINT NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "period_type" "accounting"."accounting_period_type" NOT NULL DEFAULT 'ordinary',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "accounting"."accounting_period_status" NOT NULL DEFAULT 'draft',
    "locked_by_user_id" UUID,
    "locked_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_accounting_periods_date_order" CHECK ("start_date" <= "end_date"),
    CONSTRAINT "ck_accounting_periods_number_range" CHECK ("period_number" BETWEEN 1 AND 24),
    CONSTRAINT "ck_accounting_periods_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_accounting_periods_fy_number" ON "accounting"."accounting_periods"("tenant_id", "company_id", "financial_year_id", "period_number");
CREATE UNIQUE INDEX "uq_accounting_periods_company_code" ON "accounting"."accounting_periods"("tenant_id", "company_id", "code");
CREATE INDEX "idx_accounting_periods_fy_dates" ON "accounting"."accounting_periods"("tenant_id", "company_id", "financial_year_id", "start_date");

ALTER TABLE "accounting"."accounting_periods"
    ADD CONSTRAINT "fk_accounting_periods_fy"
    FOREIGN KEY ("tenant_id", "company_id", "financial_year_id") REFERENCES "accounting"."financial_years"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.3 Hierarchical Chart of Accounts
CREATE TABLE "accounting"."accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(500),
    "classification" "accounting"."account_classification" NOT NULL,
    "reporting_subcategory" "accounting"."account_reporting_subcategory" NOT NULL,
    "account_subtype" VARCHAR(64),
    "parent_account_id" UUID,
    "hierarchy_depth" SMALLINT NOT NULL DEFAULT 1,
    "normal_balance" "accounting"."normal_balance_direction" NOT NULL,
    "is_contra" BOOLEAN NOT NULL DEFAULT false,
    "is_posting_account" BOOLEAN NOT NULL DEFAULT true,
    "is_control_account" BOOLEAN NOT NULL DEFAULT false,
    "currency_code" CHAR(3),
    "reporting_group_code" VARCHAR(64),
    "external_account_ref" VARCHAR(100),
    "status" "accounting"."account_status" NOT NULL DEFAULT 'active',
    "effective_from" DATE,
    "effective_to" DATE,
    "has_posted_activity" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_accounts_code_format" CHECK ("code" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'),
    CONSTRAINT "ck_accounts_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_accounts_no_self_parent" CHECK ("parent_account_id" IS NULL OR "parent_account_id" <> "id"),
    CONSTRAINT "ck_accounts_depth_bounds" CHECK ("hierarchy_depth" BETWEEN 1 AND 8),
    CONSTRAINT "ck_accounts_control_must_post" CHECK (NOT "is_control_account" OR "is_posting_account" = true),
    CONSTRAINT "ck_accounts_effective_range" CHECK ("effective_from" IS NULL OR "effective_to" IS NULL OR "effective_to" >= "effective_from"),
    CONSTRAINT "ck_accounts_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_accounts_tenant_company_id" ON "accounting"."accounts"("tenant_id", "company_id", "id");
CREATE UNIQUE INDEX "uq_accounts_company_code" ON "accounting"."accounts"("tenant_id", "company_id", "code");
CREATE INDEX "idx_accounts_company_class_status" ON "accounting"."accounts"("tenant_id", "company_id", "classification", "status");
CREATE INDEX "idx_accounts_company_parent" ON "accounting"."accounts"("tenant_id", "company_id", "parent_account_id");

ALTER TABLE "accounting"."accounts"
    ADD CONSTRAINT "fk_accounts_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "accounting"."accounts"
    ADD CONSTRAINT "fk_accounts_parent"
    FOREIGN KEY ("tenant_id", "company_id", "parent_account_id") REFERENCES "accounting"."accounts"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "accounting"."accounts"
    ADD CONSTRAINT "fk_accounts_currency"
    FOREIGN KEY ("currency_code") REFERENCES "config"."currencies"("code")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.4 Global Version-Controlled Account Templates (read-only for erp_app_runtime)
CREATE TABLE "accounting"."account_templates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "template_version" VARCHAR(32) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "jurisdiction_code" CHAR(2) NOT NULL DEFAULT 'MY',
    "industry_code" VARCHAR(64) NOT NULL DEFAULT 'travel_agency',
    "is_accountant_approved" BOOLEAN NOT NULL DEFAULT false,
    "status" "accounting"."template_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "account_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_account_templates_code_version" ON "accounting"."account_templates"("code", "template_version");

-- 4.5 Account Template Items
CREATE TABLE "accounting"."account_template_items" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "parent_code" VARCHAR(32),
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(500),
    "classification" "accounting"."account_classification" NOT NULL,
    "reporting_subcategory" "accounting"."account_reporting_subcategory" NOT NULL,
    "account_subtype" VARCHAR(64),
    "normal_balance" "accounting"."normal_balance_direction" NOT NULL,
    "is_contra" BOOLEAN NOT NULL DEFAULT false,
    "is_posting_account" BOOLEAN NOT NULL DEFAULT true,
    "is_control_account" BOOLEAN NOT NULL DEFAULT false,
    "suggested_control_purpose" "accounting"."control_account_purpose",
    "reporting_group_code" VARCHAR(64),
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "account_template_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_account_template_items_template_code" ON "accounting"."account_template_items"("template_id", "code");
CREATE INDEX "idx_account_template_items_order" ON "accounting"."account_template_items"("template_id", "sort_order");

ALTER TABLE "accounting"."account_template_items"
    ADD CONSTRAINT "fk_account_template_items_template"
    FOREIGN KEY ("template_id") REFERENCES "accounting"."account_templates"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.6 Idempotent Template Applications
CREATE TABLE "accounting"."account_template_applications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "conflict_strategy" VARCHAR(32) NOT NULL,
    "created_count" INTEGER NOT NULL,
    "skipped_count" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_template_applications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_template_applications_company_idempotency" ON "accounting"."account_template_applications"("tenant_id", "company_id", "idempotency_key");
CREATE INDEX "idx_template_applications_company_applied" ON "accounting"."account_template_applications"("tenant_id", "company_id", "applied_at" DESC);

ALTER TABLE "accounting"."account_template_applications"
    ADD CONSTRAINT "fk_template_applications_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "accounting"."account_template_applications"
    ADD CONSTRAINT "fk_template_applications_template"
    FOREIGN KEY ("template_id") REFERENCES "accounting"."account_templates"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.7 Control Account Mappings
CREATE TABLE "accounting"."control_account_mappings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "purpose" "accounting"."control_account_purpose" NOT NULL,
    "scope_qualifier" VARCHAR(64) NOT NULL DEFAULT 'default',
    "account_id" UUID NOT NULL,
    "status" "accounting"."mapping_status" NOT NULL DEFAULT 'active',
    "notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "control_account_mappings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_control_mappings_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_control_account_mappings_company_purpose_scope" ON "accounting"."control_account_mappings"("tenant_id", "company_id", "purpose", "scope_qualifier");
CREATE INDEX "idx_control_account_mappings_account" ON "accounting"."control_account_mappings"("tenant_id", "company_id", "account_id");

ALTER TABLE "accounting"."control_account_mappings"
    ADD CONSTRAINT "fk_control_account_mappings_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "accounting"."control_account_mappings"
    ADD CONSTRAINT "fk_control_account_mappings_account"
    FOREIGN KEY ("tenant_id", "company_id", "account_id") REFERENCES "accounting"."accounts"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 4.8 Posting Account Mappings (Registry for Future Phase 05+ Engine)
CREATE TABLE "accounting"."posting_account_mappings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "event_code" "accounting"."posting_event_code" NOT NULL,
    "mapping_role" VARCHAR(64) NOT NULL,
    "account_id" UUID NOT NULL,
    "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
    "status" "accounting"."mapping_status" NOT NULL DEFAULT 'active',
    "effective_from" DATE,
    "notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "posting_account_mappings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_posting_mappings_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_posting_account_mappings_company_event_role" ON "accounting"."posting_account_mappings"("tenant_id", "company_id", "event_code", "mapping_role");
CREATE INDEX "idx_posting_account_mappings_account" ON "accounting"."posting_account_mappings"("tenant_id", "company_id", "account_id");

ALTER TABLE "accounting"."posting_account_mappings"
    ADD CONSTRAINT "fk_posting_account_mappings_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "accounting"."posting_account_mappings"
    ADD CONSTRAINT "fk_posting_account_mappings_account"
    FOREIGN KEY ("tenant_id", "company_id", "account_id") REFERENCES "accounting"."accounts"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =============================================================================
-- 5. Audit Schema Table (1 New Append-Only Financial Master-Data Audit Table)
-- =============================================================================

CREATE TABLE "audit"."financial_configuration_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "actor_subject" VARCHAR(255),
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" VARCHAR(128) NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "policy_version" INTEGER,
    "previous_values" JSONB,
    "new_values" JSONB,
    "reason" VARCHAR(500),
    "correlation_id" VARCHAR(128) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_configuration_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_fin_config_events_company_occurred" ON "audit"."financial_configuration_events"("tenant_id", "company_id", "occurred_at" DESC);
CREATE INDEX "idx_fin_config_events_entity_occurred" ON "audit"."financial_configuration_events"("tenant_id", "company_id", "entity_type", "occurred_at" DESC);
CREATE INDEX "idx_fin_config_events_correlation" ON "audit"."financial_configuration_events"("correlation_id");

-- =============================================================================
-- 6. Seed Verified ISO 4217 Global Currency Catalog (14 Currencies incl. 0-, 2-, 3-decimal)
-- =============================================================================
INSERT INTO "config"."currencies"
  ("code", "numeric_code", "name", "symbol", "minor_unit_scale", "status", "source_standard", "catalog_version", "updated_at")
VALUES
  ('MYR', '458', 'Malaysian Ringgit',       'RM',  2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('BDT', '050', 'Bangladeshi Taka',        '৳',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('USD', '840', 'US Dollar',               '$',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('SGD', '702', 'Singapore Dollar',        'S$',  2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('EUR', '978', 'Euro',                    '€',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('GBP', '826', 'Pound Sterling',          '£',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('JPY', '392', 'Japanese Yen',            '¥',   0, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('AED', '784', 'UAE Dirham',              'AED', 2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('SAR', '682', 'Saudi Riyal',             'SAR', 2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('THB', '764', 'Thai Baht',               '฿',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('IDR', '360', 'Indonesian Rupiah',       'Rp',  2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('CNY', '156', 'Chinese Yuan Renminbi',   '¥',   2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('KWD', '414', 'Kuwaiti Dinar',           'KD',  3, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP),
  ('AUD', '036', 'Australian Dollar',       'A$',  2, 'active', 'ISO-4217', '2026.1', CURRENT_TIMESTAMP);

-- =============================================================================
-- 7. Seed Illustrative Malaysian Travel Agency Chart of Accounts Template
--    78 Accounts (Groups + Posting + Control + Contra Candidates)
--    IMPORTANT: `is_accountant_approved = false` — illustrative starter template ONLY!
--    Does NOT automatically recognise gross ticket sales as accounting revenue.
-- =============================================================================
INSERT INTO "accounting"."account_templates"
  ("id", "code", "template_version", "name", "description", "jurisdiction_code", "industry_code", "is_accountant_approved", "status", "updated_at")
VALUES
  (
    '01937000-0000-7500-8000-000000000001',
    'MY_TRAVEL_AGENCY_ILLUSTRATIVE',
    '1.0.0',
    'Illustrative Malaysian Travel Agency Chart of Accounts (Unapproved Starter Template)',
    'Illustrative hierarchical COA tailored for Malaysian IATA/non-IATA travel agencies separating BSP vs direct airline payables, agent wallets & customer advances (liabilities), airline deposits (assets), and agent commission/service fee revenue vs principal-model cost candidates. Requires qualified Malaysian Chartered Accountant sign-off prior to production adoption.',
    'MY',
    'travel_agency',
    false,
    'active',
    CURRENT_TIMESTAMP
  );

INSERT INTO "accounting"."account_template_items"
  ("id", "template_id", "code", "parent_code", "name", "description", "classification", "reporting_subcategory", "account_subtype", "normal_balance", "is_contra", "is_posting_account", "is_control_account", "suggested_control_purpose", "reporting_group_code", "sort_order")
VALUES
  -- === ASSETS (1000-1999) ===
  ('01937000-0000-7501-8000-000000000001', '01937000-0000-7500-8000-000000000001', '1000', NULL,   'Assets',                                      'Root asset group',                                        'asset', 'current_asset',     'group',                   'debit',  false, false, false, NULL,                         'BS_ASSETS',            10),
  ('01937000-0000-7501-8000-000000000002', '01937000-0000-7500-8000-000000000001', '1100', '1000', 'Cash and Bank Balances',                      'Liquid cash, petty cash and operating bank accounts',     'asset', 'current_asset',     'cash_bank_group',         'debit',  false, false, false, NULL,                         'BS_CA_CASH',           20),
  ('01937000-0000-7501-8000-000000000003', '01937000-0000-7500-8000-000000000001', '1110', '1100', 'Cash in Hand',                                'Branch walk-in cash register balances',                   'asset', 'current_asset',     'cash_in_hand',            'debit',  false, true,  false, NULL,                         'BS_CA_CASH',           30),
  ('01937000-0000-7501-8000-000000000004', '01937000-0000-7500-8000-000000000001', '1115', '1100', 'Petty Cash Float',                            'Imprest office petty cash floats',                        'asset', 'current_asset',     'petty_cash',              'debit',  false, true,  false, NULL,                         'BS_CA_CASH',           40),
  ('01937000-0000-7501-8000-000000000005', '01937000-0000-7500-8000-000000000001', '1120', '1100', 'Current Bank Accounts',                       'Operating company bank account group',                    'asset', 'current_asset',     'bank_group',              'debit',  false, false, false, NULL,                         'BS_CA_CASH',           50),
  ('01937000-0000-7501-8000-000000000006', '01937000-0000-7500-8000-000000000001', '1121', '1120', 'Operating Bank Account (MYR Primary)',        'Primary MYR settlement bank account',                     'asset', 'current_asset',     'bank_account',            'debit',  false, true,  false, NULL,                         'BS_CA_CASH',           60),
  ('01937000-0000-7501-8000-000000000007', '01937000-0000-7500-8000-000000000001', '1122', '1120', 'Foreign Currency Bank Account',               'Multi-currency foreign settlement bank account',          'asset', 'current_asset',     'bank_account',            'debit',  false, true,  false, NULL,                         'BS_CA_CASH',           70),
  ('01937000-0000-7501-8000-000000000008', '01937000-0000-7500-8000-000000000001', '1130', '1100', 'Bank Clearing & Transfer-in-Transit',         'Inter-bank transfer and cheque clearing control',         'asset', 'current_asset',     'bank_clearing',           'debit',  false, true,  true,  'bank_clearing',              'BS_CA_CASH',           80),
  ('01937000-0000-7501-8000-000000000009', '01937000-0000-7500-8000-000000000001', '1140', '1100', 'B2C Payment Gateway Clearing',                'Captured OTA card/FPX proceeds awaiting payout',          'asset', 'current_asset',     'gateway_clearing',        'debit',  false, true,  true,  'payment_gateway_clearing',   'BS_CA_RECEIVABLES',    90),

  ('01937000-0000-7501-8000-000000000010', '01937000-0000-7500-8000-000000000001', '1200', '1000', 'Trade & Travel Receivables',                  'Customer, B2B agent and airline refund receivables',      'asset', 'current_asset',     'receivables_group',       'debit',  false, false, false, NULL,                         'BS_CA_RECEIVABLES',   100),
  ('01937000-0000-7501-8000-000000000011', '01937000-0000-7500-8000-000000000001', '1210', '1200', 'Trade Receivables Control',                   'General trade debtor control account',                    'asset', 'current_asset',     'trade_receivables',       'debit',  false, true,  true,  'trade_receivables',          'BS_CA_RECEIVABLES',   110),
  ('01937000-0000-7501-8000-000000000012', '01937000-0000-7500-8000-000000000001', '1211', '1200', 'B2B Agent Receivables Control',               'Sub-agent credit sales receivables',                      'asset', 'current_asset',     'b2b_agent_receivables',   'debit',  false, true,  true,  'b2b_agent_receivables',      'BS_CA_RECEIVABLES',   120),
  ('01937000-0000-7501-8000-000000000013', '01937000-0000-7500-8000-000000000001', '1212', '1200', 'Corporate Customer Receivables',              'Corporate travel client invoiced receivables',            'asset', 'current_asset',     'corporate_receivables',   'debit',  false, true,  false, NULL,                         'BS_CA_RECEIVABLES',   130),
  ('01937000-0000-7501-8000-000000000014', '01937000-0000-7500-8000-000000000001', '1219', '1200', 'Allowance for Impairment of Receivables (Contra)', 'Contra-asset impairment allowance (MPERS/MFRS 9)',   'asset', 'current_asset',     'receivables_impairment',  'credit', true,  true,  false, NULL,                         'BS_CA_RECEIVABLES',   140),
  ('01937000-0000-7501-8000-000000000015', '01937000-0000-7500-8000-000000000001', '1220', '1200', 'Airline Refunds Receivable Control',          'Approved/pending airline ticket refund claims',           'asset', 'current_asset',     'airline_refunds_rec',     'debit',  false, true,  true,  'airline_refunds_receivable', 'BS_CA_RECEIVABLES',   150),

  ('01937000-0000-7501-8000-000000000016', '01937000-0000-7500-8000-000000000001', '1300', '1000', 'Deposits, Prepayments & Other Current Assets','Airline deposits, IATA guarantees, prepayments, stock',   'asset', 'current_asset',     'deposits_group',          'debit',  false, false, false, NULL,                         'BS_CA_OTHER',         160),
  ('01937000-0000-7501-8000-000000000017', '01937000-0000-7500-8000-000000000001', '1310', '1300', 'Airline Deposits Control',                    'Prepaid direct carrier ticketing deposits (ASSET)',       'asset', 'current_asset',     'airline_deposits',        'debit',  false, true,  true,  'airline_deposits',           'BS_CA_OTHER',         170),
  ('01937000-0000-7501-8000-000000000018', '01937000-0000-7500-8000-000000000001', '1315', '1300', 'IATA Cash Deposits & Security',               'Refundable IATA/BSP cash security deposits',              'asset', 'current_asset',     'iata_deposits',           'debit',  false, true,  false, NULL,                         'BS_CA_OTHER',         180),
  ('01937000-0000-7501-8000-000000000019', '01937000-0000-7500-8000-000000000001', '1320', '1300', 'Supplier Prepayments & Travel Allotments',    'Prepaid hotel/tour supplier & seat block allotments',     'asset', 'current_asset',     'supplier_prepayments',    'debit',  false, true,  false, NULL,                         'BS_CA_OTHER',         190),
  ('01937000-0000-7501-8000-000000000020', '01937000-0000-7500-8000-000000000001', '1330', '1300', 'Refundable Rental & Utility Deposits',        'Office tenancy and utility security deposits',            'asset', 'current_asset',     'rental_deposits',         'debit',  false, true,  false, NULL,                         'BS_CA_OTHER',         200),
  ('01937000-0000-7501-8000-000000000021', '01937000-0000-7500-8000-000000000001', '1340', '1300', 'Inventory & Travel Merchandise',              'Physical resale stock / consumables inventory',           'asset', 'current_asset',     'inventory',               'debit',  false, true,  false, NULL,                         'BS_CA_INVENTORY',     210),
  ('01937000-0000-7501-8000-000000000022', '01937000-0000-7500-8000-000000000001', '1350', '1300', 'Director Receivables (Related Party)',        'Authorised amounts due from directors',                   'asset', 'current_asset',     'director_receivable',     'debit',  false, true,  false, NULL,                         'BS_CA_RELATED',       220),
  ('01937000-0000-7501-8000-000000000023', '01937000-0000-7500-8000-000000000001', '1360', '1300', 'Intercompany Receivables',                    'Amounts due from related group companies',                'asset', 'current_asset',     'intercompany_rec',        'debit',  false, true,  false, NULL,                         'BS_CA_INTERCO',       230),
  ('01937000-0000-7501-8000-000000000024', '01937000-0000-7500-8000-000000000001', '1390', '1300', 'Suspense Clearing Account (Controlled)',      'Explicitly approved temporary suspense clearing only',    'asset', 'current_asset',     'suspense',                'debit',  false, true,  true,  'suspense',                   'BS_CA_OTHER',         240),

  ('01937000-0000-7501-8000-000000000025', '01937000-0000-7500-8000-000000000001', '1500', '1000', 'Non-Current Assets',                          'Property, plant, equipment & long-term investments',      'asset', 'non_current_asset', 'nca_group',               'debit',  false, false, false, NULL,                         'BS_NCA',              250),
  ('01937000-0000-7501-8000-000000000026', '01937000-0000-7500-8000-000000000001', '1510', '1500', 'Office Equipment & IT Hardware',              'Capitalised computers, servers and office equipment',     'asset', 'non_current_asset', 'fixed_asset',             'debit',  false, true,  false, NULL,                         'BS_NCA_PPE',          260),
  ('01937000-0000-7501-8000-000000000027', '01937000-0000-7500-8000-000000000001', '1520', '1500', 'Furniture, Fittings & Renovation',            'Capitalised office fittings and renovations',             'asset', 'non_current_asset', 'fixed_asset',             'debit',  false, true,  false, NULL,                         'BS_NCA_PPE',          270),
  ('01937000-0000-7501-8000-000000000028', '01937000-0000-7500-8000-000000000001', '1590', '1500', 'Accumulated Depreciation (Contra)',           'Contra-asset accumulated depreciation on PPE',            'asset', 'non_current_asset', 'accum_depreciation',      'credit', true,  true,  false, NULL,                         'BS_NCA_PPE',          280),
  ('01937000-0000-7501-8000-000000000029', '01937000-0000-7500-8000-000000000001', '1610', '1500', 'Long-Term Investments & Fixed Deposits',      'Company share investments and pledged fixed deposits',    'asset', 'non_current_asset', 'investments',             'debit',  false, true,  false, NULL,                         'BS_NCA_INVEST',       290),

  -- === LIABILITIES (2000-2999) ===
  ('01937000-0000-7501-8000-000000000030', '01937000-0000-7500-8000-000000000001', '2000', NULL,   'Liabilities',                                 'Root liability group',                                    'liability', 'current_liability',     'group',                'credit', false, false, false, NULL,                       'BS_LIABILITIES',      300),
  ('01937000-0000-7501-8000-000000000031', '01937000-0000-7500-8000-000000000001', '2100', '2000', 'Airline & Supplier Payables',                 'BSP, direct airline and trade supplier payables',         'liability', 'current_liability',     'payables_group',       'credit', false, false, false, NULL,                       'BS_CL_PAYABLES',      310),
  ('01937000-0000-7501-8000-000000000032', '01937000-0000-7500-8000-000000000001', '2110', '2100', 'IATA BSP Payable Control',                    'IATA BSP remittance liabilities (distinct from direct)',  'liability', 'current_liability',     'iata_bsp_payable',     'credit', false, true,  true,  'iata_bsp_payable',         'BS_CL_PAYABLES',      320),
  ('01937000-0000-7501-8000-000000000033', '01937000-0000-7500-8000-000000000001', '2120', '2100', 'Direct Airline Payable Control',              'Non-BSP / direct carrier settlement payables',            'liability', 'current_liability',     'direct_airline_pay',   'credit', false, true,  true,  'direct_airline_payable',   'BS_CL_PAYABLES',      330),
  ('01937000-0000-7501-8000-000000000034', '01937000-0000-7500-8000-000000000001', '2130', '2100', 'Trade & Supplier Payables Control',           'General hotel, tour and operating supplier payables',     'liability', 'current_liability',     'trade_payables',       'credit', false, true,  true,  'trade_payables',           'BS_CL_PAYABLES',      340),

  ('01937000-0000-7501-8000-000000000035', '01937000-0000-7500-8000-000000000001', '2200', '2000', 'Customer & Agent Liability Balances',         'Prepaid wallets, advances, refunds & deferred revenue',   'liability', 'current_liability',     'cust_liab_group',      'credit', false, false, false, NULL,                       'BS_CL_CONTRACT',      350),
  ('01937000-0000-7501-8000-000000000036', '01937000-0000-7500-8000-000000000001', '2210', '2200', 'B2B Agent Wallet Liabilities Control',        'Prepaid agent wallet top-up balances (LIABILITY)',        'liability', 'current_liability',     'agent_wallet_liab',    'credit', false, true,  true,  'agent_wallet_liabilities', 'BS_CL_CONTRACT',      360),
  ('01937000-0000-7501-8000-000000000037', '01937000-0000-7500-8000-000000000001', '2220', '2200', 'Customer Advance Payments Control',           'Unfulfilled customer booking deposits (LIABILITY)',       'liability', 'current_liability',     'customer_advances',    'credit', false, true,  true,  'customer_advances',        'BS_CL_CONTRACT',      370),
  ('01937000-0000-7501-8000-000000000038', '01937000-0000-7500-8000-000000000001', '2230', '2200', 'Customer Refunds Payable Control',            'Approved customer cancellation/refund obligations',       'liability', 'current_liability',     'customer_refunds_pay', 'credit', false, true,  true,  'customer_refunds_payable', 'BS_CL_CONTRACT',      380),
  ('01937000-0000-7501-8000-000000000039', '01937000-0000-7500-8000-000000000001', '2240', '2200', 'Deferred Service Revenue',                    'Unearned package/service fee contract liabilities',       'liability', 'current_liability',     'deferred_revenue',     'credit', false, true,  false, NULL,                       'BS_CL_CONTRACT',      390),

  ('01937000-0000-7501-8000-000000000040', '01937000-0000-7500-8000-000000000001', '2300', '2000', 'Accruals, Payroll, Tax & Related Payables',   'Accrued expenses, payroll, statutory & tax liabilities',  'liability', 'current_liability',     'other_cl_group',       'credit', false, false, false, NULL,                       'BS_CL_OTHER',         400),
  ('01937000-0000-7501-8000-000000000041', '01937000-0000-7500-8000-000000000001', '2310', '2300', 'Accrued Operating Expenses',                  'Month-end expense accruals',                              'liability', 'current_liability',     'accrued_expenses',     'credit', false, true,  false, NULL,                       'BS_CL_OTHER',         410),
  ('01937000-0000-7501-8000-000000000042', '01937000-0000-7500-8000-000000000001', '2320', '2300', 'Payroll Payable Control',                     'Net salaries and staff claims payable',                   'liability', 'current_liability',     'payroll_payable',      'credit', false, true,  true,  'payroll_payable',          'BS_CL_PAYROLL',       420),
  ('01937000-0000-7501-8000-000000000043', '01937000-0000-7500-8000-000000000001', '2330', '2300', 'Statutory Contributions Payable Control',     'EPF, SOCSO, EIS, PCB & HRD Corp remittances payable',     'liability', 'current_liability',     'statutory_payable',    'credit', false, true,  true,  'statutory_liabilities',    'BS_CL_STATUTORY',     430),
  ('01937000-0000-7501-8000-000000000044', '01937000-0000-7500-8000-000000000001', '2340', '2300', 'Tax Payable Control (SST / Corporate / WHT)', 'Malaysian statutory tax payable control account',         'liability', 'current_liability',     'tax_payable',          'credit', false, true,  true,  'tax_payable',              'BS_CL_TAX',           440),
  ('01937000-0000-7501-8000-000000000045', '01937000-0000-7500-8000-000000000001', '2350', '2300', 'Director Payable (Related Party)',            'Authorised amounts owing to directors',                   'liability', 'current_liability',     'director_payable',     'credit', false, true,  false, NULL,                       'BS_CL_RELATED',       450),
  ('01937000-0000-7501-8000-000000000046', '01937000-0000-7500-8000-000000000001', '2360', '2300', 'Intercompany Payables',                       'Amounts owing to related group companies',                'liability', 'current_liability',     'intercompany_pay',     'credit', false, true,  false, NULL,                       'BS_CL_INTERCO',       460),

  ('01937000-0000-7501-8000-000000000047', '01937000-0000-7500-8000-000000000001', '2500', '2000', 'Non-Current Liabilities',                     'Term loans, hire-purchase & long-term financing',         'liability', 'non_current_liability', 'ncl_group',            'credit', false, false, false, NULL,                       'BS_NCL',              470),
  ('01937000-0000-7501-8000-000000000048', '01937000-0000-7500-8000-000000000001', '2510', '2500', 'Loans & Financing Facilities',                'Bank term loans and hire-purchase liabilities',           'liability', 'non_current_liability', 'loans_financing',      'credit', false, true,  false, NULL,                       'BS_NCL_BORROWINGS',   480),

  -- === EQUITY (3000-3999) ===
  ('01937000-0000-7501-8000-000000000049', '01937000-0000-7500-8000-000000000001', '3000', NULL,   'Equity',                                      'Root shareholders equity group',                          'equity', 'share_capital_reserves', 'group',                  'credit', false, false, false, NULL,                       'BS_EQUITY',           490),
  ('01937000-0000-7501-8000-000000000050', '01937000-0000-7500-8000-000000000001', '3100', '3000', 'Issued Share Capital',                        'Paid-up ordinary share capital',                          'equity', 'share_capital_reserves', 'share_capital',          'credit', false, true,  false, NULL,                       'BS_EQ_CAPITAL',       500),
  ('01937000-0000-7501-8000-000000000051', '01937000-0000-7500-8000-000000000001', '3200', '3000', 'Retained Earnings Control',                   'Accumulated undistributed profits/(losses)',              'equity', 'retained_earnings',      'retained_earnings',      'credit', false, true,  true,  'retained_earnings',        'BS_EQ_RETAINED',      510),
  ('01937000-0000-7501-8000-000000000052', '01937000-0000-7500-8000-000000000001', '3300', '3000', 'Capital & Translation Reserves',              'Other statutory or fair-value equity reserves',           'equity', 'share_capital_reserves', 'reserves',               'credit', false, true,  false, NULL,                       'BS_EQ_RESERVES',      520),
  ('01937000-0000-7501-8000-000000000053', '01937000-0000-7500-8000-000000000001', '3900', '3000', 'Opening Balance Clearing Control',            'Migration opening-balance cutover clearing (must zero)',  'equity', 'share_capital_reserves', 'opening_bal_clearing',   'credit', false, true,  true,  'opening_balance_clearing', 'BS_EQ_CLEARING',      530),

  -- === INCOME / REVENUE (4000-4999 & 7000-7499) ===
  -- NOTE: Separates agency commission & service fees from principal-model package revenue; NEVER treats gross pass-through ticket sales as automatic revenue!
  ('01937000-0000-7501-8000-000000000054', '01937000-0000-7500-8000-000000000001', '4000', NULL,   'Operating Revenue',                           'Root operating revenue group (subject to Principal/Agent policy)', 'income', 'operating_revenue', 'group',             'credit', false, false, false, NULL,                       'PL_REVENUE',          540),
  ('01937000-0000-7501-8000-000000000055', '01937000-0000-7500-8000-000000000001', '4110', '4000', 'Airline Commission Income',                   'Earned agency commissions on airline tickets',            'income', 'operating_revenue', 'airline_commission',     'credit', false, true,  false, NULL,                       'PL_REV_AGENCY',       550),
  ('01937000-0000-7501-8000-000000000056', '01937000-0000-7500-8000-000000000001', '4120', '4000', 'Ticket Service Fee Income',                   'Earned ticketing, reissue and handling service fees',     'income', 'operating_revenue', 'ticket_service_fee',     'credit', false, true,  false, NULL,                       'PL_REV_AGENCY',       560),
  ('01937000-0000-7501-8000-000000000057', '01937000-0000-7500-8000-000000000001', '4130', '4000', 'Hotel Commission Income',                     'Earned agency commissions on hotel bookings',             'income', 'operating_revenue', 'hotel_commission',       'credit', false, true,  false, NULL,                       'PL_REV_AGENCY',       570),
  ('01937000-0000-7501-8000-000000000058', '01937000-0000-7500-8000-000000000001', '4140', '4000', 'Visa Processing & Service Income',            'Earned visa application and documentation fees',          'income', 'operating_revenue', 'visa_service',           'credit', false, true,  false, NULL,                       'PL_REV_SERVICE',      580),
  ('01937000-0000-7501-8000-000000000059', '01937000-0000-7500-8000-000000000001', '4150', '4000', 'Holiday Package Revenue (Policy Controlled)', 'Principal/package revenue recognised per approved policy','income', 'operating_revenue', 'holiday_package',        'credit', false, true,  false, NULL,                       'PL_REV_PACKAGE',      590),
  ('01937000-0000-7501-8000-000000000060', '01937000-0000-7500-8000-000000000001', '4160', '4000', 'Airline Incentives & Volume Overrides',       'Earned/measurable carrier incentives and PLB overrides',  'income', 'operating_revenue', 'airline_overrides',      'credit', false, true,  false, NULL,                       'PL_REV_INCENTIVES',   600),
  ('01937000-0000-7501-8000-000000000061', '01937000-0000-7500-8000-000000000001', '4170', '4000', 'Other Travel Service Revenue',                'Ancillary insurance, transport & lounge service fees',    'income', 'operating_revenue', 'other_travel_rev',       'credit', false, true,  false, NULL,                       'PL_REV_OTHER',        610),
  ('01937000-0000-7501-8000-000000000062', '01937000-0000-7500-8000-000000000001', '4190', '4000', 'Travel Service Rebates & Discounts (Contra)', 'Contra-revenue customer rebates and fee waivers',         'income', 'operating_revenue', 'revenue_contra',         'debit',  true,  true,  false, NULL,                       'PL_REV_CONTRA',       620),

  ('01937000-0000-7501-8000-000000000063', '01937000-0000-7500-8000-000000000001', '4500', '4000', 'Other Income & Gains',                        'Non-operating rental, dividend, interest & FX gains',     'income', 'other_income',      'other_income_group',     'credit', false, false, false, NULL,                       'PL_OTHER_INCOME',     630),
  ('01937000-0000-7501-8000-000000000064', '01937000-0000-7500-8000-000000000001', '4510', '4500', 'Rental Income',                               'Sub-lease or investment property rental income',          'income', 'other_income',      'rental_income',          'credit', false, true,  false, NULL,                       'PL_OTHER_INCOME',     640),
  ('01937000-0000-7501-8000-000000000065', '01937000-0000-7500-8000-000000000001', '4520', '4500', 'Dividend & Investment Income',                'Dividends and approved realised investment gains',        'income', 'other_income',      'investment_income',      'credit', false, true,  false, NULL,                       'PL_OTHER_INCOME',     650),
  ('01937000-0000-7501-8000-000000000066', '01937000-0000-7500-8000-000000000001', '4530', '4500', 'Interest Income',                             'Bank and fixed-deposit interest income',                  'income', 'other_income',      'interest_income',        'credit', false, true,  false, NULL,                       'PL_OTHER_INCOME',     660),
  ('01937000-0000-7501-8000-000000000067', '01937000-0000-7500-8000-000000000001', '4540', '4500', 'Foreign Exchange Gains Control',              'Realised and approved unrealised FX gains',               'income', 'other_income',      'fx_gains',               'credit', false, true,  true,  'fx_gains',                 'PL_OTHER_FX',         670),

  -- === EXPENSES: DIRECT COSTS, OPERATING EXPENSES, FINANCE & TAX (5000-8999) ===
  ('01937000-0000-7501-8000-000000000068', '01937000-0000-7500-8000-000000000001', '5000', NULL,   'Expenses',                                    'Root direct costs, operating, finance & tax expenses',    'expense', 'direct_cost',       'group',                  'debit',  false, false, false, NULL,                       'PL_EXPENSES',         680),
  ('01937000-0000-7501-8000-000000000069', '01937000-0000-7500-8000-000000000001', '5100', '5000', 'Direct Travel & Ticketing Costs',             'Principal travel costs, GDS, booking & gateway fees',     'expense', 'direct_cost',       'direct_cost_group',      'debit',  false, false, false, NULL,                       'PL_DIRECT_COSTS',     690),
  ('01937000-0000-7501-8000-000000000070', '01937000-0000-7500-8000-000000000001', '5110', '5100', 'Principal-Model Travel & Package Costs',      'Direct hotel/package/principal supplier costs',           'expense', 'direct_cost',       'principal_travel_cost',  'debit',  false, true,  false, NULL,                       'PL_DIRECT_COSTS',     700),
  ('01937000-0000-7501-8000-000000000071', '01937000-0000-7500-8000-000000000001', '5120', '5100', 'GDS, NDC & Ticketing System Fees',            'Amadeus/Sabre/Galileo/NDC booking & issuance costs',      'expense', 'direct_cost',       'gds_ticketing_cost',     'debit',  false, true,  false, NULL,                       'PL_DIRECT_COSTS',     710),
  ('01937000-0000-7501-8000-000000000072', '01937000-0000-7500-8000-000000000001', '5130', '5100', 'Payment Gateway & Card Processing Fees',      'Merchant discount rates (MDR) and FPX transaction fees',  'expense', 'direct_cost',       'payment_processing',     'debit',  false, true,  false, NULL,                       'PL_DIRECT_COSTS',     720),

  ('01937000-0000-7501-8000-000000000073', '01937000-0000-7500-8000-000000000001', '6000', '5000', 'Operating & Administrative Expenses',         'Staff, premises, marketing, IT, audit & depreciation',    'expense', 'operating_expense', 'opex_group',             'debit',  false, false, false, NULL,                       'PL_OPEX',             730),
  ('01937000-0000-7501-8000-000000000074', '01937000-0000-7500-8000-000000000001', '6110', '6000', 'Salaries, Wages & Allowances',                'Gross employee remuneration',                             'expense', 'operating_expense', 'salaries_wages',         'debit',  false, true,  false, NULL,                       'PL_OPEX_STAFF',       740),
  ('01937000-0000-7501-8000-000000000075', '01937000-0000-7500-8000-000000000001', '6120', '6000', 'Employer Statutory Contributions',            'Employer EPF, SOCSO, EIS and HRD Corp contributions',     'expense', 'operating_expense', 'employer_statutory',     'debit',  false, true,  false, NULL,                       'PL_OPEX_STAFF',       750),
  ('01937000-0000-7501-8000-000000000076', '01937000-0000-7500-8000-000000000001', '6210', '6000', 'Office Rental & Premises Expenses',           'Office lease/rental (subject to MPERS/MFRS 16 policy)',   'expense', 'operating_expense', 'office_rental',          'debit',  false, true,  false, NULL,                       'PL_OPEX_PREMISES',    760),
  ('01937000-0000-7501-8000-000000000077', '01937000-0000-7500-8000-000000000001', '6220', '6000', 'Utilities & Telecommunications',              'Electricity, water, internet and telephony',              'expense', 'operating_expense', 'utilities',              'debit',  false, true,  false, NULL,                       'PL_OPEX_PREMISES',    770),
  ('01937000-0000-7501-8000-000000000078', '01937000-0000-7500-8000-000000000001', '6310', '6000', 'Marketing & Advertising Expenses',            'Digital campaigns, OTA promotions and branding',          'expense', 'operating_expense', 'marketing',              'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       780),
  ('01937000-0000-7501-8000-000000000079', '01937000-0000-7500-8000-000000000001', '6320', '6000', 'Software, Cloud & IT Subscriptions',          'SaaS tools, hosting and cybersecurity subscriptions',     'expense', 'operating_expense', 'software_it',            'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       790),
  ('01937000-0000-7501-8000-000000000080', '01937000-0000-7500-8000-000000000001', '6330', '6000', 'Bank Charges & Guarantee Commission',         'Bank service fees and IATA bank guarantee commissions',   'expense', 'operating_expense', 'bank_charges',           'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       800),
  ('01937000-0000-7501-8000-000000000081', '01937000-0000-7500-8000-000000000001', '6340', '6000', 'Professional, Secretarial & Tax Fees',        'Legal, company secretarial and tax advisory fees',        'expense', 'operating_expense', 'professional_fees',      'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       810),
  ('01937000-0000-7501-8000-000000000082', '01937000-0000-7500-8000-000000000001', '6350', '6000', 'Statutory Audit Fees',                        'External financial statement audit fees',                 'expense', 'operating_expense', 'audit_fees',             'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       820),
  ('01937000-0000-7501-8000-000000000083', '01937000-0000-7500-8000-000000000001', '6360', '6000', 'Depreciation Expense',                        'Periodic depreciation of fixed assets',                   'expense', 'operating_expense', 'depreciation',           'debit',  false, true,  false, NULL,                       'PL_OPEX_DEPR',        830),
  ('01937000-0000-7501-8000-000000000084', '01937000-0000-7500-8000-000000000001', '6370', '6000', 'General Office Expenses',                     'Stationery, printing, postage and general upkeep',        'expense', 'operating_expense', 'office_expenses',        'debit',  false, true,  false, NULL,                       'PL_OPEX_ADMIN',       840),

  ('01937000-0000-7501-8000-000000000085', '01937000-0000-7500-8000-000000000001', '7000', '5000', 'Finance Costs, FX Losses & Tax',              'Borrowing costs, FX losses, impairment & tax expense',    'expense', 'finance_cost',      'other_exp_group',        'debit',  false, false, false, NULL,                       'PL_OTHER_EXP',        850),
  ('01937000-0000-7501-8000-000000000086', '01937000-0000-7500-8000-000000000001', '7110', '7000', 'Foreign Exchange Losses Control',             'Realised and approved unrealised FX losses',              'expense', 'other_expense',     'fx_losses',              'debit',  false, true,  true,  'fx_losses',                'PL_OTHER_FX',         860),
  ('01937000-0000-7501-8000-000000000087', '01937000-0000-7500-8000-000000000001', '7120', '7000', 'Finance & Borrowing Interest Costs',          'Loan, overdraft and lease finance interest costs',        'expense', 'finance_cost',      'finance_costs',          'debit',  false, true,  false, NULL,                       'PL_FINANCE_COSTS',    870),
  ('01937000-0000-7501-8000-000000000088', '01937000-0000-7500-8000-000000000001', '7130', '7000', 'Impairment & Investment Losses',              'Receivables impairment and realised investment losses',   'expense', 'other_expense',     'impairment_loss',        'debit',  false, true,  false, NULL,                       'PL_OTHER_EXP',        880),
  ('01937000-0000-7501-8000-000000000089', '01937000-0000-7500-8000-000000000001', '8100', '7000', 'Income Tax Expense',                          'Current and deferred corporate income tax expense',       'expense', 'tax_expense',       'tax_expense',            'debit',  false, true,  false, NULL,                       'PL_TAX',              890);

-- =============================================================================
-- 8. Sync Phase 04 Permission Registry (+21 New Permissions, +3 Promoted) & System Roles
-- =============================================================================
-- Promote 3 existing Phase 03 reserved permissions to implemented
UPDATE "platform"."permissions"
   SET "is_implemented" = true,
       "requires_mfa" = true,
       "description" = 'Manage Chart of Accounts structure and account templates'
 WHERE "code" = 'accounting.coa.manage';

UPDATE "platform"."permissions"
   SET "is_implemented" = true,
       "requires_mfa" = true,
       "description" = 'Soft-lock or hard-lock financial accounting periods'
 WHERE "code" = 'accounting.period.lock';

UPDATE "platform"."permissions"
   SET "is_implemented" = true,
       "requires_mfa" = true,
       "requires_sod" = true,
       "description" = 'Reopen locked financial periods with independent approval and audit reason'
 WHERE "code" = 'accounting.period.reopen';

INSERT INTO "platform"."permissions"
  ("id", "code", "module", "scope_level", "sensitivity", "requires_mfa", "requires_sod", "is_implemented", "description")
VALUES
  ('01937000-0000-7100-8000-000000000045', 'accounting.configuration.read',       'accounting', 'company', 'low',      false, false, true, 'View company financial profile, policy versions and readiness assessment'),
  ('01937000-0000-7100-8000-000000000046', 'accounting.configuration.manage',     'accounting', 'company', 'high',     true,  true,  true, 'Draft and update company financial profiles and accounting policy versions'),
  ('01937000-0000-7100-8000-000000000047', 'accounting.configuration.approve',    'accounting', 'company', 'critical', true,  true,  true, 'Independently approve company financial configuration and accounting policy versions (SoD)'),
  ('01937000-0000-7100-8000-000000000048', 'accounting.financial_year.read',      'accounting', 'company', 'low',      false, false, true, 'View company financial years'),
  ('01937000-0000-7100-8000-000000000049', 'accounting.financial_year.manage',    'accounting', 'company', 'high',     true,  false, true, 'Create and manage company financial years and status transitions'),
  ('01937000-0000-7100-8000-000000000050', 'accounting.period.read',              'accounting', 'company', 'low',      false, false, true, 'View accounting periods within a legal company'),
  ('01937000-0000-7100-8000-000000000051', 'accounting.period.manage',            'accounting', 'company', 'high',     true,  false, true, 'Generate and configure accounting periods and open/draft transitions'),
  ('01937000-0000-7100-8000-000000000052', 'accounting.account.read',             'accounting', 'company', 'low',      false, false, true, 'View Chart of Accounts list, tree hierarchy and account templates'),
  ('01937000-0000-7100-8000-000000000053', 'accounting.account.create',           'accounting', 'company', 'medium',   false, false, true, 'Create new Chart of Accounts entries within a legal company'),
  ('01937000-0000-7100-8000-000000000054', 'accounting.account.update',           'accounting', 'company', 'high',     true,  false, true, 'Update Chart of Accounts attributes and hierarchy parent links'),
  ('01937000-0000-7100-8000-000000000055', 'accounting.account.deactivate',       'accounting', 'company', 'high',     true,  false, true, 'Deactivate or archive Chart of Accounts entries through controlled lifecycle'),
  ('01937000-0000-7100-8000-000000000056', 'accounting.account.import',           'accounting', 'company', 'critical', true,  false, true, 'Validate, preview and confirm CSV Chart of Accounts imports and template applications'),
  ('01937000-0000-7100-8000-000000000057', 'accounting.account.export',           'accounting', 'company', 'medium',   false, false, true, 'Export company Chart of Accounts to formula-safe CSV'),
  ('01937000-0000-7100-8000-000000000058', 'accounting.control_account.manage',   'accounting', 'company', 'critical', true,  false, true, 'Configure legal company financial control-account mappings'),
  ('01937000-0000-7100-8000-000000000059', 'accounting.posting_config.manage',    'accounting', 'company', 'critical', true,  false, true, 'Configure posting-account mapping registries for future accounting events'),
  ('01937000-0000-7100-8000-000000000060', 'accounting.currency.read',            'accounting', 'company', 'low',      false, false, true, 'View ISO 4217 currency catalog, enabled company currencies and historical FX rates'),
  ('01937000-0000-7100-8000-000000000061', 'accounting.currency.manage',          'accounting', 'company', 'high',     true,  false, true, 'Enable or configure legal company transaction, settlement and reporting currencies'),
  ('01937000-0000-7100-8000-000000000062', 'accounting.exchange_rate.manage',     'accounting', 'company', 'medium',   false, true,  true, 'Enter draft manual historical foreign exchange rates within a legal company'),
  ('01937000-0000-7100-8000-000000000063', 'accounting.exchange_rate.approve',    'accounting', 'company', 'high',     true,  true,  true, 'Independently approve and lock historical foreign exchange rates (SoD)'),
  ('01937000-0000-7100-8000-000000000064', 'accounting.document_numbering.manage','accounting', 'company', 'high',     true,  false, true, 'Configure business document numbering format policies and preview rules'),
  ('01937000-0000-7100-8000-000000000065', 'accounting.dimension.manage',         'accounting', 'company', 'medium',   false, false, true, 'Configure company analytical financial dimensions (cost/profit centres, channels, lines, projects)');

-- Controlled migrator-only policy to seed new system role_permissions under FORCE RLS (zero runtime access)
CREATE POLICY "rls_migrator_role_permissions_system_seed"
  ON "platform"."role_permissions"
  AS PERMISSIVE
  FOR INSERT
  TO erp_migrator
  WITH CHECK (
    current_setting('app.internal_catalog_seed', true) = 'allowed'
    AND EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."id" = "role_permissions"."role_id" AND r."is_system" = true
    )
  );

DO $$
BEGIN
  PERFORM set_config('app.internal_catalog_seed', 'allowed', true);

  INSERT INTO "platform"."role_permissions" ("role_id", "permission_id")
  SELECT r."id", p."id"
  FROM (VALUES
    -- tenant_admin (read-only accounting visibility; NO financial policy self-approval!)
    ('tenant_admin', 'accounting.configuration.read'),
    ('tenant_admin', 'accounting.financial_year.read'),
    ('tenant_admin', 'accounting.period.read'),
    ('tenant_admin', 'accounting.account.read'),
    ('tenant_admin', 'accounting.currency.read'),
    -- company_admin (read-only accounting visibility; 100% delegable by tenant_admin)
    ('company_admin', 'accounting.configuration.read'),
    ('company_admin', 'accounting.financial_year.read'),
    ('company_admin', 'accounting.period.read'),
    ('company_admin', 'accounting.account.read'),
    ('company_admin', 'accounting.currency.read'),
    -- finance_controller (prepares & manages financial configuration/COA/calendar/FX; NO policy/FX self-approval!)
    ('finance_controller', 'accounting.configuration.read'),
    ('finance_controller', 'accounting.configuration.manage'),
    ('finance_controller', 'accounting.financial_year.read'),
    ('finance_controller', 'accounting.financial_year.manage'),
    ('finance_controller', 'accounting.period.read'),
    ('finance_controller', 'accounting.period.manage'),
    ('finance_controller', 'accounting.account.read'),
    ('finance_controller', 'accounting.account.create'),
    ('finance_controller', 'accounting.account.update'),
    ('finance_controller', 'accounting.account.deactivate'),
    ('finance_controller', 'accounting.account.import'),
    ('finance_controller', 'accounting.account.export'),
    ('finance_controller', 'accounting.control_account.manage'),
    ('finance_controller', 'accounting.posting_config.manage'),
    ('finance_controller', 'accounting.currency.read'),
    ('finance_controller', 'accounting.currency.manage'),
    ('finance_controller', 'accounting.exchange_rate.manage'),
    ('finance_controller', 'accounting.document_numbering.manage'),
    ('finance_controller', 'accounting.dimension.manage'),
    -- senior_accountant
    ('senior_accountant', 'accounting.configuration.read'),
    ('senior_accountant', 'accounting.financial_year.read'),
    ('senior_accountant', 'accounting.period.read'),
    ('senior_accountant', 'accounting.account.read'),
    ('senior_accountant', 'accounting.account.create'),
    ('senior_accountant', 'accounting.account.export'),
    ('senior_accountant', 'accounting.currency.read'),
    ('senior_accountant', 'accounting.exchange_rate.manage'),
    ('senior_accountant', 'accounting.dimension.manage'),
    -- accountant
    ('accountant', 'accounting.configuration.read'),
    ('accountant', 'accounting.financial_year.read'),
    ('accountant', 'accounting.period.read'),
    ('accountant', 'accounting.account.read'),
    ('accountant', 'accounting.currency.read'),
    ('accountant', 'accounting.exchange_rate.manage'),
    -- approving_officer (independent approver for financial configuration & FX rates — SoD!)
    ('approving_officer', 'accounting.configuration.read'),
    ('approving_officer', 'accounting.configuration.approve'),
    ('approving_officer', 'accounting.financial_year.read'),
    ('approving_officer', 'accounting.period.read'),
    ('approving_officer', 'accounting.account.read'),
    ('approving_officer', 'accounting.currency.read'),
    ('approving_officer', 'accounting.exchange_rate.approve'),
    -- external_auditor (strictly .read ONLY)
    ('external_auditor', 'accounting.configuration.read'),
    ('external_auditor', 'accounting.financial_year.read'),
    ('external_auditor', 'accounting.period.read'),
    ('external_auditor', 'accounting.account.read'),
    ('external_auditor', 'accounting.currency.read'),
    -- management_viewer
    ('management_viewer', 'accounting.configuration.read'),
    ('management_viewer', 'accounting.financial_year.read'),
    ('management_viewer', 'accounting.period.read'),
    ('management_viewer', 'accounting.account.read'),
    ('management_viewer', 'accounting.account.export'),
    ('management_viewer', 'accounting.currency.read')
  ) AS m(role_code, perm_code)
  JOIN "platform"."roles" r ON r."code" = m.role_code AND r."is_system" = true
  JOIN "platform"."permissions" p ON p."code" = m.perm_code
  ON CONFLICT ("role_id", "permission_id") DO NOTHING;

  PERFORM set_config('app.internal_catalog_seed', '', true);
END
$$;
