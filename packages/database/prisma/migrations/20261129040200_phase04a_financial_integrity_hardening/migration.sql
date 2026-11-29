-- =============================================================================
-- Migration 08: Phase 04A Financial Integrity, Concurrency & Audit Hardening
-- =============================================================================
-- Strictly forward-only remediation migration (preserves Migrations 01-07 intact).
-- Zero PostgreSQL extensions required (100% compatible with hosted Supabase PG 17.12).
-- Zero privilege expansion for `erp_app_runtime` or `erp_migrator`.
--
-- Remediates confirmed Phase 04A Audit Findings:
--   DB-01 [HIGH]: Eliminates PostgreSQL READ COMMITTED write-skew between account
--                 deactivation and control/posting mapping creation by sharing the
--                 64-bit `accounting_coa` advisory lock + FOR KEY SHARE on accounts.
--   DB-02 [HIGH]: Enforces approval metadata completeness (no NULL approver/timestamp
--                 on approved/superseded policy versions or FX rates), single active
--                 approved policy version, non-overlapping effective dates across
--                 approved/superseded policy versions, and protects platform.companies
--                 base_currency / posting-locked timezone from silent invalidation.
--   DB-03 [HIGH]: Automatically cascades `hierarchy_depth` updates to all descendants
--                 whenever a COA subtree is reparented.
--   DB-04 [MED]:  Persists draft `policy_payload` on company_financial_profiles, adds
--                 `request_hash` on account_template_applications for idempotency
--                 payload-mismatch rejection, and adds statement-level BEFORE TRUNCATE
--                 defense-in-depth triggers on audit.financial_configuration_events
--                 and audit.security_events.
--   DB-05 [HIGH]: Unifies financial year & accounting period advisory lock key
--                 (`accounting_calendar`) + parent FY FOR KEY SHARE row lock to
--                 eliminate concurrent FY-shrink vs period-insert write-skew.
--   DB-06 [MED]:  Upgrades all Phase 04 advisory locks from 32-bit `hashtext()` to
--                 64-bit `hashtextextended(..., 0)` for multi-tenant SaaS scale.
-- =============================================================================

-- 1. Schema Column Additions (Prisma-synced, zero drift)
ALTER TABLE "config"."company_financial_profiles"
  ADD COLUMN "policy_payload" JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "accounting"."account_template_applications"
  ADD COLUMN "request_hash" VARCHAR(64);

-- 2. Approval Metadata Completeness CHECK Constraints (DB-02a)
ALTER TABLE "config"."accounting_policy_versions"
  ADD CONSTRAINT "ck_policy_approved_metadata"
  CHECK (
    "status" NOT IN ('approved', 'superseded')
    OR ("approved_by_user_id" IS NOT NULL AND "approved_at" IS NOT NULL)
  );

ALTER TABLE "config"."exchange_rates"
  ADD CONSTRAINT "ck_exchange_rates_approved_metadata"
  CHECK (
    "status" NOT IN ('approved', 'superseded')
    OR ("approved_by_user_id" IS NOT NULL AND "approved_at" IS NOT NULL)
  );

-- 3. Accounting Policy Version: 64-Bit Lock, Immutability, Single Approved & Non-Overlapping Dates (DB-02b)
CREATE OR REPLACE FUNCTION "config"."protect_approved_policy_version"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('config_policy:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  IF TG_OP = 'UPDATE' THEN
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
         OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
         OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at" THEN
        RAISE EXCEPTION 'Approved accounting policy version (%) is immutable; create a new superseding version instead',
          OLD."policy_version" USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- Enforce at most ONE active `approved` policy version per legal company
  IF NEW."status" = 'approved' THEN
    IF EXISTS (
      SELECT 1 FROM "config"."accounting_policy_versions" pv
      WHERE pv."tenant_id" = NEW."tenant_id"
        AND pv."company_id" = NEW."company_id"
        AND pv."status" = 'approved'
        AND pv."id" <> NEW."id"
    ) THEN
      RAISE EXCEPTION 'Only one active approved accounting policy version is permitted per legal company'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Prevent overlapping effective date ranges across approved/superseded policy versions
  IF NEW."status" IN ('approved', 'superseded') THEN
    IF EXISTS (
      SELECT 1 FROM "config"."accounting_policy_versions" pv
      WHERE pv."tenant_id" = NEW."tenant_id"
        AND pv."company_id" = NEW."company_id"
        AND pv."status" IN ('approved', 'superseded')
        AND pv."id" <> NEW."id"
        AND daterange(pv."effective_from", COALESCE(pv."effective_to", 'infinity'::date), '[]')
            && daterange(NEW."effective_from", COALESCE(NEW."effective_to", 'infinity'::date), '[]')
    ) THEN
      RAISE EXCEPTION 'POLICY_EFFECTIVE_DATE_OVERLAP: approved or superseded policy version dates (% .. %) overlap an existing policy version',
        NEW."effective_from", COALESCE(NEW."effective_to"::text, 'infinity')
        USING ERRCODE = '23P01';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "trg_accounting_policy_versions_immutable" ON "config"."accounting_policy_versions";

CREATE TRIGGER "trg_accounting_policy_versions_immutable"
  BEFORE INSERT OR UPDATE ON "config"."accounting_policy_versions"
  FOR EACH ROW
  EXECUTE FUNCTION "config"."protect_approved_policy_version"();

REVOKE ALL ON FUNCTION "config"."protect_approved_policy_version"() FROM PUBLIC;

-- 4. Protect platform.companies Base Currency & Posting-Locked Timezone Anchors (DB-02c)
CREATE OR REPLACE FUNCTION "platform"."protect_company_financial_anchors"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, platform, config
AS $$
BEGIN
  IF btrim(NEW."base_currency") <> btrim(OLD."base_currency") THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('config_company_currency:' || NEW."tenant_id"::text || ':' || NEW."id"::text, 0)
    );

    IF EXISTS (
      SELECT 1 FROM "config"."company_currencies" cc
      WHERE cc."tenant_id" = NEW."tenant_id" AND cc."company_id" = NEW."id"
    ) OR EXISTS (
      SELECT 1 FROM "config"."accounting_policy_versions" pv
      WHERE pv."tenant_id" = NEW."tenant_id" AND pv."company_id" = NEW."id"
    ) OR EXISTS (
      SELECT 1 FROM "config"."company_financial_profiles" fp
      WHERE fp."tenant_id" = NEW."tenant_id"
        AND fp."company_id" = NEW."id"
        AND (fp."configuration_status" IN ('pending_approval', 'approved') OR fp."first_posting_locked_at" IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'COMPANY_BASE_CURRENCY_IMMUTABLE: base_currency cannot be mutated after company currency or financial policy configuration exists'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW."timezone" <> OLD."timezone" THEN
    IF EXISTS (
      SELECT 1 FROM "config"."company_financial_profiles" fp
      WHERE fp."tenant_id" = NEW."tenant_id"
        AND fp."company_id" = NEW."id"
        AND (fp."configuration_status" = 'approved' OR fp."first_posting_locked_at" IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'COMPANY_TIMEZONE_LOCKED: timezone cannot be changed while an approved or posting-locked financial profile is active'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "platform"."protect_company_financial_anchors"() FROM PUBLIC;

CREATE TRIGGER "trg_companies_protect_financial_anchors"
  BEFORE UPDATE ON "platform"."companies"
  FOR EACH ROW
  EXECUTE FUNCTION "platform"."protect_company_financial_anchors"();

-- 5. Upgrade Config Triggers to 64-Bit Advisory Locks (DB-06)
CREATE OR REPLACE FUNCTION "config"."validate_company_currency"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config, platform
AS $$
DECLARE
  v_company_base CHAR(3);
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('config_company_currency:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  SELECT c."base_currency"
    INTO v_company_base
  FROM "platform"."companies" c
  WHERE c."tenant_id" = NEW."tenant_id"
    AND c."id" = NEW."company_id"
  FOR KEY SHARE;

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

CREATE OR REPLACE FUNCTION "config"."validate_and_protect_exchange_rate"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'config_fx:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text || ':' ||
      btrim(NEW."source_currency_code") || ':' || btrim(NEW."target_currency_code") || ':' ||
      NEW."effective_date"::text || ':' || NEW."rate_type"::text,
      0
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
         OR NEW."quotation_convention" <> OLD."quotation_convention"
         OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
         OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at" THEN
        RAISE EXCEPTION 'Approved or immutable historical exchange rate cannot be altered; supersede with a new record instead'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  IF NEW."status" = 'approved' THEN
    NEW."is_immutable" := true;
  END IF;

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

CREATE OR REPLACE FUNCTION "config"."validate_document_numbering_policy"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, config
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('config_doc_num:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text || ':' || NEW."document_type"::text, 0)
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

-- 6. Unified 64-Bit Fiscal Calendar Lock + Parent FY Row Lock (DB-05 & DB-06)
--    Eliminates concurrent FY-boundary-shrink vs period-insert write-skew!
CREATE OR REPLACE FUNCTION "accounting"."validate_financial_year_no_overlap"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounting_calendar:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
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

CREATE OR REPLACE FUNCTION "accounting"."validate_accounting_period"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_fy RECORD;
BEGIN
  -- Shared 64-bit per-company calendar lock serializes period mutations with FY boundary edits
  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounting_calendar:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  SELECT fy."start_date", fy."end_date", fy."status"
    INTO v_fy
  FROM "accounting"."financial_years" fy
  WHERE fy."tenant_id" = NEW."tenant_id"
    AND fy."company_id" = NEW."company_id"
    AND fy."id" = NEW."financial_year_id"
  FOR KEY SHARE;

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
    IF NEW."start_date" <> v_fy."end_date" OR NEW."end_date" <> v_fy."end_date" THEN
      RAISE EXCEPTION 'Adjustment period dates must match financial year end_date (%)', v_fy."end_date"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."validate_accounting_period"() FROM PUBLIC;

-- 7. Chart of Accounts: 64-Bit Lock + Automatic Descendant Depth Cascade (DB-01, DB-03, DB-06)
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
  -- 64-bit shared COA lock serializes hierarchy writes, deactivations, and control/posting mapping writes
  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounting_coa:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  IF TG_OP = 'UPDATE' AND OLD."has_posted_activity" = true THEN
    IF NEW."classification" <> OLD."classification"
       OR NEW."normal_balance" <> OLD."normal_balance"
       OR NEW."is_posting_account" <> OLD."is_posting_account"
       OR NEW."code" <> OLD."code" THEN
      RAISE EXCEPTION 'Cannot change code, classification, normal_balance, or posting eligibility of an account with posted activity'
        USING ERRCODE = '42501';
    END IF;
  END IF;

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

-- DB-03: Automatically cascade `hierarchy_depth` to all descendants on subtree reparenting
CREATE OR REPLACE FUNCTION "accounting"."sync_descendant_account_depths"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
BEGIN
  UPDATE "accounting"."accounts"
     SET "hierarchy_depth" = NEW."hierarchy_depth" + 1
   WHERE "tenant_id" = NEW."tenant_id"
     AND "company_id" = NEW."company_id"
     AND "parent_account_id" = NEW."id"
     AND "hierarchy_depth" <> (NEW."hierarchy_depth" + 1);

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "accounting"."sync_descendant_account_depths"() FROM PUBLIC;

CREATE TRIGGER "trg_accounts_sync_descendant_depths"
  AFTER UPDATE ON "accounting"."accounts"
  FOR EACH ROW
  WHEN (NEW."hierarchy_depth" IS DISTINCT FROM OLD."hierarchy_depth")
  EXECUTE FUNCTION "accounting"."sync_descendant_account_depths"();

-- 8. Write-Skew-Free Control Account & Posting Mapping Validation Triggers (DB-01)
--    Acquires the EXACT SAME 64-bit `accounting_coa` lock + FOR KEY SHARE on target account!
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
  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounting_coa:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  SELECT a."status", a."is_posting_account", a."classification"
    INTO v_acc
  FROM "accounting"."accounts" a
  WHERE a."tenant_id" = NEW."tenant_id"
    AND a."company_id" = NEW."company_id"
    AND a."id" = NEW."account_id"
  FOR KEY SHARE;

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
      ELSE NULL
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

CREATE OR REPLACE FUNCTION "accounting"."validate_posting_account_mapping"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, accounting
AS $$
DECLARE
  v_acc RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounting_coa:' || NEW."tenant_id"::text || ':' || NEW."company_id"::text, 0)
  );

  SELECT a."status", a."is_posting_account"
    INTO v_acc
  FROM "accounting"."accounts" a
  WHERE a."tenant_id" = NEW."tenant_id"
    AND a."company_id" = NEW."company_id"
    AND a."id" = NEW."account_id"
  FOR KEY SHARE;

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

-- 9. Statement-Level BEFORE TRUNCATE Defense-in-Depth on Audit Tables (DB-04)
CREATE TRIGGER "trg_financial_config_events_no_truncate"
  BEFORE TRUNCATE ON "audit"."financial_configuration_events"
  FOR EACH STATEMENT
  EXECUTE FUNCTION "audit"."prevent_financial_config_event_mutation"();

CREATE OR REPLACE FUNCTION "audit"."prevent_security_event_truncate"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'audit.security_events is append-only; TRUNCATE operations are strictly prohibited'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION "audit"."prevent_security_event_truncate"() FROM PUBLIC;

CREATE TRIGGER "trg_security_events_no_truncate"
  BEFORE TRUNCATE ON "audit"."security_events"
  FOR EACH STATEMENT
  EXECUTE FUNCTION "audit"."prevent_security_event_truncate"();

-- 10. Revoke New/Updated Trigger Function Execution from Supabase Data API Roles (Zero Privilege Expansion)
DO $$
DECLARE
  v_schema text;
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      FOREACH v_schema IN ARRAY ARRAY['platform', 'config', 'accounting', 'audit'] LOOP
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', v_schema, v_role);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
