BEGIN;
SET LOCAL lock_timeout='8s';

CREATE TABLE config.payment_approval_versions (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, revision int NOT NULL,
 rules jsonb NOT NULL CHECK (jsonb_typeof(rules)='array'),
 saved_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 saved_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,company_id,revision),
 CONSTRAINT payment_approval_company FOREIGN KEY (tenant_id,company_id)
   REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE finance.payment_approval_requests (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,
 policy_revision int NOT NULL, source_id uuid NOT NULL, source_version int NOT NULL,
 kind text NOT NULL CHECK(kind IN ('payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','awaiting_second','approved','posting_blocked','posted','rejected','withdrawn')),
 version int NOT NULL DEFAULT 1, digest varchar(64) NOT NULL, snapshot jsonb NOT NULL, route jsonb NOT NULL,
 submitted_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 submitted_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 fallback_at timestamptz(6) NOT NULL, final_by uuid,
 journal_id uuid, failure text,
 CONSTRAINT payment_approval_policy FOREIGN KEY (tenant_id,company_id,policy_revision)
   REFERENCES config.payment_approval_versions(tenant_id,company_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT payment_approval_source UNIQUE(tenant_id,company_id,source_id,source_version),
 CONSTRAINT payment_approval_scope UNIQUE(tenant_id,company_id,id)
);
CREATE INDEX payment_approval_inbox ON finance.payment_approval_requests(tenant_id,company_id,state,id);
CREATE TABLE finance.payment_approval_decisions (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, request_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 operation_id uuid NOT NULL, action text NOT NULL, reason text, digest varchar(64) NOT NULL,
 occurred_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT payment_approval_decision_request FOREIGN KEY (tenant_id,company_id,request_id)
   REFERENCES finance.payment_approval_requests(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT payment_approval_decision_once UNIQUE(tenant_id,company_id,actor_id,operation_id)
);
CREATE TABLE integration.payment_approval_emails (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, request_id uuid NOT NULL,
 recipient_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 stage text NOT NULL, state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed','captured','cancelled')),
 attempts int NOT NULL DEFAULT 0, due_at timestamptz(6) NOT NULL,
 lease uuid, lease_until timestamptz(6), provider_id text,
 CONSTRAINT payment_approval_email_request FOREIGN KEY (tenant_id,company_id,request_id)
   REFERENCES finance.payment_approval_requests(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT payment_approval_email_once UNIQUE(tenant_id,company_id,request_id,stage)
);
CREATE INDEX payment_approval_email_queue ON integration.payment_approval_emails(tenant_id,company_id,state,due_at,id);

DO $scope$
DECLARE owned_table regclass;
BEGIN
 FOREACH owned_table IN ARRAY ARRAY[
 'config.payment_approval_versions'::regclass,'finance.payment_approval_requests'::regclass,
 'finance.payment_approval_decisions'::regclass,'integration.payment_approval_emails'::regclass
 ] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',owned_table);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',owned_table);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',owned_table);
   EXECUTE format('CREATE POLICY payment_approval_owner_scope ON %s TO erp_migrator
     USING(platform.current_scope_level()=''company'' AND tenant_id=platform.current_tenant_id()
       AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL)
     WITH CHECK(platform.current_scope_level()=''company'' AND tenant_id=platform.current_tenant_id()
       AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL)',owned_table);
 END LOOP;
END $scope$;

CREATE FUNCTION finance.approval_candidate_subject(t uuid,c uuid,staff uuid,kind text)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT business.exception_staff(t,c,staff,
   ARRAY['accounting.ledger.read','accounting.journal.post'] ||
   CASE WHEN kind IN ('refund','supplier_payment','supplier_correction')
      THEN ARRAY['travel.ticketing.approve','travel.ticketing.post','travel.ticketing.cost','travel.ticketing.read']
      WHEN kind='supplier_bill' THEN ARRAY['accounting.journal.approve','travel.ticketing.cost','travel.ticketing.read']
      ELSE ARRAY['accounting.journal.approve'] END)
$$;

CREATE FUNCTION finance.approval_settings(subject text, aal text, input jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 cfg config.payment_approval_versions%ROWTYPE; rule jsonb; kind text; id uuid; version int; staff jsonb;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level()<>'company'
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,CASE WHEN input IS NULL THEN 'accounting.configuration.read' ELSE 'accounting.posting_config.manage' END)
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF input IS NOT NULL THEN
   IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
   PERFORM accounting.lock_journal_company(t,c,true);
 END IF;
 SELECT * INTO cfg FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1;
 version:=coalesce(cfg.revision,0);
 IF input IS NOT NULL THEN
   IF (input->>'expectedRevision')::int IS DISTINCT FROM version THEN
     RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
   IF jsonb_typeof(input->'rules') IS DISTINCT FROM 'array' OR jsonb_array_length(input->'rules')<>7
    OR (SELECT count(DISTINCT value->>'kind') FROM jsonb_array_elements(input->'rules'))<>7
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   FOR rule IN SELECT value FROM jsonb_array_elements(input->'rules') LOOP
     kind:=rule->>'kind';
     IF NOT (kind IN ('payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill'))
       OR rule->>'primaryId' IS NULL OR rule->>'fallbackId' IS NULL OR rule->>'primaryId'=rule->>'fallbackId'
       OR (rule->>'secondId' IS NULL)<>(rule->>'secondFrom' IS NULL)
       OR rule->>'secondId' IN (rule->>'primaryId',rule->>'fallbackId')
       OR coalesce((rule->>'secondFrom')::numeric,1)<=0
       OR coalesce((rule->>'escalateAfterHours')::int,0) NOT BETWEEN 1 AND 168
       OR jsonb_typeof(rule->'emailEnabled') IS DISTINCT FROM 'boolean'
     THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
     FOREACH id IN ARRAY ARRAY[(rule->>'primaryId')::uuid,(rule->>'fallbackId')::uuid,(rule->>'secondId')::uuid] LOOP
       IF id IS NOT NULL AND finance.approval_candidate_subject(t,c,id,kind) IS NULL THEN
         RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
     END LOOP;
   END LOOP;
   INSERT INTO config.payment_approval_versions(tenant_id,company_id,revision,rules,saved_by)
   VALUES(t,c,version+1,input->'rules',actor) RETURNING * INTO cfg;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'journal',caps.journal,'ticket',caps.ticket,'bill',caps.bill)
   ORDER BY u.name,u.id),'[]'::jsonb) INTO staff
 FROM business.calendar_staff(t,c,actor) u
 CROSS JOIN LATERAL (SELECT finance.approval_candidate_subject(t,c,u.id,'journal') IS NOT NULL AS journal,
   finance.approval_candidate_subject(t,c,u.id,'supplier_bill') IS NOT NULL AS bill,
   finance.approval_candidate_subject(t,c,u.id,'refund') IS NOT NULL AS ticket) caps
 WHERE caps.journal OR caps.ticket;
 RETURN jsonb_build_object('revision',coalesce(cfg.revision,0),'rules',coalesce(cfg.rules,'[]'::jsonb),
  'currency',(SELECT cp.base_currency FROM platform.companies cp WHERE (cp.tenant_id,cp.id)=(t,c)),'staff',staff);
END $$;
CREATE FUNCTION finance.payment_approval_email(subject text,operation text,input jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();actor uuid:=platform.current_actor_id();
 delivery integration.payment_approval_emails%ROWTYPE; destination text; outcome text:=input->>'outcome'; target_kind text;
 updated int;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF platform.current_scope_level()<>'company' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
   THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF operation='finish' THEN
   IF outcome IS NULL OR outcome NOT IN ('sent','captured','failed','retry') THEN
     RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   UPDATE integration.payment_approval_emails
    SET state=CASE WHEN outcome='retry' THEN CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END ELSE outcome END,
        lease=NULL,lease_until=NULL,
        due_at=CASE WHEN outcome='retry' THEN clock_timestamp()+make_interval(mins=>attempts*2) ELSE due_at END,
        provider_id=CASE WHEN outcome='sent' THEN left(input->>'providerId',180) END
   WHERE (tenant_id,company_id,id,lease,state)=(t,c,(input->>'id')::uuid,(input->>'lease')::uuid,'pending')
     AND lease_until>clock_timestamp();
   GET DIAGNOSTICS updated=ROW_COUNT;
   RETURN jsonb_build_object('updated',updated=1);
 END IF;
 IF operation<>'claim' THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 UPDATE integration.payment_approval_emails e SET state='failed',lease=NULL,lease_until=NULL
   WHERE (e.tenant_id,e.company_id,e.state)=(t,c,'pending') AND e.attempts>=5 AND e.lease_until<=clock_timestamp();
 SELECT e.* INTO delivery FROM integration.payment_approval_emails e
 JOIN finance.payment_approval_requests q ON (q.tenant_id,q.company_id,q.id)=(e.tenant_id,e.company_id,e.request_id)
 WHERE (e.tenant_id,e.company_id,e.state)=(t,c,'pending') AND e.attempts<5
   AND (e.lease_until IS NULL OR e.lease_until<=clock_timestamp())
   AND (e.due_at<=clock_timestamp() OR (e.stage='fallback' AND EXISTS(
     SELECT FROM integration.payment_approval_emails p
     WHERE (p.tenant_id,p.company_id,p.request_id,p.stage,p.state)=(t,c,q.id,'primary','failed'))))
   AND ((q.state='awaiting_second' AND e.stage='second') OR (q.state='pending' AND e.stage IN ('primary','fallback')))
 ORDER BY e.due_at,e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT kind INTO STRICT target_kind FROM finance.payment_approval_requests WHERE (tenant_id,company_id,id)=(t,c,delivery.request_id);
 SELECT u.email INTO destination FROM business.calendar_staff(t,c,actor) u
 WHERE u.id=delivery.recipient_id AND finance.approval_candidate_subject(t,c,u.id,target_kind) IS NOT NULL;
 IF destination IS NULL THEN
   UPDATE integration.payment_approval_emails SET state='failed',lease=NULL,lease_until=NULL WHERE id=delivery.id;
   RETURN NULL;
 END IF;
 UPDATE integration.payment_approval_emails SET attempts=attempts+1,lease=accounting.journal_uuid_v7(),
   lease_until=clock_timestamp()+interval '3 minutes' WHERE id=delivery.id RETURNING * INTO delivery;
 RETURN jsonb_build_object('id',delivery.id,'requestId',delivery.request_id,'recipient',destination,
   'lease',delivery.lease,'leaseExpiresAt',delivery.lease_until,'attempt',delivery.attempts);
END $$;




CREATE FUNCTION finance.payment_approval_active()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM config.payment_approval_versions
 WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id()))
$$;

CREATE FUNCTION finance.approval_snapshot(kind text, source uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 w accounting.journal_workflows%ROWTYPE; rev accounting.journal_workflow_revisions%ROWTYPE;
 d travel.ticket_documents%ROWTYPE; r travel.ticket_refund_revisions%ROWTYPE;
 cmd jsonb; resolved record; prepared jsonb; breakdown jsonb; ref text; lines jsonb;
 base_total numeric; maker uuid; source_version int;
BEGIN
 IF kind='refund' THEN
   SELECT * INTO STRICT r FROM travel.ticket_refund_revisions
     WHERE (tenant_id,company_id,refund_id)=(t,c,source) ORDER BY revision DESC LIMIT 1;
   SELECT actor_id INTO STRICT maker FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,id)=(t,c,source);
   prepared:=travel.refund_review(r); cmd:=prepared->'command'; source_version:=r.revision;
   breakdown:=jsonb_build_object('amountAgainstDue',prepared#>>'{breakdown,dueOffset}',
     'cashPayout',prepared#>>'{breakdown,payout}','airlinePenalty',r.draft#>>'{pricing,airlinePenalty}',
     'agencyFee',r.draft#>>'{pricing,agencyFee}','penaltyBearer',r.draft#>>'{pricing,penaltyBearer}');
 ELSIF kind IN ('supplier_payment','supplier_correction') THEN
   SELECT doc.* INTO STRICT d FROM travel.ticket_documents doc
     WHERE (doc.tenant_id,doc.company_id,doc.id)=(t,c,source) AND doc.kind=approval_snapshot.kind;
   SELECT dr.draft INTO STRICT prepared FROM travel.ticket_revisions dr
     WHERE (dr.tenant_id,dr.company_id,dr.document_id,dr.revision)=(t,c,d.id,d.revision);
   prepared:=travel.ticket_prepare(d,prepared); cmd:=prepared->'command'; maker:=d.prepared_by; source_version:=d.version;
   ref:=coalesce(d.document_number,cmd->>'description');
 ELSE
   SELECT * INTO STRICT w FROM accounting.journal_workflows WHERE (tenant_id,company_id,id)=(t,c,source);
   SELECT * INTO STRICT rev FROM accounting.journal_workflow_revisions
     WHERE (tenant_id,company_id,workflow_id,revision)=(t,c,w.id,w.revision);
   cmd:=accounting.manual_journal_command(w,rev.draft); maker:=rev.prepared_by_id; source_version:=w.version;
 END IF;
 SELECT * INTO STRICT resolved FROM accounting.review_journal_effect(cmd);
 IF resolved.issue IS NOT NULL OR resolved.effect_hash IS NULL THEN
   RAISE EXCEPTION '%' ,coalesce(resolved.issue,'PAYMENT_APPROVAL_EFFECT_MISSING') USING ERRCODE='23514';
 END IF;
 SELECT sum((line->>'base_debit')::numeric),jsonb_agg(jsonb_build_object('accountCode',a.code,'accountName',a.name,
    'debit',line->>'base_debit','credit',line->>'base_credit') ORDER BY position)
 INTO base_total,lines
 FROM jsonb_array_elements(resolved.effect->'lines') WITH ORDINALITY AS x(line,position)
 JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(line->>'account_id')::uuid);
 IF lines IS NULL OR base_total<=0 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_EFFECT_MISSING' USING ERRCODE='23514'; END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object('amount',base_total::text,'currency',resolved.effect->>'baseCurrency',
  'digest',resolved.effect_hash,'requestHash',accounting.journal_request_hash(cmd),'maker',maker,'sourceVersion',source_version,
  'date',cmd->>'accountingDate','reference',coalesce(ref,cmd->>'description',''),'lines',lines,'refund',breakdown));
END $$;

CREATE FUNCTION finance.approval_enqueue(request finance.payment_approval_requests, reviewer uuid, phase text, deadline timestamptz)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 INSERT INTO integration.payment_approval_emails(id,tenant_id,company_id,request_id,recipient_id,stage,due_at)
 SELECT accounting.journal_uuid_v7(),request.tenant_id,request.company_id,request.id,reviewer,phase,deadline
 WHERE coalesce((request.route->>'emailEnabled')::boolean,false) AND reviewer IS NOT NULL AND reviewer<>request.submitted_by
 ON CONFLICT ON CONSTRAINT payment_approval_email_once DO NOTHING
$$;

CREATE FUNCTION finance.route_payment_approval(kind text, source uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 cfg config.payment_approval_versions%ROWTYPE; route jsonb; snap jsonb; task finance.payment_approval_requests%ROWTYPE;
 maker uuid; first_id uuid; backup_id uuid; second_id uuid; deadline timestamptz;
BEGIN
 SELECT * INTO cfg FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR kind IS NULL THEN RETURN; END IF;
 SELECT value INTO STRICT route FROM jsonb_array_elements(cfg.rules) WHERE value->>'kind'=route_payment_approval.kind;
 snap:=finance.approval_snapshot(kind,source);
 maker:=(snap->>'maker')::uuid; first_id:=(route->>'primaryId')::uuid; backup_id:=(route->>'fallbackId')::uuid;
 IF first_id=maker OR finance.approval_candidate_subject(t,c,first_id,kind) IS NULL THEN first_id:=backup_id; END IF;
 IF first_id=maker OR finance.approval_candidate_subject(t,c,first_id,kind) IS NULL THEN
   RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
 IF (snap->>'amount')::numeric >= (route->>'secondFrom')::numeric THEN
   second_id:=(route->>'secondId')::uuid;
   IF second_id=maker OR finance.approval_candidate_subject(t,c,second_id,kind) IS NULL THEN
     RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
 END IF;
 route:=route||jsonb_build_object('primaryId',first_id,'secondId',second_id);
 deadline:=clock_timestamp()+make_interval(hours=>(route->>'escalateAfterHours')::int);
 INSERT INTO finance.payment_approval_requests(id,tenant_id,company_id,policy_revision,source_id,source_version,kind,
    digest,snapshot,route,submitted_by,fallback_at)
 VALUES(accounting.journal_uuid_v7(),t,c,cfg.revision,source,(snap->>'sourceVersion')::int,kind,snap->>'digest',snap,route,maker,deadline)
 RETURNING * INTO task;
 PERFORM finance.approval_enqueue(task,first_id,'primary',clock_timestamp());
 IF backup_id<>first_id THEN PERFORM finance.approval_enqueue(task,backup_id,'fallback',deadline); END IF;
END $$;

CREATE FUNCTION finance.track_payment_submission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source uuid; category text; current_status text:=NEW.status::text;
BEGIN
 IF NOT finance.payment_approval_active() THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='journal_workflows' THEN
   source:=NEW.id;
   IF current_status='submitted' AND OLD.status<>'submitted' THEN
     SELECT CASE WHEN NEW.kind='reverse' THEN 'journal' ELSE coalesce(r.draft->>'voucherKind','journal') END INTO category
     FROM accounting.journal_workflow_revisions r
     WHERE (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(NEW.tenant_id,NEW.company_id,NEW.id,NEW.revision);
     IF EXISTS(SELECT FROM finance.payment_approval_invoices WHERE (tenant_id,company_id,workflow_id)=(NEW.tenant_id,NEW.company_id,source)) THEN category:='supplier_bill'; END IF;
     IF category<>'receive' THEN PERFORM finance.route_payment_approval(category,source); END IF;
   END IF;
 ELSIF TG_TABLE_NAME='ticket_documents' THEN
   IF NEW.kind NOT IN ('supplier_payment','supplier_correction') THEN RETURN NEW; END IF;
   source:=NEW.id;
   IF current_status='submitted' AND OLD.status<>'submitted' THEN PERFORM finance.route_payment_approval(NEW.kind::text,source); END IF;
 ELSE
   source:=NEW.refund_id;
   IF current_status='submitted' THEN PERFORM finance.route_payment_approval('refund',source); END IF;
 END IF;
 IF current_status IN ('draft','rejected','cancelled','discarded') THEN
   UPDATE finance.payment_approval_requests SET state='withdrawn',version=version+1
    WHERE (tenant_id,company_id,source_id)=(NEW.tenant_id,NEW.company_id,source)
      AND state IN ('pending','awaiting_second','approved','posting_blocked');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_approval_journal_submission AFTER UPDATE OF status ON accounting.journal_workflows
 FOR EACH ROW EXECUTE FUNCTION finance.track_payment_submission();
CREATE TRIGGER payment_approval_supplier_submission AFTER UPDATE OF status ON travel.ticket_documents
 FOR EACH ROW EXECUTE FUNCTION finance.track_payment_submission();
CREATE TRIGGER payment_approval_refund_submission AFTER INSERT ON travel.ticket_refund_revisions
 FOR EACH ROW EXECUTE FUNCTION finance.track_payment_submission();

CREATE FUNCTION finance.assert_payment_approval(t uuid,c uuid,command jsonb,proof accounting.posting_authorizations)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE category text:=command->>'sourceDocumentType';
BEGIN
 IF NOT finance.payment_approval_active() OR
   NOT (category IN ('journal_workflow','payment_voucher','contra_voucher','supplier_payment','supplier_correction','ticket_refund')
       OR proof.voucher_invoice_id IS NOT NULL OR command->>'kind'='reverse') THEN RETURN; END IF;
 IF proof.approved_by_id IS NULL OR NOT EXISTS (
   SELECT 1 FROM finance.payment_approval_requests q
   WHERE (q.tenant_id,q.company_id)=(t,c) AND q.source_id::text=command->>'sourceDocumentId'
      AND q.state='approved' AND q.final_by=proof.approved_by_id AND q.digest=proof.effect_hash
      AND q.snapshot->>'requestHash'=proof.request_hash
 ) THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
END $$;

DO $engine$
DECLARE fn text; needle constant text:='SELECT * INTO STRICT resolved FROM accounting.resolve_journal_effect(command,j);';
BEGIN
 SELECT pg_get_functiondef('accounting.post_journal(text,text,jsonb)'::regprocedure) INTO fn;
 IF array_length(string_to_array(fn,needle),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected accounting gateway'; END IF;
 fn:=replace(fn,needle,'PERFORM finance.assert_payment_approval(t,c,command,approval); '||needle);
 fn:=replace(fn,'OR (approval.ticket_sale_policy_id IS DISTINCT FROM resolved.resolved_policy_id'||chr(10)||
 '        AND approval.voucher_rule_id IS NULL)'||chr(10)||'      OR approval.approved_by_id IS NOT NULL OR approval.voucher_invoice_id IS NOT NULL',
 'OR (approval.approved_by_id IS NULL AND approval.ticket_sale_policy_id IS DISTINCT FROM resolved.resolved_policy_id AND approval.voucher_rule_id IS NULL)'||chr(10)||
 '      OR (approval.approved_by_id IS NOT NULL AND (NOT finance.payment_approval_active() OR NOT EXISTS (SELECT 1 FROM finance.payment_approval_requests p WHERE (p.tenant_id,p.company_id,p.state)=(t,c,''approved'') AND p.source_id::text=command->>''sourceDocumentId'' AND p.final_by=approval.approved_by_id AND p.digest=approval.effect_hash)))');
 IF position('OR approval.approved_by_id IS NOT NULL OR approval.voucher_invoice_id IS NOT NULL' in fn)>0 THEN
   RAISE EXCEPTION 'Unexpected owner authority gateway';
 END IF;
 EXECUTE fn;
END $engine$;
CREATE FUNCTION finance.prevent_unrouted_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source uuid; kind text;
BEGIN
 IF NEW.status<>'approved' OR NOT finance.payment_approval_active() THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='journal_workflows' THEN
   source:=NEW.id;
   SELECT CASE WHEN NEW.kind='reverse' THEN 'journal' ELSE coalesce(r.draft->>'voucherKind','journal') END INTO kind
     FROM accounting.journal_workflow_revisions r
     WHERE (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(NEW.tenant_id,NEW.company_id,NEW.id,NEW.revision);
   IF kind='receive' THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='ticket_documents' THEN
   IF NEW.kind NOT IN ('supplier_payment','supplier_correction') THEN RETURN NEW; END IF;
   source:=NEW.id;
 ELSE
   source:=NEW.refund_id;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM finance.payment_approval_requests
     WHERE (tenant_id,company_id,source_id,state,final_by)=(NEW.tenant_id,NEW.company_id,source,'approved',platform.current_actor_id()))
 THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER routed_journal_approval BEFORE UPDATE OF status ON accounting.journal_workflows
 FOR EACH ROW WHEN (NEW.status='approved' AND OLD.status='submitted') EXECUTE FUNCTION finance.prevent_unrouted_approval();
CREATE TRIGGER routed_supplier_approval BEFORE UPDATE OF status ON travel.ticket_documents
 FOR EACH ROW WHEN (NEW.status='approved' AND OLD.status='submitted') EXECUTE FUNCTION finance.prevent_unrouted_approval();
CREATE TRIGGER routed_refund_approval BEFORE INSERT ON travel.ticket_refund_revisions
 FOR EACH ROW WHEN (NEW.status='approved') EXECUTE FUNCTION finance.prevent_unrouted_approval();

CREATE FUNCTION finance.approval_task_view(task finance.payment_approval_requests, actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',task.id,'sourceId',task.source_id,'kind',task.kind,'version',task.version,
  'state',task.state,'currency',task.snapshot->>'currency','amount',task.snapshot->>'amount','submittedAt',task.submitted_at,
  'fallbackAt',task.fallback_at,'maker',coalesce(business.exception_staff(task.tenant_id,task.company_id,task.submitted_by,ARRAY[]::text[]),'Preparer'),
  'journalId',task.journal_id,
  'needsDecision',actor<>task.submitted_by AND CASE task.state
    WHEN 'awaiting_second' THEN actor=(task.route->>'secondId')::uuid
    WHEN 'posting_blocked' THEN task.final_by=actor
    WHEN 'pending' THEN actor=(task.route->>'primaryId')::uuid OR (
     actor=(task.route->>'fallbackId')::uuid AND actor IS DISTINCT FROM (task.route->>'secondId')::uuid
     AND (task.fallback_at<=statement_timestamp() OR EXISTS(SELECT 1 FROM integration.payment_approval_emails
       WHERE (tenant_id,company_id,request_id,stage,state)=(task.tenant_id,task.company_id,task.id,'primary','failed'))))
    ELSE false END,
  'mailState',CASE WHEN NOT (task.route->>'emailEnabled')::boolean THEN 'disabled'
    ELSE coalesce((SELECT e.state FROM integration.payment_approval_emails e
      WHERE (e.tenant_id,e.company_id,e.request_id,e.stage)=(task.tenant_id,task.company_id,task.id,
         CASE WHEN task.state='awaiting_second' THEN 'second' ELSE 'primary' END)),'pending') END)
$$;

CREATE FUNCTION finance.approval_task_scoped(task finance.payment_approval_requests, t uuid,c uuid,actor uuid,subject text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT (task.tenant_id,task.company_id)=(t,c) AND (
   task.submitted_by=actor OR actor IN ((task.route->>'primaryId')::uuid,(task.route->>'fallbackId')::uuid,(task.route->>'secondId')::uuid))
 AND (task.kind NOT IN ('supplier_payment','supplier_correction','refund','supplier_bill') OR (
   accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
   AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
   AND (task.kind<>'refund' OR travel.refund_can_read(t,c,task.source_id,subject))))
$$;

CREATE FUNCTION finance.payment_approval_inbox(subject text, requested uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();actor uuid:=platform.current_actor_id();
 task finance.payment_approval_requests%ROWTYPE;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF platform.current_scope_level()<>'company' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
   THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF requested IS NULL THEN
   RETURN jsonb_build_object('active',finance.payment_approval_active(),'items',coalesce((
     SELECT jsonb_agg(summary ORDER BY priority,id DESC) FROM (
       SELECT finance.approval_task_view(q,actor) AS summary,q.id,
        CASE WHEN q.state IN ('pending','awaiting_second','posting_blocked') THEN 0 ELSE 1 END AS priority
       FROM finance.payment_approval_requests q WHERE finance.approval_task_scoped(q,t,c,actor,subject)
       ORDER BY priority,q.id DESC LIMIT 100
     ) visible),'[]'::jsonb));
 END IF;
 SELECT * INTO task FROM finance.payment_approval_requests q WHERE q.id=requested AND finance.approval_task_scoped(q,t,c,actor,subject);
 IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN finance.approval_task_view(task,actor)||jsonb_build_object('digest',task.digest,'date',task.snapshot->>'date',
   'reference',task.snapshot->>'reference','lines',task.snapshot->'lines','refund',task.snapshot->'refund','reason',task.failure,
   'events',coalesce((SELECT jsonb_agg(jsonb_build_object('at',e.occurred_at,'name',coalesce(business.exception_staff(t,c,e.actor_id,ARRAY[]::text[]),'Reviewer'),'action',e.action,'reason',e.reason)
      ORDER BY e.id) FROM finance.payment_approval_decisions e
      WHERE (e.tenant_id,e.company_id,e.request_id)=(t,c,task.id)),'[]'::jsonb));
END $$;

CREATE FUNCTION finance.decide_payment_approval(subject text,aal text,correlation text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();actor uuid:=platform.current_actor_id();
 task finance.payment_approval_requests%ROWTYPE; prior finance.payment_approval_decisions%ROWTYPE;
 op uuid:=(input->>'operationId')::uuid; decision text:=input->>'decision'; reason text:=nullif(btrim(input->>'reason'),'');
 input_digest text:=accounting.journal_effect_digest(input); snap jsonb; source_op uuid; source_version int;
 result jsonb; checked jsonb; submitted_revision int; workflow_version int; journal uuid; err text; scope_view jsonb;
 ticket boolean;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF platform.current_scope_level()<>'company' OR aal IS DISTINCT FROM 'aal2' OR NOT accounting.journal_company_scope(t,c)
   THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
 IF op IS NULL OR decision IS NULL OR decision NOT IN ('approve','reject','retry') OR coalesce(length(btrim(correlation)),0) NOT BETWEEN 1 AND 128
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM accounting.lock_journal_company(t,c,true);
 SELECT * INTO task FROM finance.payment_approval_requests q
  WHERE q.id=requested AND finance.approval_task_scoped(q,t,c,actor,subject) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF actor=task.submitted_by OR finance.approval_candidate_subject(t,c,actor,task.kind) IS NULL
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
   THEN RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM finance.payment_approval_decisions
  WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
 IF FOUND THEN
   IF prior.request_id<>requested OR prior.digest<>input_digest THEN
     RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
   RETURN finance.payment_approval_inbox(subject,requested);
 END IF;
 IF (input->>'expectedVersion')::int IS DISTINCT FROM task.version OR input->>'digest' IS DISTINCT FROM task.digest
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;
 IF NOT (finance.approval_task_view(task,actor)->>'needsDecision')::boolean OR
    (decision='retry')<>(task.state='posting_blocked')
 THEN RAISE EXCEPTION 'PAYMENT_APPROVER_INELIGIBLE' USING ERRCODE='42501'; END IF;
 IF decision='reject' AND coalesce(length(reason),0) NOT BETWEEN 10 AND 500
   THEN RAISE EXCEPTION 'WORKFLOW_REASON_REQUIRED' USING ERRCODE='23514'; END IF;

 ticket:=task.kind IN ('supplier_payment','supplier_correction','refund');
 IF decision<>'reject' THEN
   snap:=finance.approval_snapshot(task.kind,task.source_id);
   IF snap->>'digest' IS DISTINCT FROM task.digest OR snap->>'requestHash' IS DISTINCT FROM task.snapshot->>'requestHash'
     OR (decision<>'retry' AND (snap->>'sourceVersion')::int IS DISTINCT FROM task.source_version)
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;
 END IF;
 INSERT INTO finance.payment_approval_decisions(id,tenant_id,company_id,request_id,actor_id,operation_id,action,reason,digest)
 VALUES(accounting.journal_uuid_v7(),t,c,task.id,actor,op,decision,reason,input_digest);

 IF decision='reject' THEN
   UPDATE finance.payment_approval_requests SET state='rejected',version=version+1,failure=reason WHERE id=task.id;
   IF NOT ticket THEN
     PERFORM accounting.manage_journal_workflow(subject,aal,correlation,'reject',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',task.source_version,'reason',reason));
   END IF;
   RETURN finance.payment_approval_inbox(subject,requested);
 END IF;
 IF task.state='pending' AND task.route->>'secondId' IS NOT NULL THEN
   UPDATE finance.payment_approval_requests SET state='awaiting_second',version=version+1 WHERE id=task.id RETURNING * INTO task;
   PERFORM finance.approval_enqueue(task,(task.route->>'secondId')::uuid,'second',clock_timestamp());
   RETURN finance.payment_approval_inbox(subject,requested);
 END IF;

 UPDATE finance.payment_approval_requests SET state='approved',version=version+1,final_by=actor,failure=NULL WHERE id=task.id;
 IF decision<>'retry' THEN
   IF task.kind='refund' THEN
     PERFORM travel.ticket_refund(subject,aal,correlation,'approve',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',task.source_version));
   ELSIF ticket THEN
     PERFORM travel.ticketing_write(subject,aal,correlation,'check',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',task.source_version));
     SELECT version,review_digest INTO STRICT workflow_version,err FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);
     PERFORM travel.ticketing_write(subject,aal,correlation,'approve',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',workflow_version,'digest',err,'executor','approver'));
   ELSE
     checked:=accounting.manage_journal_workflow(subject,aal,correlation,'review',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',task.source_version));
     SELECT s.revision,s.digest INTO STRICT submitted_revision,err FROM accounting.journal_workflow_reviews s
       WHERE (s.tenant_id,s.company_id,s.id)=(t,c,(checked->>'reviewId')::uuid);
     PERFORM accounting.manage_journal_workflow(subject,aal,correlation,'approve',task.source_id,
       jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',task.source_version,
        'reviewId',checked->>'reviewId','revision',submitted_revision,'expectedDigest',err,'executor','approver'));
   END IF;
 END IF;
 BEGIN
   PERFORM set_config('app.verified_aal',aal,true);
   source_op:=accounting.journal_uuid_v7();
   IF task.kind='refund' THEN
     SELECT revision INTO STRICT source_version FROM travel.ticket_refund_revisions
      WHERE (tenant_id,company_id,refund_id)=(t,c,task.source_id) ORDER BY revision DESC LIMIT 1;
     result:=travel.ticket_refund(subject,aal,correlation,'post',task.source_id,jsonb_build_object('operationId',source_op,'expectedVersion',source_version));
     journal:=(result->>'journalId')::uuid;
   ELSIF ticket THEN
     SELECT version INTO STRICT source_version FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);
     PERFORM travel.ticketing_write(subject,aal,correlation,'post',task.source_id,jsonb_build_object('operationId',source_op,'expectedVersion',source_version));
     SELECT journal_id INTO STRICT journal FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,task.source_id);
   ELSE
     SELECT version INTO STRICT source_version FROM accounting.journal_workflows WHERE (tenant_id,company_id,id)=(t,c,task.source_id);
     result:=accounting.manage_journal_workflow(subject,aal,correlation,'start_post',task.source_id,
       jsonb_build_object('operationId',source_op,'expectedVersion',source_version));
     IF result->'command' IS NULL OR result->'command'='null'::jsonb THEN RAISE EXCEPTION 'WORKFLOW_POSTING_UNRESOLVED' USING ERRCODE='23514'; END IF;
     result:=accounting.post_journal(subject,correlation,result->'command');
     journal:=(result->>'journalId')::uuid;
   END IF;
   IF journal IS NULL THEN RAISE EXCEPTION 'WORKFLOW_POSTING_UNRESOLVED' USING ERRCODE='23514'; END IF;
   SET CONSTRAINTS accounting.check_committed_journal IMMEDIATE;
   UPDATE finance.payment_approval_requests SET state='posted',journal_id=journal WHERE id=task.id;
 EXCEPTION WHEN check_violation OR insufficient_privilege OR unique_violation OR lock_not_available THEN
   GET STACKED DIAGNOSTICS err=MESSAGE_TEXT;
   UPDATE finance.payment_approval_requests SET state='posting_blocked',failure=CASE
      WHEN err IN ('POSTING_PERIOD_NOT_OPEN','JOURNAL_REVIEW_STALE','WORKFLOW_APPROVAL_INELIGIBLE','REFUND_REVIEW_REQUIRED','INSUFFICIENT_PERMISSIONS') THEN err
      ELSE 'PAYMENT_POSTING_BLOCKED' END WHERE id=task.id;
 END;
 RETURN finance.payment_approval_inbox(subject,requested);
END $$;

REVOKE ALL ON FUNCTION finance.approval_candidate_subject(uuid,uuid,uuid,text),finance.approval_snapshot(text,uuid),
 finance.approval_enqueue(finance.payment_approval_requests,uuid,text,timestamptz),finance.route_payment_approval(text,uuid),
 finance.track_payment_submission(),finance.prevent_unrouted_approval(),
 finance.assert_payment_approval(uuid,uuid,jsonb,accounting.posting_authorizations),
 finance.approval_task_view(finance.payment_approval_requests,uuid),
 finance.approval_task_scoped(finance.payment_approval_requests,uuid,uuid,uuid,text)
 FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON FUNCTION finance.payment_approval_active(),finance.approval_settings(text,text,jsonb),
 finance.payment_approval_inbox(text,uuid),finance.decide_payment_approval(text,text,text,uuid,jsonb),
 finance.payment_approval_email(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.payment_approval_active(),finance.approval_settings(text,text,jsonb),
 finance.payment_approval_inbox(text,uuid),finance.decide_payment_approval(text,text,text,uuid,jsonb),
 finance.payment_approval_email(text,text,jsonb) TO erp_app_runtime;
CREATE TABLE finance.payment_approval_invoices (
  tenant_id uuid NOT NULL, company_id uuid NOT NULL, workflow_id uuid NOT NULL,
  invoice_id uuid NOT NULL, invoice_revision int NOT NULL, prepared_by uuid NOT NULL,
  operation_id uuid NOT NULL, fingerprint varchar(64) NOT NULL,
  PRIMARY KEY (tenant_id,company_id,workflow_id),
  CONSTRAINT payment_approval_invoice_revision UNIQUE(tenant_id,company_id,invoice_id,invoice_revision),
  CONSTRAINT payment_approval_invoice_operation UNIQUE(tenant_id,company_id,prepared_by,operation_id),
  CONSTRAINT payment_approval_invoice_company FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX payment_approval_invoice_link ON finance.payment_approval_invoices(tenant_id,company_id,invoice_id);
ALTER TABLE finance.payment_approval_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.payment_approval_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_approval_invoice_scope ON finance.payment_approval_invoices TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id))
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON finance.payment_approval_invoices FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.prevent_pending_invoice_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT FROM finance.payment_approval_invoices v JOIN finance.payment_approval_requests q
   ON (q.tenant_id,q.company_id,q.source_id)=(v.tenant_id,v.company_id,v.workflow_id)
  WHERE (v.tenant_id,v.company_id,v.invoice_id)=(NEW.tenant_id,NEW.company_id,NEW.document_id)
    AND q.state IN ('pending','awaiting_second','approved','posting_blocked','posted'))
 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_CHANGED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER require_approved_invoice_revision BEFORE INSERT ON travel.commercial_voucher_revisions
 FOR EACH ROW EXECUTE FUNCTION finance.prevent_pending_invoice_revision();

CREATE FUNCTION finance.submit_invoice_for_approval(subject text,aal text,correlation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();actor uuid:=platform.current_actor_id();
 invoice jsonb:=input->'draft'; kind text:=invoice->>'kind'; day date:=(invoice->>'entryDate')::date;
 op uuid:=(input->>'operationId')::uuid; rule config.voucher_posting_rules%ROWTYPE; link finance.payment_approval_invoices%ROWTYPE;
 saved jsonb; journal_draft jsonb; created jsonb; work uuid; proof text:=accounting.journal_effect_digest(input);
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF platform.current_scope_level()<>'company' OR NOT finance.payment_approval_active()
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
   OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF op IS NULL OR kind IS NULL OR kind NOT IN ('hotel','incentive') OR day IS NULL THEN
   RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM accounting.lock_journal_company(t,c,true);
 SELECT * INTO link FROM finance.payment_approval_invoices
 WHERE (tenant_id,company_id,prepared_by,operation_id)=(t,c,actor,op);
 IF FOUND THEN
   IF link.fingerprint<>proof THEN RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
   RETURN jsonb_build_object('id',link.invoice_id,'workflowId',link.workflow_id);
 END IF;
 rule:=accounting.active_voucher_rule(subject,day);
 IF rule.id IS NULL OR NOT (kind=ANY(rule.kinds)) THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 saved:=travel.commercial_voucher(subject,correlation,'save',input-'backdateReason');
 journal_draft:=accounting.invoice_journal(saved,rule.accounts,input->>'backdateReason');
 created:=accounting.manage_journal_workflow(subject,aal,correlation,'create',NULL,
   jsonb_build_object('operationId',op,'draft',journal_draft));
 work:=(created#>>'{workflow,id}')::uuid;
 INSERT INTO finance.payment_approval_invoices(tenant_id,company_id,workflow_id,invoice_id,invoice_revision,prepared_by,operation_id,fingerprint)
 VALUES(t,c,work,(saved->>'id')::uuid,(saved->>'revision')::int,actor,op,proof);
 PERFORM accounting.manage_journal_workflow(subject,aal,correlation,'submit',work,
   jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',1));
 RETURN jsonb_build_object('id',saved->>'id','workflowId',work);
END $$;

CREATE OR REPLACE FUNCTION travel.voucher_posted_summary(t uuid,c uuid,summary jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT summary || coalesce((
   SELECT jsonb_build_object('workflowId',j.source_document_id,'status','posted','journalNumber',j.journal_number)
   FROM accounting.posting_authorizations a JOIN accounting.journal_entries j
     ON (j.tenant_id,j.company_id,j.authorization_id)=(a.tenant_id,a.company_id,a.id)
   WHERE (a.tenant_id,a.company_id,a.voucher_invoice_id)=(t,c,(summary->>'id')::uuid)
 ),(
   SELECT CASE WHEN q.state='posted' THEN jsonb_build_object('workflowId',v.workflow_id,'status','posted','journalNumber',j.journal_number)
      ELSE jsonb_build_object('approvalRequestId',q.id,'approvalState',q.state) END
   FROM finance.payment_approval_invoices v JOIN finance.payment_approval_requests q
     ON (q.tenant_id,q.company_id,q.source_id)=(v.tenant_id,v.company_id,v.workflow_id)
   LEFT JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,q.journal_id)
   WHERE (v.tenant_id,v.company_id,v.invoice_id)=(t,c,(summary->>'id')::uuid)
     AND q.state IN ('pending','awaiting_second','approved','posting_blocked','posted')
   ORDER BY v.invoice_revision DESC LIMIT 1
 ),'{}'::jsonb)
$$;

REVOKE ALL ON FUNCTION finance.prevent_pending_invoice_revision(),finance.submit_invoice_for_approval(text,text,text,jsonb) FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION finance.submit_invoice_for_approval(text,text,text,jsonb) TO erp_app_runtime;

COMMIT;
