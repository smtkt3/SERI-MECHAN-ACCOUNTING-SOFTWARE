-- ADR-070. Preserve deployed standard mode values and every earlier request.
CREATE FUNCTION finance.owner_posting_off(maker uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(maker=platform.current_actor_id() AND platform.current_scope_level()='company'
   AND maker=platform.company_owner(platform.current_tenant_id(),platform.current_company_id())
   AND finance.approval_mode()='standard' AND NOT finance.payment_approval_active(),false)
$$;
REVOKE ALL ON FUNCTION finance.owner_posting_off(uuid) FROM PUBLIC,erp_app_runtime;

-- Called only by the two submit commands, after checking the saved version,
-- locked source, current owner, live permissions and exact financial effect.
CREATE FUNCTION finance.confirm_owner_post(proof uuid, category text, expected numeric, saved_reason text, confirmation jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE why text:=btrim(confirmation->>'reason');
BEGIN
 IF NOT finance.owner_posting_off(platform.current_actor_id()) THEN
  IF confirmation IS NOT NULL THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN;
 END IF;
 IF proof IS NULL OR expected IS NULL OR confirmation->>'kind' IS DISTINCT FROM category
   OR jsonb_typeof(confirmation->'amount') IS DISTINCT FROM 'string'
   OR (confirmation->>'amount') !~ '^(0|[1-9][0-9]{0,19})([.][0-9]{1,4})?$'
   OR (confirmation->>'amount')::numeric IS DISTINCT FROM expected
   OR jsonb_typeof(confirmation->'reason') IS DISTINCT FROM 'string'
   OR length(why) NOT BETWEEN 3 AND 500
   OR (length(btrim(saved_reason))>=3 AND why IS DISTINCT FROM btrim(saved_reason))
 THEN RAISE EXCEPTION 'OWNER_POST_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
 PERFORM set_config('app.owner_post_evidence',jsonb_build_object('proof',proof,'reason',why,'amount',expected::text)::text,true);
END $$;
REVOKE ALL ON FUNCTION finance.confirm_owner_post(uuid,text,numeric,text,jsonb) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='matrix_gate';
 IF strpos(src,$old$ IF k IN ('refund','supplier_correction') AND (cfg.enabled$old$)=0 THEN RAISE EXCEPTION 'Unexpected matrix_gate definition'; END IF;
 src:=replace(src,$old$ IF k IN ('refund','supplier_correction') AND (cfg.enabled$old$,$new$ IF k IN ('refund','supplier_correction') AND finance.owner_posting_off(maker) THEN RETURN '{"mode":"direct"}'; END IF;
 IF k IN ('refund','supplier_correction') AND (cfg.enabled$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='ticket_matrix_proof';
 IF strpos(src,$old$IF finance.approval_mode() IS DISTINCT FROM 'custom' OR category$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_matrix_proof definition'; END IF;
 src:=replace(src,$old$IF finance.approval_mode() IS DISTINCT FROM 'custom' OR category$old$,$new$IF (finance.approval_mode() IS DISTINCT FROM 'custom' AND NOT finance.owner_posting_off(actor)) OR category$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='assert_confirmed_sale_authority';
 IF strpos(src,$old$OR a.approved_by_id IS NOT NULL OR finance.approval_mode() IS DISTINCT FROM 'custom'$old$)=0 THEN RAISE EXCEPTION 'Unexpected assert_confirmed_sale_authority definition'; END IF;
 src:=replace(src,$old$OR a.approved_by_id IS NOT NULL OR finance.approval_mode() IS DISTINCT FROM 'custom'$old$,$new$OR a.approved_by_id IS NOT NULL OR (finance.approval_mode() IS DISTINCT FROM 'custom' AND
        (NOT finance.owner_posting_off(a.prepared_by_id) OR
         nullif(current_setting('app.owner_post_evidence',true),'')::jsonb->>'proof' IS DISTINCT FROM a.id::text))$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='record_company_authority';
 IF strpos(src,$old$AND finance.approval_mode()='custom' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$AND finance.approval_mode()='custom' THEN$old$,$new$AND (finance.approval_mode()='custom' OR finance.owner_posting_off(proof.prepared_by_id)) THEN$new$);
 IF strpos(src,$old$IF NOT finance.payment_approval_active() THEN RETURN false; END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$IF NOT finance.payment_approval_active() THEN RETURN false; END IF;$old$,$new$IF NOT finance.payment_approval_active() AND NOT (category IN ('refund','supplier_correction') AND finance.owner_posting_off(proof.prepared_by_id)) THEN RETURN false; END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND oid='travel.ticket_refund(text,text,text,text,uuid,jsonb)'::regprocedure;
 IF strpos(src,$old$a:=finance.ticket_matrix_proof(subject,aal,'refund',requested,cmd,reviewed->>'effectHash');$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_refund definition'; END IF;
 src:=replace(src,$old$a:=finance.ticket_matrix_proof(subject,aal,'refund',requested,cmd,reviewed->>'effectHash');$old$,$new$a:=finance.ticket_matrix_proof(subject,aal,'refund',requested,cmd,reviewed->>'effectHash');
     PERFORM finance.confirm_owner_post(a,'refund',(b->>'netCredit')::numeric,r.draft#>>'{pricing,plan,reason}',input->'ownerConfirmation');$new$);
 IF strpos(src,$old$ IF action_name NOT IN ('submit','approve','post','withdraw') THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_refund definition'; END IF;
 src:=replace(src,$old$ IF action_name NOT IN ('submit','approve','post','withdraw') THEN$old$,$new$ IF input?'ownerConfirmation' AND action_name<>'submit' THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
 IF action_name NOT IN ('submit','approve','post','withdraw') THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$approval_id:=finance.ticket_matrix_proof(subject,aal,w.kind,w.id,command,prepared->>'effectHash');$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$approval_id:=finance.ticket_matrix_proof(subject,aal,w.kind,w.id,command,prepared->>'effectHash');$old$,$new$approval_id:=finance.ticket_matrix_proof(subject,aal,w.kind,w.id,command,prepared->>'effectHash');
        PERFORM finance.confirm_owner_post(approval_id,w.kind,
          (SELECT sum((item->>'amount')::numeric) FROM jsonb_array_elements(draft->'allocations') item),
          draft->>'reason',input->'ownerConfirmation');$new$);
 IF strpos(src,$old$  IF action_name IN ('create','revise','check','submit','approve','post') AND NOT travel.ticket_sources_allowed($old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$  IF action_name IN ('create','revise','check','submit','approve','post') AND NOT travel.ticket_sources_allowed($old$,$new$  IF input?'ownerConfirmation' AND (action_name<>'submit' OR document_kind IS DISTINCT FROM 'supplier_correction') THEN
    RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
  IF action_name IN ('create','revise','check','submit','approve','post') AND NOT travel.ticket_sources_allowed($new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='record_matrix_usage';
 IF strpos(src,$old$'owner',platform.company_owner(t,c),'ownerVersion',h.version,'gate',gate,$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_matrix_usage definition'; END IF;
 src:=replace(src,$old$'owner',platform.company_owner(t,c),'ownerVersion',h.version,'gate',gate,$old$,$new$'owner',platform.company_owner(t,c),'ownerVersion',h.version,'gate',gate,
     'reason',CASE WHEN k IN ('refund','supplier_correction') AND finance.owner_posting_off(a.prepared_by_id)
          AND nullif(current_setting('app.owner_post_evidence',true),'')::jsonb->>'proof'=a.id::text
          THEN nullif(current_setting('app.owner_post_evidence',true),'')::jsonb->>'reason' ELSE j.description END,$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='direct_history';
 IF strpos(src,$old$'direct',true,'notified'$old$)=0 THEN RAISE EXCEPTION 'Unexpected direct_history definition'; END IF;
 src:=replace(src,$old$'direct',true,'notified'$old$,$new$'direct',true,'decisionReason',direct_decision->>'reason','notified'$new$);
 IF strpos(src,$old$WHEN direct_decision->>'mode'='standard' THEN 'Standard'$old$)=0 THEN RAISE EXCEPTION 'Unexpected direct_history definition'; END IF;
 src:=replace(src,$old$WHEN direct_decision->>'mode'='standard' THEN 'Standard'$old$,$new$WHEN direct_decision->>'mode'='standard' THEN 'Approval OFF'$new$);
 EXECUTE src;
END $upgrade$;
