BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';

-- No enrolment on migration. Like local_receipt_corrections, only the installer can
-- opt in the two disposable profiles. Replacing the approved policy ends enrolment.
CREATE TABLE config.local_ticket_source_policies(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, policy_id uuid NOT NULL,
 db_name text NOT NULL, enabled_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 PRIMARY KEY(tenant_id,company_id,policy_id),
 FOREIGN KEY(tenant_id,company_id,policy_id) REFERENCES config.accounting_policy_versions(tenant_id,company_id,id)
 ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK ((tenant_id,company_id,db_name) IN (
 ('01937000-0000-7000-8000-000000000001'::uuid,'01937000-0000-7000-8001-000000000001'::uuid,'erp_phase07_browser'),
 ('019b4a00-0faa-7000-8000-000000004868'::uuid,'019b4a00-0faa-7000-8001-000000004868'::uuid,'seri_bd_development')))
);
ALTER TABLE config.local_ticket_source_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.local_ticket_source_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY rehearsal_source_policy ON config.local_ticket_source_policies TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND db_name=current_database())
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND db_name=current_database());
REVOKE ALL ON config.local_ticket_source_policies FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.local_source_links(t uuid,c uuid,policy uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT accounting.journal_company_scope(t,c) AND EXISTS (
  SELECT FROM config.local_ticket_source_policies l JOIN config.accounting_policy_versions v
   ON (v.tenant_id,v.company_id,v.id)=(l.tenant_id,l.company_id,l.policy_id)
  WHERE (l.tenant_id,l.company_id,l.policy_id,l.db_name)=(t,c,policy,current_database())
   AND v.status='approved' AND v.policy_payload#>'{ticketDirectSaleV1,enabled}'='true'::jsonb
   AND v.professional_approval_ref=CASE l.db_name WHEN 'erp_phase07_browser' THEN 'DISPOSABLE-BROWSER-FIXTURE'
      WHEN 'seri_bd_development' THEN 'BD-4868-SYNTHETIC-POSTING' END)
$$;

-- The selected supplier UUID is the only input. Explicit approved bindings always win.
-- Never infer a supplier from an account, a display name, or another booking.
-- Retain inactive links for the existing source lock and historical corrections.
CREATE FUNCTION travel.resolved_ticket_sources(t uuid,c uuid,policy uuid,approved jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT accounting.journal_company_scope(t,c) THEN NULL
 WHEN jsonb_typeof(approved)='object' AND travel.local_source_links(t,c,policy) THEN
  coalesce((SELECT jsonb_object_agg(s.id::text,jsonb_build_object(
    'supplierId',p.id,'reference','confirmed_ticket_digest_v1'))
   FROM travel.ticket_master_entries s JOIN travel.ticket_parties p
    ON (p.tenant_id,p.company_id,p.kind)=(s.tenant_id,s.company_id,'supplier') AND p.id::text=s.details->>'supplierId'
   WHERE (s.tenant_id,s.company_id,s.kind)=(t,c,'source') AND NOT approved ? s.id::text),'{}'::jsonb) || approved
 ELSE approved END
$$;

-- Compute only the source status, without sending payables or supplier identities to sales staff.
CREATE FUNCTION travel.ticket_source_readiness(t uuid,c uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
 v config.accounting_policy_versions%ROWTYPE;
 today date;
 rules jsonb;
 states jsonb;
 enabled boolean;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) THEN RETURN '{}'::jsonb; END IF;
 SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date INTO STRICT today
 FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c);
 SELECT * INTO v FROM config.accounting_policy_versions p
 WHERE (p.tenant_id,p.company_id,p.status)=(t,c,'approved')
   AND today BETWEEN p.effective_from AND coalesce(p.effective_to,'infinity'::date);
 enabled:=coalesce(v.policy_payload#>'{ticketDirectSaleV1,enabled}'='true'::jsonb,false);
 IF NOT enabled AND NOT EXISTS (SELECT FROM config.accounting_policy_versions p
   WHERE (p.tenant_id,p.company_id)=(t,c) AND p.status IN ('approved','superseded')
    AND p.policy_payload ? 'ticketDirectSaleV1') THEN RETURN '{}'::jsonb; END IF;
 rules:=travel.resolved_ticket_sources(t,c,v.id,v.policy_payload#>'{ticketDirectSaleV1,sources}');
 SELECT jsonb_object_agg(s.id::text,CASE
   WHEN NOT s.active THEN 'inactive'
   WHEN NOT enabled THEN 'policy'
   WHEN s.details ? 'supplierId' AND rules ? s.id::text
     AND s.details->>'supplierId' IS DISTINCT FROM rules->s.id::text->>'supplierId' THEN 'conflict'
   WHEN NOT (s.details ? 'supplierId') AND NOT coalesce(rules ? s.id::text,false) THEN 'unlinked'
   WHEN p.active IS DISTINCT FROM true THEN 'inactive'
   WHEN rules->s.id::text->>'reference' IS DISTINCT FROM 'confirmed_ticket_digest_v1'
     OR rules->s.id::text->>'supplierId' IS DISTINCT FROM p.id::text THEN 'pending'
   WHEN NOT EXISTS (SELECT FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,travel.party_account(t,c,p.id,p.kind,today))
      AND a.status='active' AND a.is_posting_account AND a.normal_balance='credit' AND a.classification='liability'
      AND today BETWEEN coalesce(a.effective_from,'-infinity'::date) AND coalesce(a.effective_to,'infinity'::date)) THEN 'payable'
   ELSE 'ready' END) INTO states
 FROM travel.ticket_master_entries s LEFT JOIN travel.ticket_parties p
  ON (p.tenant_id,p.company_id,p.kind)=(t,c,'supplier')
    AND p.id::text=coalesce(rules->s.id::text->>'supplierId',s.details->>'supplierId')
 WHERE (s.tenant_id,s.company_id,s.kind)=(t,c,'source');
 RETURN jsonb_build_object('sourcePosting',coalesce(states,'{}'::jsonb),
   'autoLinkSources',travel.local_source_links(t,c,v.id));
END $$;
REVOKE ALL ON FUNCTION travel.local_source_links(uuid,uuid,uuid),
 travel.resolved_ticket_sources(uuid,uuid,uuid,jsonb),travel.ticket_source_readiness(uuid,uuid)
 FROM PUBLIC,erp_app_runtime;

-- Bind every downstream consumer to the same policy ID and the same rule set.
-- Fail the migration if the installed function definitions drift.
DO $patch$
DECLARE target regprocedure; old_fragment text; new_fragment text; body text; expected integer;
BEGIN
 FOR target,old_fragment,new_fragment,expected IN VALUES
 ('travel.supplier_rules'::regproc,$a$v.policy_payload#>'{ticketDirectSaleV1,sources}'$a$,
 $b$travel.resolved_ticket_sources(t,c,v.id,v.policy_payload#>'{ticketDirectSaleV1,sources}')$b$,1),
 ('accounting.confirmed_sale_policy'::regproc,$a$  IF source_id IS NULL OR NOT EXISTS ($a$,
 $b$  terms:=jsonb_set(terms,'{sources}',coalesce(travel.resolved_ticket_sources(t,c,p.id,terms->'sources'),'{}'::jsonb));
  IF source_id IS NULL OR NOT EXISTS ($b$,1),
 ('travel.ticket_prepare'::regproc,$a$policy.policy_payload#>'{ticketDirectSaleV1,sources}'$a$,
 $b$travel.resolved_ticket_sources(t,c,policy.id,policy.policy_payload#>'{ticketDirectSaleV1,sources}')$b$,1),
 ('travel.receipt_source_plan'::regproc,$a$SELECT policy_payload#>'{ticketDirectSaleV1,sources}' INTO STRICT parties$a$,
 $b$SELECT travel.resolved_ticket_sources(t,c,policy,policy_payload#>'{ticketDirectSaleV1,sources}') INTO STRICT parties$b$,1),
 ('travel.purchase_target'::regproc,$a$v.policy_payload#>'{ticketDirectSaleV1,sources}'$a$,
 $b$travel.resolved_ticket_sources(t,c,v.id,v.policy_payload#>'{ticketDirectSaleV1,sources}')$b$,2),
 ('travel.ticket_service_policy'::regproc,$a$v.policy_payload#>'{ticketDirectSaleV1,sources}'$a$,
 $b$travel.resolved_ticket_sources(t,c,v.id,v.policy_payload#>'{ticketDirectSaleV1,sources}')$b$,1),
 ('travel.receipt_adjustment_policy'::regproc,$a$v.policy_payload#>'{ticketDirectSaleV1,sources}'$a$,
 $b$travel.resolved_ticket_sources(t,c,v.id,v.policy_payload#>'{ticketDirectSaleV1,sources}')$b$,1),
 ('travel.ticketing_read'::regproc,$a$    IF input->>'supplierDirectory'='true' THEN$a$,
 $b$    IF input->>'supplierDirectory'='true' OR input='{}'::jsonb THEN
      result:=result||travel.ticket_source_readiness(platform.current_tenant_id(),platform.current_company_id());
    END IF;
    IF input->>'supplierDirectory'='true' THEN$b$,1)
 LOOP
  body:=pg_get_functiondef(target);
  IF (length(body)-length(replace(body,old_fragment,'')))<>length(old_fragment)*expected THEN
   RAISE EXCEPTION 'Unexpected source mapping definition for %',target;
  END IF;
  EXECUTE replace(body,old_fragment,new_fragment);
 END LOOP;
END $patch$;
COMMIT;
