-- Reuse statement plans for high-frequency SQL expressions, following
-- 20261221122000_branch_lookup_plans. Re-evaluate the original SELECT on every
-- invocation, including all membership, scope and permission checks. Preserve
-- function signatures, execution rights, volatility, search paths and ACLs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION accounting.journal_company_scope(t uuid, c uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  RETURN (
  SELECT (platform.current_scope_level() = 'company'
      AND platform.current_tenant_id() = t AND platform.current_company_id() = c) IS TRUE
  );
END;
$$;

CREATE OR REPLACE FUNCTION accounting.workflow_actor_has(t uuid, c uuid, actor uuid, subject text, permission text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  RETURN (
  WITH resolved AS (SELECT platform.resolve_user_memberships('supabase',subject) AS claims)
  SELECT coalesce((claims->'user'->>'id')::uuid=actor AND claims->'user'->>'status'='active'
    AND claims->'user'->>'identityStatus'='active'
    AND EXISTS (SELECT 1 FROM platform.companies WHERE tenant_id=t AND id=c AND status='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'tenantMemberships') memberships(m)
      WHERE (m->>'tenantId')::uuid=t AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'roleAssignments') assignments(a)
      WHERE (a->>'tenantId')::uuid=t AND a->>'status'='active' AND a->'permissions' ? permission
        AND (a->>'scopeLevel'='tenant' OR (a->>'scopeLevel'='company' AND (a->>'companyId')::uuid=c
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') memberships(m)
            WHERE (m->>'tenantId')::uuid=t AND (m->>'companyId')::uuid=c
              AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')))),false)
  FROM resolved
  );
END;
$$;

CREATE OR REPLACE FUNCTION accounting.journal_uuid_v7()
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  RETURN (
  SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
    || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid
  );
END;
$$;

CREATE OR REPLACE FUNCTION accounting.journal_effect_projection(
  branch uuid, reversal uuid, day date, year_id uuid, period_id uuid, policy_id uuid,
  currency text, minor_units integer, rounding config.monetary_rounding_mode, lines accounting.journal_lines[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  RETURN (
  SELECT jsonb_build_object(
    'branchId', branch, 'reversesId', reversal, 'accountingDate', to_char(day,'YYYY-MM-DD'),
    'financialYearId', year_id, 'periodId', period_id, 'policyVersionId', policy_id,
    'baseCurrency', currency, 'baseMinorUnits', minor_units, 'roundingMode', rounding,
    'lines', (SELECT jsonb_agg((to_jsonb(l) - ARRAY['id','tenant_id','company_id','journal_id','rate_date'])
        || jsonb_build_object('rate_date',to_char(l.rate_date,'YYYY-MM-DD')) ORDER BY l.line_number)
      FROM unnest(lines) l))
  );
END;
$$;

COMMIT;
