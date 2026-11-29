-- =============================================================================
-- Migration 07: Phase 04 Zero-Extension Integrity Triggers, Fail-Closed RLS
--               Policies & Least-Privilege Runtime Grants
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Security & Data Integrity Guarantees:
--   1. Zero PostgreSQL extensions required (`btree_gist` not installed on hosted
--      Supabase PG 17.12): advisory-locked BEFORE INSERT OR UPDATE triggers enforce
--      non-overlapping financial years, non-overlapping ordinary periods, cycle-free
--      COA reparenting, depth <= 8, and conditional uniqueness atomically under
--      concurrent READ COMMITTED transactions.
--   2. Approved policy versions and approved/immutable FX rates cannot be silently
--      edited; `audit.financial_configuration_events` is strictly append-only.
--   3. `ENABLE + FORCE ROW LEVEL SECURITY` on all 13 company-scoped Phase 04 tables;
--      writes require `current_scope_level() IN ('tenant', 'company')` (branch-only
--      contexts fail closed at the DB layer!).
--   4. Global reference tables (`config.currencies`, `accounting.account_templates`,
--      `accounting.account_template_items`) grant `SELECT` ONLY to `erp_app_runtime`.
--   5. ZERO `DELETE` granted to `erp_app_runtime` on any Phase 04 table; ZERO grants
--      to `PUBLIC`, `anon`, or `authenticated`.
-- =============================================================================

-- 1. Verify runtime role exists
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app_runtime') THEN
    RAISE EXCEPTION 'Required runtime role "erp_app_runtime" does not exist.';
  END IF;
END
$$;

-- =============================================================================
-- 2. Config Schema Integrity & Immutability Triggers
-- =============================================================================

-- 2.1 Single active base currency per company (matching platform.companies.base_currency)
CREATE OR REPLACE FUNCTION "config"."validate_company_currency"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config, platform
AS $$
DECLARE
  v_company_base CHAR(3);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('config_company_currency:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text));

  SELECT c."base_currency"
    INTO v_company_base
  FROM "platform"."companies" c
  WHERE c."tenant_id" = NEW."tenant_id"
    AND c."id" = NEW."company_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company not found for company currency configuration' USING ERRCODE = '23503';
  END IF;

  IF NEW."is_base_currency" = true THEN
    IF btrim(NEW."currency_code") <> btrim(v_company_base) THEN
      RAISE EXCEPTION 'Base currency row (%) must match legal company authoritative base_currency (%)',
        NEW."currency_code", v_company_base USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM "config"."company_currencies" cc
      WHERE cc."tenant_id" = NEW."tenant_id"
        AND cc."company_id" = NEW."company_id"
        AND cc."is_base_currency" = true
        AND cc."id" <> NEW."id"
    ) THEN
      RAISE EXCEPTION 'Only one active base currency row is permitted per legal company' USING ERRCODE = '23505';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."is_base_currency" = true AND NEW."is_base_currency" = false THEN
    RAISE EXCEPTION 'Cannot unset base currency flag without controlled company base-currency transition' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "config"."validate_company_currency"() FROM PUBLIC;

CREATE TRIGGER "trg_company_currencies_validate"
  BEFORE INSERT OR UPDATE ON "config"."company_currencies"
  FOR EACH ROW
  EXECUTE FUNCTION "config"."validate_company_currency"();

-- 2.2 Protect approved accounting policy versions from silent mutation (only controlled supersession allowed)
CREATE OR REPLACE FUNCTION "config"."protect_approved_policy_version"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  IF OLD."status" = 'superseded' THEN
    RAISE EXCEPTION 'Superseded accounting policy version (%) is immutable', OLD."policy_version" USING ERRCODE = '42501';
  END IF;

  IF OLD."status" = 'approved' THEN
    IF NEW."status" <> 'superseded'
       OR NEW."accounting_framework" <> OLD."accounting_framework"
       OR NEW."base_currency_code" <> OLD."base_currency_code"
       OR NEW."reporting_currency_code" IS DISTINCT FROM OLD."reporting_currency_code"
       OR NEW."monetary_rounding_mode" <> OLD."monetary_rounding_mode"
       OR NEW."fx_rate_policy" <> OLD."fx_rate_policy"
       OR NEW."principal_vs_agent_policy" <> OLD."principal_vs_agent_policy"
       OR NEW."effective_from" <> OLD."effective_from"
       OR NEW."policy_payload" IS DISTINCT FROM OLD."policy_payload"
       OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id" THEN
      RAISE EXCEPTION 'Approved accounting policy version (%) is immutable; create a new superseding version instead',
        OLD."policy_version" USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "config"."protect_approved_policy_version"() FROM PUBLIC;

CREATE TRIGGER "trg_accounting_policy_versions_immutable"
  BEFORE UPDATE ON "config"."accounting_policy_versions"
  FOR EACH ROW
  EXECUTE FUNCTION "config"."protect_approved_policy_version"();

-- 2.3 Historical Exchange Rate Uniqueness & Immutability Protection
CREATE OR REPLACE FUNCTION "config"."validate_and_protect_exchange_rate"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext(
      'config_fx:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text || ':' ||
      NEW."source_currency_code" || ':' || NEW."target_currency_code" || ':' ||
      NEW."effective_date"::text || ':' || NEW."rate_type"::text
    )
  );

  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'superseded' THEN
      RAISE EXCEPTION 'Superseded historical exchange rate record is immutable' USING ERRCODE = '42501';
    END IF;

    IF OLD."status" = 'approved' OR OLD."is_immutable" = true THEN
      IF NEW."status" <> 'superseded'
         OR NEW."rate" <> OLD."rate"
         OR NEW."source_currency_code" <> OLD."source_currency_code"
         OR NEW."target_currency_code" <> OLD."target_currency_code"
         OR NEW."effective_date" <> OLD."effective_date"
         OR NEW."rate_type" <> OLD."rate_type"
         OR NEW."quotation_convention" <> OLD."quotation_convention" THEN
        RAISE EXCEPTION 'Approved or immutable historical exchange rate cannot be altered; supersede with a new record instead'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  IF NEW."status" = 'approved' THEN
    NEW."is_immutable" := true;
  END IF;

  -- Prevent duplicate non-superseded rate for the same (company, source, target, effective_date, rate_type)
  IF NEW."status" <> 'superseded' THEN
    IF EXISTS (
      SELECT 1 FROM "config"."exchange_rates" er
      WHERE er."tenant_id" = NEW."tenant_id"
        AND er."company_id" = NEW."company_id"
        AND er."source_currency_code" = NEW."source_currency_code"
        AND er."target_currency_code" = NEW."target_currency_code"
        AND er."effective_date" = NEW."effective_date"
        AND er."rate_type" = NEW."rate_type"
        AND er."status" <> 'superseded'
        AND er."id" <> NEW."id"
    ) THEN
      RAISE EXCEPTION 'Duplicate active/draft exchange rate for %/% on % (%)',
        NEW."source_currency_code", NEW."target_currency_code", NEW."effective_date", NEW."rate_type"
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "config"."validate_and_protect_exchange_rate"() FROM PUBLIC;

CREATE TRIGGER "trg_exchange_rates_validate_protect"
  BEFORE INSERT OR UPDATE ON "config"."exchange_rates"
  FOR EACH ROW
  EXECUTE FUNCTION "config"."validate_and_protect_exchange_rate"();

-- 2.4 Document Numbering Policy Active Uniqueness Guard
CREATE OR REPLACE FUNCTION "config"."validate_document_numbering_policy"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext('config_doc_num:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text || ':' || NEW."document_type"::text)
  );

  IF NEW."status" = 'active' THEN
    IF EXISTS (
      SELECT 1 FROM "config"."document_numbering_policies" p
      WHERE p."tenant_id" = NEW."tenant_id"
        AND p."company_id" = NEW."company_id"
        AND p."document_type" = NEW."document_type"
        AND p."branch_id" IS NOT DISTINCT FROM NEW."branch_id"
        AND p."effective_from" = NEW."effective_from"
        AND p."status" = 'active'
        AND p."id" <> NEW."id"
    ) THEN
      RAISE EXCEPTION 'An active document numbering policy already exists for % with effective_from %',
        NEW."document_type", NEW."effective_from" USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "config"."validate_document_numbering_policy"() FROM PUBLIC;

CREATE TRIGGER "trg_document_numbering_policies_validate"
  BEFORE INSERT OR UPDATE ON "config"."document_numbering_policies"
  FOR EACH ROW
  EXECUTE FUNCTION "config"."validate_document_numbering_policy"();

-- =============================================================================
-- 3. Accounting Schema Concurrency-Safe Integrity Triggers (Zero Extensions!)
-- =============================================================================

-- 3.1 Financial Years: Strictly Non-Overlapping per Legal Company (advisory-locked)
CREATE OR REPLACE FUNCTION "accounting"."validate_financial_year_no_overlap"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext('accounting_fy:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text)
  );

  IF NEW."start_date" > NEW."end_date" THEN
    RAISE EXCEPTION 'Financial year start_date (%) cannot be after end_date (%)',
      NEW."start_date", NEW."end_date" USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "accounting"."financial_years" fy
    WHERE fy."tenant_id" = NEW."tenant_id"
      AND fy."company_id" = NEW."company_id"
      AND fy."id" <> NEW."id"
      AND daterange(fy."start_date", fy."end_date", '[]') && daterange(NEW."start_date", NEW."end_date", '[]')
  ) THEN
    RAISE EXCEPTION 'Financial year date range (% .. %) overlaps an existing financial year in this legal company',
      NEW."start_date", NEW."end_date" USING ERRCODE = '23P01';
  END IF;

  -- If updating FY boundaries, verify all existing child periods still stay inside the new range
  IF TG_OP = 'UPDATE' AND (NEW."start_date" <> OLD."start_date" OR NEW."end_date" <> OLD."end_date") THEN
    IF EXISTS (
      SELECT 1 FROM "accounting"."accounting_periods" ap
      WHERE ap."tenant_id" = NEW."tenant_id"
        AND ap."company_id" = NEW."company_id"
        AND ap."financial_year_id" = NEW."id"
        AND (ap."start_date" < NEW."start_date" OR ap."end_date" > NEW."end_date")
    ) THEN
      RAISE EXCEPTION 'Cannot shrink financial year boundaries outside existing child accounting periods'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_financial_year_no_overlap"() FROM PUBLIC;

CREATE TRIGGER "trg_financial_years_no_overlap"
  BEFORE INSERT OR UPDATE ON "accounting"."financial_years"
  FOR EACH ROW
  EXECUTE FUNCTION "accounting"."validate_financial_year_no_overlap"();

-- 3.2 Accounting Periods: Strictly Within Parent FY & Non-Overlapping Ordinary Periods
CREATE OR REPLACE FUNCTION "accounting"."validate_accounting_period"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_fy RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext('accounting_period:' || NEW."tenant_id"::text || ':' || NEW."financial_year_id"::text)
  );

  SELECT fy."start_date", fy."end_date", fy."status"
    INTO v_fy
  FROM "accounting"."financial_years" fy
  WHERE fy."tenant_id" = NEW."tenant_id"
    AND fy."company_id" = NEW."company_id"
    AND fy."id" = NEW."financial_year_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced financial year does not exist within this legal company' USING ERRCODE = '23503';
  END IF;

  IF NEW."start_date" < v_fy."start_date" OR NEW."end_date" > v_fy."end_date" THEN
    RAISE EXCEPTION 'Accounting period (% .. %) falls outside parent financial year boundaries (% .. %)',
      NEW."start_date", NEW."end_date", v_fy."start_date", v_fy."end_date" USING ERRCODE = '23514';
  END IF;

  IF NEW."period_type" = 'ordinary' THEN
    IF EXISTS (
      SELECT 1 FROM "accounting"."accounting_periods" ap
      WHERE ap."tenant_id" = NEW."tenant_id"
        AND ap."company_id" = NEW."company_id"
        AND ap."financial_year_id" = NEW."financial_year_id"
        AND ap."period_type" = 'ordinary'
        AND ap."id" <> NEW."id"
        AND daterange(ap."start_date", ap."end_date", '[]') && daterange(NEW."start_date", NEW."end_date", '[]')
    ) THEN
      RAISE EXCEPTION 'Ordinary accounting period (% .. %) overlaps an existing ordinary period in this financial year',
        NEW."start_date", NEW."end_date" USING ERRCODE = '23P01';
    END IF;
  ELSE
    -- Adjustment periods MUST be pinned strictly to the financial year end date (never arbitrary multi-day overlap)
    IF NEW."start_date" <> v_fy."end_date" OR NEW."end_date" <> v_fy."end_date" THEN
      RAISE EXCEPTION 'Adjustment period dates must match financial year end_date (%)', v_fy."end_date"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_accounting_period"() FROM PUBLIC;

CREATE TRIGGER "trg_accounting_periods_validate"
  BEFORE INSERT OR UPDATE ON "accounting"."accounting_periods"
  FOR EACH ROW
  EXECUTE FUNCTION "accounting"."validate_accounting_period"();

-- 3.3 Chart of Accounts: Concurrency-Safe Hierarchy, Cycle Prevention, Depth, Classification & Usage Protection
CREATE OR REPLACE FUNCTION "accounting"."validate_account_hierarchy"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_parent RECORD;
  v_has_cycle BOOLEAN := false;
  v_parent_depth SMALLINT := 0;
  v_subtree_max_rel_depth INT := 0;
BEGIN
  -- Serialize ALL hierarchy writes within the company so concurrent reparenting can NEVER form cycles!
  PERFORM pg_advisory_xact_lock(
    hashtext('accounting_coa:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text)
  );

  -- Protect immutable structural fields once posted financial activity exists (Phase 05+)
  IF TG_OP = 'UPDATE' AND OLD."has_posted_activity" = true THEN
    IF NEW."classification" <> OLD."classification"
       OR NEW."normal_balance" <> OLD."normal_balance"
       OR NEW."is_posting_account" <> OLD."is_posting_account"
       OR NEW."code" <> OLD."code" THEN
      RAISE EXCEPTION 'Cannot change code, classification, normal_balance, or posting eligibility of an account with posted activity'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Prevent converting a group account with existing children into a posting account
  IF TG_OP = 'UPDATE' AND OLD."is_posting_account" = false AND NEW."is_posting_account" = true THEN
    IF EXISTS (
      SELECT 1 FROM "accounting"."accounts" child
      WHERE child."tenant_id" = NEW."tenant_id"
        AND child."company_id" = NEW."company_id"
        AND child."parent_account_id" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'Cannot convert a group account with child accounts into a posting account'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Prevent deactivating/archiving an account still referenced by active control or posting mappings
  IF TG_OP = 'UPDATE' AND NEW."status" IN ('inactive', 'archived') AND OLD."status" <> NEW."status" THEN
    IF EXISTS (
      SELECT 1 FROM "accounting"."control_account_mappings" cam
      WHERE cam."tenant_id" = NEW."tenant_id"
        AND cam."company_id" = NEW."company_id"
        AND cam."account_id" = NEW."id"
        AND cam."status" = 'active'
    ) THEN
      RAISE EXCEPTION 'Cannot deactivate account referenced by an active control-account mapping'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM "accounting"."posting_account_mappings" pam
      WHERE pam."tenant_id" = NEW."tenant_id"
        AND pam."company_id" = NEW."company_id"
        AND pam."account_id" = NEW."id"
        AND pam."status" = 'active'
    ) THEN
      RAISE EXCEPTION 'Cannot deactivate account referenced by an active posting-account mapping'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM "accounting"."accounts" child
      WHERE child."tenant_id" = NEW."tenant_id"
        AND child."company_id" = NEW."company_id"
        AND child."parent_account_id" = NEW."id"
        AND child."status" IN ('draft', 'active')
    ) THEN
      RAISE EXCEPTION 'Cannot deactivate group account while active child accounts exist'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Validate parent account hierarchy, classification alignment, cycle prevention, and max depth = 8
  IF NEW."parent_account_id" IS NULL THEN
    NEW."hierarchy_depth" := 1;
  ELSE
    SELECT a."id", a."classification", a."is_posting_account", a."hierarchy_depth"
      INTO v_parent
    FROM "accounting"."accounts" a
    WHERE a."tenant_id" = NEW."tenant_id"
      AND a."company_id" = NEW."company_id"
      AND a."id" = NEW."parent_account_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent account does not exist in the same tenant and legal company'
        USING ERRCODE = '23503';
    END IF;

    IF v_parent."is_posting_account" = true THEN
      RAISE EXCEPTION 'Parent account must be a group account (is_posting_account = false)'
        USING ERRCODE = '23514';
    END IF;

    IF v_parent."classification" <> NEW."classification" THEN
      RAISE EXCEPTION 'Child account classification (%) must match parent account classification (%)',
        NEW."classification", v_parent."classification" USING ERRCODE = '23514';
    END IF;

    -- Walk ancestor chain using recursive CTE to detect cycles and exact depth
    WITH RECURSIVE ancestors AS (
      SELECT a."id", a."parent_account_id", 1 AS hop
      FROM "accounting"."accounts" a
      WHERE a."tenant_id" = NEW."tenant_id"
        AND a."company_id" = NEW."company_id"
        AND a."id" = NEW."parent_account_id"
      UNION ALL
      SELECT p."id", p."parent_account_id", anc.hop + 1
      FROM "accounting"."accounts" p
      JOIN ancestors anc ON p."id" = anc."parent_account_id"
      WHERE p."tenant_id" = NEW."tenant_id"
        AND p."company_id" = NEW."company_id"
        AND anc.hop < 16
    )
    SELECT
      EXISTS (SELECT 1 FROM ancestors WHERE "id" = NEW."id"),
      COALESCE(MAX(hop), 0)::smallint
    INTO v_has_cycle, v_parent_depth
    FROM ancestors;

    IF v_has_cycle THEN
      RAISE EXCEPTION 'COA_CYCLE_DETECTED: circular parent-child hierarchy is strictly prohibited'
        USING ERRCODE = '23514';
    END IF;

    IF (v_parent_depth + 1) > 8 THEN
      RAISE EXCEPTION 'Chart of accounts hierarchy depth cannot exceed 8 levels'
        USING ERRCODE = '23514';
    END IF;

    NEW."hierarchy_depth" := v_parent_depth + 1;
  END IF;

  -- On reparenting an existing node, also verify its existing descendants will not exceed max depth 8
  IF TG_OP = 'UPDATE' AND (NEW."parent_account_id" IS DISTINCT FROM OLD."parent_account_id") THEN
    WITH RECURSIVE descendants AS (
      SELECT a."id", 1 AS rel_depth
      FROM "accounting"."accounts" a
      WHERE a."tenant_id" = NEW."tenant_id"
        AND a."company_id" = NEW."company_id"
        AND a."parent_account_id" = NEW."id"
      UNION ALL
      SELECT c."id", d.rel_depth + 1
      FROM "accounting"."accounts" c
      JOIN descendants d ON c."parent_account_id" = d."id"
      WHERE c."tenant_id" = NEW."tenant_id"
        AND c."company_id" = NEW."company_id"
        AND d.rel_depth < 16
    )
    SELECT COALESCE(MAX(rel_depth), 0) INTO v_subtree_max_rel_depth FROM descendants;

    IF (NEW."hierarchy_depth" + v_subtree_max_rel_depth) > 8 THEN
      RAISE EXCEPTION 'Reparenting would push descendant accounts beyond maximum depth of 8 levels'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_account_hierarchy"() FROM PUBLIC;

CREATE TRIGGER "trg_accounts_validate_hierarchy"
  BEFORE INSERT OR UPDATE ON "accounting"."accounts"
  FOR EACH ROW
  EXECUTE FUNCTION "accounting"."validate_account_hierarchy"();

-- 3.4 Control Account Mapping Classification, Status & Posting Eligibility Validation
CREATE OR REPLACE FUNCTION "accounting"."validate_control_account_mapping"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_acc RECORD;
  v_expected_class "accounting"."account_classification";
BEGIN
  SELECT a."status", a."is_posting_account", a."classification"
    INTO v_acc
  FROM "accounting"."accounts" a
  WHERE a."tenant_id" = NEW."tenant_id"
    AND a."company_id" = NEW."company_id"
    AND a."id" = NEW."account_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Control account must belong to the same tenant and legal company' USING ERRCODE = '23503';
  END IF;

  IF NEW."status" = 'active' THEN
    IF v_acc."status" <> 'active' THEN
      RAISE EXCEPTION 'Active control-account mapping requires an active account (got %)', v_acc."status"
        USING ERRCODE = '23514';
    END IF;

    IF v_acc."is_posting_account" = false THEN
      RAISE EXCEPTION 'Control-account mapping target must be an eligible posting account, never a group account'
        USING ERRCODE = '23514';
    END IF;

    -- Enforce fundamental accounting classification match per control purpose
    v_expected_class := CASE NEW."purpose"
      WHEN 'trade_receivables'          THEN 'asset'::"accounting"."account_classification"
      WHEN 'b2b_agent_receivables'      THEN 'asset'::"accounting"."account_classification"
      WHEN 'airline_deposits'           THEN 'asset'::"accounting"."account_classification"
      WHEN 'airline_refunds_receivable' THEN 'asset'::"accounting"."account_classification"
      WHEN 'payment_gateway_clearing'   THEN 'asset'::"accounting"."account_classification"
      WHEN 'bank_clearing'              THEN 'asset'::"accounting"."account_classification"
      WHEN 'trade_payables'             THEN 'liability'::"accounting"."account_classification"
      WHEN 'agent_wallet_liabilities'   THEN 'liability'::"accounting"."account_classification"
      WHEN 'customer_advances'          THEN 'liability'::"accounting"."account_classification"
      WHEN 'iata_bsp_payable'           THEN 'liability'::"accounting"."account_classification"
      WHEN 'direct_airline_payable'     THEN 'liability'::"accounting"."account_classification"
      WHEN 'customer_refunds_payable'   THEN 'liability'::"accounting"."account_classification"
      WHEN 'payroll_payable'            THEN 'liability'::"accounting"."account_classification"
      WHEN 'statutory_liabilities'      THEN 'liability'::"accounting"."account_classification"
      WHEN 'tax_payable'                THEN 'liability'::"accounting"."account_classification"
      WHEN 'fx_gains'                   THEN 'income'::"accounting"."account_classification"
      WHEN 'fx_losses'                  THEN 'expense'::"accounting"."account_classification"
      WHEN 'retained_earnings'          THEN 'equity'::"accounting"."account_classification"
      ELSE NULL -- suspense & opening_balance_clearing permit asset/liability/equity per company policy
    END;

    IF v_expected_class IS NOT NULL AND v_acc."classification" <> v_expected_class THEN
      RAISE EXCEPTION 'Control account purpose "%" requires classification "%", got "%"',
        NEW."purpose", v_expected_class, v_acc."classification" USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_control_account_mapping"() FROM PUBLIC;

CREATE TRIGGER "trg_control_account_mappings_validate"
  BEFORE INSERT OR UPDATE ON "accounting"."control_account_mappings"
  FOR EACH ROW
  EXECUTE FUNCTION "accounting"."validate_control_account_mapping"();

-- 3.5 Posting Account Mapping Eligibility Validation
CREATE OR REPLACE FUNCTION "accounting"."validate_posting_account_mapping"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_acc RECORD;
BEGIN
  SELECT a."status", a."is_posting_account"
    INTO v_acc
  FROM "accounting"."accounts" a
  WHERE a."tenant_id" = NEW."tenant_id"
    AND a."company_id" = NEW."company_id"
    AND a."id" = NEW."account_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Posting account mapping target must belong to the same tenant and legal company' USING ERRCODE = '23503';
  END IF;

  IF NEW."status" = 'active' THEN
    IF v_acc."status" <> 'active' THEN
      RAISE EXCEPTION 'Active posting-account mapping requires an active account' USING ERRCODE = '23514';
    END IF;
    IF v_acc."is_posting_account" = false THEN
      RAISE EXCEPTION 'Posting-account mapping target must be an eligible posting account' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_posting_account_mapping"() FROM PUBLIC;

CREATE TRIGGER "trg_posting_account_mappings_validate"
  BEFORE INSERT OR UPDATE ON "accounting"."posting_account_mappings"
  FOR EACH ROW
  EXECUTE FUNCTION "accounting"."validate_posting_account_mapping"();

-- 3.6 Append-Only Immutability Trigger on audit.financial_configuration_events
CREATE OR REPLACE FUNCTION "audit"."prevent_financial_config_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'audit.financial_configuration_events is append-only; % operations are strictly prohibited', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION "audit"."prevent_financial_config_event_mutation"() FROM PUBLIC;

CREATE TRIGGER "trg_financial_config_events_append_only"
  BEFORE UPDATE OR DELETE ON "audit"."financial_configuration_events"
  FOR EACH ROW
  EXECUTE FUNCTION "audit"."prevent_financial_config_event_mutation"();

-- =============================================================================
-- 4. ENABLE + FORCE ROW LEVEL SECURITY on All 13 Company-Scoped Phase 04 Tables
--    (3 intentional global reference tables omit tenant RLS with SELECT-only grants:
--     config.currencies, accounting.account_templates, accounting.account_template_items)
-- =============================================================================

ALTER TABLE "config"."company_financial_profiles"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."company_financial_profiles"        FORCE  ROW LEVEL SECURITY;
ALTER TABLE "config"."accounting_policy_versions"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."accounting_policy_versions"        FORCE  ROW LEVEL SECURITY;
ALTER TABLE "config"."company_currencies"                ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."company_currencies"                FORCE  ROW LEVEL SECURITY;
ALTER TABLE "config"."exchange_rates"                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."exchange_rates"                    FORCE  ROW LEVEL SECURITY;
ALTER TABLE "config"."document_numbering_policies"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."document_numbering_policies"       FORCE  ROW LEVEL SECURITY;
ALTER TABLE "config"."financial_dimensions"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "config"."financial_dimensions"              FORCE  ROW LEVEL SECURITY;

ALTER TABLE "accounting"."financial_years"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."financial_years"               FORCE  ROW LEVEL SECURITY;
ALTER TABLE "accounting"."accounting_periods"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."accounting_periods"            FORCE  ROW LEVEL SECURITY;
ALTER TABLE "accounting"."accounts"                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."accounts"                      FORCE  ROW LEVEL SECURITY;
ALTER TABLE "accounting"."account_template_applications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."account_template_applications" FORCE  ROW LEVEL SECURITY;
ALTER TABLE "accounting"."control_account_mappings"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."control_account_mappings"      FORCE  ROW LEVEL SECURITY;
ALTER TABLE "accounting"."posting_account_mappings"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting"."posting_account_mappings"      FORCE  ROW LEVEL SECURITY;

ALTER TABLE "audit"."financial_configuration_events"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit"."financial_configuration_events"     FORCE  ROW LEVEL SECURITY;

-- =============================================================================
-- 5. Fail-Closed Company-Scoped RLS Policies (`TO erp_app_runtime`)
--    SELECT requires matching tenant + company scope; INSERT/UPDATE strictly require
--    `current_scope_level() IN ('tenant', 'company')` so branch-scoped callers can
--    NEVER mutate company-wide financial configuration even at the database layer!
-- =============================================================================

DO $$
DECLARE
  v_rec RECORD;
BEGIN
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('config',     'company_financial_profiles'),
      ('config',     'accounting_policy_versions'),
      ('config',     'company_currencies'),
      ('config',     'exchange_rates'),
      ('config',     'document_numbering_policies'),
      ('config',     'financial_dimensions'),
      ('accounting', 'financial_years'),
      ('accounting', 'accounting_periods'),
      ('accounting', 'accounts'),
      ('accounting', 'control_account_mappings'),
      ('accounting', 'posting_account_mappings')
    ) AS t(sch, tbl)
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS PERMISSIVE FOR SELECT TO erp_app_runtime
       USING ("tenant_id" = "platform"."current_tenant_id"() AND "platform"."matches_company_scope"("company_id"))',
      'rls_' || v_rec.tbl || '_select', v_rec.sch, v_rec.tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS PERMISSIVE FOR INSERT TO erp_app_runtime
       WITH CHECK (
         "tenant_id" = "platform"."current_tenant_id"()
         AND "platform"."matches_company_scope"("company_id")
         AND "platform"."current_scope_level"() IN (''tenant'', ''company'')
       )',
      'rls_' || v_rec.tbl || '_insert', v_rec.sch, v_rec.tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS PERMISSIVE FOR UPDATE TO erp_app_runtime
       USING (
         "tenant_id" = "platform"."current_tenant_id"()
         AND "platform"."matches_company_scope"("company_id")
         AND "platform"."current_scope_level"() IN (''tenant'', ''company'')
       )
       WITH CHECK (
         "tenant_id" = "platform"."current_tenant_id"()
         AND "platform"."matches_company_scope"("company_id")
         AND "platform"."current_scope_level"() IN (''tenant'', ''company'')
       )',
      'rls_' || v_rec.tbl || '_update', v_rec.sch, v_rec.tbl
    );
  END LOOP;
END
$$;

-- Append-only policies for account_template_applications and audit.financial_configuration_events
CREATE POLICY "rls_account_template_applications_select"
  ON "accounting"."account_template_applications"
  AS PERMISSIVE FOR SELECT TO erp_app_runtime
  USING ("tenant_id" = "platform"."current_tenant_id"() AND "platform"."matches_company_scope"("company_id"));

CREATE POLICY "rls_account_template_applications_insert"
  ON "accounting"."account_template_applications"
  AS PERMISSIVE FOR INSERT TO erp_app_runtime
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_company_scope"("company_id")
    AND "platform"."current_scope_level"() IN ('tenant', 'company')
  );

CREATE POLICY "rls_financial_configuration_events_select"
  ON "audit"."financial_configuration_events"
  AS PERMISSIVE FOR SELECT TO erp_app_runtime
  USING ("tenant_id" = "platform"."current_tenant_id"() AND "platform"."matches_company_scope"("company_id"));

CREATE POLICY "rls_financial_configuration_events_insert"
  ON "audit"."financial_configuration_events"
  AS PERMISSIVE FOR INSERT TO erp_app_runtime
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_company_scope"("company_id")
    AND "platform"."current_scope_level"() IN ('tenant', 'company')
  );

-- =============================================================================
-- 6. Least-Privilege Runtime Grants (`erp_app_runtime`) & PUBLIC/Data API Lockdown
-- =============================================================================

GRANT USAGE ON SCHEMA "config" TO erp_app_runtime;
GRANT USAGE ON SCHEMA "accounting" TO erp_app_runtime;

-- Global Reference Catalogs: SELECT ONLY (never mutable at runtime!)
GRANT SELECT ON TABLE "config"."currencies" TO erp_app_runtime;
GRANT SELECT ON TABLE "accounting"."account_templates" TO erp_app_runtime;
GRANT SELECT ON TABLE "accounting"."account_template_items" TO erp_app_runtime;

-- Append-Only Tables: SELECT + INSERT ONLY (ZERO UPDATE/DELETE!)
GRANT SELECT, INSERT ON TABLE "accounting"."account_template_applications" TO erp_app_runtime;
GRANT SELECT, INSERT ON TABLE "audit"."financial_configuration_events" TO erp_app_runtime;

-- Company Financial Configuration Tables: SELECT + INSERT + UPDATE ONLY (ZERO DELETE!)
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."company_financial_profiles" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."accounting_policy_versions" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."company_currencies" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."exchange_rates" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."document_numbering_policies" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "config"."financial_dimensions" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "accounting"."financial_years" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "accounting"."accounting_periods" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "accounting"."accounts" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "accounting"."control_account_mappings" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "accounting"."posting_account_mappings" TO erp_app_runtime;

-- Explicitly revoke PUBLIC and Supabase Data API roles (anon/authenticated) on all new tables & schemas
REVOKE ALL ON TABLE "config"."currencies" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."company_financial_profiles" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."accounting_policy_versions" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."company_currencies" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."exchange_rates" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."document_numbering_policies" FROM PUBLIC;
REVOKE ALL ON TABLE "config"."financial_dimensions" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."financial_years" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."accounting_periods" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."accounts" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."account_templates" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."account_template_items" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."account_template_applications" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."control_account_mappings" FROM PUBLIC;
REVOKE ALL ON TABLE "accounting"."posting_account_mappings" FROM PUBLIC;
REVOKE ALL ON TABLE "audit"."financial_configuration_events" FROM PUBLIC;

DO $$
DECLARE
  v_schema text;
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      FOREACH v_schema IN ARRAY ARRAY['config', 'accounting', 'audit'] LOOP
        EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', v_schema, v_role);
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', v_schema, v_role);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', v_schema, v_role);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
