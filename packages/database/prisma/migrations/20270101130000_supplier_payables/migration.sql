BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '70s';

-- Only the authenticated, company-scoped ticket gateway can create and audit
-- a supplier payable. The runtime role gets no new table or function grants.
CREATE POLICY supplier_payable_insert ON accounting.accounts FOR INSERT TO erp_migrator
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id)
   AND current_setting('app.journal_gateway',true)='on'
   AND current_setting('app.supplier_payable_id',true)=id::text
   AND classification='liability' AND reporting_subcategory='current_liability'
   AND normal_balance='credit' AND is_posting_account AND NOT is_control_account
   AND NOT is_contra AND NOT has_posted_activity AND status='active'
   AND account_subtype IS NULL AND code ~ '^2[0-9]{7}$');
CREATE POLICY supplier_payable_audit ON audit.financial_configuration_events FOR INSERT TO erp_migrator
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id)
   AND current_setting('app.journal_gateway',true)='on'
   AND current_setting('app.supplier_payable_id',true)=entity_id
   AND actor_user_id=platform.current_actor_id() AND entity_type='account' AND action='account.created');

CREATE FUNCTION travel.create_supplier_payable(t uuid,c uuid,p uuid,sub text,aal text,corr text,op uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
 actor uuid:=platform.current_actor_id();
 account uuid:=accounting.journal_uuid_v7();
 label text; next_code text; previous_id uuid;
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE
   OR platform.operating_branch() IS NOT NULL OR platform.staff_branch_ids() IS NOT NULL
   OR platform.workspace_assurance_satisfied(aal) IS NOT TRUE
   OR accounting.workflow_actor_has(t,c,actor,sub,'travel.master.manage') IS NOT TRUE
   OR accounting.workflow_actor_has(t,c,actor,sub,'accounting.control_account.manage') IS NOT TRUE
   OR accounting.workflow_actor_has(t,c,actor,sub,'accounting.account.create') IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;

 -- ticketing_write already holds calendar then exclusive chart locks before
 -- inserting the supplier. Use the same liability series as chart creation.
 SELECT name INTO label FROM travel.ticket_parties
 WHERE (tenant_id,company_id,id,kind,active)=(t,c,p,'supplier',true);
 previous_id:=travel.party_account(t,c,p,'supplier');
 IF label IS NULL OR previous_id IS NULL THEN
   RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT (coalesce(max(CASE WHEN code ~ '^2[0-9]{7}$' THEN code::bigint END),20000000)+1)::text
 INTO next_code FROM accounting.accounts
 WHERE (tenant_id,company_id)=(t,c) AND code BETWEEN '20000000' AND '29999999';
 IF next_code !~ '^2[0-9]{7}$' THEN
   RAISE EXCEPTION 'ACCOUNT_CODE_RANGE_EXHAUSTED' USING ERRCODE='23514';
 END IF;
 PERFORM set_config('app.supplier_payable_id',account::text,true);
 INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,
       normal_balance,is_posting_account,is_control_account,is_contra,status,updated_at)
 VALUES(account,t,c,next_code,label,'liability','current_liability','credit',true,false,false,'active',clock_timestamp());
 INSERT INTO audit.financial_configuration_events(id,tenant_id,company_id,actor_user_id,actor_subject,
       entity_type,entity_id,action,new_values,reason,correlation_id)
 VALUES(accounting.journal_uuid_v7(),t,c,actor,sub,'account',account::text,'account.created',
   jsonb_build_object('code',next_code,'name',label,'classification','liability','normalBalance','credit',
     'reportingSubcategory','current_liability','isPostingAccount',true,'isControlAccount',false,
     'isContra',false,'status','active','supplierId',p),'Initial supplier payable account',corr);
 PERFORM set_config('app.supplier_payable_id','',true);

 -- Reuse reservation, ownership, transfer review, report routing and audit.
 PERFORM travel.set_party_control(t,c,p,sub,aal,corr,op,jsonb_build_object(
    'accountId',account,'previous',previous_id,'reason','Initial dedicated supplier payable'),false);
END $fn$;
REVOKE ALL ON FUNCTION travel.create_supplier_payable(uuid,uuid,uuid,text,text,text,uuid) FROM PUBLIC,erp_app_runtime;

-- Install after replay detection and supplier insertion, in the very same
-- transaction. Failed assignment cannot leave an orphan account or party.
DO $install$
DECLARE
 body text:=pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
 marker text:=$old$IF input ? 'control' AND action_name IN ('party-create','party-edit') THEN$old$;
 replacement text:=$new$IF input ? 'autoCreatePayable' THEN
      IF action_name<>'party-create' OR party.kind<>'supplier' OR input ? 'control'
        OR input->'autoCreatePayable' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514';
      END IF;
      PERFORM travel.create_supplier_payable(t,c,party.id,subject,aal,correlation,op);
    ELSIF input ? 'control' AND action_name IN ('party-create','party-edit') THEN$new$;
BEGIN
 IF array_length(string_to_array(body,marker),1)<>2
    OR strpos(body,'PERFORM accounting.lock_journal_company(t,c,true)')=0
    OR strpos(body,'PERFORM accounting.lock_journal_company(t,c,true)')>=strpos(body,marker)
 THEN RAISE EXCEPTION 'Unexpected ticket supplier write contract'; END IF;
 EXECUTE replace(body,marker,replacement);
END $install$;
COMMIT;
