-- ADR-071. Approval OFF changes routing, never a membership or a permission.
-- Independent of Custom rules so a company with no reviewers can opt in.
CREATE TABLE config.staff_posting_alert_versions (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, owner_id uuid NOT NULL,
 version integer NOT NULL CHECK (version>0), kinds text[] NOT NULL,
 saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,owner_id,version),
 CONSTRAINT staff_alert_member FOREIGN KEY(tenant_id,company_id,owner_id)
 REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK (array_position(kinds,NULL) IS NULL AND cardinality(kinds)<=14 AND kinds <@
 ARRAY['payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill',
       'sale','receipt','receive','advance','apply','ancillary','reissue']::text[])
);
ALTER TABLE config.staff_posting_alert_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.staff_posting_alert_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON config.staff_posting_alert_versions FROM PUBLIC,erp_app_runtime;
CREATE POLICY scoped_posting_alert_read ON config.staff_posting_alert_versions FOR SELECT TO erp_migrator
 USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id()
  AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
CREATE POLICY owner_posting_alert_write ON config.staff_posting_alert_versions FOR INSERT TO erp_migrator
 WITH CHECK (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id()
  AND company_id=platform.current_company_id() AND owner_id=platform.current_actor_id()
  AND owner_id=platform.company_owner(tenant_id,company_id) AND finance.approval_mode()='standard');

CREATE FUNCTION finance.direct_posting_off(maker uuid) RETURNS boolean LANGUAGE sql SET search_path=pg_catalog AS $$
 SELECT coalesce(maker=platform.current_actor_id() AND platform.current_scope_level()='company'
  AND platform.company_owner(platform.current_tenant_id(),platform.current_company_id()) IS NOT NULL
  AND finance.approval_mode()='standard' AND NOT finance.payment_approval_active()
  AND business.exception_staff(platform.current_tenant_id(),platform.current_company_id(),maker,ARRAY[]::text[]) IS NOT NULL,false)
$$;
REVOKE ALL ON FUNCTION finance.direct_posting_off(uuid) FROM PUBLIC,erp_app_runtime;

-- The caller obtains the rule through active_voucher_rule for the real maker.
-- Only approved role-bound mappings are shared. Never substitute the owner in a proof.
CREATE FUNCTION accounting.direct_ticket_kinds(subject text, day date, rule config.voucher_posting_rules)
 RETURNS text[] LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 actor uuid:=platform.current_actor_id(); kinds text[]:='{}';
BEGIN
 IF actor=platform.company_owner(t,c) OR NOT finance.direct_posting_off(actor)
 THEN RETURN accounting.owner_ticket_kinds(subject,day,rule); END IF;
 IF rule.id IS NULL OR (rule.tenant_id,rule.company_id) IS DISTINCT FROM (t,c)
    OR rule.authority_ref IS DISTINCT FROM 'owner-managed-v1:'||platform.company_owner(t,c)::text
    OR travel.ticket_nominated(t,c,actor,subject,day) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') IS NOT TRUE
 THEN RETURN kinds; END IF;
 IF 'receive'=ANY(rule.kinds) AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect')
 THEN kinds:=array_append(kinds,'receipt'); END IF;
 IF 'payment'=ANY(rule.kinds) AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.pay')
    AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
 THEN kinds:=array_append(kinds,'supplier_payment'); END IF;
 RETURN kinds;
END $$;
REVOKE ALL ON FUNCTION accounting.direct_ticket_kinds(text,date,config.voucher_posting_rules) FROM PUBLIC,erp_app_runtime;

-- This helper is only called for advances and allocations. Card and credit
-- return paths keep their own controls, including independent review.
CREATE FUNCTION finance.direct_credit_policy(sub text, d date, paying boolean, maker uuid)
 RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE rule config.voucher_posting_rules;
BEGIN
 IF paying IS NOT FALSE OR NOT finance.direct_posting_off(maker)
 THEN RETURN finance._review_credit_owner(sub,d,paying,maker); END IF;
 rule:=accounting.active_voucher_rule(sub,d);
 IF ('receipt'=ANY(accounting.direct_ticket_kinds(sub,d,rule))) IS NOT TRUE OR
   accounting.workflow_actor_has(platform.current_tenant_id(),platform.current_company_id(),maker,sub,'travel.master.read') IS NOT TRUE
 THEN RETURN NULL; END IF;
 RETURN rule.policy_version_id;
END $$;
REVOKE ALL ON FUNCTION finance.direct_credit_policy(text,date,boolean,uuid) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.posting_alert_choices(t uuid,c uuid,u uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT jsonb_build_object('version',version,'kinds',kinds) FROM config.staff_posting_alert_versions
  WHERE (tenant_id,company_id,owner_id)=(t,c,u) ORDER BY version DESC LIMIT 1),'{"version":0,"kinds":[]}'::jsonb)
$$;
REVOKE ALL ON FUNCTION finance.posting_alert_choices(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Exercise the same checked direct posting path for eligible staff. Preserve
-- policy, maker, source visibility, version, effect, branch, and replay checks.
DO $update$
DECLARE target regprocedure; src text;
BEGIN
 FOREACH target IN ARRAY ARRAY[
  'finance.matrix_gate(platform.company_owner_history,uuid,text,jsonb)'::regprocedure,
  'finance.ticket_matrix_proof(text,text,text,uuid,jsonb,text)'::regprocedure,
  'accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure,
  'finance.record_company_authority(uuid,uuid,jsonb,accounting.posting_authorizations)'::regprocedure,
  'finance.confirm_owner_post(uuid,text,numeric,text,jsonb)'::regprocedure,
  'finance.record_matrix_usage()'::regprocedure
 ] LOOP
  src:=replace(pg_get_functiondef(target),chr(13),'');
  IF strpos(src,'finance.owner_posting_off(')=0 THEN RAISE EXCEPTION 'Unexpected definition %',target; END IF;
  EXECUTE replace(src,'finance.owner_posting_off(','finance.direct_posting_off(');
 END LOOP;
END $update$;

-- Section profiles only restrict role-based authorization. The API checks
-- per-record scope as well. Recheck the post action inside the transaction.
CREATE FUNCTION finance.off_section_rights(t uuid,c uuid,staff uuid,category text)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE p jsonb; path text;
BEGIN
 IF t IS DISTINCT FROM platform.current_tenant_id() OR c IS DISTINCT FROM platform.current_company_id()
    OR staff IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN RETURN false; END IF;
 SELECT policy INTO p FROM platform.company_access_revisions
  WHERE (tenant_id,company_id,user_id)=(t,c,staff) ORDER BY version DESC LIMIT 1;
 IF p IS NULL THEN RETURN true; END IF;
 IF (p->>'expiresAt')::timestamptz<=statement_timestamp() THEN RETURN false; END IF;
 path:=CASE WHEN category IN ('sale','ancillary','reissue') THEN '/ticketing'
            WHEN category IN ('advance','apply','receipt') THEN '/ticketing/new-receipt'
            WHEN category IN ('supplier_payment','supplier_correction') THEN '/payment-vouchers/supplier'
            WHEN category='refund' THEN '/ticketing/refund'
            WHEN category='journal' THEN '/journals'
            WHEN category='hotel' THEN '/hotel-invoices'
            WHEN category='incentive' THEN '/incentive-invoices'
            WHEN category IN ('payment','receive','contra') THEN '/'||category||'-vouchers' END;
 IF category='supplier_bill' THEN RETURN coalesce(p#>'{sections,/hotel-invoices}' ? 'post' OR
    p#>'{sections,/incentive-invoices}' ? 'post',false); END IF;
 RETURN coalesce(p->'sections'->path ? 'post',false);
END $$;
REVOKE ALL ON FUNCTION finance.off_section_rights(uuid,uuid,uuid,text) FROM PUBLIC,erp_app_runtime;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('accounting.direct_voucher_options(text)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$accounting.owner_ticket_kinds($old$)=0 THEN RAISE EXCEPTION 'Unexpected direct_voucher_options definition'; END IF;
 src:=replace(src,$old$accounting.owner_ticket_kinds($old$,$new$accounting.direct_ticket_kinds($new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('accounting.owner_ticket_evidence(travel.ticket_documents,text,jsonb,uuid)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$accounting.owner_ticket_kinds($old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_ticket_evidence definition'; END IF;
 src:=replace(src,$old$accounting.owner_ticket_kinds($old$,$new$accounting.direct_ticket_kinds($new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance._review_credit_event(text,text,text,jsonb,boolean,finance.payment_approval_requests,text)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$finance._review_credit_owner(sub,d,act IN ('pay','request'),a)$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_credit_event definition'; END IF;
 src:=replace(src,$old$finance._review_credit_owner(sub,d,act IN ('pay','request'),a)$old$,$new$finance.direct_credit_policy(sub,d,act IN ('pay','request'),a)$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance.credit_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$finance.credit_owner(sub,(cmd->>'accountingDate')::date,cmd->>'idempotencyKey' LIKE 'pay:%')$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_authority definition'; END IF;
 src:=replace(src,$old$finance.credit_owner(sub,(cmd->>'accountingDate')::date,cmd->>'idempotencyKey' LIKE 'pay:%')$old$,$new$finance.direct_credit_policy(sub,(cmd->>'accountingDate')::date,cmd->>'idempotencyKey' LIKE 'pay:%',proof.prepared_by_id)$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance.credit_register(text)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$manage:=finance.credit_owner(sub,d,false)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_register definition'; END IF;
 src:=replace(src,$old$manage:=finance.credit_owner(sub,d,false)$old$,$new$manage:=finance.direct_credit_policy(sub,d,false,a)$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('travel.ticket_refund_record(travel.ticket_refund_revisions)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$'isOwner',(SELECT actor_id=platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_refund_record definition'; END IF;
 src:=replace(src,$old$'isOwner',(SELECT actor_id=platform.current_actor_id()$old$,$new$'postingMode',finance.approval_mode(),'isOwner',(SELECT actor_id=platform.current_actor_id()$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('travel.ticketing_read(text,text,text,uuid,jsonb)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$  IF view_name='document' AND accounting.workflow_actor_has($old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_read definition'; END IF;
 src:=replace(src,$old$  IF view_name='document' AND accounting.workflow_actor_has($old$,$new$  IF view_name='document' THEN
    result:=result||jsonb_build_object('postingMode',finance.approval_mode());
  END IF;
  IF view_name='document' AND accounting.workflow_actor_has($new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance.approval_settings(text,text,jsonb)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$ IF input ? 'action' AND input->>'action'<>'activation' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$ IF input ? 'action' AND input->>'action'<>'activation' THEN$old$,$new$ IF input->>'action'='off_alerts' THEN
   IF actor IS DISTINCT FROM platform.company_owner(t,c) OR actor IS NULL THEN RAISE insufficient_privilege; END IF;
   IF finance.approval_mode()<>'standard'
      OR (input->>'expectedRevision')::int IS DISTINCT FROM coalesce((SELECT max(revision) FROM config.payment_approval_versions
          WHERE (tenant_id,company_id)=(t,c)),0)
      OR (input->>'expectedAlertVersion')::int IS DISTINCT FROM (finance.posting_alert_choices(t,c,actor)->>'version')::int
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
   IF input-ARRAY['action','expectedRevision','expectedAlertVersion','kinds']<>'{}' OR jsonb_typeof(input->'kinds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(input->'kinds')>14 OR (SELECT count(DISTINCT a) FROM jsonb_array_elements_text(input->'kinds') a)<>jsonb_array_length(input->'kinds')
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   INSERT INTO config.staff_posting_alert_versions(tenant_id,company_id,owner_id,version,kinds)
    VALUES(t,c,actor,(input->>'expectedAlertVersion')::int+1,ARRAY(SELECT jsonb_array_elements_text(input->'kinds')));
   input:=NULL;
 ELSIF input ? 'action' AND input->>'action'<>'activation' THEN$new$);
 IF strpos(src,$old$ RETURN jsonb_build_object('enabled',coalesce(cfg.enabled,false)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$ RETURN jsonb_build_object('enabled',coalesce(cfg.enabled,false)$old$,$new$ RETURN CASE WHEN actor=platform.company_owner(t,c) THEN jsonb_build_object('offAlerts',finance.posting_alert_choices(t,c,actor))
   ELSE '{}'::jsonb END||jsonb_build_object('enabled',coalesce(cfg.enabled,false)$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance.record_matrix_usage()'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$ IF NOT reviewed THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_matrix_usage definition'; END IF;
 src:=replace(src,$old$ IF NOT reviewed THEN$old$,$new$ IF NOT reviewed THEN
   IF finance.approval_mode()='standard' AND NOT finance.off_section_rights(t,c,a.prepared_by_id,
     CASE WHEN a.voucher_kind IN ('hotel','incentive') THEN a.voucher_kind ELSE k END)
   THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;$new$);
 IF strpos(src,$old$'notified',finance.approval_mode()='custom' AND coalesce((route->>'notifyOwner')::boolean,false)$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_matrix_usage definition'; END IF;
 src:=replace(src,$old$'notified',finance.approval_mode()='custom' AND coalesce((route->>'notifyOwner')::boolean,false)$old$,$new$'notified',CASE WHEN finance.approval_mode()='standard' AND h.owner_id<>a.prepared_by_id
      THEN (finance.posting_alert_choices(t,c,h.owner_id)->'kinds') ? k
      ELSE finance.approval_mode()='custom' AND coalesce((route->>'notifyOwner')::boolean,false) END$new$);
 EXECUTE src;
END $update$;

DO $update$
DECLARE src text:=replace(pg_get_functiondef('finance.approval_members(uuid,uuid,uuid)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$    v.authority_ref='owner-managed-v1:'||id::text AND ticketpost own$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_members definition'; END IF;
 src:=replace(src,$old$    v.authority_ref='owner-managed-v1:'||id::text AND ticketpost own$old$,$new$    v.authority_ref='owner-managed-v1:'||id::text AND ticketpost own,
    v.authority_ref='owner-managed-v1:'||viewer::text AND ticketpost off_allowed,
    business.exception_staff(t,c,id,ARRAY['travel.master.read']) IS NOT NULL master_access$new$);
 IF strpos(src,$old$   'submit',array_remove($old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_members definition'; END IF;
 src:=replace(src,$old$   'submit',array_remove($old$,$new$   'offDirect',array_remove(ARRAY[
    CASE WHEN voucher AND off_allowed AND collect AND master_access AND 'receive'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'advance') THEN 'advance' END,
    CASE WHEN voucher AND off_allowed AND collect AND master_access AND 'receive'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'apply') THEN 'apply' END,
    CASE WHEN sale AND ticketpost AND post AND master_access AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) AND finance.off_section_rights(t,c,id,'ancillary') THEN 'ancillary' END,
    CASE WHEN sale AND ticketpost AND post AND master_access AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) AND finance.off_section_rights(t,c,id,'reissue') THEN 'reissue' END,
    CASE WHEN voucher AND 'payment'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'payment') THEN 'payment' END,
    CASE WHEN voucher AND 'receive'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'receive') THEN 'receive' END,
    CASE WHEN voucher AND 'journal'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'journal') THEN 'journal' END,
    CASE WHEN voucher AND 'contra'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'contra') THEN 'contra' END,
    CASE WHEN voucher AND sale AND 'hotel'=ANY(v.kinds) AND 'incentive'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'supplier_bill') THEN 'supplier_bill' END,
    CASE WHEN voucher AND off_allowed AND collect AND 'receive'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'receipt') THEN 'receipt' END,
    CASE WHEN correct AND post AND ticketpost AND finance.off_section_rights(t,c,id,'supplier_correction') THEN 'supplier_correction' END,
    CASE WHEN refund AND post AND ticketpost AND finance.off_section_rights(t,c,id,'refund') THEN 'refund' END,
    CASE WHEN voucher AND off_allowed AND pay AND 'payment'=ANY(v.kinds) AND finance.off_section_rights(t,c,id,'supplier_payment') THEN 'supplier_payment' END,
    CASE WHEN sale AND ticketpost AND post AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) AND finance.off_section_rights(t,c,id,'sale') THEN 'sale' END],NULL),
   'submit',array_remove($new$);
 EXECUTE src;
END $update$;
