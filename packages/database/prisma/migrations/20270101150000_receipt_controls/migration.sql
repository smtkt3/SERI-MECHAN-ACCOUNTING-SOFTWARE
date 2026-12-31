BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='70s';

-- User-level receipt permissions narrow the existing posting rules. No opening,
-- backdating, ledger, branch, role or approval permission is conferred here.
CREATE TABLE config.receipt_user_rules (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, user_id uuid NOT NULL, version int NOT NULL CHECK(version>0),
 owner_id uuid NOT NULL, operation_id uuid NOT NULL, settings jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), correlation text NOT NULL,
 PRIMARY KEY(tenant_id,company_id,user_id,version), UNIQUE(tenant_id,company_id,owner_id,operation_id),
 FOREIGN KEY(tenant_id,company_id,user_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,owner_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT
);
ALTER TABLE config.receipt_user_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.receipt_user_rules FORCE ROW LEVEL SECURITY;
REVOKE ALL ON config.receipt_user_rules FROM PUBLIC,erp_app_runtime;
CREATE POLICY receipt_policy_read ON config.receipt_user_rules FOR SELECT TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id() IS NOT NULL);
CREATE POLICY receipt_policy_owner ON config.receipt_user_rules FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id)
   AND owner_id=platform.current_actor_id() AND owner_id=platform.company_owner(tenant_id,company_id));

CREATE FUNCTION travel.receipt_access(t uuid,c uuid,u uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE holder uuid:=platform.company_owner(t,c); current_day date; settings_at jsonb;
BEGIN
 SELECT (transaction_timestamp() AT TIME ZONE timezone)::date INTO STRICT current_day
 FROM platform.companies WHERE (tenant_id,id)=(t,c);
 SELECT r.settings INTO settings_at FROM config.receipt_user_rules r
 WHERE (r.tenant_id,r.company_id,r.user_id)=(t,c,u) AND r.owner_id=holder
 ORDER BY r.version DESC LIMIT 1;
 RETURN coalesce(settings_at,'{"mode":"today","pastDays":0,"futureDays":0,"from":null,"to":null,"losses":[]}'::jsonb)
   || jsonb_build_object('owner',coalesce(u=holder,false),'today',current_day)
   || CASE WHEN u=holder THEN '{"mode":"full"}'::jsonb ELSE '{}'::jsonb END;
END $body$;
REVOKE ALL ON FUNCTION travel.receipt_access(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Append a new snapshot only if the loss on this receipt/source changed.
-- A zero-ticket snapshot clears the live alert without deleting its history.
CREATE TABLE travel.receipt_loss_events (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, id uuid NOT NULL DEFAULT accounting.journal_uuid_v7(),
 document_id uuid NOT NULL, source_id uuid, version int NOT NULL, staff_id uuid NOT NULL,
 entry_day date NOT NULL, ticket_count int NOT NULL CHECK(ticket_count>=0),
 cost numeric(28,4) NOT NULL, selling numeric(28,4) NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,id),
 UNIQUE NULLS NOT DISTINCT (tenant_id,company_id,document_id,source_id,version),
 FOREIGN KEY(tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,staff_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
 CHECK((ticket_count=0 AND cost=0 AND selling=0) OR (ticket_count>0 AND cost>selling AND selling>=0))
);
CREATE INDEX loss_reporting_day ON travel.receipt_loss_events(tenant_id,company_id,entry_day DESC,recorded_at DESC);
CREATE TABLE travel.receipt_loss_reads (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, id uuid NOT NULL, owner_id uuid NOT NULL,
 read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,owner_id,id),
 FOREIGN KEY(tenant_id,company_id,id) REFERENCES travel.receipt_loss_events(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,owner_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT
);
ALTER TABLE travel.receipt_loss_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.receipt_loss_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON travel.receipt_loss_events FROM PUBLIC,erp_app_runtime;
CREATE POLICY loss_scope ON travel.receipt_loss_events FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY loss_insert ON travel.receipt_loss_events FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id));
ALTER TABLE travel.receipt_loss_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.receipt_loss_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON travel.receipt_loss_reads FROM PUBLIC,erp_app_runtime;
CREATE POLICY loss_scope ON travel.receipt_loss_reads FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND owner_id=platform.current_actor_id());
CREATE POLICY loss_insert ON travel.receipt_loss_reads FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND owner_id=platform.current_actor_id() AND owner_id=platform.company_owner(tenant_id,company_id));

CREATE FUNCTION travel.receipt_loss_report(t uuid,c uuid,a uuid,sub text,op text,q jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE starts date; ends date; skip_rows int; details boolean:=q<>'{}'::jsonb; result jsonb;
BEGIN
 IF platform.operating_branch() IS NOT NULL OR platform.staff_branch_ids() IS NOT NULL
  OR a IS DISTINCT FROM platform.company_owner(t,c)
  OR accounting.workflow_actor_has(t,c,a,sub,'travel.reporting.read') IS NOT TRUE
  OR accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.cost') IS NOT TRUE
  OR accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.read') IS NOT TRUE THEN
  IF op='report' AND NOT details THEN
   RETURN '{"eligible":false,"unread":0,"newestDay":null,"total":0,"cost":"0","selling":"0","loss":"0","items":[]}'::jsonb;
  END IF;
  RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
 END IF;
 IF op='ack' THEN
   IF (jsonb_array_length(q->'ids') BETWEEN 1 AND 50) IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_PERMISSION_INVALID' USING ERRCODE='23514'; END IF;
   INSERT INTO travel.receipt_loss_reads(tenant_id,company_id,id,owner_id)
   SELECT t,c,e.id,a FROM travel.receipt_loss_events e WHERE (e.tenant_id,e.company_id)=(t,c)
   AND e.id IN (SELECT value::uuid FROM jsonb_array_elements_text(q->'ids')) ON CONFLICT DO NOTHING;
   details:=false;
 END IF;
 IF details THEN
   starts:=(q->>'from')::date; ends:=(q->>'to')::date;
   IF (ends-starts BETWEEN 0 AND 365) IS NOT TRUE THEN
   RAISE EXCEPTION 'RECEIPT_PERMISSION_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 skip_rows:=(coalesce((q->>'page')::int,1)-1)*50;
 WITH active AS MATERIALIZED (
  SELECT e.*, r.id IS NULL AS unread,d.document_number
  FROM travel.receipt_loss_events e
  JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,e.document_id) AND d.status='posted'
  LEFT JOIN travel.receipt_loss_reads r ON (r.tenant_id,r.company_id,r.owner_id,r.id)=(t,c,a,e.id)
  WHERE (e.tenant_id,e.company_id)=(t,c) AND e.ticket_count>0 AND (details OR r.id IS NULL)
    AND NOT EXISTS(SELECT FROM travel.receipt_loss_events n
     WHERE (n.tenant_id,n.company_id,n.document_id)=(t,c,e.document_id)
       AND n.source_id IS NOT DISTINCT FROM e.source_id AND n.version>e.version)
 ), selected AS MATERIALIZED (SELECT * FROM active WHERE details AND entry_day BETWEEN starts AND ends),
 portion AS (SELECT * FROM selected ORDER BY entry_day DESC, recorded_at DESC,id LIMIT 50 OFFSET skip_rows)
 SELECT jsonb_build_object('eligible',true,'unread',(SELECT count(*) FROM active WHERE unread),
  'newestDay',(SELECT max(entry_day) FROM active WHERE unread),
  'total',count(*),'cost',coalesce(sum(cost),0)::text,'selling',coalesce(sum(selling),0)::text,
  'loss',coalesce(sum(cost-selling),0)::text,'items',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',e.id,'documentId',e.document_id,'sourceId',e.source_id,'userId',e.staff_id,
    'number',e.document_number,'staff',coalesce(nullif(u.display_name,''),'Staff member'),
    'source',coalesce(s.name,'Previous source'),'day',e.entry_day,'at',e.recorded_at,
    'tickets',e.ticket_count,'cost',e.cost::text,'selling',e.selling::text,
    'loss',(e.cost-e.selling)::text,'unread',e.unread) ORDER BY e.entry_day DESC,e.recorded_at DESC,e.id)
    FROM portion e LEFT JOIN platform.users u ON u.id=e.staff_id
    LEFT JOIN travel.ticket_master_entries s ON (s.tenant_id,s.company_id,s.id)=(t,c,e.source_id)
   ),'[]'::jsonb)) INTO result FROM selected;
 RETURN result;
END $body$;
REVOKE ALL ON FUNCTION travel.receipt_loss_report(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.receipt_permissions(sub text,aal text,corr text,op text,request jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 target uuid; previous text; v int; cfg jsonb; r config.receipt_user_rules%ROWTYPE; result jsonb; src jsonb;
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR a IS NULL OR sub IS NULL
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF op IN ('report','ack') THEN RETURN travel.receipt_loss_report(t,c,a,sub,op,request); END IF;
 IF op='self' THEN
   IF accounting.workflow_actor_has(t,c,a,sub,'travel.master.read') IS NOT TRUE
    AND accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.draft') IS NOT TRUE
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
   RETURN travel.receipt_access(t,c,a);
 END IF;
 IF op IS NULL OR op NOT IN ('read','save') OR platform.operating_branch() IS NOT NULL
   OR platform.staff_branch_ids() IS NOT NULL OR a IS DISTINCT FROM platform.company_owner(t,c)
   OR accounting.workflow_actor_has(t,c,a,sub,'identity.role.assign') IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 target:=(request->>'userId')::uuid;
 previous:=current_setting('app.internal_privileged_tenant_id',true);
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 IF NOT EXISTS(SELECT FROM platform.company_memberships m WHERE (m.tenant_id,m.company_id,m.user_id,m.status)=(t,c,target,'active'))
 THEN RAISE EXCEPTION 'RECEIPT_PERMISSION_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(previous,''),true);
 IF op='save' THEN
   IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
   PERFORM accounting.lock_journal_company(t,c,true);
   IF a IS DISTINCT FROM platform.company_owner(t,c) THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 END IF;
 SELECT coalesce(max(version),0) INTO v FROM config.receipt_user_rules WHERE (tenant_id,company_id,user_id)=(t,c,target);
 IF op='save' THEN
   cfg:=request-ARRAY['userId','version','operationId'];
   IF (request->>'operationId' IS NOT NULL AND request->>'version' IS NOT NULL
    AND cfg ?& ARRAY['mode','pastDays','futureDays','from','to','losses']
    AND cfg-ARRAY['mode','pastDays','futureDays','from','to','losses']='{}'::jsonb
    AND cfg->>'mode' IN ('today','limited','range','full') AND (target<>a OR cfg->>'mode'='full')
    AND (cfg->>'pastDays')::int BETWEEN 0 AND 365 AND (cfg->>'futureDays')::int BETWEEN 0 AND 365
    AND (cfg->>'mode'<>'range' OR (cfg->>'from')::date <= (cfg->>'to')::date)
    AND jsonb_typeof(cfg->'losses')='array' AND jsonb_array_length(cfg->'losses')<=250) IS NOT TRUE
   THEN RAISE EXCEPTION 'RECEIPT_PERMISSION_INVALID' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(cfg->'losses') x WHERE (
      jsonb_typeof(x)='object' AND x ?& ARRAY['sourceId','from','to','maxAmount','maxPercent']
      AND x-ARRAY['sourceId','from','to','maxAmount','maxPercent']='{}'::jsonb
      AND (x->>'to')::date-(x->>'from')::date BETWEEN 0 AND 364
      AND (x->>'from') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND (x->>'to') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND (x->'maxAmount'='null' OR (jsonb_typeof(x->'maxAmount')='string'
        AND (x->>'maxAmount') ~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' AND (x->>'maxAmount')::numeric>0))
      AND (x->'maxPercent'='null' OR (jsonb_typeof(x->'maxPercent')='string'
        AND (x->>'maxPercent') ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$'
        AND (x->>'maxPercent')::numeric>0 AND (x->>'maxPercent')::numeric<=100))
      AND EXISTS(SELECT FROM travel.ticket_master_entries s
        WHERE (s.tenant_id,s.company_id,s.kind,s.active,s.id)=(t,c,'source',true,(x->>'sourceId')::uuid))) IS NOT TRUE)
    OR EXISTS(SELECT FROM jsonb_array_elements(cfg->'losses') x GROUP BY (x->>'sourceId')::uuid HAVING count(*)>1)
   THEN RAISE EXCEPTION 'RECEIPT_PERMISSION_INVALID' USING ERRCODE='23514'; END IF;
   SELECT * INTO r FROM config.receipt_user_rules WHERE (tenant_id,company_id,owner_id,operation_id)=(t,c,a,(request->>'operationId')::uuid);
   IF FOUND THEN
     IF r.user_id<>target OR r.settings<>cfg OR r.version<>(request->>'version')::int+1
     THEN RAISE EXCEPTION 'RECEIPT_PERMISSION_CONFLICT' USING ERRCODE='23505'; END IF;
   ELSE
     IF v IS DISTINCT FROM (request->>'version')::int THEN RAISE EXCEPTION 'RECEIPT_PERMISSION_CONFLICT' USING ERRCODE='23505'; END IF;
     v:=v+1;
     INSERT INTO config.receipt_user_rules(tenant_id,company_id,user_id,version,owner_id,operation_id,settings,correlation)
      VALUES(t,c,target,v,a,(request->>'operationId')::uuid,cfg,corr);
   END IF;
 END IF;
 result:=travel.receipt_access(t,c,target);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name) ORDER BY name,code),'[]') INTO src
  FROM travel.ticket_master_entries WHERE (tenant_id,company_id,kind,active)=(t,c,'source',true);
 RETURN result||jsonb_build_object('version',v,'sources',src,'history',coalesce((
   SELECT jsonb_agg(jsonb_build_object('version',h.version,'at',h.recorded_at,'by',
     CASE WHEN h.owner_id=a THEN 'You' ELSE 'Previous owner' END,
     'mode',h.settings->>'mode','lossCount',jsonb_array_length(h.settings->'losses')) ORDER BY h.version DESC)
    FROM (SELECT * FROM config.receipt_user_rules WHERE (tenant_id,company_id,user_id)=(t,c,target)
      ORDER BY version DESC LIMIT 25) h),'[]'));
END $body$;
REVOKE ALL ON FUNCTION travel.receipt_permissions(text,text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.receipt_permissions(text,text,text,text,jsonb) TO erp_app_runtime;

CREATE FUNCTION travel.receipt_loss_lines(d jsonb, prior jsonb)
RETURNS TABLE(ticket_index int,source_id uuid,cost numeric,sell numeric)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $body$
 WITH lines AS (
  SELECT x.ordinality::int-1 AS idx, x.line, prior->'lines'->(x.ordinality::int-1) AS before_line
  FROM jsonb_array_elements(d->'lines') WITH ORDINALITY x(line,ordinality)
 ), amounts AS (
  SELECT idx, (travel.booking(d,coalesce((line->>'bookingIndex')::int,0))->>'sourceId')::uuid AS src,
    (line->>'cost')::numeric AS c,(line->>'sell')::numeric AS s,
    (travel.booking(prior,coalesce((before_line->>'bookingIndex')::int,0))->>'sourceId')::uuid AS previous_src,
    (before_line->>'cost')::numeric AS old_c,(before_line->>'sell')::numeric AS old_s
  FROM lines
 )
 SELECT idx,src,c,s FROM amounts WHERE s<c AND (prior IS NULL OR
   (src,c,s,d->>'accountingDate') IS DISTINCT FROM (previous_src,old_c,old_s,prior->>'accountingDate'))
$body$;
REVOKE ALL ON FUNCTION travel.receipt_loss_lines(jsonb,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.check_receipt_policy(t uuid,c uuid,actor uuid,draft jsonb,prior_draft jsonb DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE cfg jsonb; day_at date; entered date;
BEGIN
 IF draft->>'kind'<>'sale' THEN RETURN; END IF;
 IF actor IS NULL OR accounting.journal_company_scope(t,c) IS NOT TRUE THEN
  RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 -- A long-lived review must use the current grant for the maker, never the reviewer's.
 PERFORM accounting.lock_journal_company(t,c,false);
 IF (prior_draft IS NULL OR jsonb_array_length(prior_draft->'lines') IS DISTINCT FROM jsonb_array_length(draft->'lines')
       OR prior_draft->>'bookingType' IS DISTINCT FROM draft->>'bookingType')
    AND (jsonb_array_length(draft->'lines') BETWEEN 1 AND CASE WHEN draft->>'bookingType'='GROUP' THEN 250 ELSE 9 END) IS NOT TRUE
 THEN RAISE EXCEPTION 'RECEIPT_TICKET_LIMIT' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'lines') l
   WHERE nullif(btrim(l->>'ticketNumber'),'') IS NOT NULL
   GROUP BY btrim(l->>'ticketNumber') HAVING count(*)>1)
   AND (prior_draft IS NULL OR jsonb_path_query_array(prior_draft,'$.lines[*].ticketNumber')
     IS DISTINCT FROM jsonb_path_query_array(draft,'$.lines[*].ticketNumber'))
 THEN RAISE EXCEPTION 'RECEIPT_NUMBER_REPEAT' USING ERRCODE='23514'; END IF;
 cfg:=travel.receipt_access(t,c,actor);
 day_at:=(cfg->>'today')::date;
 entered:=(draft->>'accountingDate')::date;
 IF prior_draft IS NULL OR prior_draft->>'accountingDate' IS DISTINCT FROM draft->>'accountingDate' THEN
   IF entered IS NULL OR (CASE cfg->>'mode'
     WHEN 'full' THEN true
     WHEN 'range' THEN entered BETWEEN (cfg->>'from')::date AND (cfg->>'to')::date
     WHEN 'limited' THEN entered BETWEEN day_at-(cfg->>'pastDays')::int AND day_at+(cfg->>'futureDays')::int
     ELSE entered=day_at END) IS NOT TRUE
   THEN RAISE EXCEPTION 'RECEIPT_ENTRY_DATE' USING ERRCODE='23514'; END IF;
 END IF;
 IF EXISTS(SELECT FROM travel.receipt_loss_lines(draft,prior_draft) l
  WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(cfg->'losses') g
   WHERE (g->>'sourceId')::uuid=l.source_id AND day_at BETWEEN (g->>'from')::date AND (g->>'to')::date
     AND entered BETWEEN (g->>'from')::date AND (g->>'to')::date
     AND (g->>'maxAmount' IS NULL OR (l.cost-l.sell)<=(g->>'maxAmount')::numeric)
     AND (g->>'maxPercent' IS NULL OR (l.cost-l.sell)*100<=l.cost*(g->>'maxPercent')::numeric)))
 THEN RAISE EXCEPTION 'RECEIPT_BELOW_COST' USING ERRCODE='23514'; END IF;
END $body$;
REVOKE ALL ON FUNCTION travel.check_receipt_policy(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.record_receipt_losses(t uuid,c uuid,doc uuid,maker uuid,v int,d jsonb,prior jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
BEGIN
 WITH current_totals AS (SELECT source_id,count(*) AS qty,sum(cost) AS cost,sum(sell) AS selling
   FROM travel.receipt_loss_lines(d,NULL) GROUP BY source_id),
 old_totals AS (SELECT source_id,count(*) AS qty,sum(cost) AS cost,sum(sell) AS selling
   FROM travel.receipt_loss_lines(prior,NULL) GROUP BY source_id)
 INSERT INTO travel.receipt_loss_events(tenant_id,company_id,document_id,source_id,version,staff_id,entry_day,ticket_count,cost,selling)
 SELECT t,c,doc,coalesce(a.source_id,b.source_id),v,maker,(d->>'accountingDate')::date,
    coalesce(a.qty,0),coalesce(a.cost,0),coalesce(a.selling,0)
 FROM current_totals a FULL JOIN old_totals b ON coalesce(a.source_id::text,'')=coalesce(b.source_id::text,'')
 WHERE (a.qty,a.cost,a.selling,d->>'accountingDate') IS DISTINCT FROM (b.qty,b.cost,b.selling,prior->>'accountingDate');
END $body$;
REVOKE ALL ON FUNCTION travel.record_receipt_losses(uuid,uuid,uuid,uuid,int,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.guard_receipt_input() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE row_draft jsonb; maker uuid;
BEGIN
 IF TG_TABLE_NAME='ticket_revisions' THEN
   IF NEW.draft->>'kind'='sale' THEN
     PERFORM travel.check_receipt_policy(NEW.tenant_id,NEW.company_id,platform.current_actor_id(),NEW.draft);
   END IF;
 ELSIF TG_TABLE_NAME='receipt_edits' THEN
   PERFORM travel.check_receipt_policy(NEW.tenant_id,NEW.company_id,NEW.editor_id,NEW.draft,NEW.previous_draft);
   PERFORM travel.record_receipt_losses(NEW.tenant_id,NEW.company_id,NEW.document_id,NEW.editor_id,NEW.version,NEW.draft,NEW.previous_draft);
 ELSE
   SELECT draft INTO STRICT row_draft FROM travel.ticket_revisions
   WHERE (tenant_id,company_id,document_id,revision)=(NEW.tenant_id,NEW.company_id,NEW.id,NEW.revision);
   maker:=NEW.prepared_by;
   PERFORM travel.check_receipt_policy(NEW.tenant_id,NEW.company_id,maker,row_draft);
   PERFORM travel.record_receipt_losses(NEW.tenant_id,NEW.company_id,NEW.id,maker,0,row_draft,NULL);
 END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION travel.guard_receipt_input() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER receipt_revision_guard AFTER INSERT ON travel.ticket_revisions
 FOR EACH ROW EXECUTE FUNCTION travel.guard_receipt_input();
CREATE TRIGGER receipt_edit_guard AFTER INSERT ON travel.receipt_edits
 FOR EACH ROW EXECUTE FUNCTION travel.guard_receipt_input();
CREATE TRIGGER receipt_final_guard AFTER UPDATE OF status ON travel.ticket_documents
 FOR EACH ROW WHEN (NEW.kind='sale' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION travel.guard_receipt_input();
COMMIT;
