-- ADR-072. A versioned notification profile belongs to one company owner.
ALTER TABLE config.staff_posting_alert_versions ADD COLUMN matrix jsonb
 CHECK (matrix IS NULL OR jsonb_typeof(matrix)='object');
ALTER POLICY owner_posting_alert_write ON config.staff_posting_alert_versions WITH CHECK (
 platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id()
 AND company_id=platform.current_company_id() AND owner_id=platform.current_actor_id()
 AND owner_id=platform.company_owner(tenant_id,company_id)
 AND (matrix IS NOT NULL OR finance.approval_mode()='standard'));

CREATE TABLE integration.owner_posting_notifications (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, owner_id uuid NOT NULL, journal_id uuid NOT NULL,
 profile_version integer NOT NULL, inbox boolean NOT NULL, email text NOT NULL CHECK (email IN ('off','instant','daily')),
 posting_day date NOT NULL, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 due_at timestamptz, read_at timestamptz, batch_id uuid, lease uuid, lease_until timestamptz, finished_at timestamptz,
 state text NOT NULL CHECK (state IN ('none','waiting','sending','captured','unknown','failed')),
 PRIMARY KEY (tenant_id,company_id,journal_id),
 CONSTRAINT notice_usage FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES audit.approval_usage(tenant_id,company_id,journal_id)
 ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT notice_profile FOREIGN KEY(tenant_id,company_id,owner_id,profile_version)
 REFERENCES config.staff_posting_alert_versions(tenant_id,company_id,owner_id,version) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK (inbox OR email<>'off'), CHECK ((email='off')=(state='none')),
 CHECK ((email='off')=(due_at IS NULL)), CHECK ((state='sending')=(lease IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX notice_delivery ON integration.owner_posting_notifications(tenant_id,company_id,owner_id,state,due_at);
CREATE INDEX notice_recent ON integration.owner_posting_notifications(tenant_id,company_id,owner_id,queued_at DESC,journal_id DESC);
ALTER TABLE integration.owner_posting_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.owner_posting_notifications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON integration.owner_posting_notifications FROM PUBLIC,erp_app_runtime;
CREATE POLICY notice_scope ON integration.owner_posting_notifications TO erp_migrator
 USING (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
 AND platform.current_scope_level()='company' AND owner_id=platform.current_actor_id()
 AND owner_id=platform.company_owner(tenant_id,company_id))
 WITH CHECK (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
 AND platform.current_scope_level()='company' AND owner_id=platform.current_actor_id()
 AND owner_id=platform.company_owner(tenant_id,company_id));
CREATE POLICY notice_insert ON integration.owner_posting_notifications FOR INSERT TO erp_migrator
 WITH CHECK (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
 AND platform.current_scope_level()='company' AND platform.current_actor_id() IS NOT NULL
 AND owner_id=platform.company_owner(tenant_id,company_id));

CREATE OR REPLACE FUNCTION finance.posting_alert_choices(t uuid,c uuid,u uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT jsonb_build_object('version',version,'kinds',kinds,'matrix',matrix)
 FROM config.staff_posting_alert_versions WHERE (tenant_id,company_id,owner_id)=(t,c,u)
 ORDER BY version DESC LIMIT 1),'{"version":0,"kinds":[]}'::jsonb)
$$;

CREATE FUNCTION finance.save_posting_notices(t uuid,c uuid,actor uuid,input jsonb) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE old jsonb; profile jsonb; person uuid; dest text; entry record; choices jsonb:=input->'choices';
 allowed text[]:=ARRAY['payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill',
 'sale','receipt','receive','advance','apply','ancillary','reissue'];
BEGIN
 IF actor IS NULL OR actor IS DISTINCT FROM platform.company_owner(t,c) OR actor IS DISTINCT FROM platform.current_actor_id()
 THEN RAISE insufficient_privilege; END IF;
 IF input->>'action'='notification_read' THEN
   UPDATE integration.owner_posting_notifications SET read_at=coalesce(read_at,clock_timestamp())
   WHERE (tenant_id,company_id,owner_id,journal_id)=(t,c,actor,(input->>'journalId')::uuid)
    AND (platform.operating_branch() IS NULL OR platform.record_in_branch('journal',journal_id,platform.operating_branch()));
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   RETURN;
 END IF;
 old:=finance.posting_alert_choices(t,c,actor);
 IF (input->>'expectedRevision')::int IS DISTINCT FROM coalesce((SELECT max(revision) FROM config.payment_approval_versions
     WHERE (tenant_id,company_id)=(t,c)),0)
  OR (input->>'expectedAlertVersion')::int IS DISTINCT FROM (old->>'version')::int
 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
 person:=(input->>'staffId')::uuid;
 IF person IS NOT NULL AND (person=actor OR business.exception_staff(t,c,person,ARRAY[]::text[]) IS NULL)
 THEN RAISE insufficient_privilege; END IF;
 IF NOT (input ? 'staffId') OR jsonb_typeof(choices) IS DISTINCT FROM 'object'
   OR input-ARRAY['action','expectedRevision','expectedAlertVersion','staffId','choices']<>'{}'
 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 FOR entry IN SELECT * FROM jsonb_each(choices) LOOP
  IF NOT (entry.key=ANY(allowed)) OR jsonb_typeof(entry.value)<>'object'
    OR entry.value-ARRAY['inbox','email','minimum']<>'{}'
    OR jsonb_typeof(entry.value->'inbox') IS DISTINCT FROM 'boolean'
    OR coalesce(entry.value->>'email','') NOT IN ('off','instant','daily')
    OR NOT (entry.value ? 'minimum') OR (jsonb_typeof(entry.value->'minimum')<>'null' AND
       (jsonb_typeof(entry.value->'minimum')<>'string' OR entry.value->>'minimum' !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,2})?$'))
  THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 END LOOP;
 profile:=nullif(old->'matrix','null'::jsonb);
 IF profile IS NULL THEN
   -- Adopt the existing direct alert defaults when saving a staff override first.
   SELECT jsonb_build_object('default',coalesce(jsonb_object_agg(k,
     jsonb_build_object('inbox',true,'email','off','minimum',NULL)),'{}'))
   INTO profile FROM unnest(allowed) k WHERE
     (finance.approval_mode()='standard' AND old->'kinds' ? k)
     OR (finance.approval_mode()='custom' AND EXISTS(SELECT FROM jsonb_array_elements(
       (SELECT rules FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c)
        ORDER BY revision DESC LIMIT 1)) r WHERE r->>'kind'=k AND r->>'notifyOwner'='true'));
 END IF;
 dest:=coalesce(person::text,'default');
 profile:=CASE WHEN person IS NOT NULL AND choices='{}' THEN profile-dest ELSE jsonb_set(profile,ARRAY[dest],choices) END;
 INSERT INTO config.staff_posting_alert_versions(tenant_id,company_id,owner_id,version,kinds,matrix)
 VALUES(t,c,actor,(old->>'version')::int+1,ARRAY(SELECT key FROM jsonb_each(profile->'default') WHERE value->>'inbox'='true'),profile);
END $$;
REVOKE ALL ON FUNCTION finance.save_posting_notices(uuid,uuid,uuid,jsonb) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text:=replace(pg_get_functiondef('finance.approval_settings(text,text,jsonb)'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$ IF input->>'action'='off_alerts' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval settings'; END IF;
 EXECUTE replace(src,$old$ IF input->>'action'='off_alerts' THEN$old$,$new$ IF input->>'action' IN ('notification_rules','notification_read') THEN
   PERFORM finance.save_posting_notices(t,c,actor,input);
   input:=NULL;
 ELSIF input->>'action'='off_alerts' THEN
   IF jsonb_typeof(finance.posting_alert_choices(t,c,actor)->'matrix')='object'
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;$new$);
END $upgrade$;

-- A notification uses the same base-currency debit measure as the Approval Matrix.
CREATE FUNCTION finance.posting_notice_choice(profile jsonb,person uuid,k text,total numeric)
 RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN (r->>'inbox'='true' OR r->>'email'<>'off') AND total>=coalesce((r->>'minimum')::numeric,0) THEN r END
 FROM (SELECT coalesce(profile->person::text->k,profile->'default'->k) AS r) x
$$;
REVOKE ALL ON FUNCTION finance.posting_notice_choice(jsonb,uuid,text,numeric) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text:=replace(pg_get_functiondef('finance.record_matrix_usage()'::regprocedure),chr(13),'');
BEGIN
 IF strpos(src,$old$'notified',CASE WHEN finance.approval_mode()='standard'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval usage'; END IF;
 EXECUTE replace(src,$old$'notified',CASE WHEN finance.approval_mode()='standard'$old$,$new$'notified',CASE
    WHEN jsonb_typeof(finance.posting_alert_choices(t,c,h.owner_id)->'matrix')='object'
    THEN h.owner_id<>a.prepared_by_id AND finance.posting_notice_choice(
      finance.posting_alert_choices(t,c,h.owner_id)->'matrix',a.prepared_by_id,k,total) IS NOT NULL
    WHEN finance.approval_mode()='standard'$new$);
END $upgrade$;

CREATE FUNCTION finance.enqueue_owner_notice() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE dest uuid:=platform.company_owner(NEW.tenant_id,NEW.company_id); saved jsonb; r jsonb; schedule text;
BEGIN
 IF dest IS NULL OR dest=NEW.maker THEN RETURN NEW; END IF;
 saved:=finance.posting_alert_choices(NEW.tenant_id,NEW.company_id,dest);
 r:=finance.posting_notice_choice(saved->'matrix',NEW.maker,NEW.kind,NEW.amount);
 IF r IS NULL THEN RETURN NEW; END IF;
 schedule:=r->>'email';
 INSERT INTO integration.owner_posting_notifications(tenant_id,company_id,owner_id,journal_id,profile_version,inbox,email,
   posting_day,due_at,state)
 VALUES(NEW.tenant_id,NEW.company_id,dest,NEW.journal_id,(saved->>'version')::int,(r->>'inbox')::boolean,schedule,
   NEW.local_day,CASE WHEN schedule='instant' THEN clock_timestamp() WHEN schedule='daily' THEN
    (NEW.local_day+1)::timestamp AT TIME ZONE (SELECT timezone FROM platform.companies WHERE (tenant_id,id)=(NEW.tenant_id,NEW.company_id)) END,
   CASE WHEN schedule='off' THEN 'none' ELSE 'waiting' END);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION finance.enqueue_owner_notice() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER enqueue_owner_notice AFTER INSERT ON audit.approval_usage FOR EACH ROW EXECUTE FUNCTION finance.enqueue_owner_notice();

-- Read through the existing verified approval routes. No client-supplied owner or recipient.
CREATE FUNCTION finance.posting_notice_list(before_id uuid,term text,unread boolean)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH visible AS (
  SELECT n.*,j.journal_number,j.base_currency,j.posted_at,u.amount,u.kind,u.direct_decision IS NULL AS reviewed,
    coalesce(business.exception_staff(n.tenant_id,n.company_id,u.maker,ARRAY[]::text[]),'Former staff') staff_name
  FROM integration.owner_posting_notifications n
  JOIN audit.approval_usage u USING (tenant_id,company_id,journal_id)
  JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(n.tenant_id,n.company_id,n.journal_id)
  WHERE (n.tenant_id,n.company_id,n.owner_id)=(platform.current_tenant_id(),platform.current_company_id(),platform.current_actor_id())
    AND (platform.operating_branch() IS NULL OR platform.record_in_branch('journal',n.journal_id,platform.operating_branch()))
    AND (NOT unread OR (n.read_at IS NULL AND (n.inbox OR n.state IN ('failed','unknown') OR
        (n.state='waiting' AND n.due_at<=statement_timestamp()-interval '5 minutes') OR
        (n.state='sending' AND n.lease_until<=statement_timestamp()))))
    AND (before_id IS NULL OR (n.queued_at,n.journal_id)<(
      SELECT b.queued_at,b.journal_id FROM integration.owner_posting_notifications b
      WHERE (b.tenant_id,b.company_id,b.owner_id,b.journal_id)=(n.tenant_id,n.company_id,n.owner_id,before_id)))
 ), page AS (
  SELECT v.*,CASE WHEN unread THEN count(*) OVER () END AS unread_count FROM visible v
  WHERE nullif(term,'') IS NULL OR strpos(lower(concat_ws(' ',v.staff_name,v.kind,v.journal_number,v.state,v.email)),lower(term))>0
  ORDER BY queued_at DESC,journal_id DESC LIMIT CASE WHEN unread THEN 5 ELSE 41 END
 )
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('journalId',journal_id,'reference',journal_number,
   'maker',staff_name,'kind',kind,'at',posted_at,'amount',amount::text,'currency',base_currency,'inbox',inbox,
   'reviewed',reviewed,'email',email,'state',CASE WHEN state='sending' AND lease_until<=statement_timestamp() THEN 'unknown' ELSE state END,
   'readAt',read_at,'finishedAt',finished_at) ORDER BY queued_at DESC,journal_id DESC),'[]'),
   'unread',coalesce(max(unread_count),0)) FROM page
$$;
REVOKE ALL ON FUNCTION finance.posting_notice_list(uuid,text,boolean) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text; key text:=$old$ RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(summary ORDER BY id DESC)$old$;
BEGIN
 src:=replace(pg_get_functiondef('finance.approval_archive(text,uuid,text,boolean,text)'::regprocedure),chr(13),'');
 IF strpos(src,key)=0 THEN RAISE EXCEPTION 'Unexpected archive'; END IF;
 EXECUTE replace(src,key,$new$ IF status_filter='notifications' THEN
   IF mine OR actor IS DISTINCT FROM platform.company_owner(t,c) THEN RAISE insufficient_privilege; END IF;
   RETURN finance.posting_notice_list(cursor_id,keyword,false);
 END IF;
$new$||key);
 src:=replace(pg_get_functiondef('finance.payment_approval_inbox(text,uuid)'::regprocedure),chr(13),'');
 key:=$old$CASE WHEN actor=platform.company_owner(t,c) THEN$old$;
 IF strpos(src,key)=0 THEN RAISE EXCEPTION 'Unexpected inbox'; END IF;
 EXECUTE replace(src,key,$new$CASE WHEN actor=platform.company_owner(t,c)
   AND jsonb_typeof(finance.posting_alert_choices(t,c,actor)->'matrix')='object' THEN
    (SELECT jsonb_build_object('postingAlerts',p->'items','alertCount',p->'unread') FROM finance.posting_notice_list(NULL,NULL,true) p)
   WHEN actor=platform.company_owner(t,c) THEN$new$);
END $upgrade$;

-- Bound to the local worker role and a tested Accounts sender belonging to this owner.
-- Commit the claim before SMTP. Do not resend a message whose outcome is unknown.
CREATE FUNCTION integration.local_posting_delivery(t uuid,c uuid,sender uuid,sub text,op text,payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE picked integration.owner_posting_notifications; token uuid; msg uuid; destination text;
 items jsonb; entry jsonb; status text;
BEGIN
 IF session_user<>'erp_mail_box' OR current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
    OR op IS NULL OR op NOT IN ('claim','finish') OR sender IS NULL OR platform.current_actor_id() IS NOT NULL
    OR nullif(sub,'') IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_company_id',c::text,true),
   set_config('app.current_scope_level','company',true),set_config('app.current_actor_id',sender::text,true),
   set_config('app.journal_gateway','on',true);
 IF platform.company_owner(t,c) IS DISTINCT FROM sender OR
    accounting.workflow_actor_has(t,c,sender,sub,'accounting.ledger.read') IS NOT TRUE THEN RETURN NULL; END IF;
 IF op='finish' THEN
   status:=payload->>'outcome';
   IF status IS NULL OR status NOT IN ('captured','failed','unknown') THEN RAISE insufficient_privilege; END IF;
   UPDATE integration.owner_posting_notifications SET state=status,lease=NULL,lease_until=NULL,finished_at=clock_timestamp()
    WHERE (tenant_id,company_id,owner_id,state,batch_id,lease)=(t,c,sender,'sending',(payload->>'id')::uuid,(payload->>'lease')::uuid)
    AND lease_until>clock_timestamp();
   RETURN jsonb_build_object('updated',FOUND);
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('owner-mail:'||t::text||':'||c::text,0)) THEN RETURN NULL; END IF;
 UPDATE integration.owner_posting_notifications SET state='unknown',lease=NULL,lease_until=NULL,finished_at=clock_timestamp()
   WHERE (tenant_id,company_id,owner_id,state)=(t,c,sender,'sending') AND lease_until<=clock_timestamp();
 SELECT * INTO picked FROM integration.owner_posting_notifications
   WHERE (tenant_id,company_id,owner_id,state)=(t,c,sender,'waiting') AND due_at<=clock_timestamp()
   ORDER BY due_at,journal_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT u.email INTO destination FROM business.calendar_staff(t,c,sender) u WHERE u.id=sender;
 msg:=accounting.journal_uuid_v7(); token:=accounting.journal_uuid_v7();
 UPDATE integration.owner_posting_notifications SET state='sending',batch_id=msg,lease=token,lease_until=clock_timestamp()+interval '3 minutes'
 WHERE (tenant_id,company_id,owner_id,state)=(t,c,sender,'waiting') AND
   (journal_id=picked.journal_id OR (picked.email='daily' AND email='daily' AND posting_day=picked.posting_day AND due_at<=clock_timestamp()));
 IF destination IS NULL OR destination !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' THEN
   UPDATE integration.owner_posting_notifications SET state='failed',lease=NULL,lease_until=NULL,finished_at=clock_timestamp()
     WHERE (tenant_id,company_id,owner_id,batch_id)=(t,c,sender,msg);
   RETURN NULL;
 END IF;
 SELECT jsonb_agg(jsonb_build_object('kind',kind,'count',qty,'total',amt::text,'currency',base_currency) ORDER BY kind)
 INTO items FROM (
   SELECT u.kind,j.base_currency,count(*) AS qty,sum(u.amount) AS amt
   FROM integration.owner_posting_notifications n JOIN audit.approval_usage u USING (tenant_id,company_id,journal_id)
   JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(n.tenant_id,n.company_id,n.journal_id)
   WHERE (n.tenant_id,n.company_id,n.owner_id,n.batch_id)=(t,c,sender,msg) GROUP BY u.kind,j.base_currency
 ) grouped;
 IF picked.email='instant' THEN
   SELECT jsonb_build_object('journalId',j.id,'reference',j.journal_number,'maker',
    coalesce(business.exception_staff(t,c,u.maker,ARRAY[]::text[]),'Former staff'))
   INTO STRICT entry FROM audit.approval_usage u JOIN accounting.journal_entries j ON
    (j.tenant_id,j.company_id,j.id)=(u.tenant_id,u.company_id,u.journal_id)
    WHERE (u.tenant_id,u.company_id,u.journal_id)=(t,c,picked.journal_id);
 END IF;
 RETURN jsonb_build_object('id',msg,'lease',token,'recipient',destination,'day',picked.posting_day,
   'items',items,'entry',entry);
END $$;
REVOKE ALL ON FUNCTION integration.local_posting_delivery(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$ BEGIN
 IF current_database() IN ('erp_phase07_browser','seri_bd_development') AND EXISTS(SELECT FROM pg_roles WHERE rolname='erp_mail_box') THEN
   GRANT EXECUTE ON FUNCTION integration.local_posting_delivery(uuid,uuid,uuid,text,text,jsonb) TO erp_mail_box;
 END IF;
END $$;
