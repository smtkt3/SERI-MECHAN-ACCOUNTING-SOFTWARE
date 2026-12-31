-- ADR-066. A direct voucher is created, submitted and posted in one transaction.
-- Bind the existing short-lived authorization to the workflow *before* submitting it.
-- Avoid creating spurious approver tasks and email for a direct posting. The central
-- posting gateway still independently checks the exact journal effect and policy limit.
CREATE FUNCTION finance.has_direct_voucher(w accounting.journal_workflows)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT w.kind='post' AND w.tenant_id=platform.current_tenant_id() AND w.company_id=platform.current_company_id()
 AND EXISTS (
   SELECT 1 FROM accounting.posting_authorizations a
   JOIN LATERAL (SELECT h.* FROM platform.company_owner_history h
     WHERE (h.tenant_id,h.company_id)=(w.tenant_id,w.company_id) ORDER BY version DESC LIMIT 1) h ON true
   WHERE (a.tenant_id,a.company_id)=(w.tenant_id,w.company_id) AND a.voucher_rule_id IS NOT NULL
    AND a.prepared_by_id=platform.current_actor_id() AND a.executor_id=a.prepared_by_id
    AND a.approved_by_id IS NULL AND a.approved_at>=transaction_timestamp() AND a.expires_at>clock_timestamp()
    AND (w.status='submitted' OR w.authorization_id=a.id)
    AND a.evidence_ref=accounting.voucher_authority_evidence(a,w.id)
    AND finance.posting_gate(h,a.prepared_by_id,a.voucher_kind)->>'mode' IN ('direct','limit')
 )
$$;
REVOKE ALL ON FUNCTION finance.has_direct_voucher(accounting.journal_workflows) FROM PUBLIC,erp_app_runtime;

DO $$
DECLARE src text; start_at int; end_at int; submit text; target regprocedure;
BEGIN
 src:=pg_get_functiondef('accounting.submit_confirmed_voucher(text,text,text,jsonb)'::regprocedure);
 start_at:=strpos(src,'PERFORM accounting.manage_journal_workflow(subject,aal,correlation,''submit'',wf,');
 end_at:=strpos(src,'SELECT * INTO STRICT w FROM accounting.journal_workflows WHERE (tenant_id,company_id,id)=(t,c,wf) AND status=''submitted'';');
 IF start_at=0 OR end_at<=start_at OR strpos(src,'UPDATE accounting.journal_workflows SET status=''approved'',authorization_id=a.id')=0
 THEN RAISE EXCEPTION 'Voucher workflow drift'; END IF;
 submit:=substr(src,start_at,end_at-start_at);
 src:=replace(src,submit,'');
 src:=replace(src,'(t,c,wf) AND status=''submitted'';','(t,c,wf) AND status=''draft'';');
 src:=replace(src,'UPDATE accounting.journal_workflows SET status=''approved'',authorization_id=a.id',
    submit||'UPDATE accounting.journal_workflows SET status=''approved'',authorization_id=a.id');
 EXECUTE src;
 FOREACH target IN ARRAY ARRAY['finance.prevent_unrouted_approval()'::regprocedure,'finance.track_payment_submission()'::regprocedure] LOOP
   src:=pg_get_functiondef(target);
   IF strpos(src,'IF TG_TABLE_NAME=''journal_workflows'' THEN')=0 THEN RAISE EXCEPTION 'Routing guard drift'; END IF;
   EXECUTE replace(src,'IF TG_TABLE_NAME=''journal_workflows'' THEN',
    'IF TG_TABLE_NAME=''journal_workflows'' THEN
      IF NEW.status IN (''submitted'',''approved'') AND finance.has_direct_voucher(NEW) THEN RETURN NEW; END IF;');
 END LOOP;
END $$;
