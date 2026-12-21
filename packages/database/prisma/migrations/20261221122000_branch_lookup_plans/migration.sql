BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- The dashboard reads these predicates repeatedly through forced RLS. Let
-- PL/pgSQL reuse the plans for the two lookups, never the results or scope.
-- Keep both existing ACLs, execution roles, search paths and volatility.
CREATE OR REPLACE FUNCTION platform.staff_branch_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  allowed uuid[];
BEGIN
  IF actor IS NULL OR tenant IS NULL OR company IS NULL
     OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN
    RETURN '{}'::uuid[];
  END IF;

  -- No history means company access. An inactive assignment must never
  -- turn back into company access when the last branch is removed.
  SELECT CASE WHEN count(*)=0 THEN NULL
    ELSE coalesce(array_agg(m.branch_id ORDER BY m.branch_id)
      FILTER (WHERE m.status='active' AND b.status='active'),'{}'::uuid[]) END
    INTO allowed
  FROM platform.branch_memberships m LEFT JOIN platform.branches b
    ON (b.tenant_id,b.company_id,b.id)=(m.tenant_id,m.company_id,m.branch_id)
  WHERE (m.tenant_id,m.company_id,m.user_id)=(tenant,company,actor);
  RETURN allowed;
END;
$$;

-- Remain VOLATILE so INSERT ... RETURNING can see the ownership just
-- recorded by the stamping trigger. Never trust a supplied branch alone.
CREATE OR REPLACE FUNCTION platform.record_in_branch(f text,k uuid,b uuid,shared boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  matches_branch boolean;
BEGIN
  IF b IS DISTINCT FROM platform.operating_branch() THEN
    RETURN false;
  END IF;
  SELECT r.branch_id=b INTO matches_branch
  FROM platform.record_branches r
  WHERE (r.tenant_id,r.company_id,r.family,r.record_id)=
    (platform.current_tenant_id(),platform.current_company_id(),f,k);
  RETURN coalesce(matches_branch,shared);
END;
$$;

COMMIT;
