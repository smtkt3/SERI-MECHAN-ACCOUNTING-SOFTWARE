BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- CreateTable
CREATE TABLE "accounting"."posting_authorizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "prepared_by_id" UUID NOT NULL,
    "approved_by_id" UUID NOT NULL,
    "evidence_ref" VARCHAR(150) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "approved_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6),

    CONSTRAINT "posting_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting"."journal_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "journal_number" VARCHAR(192) NOT NULL,
    "number_policy_version" INTEGER NOT NULL,
    "number_policy_id" UUID NOT NULL,
    "financial_year_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "policy_version_id" UUID NOT NULL,
    "authorization_id" UUID NOT NULL,
    "posted_by_id" UUID NOT NULL,
    "branch_id" UUID,
    "reverses_id" UUID,
    "business_date" DATE NOT NULL,
    "accounting_date" DATE NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source_module" VARCHAR(48) NOT NULL,
    "source_document_type" VARCHAR(64) NOT NULL,
    "source_document_id" VARCHAR(128) NOT NULL,
    "source_event_id" VARCHAR(128) NOT NULL,
    "source_event_version" INTEGER NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "base_currency" CHAR(3) NOT NULL,
    "base_minor_units" SMALLINT NOT NULL,
    "rounding_mode" "config"."monetary_rounding_mode" NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "causation_id" VARCHAR(128),
    "reversal_reason" VARCHAR(500),

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting"."journal_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "original_line_id" UUID,
    "exchange_rate_id" UUID,
    "control_mapping_id" UUID,
    "posting_mapping_id" UUID,
    "control_mapping_version" INTEGER,
    "posting_mapping_version" INTEGER,
    "branch_id" UUID,
    "department_id" UUID,
    "cost_centre_id" UUID,
    "profit_centre_id" UUID,
    "sales_channel_id" UUID,
    "product_line_id" UUID,
    "project_id" UUID,
    "line_number" INTEGER NOT NULL,
    "account_classification" "accounting"."account_classification" NOT NULL,
    "direction" "accounting"."normal_balance_direction" NOT NULL,
    "transaction_currency" CHAR(3) NOT NULL,
    "transaction_amount" DECIMAL(20,4) NOT NULL,
    "base_debit" DECIMAL(20,4) NOT NULL,
    "base_credit" DECIMAL(20,4) NOT NULL,
    "applied_rate" DECIMAL(20,10) NOT NULL,
    "rate_date" DATE,
    "rate_quotation" "config"."fx_quotation_convention" NOT NULL DEFAULT 'direct',
    "rate_source" VARCHAR(80) NOT NULL,
    "subledger_type" VARCHAR(48),
    "subledger_id" VARCHAR(128),
    "source_line_id" VARCHAR(128),
    "description" VARCHAR(500),

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting"."document_number_counters" (
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "namespace" VARCHAR(176) NOT NULL,
    "last_value" BIGINT NOT NULL,

    CONSTRAINT "document_number_counters_pkey" PRIMARY KEY ("tenant_id","company_id","namespace")
);

-- CreateTable
CREATE TABLE "audit"."financial_posting_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlation_id" VARCHAR(128) NOT NULL,
    "causation_id" VARCHAR(128),
    "actor_id" UUID NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "authorization_id" UUID NOT NULL,
    "reason" VARCHAR(500),

    CONSTRAINT "financial_posting_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration"."outbox_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlation_id" VARCHAR(128) NOT NULL,
    "causation_id" VARCHAR(128),
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_posting_authorizations_scope_id" ON "accounting"."posting_authorizations"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE INDEX "idx_journal_entries_company_date" ON "accounting"."journal_entries"("tenant_id", "company_id", "accounting_date", "id");

-- CreateIndex
CREATE INDEX "idx_journal_entries_period" ON "accounting"."journal_entries"("tenant_id", "company_id", "financial_year_id", "period_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_scope_id" ON "accounting"."journal_entries"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_number" ON "accounting"."journal_entries"("tenant_id", "company_id", "journal_number");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_source_event" ON "accounting"."journal_entries"("tenant_id", "company_id", "source_module", "source_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_idempotency" ON "accounting"."journal_entries"("tenant_id", "company_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_authorization" ON "accounting"."journal_entries"("tenant_id", "company_id", "authorization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_entries_full_reversal" ON "accounting"."journal_entries"("tenant_id", "company_id", "reverses_id");

-- CreateIndex
CREATE INDEX "idx_journal_lines_account" ON "accounting"."journal_lines"("tenant_id", "company_id", "account_id", "journal_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_lines_scope_id" ON "accounting"."journal_lines"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_lines_sequence" ON "accounting"."journal_lines"("tenant_id", "company_id", "journal_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "uq_journal_lines_reversal_link" ON "accounting"."journal_lines"("tenant_id", "company_id", "journal_id", "original_line_id");

-- CreateIndex
CREATE INDEX "idx_financial_posting_events_scope_date" ON "audit"."financial_posting_events"("tenant_id", "company_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_financial_posting_events_journal" ON "audit"."financial_posting_events"("tenant_id", "company_id", "journal_id");

-- CreateIndex
CREATE INDEX "idx_outbox_events_delivery" ON "integration"."outbox_events"("published_at", "available_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_outbox_events_journal" ON "integration"."outbox_events"("tenant_id", "company_id", "journal_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_accounting_periods_scope_year_id" ON "accounting"."accounting_periods"("tenant_id", "company_id", "financial_year_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_control_account_mappings_scope_id" ON "accounting"."control_account_mappings"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_posting_account_mappings_scope_id" ON "accounting"."posting_account_mappings"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_accounting_policy_versions_scope_id" ON "config"."accounting_policy_versions"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_exchange_rates_scope_id" ON "config"."exchange_rates"("tenant_id", "company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_document_numbering_policies_scope_id" ON "config"."document_numbering_policies"("tenant_id", "company_id", "id");

-- AddForeignKey
ALTER TABLE "accounting"."posting_authorizations" ADD CONSTRAINT "fk_posting_authorization_company" FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."posting_authorizations" ADD CONSTRAINT "fk_posting_authorization_maker" FOREIGN KEY ("prepared_by_id") REFERENCES "platform"."users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."posting_authorizations" ADD CONSTRAINT "fk_posting_authorization_checker" FOREIGN KEY ("approved_by_id") REFERENCES "platform"."users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_company" FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_year" FOREIGN KEY ("tenant_id", "company_id", "financial_year_id") REFERENCES "accounting"."financial_years"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_period" FOREIGN KEY ("tenant_id", "company_id", "financial_year_id", "period_id") REFERENCES "accounting"."accounting_periods"("tenant_id", "company_id", "financial_year_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_policy" FOREIGN KEY ("tenant_id", "company_id", "policy_version_id") REFERENCES "config"."accounting_policy_versions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_number_policy" FOREIGN KEY ("tenant_id", "company_id", "number_policy_id") REFERENCES "config"."document_numbering_policies"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_authorization" FOREIGN KEY ("tenant_id", "company_id", "authorization_id") REFERENCES "accounting"."posting_authorizations"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_posted_by" FOREIGN KEY ("posted_by_id") REFERENCES "platform"."users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_branch" FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_reverses" FOREIGN KEY ("tenant_id", "company_id", "reverses_id") REFERENCES "accounting"."journal_entries"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_entries" ADD CONSTRAINT "fk_journal_entry_base_currency_ref" FOREIGN KEY ("base_currency") REFERENCES "config"."currencies"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_journal" FOREIGN KEY ("tenant_id", "company_id", "journal_id") REFERENCES "accounting"."journal_entries"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_account" FOREIGN KEY ("tenant_id", "company_id", "account_id") REFERENCES "accounting"."accounts"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_original_line" FOREIGN KEY ("tenant_id", "company_id", "original_line_id") REFERENCES "accounting"."journal_lines"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_rate" FOREIGN KEY ("tenant_id", "company_id", "exchange_rate_id") REFERENCES "config"."exchange_rates"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_control_mapping" FOREIGN KEY ("tenant_id", "company_id", "control_mapping_id") REFERENCES "accounting"."control_account_mappings"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_posting_mapping" FOREIGN KEY ("tenant_id", "company_id", "posting_mapping_id") REFERENCES "accounting"."posting_account_mappings"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_branch" FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_department" FOREIGN KEY ("tenant_id", "company_id", "department_id") REFERENCES "platform"."departments"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_cost_centre" FOREIGN KEY ("tenant_id", "company_id", "cost_centre_id") REFERENCES "config"."financial_dimensions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_profit_centre" FOREIGN KEY ("tenant_id", "company_id", "profit_centre_id") REFERENCES "config"."financial_dimensions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_sales_channel" FOREIGN KEY ("tenant_id", "company_id", "sales_channel_id") REFERENCES "config"."financial_dimensions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_product_line" FOREIGN KEY ("tenant_id", "company_id", "product_line_id") REFERENCES "config"."financial_dimensions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_project" FOREIGN KEY ("tenant_id", "company_id", "project_id") REFERENCES "config"."financial_dimensions"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."journal_lines" ADD CONSTRAINT "fk_journal_line_currency" FOREIGN KEY ("transaction_currency") REFERENCES "config"."currencies"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounting"."document_number_counters" ADD CONSTRAINT "fk_document_number_counter_company" FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit"."financial_posting_events" ADD CONSTRAINT "fk_financial_posting_event_journal" FOREIGN KEY ("tenant_id", "company_id", "journal_id") REFERENCES "accounting"."journal_entries"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit"."financial_posting_events" ADD CONSTRAINT "fk_financial_posting_event_actor" FOREIGN KEY ("actor_id") REFERENCES "platform"."users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit"."financial_posting_events" ADD CONSTRAINT "fk_financial_posting_event_authorization" FOREIGN KEY ("tenant_id", "company_id", "authorization_id") REFERENCES "accounting"."posting_authorizations"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "integration"."outbox_events" ADD CONSTRAINT "fk_outbox_event_journal" FOREIGN KEY ("tenant_id", "company_id", "journal_id") REFERENCES "accounting"."journal_entries"("tenant_id", "company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


DO $$
DECLARE
  relation regclass;
  api_role text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'accounting.posting_authorizations'::regclass, 'accounting.journal_entries'::regclass,
    'accounting.journal_lines'::regclass, 'accounting.document_number_counters'::regclass,
    'audit.financial_posting_events'::regclass, 'integration.outbox_events'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, erp_app_runtime', relation);
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', relation, api_role);
    END LOOP;
  END LOOP;
END
$$;

COMMIT;
