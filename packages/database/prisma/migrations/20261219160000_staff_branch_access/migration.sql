BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='40s';

-- The existing section_record_keys and ticket gateways run with the migrator's
-- forced RLS. They may only consult the current actor's own membership history.
CREATE POLICY branch_memberships_actor_read ON platform.branch_memberships
  FOR SELECT TO erp_migrator USING (
    accounting.journal_company_scope(tenant_id,company_id)
    AND user_id=platform.current_actor_id()
  );

-- NULL preserves company-wide users. An empty set of active assignments is
-- intentionally different from no membership history.
CREATE FUNCTION platform.staff_branch_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN platform.current_actor_id() IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'company'
      OR platform.current_company_id() IS NULL OR platform.current_tenant_id() IS NULL THEN '{}'::uuid[]
    WHEN count(*)=0 THEN NULL
    ELSE coalesce(array_agg(m.branch_id ORDER BY m.branch_id)
      FILTER (WHERE m.status='active' AND b.status='active'),'{}'::uuid[]) END
  FROM platform.branch_memberships m LEFT JOIN platform.branches b
    ON (b.tenant_id,b.company_id,b.id)=(m.tenant_id,m.company_id,m.branch_id)
  WHERE (m.tenant_id,m.company_id,m.user_id)=
    (platform.current_tenant_id(),platform.current_company_id(),platform.current_actor_id())
$$;
REVOKE ALL ON FUNCTION platform.staff_branch_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_branch_ids() TO erp_app_runtime;

CREATE FUNCTION travel.staff_sale_in_branch(sale_id uuid, allowed uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
   SELECT 1 FROM travel.ticket_documents d JOIN travel.ticket_revisions r
     ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
   WHERE (d.tenant_id,d.company_id,d.id,d.kind)=(platform.current_tenant_id(),platform.current_company_id(),sale_id,'sale')
     AND r.draft->>'branchId'=ANY(allowed::text[])
 )
$$;
REVOKE ALL ON FUNCTION travel.staff_sale_in_branch(uuid,uuid[]) FROM PUBLIC,erp_app_runtime;

-- Only return contacts with a sale in the active branches. Agent entries
-- created as shared master records and never used are available for first use.
CREATE FUNCTION travel.staff_customer_allowed(party_id uuid, allowed uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT allowed IS NULL OR (cardinality(allowed)>0 AND (
   EXISTS (SELECT 1 FROM travel.ticket_documents d
     WHERE (d.tenant_id,d.company_id,d.customer_id,d.kind)=(platform.current_tenant_id(),platform.current_company_id(),party_id,'sale')
     AND travel.staff_sale_in_branch(d.id,allowed))
   OR (EXISTS (SELECT 1 FROM travel.ticket_parties p
     WHERE (p.tenant_id,p.company_id,p.id,p.kind)=(platform.current_tenant_id(),platform.current_company_id(),party_id,'agent'))
     AND NOT EXISTS (SELECT 1 FROM travel.ticket_documents d
       WHERE (d.tenant_id,d.company_id,d.customer_id,d.kind)=(platform.current_tenant_id(),platform.current_company_id(),party_id,'sale')))
 ))
$$;
REVOKE ALL ON FUNCTION travel.staff_customer_allowed(uuid,uuid[]) FROM PUBLIC,erp_app_runtime;

-- Add a narrowing predicate to the existing overload used for both detail and
-- register queries. Leave the existing role, preparer and approval checks intact.
CREATE OR REPLACE FUNCTION travel.ticket_visible(d travel.ticket_documents, subject text, supervise boolean, approve boolean, post boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT accounting.journal_company_scope(d.tenant_id,d.company_id)
    AND (platform.staff_branch_ids() IS NULL OR travel.staff_sale_in_branch(
      CASE WHEN d.kind='receipt' THEN d.plan_sale_id ELSE d.id END, platform.staff_branch_ids()))
    AND (
    d.prepared_by=platform.current_actor_id()
    OR (d.kind='sale' AND coalesce(supervise,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.supervise_sales')))
    OR (d.kind='supplier_payment' AND d.status='posted'
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.correct')
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.pay_company_items'))
    OR ((d.status='submitted' OR d.approved_by=platform.current_actor_id())
      AND coalesce(approve,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.approve')))
    OR (d.executor_id=platform.current_actor_id() AND d.status IN ('approved','posted')
      AND coalesce(post,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.post'))))
$$;

-- Fail migration if an expected gateway has changed. Keep all prior posting
-- and audit controls, including the original idempotency checks.
DO $migration$
DECLARE
  old_definition text;
  changed text;
  marker text;
BEGIN
  old_definition:=pg_get_functiondef('travel.ticketing_read(text,text,text,uuid,jsonb)'::regprocedure);
  marker:='RETURN result;';
  changed:=replace(old_definition,marker,$read$
    IF view_name='lookups' AND platform.staff_branch_ids() IS NOT NULL THEN
      result:= (result-'supplierSources'-'supplierAccount') || jsonb_build_object(
        'branches',coalesce((SELECT jsonb_agg(b ORDER BY b->>'code') FROM jsonb_array_elements(result->'branches') b
          WHERE b->>'id'=ANY(platform.staff_branch_ids()::text[])),'[]'::jsonb),
        'customers',coalesce((SELECT jsonb_agg(p-'creditLimit'-'outstanding'-'overdue'-'availableCredit'-'applicableCredits' ORDER BY p->>'name')
          FROM jsonb_array_elements(result->'customers') p
          WHERE travel.staff_customer_allowed((p->>'id')::uuid,platform.staff_branch_ids())),'[]'::jsonb),
        'suppliers','[]'::jsonb);
    END IF;
    RETURN result;
  $read$);
  IF changed=old_definition THEN RAISE EXCEPTION 'Unexpected lookup gateway'; END IF;
  EXECUTE changed;

  old_definition:=pg_get_functiondef('travel.cash_customer_matches(text,text,text,text)'::regprocedure);
  marker:='AND (directory OR p.active)';
  changed:=replace(old_definition,marker,marker||' AND travel.staff_customer_allowed(p.id,platform.staff_branch_ids())');
  IF changed=old_definition THEN RAISE EXCEPTION 'Unexpected customer gateway'; END IF;
  EXECUTE changed;

  old_definition:=pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
  marker:='PERFORM accounting.lock_journal_company(t,c,true);';
  changed:=replace(old_definition,marker,marker||$write$
    IF platform.staff_branch_ids() IS NOT NULL AND action_name IN ('create','revise','correct-receipt') THEN
      IF (input#>>'{draft,kind}'='sale'
          AND input#>>'{draft,branchId}'=ANY(platform.staff_branch_ids()::text[])
          AND (requested IS NULL OR travel.staff_sale_in_branch(requested,platform.staff_branch_ids()))
          AND (travel.staff_customer_allowed((input#>>'{draft,customerId}')::uuid,platform.staff_branch_ids())
            OR EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id,p.kind) =
              (t,c,(input#>>'{draft,customerId}')::uuid,'direct') AND p.xmin=pg_current_xact_id()::text::xid))
        ) IS NOT TRUE THEN
        RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
      END IF;
    END IF;
  $write$);
  IF changed=old_definition THEN RAISE EXCEPTION 'Unexpected ticket command gateway'; END IF;
  EXECUTE changed;
END $migration$;
COMMIT;
