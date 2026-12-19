BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- Keep the reference account in the source directory distinct from the GL
-- control used by both ticket costs and supplier payments.
CREATE FUNCTION travel.supplier_control(t uuid,c uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('id',a.id,'code',a.code,'name',a.name)
  FROM accounting.control_account_mappings m
  JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(m.tenant_id,m.company_id,m.account_id)
  JOIN platform.companies co ON (co.tenant_id,co.id)=(m.tenant_id,m.company_id)
  WHERE accounting.journal_company_scope(t,c)
    AND (m.tenant_id,m.company_id,m.purpose,m.scope_qualifier,m.status)=(t,c,'trade_payables','default','active')
    AND a.status='active' AND a.classification='liability' AND a.normal_balance='credit'
    AND a.is_posting_account AND a.is_control_account
    AND (transaction_timestamp() AT TIME ZONE co.timezone)::date
      BETWEEN coalesce(a.effective_from,'-infinity'::date) AND coalesce(a.effective_to,'infinity'::date)
$$;
REVOKE ALL ON FUNCTION travel.supplier_control(uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Read the effective ADR-032 binding. A directory edit never grants posting
-- authority, amends an approved policy, or moves a historical payable.
CREATE FUNCTION travel.supplier_rules(t uuid,c uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT v.policy_payload#>'{ticketDirectSaleV1,sources}'
  FROM config.accounting_policy_versions v
  JOIN platform.companies co ON (co.tenant_id,co.id)=(v.tenant_id,v.company_id)
  WHERE accounting.journal_company_scope(t,c) AND (v.tenant_id,v.company_id)=(t,c)
    AND v.status='approved' AND v.policy_payload#>'{ticketDirectSaleV1,enabled}'='true'::jsonb
    AND (transaction_timestamp() AT TIME ZONE co.timezone)::date
      BETWEEN v.effective_from AND coalesce(v.effective_to,'infinity'::date)
$$;
REVOKE ALL ON FUNCTION travel.supplier_rules(uuid,uuid) FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE target regprocedure;
  original text;
  revised text;
  definition text;
BEGIN
  FOR target,original,revised IN VALUES
  ('travel.ticket_master(text,text,text,text,jsonb)'::regprocedure,
   $old$WHEN 'source' THEN ARRAY['accountId']$old$,
   $new$WHEN 'source' THEN ARRAY['accountId','supplierId']$new$),
  ('travel.ticket_master(text,text,text,text,jsonb)'::regprocedure,
   $old$  IF entry_details ? 'sectorId' THEN$old$,
   $new$  IF entry_kind='source' THEN
    -- Older and routine clients can change a name without losing the link.
    IF NOT (entry_details ? 'supplierId') AND entry.details ? 'supplierId' THEN
      entry_details := entry_details || jsonb_build_object('supplierId',entry.details->'supplierId');
    END IF;
    IF entry_details ? 'supplierId' AND
      (entry_details->>'supplierId' IS NULL OR entry_details->>'supplierId' IS DISTINCT FROM entry.details->>'supplierId') THEN
      IF routine OR accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') IS NOT TRUE THEN
        RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM travel.ticket_parties p
        WHERE (p.tenant_id,p.company_id,p.id,p.kind,p.active)=(t,c,(entry_details->>'supplierId')::uuid,'supplier',true)
        FOR SHARE) THEN
        RAISE EXCEPTION 'TICKET_SUPPLIER_INELIGIBLE' USING ERRCODE='22023';
      END IF;
      IF travel.supplier_control(t,c) IS NULL THEN
        RAISE EXCEPTION 'TICKET_PAYABLE_MISSING' USING ERRCODE='22023';
      END IF;
      IF travel.supplier_rules(t,c) ? (entry.id::text)
         AND travel.supplier_rules(t,c)->(entry.id::text)->>'supplierId' IS DISTINCT FROM entry_details->>'supplierId' THEN
        RAISE EXCEPTION 'TICKET_SOURCE_SUPPLIER_LOCKED' USING ERRCODE='22023';
      END IF;
    END IF;
  END IF;
  IF entry_details ? 'sectorId' THEN$new$),
  ('travel.ticketing_read(text,text,text,uuid,jsonb)'::regprocedure,
   $old$  RETURN result;$old$,
   $new$  IF view_name='lookups' THEN
    result := result || jsonb_build_object('supplierAccount',
      travel.supplier_control(platform.current_tenant_id(),platform.current_company_id()));
    IF input->>'supplierDirectory'='true' THEN
      WITH rules AS MATERIALIZED (
        SELECT platform.current_tenant_id() AS t, platform.current_company_id() AS c,
          travel.supplier_rules(platform.current_tenant_id(),platform.current_company_id()) AS sources
      )
      SELECT result || jsonb_build_object('supplierSources',coalesce(jsonb_agg(
        jsonb_build_object('id',s.id,'name',s.name,'supplierId',p.id,'supplierName',p.name,
          'active',s.active AND p.active,
          'approved',coalesce(r.sources->(s.id::text)->>'reference'='confirmed_ticket_digest_v1',false))
        ORDER BY s.name,s.id),'[]'::jsonb)) INTO result
      FROM rules r JOIN travel.ticket_master_entries s ON (s.tenant_id,s.company_id,s.kind)=(r.t,r.c,'source')
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.kind)=(r.t,r.c,'supplier')
        AND p.id::text=coalesce(r.sources->(s.id::text)->>'supplierId',s.details->>'supplierId');
    END IF;
  END IF;
  RETURN result;$new$)
  LOOP
    definition := pg_get_functiondef(target);
    IF strpos(definition,original)=0 OR
       strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected supplier directory function definition for %',target;
    END IF;
    EXECUTE replace(definition,original,revised);
  END LOOP;
END $migration$;
COMMIT;
