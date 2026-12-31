-- Preserve the existing company and source guards, version locks, MFA and verification rules.
ALTER TABLE business.exception_policy_settings ADD COLUMN action_rules jsonb
  CHECK (action_rules IS NULL OR jsonb_typeof(action_rules)='object');

CREATE FUNCTION business.action_rules(t uuid,c uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT action_rules FROM business.exception_policy_settings
  WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1),
  '{"routes":[],"escalateAfter":null,"dailyEmail":false,"hour":9}'::jsonb)
$$;

CREATE FUNCTION business.action_staff(t uuid,c uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE saved text:=current_setting('app.internal_privileged_tenant_id',true); members uuid[];
BEGIN
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT array_agg(m.user_id) INTO members FROM platform.company_memberships m
 WHERE (m.tenant_id,m.company_id)=(t,c) AND m.status='active';
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(saved,''),true);
 RETURN (WITH staff AS MATERIALIZED (SELECT id,business.exception_staff(t,c,id,
   ARRAY['operations.exceptions.read','operations.exceptions.work']) AS name FROM unnest(members) id)
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') FROM staff WHERE name IS NOT NULL);
END $$;

CREATE OR REPLACE FUNCTION business.exception_policy(subject text,command jsonb,assurance text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 grants text[]:=business.exception_authorize(subject,CASE WHEN command IS NULL THEN 'operations.exceptions.read' ELSE 'operations.exceptions.configure' END);
 previous jsonb; rules jsonb; staff jsonb; member jsonb; owner boolean:=platform.company_owner(t,c) IS NOT DISTINCT FROM actor;
BEGIN
 IF NOT ('operations.exceptions.configure'=ANY(grants)) THEN RETURN business.exception_policy_value(t,c); END IF;
 IF command IS NOT NULL THEN
  IF assurance IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'EXCEPTION_MFA_REQUIRED' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('exception-policy:'||t::text||':'||c::text,0));
 END IF;
 previous:=business.action_rules(t,c);
 staff:=CASE WHEN 'operations.exceptions.assign'=ANY(grants) THEN business.action_staff(t,c) ELSE '[]'::jsonb END;
 IF command IS NOT NULL THEN
  IF (command->>'expectedVersion')::int IS DISTINCT FROM (business.exception_policy_value(t,c)->>'version')::int THEN
    RAISE EXCEPTION 'EXCEPTION_VERSION_CHANGED' USING ERRCODE='P0001'; END IF;
  rules:=coalesce(command->'actionRules',previous);
  IF (NOT owner AND (rules->'dailyEmail' IS DISTINCT FROM previous->'dailyEmail' OR rules->'hour' IS DISTINCT FROM previous->'hour'))
    OR (rules->'routes' IS DISTINCT FROM previous->'routes' AND NOT 'operations.exceptions.assign'=ANY(grants))
    THEN RAISE EXCEPTION 'EXCEPTION_ACCESS_DENIED'; END IF;
  IF jsonb_array_length(rules->'routes')>8 OR (rules->>'hour')::int NOT BETWEEN 0 AND 23 OR (rules->>'escalateAfter')::int NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'EXCEPTION_INVALID_TRANSITION'; END IF;
  IF rules->'routes' IS DISTINCT FROM previous->'routes' THEN
    FOR member IN SELECT value FROM jsonb_array_elements(rules->'routes') LOOP
      IF member->>'staff' IS NOT NULL AND NOT EXISTS(SELECT FROM jsonb_array_elements(staff) s WHERE s->>'id'=member->>'staff') THEN
        RAISE EXCEPTION 'EXCEPTION_ASSIGNEE_INELIGIBLE'; END IF;
    END LOOP;
  END IF;
  INSERT INTO business.exception_policy_settings
    (tenant_id,company_id,version,follow_up_days,upcoming_days,long_running_days,reminders_enabled,modified_by,action_rules)
  VALUES(t,c,(command->>'expectedVersion')::int+1,(command->>'followUpDays')::int,(command->>'upcomingDays')::int,
     (command->>'longRunningDays')::int,(command->>'remindersEnabled')::boolean,actor,rules);
 END IF;
 RETURN business.exception_policy_value(t,c)||jsonb_build_object('actionRules',coalesce(rules,previous),'owner',owner,'staff',staff);
END $$;

-- Only route unclaimed active items. Revalidate the assignee against the actual source at scan time.
CREATE FUNCTION business.action_route(subject text,grants text[],t uuid,c uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item business.exception_cases; changed business.exception_cases; person uuid; display text; r jsonb;
BEGIN
 IF NOT 'operations.exceptions.assign'=ANY(grants) THEN RETURN; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(business.action_rules(t,c)->'routes') WHERE value->>'staff' IS NOT NULL LOOP
   person:=(r->>'staff')::uuid;
   FOR item IN SELECT x.* FROM business.exception_cases x WHERE (x.tenant_id,x.company_id)=(t,c)
    AND x.status='open' AND x.source_condition='active' AND x.assignee_id IS NULL
    AND x.category=r->>'category' AND (x.snoozed_until IS NULL OR x.snoozed_until<=statement_timestamp())
    AND business.exception_visible(x,subject,grants)
    AND business.exception_staff_name(x,person) IS NOT NULL
    ORDER BY x.priority,x.detected_at,x.id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP
     display:=business.exception_staff_name(item,person);
     IF display IS NULL THEN CONTINUE; END IF;
     UPDATE business.exception_cases SET assignee_id=person,assignee_name=display,status='assigned',
       version=version+1,modified_by=platform.current_actor_id()
       WHERE (tenant_id,company_id,id,version)=(t,c,item.id,item.version) RETURNING * INTO changed;
     IF FOUND THEN PERFORM business.exception_record_activity(item,changed,'auto_assign','Assigned by Action Centre rule',subject); END IF;
   END LOOP;
 END LOOP;
END $$;
DO $upgrade$
DECLARE def text:=pg_get_functiondef('business.exception_scan(text)'::regprocedure);
 anchor text:='INSERT INTO business.exception_reminders(';
BEGIN
 IF position(anchor IN def)=0 THEN RAISE EXCEPTION 'Exception scan revision mismatch'; END IF;
 EXECUTE replace(def,anchor,'PERFORM business.action_route(subject,grants,t,c);'||chr(10)||'  '||anchor);
END $upgrade$;

-- Priorities can only be raised. Detection evidence and closed history remain untouched.
CREATE FUNCTION business.action_priority(x business.exception_cases,rules jsonb) RETURNS smallint LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN x.resolved_at IS NOT NULL THEN x.priority
   WHEN x.deadline+make_interval(days=>(rules->>'escalateAfter')::int)<=statement_timestamp()
    AND coalesce(x.snoozed_until,statement_timestamp())<=statement_timestamp() THEN 1
   ELSE least(x.priority,(SELECT CASE r->>'priority' WHEN 'critical' THEN 1 WHEN 'high' THEN 2 END
    FROM jsonb_array_elements(rules->'routes') r WHERE r->>'category'=x.category LIMIT 1)) END::smallint
$$;
CREATE FUNCTION business.action_cluster(x business.exception_cases) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT md5(jsonb_build_array(x.rule,x.category,x.title,x.source_type,x.source_condition,x.currency,x.status,
 x.disposition,x.priority,x.recommended_action,x.branch_id,x.snoozed_until>statement_timestamp())::text)
$$;
REVOKE ALL ON FUNCTION business.action_rules(uuid,uuid), business.action_staff(uuid,uuid),
 business.action_route(text,text[],uuid,uuid),business.action_priority(business.exception_cases,jsonb),
 business.action_cluster(business.exception_cases) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION business.exception_display_row(item business.exception_cases,subject text,grants text[])
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  reassignment boolean:=item.assignee_id IS NOT NULL AND item.resolved_at IS NULL
    AND business.exception_staff_name(item,item.assignee_id) IS NULL;
BEGIN
  item.priority:=business.action_priority(item,business.action_rules(item.tenant_id,item.company_id));
  RETURN jsonb_build_object('rule',item.rule,'recurrence',item.recurrence)||business.exception_row(item)||business.exception_source_metadata(item,subject,grants)
    ||jsonb_build_object('reassignmentRequired',reassignment,
      'assigneeName',CASE WHEN NOT reassignment THEN item.assignee_name END);
END
$$;
CREATE OR REPLACE FUNCTION business.exception_filtered(subject text,grants text[],criteria jsonb)
RETURNS SETOF business.exception_cases LANGUAGE sql SET search_path=pg_catalog
AS $$
  WITH settings AS MATERIALIZED (SELECT business.action_rules(platform.current_tenant_id(),platform.current_company_id()) AS rules)
  SELECT c.* FROM business.exception_cases orig CROSS JOIN settings
    CROSS JOIN LATERAL jsonb_populate_record(orig,jsonb_build_object('priority',business.action_priority(orig,settings.rules))) c
  WHERE (orig.tenant_id,orig.company_id)=(platform.current_tenant_id(),platform.current_company_id())
    AND CASE coalesce(criteria->>'view','all')
      WHEN 'my' THEN c.assignee_id=platform.current_actor_id() AND c.resolved_at IS NULL
      WHEN 'unassigned' THEN c.resolved_at IS NULL AND (
        c.assignee_id IS NULL OR business.exception_staff_name(c,c.assignee_id) IS NULL)
      WHEN 'verification' THEN c.status='awaiting_verification'
      WHEN 'snoozed' THEN c.snoozed_until>statement_timestamp() AND c.resolved_at IS NULL
      WHEN 'resolved' THEN c.resolved_at IS NOT NULL
      ELSE true
    END
    AND (criteria->>'category' IS NULL OR criteria->>'category'=c.category OR (criteria->>'category'='refunds' AND c.rule LIKE 'refund-%'))
    AND (criteria->>'rule' IS NULL OR c.rule=criteria->>'rule')
    AND (criteria->>'cluster' IS NULL OR business.action_cluster(c)=criteria->>'cluster')
    AND (coalesce(criteria->>'repeating','false')<>'true' OR c.recurrence>1)
    AND (coalesce(criteria->>'waiting','false')<>'true' OR (c.resolved_at IS NULL AND c.status<>'awaiting_verification'
      AND (c.snoozed_until IS NULL OR c.snoozed_until<=statement_timestamp())))
    AND (criteria->>'severity' IS NULL OR criteria->>'severity'=(ARRAY['critical','high','medium','low'])[c.priority])
    AND (coalesce(criteria->>'openOnly','false')<>'true' OR c.resolved_at IS NULL)
    AND (criteria->>'disposition' IS NULL OR c.disposition=criteria->>'disposition')
    AND (coalesce(criteria->>'resolvedToday','false')<>'true' OR c.disposition='verified')
    AND (coalesce(criteria->>'closedToday','false')<>'true'
      AND coalesce(criteria->>'resolvedToday','false')<>'true' OR (
      (c.resolved_at AT TIME ZONE (SELECT business.exception_zone(platform.current_tenant_id(),platform.current_company_id())))::date =
        (SELECT business.exception_day(platform.current_tenant_id(),platform.current_company_id()))))
    AND (coalesce(criteria->>'overdue','false')<>'true' OR (
      c.resolved_at IS NULL AND c.deadline<statement_timestamp() AND
      (c.snoozed_until IS NULL OR c.snoozed_until<=statement_timestamp())))
    AND CASE WHEN business.exception_visible(c,subject,grants) THEN
      criteria->>'search' IS NULL OR
      strpos(lower(concat_ws(' ',c.title,c.reference,c.department,c.source_id,c.status,
        CASE c.disposition WHEN 'verified' THEN 'verified closure'
          WHEN 'accepted_risk' THEN 'accepted risk' WHEN 'cancelled' THEN 'cancelled case' END,
        CASE c.source_condition WHEN 'active' THEN 'active source requiring follow-up'
          WHEN 'unavailable' THEN 'source unavailable' WHEN 'cleared' THEN 'source cleared' END)),
        lower(criteria->>'search'))>0 OR
      strpos(lower(business.exception_source_metadata(c,subject,grants)->>'sourceReference'),
        lower(criteria->>'search'))>0
      ELSE false END
  ORDER BY
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='desc' THEN c.priority END ASC,
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='asc' THEN c.priority END DESC,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='asc' THEN c.deadline END ASC NULLS LAST,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='desc' THEN c.deadline END DESC NULLS LAST,
    CASE WHEN criteria->>'sort'='detected' AND criteria->>'direction'='asc' THEN c.detected_at END ASC,
    c.detected_at DESC,c.id
$$;
CREATE OR REPLACE FUNCTION business.exception_page(subject text,criteria jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[] := business.exception_authorize(subject,'operations.exceptions.read');
  page_index integer := greatest(1,least(1000000,coalesce((criteria->>'page')::int,1)));
  page_size integer := greatest(1,least(100,coalesce((criteria->>'pageSize')::int,25)));
BEGIN
  IF criteria->>'grouped'='true' THEN
    RETURN (
      WITH matches AS MATERIALIZED (
        SELECT x AS item, business.action_cluster(x) AS cluster,row_number() OVER () AS pos
        FROM business.exception_filtered(subject,grants,criteria) x
      ), groupset AS (
        SELECT cluster,min(pos) AS first_row,count(*) AS n,
        count(DISTINCT coalesce((item).assignee_id::text,''))>1 AS shared,
        CASE WHEN count((item).amount)=count(*) AND count(DISTINCT (item).source_id)=count(*)
        AND bool_and((item).source_condition='active') THEN sum((item).amount::numeric)::text END AS total
        FROM matches GROUP BY cluster
      ), windowed AS (
        SELECT * FROM groupset ORDER BY first_row LIMIT page_size OFFSET ((page_index-1)*page_size)
      )
      SELECT jsonb_build_object('total',(SELECT count(*) FROM groupset),'caseTotal',(SELECT count(*) FROM matches),
       'page',page_index,'pageSize',page_size,'items',coalesce((SELECT jsonb_agg(
         business.exception_display_row(m.item,subject,grants)||jsonb_build_object('groupId',w.cluster,'groupCount',w.n,
         'groupAmount',w.total,'groupShared',w.shared) ORDER BY m.pos)
         FROM windowed w JOIN matches m ON m.pos=w.first_row),'[]'::jsonb))
    );
  END IF;
  RETURN (
    WITH matches AS MATERIALIZED (
      SELECT x AS exception_case,row_number() OVER () AS sort_position
      FROM business.exception_filtered(subject,grants,criteria) x
    ), windowed AS (
      SELECT exception_case,sort_position FROM matches ORDER BY sort_position
      LIMIT page_size OFFSET ((page_index-1)*page_size)
    )
    SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(
      business.exception_display_row(w.exception_case,subject,grants) ORDER BY w.sort_position) FROM windowed w),'[]'::jsonb),
      'total',(SELECT count(*) FROM matches),'page',page_index,'pageSize',page_size)
  );
END
$$;

CREATE TABLE integration.action_brief_deliveries (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),tenant_id uuid NOT NULL,company_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  day date NOT NULL,lease uuid DEFAULT accounting.journal_uuid_v7(),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'sending' CHECK (state IN ('sending','captured','failed','unknown')),
  UNIQUE(tenant_id,company_id,day),FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE integration.action_brief_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.action_brief_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY action_brief_owner ON integration.action_brief_deliveries TO erp_migrator
 USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND owner_id=platform.current_actor_id())
 WITH CHECK (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND owner_id=platform.current_actor_id());
REVOKE ALL ON integration.action_brief_deliveries FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION business.exception_summary(subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[]:=business.exception_authorize(subject,'operations.exceptions.read');
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  today date:=business.exception_day(t,c);
  settings jsonb:=business.exception_policy_value(t,c);
  rules jsonb:=business.action_rules(t,c);
  zone text:=business.exception_zone(t,c);
BEGIN
  RETURN (
    WITH permitted AS MATERIALIZED (
      SELECT x.*,business.action_priority(x,rules) AS effective FROM business.exception_cases x WHERE (x.tenant_id,x.company_id)=(t,c)
        AND business.exception_visible(x,subject,grants)
    ), recognized_reminders AS (
      SELECT r.kind,count(*) AS total FROM permitted x
      CROSS JOIN LATERAL business.exception_due_reminders(jsonb_populate_record(NULL::business.exception_cases,to_jsonb(x)),settings,today) r
      WHERE x.assignee_id=actor OR (x.assignee_id IS NULL AND 'operations.exceptions.assign'=ANY(grants))
        OR (x.status='awaiting_verification' AND 'operations.exceptions.verify'=ANY(grants))
      GROUP BY r.kind
    )
    SELECT jsonb_build_object(
      'briefing',jsonb_build_object('day',today,
       'unassigned',count(*) FILTER(WHERE x.assignee_id IS NULL AND x.resolved_at IS NULL),
       'recurred',count(*) FILTER(WHERE x.recurrence>1 AND x.resolved_at IS NULL),
       'email',(SELECT CASE WHEN state='sending' AND created_at<statement_timestamp()-interval '3 minutes' THEN 'unknown' ELSE state END
         FROM integration.action_brief_deliveries WHERE (tenant_id,company_id,owner_id,day)=(t,c,actor,today)),
       'topics',coalesce((SELECT jsonb_agg(to_jsonb(totals) ORDER BY urgent DESC,overdue DESC,count DESC,label,currency) FROM (
        SELECT p.rule,p.category,coalesce(d.label,initcap(replace(p.rule,'-',' '))) AS label,p.currency,
         count(*) AS count,count(*) FILTER(WHERE p.effective=1) AS urgent,
         count(*) FILTER(WHERE p.deadline<statement_timestamp() AND coalesce(p.snoozed_until,statement_timestamp())<=statement_timestamp()) AS overdue,
         count(*) FILTER(WHERE p.recurrence>1) AS recurring,
         CASE WHEN count(p.amount)=count(*) AND bool_and(p.source_condition='active') AND count(DISTINCT p.source_id)=count(*)
         THEN sum(p.amount::numeric)::text END AS amount
         FROM permitted p LEFT JOIN business.exception_definitions() d ON p.rule=d.rule WHERE p.resolved_at IS NULL
         GROUP BY p.rule,p.category,d.label,p.currency
       ) totals),'[]'::jsonb)),
      'open',count(*) FILTER (WHERE x.resolved_at IS NULL),
      'critical',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.effective=1),
      'assignedToMe',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.assignee_id=actor),
      'overdue',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.deadline<statement_timestamp()
        AND (x.snoozed_until IS NULL OR x.snoozed_until<=statement_timestamp())),
      'awaitingVerification',count(*) FILTER (WHERE x.status='awaiting_verification'),
      'resolvedToday',count(*) FILTER (WHERE x.disposition='verified' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'acceptedRiskToday',count(*) FILTER (WHERE x.disposition='accepted_risk' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'cancelledToday',count(*) FILTER (WHERE x.disposition='cancelled' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'reminders',coalesce((SELECT jsonb_agg(jsonb_build_object('type',kind,'count',total) ORDER BY kind)
        FROM recognized_reminders),'[]'::jsonb),
      'detectors',business.exception_detector_status(subject))
    FROM permitted x
  );
END
$$;

CREATE OR REPLACE FUNCTION business.exception_allowed(c business.exception_cases,grants text[])
RETURNS text[] LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  WITH rights AS (
    SELECT
      'operations.exceptions.work'=ANY(grants) AS work,
      'operations.exceptions.assign'=ANY(grants) AS assign,
      'operations.exceptions.verify'=ANY(grants) AS verify,
      c.assignee_id=platform.current_actor_id() AS own,
      c.resolved_at IS NULL AS active
  )
  SELECT array_remove(ARRAY[
    CASE WHEN active AND assign THEN 'assign' END,
    CASE WHEN active AND work AND c.assignee_id IS NULL AND c.status='open' THEN 'claim' END,
    CASE WHEN work AND own AND c.status='assigned' THEN 'start' END,
    CASE WHEN active AND work AND (own OR assign OR verify) THEN 'comment' END,
    CASE WHEN work AND own AND business.action_priority(c,business.action_rules(c.tenant_id,c.company_id))<>1 AND c.status IN ('assigned','in_progress') THEN 'snooze' END,
    CASE WHEN work AND own AND (c.status IN ('assigned','in_progress') OR (
      c.status='awaiting_verification' AND c.source_condition='active'
      AND c.verification_requested_by IS NULL)) THEN 'request_verification' END,
    CASE WHEN verify AND c.status='awaiting_verification'
      AND c.verification_requested_by IS DISTINCT FROM platform.current_actor_id() THEN 'resolve' END,
    CASE WHEN verify AND c.status='awaiting_verification' AND business.action_priority(c,business.action_rules(c.tenant_id,c.company_id))<>1
      AND c.source_condition='active' AND c.verification_requested_by IS NOT NULL
      AND c.verification_requested_by<>platform.current_actor_id() THEN 'accept_risk' END,
    CASE WHEN verify AND NOT active THEN 'reopen' END,
    CASE WHEN verify AND active AND c.source_condition='cleared' THEN 'cancel' END
  ],NULL) FROM rights
$$;

-- A single claim per company day, on the existing private test mailbox only.
CREATE FUNCTION integration.local_action_digest(t uuid,c uuid,sender uuid,sub text,op text,payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE cfg jsonb; who text; today date; job integration.action_brief_deliveries; stats jsonb;
BEGIN
 IF session_user<>'erp_mail_box' OR current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
   OR op IS NULL OR op NOT IN ('claim','finish') OR sender IS NULL OR platform.current_actor_id() IS NOT NULL OR nullif(sub,'') IS NULL
   THEN RAISE insufficient_privilege; END IF;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_company_id',c::text,true),
    set_config('app.current_scope_level','company',true),set_config('app.current_actor_id',sender::text,true),set_config('app.journal_gateway','on',true);
 IF platform.company_owner(t,c) IS DISTINCT FROM sender THEN RETURN NULL; END IF;
 IF op='finish' THEN
  UPDATE integration.action_brief_deliveries SET state=payload->>'outcome',lease=NULL
   WHERE (tenant_id,company_id,owner_id,id,lease,state)=(t,c,sender,(payload->>'id')::uuid,(payload->>'lease')::uuid,'sending')
    AND payload->>'outcome' IN ('captured','failed','unknown');
  RETURN jsonb_build_object('updated',FOUND);
 END IF;
 cfg:=business.action_rules(t,c);
 IF (cfg->>'dailyEmail')::boolean IS NOT TRUE THEN RETURN NULL; END IF;
 today:=business.exception_day(t,c);
 IF extract(hour FROM statement_timestamp() AT TIME ZONE business.exception_zone(t,c))<(cfg->>'hour')::int
   OR EXISTS (SELECT FROM integration.action_brief_deliveries WHERE (tenant_id,company_id,day)=(t,c,today))
   OR accounting.workflow_actor_has(t,c,sender,sub,'operations.exceptions.read') IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT u.email INTO who FROM business.calendar_staff(t,c,sender) u WHERE u.id=sender;
 IF nullif(who,'') IS NULL THEN RETURN NULL; END IF;
 stats:=business.exception_summary(sub);
 INSERT INTO integration.action_brief_deliveries(tenant_id,company_id,owner_id,day) VALUES(t,c,sender,today)
 ON CONFLICT DO NOTHING RETURNING * INTO job;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('recipient',who,'day',today,'id',job.id,'lease',job.lease,'summary',stats);
END $$;
REVOKE ALL ON FUNCTION integration.local_action_digest(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='erp_mail_box') AND current_database() IN ('erp_phase07_browser','seri_bd_development') THEN
  GRANT EXECUTE ON FUNCTION integration.local_action_digest(uuid,uuid,uuid,text,text,jsonb) TO erp_mail_box;
 END IF;
END $$;
