-- =============================================================================
-- Migration 02: Fail-Closed RLS Context Helpers, Policies & Scoped Runtime Grants
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Security Guarantees (Phase 02 Sections 12, 13, 14):
--   1. All context helper functions are SECURITY INVOKER + STABLE with explicit
--      locked search_path = pg_catalog (no SECURITY DEFINER privilege escalation).
--   2. Missing, empty, or malformed UUID values in transaction settings ALWAYS
--      fail closed (zero rows returned, writes denied).
--   3. Malformed `app.current_company_id` explicitly fails closed via
--      `platform.matches_optional_company_scope(uuid)` — it NEVER widens scope.
--   4. ENABLE ROW LEVEL SECURITY + FORCE ROW LEVEL SECURITY applied on all
--      initial platform tables (`tenants`, `companies`, `branches`).
--   5. Least-privilege runtime grants applied strictly to `erp_app_runtime`;
--      PUBLIC receives zero privileges on ERP schemas, tables, or functions.
--   6. Supabase Data API roles (`anon`, `authenticated`) receive zero privileges
--      on any ERP schema (and Supabase-managed schemas are never modified).
-- =============================================================================

-- 1. Verify required restricted runtime role was provisioned by environment bootstrap
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app_runtime') THEN
    RAISE EXCEPTION
      'Required runtime role "erp_app_runtime" does not exist. Run environment bootstrap (init-roles.sql or Supabase provisioning runbook) before applying migrations.';
  END IF;
END
$$;

-- 2. Fail-closed SECURITY INVOKER transaction-context helper functions
CREATE OR REPLACE FUNCTION "platform"."current_tenant_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_tenant_id', true);
BEGIN
  IF v_raw IS NULL OR btrim(v_raw) = '' THEN
    RETURN NULL;
  END IF;
  RETURN v_raw::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "platform"."current_company_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_company_id', true);
BEGIN
  IF v_raw IS NULL OR btrim(v_raw) = '' THEN
    RETURN NULL;
  END IF;
  RETURN v_raw::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "platform"."current_actor_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_actor_id', true);
BEGIN
  IF v_raw IS NULL OR btrim(v_raw) = '' THEN
    RETURN NULL;
  END IF;
  RETURN v_raw::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

-- Evaluates optional company scope cleanly while FAILING CLOSED on malformed UUIDs:
--   * NULL or blank `app.current_company_id` -> TRUE (tenant-level scope allowed)
--   * Valid UUID                             -> p_company_id = v_raw::uuid
--   * Malformed non-UUID text                -> FALSE (fail-closed; never widens scope)
CREATE OR REPLACE FUNCTION "platform"."matches_optional_company_scope"(p_company_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_company_id', true);
BEGIN
  IF v_raw IS NULL OR btrim(v_raw) = '' THEN
    RETURN TRUE;
  END IF;
  RETURN p_company_id = v_raw::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN FALSE;
END;
$$;

-- 3. Revoke implicit PUBLIC execution on all security helper functions
REVOKE ALL ON FUNCTION "platform"."current_tenant_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."current_company_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."current_actor_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."matches_optional_company_scope"(UUID) FROM PUBLIC;

-- 4. Enable AND force Row Level Security on all initial platform tables
ALTER TABLE "platform"."tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."tenants" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."companies" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."branches" FORCE ROW LEVEL SECURITY;

-- 5. Create fail-closed USING + WITH CHECK RLS policies strictly for `erp_app_runtime`
CREATE POLICY "rls_tenants_tenant_isolation"
  ON "platform"."tenants"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING ("id" = "platform"."current_tenant_id"())
  WITH CHECK ("id" = "platform"."current_tenant_id"());

CREATE POLICY "rls_companies_tenant_company_isolation"
  ON "platform"."companies"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_company_scope"("id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_company_scope"("id")
  );

CREATE POLICY "rls_branches_tenant_company_isolation"
  ON "platform"."branches"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_company_scope"("company_id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_company_scope"("company_id")
  );

-- 6. Apply minimal explicit runtime grants to `erp_app_runtime` (zero DDL, zero _prisma_migrations access)
GRANT USAGE ON SCHEMA "platform" TO erp_app_runtime;

GRANT EXECUTE ON FUNCTION "platform"."current_tenant_id"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."current_company_id"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."current_actor_id"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."matches_optional_company_scope"(UUID) TO erp_app_runtime;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "platform"."tenants" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "platform"."companies" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "platform"."branches" TO erp_app_runtime;

-- 7. Explicitly revoke any residual privileges from PUBLIC on initial tables
REVOKE ALL ON TABLE "platform"."tenants" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."companies" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."branches" FROM PUBLIC;

-- 8. Guard against accidental exposure to Supabase Data API roles if present on hosted PostgreSQL
DO $$
DECLARE
  v_schema text;
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      FOREACH v_schema IN ARRAY ARRAY[
        'platform', 'accounting', 'travel', 'airlines', 'finance', 'business',
        'assets', 'compliance', 'audit', 'integration', 'reporting', 'config'
      ] LOOP
        EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', v_schema, v_role);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
