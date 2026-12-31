-- ADR-069. No changes to posted journals, published routing versions or outstanding requests.
ALTER TABLE audit.approval_usage ADD COLUMN direct_decision jsonb;
-- Use a separate proof family. Retain every existing issuer constraint.
DO $setup$
DECLARE issuer text; documents text; policy_pattern text;
BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT issuer FROM pg_constraint WHERE conrelid='accounting.posting_authorizations'::regclass AND conname='ck_posting_authorization_issuer';
 -- Keep the existing policy pattern intact so card settlement and approval
 -- deployments work in either order. The digest and all issuer checks stay shared.
 policy_pattern:=CASE WHEN strpos(issuer,'^ticket-(sale|collection|voucher|adjustment|credit|card)-policy:')>0
   THEN 'ticket-(sale|collection|voucher|adjustment|credit|card)-policy'
   ELSE 'ticket-(sale|collection|voucher|adjustment|credit)-policy' END;
 IF strpos(issuer,'^'||policy_pattern||':[a-f0-9]{64}$')=0 THEN RAISE EXCEPTION 'Unexpected authorization schema'; END IF;
 ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer;
 EXECUTE 'ALTER TABLE accounting.posting_authorizations ADD CONSTRAINT ck_posting_authorization_issuer ' ||
 replace(issuer,'^'||policy_pattern||':','^(ticket-matrix-policy|'||policy_pattern||'):');
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT documents FROM pg_constraint WHERE conrelid='travel.ticket_documents'::regclass AND conname='ck_ticket_document_posting_authority';
 ALTER TABLE travel.ticket_documents DROP CONSTRAINT ck_ticket_document_posting_authority;
 EXECUTE 'ALTER TABLE travel.ticket_documents ADD CONSTRAINT ck_ticket_document_posting_authority CHECK (('||documents||') OR
 (kind=''supplier_correction'' AND direct_posting AND approved_by IS NULL AND approved_subject IS NULL AND executor_id IS NOT NULL
 AND executor_id=prepared_by AND authorization_id IS NOT NULL AND expires_at IS NOT NULL AND original_payment_id IS NOT NULL
 AND (status=''posting'' OR (status=''posted'' AND document_number IS NOT NULL AND document_number LIKE ''SC-%''))))';
END $setup$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='validate_staff_matrix';
 IF strpos(src,$old$'sale','receipt','receive','advance','apply','ancillary','reissue'$old$)=0 THEN RAISE EXCEPTION 'Unexpected validate_staff_matrix definition'; END IF;
 src:=replace(src,$old$'sale','receipt','receive','advance','apply','ancillary','reissue'$old$,$new$'sale','receipt','receive','advance','apply','ancillary','reissue','refund','supplier_correction'$new$);
 IF strpos(src,$old$IF NOT r?'staffRules' THEN CONTINUE; END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected validate_staff_matrix definition'; END IF;
 src:=replace(src,$old$IF NOT r?'staffRules' THEN CONTINUE; END IF;$old$,$new$IF r?'notifyOwner' AND jsonb_typeof(r->'notifyOwner') IS DISTINCT FROM 'boolean'
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
  IF NOT r?'staffRules' THEN CONTINUE; END IF;$new$);
 IF strpos(src,$old$(r->>'kind' IN ('supplier_correction','refund') AND r->'staffRules'<>'[]') OR$old$)=0 THEN RAISE EXCEPTION 'Unexpected validate_staff_matrix definition'; END IF;
 src:=replace(src,$old$(r->>'kind' IN ('supplier_correction','refund') AND r->'staffRules'<>'[]') OR$old$,$new$$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='matrix_gate';
 IF strpos(src,$old$IF k IN ('refund','supplier_correction') THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected matrix_gate definition'; END IF;
 src:=replace(src,$old$IF k IN ('refund','supplier_correction') THEN$old$,$new$IF k IN ('refund','supplier_correction') AND (cfg.enabled IS NOT TRUE OR h.version IS NULL OR cfg.strict_review
   OR cfg.saved_by IS DISTINCT FROM platform.company_owner(cfg.tenant_id,cfg.company_id)) THEN$new$);
 IF strpos(src,$old$ -- Explicit decisions$old$)=0 THEN RAISE EXCEPTION 'Unexpected matrix_gate definition'; END IF;
 src:=replace(src,$old$ -- Explicit decisions$old$,$new$ IF k IN ('refund','supplier_correction') AND gate IS NULL THEN RETURN '{"mode":"review"}'; END IF;
 -- Explicit decisions$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_members';
 IF strpos(src,$old$    CASE WHEN voucher AND own AND pay$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_members definition'; END IF;
 src:=replace(src,$old$    CASE WHEN voucher AND own AND pay$old$,$new$    CASE WHEN correct AND post AND ticketpost THEN 'supplier_correction' END,
    CASE WHEN refund AND post AND ticketpost THEN 'refund' END,
    CASE WHEN voucher AND own AND pay$new$);
 EXECUTE src;
END $upgrade$;

-- Both submission paths hold the company posting lock. A direct proof has no reviewer.
CREATE FUNCTION finance.ticket_matrix_proof(subject text, aal text, category text, source uuid, cmd jsonb, digest text)
 RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 snap jsonb; proof uuid; policy uuid;
BEGIN
 IF finance.approval_mode() IS DISTINCT FROM 'custom' OR category NOT IN ('refund','supplier_correction')
   OR travel.ticket_nominated(t,c,actor,subject,(cmd->>'accountingDate')::date) IS NOT TRUE
   OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') IS NOT TRUE
   OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') IS NOT TRUE
 THEN RETURN NULL; END IF;
 snap:=finance.approval_snapshot(category,source);
 IF finance.needs_review(category,(snap->>'amount')::numeric,snap->'branches') THEN RETURN NULL; END IF;
 IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM accounting.assert_journal_actor(subject,false);
 IF snap->>'maker' IS DISTINCT FROM actor::text OR snap->>'digest' IS DISTINCT FROM digest
    OR snap->>'requestHash' IS DISTINCT FROM accounting.journal_request_hash(cmd)
    OR EXISTS (SELECT FROM finance.payment_approval_requests q WHERE (q.tenant_id,q.company_id,q.source_id)=(t,c,source)
      AND q.state IN ('pending','awaiting_second','approved','posting_blocked'))
 THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT (r.effect->>'policyVersionId')::uuid INTO STRICT policy FROM accounting.review_journal_effect(cmd) r WHERE r.issue IS NULL;
 IF policy IS NULL THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 proof:=accounting.journal_uuid_v7();
 INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,ticket_sale_policy_id,
    evidence_ref,request_hash,effect_hash,approved_at,expires_at)
 VALUES (proof,t,c,actor,actor,policy,'ticket-matrix-policy:'||digest,snap->>'requestHash',digest,clock_timestamp(),clock_timestamp()+interval '5 minutes');
 RETURN proof;
END $$;
REVOKE ALL ON FUNCTION finance.ticket_matrix_proof(text,text,text,uuid,jsonb,text) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='accounting'::regnamespace AND proname='assert_confirmed_sale_authority';
 IF array_length(string_to_array(src,$old$IF a.evidence_ref LIKE 'ticket-credit-policy:%'$old$),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected assert_confirmed_sale_authority definition'; END IF;
 src:=replace(src,$old$IF a.evidence_ref LIKE 'ticket-credit-policy:%'$old$,$new$IF a.evidence_ref LIKE 'ticket-matrix-policy:%' THEN
    PERFORM accounting.assert_journal_actor(subject,false);
    IF command->>'kind' IS DISTINCT FROM 'post' OR command->>'sourceModule' IS DISTINCT FROM 'travel_ticketing'
      OR a.evidence_ref IS DISTINCT FROM 'ticket-matrix-policy:'||a.effect_hash
      OR a.request_hash IS DISTINCT FROM accounting.journal_request_hash(command)
      OR a.prepared_by_id IS DISTINCT FROM platform.current_actor_id() OR a.executor_id IS DISTINCT FROM a.prepared_by_id
      OR a.approved_by_id IS NOT NULL OR finance.approval_mode() IS DISTINCT FROM 'custom'
      OR travel.ticket_nominated(a.tenant_id,a.company_id,a.prepared_by_id,subject,(command->>'accountingDate')::date) IS NOT TRUE
      OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
      OR accounting.workflow_actor_has(a.tenant_id,a.company_id,a.prepared_by_id,subject,'travel.ticketing.cost') IS NOT TRUE
      OR accounting.workflow_actor_has(a.tenant_id,a.company_id,a.prepared_by_id,subject,'travel.ticketing.read') IS NOT TRUE
      OR a.ticket_sale_policy_id::text IS DISTINCT FROM (SELECT effect->>'policyVersionId' FROM accounting.review_journal_effect(command))
    THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    IF command->>'sourceDocumentType'='ticket_refund' THEN
      IF accounting.workflow_actor_has(a.tenant_id,a.company_id,a.prepared_by_id,subject,'travel.ticketing.draft') IS NOT TRUE
        OR NOT EXISTS(SELECT FROM travel.ticket_refund_revisions first_rev
        JOIN travel.ticket_refund_revisions r ON (r.tenant_id,r.company_id,r.refund_id)=(first_rev.tenant_id,first_rev.company_id,first_rev.id)
        WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.id,first_rev.actor_id)=
          (a.tenant_id,a.company_id,(command->>'sourceDocumentId')::uuid,a.prepared_by_id)
          AND r.status='draft' AND r.actor_id=a.prepared_by_id
          AND NOT EXISTS(SELECT FROM travel.ticket_refund_revisions newer WHERE newer.refund_id=r.refund_id AND newer.revision>r.revision)
          AND travel.refund_review(r)->>'effectHash'=a.effect_hash)
      THEN RAISE EXCEPTION 'REFUND_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
    ELSIF command->>'sourceDocumentType'='supplier_correction' THEN
      IF accounting.workflow_actor_has(a.tenant_id,a.company_id,a.prepared_by_id,subject,'travel.ticketing.correct') IS NOT TRUE
        OR NOT EXISTS (SELECT FROM travel.ticket_documents d JOIN finance.ticket_supplier_corrections x
          ON (x.tenant_id,x.company_id,x.document_id)=(d.tenant_id,d.company_id,d.id)
          WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status,d.authorization_id,d.prepared_by,d.executor_id)=
            (a.tenant_id,a.company_id,(command->>'sourceDocumentId')::uuid,'supplier_correction','posting',a.id,a.prepared_by_id,a.prepared_by_id)
            AND d.direct_posting AND d.approved_by IS NULL)
      THEN RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
    ELSE RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    RETURN;
  END IF;
  IF a.evidence_ref LIKE 'ticket-credit-policy:%'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='record_company_authority';
 IF strpos(src,$old$ IF category IS NULL THEN RETURN false; END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_company_authority definition'; END IF;
 src:=replace(src,$old$ IF category IS NULL THEN RETURN false; END IF;$old$,$new$ IF proof.ticket_sale_policy_id IS NOT NULL AND proof.evidence_ref LIKE 'ticket-matrix-policy:%' AND finance.approval_mode()='custom' THEN
   category:=CASE command->>'sourceDocumentType' WHEN 'ticket_refund' THEN 'refund' WHEN 'supplier_correction' THEN 'supplier_correction' END;
 END IF;
 IF category IS NULL THEN RETURN false; END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND oid='travel.ticket_refund(text,text,text,text,uuid,jsonb)'::regprocedure;
 IF strpos(src,$old$   IF action_name='submit' THEN next_status:='submitted';$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticket_refund definition'; END IF;
 src:=replace(src,$old$   IF action_name='submit' THEN next_status:='submitted';$old$,$new$   IF action_name='submit' THEN
     a:=finance.ticket_matrix_proof(subject,aal,'refund',requested,cmd,reviewed->>'effectHash');
     IF a IS NULL THEN next_status:='submitted';
     ELSE
       PERFORM set_config('app.verified_aal',aal,true);
       result:=accounting.post_journal(subject,correlation,cmd||jsonb_build_object('approvalId',a));
       j:=(result->>'journalId')::uuid;
       IF j IS NULL THEN RAISE EXCEPTION 'TICKET_POSTING_EVIDENCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
       next_status:='posted'; PERFORM travel.ticket_bump(t,c);
     END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$    ELSIF action_name='submit' THEN
      UPDATE travel.ticket_documents SET status='submitted',version=version+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$    ELSIF action_name='submit' THEN
      UPDATE travel.ticket_documents SET status='submitted',version=version+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;$old$,$new$    ELSIF action_name='submit' THEN
      IF w.kind='supplier_correction' THEN
        approval_id:=finance.ticket_matrix_proof(subject,aal,w.kind,w.id,command,prepared->>'effectHash');
      END IF;
      IF approval_id IS NOT NULL AND w.kind='supplier_correction' THEN
        direct_rule:=jsonb_build_object('kind','supplier_correction');
        updated_history:=prepared->'effect';
        UPDATE travel.ticket_documents SET status='posting',direct_posting=true,authorization_id=approval_id,executor_id=actor,
         review=NULL,review_digest=NULL,expires_at=clock_timestamp()+interval '5 minutes'
         WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      ELSE
        UPDATE travel.ticket_documents SET status='submitted',version=version+1,review=NULL,review_digest=NULL
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      END IF;$new$);
 IF strpos(src,$old$((record_receipt OR owner_voucher) AND w.direct_posting)$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$((record_receipt OR owner_voucher) AND w.direct_posting)$old$,$new$((record_receipt OR owner_voucher OR (action_name='submit' AND document_kind='supplier_correction')) AND w.direct_posting)$new$);
 IF strpos(src,$old$IF direct_rule IS NOT NULL AND input ? 'collectionPlan'
        THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$IF direct_rule IS NOT NULL AND input ? 'collectionPlan'
        THEN$old$,$new$IF w.kind='sale' AND direct_rule IS NOT NULL AND input ? 'collectionPlan'
        THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='record_matrix_usage';
 IF strpos(src,$old$reviewed boolean;$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_matrix_usage definition'; END IF;
 src:=replace(src,$old$reviewed boolean;$old$,$new$reviewed boolean; decision jsonb; cfg config.payment_approval_versions; route jsonb; gate jsonb; h platform.company_owner_history;$new$);
 IF strpos(src,$old$ INSERT INTO audit.approval_usage(tenant_id,company_id,journal_id,maker,kind,local_day,amount)
 VALUES(t,c,j.id,a.prepared_by_id,k,today,total);$old$)=0 THEN RAISE EXCEPTION 'Unexpected record_matrix_usage definition'; END IF;
 src:=replace(src,$old$ INSERT INTO audit.approval_usage(tenant_id,company_id,journal_id,maker,kind,local_day,amount)
 VALUES(t,c,j.id,a.prepared_by_id,k,today,total);$old$,$new$ IF NOT reviewed THEN
   SELECT * INTO cfg FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1;
   SELECT * INTO h FROM platform.company_owner_history WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
   SELECT r INTO route FROM jsonb_array_elements(cfg.rules) r WHERE r->>'kind'=k;
   gate:=finance.matrix_gate(h,a.prepared_by_id,k,branches);
   decision:=jsonb_build_object('policyVersion',coalesce(cfg.revision,0),'mode',finance.approval_mode(),
     'owner',platform.company_owner(t,c),'ownerVersion',h.version,'gate',gate,
     'personal',coalesce((SELECT x->'decision' FROM jsonb_array_elements(route->'staffRules') x WHERE x->>'staffId'=a.prepared_by_id::text),'null'::jsonb),
     'notified',finance.approval_mode()='custom' AND coalesce((route->>'notifyOwner')::boolean,false));
 END IF;
 INSERT INTO audit.approval_usage(tenant_id,company_id,journal_id,maker,kind,local_day,amount,direct_decision)
 VALUES(t,c,j.id,a.prepared_by_id,k,today,total,decision);$new$);
 EXECUTE src;
END $upgrade$;

-- Owner-only information, never an approval request or a change to the journal.
CREATE FUNCTION finance.direct_history(viewer uuid, before_id uuid, term text, alerts boolean, today_only boolean, page_size integer)
 RETURNS TABLE(id uuid,summary jsonb,found_count bigint) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH visible AS (
  SELECT u.journal_id,u.kind,u.amount,u.direct_decision,j.posted_at,j.base_currency,j.source_document_id,j.journal_number,
   coalesce(business.exception_staff(u.tenant_id,u.company_id,u.maker,ARRAY[]::text[]),'Former staff') actor_name
  FROM audit.approval_usage u JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(u.tenant_id,u.company_id,u.journal_id)
  WHERE (u.tenant_id,u.company_id)=(platform.current_tenant_id(),platform.current_company_id())
   AND viewer=platform.current_actor_id() AND viewer=platform.company_owner(u.tenant_id,u.company_id)
   AND u.direct_decision IS NOT NULL AND (before_id IS NULL OR u.journal_id<before_id)
   AND (NOT alerts OR (u.direct_decision->>'notified'='true' AND u.direct_decision->>'owner'=viewer::text))
   AND (NOT today_only OR u.local_day=(SELECT finance.matrix_day()))
   AND (platform.operating_branch() IS NULL OR platform.record_in_branch('journal',j.id,platform.operating_branch()))
 )
 SELECT journal_id,jsonb_build_object('id',journal_id,'journalId',journal_id,'sourceId',source_document_id,
    'kind',kind,'submittedAt',posted_at,'reference',journal_number,'maker',actor_name,'amount',amount::text,'currency',base_currency,
    'direct',true,'notified',direct_decision->'notified','directRule',CASE
      WHEN direct_decision->>'mode'='standard' THEN 'Standard'
      WHEN direct_decision#>>'{gate,mode}'='limit' THEN 'Within limit '||(direct_decision#>>'{gate,limit}')
      WHEN direct_decision->>'personal' IS NOT NULL THEN 'Personal rule' ELSE 'Company rule' END,
    'policyVersion',direct_decision->'policyVersion','state','posted','version',1,'fallbackAt',posted_at,
    'mailState','disabled','needsDecision',false),CASE WHEN today_only THEN count(*) OVER () ELSE NULL END
 FROM visible WHERE nullif(term,'') IS NULL OR strpos(lower(concat_ws(' ',actor_name,kind,replace(kind,'_',' '),journal_number,journal_id,amount,source_document_id)),lower(term))>0
 ORDER BY journal_id DESC LIMIT page_size
$$;
REVOKE ALL ON FUNCTION finance.direct_history(uuid,uuid,text,boolean,boolean,integer) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_archive';
 IF strpos(src,$old$  SELECT q.id,finance.approval_task_view$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_archive definition'; END IF;
 src:=replace(src,$old$  SELECT q.id,finance.approval_task_view$old$,$new$  (SELECT q.id,finance.approval_task_view$new$);
 IF strpos(src,$old$   ORDER BY q.id DESC LIMIT 41) visible$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_archive definition'; END IF;
 src:=replace(src,$old$   ORDER BY q.id DESC LIMIT 41) visible$old$,$new$   ORDER BY q.id DESC LIMIT 41)
  UNION ALL
  SELECT h.id,h.summary FROM finance.direct_history(actor,cursor_id,keyword,status_filter='notified',false,41) h
   WHERE NOT mine AND status_filter IN ('all','direct','notified','posted')
  ORDER BY id DESC LIMIT 41) visible$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='payment_approval_inbox';
 IF strpos(src,$old$   RETURN finance.approval_day(t,c,actor,subject)||jsonb_build_object$old$)=0 THEN RAISE EXCEPTION 'Unexpected payment_approval_inbox definition'; END IF;
 src:=replace(src,$old$   RETURN finance.approval_day(t,c,actor,subject)||jsonb_build_object$old$,$new$   RETURN finance.approval_day(t,c,actor,subject)||CASE WHEN actor=platform.company_owner(t,c) THEN
     (SELECT jsonb_build_object('directAlerts',coalesce(jsonb_agg(h.summary ORDER BY h.id DESC),'[]'::jsonb),
         'alertCount',coalesce(max(h.found_count),0)) FROM finance.direct_history(actor,NULL,NULL,true,true,5) h)
     ELSE '{}'::jsonb END||jsonb_build_object$new$);
 EXECUTE src;
END $upgrade$;
