-- Extend the company matrix without activating a policy or rewriting existing approvals.
ALTER TABLE finance.payment_approval_requests DROP CONSTRAINT payment_approval_requests_kind_check,
 ADD CONSTRAINT payment_approval_requests_kind_check CHECK(kind IN ('payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill','sale','receipt','receive','advance','apply','ancillary','reissue'));
CREATE UNIQUE INDEX strict_operation_identity ON finance.payment_approval_requests
 (tenant_id,company_id,submitted_by,(snapshot->'payload'->>'operationId')) WHERE kind IN ('advance','apply','ancillary','reissue');
CREATE UNIQUE INDEX strict_pending_service ON finance.payment_approval_requests
 (tenant_id,company_id,(snapshot->>'saleId')) WHERE kind IN ('ancillary','reissue')
 AND state IN ('pending','awaiting_second','approved','posting_blocked');

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_settings';
 IF strpos(src,$old$NOT IN (7,10)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$NOT IN (7,10)$old$,$new$NOT IN (7,10,14)$new$);
 IF strpos(src,$old$'payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill','sale','receipt','receive')) OR$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill','sale','receipt','receive')) OR$old$,$new$'payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill','sale','receipt','receive','advance','apply','ancillary','reissue')) OR (kind IN ('advance','apply','ancillary','reissue') AND (jsonb_array_length(input->'rules')<>14 OR rule ? 'restrictions')) OR$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_candidate_subject';
 IF strpos(src,$old$'sale','receipt')$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_candidate_subject definition'; END IF;
 src:=replace(src,$old$'sale','receipt')$old$,$new$'sale','receipt','advance','apply','ancillary','reissue')$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_task_scoped';
 IF strpos(src,$old$'refund','supplier_bill')$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_task_scoped definition'; END IF;
 src:=replace(src,$old$'refund','supplier_bill')$old$,$new$'refund','supplier_bill','advance','apply','ancillary','reissue')$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_members';
 IF strpos(src,$old$'direct',array_remove(ARRAY[$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_members definition'; END IF;
 src:=replace(src,$old$'direct',array_remove(ARRAY[$old$,$new$'direct',array_remove(ARRAY[
    CASE WHEN voucher AND own AND collect AND 'receive'=ANY(v.kinds) THEN 'advance' END,
    CASE WHEN voucher AND own AND collect AND 'receive'=ANY(v.kinds) THEN 'apply' END,
    CASE WHEN sale AND ticketpost AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) THEN 'ancillary' END,
    CASE WHEN sale AND ticketpost AND EXISTS(SELECT FROM jsonb_array_elements_text(role_codes) rc WHERE codes ? rc) THEN 'reissue' END,$new$);
 IF strpos(src,$old$'submit',array_remove(ARRAY[$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_members definition'; END IF;
 src:=replace(src,$old$'submit',array_remove(ARRAY[$old$,$new$'submit',array_remove(ARRAY[
    CASE WHEN voucher AND own AND collect AND 'receive'=ANY(v.kinds) THEN 'advance' END,
    CASE WHEN voucher AND own AND collect AND 'receive'=ANY(v.kinds) THEN 'apply' END,
    CASE WHEN sale AND ticketpost THEN 'ancillary' END,CASE WHEN sale AND ticketpost THEN 'reissue' END,
    $new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='route_payment_approval';
 IF strpos(src,$old$finance.route_payment_approval(kind text, source uuid)$old$)=0 THEN RAISE EXCEPTION 'Unexpected route_payment_approval definition'; END IF;
 src:=replace(src,$old$finance.route_payment_approval(kind text, source uuid)$old$,$new$finance._review_route_payment_approval(kind text, source uuid, prepared jsonb)$new$);
 IF strpos(src,$old$ELSE kind END;
 snap:=finance.approval_snapshot(kind,source);$old$)=0 THEN RAISE EXCEPTION 'Unexpected route_payment_approval definition'; END IF;
 src:=replace(src,$old$ELSE kind END;
 snap:=finance.approval_snapshot(kind,source);$old$,$new$WHEN jsonb_array_length(cfg.rules)=10 AND kind IN ('advance','apply') THEN 'receipt'
    WHEN jsonb_array_length(cfg.rules)=10 AND kind IN ('ancillary','reissue') THEN 'sale'
    ELSE kind END;
 IF (kind IN ('advance','apply','ancillary','reissue')) IS DISTINCT FROM (prepared IS NOT NULL) OR (prepared IS NOT NULL AND NOT cfg.strict_review)
 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 snap:=coalesce(prepared,finance.approval_snapshot(kind,source));$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION finance._review_route_payment_approval(kind text, source uuid, prepared jsonb) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION finance.route_payment_approval(kind text, source uuid) RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT finance._review_route_payment_approval(kind, source, NULL::jsonb);
$wrap$;


-- Parameterise the existing eligibility checks. Only private routines can validate a
-- recorded maker. Public entry points continue to use the authenticated actor.

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='owner_posting_policy';
 IF strpos(src,$old$accounting.owner_posting_policy(t uuid, c uuid, day date)$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_posting_policy definition'; END IF;
 src:=replace(src,$old$accounting.owner_posting_policy(t uuid, c uuid, day date)$old$,$new$accounting._review_owner_posting_policy(t uuid, c uuid, day date, maker_id uuid)$new$);
 IF strpos(src,$old$platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_posting_policy definition'; END IF;
 src:=replace(src,$old$platform.current_actor_id()$old$,$new$maker_id$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION accounting._review_owner_posting_policy(t uuid, c uuid, day date, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION accounting.owner_posting_policy(t uuid, c uuid, day date) RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $wrap$
 SELECT accounting._review_owner_posting_policy(t, c, day, platform.current_actor_id());
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='active_voucher_rule';
 IF strpos(src,$old$accounting.active_voucher_rule(subject text, day date)$old$)=0 THEN RAISE EXCEPTION 'Unexpected active_voucher_rule definition'; END IF;
 src:=replace(src,$old$accounting.active_voucher_rule(subject text, day date)$old$,$new$accounting._review_active_voucher_rule(subject text, day date, maker_id uuid)$new$);
 IF strpos(src,$old$platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected active_voucher_rule definition'; END IF;
 src:=replace(src,$old$platform.current_actor_id()$old$,$new$maker_id$new$);
 IF strpos(src,$old$accounting.owner_posting_policy(t,c,day)$old$)=0 THEN RAISE EXCEPTION 'Unexpected active_voucher_rule definition'; END IF;
 src:=replace(src,$old$accounting.owner_posting_policy(t,c,day)$old$,$new$accounting._review_owner_posting_policy(t,c,day,actor)$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION accounting._review_active_voucher_rule(subject text, day date, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION accounting.active_voucher_rule(subject text, day date) RETURNS config.voucher_posting_rules LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT accounting._review_active_voucher_rule(subject, day, platform.current_actor_id());
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='owner_ticket_kinds';
 IF strpos(src,$old$accounting.owner_ticket_kinds(subject text, day date, rule config.voucher_posting_rules)$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_ticket_kinds definition'; END IF;
 src:=replace(src,$old$accounting.owner_ticket_kinds(subject text, day date, rule config.voucher_posting_rules)$old$,$new$accounting._review_owner_ticket_kinds(subject text, day date, rule config.voucher_posting_rules, maker_id uuid)$new$);
 IF strpos(src,$old$platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected owner_ticket_kinds definition'; END IF;
 src:=replace(src,$old$platform.current_actor_id()$old$,$new$maker_id$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION accounting._review_owner_ticket_kinds(subject text, day date, rule config.voucher_posting_rules, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION accounting.owner_ticket_kinds(subject text, day date, rule config.voucher_posting_rules) RETURNS text[] LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT accounting._review_owner_ticket_kinds(subject, day, rule, platform.current_actor_id());
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_owner';
 IF strpos(src,$old$finance.credit_owner(sub text, d date, paying boolean)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_owner definition'; END IF;
 src:=replace(src,$old$finance.credit_owner(sub text, d date, paying boolean)$old$,$new$finance._review_credit_owner(sub text, d date, paying boolean, maker_id uuid)$new$);
 IF strpos(src,$old$platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_owner definition'; END IF;
 src:=replace(src,$old$platform.current_actor_id()$old$,$new$maker_id$new$);
 IF strpos(src,$old$accounting.active_voucher_rule(sub,d)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_owner definition'; END IF;
 src:=replace(src,$old$accounting.active_voucher_rule(sub,d)$old$,$new$accounting._review_active_voucher_rule(sub,d,a)$new$);
 IF strpos(src,$old$accounting.owner_ticket_kinds(sub,d,rule)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_owner definition'; END IF;
 src:=replace(src,$old$accounting.owner_ticket_kinds(sub,d,rule)$old$,$new$accounting._review_owner_ticket_kinds(sub,d,rule,a)$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION finance._review_credit_owner(sub text, d date, paying boolean, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION finance.credit_owner(sub text, d date, paying boolean) RETURNS uuid LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT finance._review_credit_owner(sub, d, paying, platform.current_actor_id());
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_evidence';
 IF strpos(src,$old$finance.credit_evidence(sub text, k uuid, b uuid, acct uuid, d date, amt numeric, legs jsonb, args jsonb)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_evidence definition'; END IF;
 src:=replace(src,$old$finance.credit_evidence(sub text, k uuid, b uuid, acct uuid, d date, amt numeric, legs jsonb, args jsonb)$old$,$new$finance._review_credit_evidence(sub text, k uuid, b uuid, acct uuid, d date, amt numeric, legs jsonb, args jsonb, maker_id uuid)$new$);
 IF strpos(src,$old$finance.credit_owner(sub,d,true)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_evidence definition'; END IF;
 src:=replace(src,$old$finance.credit_owner(sub,d,true)$old$,$new$finance._review_credit_owner(sub,d,true,maker_id)$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION finance._review_credit_evidence(sub text, k uuid, b uuid, acct uuid, d date, amt numeric, legs jsonb, args jsonb, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION finance.credit_evidence(sub text, k uuid, b uuid, acct uuid, d date, amt numeric, legs jsonb, args jsonb) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT finance._review_credit_evidence(sub, k, b, acct, d, amt, legs, args, platform.current_actor_id());
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='confirmed_sale_policy';
 IF strpos(src,$old$accounting.confirmed_sale_policy(t uuid, c uuid, actor uuid, subject text, draft jsonb)$old$)=0 THEN RAISE EXCEPTION 'Unexpected confirmed_sale_policy definition'; END IF;
 src:=replace(src,$old$accounting.confirmed_sale_policy(t uuid, c uuid, actor uuid, subject text, draft jsonb)$old$,$new$accounting._review_confirmed_sale_policy(t uuid, c uuid, actor uuid, subject text, draft jsonb, maker_id uuid)$new$);
 IF strpos(src,$old$actor IS DISTINCT FROM platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected confirmed_sale_policy definition'; END IF;
 src:=replace(src,$old$actor IS DISTINCT FROM platform.current_actor_id()$old$,$new$actor IS DISTINCT FROM maker_id$new$);
 IF strpos(src,$old$accounting.owner_posting_policy(t,c,day)$old$)=0 THEN RAISE EXCEPTION 'Unexpected confirmed_sale_policy definition'; END IF;
 src:=replace(src,$old$accounting.owner_posting_policy(t,c,day)$old$,$new$accounting._review_owner_posting_policy(t,c,day,actor)$new$);
 IF strpos(src,$old$accounting.confirmed_sale_policy(t,c,actor,subject,part)$old$)=0 THEN RAISE EXCEPTION 'Unexpected confirmed_sale_policy definition'; END IF;
 src:=replace(src,$old$accounting.confirmed_sale_policy(t,c,actor,subject,part)$old$,$new$accounting._review_confirmed_sale_policy(t,c,actor,subject,part,maker_id)$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION accounting._review_confirmed_sale_policy(t uuid, c uuid, actor uuid, subject text, draft jsonb, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION accounting.confirmed_sale_policy(t uuid, c uuid, actor uuid, subject text, draft jsonb) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT accounting._review_confirmed_sale_policy(t, c, actor, subject, draft, platform.current_actor_id());
$wrap$;
CREATE FUNCTION travel.reviewed_sale(w travel.ticket_documents) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT finance.approval_mode()='strict' AND EXISTS(
    SELECT FROM finance.payment_approval_requests p WHERE
    (p.tenant_id,p.company_id,p.kind,p.source_id,p.state,p.journal_id,p.submitted_by)=
    (w.tenant_id,w.company_id,'sale',w.id,'posted',w.journal_id,w.prepared_by) AND p.final_by<>p.submitted_by AND p.final_by=w.approved_by);
$$;
REVOKE ALL ON FUNCTION travel.reviewed_sale FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='receipt_edit_allowed';
 IF strpos(src,$old$travel.receipt_edit_allowed(w travel.ticket_documents, subject text)$old$)=0 THEN RAISE EXCEPTION 'Unexpected receipt_edit_allowed definition'; END IF;
 src:=replace(src,$old$travel.receipt_edit_allowed(w travel.ticket_documents, subject text)$old$,$new$travel._review_receipt_edit_allowed(w travel.ticket_documents, subject text, maker_id uuid, service_review boolean)$new$);
 IF strpos(src,$old$platform.current_actor_id()$old$)=0 THEN RAISE EXCEPTION 'Unexpected receipt_edit_allowed definition'; END IF;
 src:=replace(src,$old$platform.current_actor_id()$old$,$new$maker_id$new$);
 IF strpos(src,$old$AND w.direct_posting$old$)=0 THEN RAISE EXCEPTION 'Unexpected receipt_edit_allowed definition'; END IF;
 src:=replace(src,$old$AND w.direct_posting$old$,$new$AND (w.direct_posting OR (service_review AND travel.reviewed_sale(w)))$new$);
 IF strpos(src,$old$AND travel.ticket_visible(w,subject)$old$)=0 THEN RAISE EXCEPTION 'Unexpected receipt_edit_allowed definition'; END IF;
 src:=replace(src,$old$AND travel.ticket_visible(w,subject)$old$,$new$AND (CASE WHEN maker_id=platform.current_actor_id() THEN travel.ticket_visible(w,subject)
              ELSE service_review AND finance.approval_mode()='strict' END)$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION travel._review_receipt_edit_allowed(w travel.ticket_documents, subject text, maker_id uuid, service_review boolean) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION travel.receipt_edit_allowed(w travel.ticket_documents, subject text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $wrap$
 SELECT travel._review_receipt_edit_allowed(w, subject, platform.current_actor_id(),false);
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticket_service_policy';
 IF strpos(src,$old$travel.ticket_service_policy(w travel.ticket_documents, subject text, day date)$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$travel.ticket_service_policy(w travel.ticket_documents, subject text, day date)$old$,$new$travel._review_ticket_service_policy(w travel.ticket_documents, subject text, day date, maker_id uuid)$new$);
 IF strpos(src,$old$travel.receipt_edit_allowed(w,subject)$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$travel.receipt_edit_allowed(w,subject)$old$,$new$travel._review_receipt_edit_allowed(w,subject,maker_id,true)$new$);
 IF strpos(src,$old$accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,orig||jsonb_build_object('accountingDate',day,'businessDate',day))$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,orig||jsonb_build_object('accountingDate',day,'businessDate',day))$old$,$new$accounting._review_confirmed_sale_policy(t,c,w.prepared_by,subject,orig||jsonb_build_object('accountingDate',day,'businessDate',day),maker_id)$new$);
 IF strpos(src,$old$AND a.ticket_sale_policy_id=policy
      AND a.evidence_ref='ticket-sale-policy:'||(rule->>'reference')$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$AND a.ticket_sale_policy_id=policy
      AND a.evidence_ref='ticket-sale-policy:'||(rule->>'reference')$old$,$new$AND ((a.ticket_sale_policy_id=policy
      AND a.evidence_ref='ticket-sale-policy:'||(rule->>'reference')) OR travel.reviewed_sale(w))$new$);
 -- The maker can see a branch journal but may not read the reviewer's authority row.
 -- A posted, independently reviewed sale carries its own matching approval evidence.
 IF strpos(src,$old$JOIN accounting.posting_authorizations a ON$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$JOIN accounting.posting_authorizations a ON$old$,$new$LEFT JOIN accounting.posting_authorizations a ON$new$);
 IF strpos(src,$old$AND j.authorization_id=a.id$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_service_policy definition'; END IF;
 src:=replace(src,$old$AND j.authorization_id=a.id$old$,$new$AND j.authorization_id=w.authorization_id$new$);
 EXECUTE src;
END $upgrade$;
REVOKE ALL ON FUNCTION travel._review_ticket_service_policy(w travel.ticket_documents, subject text, day date, maker_id uuid) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION travel.ticket_service_policy(w travel.ticket_documents, subject text, day date) RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $wrap$
 SELECT travel._review_ticket_service_policy(w, subject, day, platform.current_actor_id());
$wrap$;


-- Freeze only the validated input and exact reviewed effect. Raw payload stays private.
CREATE FUNCTION finance.strict_snapshot(cmd jsonb, payload jsonb, ref text, maker_subject text, fingerprint text,
 extra uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 resolved record; base_total numeric; lines jsonb; effect_hash text; ccy text;
BEGIN
 IF jsonb_array_length(cmd->'lines')=0 AND payload#>>'{change,kind}'='reissue' THEN
   SELECT base_currency INTO STRICT ccy FROM platform.companies WHERE (tenant_id,id)=(t,c);
   effect_hash:=accounting.journal_effect_digest(cmd); base_total:=0; lines:='[]';
 ELSE
 SELECT * INTO STRICT resolved FROM accounting.review_journal_effect(cmd);
 IF resolved.issue IS NOT NULL OR resolved.effect_hash IS NULL THEN
   RAISE EXCEPTION '%' ,coalesce(resolved.issue,'PAYMENT_APPROVAL_EFFECT_MISSING') USING ERRCODE='23514';
 END IF;
 SELECT sum((line->>'base_debit')::numeric),jsonb_agg(jsonb_build_object('accountCode',a.code,'accountName',a.name,
    'debit',line->>'base_debit','credit',line->>'base_credit') ORDER BY position)
 INTO base_total,lines
 FROM jsonb_array_elements(resolved.effect->'lines') WITH ORDINALITY AS x(line,position)
 JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(line->>'account_id')::uuid);
 IF lines IS NULL OR base_total<=0 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_EFFECT_MISSING' USING ERRCODE='23514'; END IF;
   effect_hash:=resolved.effect_hash; ccy:=resolved.effect->>'baseCurrency';
 END IF;
 RETURN jsonb_build_object('amount',base_total::text,'currency',ccy,'digest',effect_hash,
   'requestHash',accounting.journal_request_hash(cmd),'maker',platform.current_actor_id(),'sourceVersion',1,
   'makerSubject',maker_subject,'payload',payload,'fingerprint',fingerprint,'extraId',extra,
   'branches',jsonb_build_array(cmd->>'branchId'),'date',cmd->>'accountingDate','reference',ref,'lines',lines,
   'eventId',cmd->>'sourceEventId','saleId',CASE WHEN cmd->>'sourceDocumentType'='receipt_adjustment' THEN cmd->>'sourceDocumentId' END);
END $$;
REVOKE ALL ON FUNCTION finance.strict_snapshot FROM PUBLIC,erp_app_runtime;

-- Called only inside the final decision transaction, never by the submitting client.
CREATE FUNCTION finance.post_strict_operation(task finance.payment_approval_requests, cmd jsonb, reviewer_subject text,
 correlation text) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE proof uuid:=accounting.journal_uuid_v7(); stamp timestamptz:=clock_timestamp();
 hash text:=accounting.journal_request_hash(cmd); reviewer uuid:=platform.current_actor_id();
BEGIN
 IF task.state IS DISTINCT FROM 'approved' OR task.final_by IS DISTINCT FROM reviewer OR task.submitted_by=reviewer
  OR task.source_id::text IS DISTINCT FROM cmd->>'sourceEventId'
  OR task.snapshot->>'requestHash' IS DISTINCT FROM hash
  OR NOT accounting.workflow_actor_has(task.tenant_id,task.company_id,reviewer,reviewer_subject,'accounting.journal.post')
 THEN RAISE EXCEPTION 'JOURNAL_REVIEW_STALE' USING ERRCODE='23514';END IF;
 IF jsonb_array_length(cmd->'lines')=0 AND task.kind='reissue' AND task.digest=accounting.journal_effect_digest(cmd) THEN RETURN '{}'; END IF;
 IF task.digest IS DISTINCT FROM (SELECT effect_hash FROM accounting.review_journal_effect(cmd))
 THEN RAISE EXCEPTION 'JOURNAL_REVIEW_STALE' USING ERRCODE='23514';END IF;
 INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
  evidence_ref,request_hash,effect_hash,approved_at,expires_at)
 VALUES(proof,task.tenant_id,task.company_id,task.submitted_by,reviewer,reviewer,
  'strict-operation:'||task.id,hash,task.digest,stamp,stamp+interval '1 minute');
 RETURN accounting.post_journal(reviewer_subject,correlation,cmd||jsonb_build_object('approvalId',proof));
END $$;
REVOKE ALL ON FUNCTION finance.post_strict_operation FROM PUBLIC,erp_app_runtime;


DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='assert_ticket_posting';
 IF strpos(src,$old$IF command->>'sourceDocumentType'='party_transfer' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected assert_ticket_posting definition'; END IF;
 src:=replace(src,$old$IF command->>'sourceDocumentType'='party_transfer' THEN$old$,$new$IF command->>'sourceDocumentType' IN ('party_credit','receipt_adjustment') AND receipt.evidence_ref LIKE 'strict-operation:%' THEN
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE OR finance.approval_mode() IS DISTINCT FROM 'strict'
    OR receipt.approved_by_id IS DISTINCT FROM platform.current_actor_id() OR receipt.executor_id IS DISTINCT FROM receipt.approved_by_id
    OR receipt.request_hash IS DISTINCT FROM accounting.journal_request_hash(command)
    OR receipt.effect_hash IS DISTINCT FROM (SELECT effect_hash FROM accounting.review_journal_effect(command))
    OR NOT EXISTS (SELECT FROM finance.payment_approval_requests q WHERE
      (q.tenant_id,q.company_id,q.state,q.final_by,q.submitted_by,q.digest)=(receipt.tenant_id,receipt.company_id,'approved',
       receipt.approved_by_id,receipt.prepared_by_id,receipt.effect_hash) AND receipt.evidence_ref='strict-operation:'||q.id
      AND q.source_id::text=command->>'sourceEventId' AND q.snapshot->>'requestHash'=receipt.request_hash
      AND ((q.kind IN ('advance','apply') AND command->>'sourceDocumentType'='party_credit' AND q.source_id::text=command->>'sourceDocumentId')
        OR (q.kind IN ('ancillary','reissue') AND command->>'sourceDocumentType'='receipt_adjustment' AND q.snapshot->>'saleId'=command->>'sourceDocumentId')))
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN;
 END IF;
 IF command->>'sourceDocumentType'='party_transfer' THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='post_journal';
 IF strpos(src,$old$IF accounting.owner_posting_policy(t,c,(command->>'accountingDate')::date)$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_journal definition'; END IF;
 src:=replace(src,$old$IF accounting.owner_posting_policy(t,c,(command->>'accountingDate')::date)$old$,$new$IF accounting._review_owner_posting_policy(t,c,(command->>'accountingDate')::date,
        CASE WHEN approval.evidence_ref LIKE 'strict-operation:%' AND approval.approved_by_id IS NOT NULL THEN approval.prepared_by_id ELSE actor END)$new$);
 IF strpos(src,$old$AND p.source_id::text=command->>'sourceDocumentId' AND p.final_by$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_journal definition'; END IF;
 src:=replace(src,$old$AND p.source_id::text=command->>'sourceDocumentId' AND p.final_by$old$,$new$AND p.source_id::text=CASE WHEN approval.evidence_ref='strict-operation:'||p.id THEN command->>'sourceEventId' ELSE command->>'sourceDocumentId' END AND p.final_by$new$);
 IF strpos(src,$old$IF (direct_sale OR command->>'sourceModule'='manual_journal')$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_journal definition'; END IF;
 src:=replace(src,$old$IF (direct_sale OR command->>'sourceModule'='manual_journal')$old$,$new$IF (direct_sale OR command->>'sourceModule'='manual_journal' OR approval.evidence_ref LIKE 'strict-operation:%')$new$);
 EXECUTE src;
END $upgrade$;


-- Build previews and execute approved operations through the same validation, pricing,
-- allocation, credit-limit, branch and event code used by ordinary ticketing.

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_event';
 IF strpos(src,$old$finance.credit_event(sub text, aal text, corr text, args jsonb)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$finance.credit_event(sub text, aal text, corr text, args jsonb)$old$,$new$finance._review_credit_event(sub text, aal text, corr text, args jsonb, reviewing boolean, task finance.payment_approval_requests, reviewer_subject text)$new$);
 IF strpos(src,$old$a uuid:=platform.current_actor_id();$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$a uuid:=platform.current_actor_id();$old$,$new$a uuid:=coalesce(task.submitted_by,platform.current_actor_id());$new$);
 IF strpos(src,$old$key_id uuid:=accounting.journal_uuid_v7();$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$key_id uuid:=accounting.journal_uuid_v7();$old$,$new$key_id uuid:=coalesce(task.source_id,accounting.journal_uuid_v7());$new$);
 IF strpos(src,$old$IF act IN ('advance','apply') AND finance.approval_mode()='strict' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$IF act IN ('advance','apply') AND finance.approval_mode()='strict' THEN$old$,$new$IF reviewing AND (finance.approval_mode() IS DISTINCT FROM 'strict' OR act NOT IN ('advance','apply')) OR
   NOT reviewing AND act IN ('advance','apply') AND finance.approval_mode()='strict' THEN$new$);
 IF strpos(src,$old$finance.credit_owner(sub,d,act IN ('pay','request'))$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$finance.credit_owner(sub,d,act IN ('pay','request'))$old$,$new$finance._review_credit_owner(sub,d,act IN ('pay','request'),a)$new$);
 IF strpos(src,$old$finance.credit_evidence(sub,k,b,account,d,amt,legs,args)$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$finance.credit_evidence(sub,k,b,account,d,amt,legs,args)$old$,$new$finance._review_credit_evidence(sub,k,b,account,d,amt,legs,args,a)$new$);
 IF strpos(src,$old$proof:=accounting.journal_uuid_v7();$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$proof:=accounting.journal_uuid_v7();$old$,$new$IF reviewing THEN
     IF task.id IS NULL THEN
       PERFORM finance._review_credit_evidence(sub,k,b,account,d,amt,legs,args,a);
       RETURN finance.strict_snapshot(cmd,args,left(p.code,40)||' · '||left(why,120),sub,accounting.journal_effect_digest(args));
     END IF;
     receipt:=finance.post_strict_operation(task,cmd,reviewer_subject,corr);
    ELSE
    proof:=accounting.journal_uuid_v7();$new$);
 IF strpos(src,$old$receipt:=accounting.post_journal(sub,corr,cmd);$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$receipt:=accounting.post_journal(sub,corr,cmd);$old$,$new$receipt:=accounting.post_journal(sub,corr,cmd);
    END IF;$new$);
 IF strpos(src,$old$VALUES(key_id,t,c,k,b,a,op,$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_event definition'; END IF;
 src:=replace(src,$old$VALUES(key_id,t,c,k,b,a,op,$old$,$new$VALUES(key_id,t,c,k,b,platform.current_actor_id(),op,$new$);
 EXECUTE src;

END $upgrade$;
REVOKE ALL ON FUNCTION finance._review_credit_event(sub text, aal text, corr text, args jsonb, reviewing boolean, task finance.payment_approval_requests, reviewer_subject text) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION finance.credit_event(sub text, aal text, corr text, args jsonb) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT finance._review_credit_event(sub, aal, corr, args, false,NULL::finance.payment_approval_requests,NULL::text);
$wrap$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='post_ticket_service';
 IF strpos(src,$old$travel.post_ticket_service(subject text, aal text, correlation text, requested uuid, input jsonb, fingerprint text, replayed boolean)$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$travel.post_ticket_service(subject text, aal text, correlation text, requested uuid, input jsonb, fingerprint text, replayed boolean)$old$,$new$travel._review_post_ticket_service(subject text, aal text, correlation text, requested uuid, input jsonb, fingerprint text, replayed boolean, reviewing boolean, task finance.payment_approval_requests, reviewer_subject text)$new$);
 IF strpos(src,$old$actor uuid := platform.current_actor_id();$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$actor uuid := platform.current_actor_id();$old$,$new$actor uuid := coalesce(task.submitted_by,platform.current_actor_id());$new$);
 IF strpos(src,$old$edit_id uuid:=accounting.journal_uuid_v7();$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$edit_id uuid:=accounting.journal_uuid_v7();$old$,$new$edit_id uuid:=coalesce(task.source_id,accounting.journal_uuid_v7());$new$);
 IF strpos(src,$old$extra_id:=accounting.journal_uuid_v7();$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$extra_id:=accounting.journal_uuid_v7();$old$,$new$extra_id:=coalesce((task.snapshot->>'extraId')::uuid,accounting.journal_uuid_v7());$new$);
 IF strpos(src,$old$OR NOT travel.ticket_visible(w,subject) THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$OR NOT travel.ticket_visible(w,subject) THEN$old$,$new$OR (task.id IS NULL AND NOT travel.ticket_visible(w,subject)) THEN$new$);
 IF strpos(src,$old$policy:=travel.ticket_service_policy(w,subject,day);$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$policy:=travel.ticket_service_policy(w,subject,day);$old$,$new$IF reviewing IS DISTINCT FROM (finance.approval_mode()='strict') THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
  policy:=travel._review_ticket_service_policy(w,subject,day,actor);$new$);
 IF strpos(src,$old$IF jsonb_array_length(entries)>0 THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$IF jsonb_array_length(entries)>0 THEN$old$,$new$IF reviewing OR jsonb_array_length(entries)>0 THEN$new$);
 IF strpos(src,$old$SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);$old$,$new$IF reviewing THEN
      IF task.id IS NULL THEN
        RETURN finance.strict_snapshot(cmd,input,w.document_number||' · '||left(why,150),subject,fingerprint,extra_id);
      END IF;
      result:=finance.post_strict_operation(task,cmd,reviewer_subject,correlation);
    ELSE
    SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);$new$);
 IF strpos(src,$old$IF finance.approval_mode()='strict' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    result:=accounting.post_journal(subject,correlation,cmd);$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$IF finance.approval_mode()='strict' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    result:=accounting.post_journal(subject,correlation,cmd);$old$,$new$result:=accounting.post_journal(subject,correlation,cmd);
    END IF;$new$);
 IF strpos(src,$old$IF result->>'journalId' IS NULL THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$IF result->>'journalId' IS NULL THEN$old$,$new$IF jsonb_array_length(entries)>0 AND result->>'journalId' IS NULL THEN$new$);
 IF strpos(src,$old$op,actor,editor_name,why$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$op,actor,editor_name,why$old$,$new$op,platform.current_actor_id(),editor_name,why$new$);
 IF strpos(src,$old$platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text$old$,$new$platform.resolve_user_memberships('supabase',coalesce(reviewer_subject,subject)) identity WHERE identity->'user'->>'id'=platform.current_actor_id()::text$new$);
 IF strpos(src,$old$WHERE (x.tenant_id,x.company_id,x.document_id,x.editor_id,x.operation_id)=(t,c,w.id,actor,op);$old$)=0 THEN RAISE EXCEPTION 'Unexpected post_ticket_service definition'; END IF;
 src:=replace(src,$old$WHERE (x.tenant_id,x.company_id,x.document_id,x.editor_id,x.operation_id)=(t,c,w.id,actor,op);$old$,$new$WHERE (x.tenant_id,x.company_id,x.document_id,x.operation_id)=(t,c,w.id,op)
      AND (x.editor_id=actor OR EXISTS (SELECT FROM finance.payment_approval_requests q WHERE
       (q.tenant_id,q.company_id,q.source_id,q.submitted_by,q.final_by,q.state)=(t,c,x.id,actor,x.editor_id,'posted')));$new$);
 EXECUTE src;

END $upgrade$;
REVOKE ALL ON FUNCTION travel._review_post_ticket_service(subject text, aal text, correlation text, requested uuid, input jsonb, fingerprint text, replayed boolean, reviewing boolean, task finance.payment_approval_requests, reviewer_subject text) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION travel.post_ticket_service(subject text, aal text, correlation text, requested uuid, input jsonb, fingerprint text, replayed boolean) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $wrap$
 SELECT travel._review_post_ticket_service(subject, aal, correlation, requested, input, fingerprint, replayed, false,NULL::finance.payment_approval_requests,NULL::text);
$wrap$;


CREATE FUNCTION finance.submit_strict_operation(subject text, aal text, correlation text, sale_id uuid, input jsonb, fingerprint text)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 category text:=CASE WHEN sale_id IS NULL THEN input->>'action' ELSE input#>>'{change,kind}' END;
 task finance.payment_approval_requests; preview jsonb; op uuid:=(input->>'operationId')::uuid;
BEGIN
 IF finance.approval_mode() IS DISTINCT FROM 'strict' OR op IS NULL OR category IS NULL
    OR (sale_id IS NULL AND category NOT IN ('advance','apply')) OR (sale_id IS NOT NULL AND category NOT IN ('ancillary','reissue'))
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read') OR platform.workspace_assurance_satisfied(aal) IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 SELECT * INTO task FROM finance.payment_approval_requests q WHERE
   (q.tenant_id,q.company_id,q.submitted_by)=(t,c,actor) AND q.kind IN ('advance','apply','ancillary','reissue')
   AND q.snapshot->'payload'->>'operationId'=op::text;
 IF FOUND THEN
   IF task.snapshot->>'fingerprint' IS DISTINCT FROM fingerprint OR task.snapshot->>'saleId' IS DISTINCT FROM sale_id::text
    THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
 ELSE
   IF sale_id IS NOT NULL AND EXISTS(SELECT FROM finance.payment_approval_requests q WHERE
    (q.tenant_id,q.company_id)=(t,c) AND q.kind IN ('ancillary','reissue') AND q.snapshot->>'saleId'=sale_id::text
    AND q.state IN ('pending','awaiting_second','approved','posting_blocked'))
    THEN RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514';END IF;
   -- Discard even temporary payable rows created while resolving a new purchase source.
   BEGIN
     IF sale_id IS NULL THEN preview:=finance._review_credit_event(subject,aal,correlation,input,true,NULL,NULL);
     ELSE preview:=travel._review_post_ticket_service(subject,aal,correlation,sale_id,input,fingerprint,false,true,NULL,NULL);
     END IF;
     RAISE SQLSTATE 'P7001';
   EXCEPTION WHEN SQLSTATE 'P7001' THEN NULL;
   END;
   IF preview->>'digest' IS NULL OR preview->>'eventId' IS NULL OR preview->>'fingerprint' IS DISTINCT FROM fingerprint
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_EFFECT_MISSING' USING ERRCODE='23514'; END IF;
   PERFORM finance._review_route_payment_approval(category,(preview->>'eventId')::uuid,preview);
   SELECT * INTO STRICT task FROM finance.payment_approval_requests q
    WHERE (q.tenant_id,q.company_id,q.source_id,q.kind)=(t,c,(preview->>'eventId')::uuid,category);
 END IF;
 RETURN jsonb_build_object('id',coalesce(sale_id,task.source_id),'approvalRequestId',task.id,'status',task.state);
END $$;
REVOKE ALL ON FUNCTION finance.submit_strict_operation FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.execute_strict_operation(subject text, aal text, correlation text, requested uuid)
 RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();actor uuid:=platform.current_actor_id();
 task finance.payment_approval_requests; s jsonb; b uuid; result jsonb;
BEGIN
 SELECT * INTO STRICT task FROM finance.payment_approval_requests q WHERE
   (q.tenant_id,q.company_id,q.id,q.state,q.final_by)=(t,c,requested,'approved',actor) FOR UPDATE;
 s:=task.snapshot; b:=(s#>>'{branches,0}')::uuid;
 IF finance.approval_mode() IS DISTINCT FROM 'strict' OR task.kind NOT IN ('advance','apply','ancillary','reissue') OR actor=task.submitted_by
 OR b IS NULL OR (platform.operating_branch() IS NOT NULL AND b<>platform.operating_branch())
 OR (platform.staff_branch_ids() IS NOT NULL AND NOT b=ANY(platform.staff_branch_ids()))
 OR EXISTS(SELECT FROM platform.branch_memberships m WHERE (m.tenant_id,m.company_id,m.user_id)=(t,c,task.submitted_by))
    AND NOT EXISTS(SELECT FROM platform.branch_memberships m WHERE (m.tenant_id,m.company_id,m.user_id,m.branch_id,m.status)=(t,c,task.submitted_by,b,'active'))
 OR NOT accounting.workflow_actor_has(t,c,task.submitted_by,s->>'makerSubject','accounting.ledger.read')
 OR finance.approval_candidate_subject(t,c,actor,task.kind) IS NULL
 OR EXISTS (SELECT FROM finance.payment_approval_decisions d WHERE (d.tenant_id,d.company_id,d.request_id,d.action)=(t,c,task.id,'approve')
     AND finance.approval_candidate_subject(t,c,d.actor_id,task.kind) IS NULL)
 THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501'; END IF;
 IF task.kind IN ('advance','apply') THEN
   result:=finance._review_credit_event(s->>'makerSubject',aal,correlation,s->'payload',true,task,subject);
 ELSE
   result:=travel._review_post_ticket_service(s->>'makerSubject',aal,correlation,(s->>'saleId')::uuid,s->'payload',
      s->>'fingerprint',false,true,task,subject);
   IF task.kind='reissue' AND s->'lines'='[]'::jsonb THEN RETURN NULL; END IF;
 END IF;
 RETURN (result->>'journalId')::uuid;
END $$;
REVOKE ALL ON FUNCTION finance.execute_strict_operation FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_command';
 IF strpos(src,$old$result:=finance.credit_event(sub,aal,corr,args);$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_command definition'; END IF;
 src:=replace(src,$old$result:=finance.credit_event(sub,aal,corr,args);$old$,$new$IF args->>'action' IN ('advance','apply') AND finance.approval_mode()='strict' THEN
    result:=finance.submit_strict_operation(sub,aal,corr,NULL,args,digest);
  ELSE result:=finance.credit_event(sub,aal,corr,args); END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$RETURN travel.post_ticket_service($old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$RETURN travel.post_ticket_service($old$,$new$IF prior.id IS NULL AND finance.approval_mode()='strict' THEN
      RETURN finance.submit_strict_operation(subject,aal,correlation,requested,input,fingerprint);
    END IF;
    RETURN travel.post_ticket_service($new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='decide_payment_approval';
 IF strpos(src,$old$ticket boolean;$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$ticket boolean;$old$,$new$ticket boolean; special boolean;$new$);
 IF strpos(src,$old$ticket:=task.kind IN$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$ticket:=task.kind IN$old$,$new$special:=task.kind IN ('advance','apply','ancillary','reissue');
 ticket:=special OR task.kind IN$new$);
 IF strpos(src,$old$IF decision<>'reject' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$IF decision<>'reject' THEN$old$,$new$IF decision<>'reject' AND NOT special THEN$new$);
 IF strpos(src,$old$IF decision<>'retry' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$IF decision<>'retry' THEN$old$,$new$IF decision<>'retry' AND NOT special THEN$new$);
 IF strpos(src,$old$IF task.kind='refund' THEN
     SELECT revision$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$IF task.kind='refund' THEN
     SELECT revision$old$,$new$IF special THEN
     journal:=finance.execute_strict_operation(subject,aal,correlation,task.id);
   ELSIF task.kind='refund' THEN
     SELECT revision$new$);
 IF strpos(src,$old$IF journal IS NULL THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$IF journal IS NULL THEN$old$,$new$IF journal IS NULL AND (task.kind='reissue' AND task.snapshot->'lines'='[]'::jsonb) IS NOT TRUE THEN$new$);
 IF strpos(src,$old$GET STACKED DIAGNOSTICS err=MESSAGE_TEXT;$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$GET STACKED DIAGNOSTICS err=MESSAGE_TEXT;$old$,$new$GET STACKED DIAGNOSTICS err=MESSAGE_TEXT;
   -- No approval survives a stale balance or receipt. The pending request can be returned.
   IF special THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;$new$);
 EXECUTE src;
END $upgrade$;


DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_summary';
 IF strpos(src,$old$'reference',q.snapshot->>'reference','mine'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_summary definition'; END IF;
 src:=replace(src,$old$'reference',q.snapshot->>'reference','mine'$old$,$new$'reference',q.snapshot->>'reference','saleId',q.snapshot->>'saleId','mine'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_read_before_branch';
 IF strpos(src,$old$SELECT z.result INTO metadata FROM finance.credit_operations z$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_read_before_branch definition'; END IF;
 src:=replace(src,$old$SELECT z.result INTO metadata FROM finance.credit_operations z$old$,$new$SELECT jsonb_strip_nulls(jsonb_build_object('outcome','committed','id',coalesce(q.snapshot->>'saleId',q.source_id::text),
   'approvalRequestId',q.id,'status',q.state,'journalId',q.journal_id)) INTO metadata FROM finance.payment_approval_requests q
   WHERE (q.tenant_id,q.company_id,q.submitted_by)=(t,c,actor) AND q.kind IN ('advance','apply','ancillary','reissue')
    AND q.snapshot->'payload'->>'operationId'=requested::text AND finance.approval_task_scoped(q,t,c,actor,subject)
    AND (platform.operating_branch() IS NULL OR q.snapshot#>>'{branches,0}'=platform.operating_branch()::text)
    AND (platform.staff_branch_ids() IS NULL OR (q.snapshot#>>'{branches,0}')::uuid=ANY(platform.staff_branch_ids()));
 IF FOUND THEN RETURN metadata; END IF;
 SELECT z.result INTO metadata FROM finance.credit_operations z$new$);
 EXECUTE src;
END $upgrade$;

-- A credit entered on New Receipt is an intent until the sale itself posts.
-- Preserve the request on that exact revision. Route it separately using the original maker.
CREATE FUNCTION finance.queue_sale_credit(sale uuid, aal text, correlation text)
 RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); w travel.ticket_documents;
 intent jsonb; snap jsonb; seed finance.payment_approval_requests;
BEGIN
 SELECT * INTO STRICT w FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status)=(t,c,sale,'sale','posted');
 SELECT e.review->'creditIntent' INTO intent FROM audit.ticketing_events e
  WHERE (e.tenant_id,e.company_id,e.document_id,e.actor_id,e.action)=(t,c,w.id,w.prepared_by,'create')
  AND e.review->>'creditRevision'=w.revision::text;
 IF intent IS NULL THEN RETURN; END IF;
 IF w.approved_by IS DISTINCT FROM platform.current_actor_id() OR w.prepared_by=w.approved_by
   OR w.customer_id::text IS DISTINCT FROM intent->>'partyId' OR w.id::text IS DISTINCT FROM intent->>'itemId'
   OR NOT EXISTS (SELECT FROM accounting.journal_entries j
     WHERE (j.tenant_id,j.company_id,j.id,j.branch_id)=(t,c,w.journal_id,(intent->>'branchId')::uuid))
 THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501'; END IF;
 seed.submitted_by:=w.prepared_by;
 snap:=finance._review_credit_event(w.prepared_subject,aal,correlation,intent,true,seed,NULL);
 IF snap->>'eventId' IS NULL THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_EFFECT_MISSING' USING ERRCODE='23514'; END IF;
 PERFORM finance._review_route_payment_approval('apply',(snap->>'eventId')::uuid,
   snap||jsonb_build_object('maker',w.prepared_by,'linkedSale',w.id));
END $$;
REVOKE ALL ON FUNCTION finance.queue_sale_credit FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$IF input ? 'applyCredit' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$IF input ? 'applyCredit' THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;$old$,$new$IF input ? 'applyCredit' THEN
        IF NOT record_receipt OR finance.approval_mode() IS DISTINCT FROM 'strict'
          OR finance.credit_owner(subject,(draft->>'accountingDate')::date,false) IS NULL
        THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
        IF travel.ticket_amount(input->>'applyCredit')<>round(travel.ticket_amount(input->>'applyCredit'),2)
          OR travel.ticket_amount(input->>'applyCredit')>coalesce((SELECT sum(p.available) FROM finance.credit_positions p
            WHERE (p.tenant_id,p.company_id,p.party_id,p.branch_id)=(t,c,w.customer_id,(draft->>'branchId')::uuid)),0)
          OR travel.ticket_amount(input->>'applyCredit')+coalesce((SELECT sum(travel.ticket_amount(x->>'amount'))
            FROM jsonb_array_elements(input#>'{collectionPlan,payments}') x),0)
           >(SELECT sum(travel.ticket_amount(x->>'sell')) FROM jsonb_array_elements(draft->'lines') x)
        THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
        updated_history:=jsonb_build_object('creditRevision',w.revision,'creditIntent',
          jsonb_build_object('operationId',accounting.journal_uuid_v7(),'action','apply','partyId',w.customer_id,
          'branchId',draft->>'branchId','itemId',w.id,'amount',input->>'applyCredit'));
      END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='decide_payment_approval';
 IF strpos(src,$old$SELECT journal_id INTO STRICT journal FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$SELECT journal_id INTO STRICT journal FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);$old$,$new$SELECT journal_id INTO STRICT journal FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);
     IF task.kind='sale' AND finance.approval_mode()='strict' THEN PERFORM finance.queue_sale_credit(task.source_id,aal,correlation); END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_task_scoped';
 IF strpos(src,$old$SELECT (task.tenant_id,task.company_id)=(t,c) AND ($old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_task_scoped definition'; END IF;
 src:=replace(src,$old$SELECT (task.tenant_id,task.company_id)=(t,c) AND ($old$,$new$SELECT (task.tenant_id,task.company_id)=(t,c)
 AND (task.kind NOT IN ('advance','apply','ancillary','reissue') OR (
   (platform.operating_branch() IS NULL OR task.snapshot#>>'{branches,0}'=platform.operating_branch()::text)
   AND (platform.staff_branch_ids() IS NULL OR (task.snapshot#>>'{branches,0}')::uuid=ANY(platform.staff_branch_ids()))))
 AND ($new$);
 EXECUTE src;
END $upgrade$;
