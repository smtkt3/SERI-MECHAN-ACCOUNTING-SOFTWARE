-- Reuse common joins within a single call. Keep live identity lookup, status
-- checks, security context, forced RLS, privileges and cleanup unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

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

  -- Each result set needs the same RLS-filtered tenant and company rows.
  -- Compute them once within this SELECT only, using its live snapshot.
  WITH user_tenants AS MATERIALIZED (
    SELECT tm."id", tm."user_id", tm."tenant_id", tm."status",
           t."code", t."name", t."status" AS tenant_status
    FROM "platform"."tenant_memberships" tm
    JOIN "platform"."tenants" t ON t."id" = tm."tenant_id"
    WHERE tm."user_id" = v_user_id
  ), active_companies AS MATERIALIZED (
    SELECT cm."id", cm."user_id", cm."tenant_id", cm."company_id", cm."status",
           c."code", c."legal_name", c."status" AS company_status, c."base_currency"
    FROM "platform"."company_memberships" cm
    JOIN user_tenants tm
      ON tm."tenant_id" = cm."tenant_id"
     AND tm."user_id" = cm."user_id"
     AND tm."id" = cm."tenant_membership_id"
    JOIN "platform"."companies" c ON c."tenant_id" = cm."tenant_id" AND c."id" = cm."company_id"
    WHERE cm."user_id" = v_user_id
      AND cm."status" = 'active'
      AND tm."status" = 'active'
      AND tm.tenant_status = 'active'
      AND c."status" = 'active'
  )
  SELECT jsonb_build_object(
    'user', v_user_json,
    'tenantMemberships', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'membershipId', tm."id",
        'tenantId', tm."tenant_id",
        'tenantCode', tm."code",
        'tenantName', tm."name",
        'tenantStatus', tm.tenant_status,
        'membershipStatus', tm."status"
      ) ORDER BY tm."code")
      FROM user_tenants tm
    ), '[]'::jsonb),
    'companyMemberships', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'membershipId', cm."id",
        'tenantId', cm."tenant_id",
        'companyId', cm."company_id",
        'companyCode', cm."code",
        'companyLegalName', cm."legal_name",
        'companyStatus', cm.company_status,
        'baseCurrency', btrim(cm."base_currency"),
        'membershipStatus', cm."status"
      ) ORDER BY cm."code")
      FROM active_companies cm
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
      JOIN active_companies cm
        ON cm."tenant_id" = bm."tenant_id"
       AND cm."company_id" = bm."company_id"
       AND cm."user_id" = bm."user_id"
       AND cm."id" = bm."company_membership_id"
      JOIN "platform"."branches" b
        ON b."tenant_id" = bm."tenant_id"
       AND b."company_id" = bm."company_id"
       AND b."id" = bm."branch_id"
      WHERE bm."user_id" = v_user_id
        AND bm."status" = 'active'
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
      JOIN user_tenants tm
        ON tm."tenant_id" = ra."tenant_id"
       AND tm."user_id" = ra."user_id"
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
        AND tm.tenant_status = 'active'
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

COMMIT;
