-- =============================================================================
-- Migration 05: Phase 03A Identity, Cross-Scope, Invitation & RLS Security Hardening
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Preserves Migrations 01–04 untouched (strictly forward-only).
--
-- Remediations implemented:
--   1. FINDING-01 (Cross-Tenant Global Suspension Defense):
--      * Revokes direct `UPDATE` on global `platform.users` from `erp_app_runtime`.
--      * Tightens `platform.users` runtime RLS to scope-aware `FOR SELECT` only
--        (tenant / company / branch — prevents Company A1 from enumerating Company A2 users).
--      * Tightens `platform.tenant_memberships` runtime RLS so `INSERT`/`UPDATE`
--        require `current_scope_level() = 'tenant'`.
--      * Adds controlled `platform.set_global_user_status(...)` SECURITY DEFINER
--        function restricted strictly to active `is_platform_admin = true` actors
--        with deterministic multi-tenant last-admin lockout protection.
--   2. FINDING-03 (Invitation Revalidation at Acceptance Time):
--      * Upgrades `platform.accept_user_invitation(...)` to atomically revalidate
--        active tenant/company/branch status, active role status, live inviter
--        account/membership/delegation authority, and prevent silent reactivation
--        of a suspended tenant membership.
--   3. FINDING-06 (Membership Resolution Hardening):
--      * Enables + FORCES RLS on `platform.external_identities` (14 of 15 tables
--        now carry FORCE RLS; only global read-only `platform.permissions` omits
--        tenant RLS intentionally).
--      * Restricts `platform.resolve_user_memberships` strictly to provider `'supabase'`,
--        binds and clears `app.internal_lookup_provider`/`subject` cleanly on exit
--        and exception, and filters company/branch memberships and role assignments
--        strictly by active parent tenant/company/branch hierarchy.
-- =============================================================================

-- 1. Defense-in-depth: ENABLE + FORCE RLS on `platform.external_identities`
--    (`erp_app_runtime` already has ZERO grants AND gets ZERO RLS policies here!)
ALTER TABLE "platform"."external_identities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform"."external_identities" FORCE ROW LEVEL SECURITY;

CREATE POLICY "rls_migrator_external_identities_controlled"
  ON "platform"."external_identities"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    (
      "provider" = current_setting('app.internal_lookup_provider', true)
      AND "subject" = current_setting('app.internal_lookup_subject', true)
    )
    OR current_setting('app.internal_user_provisioning', true) = 'allowed'
  )
  WITH CHECK (
    current_setting('app.internal_user_provisioning', true) = 'allowed'
  );

-- 2. Revoke direct UPDATE on global `platform.users` from `erp_app_runtime`
--    Tenant administrators suspend/activate `platform.tenant_memberships.status`
--    within their own tenant; global user status changes require `platform.set_global_user_status`.
REVOKE UPDATE ON TABLE "platform"."users" FROM erp_app_runtime;

-- Replace broad tenant-member `FOR ALL` policy on `platform.users` with scope-aware `FOR SELECT`
DROP POLICY IF EXISTS "rls_users_tenant_member_access" ON "platform"."users";

CREATE POLICY "rls_users_scoped_select"
  ON "platform"."users"
  AS PERMISSIVE
  FOR SELECT
  TO erp_app_runtime
  USING (
    "platform"."current_tenant_id"() IS NOT NULL
    AND (
      (
        "platform"."current_scope_level"() = 'tenant'
        AND EXISTS (
          SELECT 1 FROM "platform"."tenant_memberships" tm
          WHERE tm."user_id" = "users"."id"
            AND tm."tenant_id" = "platform"."current_tenant_id"()
        )
      )
      OR (
        "platform"."current_scope_level"() = 'company'
        AND "platform"."current_company_id"() IS NOT NULL
        AND (
          "users"."id" = "platform"."current_actor_id"()
          OR EXISTS (
            SELECT 1 FROM "platform"."company_memberships" cm
            WHERE cm."user_id" = "users"."id"
              AND cm."tenant_id" = "platform"."current_tenant_id"()
              AND cm."company_id" = "platform"."current_company_id"()
          )
        )
      )
      OR (
        "platform"."current_scope_level"() = 'branch'
        AND "platform"."current_company_id"() IS NOT NULL
        AND "platform"."current_branch_id"() IS NOT NULL
        AND (
          "users"."id" = "platform"."current_actor_id"()
          OR EXISTS (
            SELECT 1 FROM "platform"."branch_memberships" bm
            WHERE bm."user_id" = "users"."id"
              AND bm."tenant_id" = "platform"."current_tenant_id"()
              AND bm."company_id" = "platform"."current_company_id"()
              AND bm."branch_id" = "platform"."current_branch_id"()
          )
        )
      )
    )
  );

-- 3. Tighten `platform.tenant_memberships` runtime RLS:
--    SELECT allowed in any active scope within tenant; INSERT/UPDATE restricted to tenant scope ONLY.
DROP POLICY IF EXISTS "rls_tenant_memberships_tenant_isolation" ON "platform"."tenant_memberships";

CREATE POLICY "rls_tenant_memberships_select"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR SELECT
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() IS NOT NULL
  );

CREATE POLICY "rls_tenant_memberships_insert_tenant_only"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR INSERT
  TO erp_app_runtime
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  );

CREATE POLICY "rls_tenant_memberships_update_tenant_only"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR UPDATE
  TO erp_app_runtime
  USING (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  )
  WITH CHECK (
    "tenant_id" = "platform"."current_tenant_id"()
    AND "platform"."current_scope_level"() = 'tenant'
  );

-- 4. Allow controlled migrator policy on `platform.tenants` & `platform.users` for global platform-admin
--    lifecycle operations (still strictly `TO erp_migrator`, unreachable directly by `erp_app_runtime`)
DROP POLICY IF EXISTS "rls_migrator_tenants_controlled" ON "platform"."tenants";
CREATE POLICY "rls_migrator_tenants_controlled"
  ON "platform"."tenants"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "tenants"."id" = "platform"."internal_privileged_tenant_id"()
    OR current_setting('app.internal_platform_admin_op', true) = 'allowed'
    OR EXISTS (
      SELECT 1 FROM "platform"."tenant_memberships" tm
      WHERE tm."tenant_id" = "tenants"."id"
        AND tm."user_id" = "platform"."current_auth_user_id"()
    )
  )
  WITH CHECK (
    "tenants"."id" = "platform"."internal_privileged_tenant_id"()
  );

DROP POLICY IF EXISTS "rls_migrator_tenant_memberships_controlled" ON "platform"."tenant_memberships";
CREATE POLICY "rls_migrator_tenant_memberships_controlled"
  ON "platform"."tenant_memberships"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
    OR current_setting('app.internal_platform_admin_op', true) = 'allowed'
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

DROP POLICY IF EXISTS "rls_migrator_role_assignments_controlled" ON "platform"."role_assignments";
CREATE POLICY "rls_migrator_role_assignments_controlled"
  ON "platform"."role_assignments"
  AS PERMISSIVE
  FOR ALL
  TO erp_migrator
  USING (
    "user_id" = "platform"."current_auth_user_id"()
    OR "tenant_id" = "platform"."internal_privileged_tenant_id"()
    OR current_setting('app.internal_platform_admin_op', true) = 'allowed'
  )
  WITH CHECK ("tenant_id" = "platform"."internal_privileged_tenant_id"());

-- 5. Hardened `platform.resolve_user_memberships(p_provider, p_subject)`
--    * Restricts provider strictly to `'supabase'`.
--    * Binds & clears internal lookup GUCs cleanly on normal exit AND exception.
--    * Filters companyMemberships, branchMemberships, and roleAssignments strictly
--      by active parent tenant/company/branch hierarchy (no leaked access from suspended tenants!).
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
  v_provider TEXT;
  v_subject TEXT;
  v_user_id UUID;
  v_identity_status "platform"."external_identity_status";
  v_user_status "platform"."user_status";
  v_user_json JSONB;
  v_result JSONB;
BEGIN
  IF p_provider IS NULL OR btrim(p_provider) = '' OR p_subject IS NULL OR btrim(p_subject) = '' THEN
    RETURN NULL;
  END IF;

  v_provider := btrim(p_provider);
  v_subject := btrim(p_subject);

  -- Only the approved authoritative identity provider is accepted
  IF v_provider <> 'supabase' THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.internal_lookup_provider', v_provider, true);
  PERFORM set_config('app.internal_lookup_subject', v_subject, true);

  SELECT ei."user_id", ei."status"
    INTO v_user_id, v_identity_status
  FROM "platform"."external_identities" ei
  WHERE ei."provider" = v_provider
    AND ei."subject" = v_subject;

  PERFORM set_config('app.internal_lookup_provider', '', true);
  PERFORM set_config('app.internal_lookup_subject', '', true);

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
      JOIN "platform"."tenant_memberships" tm
        ON tm."tenant_id" = cm."tenant_id"
       AND tm."user_id" = cm."user_id"
       AND tm."id" = cm."tenant_membership_id"
      JOIN "platform"."tenants" t ON t."id" = cm."tenant_id"
      JOIN "platform"."companies" c ON c."tenant_id" = cm."tenant_id" AND c."id" = cm."company_id"
      WHERE cm."user_id" = v_user_id
        AND cm."status" = 'active'
        AND tm."status" = 'active'
        AND t."status" = 'active'
        AND c."status" = 'active'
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
      JOIN "platform"."company_memberships" cm
        ON cm."tenant_id" = bm."tenant_id"
       AND cm."company_id" = bm."company_id"
       AND cm."user_id" = bm."user_id"
       AND cm."id" = bm."company_membership_id"
      JOIN "platform"."tenant_memberships" tm
        ON tm."tenant_id" = cm."tenant_id"
       AND tm."user_id" = cm."user_id"
       AND tm."id" = cm."tenant_membership_id"
      JOIN "platform"."tenants" t ON t."id" = bm."tenant_id"
      JOIN "platform"."companies" c ON c."tenant_id" = bm."tenant_id" AND c."id" = bm."company_id"
      JOIN "platform"."branches" b
        ON b."tenant_id" = bm."tenant_id"
       AND b."company_id" = bm."company_id"
       AND b."id" = bm."branch_id"
      WHERE bm."user_id" = v_user_id
        AND bm."status" = 'active'
        AND cm."status" = 'active'
        AND tm."status" = 'active'
        AND t."status" = 'active'
        AND c."status" = 'active'
        AND b."status" = 'active'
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
      JOIN "platform"."tenant_memberships" tm
        ON tm."tenant_id" = ra."tenant_id"
       AND tm."user_id" = ra."user_id"
      JOIN "platform"."tenants" t ON t."id" = ra."tenant_id"
      JOIN "platform"."roles" r ON r."id" = ra."role_id"
      LEFT JOIN "platform"."companies" c
        ON c."tenant_id" = ra."tenant_id"
       AND c."id" = ra."company_id"
      LEFT JOIN "platform"."branches" b
        ON b."tenant_id" = ra."tenant_id"
       AND b."company_id" = ra."company_id"
       AND b."id" = ra."branch_id"
      WHERE ra."user_id" = v_user_id
        AND ra."status" = 'active'
        AND tm."status" = 'active'
        AND t."status" = 'active'
        AND r."status" = 'active'
        AND (ra."company_id" IS NULL OR c."status" = 'active')
        AND (ra."branch_id" IS NULL OR b."status" = 'active')
    ), '[]'::jsonb)
  ) INTO v_result;

  PERFORM set_config('app.current_auth_user_id', '', true);
  RETURN v_result;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.internal_lookup_provider', '', true);
    PERFORM set_config('app.internal_lookup_subject', '', true);
    PERFORM set_config('app.current_auth_user_id', '', true);
    RAISE;
END;
$$;

-- 6. Hardened `platform.accept_user_invitation(...)` with full acceptance-time revalidation
--    (target tenant/company/branch active, target role active, inviter STILL active &
--     authorised to invite and delegate every target role permission in scope, and no
--     silent un-suspension of an already-suspended tenant membership!)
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
  v_tenant_status "platform"."tenant_status";
  v_company_status "platform"."company_status";
  v_branch_status "platform"."branch_status";
  v_role RECORD;
  v_inviter RECORD;
  v_inviter_tm_status "platform"."membership_status";
  v_inviter_can_invite BOOLEAN := false;
  v_missing_delegation_count INT := 0;
  v_user_id UUID;
  v_user_status "platform"."user_status";
  v_existing_tm_status "platform"."membership_status";
  v_tm_id UUID;
  v_cm_id UUID;
  v_display TEXT;
  v_provider TEXT;
  v_subject TEXT;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVITATION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF p_provider IS NULL OR btrim(p_provider) <> 'supabase' OR p_subject IS NULL OR btrim(p_subject) = '' THEN
    RAISE EXCEPTION 'IDENTITY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_verified_email IS NULL OR btrim(p_verified_email) = '' THEN
    RAISE EXCEPTION 'VERIFIED_EMAIL_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  v_provider := btrim(p_provider);
  v_subject := btrim(p_subject);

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
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_EXPIRED' USING ERRCODE = 'P0001';
  END IF;

  -- Verified authoritative identity email MUST match invitation target email
  IF lower(btrim(v_inv."email")) <> lower(btrim(p_verified_email)) THEN
    PERFORM set_config('app.internal_invitation_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_IDENTITY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.internal_user_provisioning', 'allowed', true);
  PERFORM set_config('app.internal_privileged_tenant_id', v_inv."tenant_id"::text, true);
  PERFORM set_config('app.internal_lookup_provider', v_provider, true);
  PERFORM set_config('app.internal_lookup_subject', v_subject, true);

  -- 1. Revalidate target tenant, company & branch are STILL active (FOR SHARE prevents concurrent deactivation race)
  SELECT t."status"
    INTO v_tenant_status
  FROM "platform"."tenants" t
  WHERE t."id" = v_inv."tenant_id"
  FOR SHARE;

  IF NOT FOUND OR v_tenant_status <> 'active' THEN
    RAISE EXCEPTION 'INVITATION_ORGANISATION_INACTIVE' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv."company_id" IS NOT NULL THEN
    SELECT c."status"
      INTO v_company_status
    FROM "platform"."companies" c
    WHERE c."tenant_id" = v_inv."tenant_id"
      AND c."id" = v_inv."company_id"
    FOR SHARE;

    IF NOT FOUND OR v_company_status <> 'active' THEN
      RAISE EXCEPTION 'INVITATION_ORGANISATION_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_inv."branch_id" IS NOT NULL THEN
    SELECT b."status"
      INTO v_branch_status
    FROM "platform"."branches" b
    WHERE b."tenant_id" = v_inv."tenant_id"
      AND b."company_id" = v_inv."company_id"
      AND b."id" = v_inv."branch_id"
    FOR SHARE;

    IF NOT FOUND OR v_branch_status <> 'active' THEN
      RAISE EXCEPTION 'INVITATION_ORGANISATION_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 2. Revalidate target role is STILL active, non-platform, and belongs to this tenant (or system)
  SELECT r."id", r."tenant_id", r."scope_level", r."is_system", r."status"
    INTO v_role
  FROM "platform"."roles" r
  WHERE r."id" = v_inv."role_id";

  IF NOT FOUND
     OR v_role."status" <> 'active'
     OR v_role."scope_level" = 'platform'
     OR (v_role."is_system" = false AND v_role."tenant_id" <> v_inv."tenant_id") THEN
    RAISE EXCEPTION 'INVITATION_ROLE_INACTIVE' USING ERRCODE = 'P0001';
  END IF;

  -- 3. Revalidate inviter STILL has active account, active membership, and current delegation authority
  --    covering the target scope and every permission on the invited role!
  SELECT u."id", u."status", u."is_platform_admin"
    INTO v_inviter
  FROM "platform"."users" u
  WHERE u."id" = v_inv."invited_by_user_id";

  IF NOT FOUND OR v_inviter."status" <> 'active' THEN
    RAISE EXCEPTION 'INVITATION_INVITER_UNAUTHORIZED' USING ERRCODE = 'P0001';
  END IF;

  SELECT tm."status"
    INTO v_inviter_tm_status
  FROM "platform"."tenant_memberships" tm
  WHERE tm."tenant_id" = v_inv."tenant_id"
    AND tm."user_id" = v_inv."invited_by_user_id";

  IF NOT FOUND OR v_inviter_tm_status <> 'active' THEN
    RAISE EXCEPTION 'INVITATION_INVITER_UNAUTHORIZED' USING ERRCODE = 'P0001';
  END IF;

  IF v_inviter."is_platform_admin" = false THEN
    -- Compute inviter's live permissions from active role assignments covering the invitation's scope
    WITH inviter_effective_perms AS (
      SELECT DISTINCT p."id" AS permission_id, p."code" AS permission_code
      FROM "platform"."role_assignments" ra
      JOIN "platform"."roles" r ON r."id" = ra."role_id"
      JOIN "platform"."role_permissions" rp ON rp."role_id" = r."id"
      JOIN "platform"."permissions" p ON p."id" = rp."permission_id"
      WHERE ra."tenant_id" = v_inv."tenant_id"
        AND ra."user_id" = v_inv."invited_by_user_id"
        AND ra."status" = 'active'
        AND r."status" = 'active'
        AND (
          ra."scope_level" = 'tenant'
          OR (
            ra."scope_level" = 'company'
            AND v_inv."scope_level" IN ('company', 'branch')
            AND v_inv."company_id" IS NOT NULL
            AND ra."company_id" = v_inv."company_id"
            AND EXISTS (
              SELECT 1 FROM "platform"."company_memberships" cm
              WHERE cm."tenant_id" = v_inv."tenant_id"
                AND cm."company_id" = v_inv."company_id"
                AND cm."user_id" = v_inv."invited_by_user_id"
                AND cm."status" = 'active'
            )
          )
          OR (
            ra."scope_level" = 'branch'
            AND v_inv."scope_level" = 'branch'
            AND v_inv."company_id" IS NOT NULL
            AND v_inv."branch_id" IS NOT NULL
            AND ra."company_id" = v_inv."company_id"
            AND ra."branch_id" = v_inv."branch_id"
            AND EXISTS (
              SELECT 1 FROM "platform"."branch_memberships" bm
              WHERE bm."tenant_id" = v_inv."tenant_id"
                AND bm."company_id" = v_inv."company_id"
                AND bm."branch_id" = v_inv."branch_id"
                AND bm."user_id" = v_inv."invited_by_user_id"
                AND bm."status" = 'active'
            )
          )
        )
    )
    SELECT
      EXISTS (SELECT 1 FROM inviter_effective_perms WHERE permission_code = 'identity.user.invite'),
      (
        SELECT COUNT(*)::int
        FROM "platform"."role_permissions" target_rp
        WHERE target_rp."role_id" = v_inv."role_id"
          AND NOT EXISTS (
            SELECT 1 FROM inviter_effective_perms iep
            WHERE iep.permission_id = target_rp."permission_id"
          )
      )
    INTO v_inviter_can_invite, v_missing_delegation_count;

    IF NOT v_inviter_can_invite OR v_missing_delegation_count > 0 THEN
      RAISE EXCEPTION 'INVITATION_INVITER_UNAUTHORIZED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 4. Resolve or create internal user bound strictly to verified (provider, subject)
  SELECT ei."user_id"
    INTO v_user_id
  FROM "platform"."external_identities" ei
  WHERE ei."provider" = v_provider
    AND ei."subject" = v_subject;

  IF FOUND THEN
    SELECT u."status" INTO v_user_status FROM "platform"."users" u WHERE u."id" = v_user_id;
    IF v_user_status IN ('suspended', 'deactivated') THEN
      RAISE EXCEPTION 'USER_ACCOUNT_INACTIVE' USING ERRCODE = 'P0001';
    END IF;

    -- Prevent stale invitation from silently reactivating a suspended tenant membership
    SELECT tm."status"
      INTO v_existing_tm_status
    FROM "platform"."tenant_memberships" tm
    WHERE tm."tenant_id" = v_inv."tenant_id"
      AND tm."user_id" = v_user_id;

    IF FOUND AND v_existing_tm_status = 'suspended' THEN
      RAISE EXCEPTION 'TENANT_MEMBERSHIP_SUSPENDED' USING ERRCODE = 'P0001';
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
    VALUES (p_new_identity_id, v_user_id, v_provider, v_subject, lower(btrim(p_verified_email)), 'active', CURRENT_TIMESTAMP);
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
      v_subject,
      'user_invitation',
      v_inv."id"::text,
      'invitation.accepted',
      'success',
      COALESCE(NULLIF(btrim(p_correlation_id), ''), 'invitation-accept'),
      jsonb_build_object('roleId', v_inv."role_id", 'scopeLevel', v_inv."scope_level", 'invitedByUserId', v_inv."invited_by_user_id")
    );

  PERFORM set_config('app.internal_invitation_token_hash', '', true);
  PERFORM set_config('app.internal_user_provisioning', '', true);
  PERFORM set_config('app.internal_privileged_tenant_id', '', true);
  PERFORM set_config('app.internal_lookup_provider', '', true);
  PERFORM set_config('app.internal_lookup_subject', '', true);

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
    PERFORM set_config('app.internal_lookup_provider', '', true);
    PERFORM set_config('app.internal_lookup_subject', '', true);
    RAISE;
END;
$$;

-- 7. Controlled Platform-Admin Global User Lifecycle Function (FINDING-01)
--    Because direct `UPDATE` on `platform.users` is revoked from `erp_app_runtime`,
--    ONLY verified active `is_platform_admin = true` actors can globally suspend or
--    reactivate a user across tenants, while preserving per-tenant last-admin locks!
CREATE OR REPLACE FUNCTION "platform"."set_global_user_status"(
  p_actor_user_id UUID,
  p_actor_subject TEXT,
  p_target_user_id UUID,
  p_next_status "platform"."user_status",
  p_reason TEXT,
  p_correlation_id TEXT,
  p_audit_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, platform, audit
AS $$
DECLARE
  v_actor RECORD;
  v_target RECORD;
  v_tenant_id UUID;
  v_other_admins INT;
  v_updated RECORD;
BEGIN
  IF p_next_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'INVALID_GLOBAL_USER_STATUS' USING ERRCODE = 'P0001';
  END IF;

  IF p_actor_user_id IS NULL OR p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF p_actor_user_id = p_target_user_id THEN
    RAISE EXCEPTION 'SELF_SUSPENSION_PROHIBITED' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.internal_user_provisioning', 'allowed', true);
  PERFORM set_config('app.internal_platform_admin_op', 'allowed', true);

  -- Verify actor is an active global Platform Super Administrator
  SELECT u."id", u."status", u."is_platform_admin"
    INTO v_actor
  FROM "platform"."users" u
  WHERE u."id" = p_actor_user_id;

  IF NOT FOUND OR v_actor."status" <> 'active' OR v_actor."is_platform_admin" = false THEN
    RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- Lock target user row
  SELECT u."id", u."display_name", u."primary_email", u."locale", u."timezone", u."status", u."version", u."created_at", u."updated_at"
    INTO v_target
  FROM "platform"."users" u
  WHERE u."id" = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  -- When globally suspending, lock EVERY active tenant where target holds tenant-admin
  -- authority (deterministic UUID order prevents deadlocks) and verify another active admin remains!
  IF p_next_status = 'suspended' THEN
    FOR v_tenant_id IN
      SELECT DISTINCT t."id"
      FROM "platform"."tenants" t
      JOIN "platform"."tenant_memberships" tm
        ON tm."tenant_id" = t."id"
       AND tm."user_id" = p_target_user_id
       AND tm."status" = 'active'
      JOIN "platform"."role_assignments" ra
        ON ra."tenant_id" = t."id"
       AND ra."user_id" = p_target_user_id
       AND ra."status" = 'active'
       AND ra."scope_level" = 'tenant'
      JOIN "platform"."roles" r
        ON r."id" = ra."role_id"
       AND r."status" = 'active'
       AND r."code" = 'tenant_admin'
       AND r."is_system" = true
      WHERE t."status" = 'active'
      ORDER BY t."id"
    LOOP
      PERFORM 1 FROM "platform"."tenants" t WHERE t."id" = v_tenant_id FOR UPDATE;

      SELECT COUNT(DISTINCT ra."user_id")::int
        INTO v_other_admins
      FROM "platform"."role_assignments" ra
      JOIN "platform"."roles" r
        ON r."id" = ra."role_id"
       AND r."status" = 'active'
       AND r."code" = 'tenant_admin'
       AND r."is_system" = true
      JOIN "platform"."tenant_memberships" tm
        ON tm."tenant_id" = ra."tenant_id"
       AND tm."user_id" = ra."user_id"
       AND tm."status" = 'active'
      JOIN "platform"."users" u
        ON u."id" = ra."user_id"
       AND u."status" = 'active'
      WHERE ra."tenant_id" = v_tenant_id
        AND ra."scope_level" = 'tenant'
        AND ra."status" = 'active'
        AND ra."user_id" <> p_target_user_id;

      IF v_other_admins < 1 THEN
        RAISE EXCEPTION 'LAST_TENANT_ADMIN_LOCKOUT_PREVENTED' USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END IF;

  UPDATE "platform"."users"
     SET "status" = p_next_status,
         "updated_at" = CURRENT_TIMESTAMP,
         "version" = "version" + 1
   WHERE "id" = p_target_user_id
   RETURNING "id", "display_name", "primary_email", "locale", "timezone", "status", "version", "created_at", "updated_at"
   INTO v_updated;

  INSERT INTO "audit"."security_events"
    ("id", "tenant_id", "company_id", "branch_id", "actor_user_id", "actor_subject", "target_type", "target_id", "action", "outcome", "correlation_id", "reason", "metadata")
  VALUES
    (
      p_audit_event_id,
      NULL,
      NULL,
      NULL,
      p_actor_user_id,
      NULLIF(btrim(COALESCE(p_actor_subject, '')), ''),
      'user',
      p_target_user_id::text,
      CASE WHEN p_next_status = 'suspended' THEN 'user.global_suspended' ELSE 'user.global_activated' END,
      'success',
      COALESCE(NULLIF(btrim(p_correlation_id), ''), 'global-user-lifecycle'),
      p_reason,
      jsonb_build_object('previousStatus', v_target."status", 'newStatus', v_updated."status", 'scope', 'global')
    );

  PERFORM set_config('app.internal_user_provisioning', '', true);
  PERFORM set_config('app.internal_platform_admin_op', '', true);

  RETURN jsonb_build_object(
    'id', v_updated."id",
    'displayName', v_updated."display_name",
    'primaryEmail', v_updated."primary_email",
    'locale', v_updated."locale",
    'timezone', v_updated."timezone",
    'status', v_updated."status",
    'version', v_updated."version",
    'createdAt', v_updated."created_at",
    'updatedAt', v_updated."updated_at"
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.internal_user_provisioning', '', true);
    PERFORM set_config('app.internal_platform_admin_op', '', true);
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION "platform"."set_global_user_status"(UUID, TEXT, UUID, "platform"."user_status", TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "platform"."set_global_user_status"(UUID, TEXT, UUID, "platform"."user_status", TEXT, TEXT, UUID) TO erp_app_runtime;

-- Re-verify PUBLIC/anon/authenticated have zero EXECUTE on SECURITY DEFINER functions & zero schema grants
DO $$
DECLARE
  v_schema text;
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION "platform"."resolve_user_memberships"(TEXT, TEXT) FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON FUNCTION "platform"."accept_user_invitation"(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, UUID, UUID, UUID) FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON FUNCTION "platform"."set_global_user_status"(UUID, TEXT, UUID, "platform"."user_status", TEXT, TEXT, UUID) FROM %I', v_role);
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
