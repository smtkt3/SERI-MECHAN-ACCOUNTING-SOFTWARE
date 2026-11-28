-- =============================================================================
-- Migration 04: Hardened Fail-Closed Scope RLS, Anti-Recursion Lookup, Triggers & Least-Privilege Grants
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Security Hardening Applied (Phase 03 Sections 12, 13, 16, 18, 20, 21, 22, 25, 26):
--   1. Eliminates Phase 02 silent company-scope widening: `matches_company_scope` and
--      `matches_branch_scope` now REQUIRE explicit `app.current_scope_level`
--      ('tenant' | 'company' | 'branch') and FAIL CLOSED whenever absent/malformed.
--   2. Enforces branch-level RLS on `branches`, `branch_memberships`, `departments`,
--      `role_assignments`, and `user_invitations`.
--   3. Implements non-recursive, zero-BYPASSRLS `platform.resolve_user_memberships(text, text)`
--      and atomic `platform.accept_user_invitation(...)` owned by non-superuser `erp_migrator`
--      with narrow 1-hop `TO erp_migrator` RLS policies.
--   4. Protects `audit.security_events` as strictly append-only (`SELECT, INSERT` ONLY + trigger).
--   5. Protects `platform.permissions` as read-only (`SELECT` ONLY) and `platform.roles`
--      system templates (`is_system = true`) from runtime mutation.
--   6. Revokes runtime `DELETE` on org/identity tables and raw runtime `INSERT` on `platform.tenants`.
-- =============================================================================

-- 1. Verify runtime role exists
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app_runtime') THEN
    RAISE EXCEPTION 'Required runtime role "erp_app_runtime" does not exist.';
  END IF;
END
$$;

-- 2. Hardened fail-closed SECURITY INVOKER transaction-context helpers
CREATE OR REPLACE FUNCTION "platform"."current_scope_level"()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_scope_level', true);
BEGIN
  IF v_raw IN ('tenant', 'company', 'branch') THEN
    RETURN v_raw;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "platform"."current_branch_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_branch_id', true);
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

CREATE OR REPLACE FUNCTION "platform"."current_auth_user_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.current_auth_user_id', true);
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

CREATE OR REPLACE FUNCTION "platform"."internal_privileged_tenant_id"()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text := current_setting('app.internal_privileged_tenant_id', true);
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

-- Hardened fail-closed company scope check (Section 13):
--   * Missing/invalid `app.current_scope_level` -> FALSE (NEVER widens scope!)
--   * If `app.current_company_id` is present -> MUST be valid UUID matching `p_company_id`
--   * If `app.current_company_id` is absent -> TRUE ONLY when `app.current_scope_level = 'tenant'`
CREATE OR REPLACE FUNCTION "platform"."matches_company_scope"(p_company_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_level text := "platform"."current_scope_level"();
  v_raw_company text := current_setting('app.current_company_id', true);
BEGIN
  IF v_level IS NULL OR p_company_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_raw_company IS NOT NULL AND btrim(v_raw_company) <> '' THEN
    RETURN p_company_id = v_raw_company::uuid;
  END IF;

  RETURN v_level = 'tenant';
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN FALSE;
END;
$$;

-- Strengthen Phase 02 helper cleanly so existing policies immediately inherit fail-closed scope enforcement
CREATE OR REPLACE FUNCTION "platform"."matches_optional_company_scope"(p_company_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
BEGIN
  RETURN "platform"."matches_company_scope"(p_company_id);
END;
$$;

-- Hardened fail-closed branch scope check (Section 13 & 31):
--   * Requires `matches_company_scope(p_company_id)` to pass first.
--   * If `app.current_branch_id` is present -> MUST be valid UUID matching `p_branch_id`
--   * If `app.current_branch_id` is absent -> TRUE ONLY when `app.current_scope_level IN ('tenant', 'company')`
--   * Therefore `scope_level = 'branch'` with missing `app.current_branch_id` FAILS CLOSED (FALSE)!
CREATE OR REPLACE FUNCTION "platform"."matches_branch_scope"(p_company_id UUID, p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_level text := "platform"."current_scope_level"();
  v_raw_branch text := current_setting('app.current_branch_id', true);
BEGIN
  IF NOT "platform"."matches_company_scope"(p_company_id) THEN
    RETURN FALSE;
  END IF;

  IF v_raw_branch IS NOT NULL AND btrim(v_raw_branch) <> '' THEN
    IF p_branch_id IS NULL THEN
      RETURN FALSE;
    END IF;
    RETURN p_branch_id = v_raw_branch::uuid;
  END IF;

  RETURN v_level IN ('tenant', 'company');
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN FALSE;
END;
$$;

-- Nullable company/branch scope matcher for mixed-scope tables (`role_assignments`, `user_invitations`, `audit.security_events`)
CREATE OR REPLACE FUNCTION "platform"."matches_optional_org_scope"(p_company_id UUID, p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_level text := "platform"."current_scope_level"();
BEGIN
  IF v_level IS NULL THEN
    RETURN FALSE;
  END IF;

  IF p_company_id IS NULL THEN
    RETURN v_level = 'tenant' AND p_branch_id IS NULL;
  END IF;

  IF NOT "platform"."matches_company_scope"(p_company_id) THEN
    RETURN FALSE;
  END IF;

  IF p_branch_id IS NULL THEN
    RETURN v_level IN ('tenant', 'company');
  END IF;

  RETURN "platform"."matches_branch_scope"(p_company_id, p_branch_id);
END;
$$;

REVOKE ALL ON FUNCTION "platform"."current_scope_level"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."current_branch_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."current_auth_user_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."internal_privileged_tenant_id"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."matches_company_scope"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."matches_branch_scope"(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."matches_optional_org_scope"(UUID, UUID) FROM PUBLIC;

-- 3. Integrity & immutability triggers (defence-in-depth)
CREATE OR REPLACE FUNCTION "audit"."prevent_security_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'audit.security_events is append-only; % operations are strictly prohibited', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION "audit"."prevent_security_event_mutation"() FROM PUBLIC;

CREATE TRIGGER "trg_security_events_append_only"
  BEFORE UPDATE OR DELETE ON "audit"."security_events"
  FOR EACH ROW
  EXECUTE FUNCTION "audit"."prevent_security_event_mutation"();

CREATE OR REPLACE FUNCTION "platform"."validate_system_role_uniqueness"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
BEGIN
  IF NEW."is_system" = true THEN
    IF EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."is_system" = true AND r."code" = NEW."code" AND r."id" <> NEW."id"
    ) THEN
      RAISE EXCEPTION 'Duplicate system role code: %', NEW."code" USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "platform"."validate_system_role_uniqueness"() FROM PUBLIC;

CREATE TRIGGER "trg_roles_system_code_unique"
  BEFORE INSERT OR UPDATE ON "platform"."roles"
  FOR EACH ROW
  EXECUTE FUNCTION "platform"."validate_system_role_uniqueness"();

CREATE OR REPLACE FUNCTION "platform"."validate_role_assignment_integrity"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_role RECORD;
BEGIN
  SELECT "tenant_id", "scope_level", "is_system", "status"
    INTO v_role
  FROM "platform"."roles"
  WHERE "id" = NEW."role_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced role does not exist' USING ERRCODE = '23503';
  END IF;

  -- Custom roles may ONLY be assigned within their owning tenant
  IF v_role."is_system" = false AND v_role."tenant_id" <> NEW."tenant_id" THEN
    RAISE EXCEPTION 'Cross-tenant custom role assignment is prohibited' USING ERRCODE = '42501';
  END IF;

  -- Platform-tier roles may ONLY be assigned at platform scope
  IF v_role."scope_level" = 'platform' AND NEW."scope_level" <> 'platform' THEN
    RAISE EXCEPTION 'Protected platform roles cannot be assigned at tenant/company/branch scope' USING ERRCODE = '42501';
  END IF;

  IF v_role."scope_level" <> 'platform' AND NEW."scope_level" = 'platform' THEN
    RAISE EXCEPTION 'Non-platform role cannot be assigned at platform scope' USING ERRCODE = '23514';
  END IF;

  -- Branch-tier roles must always carry a concrete branch scope
  IF v_role."scope_level" = 'branch' AND NEW."scope_level" <> 'branch' THEN
    RAISE EXCEPTION 'Branch-scoped role requires concrete branch assignment scope' USING ERRCODE = '23514';
  END IF;

  -- Company-tier roles cannot be escalated to tenant-wide scope
  IF v_role."scope_level" = 'company' AND NEW."scope_level" = 'tenant' THEN
    RAISE EXCEPTION 'Company-scoped role cannot be assigned at tenant-wide scope' USING ERRCODE = '23514';
  END IF;

  -- Prevent duplicate active assignments for the exact same user + role + scope tuple
  IF NEW."status" = 'active' THEN
    IF EXISTS (
      SELECT 1 FROM "platform"."role_assignments" ra
      WHERE ra."id" <> NEW."id"
        AND ra."status" = 'active'
        AND ra."tenant_id" = NEW."tenant_id"
        AND ra."user_id" = NEW."user_id"
        AND ra."role_id" = NEW."role_id"
        AND ra."scope_level" = NEW."scope_level"
        AND ra."company_id" IS NOT DISTINCT FROM NEW."company_id"
        AND ra."branch_id" IS NOT DISTINCT FROM NEW."branch_id"
    ) THEN
      RAISE EXCEPTION 'Duplicate active role assignment for user and scope' USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "platform"."validate_role_assignment_integrity"() FROM PUBLIC;

CREATE TRIGGER "trg_role_assignments_validate_integrity"
  BEFORE INSERT OR UPDATE ON "platform"."role_assignments"
  FOR EACH ROW
  EXECUTE FUNCTION "platform"."validate_role_assignment_integrity"();

-- 4. Upgrade Phase 02 platform.branches RLS policy to enforce branch scope too
DROP POLICY IF EXISTS "rls_branches_tenant_company_isolation" ON "platform"."branches";
CREATE POLICY "rls_branches_tenant_company_branch_isolation"
  ON "platform"."branches"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_branch_scope"("company_id", "id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_branch_scope"("company_id", "id")
  );

-- 5. Enable AND FORCE Row Level Security on all new Phase 03 tenant/company/branch/audit tables
ALTER TABLE "platform"."departments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."departments" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."users" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."tenant_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."tenant_memberships" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."company_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."company_memberships" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."branch_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."branch_memberships" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."roles" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."role_permissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."role_permissions" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."role_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."role_assignments" FORCE ROW LEVEL SECURITY;

ALTER TABLE "platform"."user_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."user_invitations" FORCE ROW LEVEL SECURITY;

ALTER TABLE "audit"."security_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit"."security_events" FORCE ROW LEVEL SECURITY;

-- 6. Fail-closed runtime RLS policies strictly scoped `TO erp_app_runtime`
CREATE POLICY "rls_departments_scope_isolation"
  ON "platform"."departments"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  );

CREATE POLICY "rls_users_tenant_member_access"
  ON "platform"."users"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "platform"."current_tenant_id"() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."user_id" = "users"."id"
        AND tm."tenant_id" = "platform"."current_tenant_id"()
    )
  )
  WITH CHECK (
    "platform"."current_tenant_id"() IS NOT NULL
    AND "is_platform_admin" = false
    AND EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."user_id" = "users"."id"
        AND tm."tenant_id" = "platform"."current_tenant_id"()
    )
  );

CREATE POLICY "rls_tenant_memberships_tenant_isolation"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING ("tenant_id" = "platform"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "platform"."current_tenant_id"());

CREATE POLICY "rls_company_memberships_scope_isolation"
  ON "platform"."company_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_company_scope"("company_id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_company_scope"("company_id")
  );

CREATE POLICY "rls_branch_memberships_scope_isolation"
  ON "platform"."branch_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_branch_scope"("company_id", "branch_id")
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_branch_scope"("company_id", "branch_id")
  );

-- System roles are readable in any active tenant context, but NEVER mutable by erp_app_runtime!
CREATE POLICY "rls_roles_select"
  ON "platform"."roles"
  AS PERMISSIVE
  FOR SELECT
  TO erp_app_runtime
  USING (
    "platform"."current_tenant_id"() IS NOT NULL
    AND ("is_system" = true OR "tenant_id" = "platform"."current_tenant_id"())
  );

CREATE POLICY "rls_roles_insert_custom_only"
  ON "platform"."roles"
  AS PERMISSIVE
  FOR INSERT
  TO erp_app_runtime
  WITH CHECK (
    "is_system" = false
    AND "scope_level" <> 'platform'
    AND "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  );

CREATE POLICY "rls_roles_update_custom_only"
  ON "platform"."roles"
  AS PERMISSIVE
  FOR UPDATE
  TO erp_app_runtime
  USING (
    "is_system" = false
    AND "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  )
  WITH CHECK (
    "is_system" = false
    AND "scope_level" <> 'platform'
    AND "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  );

CREATE POLICY "rls_role_permissions_select"
  ON "platform"."role_permissions"
  AS PERMISSIVE
  FOR SELECT
  TO erp_app_runtime
  USING (
    "platform"."current_tenant_id"() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."id" = "role_permissions"."role_id"
        AND (r."is_system" = true OR r."tenant_id" = "platform"."current_tenant_id"())
    )
  );

CREATE POLICY "rls_role_permissions_insert_custom_only"
  ON "platform"."role_permissions"
  AS PERMISSIVE
  FOR INSERT
  TO erp_app_runtime
  WITH CHECK (
    "platform"."current_scope_level"() = 'tenant'
    AND EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."id" = "role_permissions"."role_id"
        AND r."is_system" = false
        AND r."tenant_id" = "platform"."current_tenant_id"()
    )
  );

CREATE POLICY "rls_role_permissions_delete_custom_only"
  ON "platform"."role_permissions"
  AS PERMISSIVE
  FOR DELETE
  TO erp_app_runtime
  USING (
    "platform"."current_scope_level"() = 'tenant'
    AND EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."id" = "role_permissions"."role_id"
        AND r."is_system" = false
        AND r."tenant_id" = "platform"."current_tenant_id"()
    )
  );

-- Runtime can NEVER assign or mutate platform-tier role assignments
CREATE POLICY "rls_role_assignments_scope_isolation"
  ON "platform"."role_assignments"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  )
  WITH CHECK (
    "scope_level" <> 'platform'
    AND "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  );

CREATE POLICY "rls_user_invitations_scope_isolation"
  ON "platform"."user_invitations"
  AS PERMISSIVE
  FOR ALL
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  )
  WITH CHECK (
    "scope_level" <> 'platform'
    AND "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  );

CREATE POLICY "rls_security_events_select"
  ON "audit"."security_events"
  AS PERMISSIVE
  FOR SELECT
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."matches_optional_org_scope"("company_id", "branch_id")
  );

CREATE POLICY "rls_security_events_insert"
  ON "audit"."security_events"
  AS PERMISSIVE
  FOR INSERT
  TO erp_app_runtime
  WITH CHECK (
    "tenant_id" IS NULL
    OR (
      "tenant_id" = "platform"."current_tenant_id"()
      AND (
        "platform"."current_scope_level"() IS NULL
        OR "platform"."matches_optional_org_scope"("company_id", "branch_id")
      )
    )
  );

-- 7. Narrow 1-hop acyclic RLS policies strictly `TO erp_migrator` for SECURITY DEFINER
--    membership resolution, atomic invitation acceptance, and controlled provisioning.
--    Because `erp_app_runtime` is NOT a member of `erp_migrator`, runtime queries can
--    NEVER invoke these policies directly by forging session variables.
CREATE POLICY "rls_migrator_users_controlled"
  ON "platform"."users"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "id" = "platform"."current_auth_user_id"()
    OR current_setting('app.internal_user_provisioning', true) = 'allowed'
  )
  WITH CHECK (
    "id" = "platform"."current_auth_user_id"()
    OR current_setting('app.internal_user_provisioning', true) = 'allowed'
  );

CREATE POLICY "rls_migrator_tenant_memberships_controlled"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_company_memberships_controlled"
  ON "platform"."company_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_branch_memberships_controlled"
  ON "platform"."branch_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_tenants_controlled"
  ON "platform"."tenants"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "tenants"."id" = "platform"."internal_privileged_tenant_id"()
    OR EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."tenant_id" = "tenants"."id"
        AND tm."user_id" = "platform"."current_auth_user_id"()
    )
  )
  WITH CHECK ("tenants"."id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_companies_controlled"
  ON "platform"."companies"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "companies"."tenant_id" = "platform"."internal_privileged_tenant_id"()
    OR EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."tenant_id" = "companies"."tenant_id"
        AND tm."user_id" = "platform"."current_auth_user_id"()
    )
  )
  WITH CHECK ("companies"."tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_branches_controlled"
  ON "platform"."branches"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "branches"."tenant_id" = "platform"."internal_privileged_tenant_id"()
    OR EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."tenant_id" = "branches"."tenant_id"
        AND tm."user_id" = "platform"."current_auth_user_id"()
    )
  )
  WITH CHECK ("branches"."tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_departments_controlled"
  ON "platform"."departments"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING ("departments"."tenant_id" = "platform"."internal_privileged_tenant_id"())
  WITH CHECK ("departments"."tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_roles_controlled"
  ON "platform"."roles"
  AS PERMISSIVE
  FOR SELECT
  TO erp_migrator
  USING (
    "roles"."is_system" = true
    OR "roles"."tenant_id" = "platform"."internal_privileged_tenant_id"()
    OR EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."tenant_id" = "roles"."tenant_id"
        AND tm."user_id" = "platform"."current_auth_user_id"()
    )
  );

CREATE POLICY "rls_migrator_role_permissions_controlled"
  ON "platform"."role_permissions"
  AS PERMISSIVE
  FOR SELECT
  TO erp_migrator
  USING (
    EXISTS (
      SELECT 1 FROM "platform"."roles" r
      WHERE r."id" = "role_permissions"."role_id"
    )
  );

CREATE POLICY "rls_migrator_role_assignments_controlled"
  ON "platform"."role_assignments"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

CREATE POLICY "rls_migrator_user_invitations_controlled"
  ON "platform"."user_invitations"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "token_hash" = current_setting('app.internal_invitation_token_hash', true)
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  )
  WITH CHECK (
    "token_hash" = current_setting('app.internal_invitation_token_hash', true)
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  );

CREATE POLICY "rls_migrator_security_events_insert"
  ON "audit"."security_events"
  AS PERMISSIVE
  FOR INSERT
  TO erp_migrator
  WITH CHECK (
    "tenant_id" IS NULL
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
  );

-- 8. Controlled SECURITY DEFINER Functions (owned by non-superuser `erp_migrator`, ZERO BYPASSRLS)

-- 8a. Non-recursive membership resolution for a single verified (provider, subject)
CREATE OR REPLACE FUNCTION "platform"."resolve_user_memberships"(
  p_provider TEXT,
  p_subject TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_user_id UUID;
  v_identity_status "platform"."external_identity_status";
  v_user_status "platform"."user_status";
  v_user_json JSONB;
  v_result JSONB;
BEGIN
  IF p_provider IS NULL OR btrim(p_provider) = '' OR p_subject IS NULL OR btrim(p_subject) = '' THEN
    RETURN NULL;
  END IF;

  SELECT ei."user_id", ei."status"
    INTO v_user_id, v_identity_status
  FROM "platform"."external_identities" ei
  WHERE ei."provider" = btrim(p_provider)
    AND ei."subject" = btrim(p_subject);

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.current_auth_user_id', v_user_id::text, true);

  SELECT
    u."status",
    jsonb_build_object(
      'id', u."id",
      'displayName', u."display_name",
      'primaryEmail', u."primary_email",
      'locale', u."locale",
      'timezone', u."timezone",
      'status', u."status",
      'isPlatformAdmin', u."is_platform_admin",
      'identityStatus', v_identity_status
    )
    INTO v_user_status, v_user_json
  FROM "platform"."users" u
  WHERE u."id" = v_user_id;

  IF v_user_json IS NULL THEN
    PERFORM set_config('app.current_auth_user_id', '', true);
    RETURN NULL;
  END IF;

  -- Suspended/deactivated accounts or revoked external identities receive ZERO org/role metadata
  IF v_identity_status <> 'active' OR v_user_status <> 'active' THEN
    PERFORM set_config('app.current_auth_user_id', '', true);
    RETURN jsonb_build_object(
      'user', v_user_json,
      'tenantMemberships', '[]'::jsonb,
      'companyMemberships', '[]'::jsonb,
      'branchMemberships', '[]'::jsonb,
      'roleAssignments', '[]'::jsonb
    );
  END IF;

  SELECT jsonb_build_object(
    'user', v_user_json,
    'tenantMemberships', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'membershipId', tm."id",
        'tenantId', tm."tenant_id",
        'tenantCode', t."code",
        'tenantName', t."name",
        'tenantStatus', t."status",
        'membershipStatus', tm."status"
      ) ORDER BY t."code")
      FROM "platform"."tenant_memberships" tm
      JOIN "platform"."tenants" t ON t."id" = tm."tenant_id"
      WHERE tm."user_id" = v_user_id
    ), '[]'::jsonb),
    'companyMemberships', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'membershipId', cm."id",
        'tenantId', cm."tenant_id",
        'companyId', cm."company_id",
        'companyCode', c."code",
        'companyLegalName', c."legal_name",
        'companyStatus', c."status",
        'baseCurrency', btrim(c."base_currency"),
        'membershipStatus', cm."status"
      ) ORDER BY c."code")
      FROM "platform"."company_memberships" cm
      JOIN "platform"."companies" c ON c."tenant_id" = cm."tenant_id" AND c."id" = cm."company_id"
      WHERE cm."user_id" = v_user_id
    ), '[]'::jsonb),
    'branchMemberships', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'membershipId', bm."id",
        'tenantId', bm."tenant_id",
        'companyId', bm."company_id",
        'branchId', bm."branch_id",
        'branchCode', b."code",
        'branchName', b."name",
        'branchStatus', b."status",
        'membershipStatus', bm."status"
      ) ORDER BY b."code")
      FROM "platform"."branch_memberships" bm
      JOIN "platform"."branches" b
        ON b."tenant_id" = bm."tenant_id"
       AND b."company_id" = bm."company_id"
       AND b."id" = bm."branch_id"
      WHERE bm."user_id" = v_user_id
    ), '[]'::jsonb),
    'roleAssignments', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'assignmentId', ra."id",
        'tenantId', ra."tenant_id",
        'roleId', ra."role_id",
        'roleCode', r."code",
        'roleName', r."name",
        'roleScopeLevel', r."scope_level",
        'isSystemRole', r."is_system",
        'scopeLevel', ra."scope_level",
        'companyId', ra."company_id",
        'branchId', ra."branch_id",
        'status', ra."status",
        'permissions', COALESCE((
          SELECT jsonb_agg(p."code" ORDER BY p."code")
          FROM "platform"."role_permissions" rp
          JOIN "platform"."permissions" p ON p."id" = rp."permission_id"
          WHERE rp."role_id" = r."id"
        ), '[]'::jsonb)
      ) ORDER BY ra."created_at")
      FROM "platform"."role_assignments" ra
      JOIN "platform"."roles" r ON r."id" = ra."role_id"
      WHERE ra."user_id" = v_user_id
        AND ra."status" = 'active'
        AND r."status" = 'active'
    ), '[]'::jsonb)
  ) INTO v_result;

  PERFORM set_config('app.current_auth_user_id', '', true);
  RETURN v_result;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.current_auth_user_id', '', true);
    RAISE;
END;
$$;

-- 8b. Atomic single-use invitation acceptance bound strictly to verified external identity
CREATE OR REPLACE FUNCTION "platform"."accept_user_invitation"(
  p_token_hash TEXT,
  p_provider TEXT,
  p_subject TEXT,
  p_verified_email TEXT,
  p_display_name TEXT,
  p_correlation_id TEXT,
  p_new_user_id UUID,
  p_new_identity_id UUID,
  p_new_tm_id UUID,
  p_new_cm_id UUID,
  p_new_bm_id UUID,
  p_new_ra_id UUID,
  p_audit_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, platform, audit
AS $$
DECLARE
  v_inv RECORD;
  v_user_id UUID;
  v_user_status "platform"."user_status";
  v_tm_id UUID;
  v_cm_id UUID;
  v_display TEXT;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVITATION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF p_provider IS NULL OR btrim(p_provider) = '' OR p_subject IS NULL OR btrim(p_subject) = '' THEN
    RAISE EXCEPTION 'IDENTITY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_verified_email IS NULL OR btrim(p_verified_email) = '' THEN
    RAISE EXCEPTION 'VERIFIED_EMAIL_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.internal_invitation_token_hash', p_token_hash, true);

  SELECT *
    INTO v_inv
  FROM "platform"."user_invitations"
  WHERE "token_hash" = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv."status" = 'accepted' THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv."status" = 'cancelled' THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_CANCELLED' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv."status" = 'expired' OR v_inv."expires_at" <= CURRENT_TIMESTAMP THEN
    UPDATE "platform"."user_invitations"
       SET "status" = 'expired', "updated_at" = CURRENT_TIMESTAMP, "version" = "version" + 1
     WHERE "id" = v_inv."id" AND "status" = 'pending';
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_EXPIRED' USING ERRCODE = 'P0001';
  END IF;

  -- Verified identity email MUST match invitation target email
  IF lower(btrim(v_inv."email")) <> lower(btrim(p_verified_email)) THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_IDENTITY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  -- Resolve or create internal user bound strictly to verified (provider, subject)
  PERFORM set_config('app.internal_user_provisioning', 'allowed', true);
  PERFORM set_config('app.internal_privileged_tenant_id', v_inv."tenant_id"::text, true);

  SELECT ei."user_id"
    INTO v_user_id
  FROM "platform"."external_identities" ei
  WHERE ei."provider" = btrim(p_provider)
    AND ei."subject" = btrim(p_subject);

  IF FOUND THEN
    SELECT u."status" INTO v_user_status FROM "platform"."users" u WHERE u."id" = v_user_id;
    IF v_user_status IN ('suspended', 'deactivated') THEN
      RAISE EXCEPTION 'USER_ACCOUNT_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
    IF v_user_status = 'invited' THEN
      UPDATE "platform"."users"
         SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP, "version" = "version" + 1
       WHERE "id" = v_user_id;
    END IF;
  ELSE
    v_user_id := p_new_user_id;
    v_display := COALESCE(NULLIF(btrim(p_display_name), ''), split_part(btrim(p_verified_email), '@', 1));
    INSERT INTO "platform"."users" ("id", "display_name", "primary_email", "status", "updated_at")
    VALUES (v_user_id, v_display, lower(btrim(p_verified_email)), 'active', CURRENT_TIMESTAMP);

    INSERT INTO "platform"."external_identities" ("id", "user_id", "provider", "subject", "email_at_link", "status", "updated_at")
    VALUES (p_new_identity_id, v_user_id, btrim(p_provider), btrim(p_subject), lower(btrim(p_verified_email)), 'active', CURRENT_TIMESTAMP);
  END IF;

  -- Upsert Tenant Membership
  INSERT INTO "platform"."tenant_memberships" ("id", "tenant_id", "user_id", "status", "updated_at")
  VALUES (p_new_tm_id, v_inv."tenant_id", v_user_id, 'active', CURRENT_TIMESTAMP)
  ON CONFLICT ("tenant_id", "user_id")
  DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP, "version" = "platform"."tenant_memberships"."version" + 1
  RETURNING "id" INTO v_tm_id;

  -- Optional Company Membership
  IF v_inv."company_id" IS NOT NULL THEN
    INSERT INTO "platform"."company_memberships"
      ("id", "tenant_id", "company_id", "tenant_membership_id", "user_id", "status", "updated_at")
    VALUES
      (p_new_cm_id, v_inv."tenant_id", v_inv."company_id", v_tm_id, v_user_id, 'active', CURRENT_TIMESTAMP)
    ON CONFLICT ("tenant_id", "company_id", "user_id")
    DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP, "version" = "platform"."company_memberships"."version" + 1
    RETURNING "id" INTO v_cm_id;
  END IF;

  -- Optional Branch Membership
  IF v_inv."branch_id" IS NOT NULL THEN
    INSERT INTO "platform"."branch_memberships"
      ("id", "tenant_id", "company_id", "branch_id", "company_membership_id", "user_id", "status", "updated_at")
    VALUES
      (p_new_bm_id, v_inv."tenant_id", v_inv."company_id", v_inv."branch_id", v_cm_id, v_user_id, 'active', CURRENT_TIMESTAMP)
    ON CONFLICT ("tenant_id", "company_id", "branch_id", "user_id")
    DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP, "version" = "platform"."branch_memberships"."version" + 1;
  END IF;

  -- Assign intended scoped role (skip cleanly if identical active assignment already exists)
  IF NOT EXISTS (
    SELECT 1 FROM "platform"."role_assignments" ra
    WHERE ra."status" = 'active'
      AND ra."tenant_id" = v_inv."tenant_id"
      AND ra."user_id" = v_user_id
      AND ra."role_id" = v_inv."role_id"
      AND ra."scope_level" = v_inv."scope_level"
      AND ra."company_id" IS NOT DISTINCT FROM v_inv."company_id"
      AND ra."branch_id" IS NOT DISTINCT FROM v_inv."branch_id"
  ) THEN
    INSERT INTO "platform"."role_assignments"
      ("id", "tenant_id", "user_id", "role_id", "scope_level", "company_id", "branch_id", "status", "assigned_by_user_id", "updated_at")
    VALUES
      (p_new_ra_id, v_inv."tenant_id", v_user_id, v_inv."role_id", v_inv."scope_level", v_inv."company_id", v_inv."branch_id", 'active', v_inv."invited_by_user_id", CURRENT_TIMESTAMP);
  END IF;

  -- Mark invitation single-use accepted
  UPDATE "platform"."user_invitations"
     SET "status" = 'accepted',
         "accepted_by_user_id" = v_user_id,
         "accepted_at" = CURRENT_TIMESTAMP,
         "updated_at" = CURRENT_TIMESTAMP,
         "version" = "version" + 1
   WHERE "id" = v_inv."id";

  -- Append immutable security audit event atomically in the same transaction
  INSERT INTO "audit"."security_events"
    ("id", "tenant_id", "company_id", "branch_id", "actor_user_id", "actor_subject", "target_type", "target_id", "action", "outcome", "correlation_id", "metadata")
  VALUES
    (
      p_audit_event_id,
      v_inv."tenant_id",
      v_inv."company_id",
      v_inv."branch_id",
      v_user_id,
      btrim(p_subject),
      'user_invitation',
      v_inv."id"::text,
      'invitation.accepted',
      'success',
      COALESCE(NULLIF(btrim(p_correlation_id), ''), 'invitation-accept'),
      jsonb_build_object('roleId', v_inv."role_id", 'scopeLevel', v_inv."scope_level")
    );

  PERFORM set_config('app.internal_invitation_token_hash', '', true);
  PERFORM set_config('app.internal_user_provisioning', '', true);
  PERFORM set_config('app.internal_privileged_tenant_id', '', true);

  RETURN jsonb_build_object(
    'invitationId', v_inv."id",
    'userId', v_user_id,
    'tenantId', v_inv."tenant_id",
    'companyId', v_inv."company_id",
    'branchId', v_inv."branch_id",
    'roleId', v_inv."role_id",
    'scopeLevel', v_inv."scope_level",
    'status', 'accepted'
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    PERFORM set_config('app.internal_user_provisioning', '', true);
    PERFORM set_config('app.internal_privileged_tenant_id', '', true);
    RAISE;
END;
$$;

-- 8c. Controlled tenant & organisation bootstrap (RESTRICTED strictly to `erp_migrator` CLI — NOT granted to `erp_app_runtime`!)
CREATE OR REPLACE FUNCTION "platform"."bootstrap_upsert_tenant_hierarchy"(
  p_tenant_id UUID,
  p_tenant_code TEXT,
  p_tenant_name TEXT,
  p_tenant_timezone TEXT,
  p_companies JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, platform
AS $$
DECLARE
  v_comp JSONB;
  v_br JSONB;
  v_companies_count INT := 0;
  v_branches_count INT := 0;
BEGIN
  IF session_user <> 'erp_migrator' THEN
    RAISE EXCEPTION 'Tenant bootstrap is restricted strictly to erp_migrator administrative session' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.internal_privileged_tenant_id', p_tenant_id::text, true);

  INSERT INTO "platform"."tenants" ("id", "code", "name", "default_timezone", "status", "updated_at")
  VALUES (p_tenant_id, p_tenant_code, p_tenant_name, p_tenant_timezone, 'active', CURRENT_TIMESTAMP)
  ON CONFLICT ("id")
  DO UPDATE SET "name" = EXCLUDED."name", "default_timezone" = EXCLUDED."default_timezone", "status" = 'active', "updated_at" = CURRENT_TIMESTAMP;

  FOR v_comp IN SELECT * FROM jsonb_array_elements(COALESCE(p_companies, '[]'::jsonb)) LOOP
    INSERT INTO "platform"."companies"
      ("id", "tenant_id", "code", "legal_name", "registration_number", "base_currency", "timezone", "status", "updated_at")
    VALUES
      (
        (v_comp->>'id')::uuid,
        p_tenant_id,
        v_comp->>'code',
        v_comp->>'legalName',
        v_comp->>'registrationNumber',
        v_comp->>'baseCurrency',
        v_comp->>'timezone',
        'active',
        CURRENT_TIMESTAMP
      )
    ON CONFLICT ("id")
    DO UPDATE SET
      "legal_name" = EXCLUDED."legal_name",
      "registration_number" = EXCLUDED."registration_number",
      "base_currency" = EXCLUDED."base_currency",
      "timezone" = EXCLUDED."timezone",
      "status" = 'active',
      "updated_at" = CURRENT_TIMESTAMP;
    v_companies_count := v_companies_count + 1;

    FOR v_br IN SELECT * FROM jsonb_array_elements(COALESCE(v_comp->'branches', '[]'::jsonb)) LOOP
      INSERT INTO "platform"."branches"
        ("id", "tenant_id", "company_id", "code", "name", "status", "updated_at")
      VALUES
        (
          (v_br->>'id')::uuid,
          p_tenant_id,
          (v_comp->>'id')::uuid,
          v_br->>'code',
          v_br->>'name',
          'active',
          CURRENT_TIMESTAMP
        )
      ON CONFLICT ("id")
      DO UPDATE SET "name" = EXCLUDED."name", "status" = 'active', "updated_at" = CURRENT_TIMESTAMP;
      v_branches_count := v_branches_count + 1;
    END LOOP;
  END LOOP;

  PERFORM set_config('app.internal_privileged_tenant_id', '', true);
  RETURN jsonb_build_object('tenantId', p_tenant_id, 'companiesUpserted', v_companies_count, 'branchesUpserted', v_branches_count);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.internal_privileged_tenant_id', '', true);
    RAISE;
END;
$$;

-- 8d. Controlled synthetic IAM user/membership/role bootstrap (RESTRICTED strictly to `erp_migrator` — NOT granted to `erp_app_runtime`!)
CREATE OR REPLACE FUNCTION "platform"."bootstrap_upsert_user_access"(
  p_user_id UUID,
  p_display_name TEXT,
  p_email TEXT,
  p_is_platform_admin BOOLEAN,
  p_provider TEXT,
  p_subject TEXT,
  p_tenant_id UUID,
  p_company_id UUID,
  p_branch_id UUID,
  p_role_code TEXT,
  p_scope_level "platform"."access_scope_level",
  p_identity_id UUID,
  p_tm_id UUID,
  p_cm_id UUID,
  p_bm_id UUID,
  p_ra_id UUID,
  p_audit_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, platform, audit
AS $$
DECLARE
  v_role_id UUID;
  v_tm_id UUID;
  v_cm_id UUID;
BEGIN
  IF session_user <> 'erp_migrator' THEN
    RAISE EXCEPTION 'IAM bootstrap is restricted strictly to erp_migrator administrative session' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.internal_user_provisioning', 'allowed', true);
  PERFORM set_config('app.internal_privileged_tenant_id', p_tenant_id::text, true);

  SELECT r."id" INTO v_role_id FROM "platform"."roles" r WHERE r."code" = p_role_code AND r."is_system" = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown system role template code: %', p_role_code USING ERRCODE = '23503';
  END IF;

  INSERT INTO "platform"."users" ("id", "display_name", "primary_email", "status", "is_platform_admin", "updated_at")
  VALUES (p_user_id, p_display_name, lower(btrim(p_email)), 'active', p_is_platform_admin, CURRENT_TIMESTAMP)
  ON CONFLICT ("id")
  DO UPDATE SET "display_name" = EXCLUDED."display_name", "primary_email" = EXCLUDED."primary_email", "status" = 'active', "is_platform_admin" = EXCLUDED."is_platform_admin", "updated_at" = CURRENT_TIMESTAMP;

  INSERT INTO "platform"."external_identities" ("id", "user_id", "provider", "subject", "email_at_link", "status", "updated_at")
  VALUES (p_identity_id, p_user_id, p_provider, p_subject, lower(btrim(p_email)), 'active', CURRENT_TIMESTAMP)
  ON CONFLICT ("provider", "subject")
  DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP;

  INSERT INTO "platform"."tenant_memberships" ("id", "tenant_id", "user_id", "status", "updated_at")
  VALUES (p_tm_id, p_tenant_id, p_user_id, 'active', CURRENT_TIMESTAMP)
  ON CONFLICT ("tenant_id", "user_id")
  DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP
  RETURNING "id" INTO v_tm_id;

  IF p_company_id IS NOT NULL THEN
    INSERT INTO "platform"."company_memberships" ("id", "tenant_id", "company_id", "tenant_membership_id", "user_id", "status", "updated_at")
    VALUES (p_cm_id, p_tenant_id, p_company_id, v_tm_id, p_user_id, 'active', CURRENT_TIMESTAMP)
    ON CONFLICT ("tenant_id", "company_id", "user_id")
    DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP
    RETURNING "id" INTO v_cm_id;
  END IF;

  IF p_branch_id IS NOT NULL THEN
    INSERT INTO "platform"."branch_memberships" ("id", "tenant_id", "company_id", "branch_id", "company_membership_id", "user_id", "status", "updated_at")
    VALUES (p_bm_id, p_tenant_id, p_company_id, p_branch_id, v_cm_id, p_user_id, 'active', CURRENT_TIMESTAMP)
    ON CONFLICT ("tenant_id", "company_id", "branch_id", "user_id")
    DO UPDATE SET "status" = 'active', "updated_at" = CURRENT_TIMESTAMP;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "platform"."role_assignments" ra
    WHERE ra."status" = 'active'
      AND ra."tenant_id" = p_tenant_id
      AND ra."user_id" = p_user_id
      AND ra."role_id" = v_role_id
      AND ra."scope_level" = p_scope_level
      AND ra."company_id" IS NOT DISTINCT FROM p_company_id
      AND ra."branch_id" IS NOT DISTINCT FROM p_branch_id
  ) THEN
    INSERT INTO "platform"."role_assignments"
      ("id", "tenant_id", "user_id", "role_id", "scope_level", "company_id", "branch_id", "status", "updated_at")
    VALUES
      (p_ra_id, p_tenant_id, p_user_id, v_role_id, p_scope_level, p_company_id, p_branch_id, 'active', CURRENT_TIMESTAMP);
  END IF;

  INSERT INTO "audit"."security_events"
    ("id", "tenant_id", "company_id", "branch_id", "actor_user_id", "actor_subject", "target_type", "target_id", "action", "outcome", "correlation_id", "metadata")
  VALUES
    (
      p_audit_event_id,
      p_tenant_id,
      p_company_id,
      p_branch_id,
      p_user_id,
      p_subject,
      'user_access',
      p_user_id::text,
      'admin.bootstrap.provisioned',
      'success',
      'local-dev-bootstrap',
      jsonb_build_object('roleCode', p_role_code, 'scopeLevel', p_scope_level)
    );

  PERFORM set_config('app.internal_user_provisioning', '', true);
  PERFORM set_config('app.internal_privileged_tenant_id', '', true);
  RETURN jsonb_build_object('userId', p_user_id, 'tenantId', p_tenant_id, 'roleCode', p_role_code);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.internal_user_provisioning', '', true);
    PERFORM set_config('app.internal_privileged_tenant_id', '', true);
    RAISE;
END;
$$;

-- Revoke PUBLIC on every SECURITY DEFINER function
REVOKE ALL ON FUNCTION "platform"."resolve_user_memberships"(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."accept_user_invitation"(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, UUID, UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."bootstrap_upsert_tenant_hierarchy"(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION "platform"."bootstrap_upsert_user_access"(UUID, TEXT, TEXT, BOOLEAN, TEXT, TEXT, UUID, UUID, UUID, TEXT, "platform"."access_scope_level", UUID, UUID, UUID, UUID, UUID, UUID) FROM PUBLIC;

-- 9. Tighten Phase 02 grants & apply least-privilege Phase 03 runtime grants
REVOKE INSERT, DELETE ON TABLE "platform"."tenants" FROM erp_app_runtime;
REVOKE DELETE ON TABLE "platform"."companies" FROM erp_app_runtime;
REVOKE DELETE ON TABLE "platform"."branches" FROM erp_app_runtime;

GRANT USAGE ON SCHEMA "audit" TO erp_app_runtime;

GRANT EXECUTE ON FUNCTION "platform"."current_scope_level"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."current_branch_id"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."current_auth_user_id"() TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."matches_company_scope"(UUID) TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."matches_branch_scope"(UUID, UUID) TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."matches_optional_org_scope"(UUID, UUID) TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."resolve_user_memberships"(TEXT, TEXT) TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION "platform"."accept_user_invitation"(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, UUID, UUID, UUID) TO erp_app_runtime;

-- NOTE: bootstrap_* functions are NOT granted to erp_app_runtime!
-- NOTE: platform.external_identities receives ZERO direct grants for erp_app_runtime!
-- NOTE: platform.permissions receives SELECT ONLY (frontend/API can never mint permissions)!
-- NOTE: audit.security_events receives SELECT, INSERT ONLY (zero UPDATE/DELETE)!

GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."departments" TO erp_app_runtime;
GRANT SELECT, UPDATE ON TABLE "platform"."users" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."tenant_memberships" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."company_memberships" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."branch_memberships" TO erp_app_runtime;
GRANT SELECT ON TABLE "platform"."permissions" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."roles" TO erp_app_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "platform"."role_permissions" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."role_assignments" TO erp_app_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "platform"."user_invitations" TO erp_app_runtime;
GRANT SELECT, INSERT ON TABLE "audit"."security_events" TO erp_app_runtime;

-- Explicitly revoke PUBLIC on every new table
REVOKE ALL ON TABLE "platform"."departments" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."users" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."external_identities" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."tenant_memberships" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."company_memberships" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."branch_memberships" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."permissions" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."roles" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."role_permissions" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."role_assignments" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."user_invitations" FROM PUBLIC;
REVOKE ALL ON TABLE "audit"."security_events" FROM PUBLIC;
REVOKE ALL ON TABLE "platform"."external_identities" FROM erp_app_runtime;

-- Re-verify Supabase Data API role lockdown if hosted roles exist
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
