BEGIN;
SET LOCAL lock_timeout='8s';

-- A stable template id, immutable versions, immutable invoice revisions and payment evidence.
CREATE TABLE config.service_templates (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,
 prefix varchar(12) NOT NULL, name varchar(64) NOT NULL, revision int NOT NULL,
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,prefix),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX service_template_name ON config.service_templates(tenant_id,company_id,lower(name));
CREATE TABLE config.service_versions (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, template_id uuid NOT NULL,
 revision int NOT NULL, definition jsonb NOT NULL, author_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,template_id,revision),
 FOREIGN KEY(tenant_id,company_id,template_id) REFERENCES config.service_templates(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE TABLE travel.service_invoices (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL,company_id uuid NOT NULL,template_id uuid NOT NULL,
 template_revision int NOT NULL, number text NOT NULL, revision int NOT NULL,
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,number),
 FOREIGN KEY(tenant_id,company_id,template_id,template_revision)
 REFERENCES config.service_versions(tenant_id,company_id,template_id,revision) ON DELETE RESTRICT
);
CREATE INDEX service_register ON travel.service_invoices(tenant_id,company_id,template_id,id DESC);
CREATE TABLE travel.service_revisions (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL,company_id uuid NOT NULL,invoice_id uuid NOT NULL,
 revision int NOT NULL, draft jsonb NOT NULL, author_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,invoice_id,revision),
 FOREIGN KEY(tenant_id,company_id,invoice_id) REFERENCES travel.service_invoices(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE TABLE finance.service_events (
 id uuid PRIMARY KEY,tenant_id uuid NOT NULL,company_id uuid NOT NULL,invoice_id uuid NOT NULL,revision int NOT NULL,
 kind text NOT NULL CHECK(kind IN ('invoice','collect','pay','credit','recover','refund')),
 day date NOT NULL, workflow_id uuid NOT NULL, request_id uuid NOT NULL, evidence jsonb NOT NULL,
 sale numeric(20,4) NOT NULL, cost numeric(20,4) NOT NULL, tax numeric(20,4) NOT NULL,
 received numeric(20,4) NOT NULL, paid numeric(20,4) NOT NULL,
 UNIQUE(tenant_id,company_id,workflow_id), UNIQUE(tenant_id,company_id,request_id),
 FOREIGN KEY(tenant_id,company_id,request_id) REFERENCES finance.payment_approval_requests(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,invoice_id,revision) REFERENCES travel.service_revisions(tenant_id,company_id,invoice_id,revision) ON DELETE RESTRICT
);
CREATE INDEX service_event_history ON finance.service_events(tenant_id,company_id,invoice_id,id DESC);
CREATE TABLE finance.service_commands (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL,company_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL, action text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(tenant_id,company_id,actor_id,operation_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
DO $scope$
DECLARE tab regclass;
BEGIN
 FOREACH tab IN ARRAY ARRAY['config.service_templates'::regclass,'config.service_versions'::regclass,
  'travel.service_invoices'::regclass,'travel.service_revisions'::regclass,
  'finance.service_events'::regclass,'finance.service_commands'::regclass] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',tab);
  EXECUTE format('CREATE POLICY service_company ON %s TO erp_migrator USING (
    platform.current_scope_level()=''company'' AND tenant_id=platform.current_tenant_id()
    AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL)',tab);
 END LOOP;
END $scope$;

-- The default company router wins. In a company without that policy, a service requires
-- its own named reviewers. The evidence must reference exactly one immutable authority.
ALTER TABLE finance.payment_approval_requests
 ADD COLUMN service_version_id uuid,
 ALTER COLUMN policy_revision DROP NOT NULL,
 ADD CONSTRAINT approval_one_policy CHECK(num_nonnulls(service_version_id,policy_revision)=1),
 ADD CONSTRAINT approval_service_version FOREIGN KEY(tenant_id,company_id,service_version_id)
 REFERENCES config.service_versions(tenant_id,company_id,id) ON DELETE RESTRICT;
CREATE FUNCTION finance.service_route(v config.service_versions, work uuid, category text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t uuid:=v.tenant_id; c uuid:=v.company_id; route jsonb:=v.definition->'route';
 req finance.payment_approval_requests%ROWTYPE; snap jsonb; maker uuid;
 first_id uuid:=(route->>'primaryId')::uuid; backup_id uuid:=(route->>'fallbackId')::uuid;
 deadline timestamptz:=clock_timestamp()+interval '24 hours';
BEGIN
 IF finance.payment_approval_active() THEN
   SELECT * INTO STRICT req FROM finance.payment_approval_requests
    WHERE (tenant_id,company_id,source_id,kind,state)=(t,c,work,category,'pending');
   RETURN req.id;
 END IF;
 snap:=finance.approval_snapshot(category,work);
 maker:=(snap->>'maker')::uuid;
 IF first_id IS NULL OR backup_id IS NULL OR first_id=backup_id
    OR finance.approval_candidate_subject(t,c,first_id,category) IS NULL
    OR finance.approval_candidate_subject(t,c,backup_id,category) IS NULL
 THEN RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
 IF first_id=maker THEN first_id:=backup_id; END IF;
 route:=route||jsonb_build_object('primaryId',first_id);
 INSERT INTO finance.payment_approval_requests(id,tenant_id,company_id,service_version_id,source_id,source_version,kind,
 digest,snapshot,route,submitted_by,fallback_at)
 VALUES(accounting.journal_uuid_v7(),t,c,v.id,work,(snap->>'sourceVersion')::int,category,
 snap->>'digest',snap,route,maker,deadline) RETURNING * INTO req;
 PERFORM finance.approval_enqueue(req,first_id,'primary',clock_timestamp());
 IF backup_id<>first_id THEN PERFORM finance.approval_enqueue(req,backup_id,'fallback',deadline); END IF;
 RETURN req.id;
END $$;

-- Keep a linked workflow out of manual editing, approval and generic reversal paths.
CREATE FUNCTION finance.guard_service_workflow() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE req finance.payment_approval_requests%ROWTYPE;
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.original_journal_id IS NOT NULL AND EXISTS(SELECT FROM finance.service_events e
     JOIN finance.payment_approval_requests q ON q.id=e.request_id
     WHERE (e.tenant_id,e.company_id,q.journal_id)=(NEW.tenant_id,NEW.company_id,NEW.original_journal_id))
   THEN RAISE EXCEPTION 'SERVICE_CREDIT_REQUIRED' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 SELECT q.* INTO req FROM finance.service_events e JOIN finance.payment_approval_requests q ON q.id=e.request_id
 WHERE (e.tenant_id,e.company_id,e.workflow_id)=(NEW.tenant_id,NEW.company_id,NEW.id);
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.revision<>OLD.revision OR NOT (
     (NEW.status::text='rejected' AND req.state='rejected') OR
     (req.state='approved' AND req.final_by=platform.current_actor_id() AND NEW.status::text IN ('approved','posting','posted'))
 ) THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_service_link BEFORE INSERT OR UPDATE OF status,revision ON accounting.journal_workflows
 FOR EACH ROW EXECUTE FUNCTION finance.guard_service_workflow();

CREATE VIEW finance.service_balances WITH (security_invoker=true) AS
 SELECT i.tenant_id,i.company_id,i.id,i.template_id,i.number,i.revision,v.definition AS template,r.draft,
 (r.draft->>'date')::date AS day,
 coalesce(a.state,'draft') AS state,coalesce(a.pending,false) AS pending,
 coalesce(a.sale,0) AS sale,coalesce(a.cost,0) AS cost,coalesce(a.tax,0) AS tax,
 coalesce(a.received,0) AS received, coalesce(a.paid,0) AS paid,
 coalesce(a.sale+a.tax-a.received,0) AS due, coalesce(a.cost-a.paid,0) AS payable
 FROM travel.service_invoices i JOIN travel.service_revisions r
 ON (r.tenant_id,r.company_id,r.invoice_id,r.revision)=(i.tenant_id,i.company_id,i.id,i.revision)
 JOIN config.service_versions v ON (v.tenant_id,v.company_id,v.template_id,v.revision)=(i.tenant_id,i.company_id,i.template_id,i.template_revision)
 LEFT JOIN LATERAL (
  SELECT max(q.state) FILTER(WHERE e.kind='invoice') AS state,
    bool_or(q.state NOT IN ('posted','rejected','withdrawn')) AS pending,
    sum(e.sale) FILTER(WHERE j.id IS NOT NULL) AS sale,sum(e.tax) FILTER(WHERE j.id IS NOT NULL) AS tax,
    sum(e.cost) FILTER(WHERE j.id IS NOT NULL) AS cost,sum(e.received) FILTER(WHERE j.id IS NOT NULL) AS received,
    sum(e.paid) FILTER(WHERE j.id IS NOT NULL) AS paid
  FROM finance.service_events e JOIN finance.payment_approval_requests q ON q.id=e.request_id
  LEFT JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(e.tenant_id,e.company_id,q.journal_id)
       AND q.state='posted' AND j.source_document_id=e.workflow_id::text
  WHERE (e.tenant_id,e.company_id,e.invoice_id,e.revision)=(i.tenant_id,i.company_id,i.id,i.revision)
 ) a ON true;
REVOKE ALL ON finance.service_balances FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.service_summary(b finance.service_balances) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',b.id,'templateId',b.template_id,'number',b.number,'name',b.template->>'name',
 'date',b.day,'customer',b.draft#>>'{customer,name}','supplier',b.draft#>>'{supplier,name}','state',b.state,
 'revision',b.revision,'pending',b.pending,'sale',b.sale::text,'tax',b.tax::text,'cost',b.cost::text,
 'income',(CASE WHEN b.template->>'recognition'='fee' THEN b.sale-b.cost ELSE b.sale END)::text,
 'margin',(b.sale-b.cost)::text,'received',b.received::text,'paid',b.paid::text,'due',b.due::text,'payable',b.payable::text)
$$;
CREATE FUNCTION finance.service_read(subject text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 mode text:=input->>'view'; currency text; b finance.service_balances%ROWTYPE; result jsonb;
 tid uuid:=(input->>'templateId')::uuid; cursor_id uuid:=(input->>'cursor')::uuid;
 from_day date:=(input->>'from')::date; to_day date:=(input->>'to')::date;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level()<>'company'
 OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
 OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
 OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 SELECT base_currency INTO STRICT currency FROM platform.companies WHERE (tenant_id,id)=(t,c);
 IF mode='menu' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'prefix',s.prefix)
   ORDER BY (v.definition->>'position')::int,s.name),'[]') INTO result
  FROM config.service_templates s JOIN config.service_versions v ON
    (v.tenant_id,v.company_id,v.template_id,v.revision)=(s.tenant_id,s.company_id,s.id,s.revision)
  WHERE (s.tenant_id,s.company_id)=(t,c) AND (v.definition->>'active')::boolean;
  RETURN result;
 ELSIF mode='setup' THEN
  RETURN jsonb_build_object('templates',coalesce((SELECT jsonb_agg(v.definition ORDER BY (v.definition->>'position')::int,s.name)
   FROM config.service_templates s JOIN config.service_versions v ON
    (v.tenant_id,v.company_id,v.template_id,v.revision)=(s.tenant_id,s.company_id,s.id,s.revision)
   WHERE (s.tenant_id,s.company_id)=(t,c)),'[]'),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'code',a.code,
   'kind',CASE WHEN accounting.contra_account_eligible(a,currency) THEN 'cash' ELSE a.classification::text END) ORDER BY a.code)
   FROM accounting.accounts a WHERE (a.tenant_id,a.company_id)=(t,c)
    AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account AND NOT a.is_contra
    AND (a.currency_code IS NULL OR a.currency_code=currency)),'[]'),
  'parties',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'code',p.code,'kind',p.kind) ORDER BY p.name)
   FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id)=(t,c) AND p.active),'[]'),
  'globalRouting',finance.payment_approval_active(),
  'reviewers',CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') THEN coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) ORDER BY u.name) FROM business.calendar_staff(t,c,actor) u
   WHERE finance.approval_candidate_subject(t,c,u.id,'journal') IS NOT NULL),'[]') ELSE '[]'::jsonb END);
 ELSIF mode='detail' THEN
  SELECT * INTO b FROM finance.service_balances s WHERE (s.tenant_id,s.company_id,s.id)=(t,c,(input->>'documentId')::uuid);
  IF NOT FOUND THEN RAISE EXCEPTION 'SERVICE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN finance.service_summary(b)||jsonb_build_object('invoice',b.draft,'template',b.template,'events',coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'date',e.day,'requestId',q.id,'state',q.state,
     'reference',e.evidence->>'reference','journal',j.journal_number,
     'amount',greatest(abs(e.sale+e.tax),abs(e.received),abs(e.paid),CASE WHEN e.sale+e.tax=0 THEN abs(e.cost) ELSE 0 END)::text) ORDER BY e.id)
    FROM finance.service_events e JOIN finance.payment_approval_requests q ON q.id=e.request_id
    LEFT JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,q.journal_id)
    WHERE (e.tenant_id,e.company_id,e.invoice_id)=(t,c,b.id)),'[]'));
 ELSIF mode='register' THEN
  WITH page AS (
    SELECT finance.service_summary(s) AS item, s.id FROM finance.service_balances s
    WHERE (s.tenant_id,s.company_id,s.template_id)=(t,c,tid)
    AND (cursor_id IS NULL OR s.id<cursor_id)
    AND (from_day IS NULL OR s.day>=from_day) AND (to_day IS NULL OR s.day<=to_day)
    AND strpos(lower(concat_ws(' ',s.number,s.draft#>>'{customer,name}',s.draft#>>'{supplier,name}',s.draft->>'reference')),lower(coalesce(input->>'search','')))>0
    ORDER BY s.id DESC LIMIT 51)
  SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(item ORDER BY id DESC) FROM (SELECT * FROM page ORDER BY id DESC LIMIT 50) p),'[]'),
   'nextCursor',CASE WHEN count(*)>50 THEN (array_agg(id ORDER BY id DESC))[50] END) INTO result FROM page;
  RETURN result;
 ELSIF mode='report' THEN
  -- Activity by accounting date, with cumulative outstanding balances through the end date.
  WITH posted AS (
    SELECT i.template_id, e.*, v.definition->>'recognition' AS recognition,
     CASE WHEN from_day IS NULL OR e.day>=from_day THEN 1 ELSE 0 END AS in_period
    FROM finance.service_events e JOIN finance.payment_approval_requests q ON q.id=e.request_id
    JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,q.journal_id) AND j.source_document_id=e.workflow_id::text
    JOIN travel.service_invoices i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.invoice_id)
    JOIN config.service_versions v ON (v.tenant_id,v.company_id,v.template_id,v.revision)=(t,c,i.template_id,i.template_revision)
    WHERE (e.tenant_id,e.company_id)=(t,c) AND q.state='posted' AND (to_day IS NULL OR e.day<=to_day))
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(row_data ORDER BY row_data->>'name'),'[]')) INTO result FROM (
    SELECT jsonb_build_object('id',s.id,'name',s.name,'count',count(*) FILTER(WHERE p.kind='invoice' AND in_period=1),
     'sale',coalesce(sum(in_period*sale),0)::text,'tax',coalesce(sum(in_period*tax),0)::text,
     'cost',coalesce(sum(in_period*cost),0)::text,'margin',coalesce(sum(in_period*(sale-cost)),0)::text,
     'income',coalesce(sum(in_period*(CASE WHEN recognition='fee' THEN sale-cost ELSE sale END)),0)::text,
     'received',coalesce(sum(in_period*received),0)::text,'paid',coalesce(sum(in_period*paid),0)::text,
     'due',coalesce(sum(sale+tax-received),0)::text,'payable',coalesce(sum(cost-paid),0)::text) AS row_data
    FROM config.service_templates s LEFT JOIN posted p ON p.template_id=s.id
    WHERE (s.tenant_id,s.company_id)=(t,c) GROUP BY s.id,s.name) totals;
  RETURN result;
 END IF;
 RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514';
END $$;

CREATE FUNCTION finance.service_check_mapping(t uuid,c uuid,currency text,def jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE k text; category text; aid uuid;
BEGIN
 IF def->>'recognition' IS NULL OR def->>'recognition' NOT IN ('gross','fee')
 OR (def->>'recognition'='fee' AND (def#>>'{accounts,payable}' IS NULL OR def#>>'{accounts,cost}' IS NOT NULL))
 OR (def->>'recognition'='gross' AND (def#>>'{accounts,payable}' IS NULL)<>(def#>>'{accounts,cost}' IS NULL))
 OR def#>>'{accounts,payable}'=def#>>'{accounts,tax}'
 THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 FOR k,category IN SELECT * FROM (VALUES ('receivable','asset'),('income','income'),('cost','expense'),('payable','liability'),('tax','liability')) x LOOP
  aid:=(def->'accounts'->>k)::uuid;
  IF aid IS NULL AND k NOT IN ('receivable','income') THEN CONTINUE; END IF;
  IF NOT EXISTS(SELECT FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,aid)
   AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account AND NOT a.is_contra
   AND (a.currency_code IS NULL OR a.currency_code=currency) AND a.classification::text=category
   AND coalesce(a.account_subtype::text,'') NOT IN ('cash_in_hand','petty_cash','bank_account'))
  THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION finance.service_line(aid uuid,category text,signed_amount numeric,currency text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
BEGIN
 IF signed_amount=0 THEN RETURN '[]'; END IF;
 IF aid IS NULL OR signed_amount IS NULL OR abs(signed_amount)>9999999999999999.9999
 THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_array(jsonb_build_object('accountId',aid,'classification',category,'currency',currency,
   'direction',CASE WHEN signed_amount>0 THEN 'debit' ELSE 'credit' END,'amount',abs(signed_amount)::numeric(20,4)::text));
END $$;
CREATE FUNCTION finance.service_write(subject text,aal text,correlation text,action_name text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='5s' AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 currency text; op uuid:=(input->>'operationId')::uuid; proof text:=accounting.journal_effect_digest(jsonb_build_array(action_name,input));
 prior finance.service_commands%ROWTYPE; v config.service_versions%ROWTYPE; s config.service_templates%ROWTYPE;
 doc travel.service_invoices%ROWTYPE; b finance.service_balances%ROWTYPE;
 tid uuid:=(input->>'templateId')::uuid; did uuid:=(input->>'documentId')::uuid; day_value date:=(input->>'date')::date;
 definition jsonb; maps jsonb; field jsonb; answer text; party text; party_name text; part jsonb;
 sale numeric:=0; cost numeric:=0; tax numeric:=0; received numeric:=0; paid numeric:=0; fee boolean;
 kind_value text; total numeric:=0; lines jsonb:='[]'; draft jsonb; label text; submit boolean:=true;
 created jsonb; work uuid; req uuid; result jsonb; sequence_no bigint; invoice_year text;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level()<>'company' OR aal IS DISTINCT FROM 'aal2'
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
   OR (action_name='template' AND NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage'))
   OR (action_name<>'template' AND (NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')))
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF op IS NULL OR action_name NOT IN ('template','invoice','activity') THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM accounting.lock_journal_company(t,c,true);
 SELECT base_currency INTO STRICT currency FROM platform.companies WHERE (tenant_id,id)=(t,c);
 SELECT * INTO prior FROM finance.service_commands WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
 IF FOUND THEN
  IF prior.fingerprint<>proof THEN RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 IF action_name='template' THEN
  PERFORM finance.service_check_mapping(t,c,currency,input);
  IF (input->>'active')::boolean AND NOT finance.payment_approval_active() AND (
    input#>>'{route,primaryId}' IS NULL OR input#>>'{route,fallbackId}' IS NULL
    OR input#>>'{route,primaryId}'=input#>>'{route,fallbackId}'
    OR finance.approval_candidate_subject(t,c,(input#>>'{route,primaryId}')::uuid,'journal') IS NULL
    OR finance.approval_candidate_subject(t,c,(input#>>'{route,fallbackId}')::uuid,'journal') IS NULL)
  THEN RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
  tid:=(input->>'id')::uuid;
  IF EXISTS(SELECT FROM config.service_templates x WHERE (x.tenant_id,x.company_id)=(t,c) AND x.id IS DISTINCT FROM tid
    AND (x.prefix=input->>'prefix' OR lower(x.name)=lower(input->>'name')))
  THEN RAISE EXCEPTION 'SERVICE_DUPLICATE' USING ERRCODE='23505'; END IF;
  IF tid IS NULL AND (input->>'expectedRevision')::int=0 THEN
   tid:=accounting.journal_uuid_v7();
   INSERT INTO config.service_templates VALUES(tid,t,c,input->>'prefix',input->>'name',1) RETURNING * INTO s;
  ELSE
   UPDATE config.service_templates SET name=input->>'name',revision=revision+1
    WHERE (tenant_id,company_id,id,prefix,revision)=(t,c,tid,input->>'prefix',(input->>'expectedRevision')::int) RETURNING * INTO s;
   IF NOT FOUND THEN RAISE EXCEPTION 'SERVICE_CHANGED' USING ERRCODE='23514'; END IF;
  END IF;
  definition:=(input-'operationId'-'expectedRevision')||jsonb_build_object('id',tid,'revision',s.revision);
  INSERT INTO config.service_versions(id,tenant_id,company_id,template_id,revision,definition,author_id)
    VALUES(accounting.journal_uuid_v7(),t,c,tid,s.revision,definition,actor);
  result:=jsonb_build_object('id',tid,'revision',s.revision);
 ELSE
  IF did IS NOT NULL THEN
   SELECT * INTO b FROM finance.service_balances x WHERE (x.tenant_id,x.company_id,x.id)=(t,c,did);
   IF NOT FOUND THEN RAISE EXCEPTION 'SERVICE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
   IF b.pending THEN RAISE EXCEPTION 'SERVICE_PENDING' USING ERRCODE='23514'; END IF;
  END IF;
  IF action_name='invoice' THEN
   SELECT * INTO s FROM config.service_templates WHERE (tenant_id,company_id,id,revision)=(t,c,tid,(input->>'templateRevision')::int);
   IF NOT FOUND OR (did IS NOT NULL AND (b.state NOT IN ('draft','rejected','withdrawn') OR b.template_id<>tid
     OR b.revision IS DISTINCT FROM (input->>'expectedRevision')::int)) THEN RAISE EXCEPTION 'SERVICE_CHANGED' USING ERRCODE='23514'; END IF;
   SELECT * INTO STRICT v FROM config.service_versions WHERE (tenant_id,company_id,template_id,revision)=(t,c,tid,s.revision);
   definition:=v.definition;
   IF (definition->>'active')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'SERVICE_CHANGED' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT FROM jsonb_object_keys(input->'values') k WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(definition->'fields') f WHERE f->>'key'=k))
   THEN RAISE EXCEPTION 'SERVICE_FIELDS_INVALID' USING ERRCODE='23514'; END IF;
   FOR field IN SELECT value FROM jsonb_array_elements(definition->'fields') LOOP
    answer:=nullif(btrim(input->'values'->>(field->>'key')),'');
    IF ((field->>'required')::boolean AND (answer IS NULL OR (field->>'type'='checkbox' AND answer<>'true')))
     OR (answer IS NOT NULL AND CASE field->>'type'
       WHEN 'choice' THEN NOT (field->'options' ? answer)
       WHEN 'checkbox' THEN answer NOT IN ('true','false')
       WHEN 'number' THEN answer !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$'
       WHEN 'date' THEN answer !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR to_char(answer::date,'YYYY-MM-DD')<>answer
       ELSE false END)
    THEN RAISE EXCEPTION 'SERVICE_FIELDS_INVALID' USING ERRCODE='23514'; END IF;
   END LOOP;
   FOREACH party IN ARRAY ARRAY['customer','supplier'] LOOP
    IF input->party->>'id' IS NOT NULL THEN
     SELECT name INTO party_name FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(input->party->>'id')::uuid)
      AND active AND ((party='customer' AND p.kind IN ('agent','direct')) OR (party='supplier' AND p.kind='supplier'));
     IF NOT FOUND THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_LOOKUP' USING ERRCODE='23514'; END IF;
     input:=jsonb_set(input,ARRAY[party,'name'],to_jsonb(party_name));
    END IF;
   END LOOP;
   SELECT sum((l->>'price')::numeric*(l->>'quantity')::numeric),sum((l->>'cost')::numeric*(l->>'quantity')::numeric),
      sum((l->>'tax')::numeric) INTO sale,cost,tax FROM jsonb_array_elements(input->'lines') l;
   IF sale IS NULL OR sale<=0 OR cost<0 OR tax<0 OR cost>0 AND input#>>'{supplier,name}' IS NULL
     OR (definition->>'recognition'='fee' AND cost>sale)
   THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
   IF did IS NULL THEN
    did:=accounting.journal_uuid_v7(); invoice_year:=to_char(day_value,'YYYY');
    SELECT count(*)+1 INTO sequence_no FROM travel.service_invoices i WHERE (i.tenant_id,i.company_id,i.template_id)=(t,c,tid)
      AND split_part(i.number,'-',2)=invoice_year;
    INSERT INTO travel.service_invoices VALUES(did,t,c,tid,s.revision,
     s.prefix||'-'||invoice_year||'-'||lpad(sequence_no::text,greatest(5,length(sequence_no::text)),'0'),1) RETURNING * INTO doc;
   ELSE
    IF split_part(b.number,'-',2)<>to_char(day_value,'YYYY') THEN RAISE EXCEPTION 'SERVICE_CHANGED' USING ERRCODE='23514'; END IF;
    UPDATE travel.service_invoices SET revision=revision+1,template_revision=s.revision WHERE (tenant_id,company_id,id)=(t,c,did) RETURNING * INTO doc;
   END IF;
   INSERT INTO travel.service_revisions(id,tenant_id,company_id,invoice_id,revision,draft,author_id)
    VALUES(accounting.journal_uuid_v7(),t,c,did,doc.revision,input,actor);
   kind_value:='invoice';submit:=coalesce((input->>'submit')::boolean,false);
  ELSE
   IF did IS NULL OR b.state<>'posted' OR day_value<b.day OR EXISTS(
     SELECT FROM finance.service_events e JOIN finance.payment_approval_requests q ON q.id=e.request_id
      WHERE (e.tenant_id,e.company_id,e.invoice_id)=(t,c,did) AND q.state='posted' AND e.day>day_value)
   THEN RAISE EXCEPTION 'SERVICE_CHANGED' USING ERRCODE='23514'; END IF;
   SELECT * INTO STRICT doc FROM travel.service_invoices WHERE (tenant_id,company_id,id)=(t,c,did);
   SELECT * INTO STRICT v FROM config.service_versions WHERE (tenant_id,company_id,template_id,revision)=(t,c,doc.template_id,doc.template_revision);
   definition:=v.definition;kind_value:=input->>'kind';
   IF kind_value='credit' THEN
    sale:=-(input->>'sale')::numeric;cost:=-(input->>'cost')::numeric;tax:=-(input->>'tax')::numeric;
    IF sale+cost+tax>=0 OR sale>0 OR cost>0 OR tax>0 OR -sale>b.sale OR -cost>b.cost OR -tax>b.tax
     OR (definition->>'recognition'='fee' AND b.sale+sale<b.cost+cost)
    THEN RAISE EXCEPTION 'SERVICE_LIMIT' USING ERRCODE='23514'; END IF;
   ELSE
    FOR part IN SELECT value FROM jsonb_array_elements(input->'payments') LOOP
     IF (part->>'amount')::numeric<=0 OR NOT EXISTS(SELECT FROM accounting.accounts a WHERE
       (a.tenant_id,a.company_id,a.id)=(t,c,(part->>'accountId')::uuid) AND accounting.contra_account_eligible(a,currency))
     THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
     total:=total+(part->>'amount')::numeric;
     lines:=lines||finance.service_line((part->>'accountId')::uuid,'asset',
       CASE WHEN kind_value IN ('collect','recover') THEN 1 ELSE -1 END*(part->>'amount')::numeric,currency);
    END LOOP;
    IF total<=0 OR NOT (CASE kind_value WHEN 'collect' THEN total<=b.due WHEN 'refund' THEN total<=-b.due
     WHEN 'pay' THEN total<=b.payable WHEN 'recover' THEN total<=-b.payable ELSE false END)
    THEN RAISE EXCEPTION 'SERVICE_LIMIT' USING ERRCODE='23514'; END IF;
    IF kind_value IN ('collect','refund') THEN received:=CASE WHEN kind_value='collect' THEN total ELSE -total END;
    ELSE paid:=CASE WHEN kind_value='pay' THEN total ELSE -total END; END IF;
   END IF;
  END IF;
  PERFORM finance.service_check_mapping(t,c,currency,definition);
  maps:=definition->'accounts'; fee:=definition->>'recognition'='fee';
  lines:=lines||finance.service_line((maps->>'receivable')::uuid,'asset',sale+tax-received,currency)
   ||finance.service_line((maps->>'income')::uuid,'income',CASE WHEN fee THEN cost-sale ELSE -sale END,currency)
   ||finance.service_line((maps->>'tax')::uuid,'liability',-tax,currency)
   ||finance.service_line((maps->>'cost')::uuid,'expense',CASE WHEN fee THEN 0 ELSE cost END,currency)
   ||finance.service_line((maps->>'payable')::uuid,'liability',paid-cost,currency);
  IF submit THEN
   label:=left(concat_ws(' · ',doc.number,definition->>'name',kind_value,input->>'reference'),500);
   draft:=jsonb_strip_nulls(jsonb_build_object('description',label,'accountingDate',day_value,'businessDate',day_value,
     'lines',lines,'backdateReason',input->>'backdateReason'));
   IF kind_value IN ('pay','refund') THEN
     IF jsonb_array_length(input->'payments')<>1 THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER' USING ERRCODE='23514'; END IF;
     party_name:=CASE WHEN kind_value='pay' THEN b.draft#>>'{supplier,name}' ELSE b.draft#>>'{customer,name}' END;
     draft:=jsonb_set(draft,'{lines,1,payee}',to_jsonb(party_name))||'{"voucherKind":"payment"}'::jsonb;
   END IF;
   created:=accounting.manage_journal_workflow(subject,aal,correlation,'create',NULL,
    jsonb_build_object('operationId',accounting.journal_uuid_v7(),'draft',draft));
   work:=(created#>>'{workflow,id}')::uuid;
   PERFORM accounting.manage_journal_workflow(subject,aal,correlation,'submit',work,
    jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',1));
   req:=finance.service_route(v,work,CASE WHEN kind_value IN ('pay','refund') THEN 'payment' ELSE 'journal' END);
   INSERT INTO finance.service_events VALUES(accounting.journal_uuid_v7(),t,c,did,doc.revision,kind_value,day_value,work,req,
    input-'values'-'lines'-'customer'-'supplier',sale,cost,tax,received,paid);
  END IF;
  result:=jsonb_strip_nulls(jsonb_build_object('id',did,'number',doc.number,'revision',doc.revision,'requestId',req));
 END IF;
 INSERT INTO finance.service_commands(id,tenant_id,company_id,actor_id,operation_id,fingerprint,result,action)
 VALUES(accounting.journal_uuid_v7(),t,c,actor,op,proof,result,action_name);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION finance.service_route(config.service_versions,uuid,text),finance.guard_service_workflow(),
 finance.service_summary(finance.service_balances),finance.service_check_mapping(uuid,uuid,text,jsonb),
 finance.service_line(uuid,text,numeric,text),finance.service_read(text,jsonb),finance.service_write(text,text,text,text,jsonb)
 FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION finance.service_read(text,jsonb),finance.service_write(text,text,text,text,jsonb) TO erp_app_runtime;

-- Decorate only tasks already returned by the existing scoped inbox. Include neither
-- custom field values nor party names in notifications.
CREATE FUNCTION finance.service_approval_inbox(subject text,requested uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 inbox jsonb:=finance.payment_approval_inbox(subject,requested); tasks jsonb;
BEGIN
 SELECT coalesce(jsonb_agg(CASE WHEN e.id IS NULL THEN entry ELSE entry ||
   jsonb_build_object('serviceReference',i.number||' · '||e.kind) END ORDER BY ordinal),'[]'::jsonb)
 INTO tasks FROM jsonb_array_elements(CASE WHEN requested IS NULL THEN inbox->'items'
   ELSE jsonb_build_array(inbox) END) WITH ORDINALITY AS visible(entry,ordinal)
 LEFT JOIN finance.service_events e ON (e.tenant_id,e.company_id,e.request_id)=(t,c,(entry->>'id')::uuid)
 LEFT JOIN travel.service_invoices i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.invoice_id);
 IF requested IS NULL THEN RETURN jsonb_set(inbox,'{items}',tasks); END IF;
 RETURN tasks->0;
END $$;
REVOKE ALL ON FUNCTION finance.service_approval_inbox(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.service_approval_inbox(text,uuid) TO erp_app_runtime;
COMMIT;
