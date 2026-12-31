BEGIN;
-- A subscription row serializes workspace changes. Nothing in this gateway writes to a company ledger.
CREATE TABLE platform.client_workspace_events (
 tenant_id uuid NOT NULL REFERENCES platform.subscriptions(tenant_id) ON DELETE RESTRICT,
 company_id uuid NOT NULL,
 operator_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
 side text NOT NULL CHECK(side IN ('operator','owner')), action text NOT NULL, detail text NOT NULL,
 snapshot jsonb NOT NULL, PRIMARY KEY(tenant_id,revision), UNIQUE(tenant_id,request_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE platform.client_workspace_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.client_workspace_events FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_history ON platform.client_workspace_events FOR SELECT TO erp_migrator
 USING(operator_id=platform.internal_privileged_tenant_id());
CREATE POLICY workspace_append ON platform.client_workspace_events FOR INSERT TO erp_migrator
 WITH CHECK(operator_id=platform.internal_privileged_tenant_id());
REVOKE ALL ON platform.client_workspace_events FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION platform.client_workspace(subject text, assurance text, req jsonb, outcome text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,platform
AS $$
DECLARE old_i text:=current_setting('app.internal_privileged_tenant_id',true); response jsonb;
 t uuid:=platform.current_tenant_id(); actor uuid:=platform.current_actor_id(); target uuid:=(req->>'id')::uuid;
 rid uuid:=(req->>'requestId')::uuid; op uuid; sid text; auth jsonb; s platform.subscriptions;
 cmd jsonb:=req->'change'; a text:=cmd->>'type'; k text:=cmd->>'kind'; f text:=cmd->>'feature';
 rev int:=0; prev jsonb; stamp timestamptz; enabled boolean; labels text:=''; usage_data jsonb;
 live jsonb; box jsonb; support jsonb; stats jsonb; history jsonb; extra jsonb:='{}'; info jsonb;
 initial jsonb:='{"summary":false,"csv":false,"booking":false,"payment":false,"referenceLabel":"Reference"}';
 telemetry jsonb:='{"uses":0,"checks":0,"errors":0,"last":"untested"}';
BEGIN
 IF t IS NULL OR actor IS NULL OR assurance IS DISTINCT FROM 'aal2' OR subject IS NULL OR target IS NULL
    OR rid IS NULL OR a IS NULL THEN RAISE insufficient_privilege; END IF;
 IF platform.current_scope_level()='tenant' THEN
   sid:='operator'; op:=t;
   auth:=platform.resolve_user_memberships('supabase',subject);
   IF (auth->'user'->>'id')::uuid IS DISTINCT FROM actor OR
     (auth->'user' @> '{"isPlatformAdmin":true,"status":"active","identityStatus":"active"}') IS NOT TRUE OR
     NOT EXISTS(SELECT 1 FROM jsonb_array_elements(auth->'roleAssignments') r WHERE r->>'tenantId'=op::text AND r->>'roleCode'='platform_super_admin'
        AND r->>'scopeLevel'='platform' AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.manage') OR
     NOT EXISTS(SELECT 1 FROM jsonb_array_elements(auth->'tenantMemberships') r WHERE r->>'tenantId'=op::text AND r->>'membershipStatus'='active' AND r->>'tenantStatus'='active')
     OR a NOT IN ('read','save','discard','simulate','submit','publish','suspend','request','inspect','revoke','test')
     THEN RAISE insufficient_privilege; END IF;
 ELSIF platform.current_scope_level()='company' AND t=target AND platform.current_company_id() IS NOT NULL THEN
   sid:='owner';
   IF a NOT IN ('read','review','consent','revoke','lookup','export')
      OR (platform.subscriber_portal(subject)->>'owner') IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
   PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
   SELECT operator_id INTO STRICT op FROM platform.subscriptions WHERE tenant_id=t AND company_id=platform.current_company_id() AND owner_subject::text=subject;
 ELSE RAISE insufficient_privilege; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
 SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=target AND operator_id=op FOR UPDATE;
 IF NOT FOUND OR (sid='owner' AND (s.owner_subject::text IS DISTINCT FROM subject OR s.company_id IS DISTINCT FROM platform.current_company_id())) THEN RAISE insufficient_privilege; END IF;
 stamp:=clock_timestamp();
 enabled:=NOT s.suspended AND (stamp AT TIME ZONE 'Asia/Kuala_Lumpur')::date BETWEEN s.starts AND s.ends;
 IF NOT enabled AND a NOT IN ('read','discard','revoke','suspend') THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"Subscription is inactive."}'; END IF;
 SELECT revision,snapshot INTO rev,prev FROM platform.client_workspace_events WHERE tenant_id=target AND company_id=s.company_id ORDER BY revision DESC LIMIT 1;
 rev:=coalesce(rev,0);
 live:=coalesce(prev->'live',initial); box:=prev->'sandbox'; support:=prev->'support';
 stats:=coalesce(prev->'stats',jsonb_build_object('booking',telemetry,'payment',telemetry));
 IF (box->>'until')::timestamptz<=stamp THEN box:=NULL; END IF;
 IF support->>'status' IN ('pending','active') AND (support->>'until')::timestamptz<=stamp THEN
   support:=support||'{"status":"expired"}'::jsonb;
 END IF;
 IF a<>'read' THEN
   IF (req->>'version')::int IS DISTINCT FROM rev OR EXISTS(SELECT FROM platform.client_workspace_events WHERE tenant_id=target AND request_id=rid)
    THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"Workspace changed. Refresh before continuing."}'; END IF;
   CASE a
   WHEN 'save' THEN
     IF (cmd->'settings'->>'referenceLabel') IS NULL OR length(cmd->'settings'->>'referenceLabel') NOT BETWEEN 2 AND 32
       OR NOT (cmd->'settings' ?& ARRAY['booking','payment','summary','csv'])
       OR (cmd->'settings' @> '{"csv":true,"summary":false}') THEN RAISE insufficient_privilege; END IF;
     box:=jsonb_build_object('id',rid,'settings',cmd->'settings','state','draft','tested','[]'::jsonb,'created',stamp,'until',stamp+interval '7 days');
     labels:='Isolated settings snapshot · 7 days';
   WHEN 'discard' THEN
     IF box IS NULL THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"No current sandbox."}'; END IF;
     box:=NULL;
   WHEN 'simulate' THEN
     IF k IS NULL OR k NOT IN ('booking','payment') OR (box->'settings'->>k) IS DISTINCT FROM 'true' OR box->>'state'<>'draft'
       THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"Save an enabled connector in the sandbox first."}'; END IF;
     IF NOT (box->'tested' ? k) THEN box:=jsonb_set(box,'{tested}',(box->'tested')||jsonb_build_array(k)); END IF;
     labels:=k||' · synthetic data';
   WHEN 'submit' THEN
     IF (box->>'state') IS DISTINCT FROM 'draft' OR EXISTS (SELECT FROM unnest(ARRAY['booking','payment']) x WHERE box->'settings'->>x='true' AND NOT (box->'tested' ? x))
       THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"Run each enabled sandbox example before requesting review."}'; END IF;
     box:=box||'{"state":"review"}'::jsonb;
   WHEN 'review' THEN
     IF (box->>'state') IS DISTINCT FROM 'review' OR box->>'id' IS DISTINCT FROM cmd->>'id' OR cmd->>'accept' IS NULL THEN RAISE insufficient_privilege; END IF;
     labels:=CASE WHEN cmd->>'accept'='true' THEN 'approved' ELSE 'declined' END;
     box:=box||jsonb_build_object('state',labels);
   WHEN 'publish' THEN
     IF (box->>'state') IS DISTINCT FROM 'approved' THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"The subscriber owner must approve this version."}'; END IF;
     live:=box->'settings'; box:=NULL;
     labels:='Owner-approved settings';
   WHEN 'suspend' THEN
     IF f IS NULL OR f NOT IN ('summary','csv','booking','payment') OR live->>f IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
     live:=jsonb_set(live,ARRAY[f],'false');
     IF f='summary' THEN live:=live||'{"csv":false}'::jsonb; END IF;
     box:=NULL; labels:=f||' disabled · pending releases cancelled';
   WHEN 'request' THEN
     IF support->>'status' IN ('pending','active') OR coalesce(cmd->>'minutes','') NOT IN ('15','30','60') OR
        coalesce(cmd->>'scope','') NOT IN ('configuration','connections') OR length(coalesce(cmd->>'reason','')) NOT BETWEEN 8 AND 160
       THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN '{"error":"Close the current request or check its scope and reason."}'; END IF;
     support:=jsonb_build_object('id',rid,'scope',cmd->>'scope','operator',actor,'minutes',cmd->'minutes','status','pending',
        'reason',cmd->>'reason','until',stamp+interval '24 hours');
     labels:=(cmd->>'scope')||' · '||(cmd->>'minutes')||' min · '||(cmd->>'reason');
   WHEN 'consent' THEN
     IF support->>'status' IS DISTINCT FROM 'pending' OR support->>'id' IS DISTINCT FROM cmd->>'id' OR
       support->>'operator'=actor::text OR cmd->>'accept' IS NULL THEN RAISE insufficient_privilege; END IF;
     labels:=CASE WHEN cmd->>'accept'='true' THEN 'active' ELSE 'declined' END;
     support:=support||jsonb_build_object('status',labels,'until',stamp+make_interval(mins=>(support->>'minutes')::int));
   WHEN 'revoke' THEN
     IF coalesce(support->>'status','') NOT IN ('pending','active') OR support->>'id' IS DISTINCT FROM cmd->>'id' THEN RAISE insufficient_privilege; END IF;
     support:=support||'{"status":"revoked"}'::jsonb;
   WHEN 'inspect' THEN
     IF support->>'status' IS DISTINCT FROM 'active' OR support->>'id' IS DISTINCT FROM cmd->>'id' OR support->>'operator' IS DISTINCT FROM actor::text THEN RAISE insufficient_privilege; END IF;
     labels:=support->>'scope';
     usage_data:=platform.subscriber_capacity(target,s.company_id,false);
     info:=CASE WHEN labels='configuration' THEN jsonb_build_array(
         jsonb_build_object('label','Active members','value',usage_data->>'staff'),
         jsonb_build_object('label','Active branches','value',usage_data->>'branches'),
         jsonb_build_object('label','Staff access','value',CASE WHEN s.profile->'accessControl'->>'staffPaused'='true' THEN 'Paused' ELSE 'Open' END))
        ELSE jsonb_build_array(jsonb_build_object('label','BSP evidence files','value',usage_data->>'files'),
         jsonb_build_object('label','Reserved bytes','value',usage_data->>'reservedBytes'),
         jsonb_build_object('label','Uploads','value',CASE WHEN s.profile->'accessControl'->>'uploadsPaused'='true' THEN 'Paused' ELSE 'Open' END)) END;
     extra:=jsonb_build_object('diagnostics',jsonb_build_object('scope',labels,'until',support->>'until','items',info));
   WHEN 'test','lookup' THEN
     IF k IS NULL OR k NOT IN ('booking','payment') OR outcome IS NULL OR outcome NOT IN ('passed','failed')
       OR (a='lookup' AND live->>k IS DISTINCT FROM 'true') OR
          (a='test' AND live->>k IS DISTINCT FROM 'true' AND box->'settings'->>k IS DISTINCT FROM 'true')
     THEN RAISE insufficient_privilege; END IF;
     f:=CASE WHEN a='test' THEN 'checks' ELSE 'uses' END;
     stats:=jsonb_set(stats,ARRAY[k,f],to_jsonb((stats->k->>f)::int+1));
     IF outcome='failed' THEN stats:=jsonb_set(stats,ARRAY[k,'errors'],to_jsonb((stats->k->>'errors')::int+1)); END IF;
     stats:=jsonb_set(stats,ARRAY[k,'last'],to_jsonb(outcome)); labels:=k||' · '||outcome;
   WHEN 'export' THEN
     IF live->>'csv' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
   ELSE RAISE insufficient_privilege;
   END CASE;
   rev:=rev+1;
   INSERT INTO platform.client_workspace_events VALUES(target,s.company_id,op,rid,rev,actor,stamp,sid,a,labels,
     jsonb_strip_nulls(jsonb_build_object('live',live,'sandbox',box,'support',support,'stats',stats)));
 END IF;
 SELECT coalesce(jsonb_agg(h ORDER BY n DESC),'[]'::jsonb) INTO history FROM (
   SELECT revision n,jsonb_build_object('time',recorded,'actor',actor_id,'side',side,'action',action,'detail',detail) h
   FROM platform.client_workspace_events WHERE tenant_id=target AND company_id=s.company_id ORDER BY revision DESC LIMIT 50
 ) events;
 response:=jsonb_build_object('id',target,'version',rev,'plan',s.plan,'currency','MYR','seats',s.seats,'branches',s.branches,'active',enabled,
  'live',live,'sandbox',CASE WHEN sid='owner' AND box->>'state'='draft' THEN NULL ELSE box END,'support',support,'history',history,
  'connectors',(SELECT jsonb_agg(stats->x||jsonb_build_object('kind',x,'configured',false) ORDER BY x) FROM unnest(ARRAY['booking','payment']) x))||extra;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN response;
END $$;
REVOKE ALL ON FUNCTION platform.client_workspace(text,text,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.client_workspace(text,text,jsonb,text) TO erp_app_runtime;
COMMIT;
