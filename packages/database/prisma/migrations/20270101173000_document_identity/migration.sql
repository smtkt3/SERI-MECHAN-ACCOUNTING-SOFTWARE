-- Resolve the published branding entitlement from verified company scope only.
CREATE OR REPLACE FUNCTION platform.workspace_identity_enabled()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
  previous_id text:=current_setting('app.internal_privileged_tenant_id',true);
  s platform.subscriptions; allowed boolean:=false;
BEGIN
  IF platform.current_scope_level() IS DISTINCT FROM 'company' OR c IS NULL OR t IS NULL
    OR nullif(current_setting('app.current_actor_id',true),'') IS NULL THEN RETURN false; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
  SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=t;
  IF NOT FOUND THEN
    allowed:=true; -- standalone installation
  ELSIF s.company_id=c AND NOT s.suspended AND (clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date BETWEEN s.starts AND s.ends
    AND to_regclass('platform.client_workspace_events') IS NOT NULL THEN
    PERFORM set_config('app.internal_privileged_tenant_id',s.operator_id::text,true);
    EXECUTE $query$SELECT snapshot#>'{live,whiteLabel}'='true'::jsonb FROM platform.client_workspace_events
      WHERE tenant_id=$1 AND company_id=$2 AND operator_id=$3 ORDER BY revision DESC LIMIT 1$query$
      INTO allowed USING t,c,s.operator_id;
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(previous_id,''),true);
  RETURN coalesce(allowed,false);
END $fn$;
REVOKE ALL ON FUNCTION platform.workspace_identity_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.workspace_identity_enabled() TO erp_app_runtime;

-- Some standalone profiles omit subscriber administration.
DO $update$
DECLARE def text; anchor text:=$text$f NOT IN ('summary','csv','booking','payment')$text$;
BEGIN
  IF to_regprocedure('platform.client_workspace(text,text,jsonb,text)') IS NOT NULL THEN
    def:=pg_get_functiondef('platform.client_workspace(text,text,jsonb,text)'::regprocedure);
    IF position(anchor IN def)=0 THEN RAISE EXCEPTION 'Client workspace revision mismatch'; END IF;
    EXECUTE replace(def,anchor,$text$f NOT IN ('summary','csv','booking','payment','whiteLabel')$text$);
  END IF;
END $update$;

-- Select the same design revision as the posted copy in the workspace.
DO $update$
DECLARE def text:=pg_get_functiondef('integration.mail_report(uuid,uuid,text,text,uuid,date,date)'::regprocedure);
  anchor text:=$text$ RETURN meta||jsonb_build_object('data',result);$text$;
  grp text:=$text$'bookingType','GROUP','groupName',r.draft->>'groupName',$text$;
BEGIN
  IF position(anchor IN def)=0 OR position(grp IN def)=0 THEN RAISE EXCEPTION 'Mail report revision mismatch'; END IF;
  def:=replace(def,grp,grp||$text$'displayQuote',r.draft->'displayQuote',$text$);
  EXECUTE replace(def,anchor,$branch$
 IF mode IN ('receipt','voucher','refund') THEN
   meta:=jsonb_set(meta,'{brand}',coalesce((SELECT p.profile FROM integration.company_print_profiles p
     JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,
       CASE WHEN mode='refund' THEN (SELECT f.journal_id FROM travel.ticket_refund_revisions f
         WHERE (f.tenant_id,f.company_id,f.refund_id,f.status)=(t,c,ref,'posted') ORDER BY f.revision DESC LIMIT 1)
       ELSE (SELECT w.journal_id FROM travel.current_tickets() w WHERE (w.tenant_id,w.company_id,w.id)=(t,c,ref)) END)
     WHERE (p.tenant_id,p.company_id)=(t,c)
     ORDER BY CASE WHEN p.created_at<=j.posted_at THEN p.version ELSE -p.version END DESC LIMIT 1),'null'::jsonb));
   IF mode='receipt' THEN
     result:=result||coalesce((SELECT jsonb_build_object('displayQuote',r.draft->'displayQuote','prices',
        (SELECT jsonb_agg(l->>'sell') FROM jsonb_array_elements(r.draft->'lines') l))
       FROM travel.current_tickets() w JOIN travel.current_ticket_revisions r
         ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
       WHERE (w.tenant_id,w.company_id,w.id)=(t,c,ref) AND r.draft#>>'{displayQuote,print}'='true'),'{}'::jsonb);
   END IF;
 END IF;
$branch$||anchor);
END $update$;
