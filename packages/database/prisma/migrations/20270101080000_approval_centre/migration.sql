-- Local approval centre. Applied only by the migration role. No change to posted documents.
ALTER TABLE config.payment_approval_versions ADD COLUMN enabled boolean NOT NULL DEFAULT false;
ALTER TABLE finance.payment_approval_decisions ADD COLUMN channel text NOT NULL DEFAULT 'inbox'
 CHECK(channel IN ('inbox','email'));
CREATE INDEX approval_history_by_company ON finance.payment_approval_requests(tenant_id,company_id,id DESC);
CREATE INDEX approval_history_by_request ON finance.payment_approval_decisions(tenant_id,company_id,request_id,occurred_at DESC);
CREATE INDEX approval_related ON finance.payment_approval_requests(tenant_id,company_id,kind,submitted_by,submitted_at DESC);

CREATE OR REPLACE FUNCTION finance.payment_approval_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT enabled FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id()) ORDER BY revision DESC LIMIT 1),false)
$$;

-- Keep the installation's configured assurance checks. An explicit owner command is required.
DO $migration$
DECLARE src text:=pg_get_functiondef('finance.approval_settings(text,text,jsonb)'::regprocedure);
BEGIN
 src:=replace(src,'IF input ? ''action'' THEN','IF input ? ''action'' AND input->>''action''<>''activation'' THEN');
 src:=replace(src,'ELSIF coalesce(platform.company_owner(t,c),actor)<>actor','ELSIF platform.company_owner(t,c) IS DISTINCT FROM actor');
 src:=replace(src,'IF jsonb_typeof(input->''rules'')',$p$
   IF jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   IF input->>'action'='activation' THEN
     IF version=0 OR cfg.enabled=(input->>'enabled')::boolean OR input ? 'rules' THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
     input:=input||jsonb_build_object('rules',cfg.rules);
   END IF;
   IF cfg.enabled AND NOT (input->>'enabled')::boolean AND EXISTS(
     SELECT 1 FROM finance.payment_approval_requests WHERE (tenant_id,company_id)=(t,c)
     AND state IN ('pending','awaiting_second','approved','posting_blocked'))
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;
   IF jsonb_typeof(input->'rules')$p$);
 src:=replace(src,'OR rule->>''fallbackId'' IS NULL','');
 src:=replace(src,'IF id IS NOT NULL AND finance.approval_candidate_subject','IF id IS NOT NULL AND (input->>''enabled'')::boolean AND finance.approval_candidate_subject');
 src:=replace(src,'FOREACH id IN ARRAY ARRAY[(rule->>''primaryId'')',$p$
     IF rule->'delegation' IS NOT NULL AND rule->'delegation'<>'null'::jsonb AND (input->>'enabled')::boolean THEN
       id:=(rule#>>'{delegation,reviewerId}')::uuid;
       IF id IS NULL OR id::text IN (rule->>'primaryId',rule->>'fallbackId',rule->>'secondId')
         OR finance.approval_candidate_subject(t,c,id,kind) IS NULL
         OR coalesce(rule#>>'{delegation,limit}','') !~ '^[0-9]{1,18}([.][0-9]{1,4})?$'
         OR (rule#>>'{delegation,limit}')::numeric<=0
         OR NOT coalesce((rule#>>'{delegation,until}')::timestamptz BETWEEN clock_timestamp() AND clock_timestamp()+interval '90 days',false)
       THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
     END IF;
     FOREACH id IN ARRAY ARRAY[(rule->>'primaryId')$p$);
 src:=replace(src,'revision,rules,saved_by)','revision,rules,saved_by,enabled)');
 src:=replace(src,'version+1,input->''rules'',actor)','version+1,input->''rules'',actor,(input->>''enabled'')::boolean)');
 src:=replace(src,'RETURN jsonb_build_object(''ownership''',$p$
 RETURN jsonb_build_object('enabled',coalesce(cfg.enabled,false),
 'openCount',(SELECT count(*) FROM finance.payment_approval_requests WHERE (tenant_id,company_id)=(t,c) AND state IN ('pending','awaiting_second','approved','posting_blocked')),
 'revisions',coalesce((SELECT jsonb_agg(jsonb_build_object('revision',v.revision,'at',v.saved_at,'enabled',v.enabled,
 'name',coalesce(business.exception_staff(t,c,v.saved_by,ARRAY[]::text[]),'Company owner')) ORDER BY v.revision DESC)
 FROM (SELECT * FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 12) v),'[]'::jsonb),
 'ownership'$p$);
 IF strpos(src,'saved_by,enabled')=0 OR strpos(src,'openCount')=0 OR strpos(src,'IS DISTINCT FROM actor')=0 OR strpos(src,'delegation,limit')=0 THEN RAISE EXCEPTION 'Approval settings version mismatch'; END IF;
 EXECUTE src;
 -- Saved owner limits are staged until routing is enabled. Existing mandates remain mandatory.
 src:=pg_get_functiondef('finance.gate_options(jsonb)'::regprocedure);
 EXECUTE replace(src,'IF h.policy IS NULL THEN','IF h.policy IS NULL OR NOT finance.payment_approval_active() THEN');
 src:=pg_get_functiondef('finance.record_company_authority(uuid,uuid,jsonb,accounting.posting_authorizations)'::regprocedure);
 EXECUTE replace(src,'IF h.policy IS NULL THEN','IF h.policy IS NULL OR NOT finance.payment_approval_active() THEN');
END $migration$;

-- Temporary delegation is a time/amount-limited alternative for the first reviewer.
-- Both the original snapshot and the current owner authorization have to agree.
CREATE FUNCTION finance.approval_delegate(q finance.payment_approval_requests, staff uuid)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(q.state='pending' AND staff<>q.submitted_by AND q.route#>>'{delegation,reviewerId}'=staff::text
   AND (q.route#>>'{delegation,until}')::timestamptz>statement_timestamp()
   AND (q.snapshot->>'amount')::numeric<=(q.route#>>'{delegation,limit}')::numeric
   AND staff IS DISTINCT FROM (q.route->>'secondId')::uuid
   AND finance.approval_candidate_subject(q.tenant_id,q.company_id,staff,q.kind) IS NOT NULL
   AND EXISTS (SELECT FROM (SELECT rules,saved_by,enabled FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(q.tenant_id,q.company_id)
     ORDER BY revision DESC LIMIT 1) v, jsonb_array_elements(v.rules) r
     WHERE v.enabled AND v.saved_by=platform.company_owner(q.tenant_id,q.company_id)
       AND r->>'kind'=q.kind AND r->'delegation'=q.route->'delegation'),false)
$$;
REVOKE ALL ON FUNCTION finance.approval_delegate(finance.payment_approval_requests,uuid) FROM PUBLIC,erp_app_runtime;


-- All indicators use the reviewed snapshot or facts available when submitted.
CREATE FUNCTION finance.centre_risks() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE flags text[]:='{}'; amt numeric:=(NEW.snapshot->>'amount')::numeric;
 cut numeric:=(NEW.route->>'secondFrom')::numeric; typical numeric; recent numeric; idem boolean; local_day date;
BEGIN
 SELECT (NEW.submitted_at AT TIME ZONE cp.timezone)::date INTO STRICT local_day FROM platform.companies cp WHERE (cp.tenant_id,cp.id)=(NEW.tenant_id,NEW.company_id);
 IF (NEW.snapshot->>'date')::date < local_day THEN flags:=array_append(flags,'Backdated transaction'); END IF;
 SELECT avg((q.snapshot->>'amount')::numeric) FILTER (WHERE q.state='posted'),
 sum((q.snapshot->>'amount')::numeric) FILTER (WHERE q.submitted_at>=NEW.submitted_at-interval '24 hours' AND (q.snapshot->>'amount')::numeric<cut),
 bool_or(q.submitted_at>=NEW.submitted_at-interval '24 hours' AND q.snapshot->'lines'=NEW.snapshot->'lines'
    AND (q.snapshot->>'amount')::numeric=amt)
 INTO typical,recent,idem FROM finance.payment_approval_requests q
 WHERE (q.tenant_id,q.company_id,q.kind,q.submitted_by)=(NEW.tenant_id,NEW.company_id,NEW.kind,NEW.submitted_by)
   AND q.source_id<>NEW.source_id AND q.state NOT IN ('rejected','withdrawn') AND q.submitted_at>=NEW.submitted_at-interval '90 days';
 IF idem THEN flags:=array_append(flags,'Possible duplicate · same ledger lines within 24 hours'); END IF;
 IF amt<cut AND amt+recent>=cut THEN flags:=array_append(flags,'Possible split · same preparer exceeded the review limit in 24 hours'); END IF;
 IF amt>=cut THEN flags:=array_append(flags,'Second approval threshold reached'); END IF;
 IF amt>3*typical THEN flags:=array_append(flags,'More than three times the preparer’s average'); END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(NEW.snapshot->'lines') l JOIN accounting.accounts a
   ON (a.tenant_id,a.company_id,a.code)=(NEW.tenant_id,NEW.company_id,l->>'accountCode')
   WHERE (a.name ILIKE '%bank%' OR a.account_subtype::text ILIKE '%bank%') AND a.updated_at>NEW.submitted_at-interval '7 days' AND a.version>1)
 THEN flags:=array_append(flags,'Bank ledger account updated in the past 7 days'); END IF;
 NEW.route:=NEW.route||jsonb_build_object('warnings',to_jsonb(flags));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION finance.centre_risks() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER approval_centre_risks BEFORE INSERT ON finance.payment_approval_requests FOR EACH ROW EXECUTE FUNCTION finance.centre_risks();

CREATE FUNCTION finance.approval_summary(q finance.payment_approval_requests, viewer uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('reference',q.snapshot->>'reference','mine',viewer=q.submitted_by,
 'policyVersion',q.policy_revision,'risks',coalesce(q.route->'warnings','[]'::jsonb),
 'escalated',q.state='pending' AND q.fallback_at<=statement_timestamp() AND q.route->>'fallbackId' IS NOT NULL,
 'delegated',finance.approval_delegate(q,viewer),
 'reviewer',business.exception_staff(q.tenant_id,q.company_id,CASE WHEN q.state='awaiting_second' THEN (q.route->>'secondId')::uuid
   WHEN q.state='pending' AND q.fallback_at<=statement_timestamp() THEN coalesce((q.route->>'fallbackId')::uuid,(q.route->>'primaryId')::uuid)
   ELSE (q.route->>'primaryId')::uuid END,ARRAY[]::text[]),
 'returned',coalesce(d.action='return',false),'decisionReason',d.reason,
 'decidedBy',CASE WHEN d.actor_id IS NOT NULL THEN business.exception_staff(q.tenant_id,q.company_id,d.actor_id,ARRAY[]::text[]) END,
 'decidedAt',d.occurred_at)
 FROM (SELECT 1) seed LEFT JOIN LATERAL (
  SELECT * FROM finance.payment_approval_decisions WHERE (tenant_id,company_id,request_id)=(q.tenant_id,q.company_id,q.id)
    ORDER BY occurred_at DESC,id DESC LIMIT 1) d ON true
$$;
REVOKE ALL ON FUNCTION finance.approval_summary(finance.payment_approval_requests,uuid) FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('finance.route_payment_approval(text,uuid)'::regprocedure);
 src:=replace(src,'IF NOT FOUND OR kind IS NULL','IF NOT FOUND OR NOT cfg.enabled OR kind IS NULL');
 src:=replace(src,'IF first_id=maker OR','IF first_id IS NULL OR first_id=maker OR');
 src:=replace(src,'IF backup_id<>first_id THEN',$p$
 IF finance.approval_delegate(task,(route#>>'{delegation,reviewerId}')::uuid) THEN
  PERFORM finance.approval_enqueue(task,(route#>>'{delegation,reviewerId}')::uuid,'delegate',clock_timestamp());
 END IF;
 IF backup_id<>first_id THEN$p$);
 IF strpos(src,'approval_delegate')=0 THEN RAISE EXCEPTION 'Approval routing drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.approval_task_scoped(finance.payment_approval_requests,uuid,uuid,uuid,text)'::regprocedure);
 src:=replace(src,'task.submitted_by=actor OR actor IN',$p$task.submitted_by=actor OR platform.company_owner(t,c)=actor
    OR finance.approval_delegate(task,actor)
    OR EXISTS(SELECT FROM finance.payment_approval_decisions d WHERE (d.tenant_id,d.company_id,d.request_id,d.actor_id)=(t,c,task.id,actor))
    OR actor IN$p$);
 IF strpos(src,'approval_delegate')=0 THEN RAISE EXCEPTION 'Approval access drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.approval_task_view(finance.payment_approval_requests,uuid)'::regprocedure);
 src:=replace(src,'WHEN ''pending'' THEN actor=', 'WHEN ''pending'' THEN finance.approval_delegate(task,actor) OR actor=');
 src:=replace(src,'actor<>task.submitted_by AND CASE task.state','actor<>task.submitted_by AND finance.approval_candidate_subject(task.tenant_id,task.company_id,actor,task.kind) IS NOT NULL AND CASE task.state');

 src:=replace(src,'actor=(task.route->>''fallbackId'')::uuid AND','coalesce(actor=(task.route->>''fallbackId'')::uuid,false) AND');
 src:=replace(src,'SELECT jsonb_build_object(''id'',task.id',$p$SELECT finance.approval_summary(task,actor)||jsonb_build_object('id',task.id$p$);
 IF strpos(src,'approval_summary')=0 OR strpos(src,'approval_delegate')=0 THEN RAISE EXCEPTION 'Approval view drift'; END IF;
 EXECUTE src;
END $migration$;

-- The same gate is used by deep links and inbox decisions. A return is a negative
-- decision on the immutable original, with an explicit action in the event trail.
DO $migration$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('finance.decide_payment_approval(text,text,text,uuid,jsonb)'::regprocedure);
 src:=replace(src,'decision text:=input->>''decision''','decision text:=CASE WHEN input->>''decision''=''return'' THEN ''reject'' ELSE input->>''decision'' END');
 src:=replace(src,'operation_id,action,reason,digest)','operation_id,action,reason,digest,channel)');
 src:=replace(src,'op,decision,reason,input_digest);','op,input->>''decision'',reason,input_digest,coalesce(input->>''channel'',''inbox''));');
 IF strpos(src,'digest,channel')=0 OR strpos(src,'input_digest,coalesce')=0 THEN RAISE EXCEPTION 'Decision gateway drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.payment_approval_email(text,text,jsonb)'::regprocedure);
 src:=replace(src,'AND e.stage IN (''primary'',''fallback''))','AND (e.stage IN (''primary'',''fallback'') OR (e.stage=''delegate'' AND finance.approval_delegate(q,e.recipient_id))))');
 IF strpos(src,'approval_delegate')=0 THEN RAISE EXCEPTION 'Mail gateway drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.payment_approval_inbox(text,uuid)'::regprocedure);
 src:=replace(src,'''action'',e.action,''reason'',e.reason','''action'',e.action,''reason'',e.reason,''channel'',e.channel');
 -- Never hide a pending task behind the history window.
 src:=replace(src,'ORDER BY priority,q.id DESC LIMIT 100',$p$
 AND (q.state IN ('pending','awaiting_second','approved','posting_blocked') OR q.id IN (
   SELECT h.id FROM finance.payment_approval_requests h WHERE (h.tenant_id,h.company_id)=(t,c)
   AND h.state IN ('posted','rejected','withdrawn') AND finance.approval_task_scoped(h,t,c,actor,subject)
   ORDER BY h.id DESC LIMIT 40))
 ORDER BY priority,q.id DESC$p$);
 src:=replace(src,'''active'',finance.payment_approval_active()', '''active'',finance.payment_approval_active(),''isOwner'',coalesce(platform.company_owner(t,c)=actor,false)');
 IF strpos(src,'LIMIT 40')=0 OR strpos(src,'e.channel')=0 THEN RAISE EXCEPTION 'Inbox drift'; END IF;
 EXECUTE src;
END $migration$;

CREATE FUNCTION finance.approval_archive(subject text, cursor_id uuid, keyword text, mine boolean DEFAULT false, status_filter text DEFAULT 'all')
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
 THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(summary ORDER BY id DESC) FROM (
  SELECT q.id,finance.approval_task_view(q,actor)||jsonb_build_object('serviceReference',i.number) AS summary
  FROM finance.payment_approval_requests q
  LEFT JOIN finance.service_events e ON (e.tenant_id,e.company_id,e.request_id)=(t,c,q.id)
  LEFT JOIN travel.service_invoices i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.invoice_id)
  WHERE (q.tenant_id,q.company_id)=(t,c) AND (cursor_id IS NULL OR q.id<cursor_id)
   AND ((mine AND q.submitted_by=actor) OR (NOT mine AND q.state IN ('posted','withdrawn','rejected')))
   AND (status_filter='all' OR CASE WHEN status_filter='overdue' THEN q.state IN ('pending','awaiting_second') AND q.fallback_at<=statement_timestamp()
     WHEN status_filter IN ('returned','rejected') THEN q.state='rejected' AND (status_filter='returned')=EXISTS(SELECT FROM finance.payment_approval_decisions de WHERE (de.tenant_id,de.company_id,de.request_id,de.action)=(t,c,q.id,'return'))
     ELSE q.state=status_filter END)
   AND finance.approval_task_scoped(q,t,c,actor,subject)
   AND (nullif(keyword,'') IS NULL OR strpos(lower(concat_ws(' ',q.snapshot->>'reference',i.number,q.kind,q.state,q.snapshot->>'amount',
     business.exception_staff(t,c,q.submitted_by,ARRAY[]::text[]),q.journal_id::text,
     (SELECT string_agg(concat_ws(' ',d.action,d.reason,business.exception_staff(t,c,d.actor_id,ARRAY[]::text[])),' ')
       FROM finance.payment_approval_decisions d WHERE (d.tenant_id,d.company_id,d.request_id)=(t,c,q.id)))),lower(keyword))>0)
   ORDER BY q.id DESC LIMIT 41) visible),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION finance.approval_archive(text,uuid,text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.approval_archive(text,uuid,text,boolean,text) TO erp_app_runtime;

-- Local test mailbox only. The worker supplies the verified shared account's owner.
-- No browser or ERP runtime grant. Use the original queue, leases and eligibility checks.
CREATE FUNCTION integration.local_approval_delivery(t uuid,c uuid,sender uuid,sub text,op text,payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF session_user<>'erp_mail_box' OR current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
    OR op NOT IN ('claim','finish') OR sender IS NULL OR platform.current_actor_id() IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_company_id',c::text,true),
  set_config('app.current_scope_level','company',true),set_config('app.current_actor_id',sender::text,true),
  set_config('app.journal_gateway','on',true);
 IF platform.company_owner(t,c) IS DISTINCT FROM sender THEN RETURN NULL; END IF;
 IF nullif(sub,'') IS NULL THEN RETURN NULL; END IF;
 result:=finance.payment_approval_email(sub,op,payload);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION integration.local_approval_delivery(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$ BEGIN
 IF current_database() IN ('erp_phase07_browser','seri_bd_development') AND EXISTS(SELECT FROM pg_roles WHERE rolname='erp_mail_box') THEN
   GRANT EXECUTE ON FUNCTION integration.local_approval_delivery(uuid,uuid,uuid,text,text,jsonb) TO erp_mail_box;
 END IF;
END $$;

-- Assignment conditions select an existing reviewer. They never grant access.
CREATE FUNCTION finance.approval_targets(t uuid,c uuid,actor uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result jsonb; prior text:=current_setting('app.internal_privileged_tenant_id',true);
BEGIN
 IF platform.company_owner(t,c) IS DISTINCT FROM actor THEN RETURN NULL; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT jsonb_build_object(
  'staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) ORDER BY s.name) FROM business.calendar_staff(t,c,actor) s),'[]'::jsonb),
  'role',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'name',r.name) ORDER BY r.name)
    FROM platform.roles r WHERE r.tenant_id=t AND r.status='active' AND EXISTS(SELECT FROM platform.role_assignments a
      WHERE (a.tenant_id,a.company_id,a.role_id)=(t,c,r.id) AND a.status='active' AND (a.expires_at IS NULL OR a.expires_at>statement_timestamp()))),'[]'::jsonb),
  'branch',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
    FROM platform.branches b WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active'),'[]'::jsonb)) INTO result;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION finance.approval_targets(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.reviewer_match(t uuid,c uuid,maker uuid,match_rule jsonb,branch_list jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result boolean; prior text:=current_setting('app.internal_privileged_tenant_id',true);
BEGIN
 IF match_rule IS NULL THEN RETURN false; END IF;
 IF match_rule->>'target'='staff' THEN RETURN match_rule->>'targetId'=maker::text; END IF;
 IF match_rule->>'target'='branch' THEN RETURN branch_list ? (match_rule->>'targetId'); END IF;
 IF match_rule->>'target' IS DISTINCT FROM 'role' THEN RETURN false; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT EXISTS(SELECT FROM platform.role_assignments a JOIN platform.roles r ON (r.tenant_id,r.id)=(a.tenant_id,a.role_id)
    WHERE (a.tenant_id,a.company_id,a.user_id)=(t,c,maker) AND a.role_id=(match_rule->>'targetId')::uuid
    AND a.status='active' AND r.status='active' AND (a.branch_id IS NULL OR branch_list ? a.branch_id::text)
    AND (a.expires_at IS NULL OR a.expires_at>statement_timestamp())) INTO result;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION finance.reviewer_match(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;

DO $patch$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('finance.approval_snapshot(text,uuid)'::regprocedure);
 src:=replace(src,'''date'',cmd->>''accountingDate''',$v$
  'branches',coalesce((SELECT jsonb_agg(DISTINCT b) FROM(
   SELECT coalesce(l->>'branch_id',l->>'branchId') b FROM jsonb_array_elements(resolved.effect->'lines') l
   UNION SELECT l->>'branchId' FROM jsonb_array_elements(cmd->'lines') l
   UNION SELECT cmd->>'branchId' UNION SELECT rev.draft->>'branchId'
   UNION SELECT tr.draft->>'branchId' FROM travel.ticket_revisions tr WHERE (tr.tenant_id,tr.company_id,tr.document_id,tr.revision)=(t,c,d.id,d.revision)
   ) x WHERE b IS NOT NULL),'[]'::jsonb),
  'date',cmd->>'accountingDate'$v$);
 IF strpos(src,'''branches''')=0 THEN RAISE EXCEPTION 'Snapshot drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.route_payment_approval(text,uuid)'::regprocedure);
 src:=replace(src,'backup_id:=(route->>''fallbackId'')::uuid;', $v$backup_id:=(route->>'fallbackId')::uuid;
 IF finance.reviewer_match(t,c,maker,route->'assignment',snap->'branches') THEN
   first_id:=(route#>>'{assignment,reviewerId}')::uuid;
 END IF;$v$);
 IF strpos(src,'reviewer_match')=0 THEN RAISE EXCEPTION 'Reviewer drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.approval_settings(text,text,jsonb)'::regprocedure);
 src:=replace(src,'IF rule->''delegation'' IS NOT NULL',$v$
  IF rule->>'assignment' IS NOT NULL THEN
    id:=(rule#>>'{assignment,reviewerId}')::uuid;
    IF id IS NULL OR id::text IN (rule->>'primaryId',rule->>'fallbackId',rule->>'secondId',rule#>>'{delegation,reviewerId}')
      OR finance.approval_candidate_subject(t,c,id,kind) IS NULL
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(finance.approval_targets(t,c,actor)->(rule#>>'{assignment,target}')) entry
                    WHERE entry->>'id'=rule#>>'{assignment,targetId}')
    THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
  IF rule->'delegation' IS NOT NULL$v$);
 src:=replace(src,'''openCount'',','''targets'',finance.approval_targets(t,c,actor),''openCount'',');
 IF strpos(src,'assignment,reviewerId')=0 THEN RAISE EXCEPTION 'Reviewer configuration drift'; END IF;
 EXECUTE src;
END $patch$;

-- Count all scoped decisions in the company day, independent of archive pagination.
CREATE FUNCTION finance.approval_day(t uuid,c uuid,actor uuid,subject text) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object(
   'approvedToday',count(*) FILTER(WHERE q.state IN ('posted','approved','posting_blocked') AND d.action='approve'),
   'rejectedToday',count(*) FILTER(WHERE q.state='rejected' AND d.action='reject'))
 FROM finance.payment_approval_requests q JOIN platform.companies cp ON (cp.tenant_id,cp.id)=(q.tenant_id,q.company_id)
 CROSS JOIN LATERAL (SELECT action,occurred_at FROM finance.payment_approval_decisions
  WHERE (tenant_id,company_id,request_id)=(t,c,q.id) AND action<>'retry' ORDER BY occurred_at DESC,id DESC LIMIT 1) d
 WHERE (q.tenant_id,q.company_id)=(t,c) AND (d.occurred_at AT TIME ZONE cp.timezone)::date=(statement_timestamp() AT TIME ZONE cp.timezone)::date
 AND finance.approval_task_scoped(q,t,c,actor,subject)
$$;
REVOKE ALL ON FUNCTION finance.approval_day(uuid,uuid,uuid,text) FROM PUBLIC,erp_app_runtime;
DO $patch$
DECLARE src text:=pg_get_functiondef('finance.payment_approval_inbox(text,uuid)'::regprocedure);
BEGIN
 EXECUTE replace(src,'RETURN jsonb_build_object(''active'',','RETURN finance.approval_day(t,c,actor,subject)||jsonb_build_object(''active'',');
END $patch$;


-- Restart the escalation clock at the second stage. A first decision can never
-- count as a second approval, even if the initial actor was a fallback.
CREATE FUNCTION finance.centre_second_stage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE backup uuid:=(NEW.route->>'fallbackId')::uuid;
BEGIN
 NEW.fallback_at:=clock_timestamp()+make_interval(hours=>(NEW.route->>'escalateAfterHours')::int);
 IF backup IS NOT NULL AND backup<>NEW.submitted_by AND backup<>platform.current_actor_id() AND backup<>(NEW.route->>'secondId')::uuid
    AND finance.approval_candidate_subject(NEW.tenant_id,NEW.company_id,backup,NEW.kind) IS NOT NULL THEN
   NEW.route:=NEW.route||jsonb_build_object('secondBackup',backup);
   PERFORM finance.approval_enqueue(NEW,backup,'second_backup',NEW.fallback_at);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION finance.centre_second_stage() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER approval_centre_second BEFORE UPDATE OF state ON finance.payment_approval_requests
 FOR EACH ROW WHEN(OLD.state='pending' AND NEW.state='awaiting_second') EXECUTE FUNCTION finance.centre_second_stage();

DO $patch$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('finance.approval_task_view(finance.payment_approval_requests,uuid)'::regprocedure);
 src:=replace(src,'WHEN ''awaiting_second'' THEN actor=(task.route->>''secondId'')::uuid',
 $v$WHEN 'awaiting_second' THEN (actor=(task.route->>'secondId')::uuid
    OR (coalesce(actor=(task.route->>'secondBackup')::uuid,false) AND task.fallback_at<=statement_timestamp()))
    AND NOT EXISTS(SELECT FROM finance.payment_approval_decisions d
      WHERE (d.tenant_id,d.company_id,d.request_id,d.actor_id,d.action)=(task.tenant_id,task.company_id,task.id,actor,'approve'))$v$);
 IF strpos(src,'secondBackup')=0 THEN RAISE EXCEPTION 'Second reviewer mismatch'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.payment_approval_email(text,text,jsonb)'::regprocedure);
 EXECUTE replace(src,'q.state=''awaiting_second'' AND e.stage=''second''','q.state=''awaiting_second'' AND e.stage IN (''second'',''second_backup'')');
 src:=pg_get_functiondef('finance.approval_summary(finance.payment_approval_requests,uuid)'::regprocedure);
 src:=replace(src,'''escalated'',q.state=''pending'' AND q.fallback_at<=statement_timestamp() AND q.route->>''fallbackId'' IS NOT NULL',
 $v$'escalated',q.fallback_at<=statement_timestamp() AND ((q.state='pending' AND q.route->>'fallbackId' IS NOT NULL AND q.route->>'fallbackId'<>q.route->>'primaryId' AND q.route->>'fallbackId'<>q.submitted_by::text)
 OR (q.state='awaiting_second' AND q.route->>'secondBackup' IS NOT NULL))$v$);
 EXECUTE replace(src,'CASE WHEN q.state=''awaiting_second'' THEN (q.route->>''secondId'')::uuid',
 $v$CASE WHEN q.state='awaiting_second' AND q.fallback_at<=statement_timestamp() AND q.route->>'secondBackup' IS NOT NULL THEN (q.route->>'secondBackup')::uuid
 WHEN q.state='awaiting_second' THEN (q.route->>'secondId')::uuid$v$);
END $patch$;

-- A document that exceeds the remaining payable is still subject to the normal
-- allocation guard. Capture evidence without re-reading balances on later views.
CREATE FUNCTION finance.centre_supplier_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE supplier uuid; balance numeric; supplier_name text;
BEGIN
 SELECT d.supplier_id,p.name INTO supplier,supplier_name FROM travel.ticket_documents d
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.supplier_id)
 WHERE (d.tenant_id,d.company_id,d.id)=(NEW.tenant_id,NEW.company_id,NEW.source_id);
 IF supplier IS NOT NULL THEN
  SELECT coalesce(sum(remaining),0) INTO balance FROM travel.ticket_open_balances(NEW.tenant_id,NEW.company_id,(NEW.snapshot->>'date')::date)
    WHERE kind='payable' AND party_id=supplier;
  IF balance<(NEW.snapshot->>'amount')::numeric THEN
    NEW.route:=jsonb_set(NEW.route,'{warnings}',coalesce(NEW.route->'warnings','[]'::jsonb)||jsonb_build_array('Above recorded supplier balance on the accounting date'));
  END IF;
  NEW.snapshot:=jsonb_set(NEW.snapshot,'{reference}',to_jsonb(concat_ws(' · ',supplier_name,NEW.snapshot->>'reference')));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION finance.centre_supplier_check() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER approval_centre_supplier BEFORE INSERT ON finance.payment_approval_requests
 FOR EACH ROW WHEN(NEW.kind='supplier_payment') EXECUTE FUNCTION finance.centre_supplier_check();
