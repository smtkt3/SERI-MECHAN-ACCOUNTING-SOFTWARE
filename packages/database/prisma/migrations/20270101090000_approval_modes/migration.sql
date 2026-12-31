-- ADR-045/066: owner-selected modes only restrict existing authority.
-- A missing policy and historical disabled revisions mean Standard. No ledger backfill.
ALTER TABLE config.payment_approval_versions ADD COLUMN strict_review boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT strict_requires_routing CHECK(NOT strict_review OR enabled);
ALTER TABLE finance.payment_approval_requests DROP CONSTRAINT payment_approval_requests_kind_check,
 ADD CONSTRAINT payment_approval_requests_kind_check CHECK(kind IN
 ('payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill','sale','receipt','receive'));

CREATE FUNCTION finance.approval_mode() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT CASE WHEN strict_review THEN 'strict' WHEN enabled THEN 'custom' ELSE 'standard' END
 FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id())
 ORDER BY revision DESC LIMIT 1),'standard')
$$;
REVOKE ALL ON FUNCTION finance.approval_mode() FROM PUBLIC,erp_app_runtime;

-- Per-person, role and branch restrictions can narrow a Custom mandate. The lowest limit wins.
CREATE FUNCTION finance.matrix_gate(h platform.company_owner_history, maker uuid, category text, branches jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE cfg config.payment_approval_versions; gate jsonb; restriction jsonb;
 k text:=CASE WHEN category IN ('hotel','incentive') THEN 'supplier_bill' ELSE category END;
BEGIN
 SELECT * INTO cfg FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id())
 ORDER BY revision DESC LIMIT 1;
 IF NOT coalesce(cfg.enabled,false) THEN RETURN '{"mode":"direct"}'; END IF;
 IF cfg.strict_review THEN RETURN '{"mode":"review"}'; END IF;
 gate:=coalesce(finance.posting_gate(h,maker,k),CASE WHEN k IN ('receipt','receive','sale') THEN '{"mode":"direct"}'::jsonb ELSE '{"mode":"review"}'::jsonb END);
 IF gate->>'mode'='review' THEN RETURN gate; END IF;
 FOR restriction IN SELECT a FROM jsonb_array_elements(cfg.rules) r
  CROSS JOIN LATERAL jsonb_array_elements(r->'restrictions') a WHERE r->>'kind'=k LOOP
  IF finance.reviewer_match(cfg.tenant_id,cfg.company_id,maker,restriction,branches) OR
    (restriction->>'target'='branch' AND coalesce(jsonb_array_length(branches),0)=0) THEN
   IF restriction->>'limit' IS NULL THEN RETURN '{"mode":"review"}'; END IF;
   IF gate->>'mode'='direct' OR (gate->>'limit')::numeric>(restriction->>'limit')::numeric THEN
     gate:=jsonb_build_object('mode','limit','limit',restriction->>'limit');
   END IF;
  END IF;
 END LOOP;
 RETURN gate;
END $$;
REVOKE ALL ON FUNCTION finance.matrix_gate(platform.company_owner_history,uuid,text,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.needs_review(k text, amount numeric, branches jsonb)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE h platform.company_owner_history; g jsonb;
BEGIN
 SELECT * INTO h FROM platform.company_owner_history WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id()) ORDER BY version DESC LIMIT 1;
 g:=finance.matrix_gate(h,platform.current_actor_id(),k,branches);
 RETURN NOT coalesce(g->>'mode'='direct' OR (g->>'mode'='limit' AND amount IS NOT NULL AND amount<=(g->>'limit')::numeric),false);
END $$;
REVOKE ALL ON FUNCTION finance.needs_review(text,numeric,jsonb) FROM PUBLIC,erp_app_runtime;

-- Owner-only directory projection. Derive eligible actions from active memberships,
-- transaction permissions and the installed mandate. Never return staff identity bindings.
CREATE FUNCTION finance.approval_members(t uuid,c uuid,viewer uuid) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE prev text:=current_setting('app.internal_privileged_tenant_id',true);
 result jsonb; v config.voucher_posting_rules; role_codes jsonb; day date; approved boolean;
BEGIN
 IF viewer IS DISTINCT FROM platform.company_owner(t,c) OR viewer IS NULL THEN RETURN NULL; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO day FROM platform.companies WHERE (tenant_id,id)=(t,c);
 SELECT * INTO v FROM config.voucher_posting_rules WHERE (tenant_id,company_id)=(t,c)
 AND effective_from<=day AND installed_at<=statement_timestamp() ORDER BY installed_at DESC,id DESC LIMIT 1;
 SELECT pv.policy_payload#>'{ticketDirectSaleV1,roleCodes}',f.professional_approval_status='approved' AND nullif(btrim(pv.professional_approval_ref),'') IS NOT NULL
 INTO role_codes,approved FROM config.accounting_policy_versions pv JOIN config.company_financial_profiles f
 ON (f.tenant_id,f.company_id,f.id)=(t,c,pv.profile_id) WHERE (pv.tenant_id,pv.company_id,pv.id)=(t,c,v.policy_version_id)
 AND pv.status='approved' AND f.configuration_status='approved' AND day BETWEEN pv.effective_from AND coalesce(pv.effective_to,day);
 WITH staff AS MATERIALIZED (
  SELECT s.id,s.name,coalesce(a.codes,'[]') codes,coalesce(a.roles,'[]') roles,coalesce(a.branches,'[]') branches,
   business.exception_staff(t,c,s.id,ARRAY['accounting.journal.create','accounting.ledger.read']) IS NOT NULL j,
   business.exception_staff(t,c,s.id,ARRAY['accounting.journal.post']) IS NOT NULL post,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.read','travel.ticketing.cost','travel.ticketing.draft']) IS NOT NULL sale,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.read','travel.ticketing.collect']) IS NOT NULL collect,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.read','travel.ticketing.pay','travel.ticketing.cost']) IS NOT NULL pay,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.read','travel.ticketing.correct','travel.ticketing.cost']) IS NOT NULL correct,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.read','travel.ticketing.cost','travel.ticketing.draft']) IS NOT NULL refund,
   business.exception_staff(t,c,s.id,ARRAY['travel.ticketing.post']) IS NOT NULL ticketpost
  FROM business.calendar_staff(t,c,viewer) s
  LEFT JOIN LATERAL (
   SELECT jsonb_agg(r.code) FILTER(WHERE a.scope_level IN ('tenant','company')) codes,
     jsonb_agg(DISTINCT r.id) FILTER(WHERE a.company_id=c) roles,jsonb_agg(DISTINCT a.branch_id) FILTER(WHERE a.branch_id IS NOT NULL) branches
   FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id AND (r.tenant_id=a.tenant_id OR (r.tenant_id IS NULL AND r.is_system))
   WHERE a.tenant_id=t AND a.user_id=s.id AND (a.company_id=c OR a.scope_level='tenant')
    AND a.status='active' AND r.status='active' AND (a.expires_at IS NULL OR a.expires_at>statement_timestamp())
  ) a ON true
 ), rights AS (
  SELECT s.*,j AND post AND (codes ?| v.roles) AND (approved OR v.authority_ref='owner-managed-v1:'||id::text) voucher,
    v.authority_ref='owner-managed-v1:'||id::text AND ticketpost own
  FROM staff s
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'roles',roles,'branches',branches,
   'direct',array_remove(ARRAY[
    CASE WHEN voucher AND 'payment'=ANY(v.kinds) THEN 'payment' END,
    CASE WHEN voucher AND 'receive'=ANY(v.kinds) THEN 'receive' END,
    CASE WHEN voucher AND 'journal'=ANY(v.kinds) THEN 'journal' END,
    CASE WHEN voucher AND 'contra'=ANY(v.kinds) THEN 'contra' END,
    CASE WHEN voucher AND sale AND 'hotel'=ANY(v.kinds) AND 'incentive'=ANY(v.kinds) THEN 'supplier_bill' END,
    CASE WHEN voucher AND own AND collect AND 'receive'=ANY(v.kinds) THEN 'receipt' END,
    CASE WHEN voucher AND own AND pay AND 'payment'=ANY(v.kinds) THEN 'supplier_payment' END,
    CASE WHEN sale AND ticketpost AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) THEN 'sale' END],NULL),
   'submit',array_remove(ARRAY[CASE WHEN j THEN 'journal' END,CASE WHEN j THEN 'payment' END,CASE WHEN j THEN 'receive' END,
     CASE WHEN j THEN 'contra' END,CASE WHEN j AND sale THEN 'supplier_bill' END,CASE WHEN sale THEN 'sale' END,
     CASE WHEN collect THEN 'receipt' END,CASE WHEN pay THEN 'supplier_payment' END,CASE WHEN correct THEN 'supplier_correction' END,
     CASE WHEN refund THEN 'refund' END],NULL)) ORDER BY name,id),'[]') INTO result FROM rights;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prev,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION finance.approval_members(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;


DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='platform'::regnamespace AND proname='owner_controls';
 IF strpos(src,$old$'receive','receipt'$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_controls definition'; END IF;
 src:=replace(src,$old$'receive','receipt'$old$,$new$'receive','receipt','sale'$new$);
 IF strpos(src,$old$profile:=input->'policy';$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_controls definition'; END IF;
 src:=replace(src,$old$profile:=input->'policy';$old$,$new$profile:='{"sale":{"owner":{"mode":"direct"},"staff":{"mode":"review"}}}'::jsonb||(input->'policy');$new$);
 IF strpos(src,$old$coalesce(h.policy,baseline)$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_controls definition'; END IF;
 src:=replace(src,$old$coalesce(h.policy,baseline)$old$,$new$baseline||coalesce(h.policy,'{}'::jsonb)$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_settings';
 IF strpos(src,$old$staff jsonb;$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$staff jsonb;$old$,$new$staff jsonb; restriction jsonb; chosen text;$new$);
 IF strpos(src,$old$IF input->>'action'='activation' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$IF input->>'action'='activation' THEN$old$,$new$chosen:=coalesce(input->>'mode',CASE WHEN (input->>'enabled')::boolean THEN 'custom' ELSE 'standard' END);
   IF chosen NOT IN ('standard','custom','strict') OR (chosen='standard')=(input->>'enabled')::boolean
      OR (input->>'action' IS DISTINCT FROM 'activation' AND chosen<>finance.approval_mode()
       AND (input ? 'mode' OR cfg.strict_review OR chosen='strict'))
    THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   IF input->>'action'='activation' THEN$new$);
 IF strpos(src,$old$cfg.enabled=(input->>'enabled')::boolean$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$cfg.enabled=(input->>'enabled')::boolean$old$,$new$finance.approval_mode()=chosen$new$);
 IF strpos(src,$old$IF cfg.enabled AND NOT (input->>'enabled')::boolean AND EXISTS($old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$IF cfg.enabled AND NOT (input->>'enabled')::boolean AND EXISTS($old$,$new$IF chosen<>finance.approval_mode() AND EXISTS($new$);
 IF strpos(src,$old$jsonb_array_length(input->'rules')<>7$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$jsonb_array_length(input->'rules')<>7$old$,$new$jsonb_array_length(input->'rules') NOT IN (7,10) OR (jsonb_array_length(input->'rules')=7 AND (chosen='strict' OR input ? 'mode'))$new$);
 IF strpos(src,$old$FROM jsonb_array_elements(input->'rules'))<>7$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$FROM jsonb_array_elements(input->'rules'))<>7$old$,$new$FROM jsonb_array_elements(input->'rules'))<>jsonb_array_length(input->'rules')$new$);
 IF strpos(src,$old$'refund','supplier_bill'))$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'refund','supplier_bill'))$old$,$new$'refund','supplier_bill','sale','receipt','receive')) OR (kind IN ('sale','receipt','receive') AND jsonb_array_length(input->'rules')=7)$new$);
 IF strpos(src,$old$IF rule->>'assignment' IS NOT NULL THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$IF rule->>'assignment' IS NOT NULL THEN$old$,$new$IF rule ? 'restrictions' THEN
    IF jsonb_typeof(rule->'restrictions')<>'array' OR jsonb_array_length(rule->'restrictions')>100 OR
       (SELECT count(DISTINCT (p->>'target',p->>'targetId')) FROM jsonb_array_elements(rule->'restrictions') p)<>jsonb_array_length(rule->'restrictions')
     THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
    FOR restriction IN SELECT value FROM jsonb_array_elements(rule->'restrictions') LOOP
     IF NOT EXISTS(SELECT FROM jsonb_array_elements(finance.approval_targets(t,c,actor)->(restriction->>'target')) entry
                   WHERE entry->>'id'=restriction->>'targetId')
      OR (restriction->>'limit' IS NOT NULL AND (restriction->>'limit' !~ '^[0-9]{1,18}([.][0-9]{1,4})?$' OR (restriction->>'limit')::numeric<=0))
      THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
    END LOOP;
  END IF;
  IF rule->>'assignment' IS NOT NULL THEN$new$);
 IF strpos(src,$old$saved_by,enabled)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$saved_by,enabled)$old$,$new$saved_by,enabled,strict_review)$new$);
 IF strpos(src,$old$actor,(input->>'enabled')::boolean)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$actor,(input->>'enabled')::boolean)$old$,$new$actor,(input->>'enabled')::boolean,chosen='strict')$new$);
 IF strpos(src,$old$'enabled',coalesce(cfg.enabled,false),$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'enabled',coalesce(cfg.enabled,false),$old$,$new$'enabled',coalesce(cfg.enabled,false),'mode',finance.approval_mode(),'members',coalesce(finance.approval_members(t,c,actor),'[]'),$new$);
 IF strpos(src,$old$'enabled',v.enabled,$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'enabled',v.enabled,$old$,$new$'enabled',v.enabled,'mode',CASE WHEN v.strict_review THEN 'strict' WHEN v.enabled THEN 'custom' ELSE 'standard' END,$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='payment_approval_inbox';
 IF strpos(src,$old$'active',finance.payment_approval_active(),$old$)=0 THEN RAISE EXCEPTION 'Unexpected payment_approval_inbox definition'; END IF;
 src:=replace(src,$old$'active',finance.payment_approval_active(),$old$,$new$'active',finance.payment_approval_active(),'mode',finance.approval_mode(),$new$);
 EXECUTE src;
END $upgrade$;


DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='gate_options';
 IF strpos(src,$old$IF h.policy IS NULL OR NOT finance.payment_approval_active()$old$)=0 THEN RAISE EXCEPTION 'Unexpected gate_options definition'; END IF;
 src:=replace(src,$old$IF h.policy IS NULL OR NOT finance.payment_approval_active()$old$,$new$IF NOT finance.payment_approval_active()$new$);
 IF strpos(src,$old$finance.posting_gate(h,platform.current_actor_id(),k)$old$)=0 THEN RAISE EXCEPTION 'Unexpected gate_options definition'; END IF;
 src:=replace(src,$old$finance.posting_gate(h,platform.current_actor_id(),k)$old$,$new$finance.matrix_gate(h,platform.current_actor_id(),k,'[]')$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='record_company_authority';
 IF strpos(src,$old$IF h.policy IS NULL OR NOT finance.payment_approval_active()$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$IF h.policy IS NULL OR NOT finance.payment_approval_active()$old$,$new$IF NOT finance.payment_approval_active()$new$);
 IF strpos(src,$old$finance.posting_gate(h,proof.prepared_by_id,category)$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$finance.posting_gate(h,proof.prepared_by_id,category)$old$,$new$finance.matrix_gate(h,proof.prepared_by_id,category,coalesce((SELECT jsonb_agg(DISTINCT b) FROM (
     SELECT line->>'branchId' b FROM jsonb_array_elements(command->'lines') line
     UNION SELECT command->>'branchId'
   ) src WHERE b IS NOT NULL),'[]'::jsonb))$new$);
 IF strpos(src,$old$ INSERT INTO audit.company_direct_decisions$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$ INSERT INTO audit.company_direct_decisions$old$,$new$ IF h.version IS NULL THEN RETURN false; END IF;
 INSERT INTO audit.company_direct_decisions$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='has_direct_voucher';
 IF strpos(src,$old$finance.posting_gate(h,a.prepared_by_id,a.voucher_kind)$old$)=0 THEN RAISE EXCEPTION 'Unexpected has_direct_voucher definition'; END IF;
 src:=replace(src,$old$finance.posting_gate(h,a.prepared_by_id,a.voucher_kind)$old$,$new$finance.matrix_gate(h,a.prepared_by_id,a.voucher_kind,'[]')$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='track_payment_submission';
 IF strpos(src,$old$IF category<>'receive' THEN PERFORM finance.route_payment_approval(category,source); END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected track_payment_submission definition'; END IF;
 src:=replace(src,$old$IF category<>'receive' THEN PERFORM finance.route_payment_approval(category,source); END IF;$old$,$new$PERFORM finance.route_payment_approval(category,source);$new$);
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected track_payment_submission definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='prevent_unrouted_approval';
 IF strpos(src,$old$IF kind='receive' THEN RETURN NEW; END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected prevent_unrouted_approval definition'; END IF;
 src:=replace(src,$old$IF kind='receive' THEN RETURN NEW; END IF;$old$,$new$-- Incoming vouchers use the assigned reviewer.$new$);
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected prevent_unrouted_approval definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='route_payment_approval';
 IF strpos(src,$old$WHERE value->>'kind'=route_payment_approval.kind;$old$)=0 THEN RAISE EXCEPTION 'Unexpected route_payment_approval definition'; END IF;
 src:=replace(src,$old$WHERE value->>'kind'=route_payment_approval.kind;$old$,$new$WHERE value->>'kind'=CASE WHEN jsonb_array_length(cfg.rules)=7 THEN
    CASE WHEN kind IN ('sale','receipt') THEN 'supplier_payment' WHEN kind='receive' THEN 'journal' ELSE kind END
    ELSE kind END;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_candidate_subject';
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_candidate_subject definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_task_scoped';
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_task_scoped definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_snapshot';
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_snapshot definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='decide_payment_approval';
 IF strpos(src,$old$'supplier_payment','supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$'supplier_payment','supplier_correction'$old$,$new$'supplier_payment','supplier_correction','sale','receipt'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='assert_payment_approval';
 IF strpos(src,$old$'ticket_refund')$old$)=0 THEN RAISE EXCEPTION 'Unexpected assert_payment_approval definition'; END IF;
 src:=replace(src,$old$'ticket_refund')$old$,$new$'ticket_refund','receive_voucher')
       OR (category IN ('ticket_sale','receipt_voucher') AND (proof.approved_by_id IS NOT NULL OR finance.approval_mode()='strict'))$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$ELSIF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$ELSIF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);$old$,$new$ELSIF direct_rule IS NOT NULL AND finance.payment_approval_active() AND (
      finance.needs_review('sale',(SELECT sum((line->>'base_debit')::numeric)
         FROM jsonb_array_elements(travel.ticket_prepare(w,draft)#>'{effect,lines}') line),jsonb_build_array(draft->>'branchId'))
      OR (input ? 'collectionPlan' AND finance.needs_review('receipt',
        travel.validate_collection_rows(t,c,draft->>'currency',(draft->>'accountingDate')::date,input->'collectionPlan'->'payments'),
        jsonb_build_array(draft->>'branchId')))) THEN
      IF input ? 'applyCredit' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
      direct_rule:=NULL;
      UPDATE travel.ticket_documents SET status='submitted',version=version+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    ELSIF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);$new$);
 IF strpos(src,$old$IF document_kind NOT IN ('supplier_payment','supplier_correction') OR w.status$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$IF document_kind NOT IN ('supplier_payment','supplier_correction') OR w.status$old$,$new$IF document_kind NOT IN ('supplier_payment','supplier_correction','sale','receipt') OR w.status$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='receipt_control';
 IF strpos(src,$old$IF finance.payment_approval_active() AND flags<>'[]' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected receipt_control definition'; END IF;
 src:=replace(src,$old$IF finance.payment_approval_active() AND flags<>'[]' THEN$old$,$new$IF finance.approval_mode()='strict' THEN flags:=flags||'["Strict approval mode"]'; END IF;
 IF finance.payment_approval_active() AND flags<>'[]' THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_event';
 IF strpos(src,$old$IF act IN ('pay','approve','reject','withdraw') THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$IF act IN ('pay','approve','reject','withdraw') THEN$old$,$new$IF act IN ('advance','apply') AND finance.approval_mode()='strict' THEN
  RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 IF act IN ('pay','approve','reject','withdraw') THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='post_ticket_service';
 IF strpos(src,$old$result:=accounting.post_journal(subject,correlation,cmd);$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$result:=accounting.post_journal(subject,correlation,cmd);$old$,$new$IF finance.approval_mode()='strict' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    result:=accounting.post_journal(subject,correlation,cmd);$new$);
 EXECUTE src;
END $upgrade$;
-- Reserve the split payable identifiers once in the immutable approval snapshot.
-- Re-reading an unchanged sale must reproduce the same subledger IDs and effect digest.
-- Replacing a source, supplier or amount invalidates review, even on a shared control.

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_snapshot';
 IF strpos(src,$old$'branches',coalesce((SELECT$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_snapshot definition'; END IF;
 src:=replace(src,$old$'branches',coalesce((SELECT$old$,$new$ 'purchaseLegs',CASE WHEN kind='sale' THEN prepared->'bookings' END,
  'branches',coalesce((SELECT$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticket_prepare';
 IF strpos(src,$old$  supplier_item uuid;$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_prepare definition'; END IF;
 src:=replace(src,$old$  supplier_item uuid;$old$,$new$  supplier_item uuid;
  approved_legs jsonb;$new$);
 IF strpos(src,$old$      entries:=entries-3;$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_prepare definition'; END IF;
 src:=replace(src,$old$      entries:=entries-3;$old$,$new$      SELECT q.snapshot->'purchaseLegs' INTO approved_legs FROM finance.payment_approval_requests q
        WHERE (q.tenant_id,q.company_id,q.source_id,q.kind)=(t,c,w.id,'sale')
        AND q.state IN ('pending','awaiting_second','approved','posting_blocked') ORDER BY q.id DESC LIMIT 1;
      entries:=entries-3;$new$);
 IF strpos(src,$old$ELSE accounting.journal_uuid_v7() END;$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_prepare definition'; END IF;
 src:=replace(src,$old$ELSE accounting.journal_uuid_v7() END;$old$,$new$ELSE coalesce((approved_legs->idx->>'id')::uuid,accounting.journal_uuid_v7()) END;$new$);
 IF strpos(src,$old$leg_item:=accounting.journal_uuid_v7();$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_prepare definition'; END IF;
 src:=replace(src,$old$leg_item:=accounting.journal_uuid_v7();$old$,$new$leg_item:=coalesce((approved_legs->jsonb_array_length(legs)->>'id')::uuid,accounting.journal_uuid_v7());$new$);
 IF strpos(src,$old$  ELSIF w.kind='supplier_correction' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_prepare definition'; END IF;
 src:=replace(src,$old$  ELSIF w.kind='supplier_correction' THEN$old$,$new$    IF approved_legs IS NOT NULL AND approved_legs IS DISTINCT FROM legs
      THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;
  ELSIF w.kind='supplier_correction' THEN$new$);
 EXECUTE src;
END $upgrade$;
-- Global role templates have a null tenant. Only active assignments in the
-- selected company can supply a target or match a transaction.

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='reviewer_match';
 IF strpos(src,$old$(r.tenant_id,r.id)=(a.tenant_id,a.role_id)$old$)=0 THEN RAISE EXCEPTION 'Unexpected reviewer_match definition'; END IF;
 src:=replace(src,$old$(r.tenant_id,r.id)=(a.tenant_id,a.role_id)$old$,$new$r.id=a.role_id AND (r.tenant_id=a.tenant_id OR (r.tenant_id IS NULL AND r.is_system))$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_targets';
 IF strpos(src,$old$WHERE r.tenant_id=t AND r.status='active' AND EXISTS$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_targets definition'; END IF;
 src:=replace(src,$old$WHERE r.tenant_id=t AND r.status='active' AND EXISTS$old$,$new$WHERE (r.tenant_id=t OR (r.tenant_id IS NULL AND r.is_system)) AND r.status='active' AND EXISTS$new$);
 EXECUTE src;
END $upgrade$;
