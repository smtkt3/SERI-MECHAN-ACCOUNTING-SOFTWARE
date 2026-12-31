-- Agent management. New holds are opt-in. No financial rows, posting policy or roles are seeded.
CREATE TABLE travel.agent_reviews(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, agent_id uuid NOT NULL,
 version int NOT NULL CHECK(version>0), id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 command jsonb NOT NULL, rule text NOT NULL CHECK(rule IN ('open','overdue','suspended')),
 request jsonb,
 FOREIGN KEY(tenant_id,company_id,agent_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,company_id,agent_id,version), UNIQUE(tenant_id,company_id,actor,operation_id)
);
ALTER TABLE travel.agent_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.agent_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON travel.agent_reviews FROM PUBLIC,erp_app_runtime;
CREATE POLICY agent_company ON travel.agent_reviews TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id))
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER preserve_agent_history BEFORE UPDATE OR DELETE ON travel.agent_reviews
 FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION travel.agent_is_held(t uuid,c uuid,p uuid,rule text,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE rule WHEN 'suspended' THEN true WHEN 'overdue' THEN EXISTS(
  SELECT FROM travel.ticket_open_balances(t,c,d) b WHERE b.kind='receivable' AND b.party_id=p
  AND b.remaining>0 AND b.due_date<d) ELSE false END
$$;

-- Serialize rule changes and one-use approvals on the same party. Never bypass the ticket credit limit.
CREATE FUNCTION travel.agent_sale_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=NEW.tenant_id; c uuid:=NEW.company_id; k uuid; maker uuid; amount numeric;
 r travel.agent_reviews; d date; a uuid:=platform.current_actor_id(); sale uuid;
BEGIN
 IF TG_TABLE_SCHEMA='finance' THEN
   SELECT (draft#>>'{customer,id}')::uuid,author_id INTO k,maker FROM travel.service_revisions
    WHERE (tenant_id,company_id,invoice_id,revision)=(t,c,NEW.invoice_id,NEW.revision);
   amount:=NEW.sale+NEW.tax; sale:=NEW.invoice_id;
 ELSE
   k:=NEW.customer_id; maker:=NEW.prepared_by; amount:=NEW.amount; sale:=NEW.id;
 END IF;
 IF k IS NULL OR NOT EXISTS(SELECT FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,k,'agent')) THEN RETURN NEW; END IF;
 PERFORM 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,k) FOR UPDATE;
 SELECT * INTO r FROM travel.agent_reviews WHERE (tenant_id,company_id,agent_id)=(t,c,k) ORDER BY version DESC LIMIT 1;
 IF NOT FOUND OR r.rule='open' THEN RETURN NEW; END IF;
 SELECT (now() AT TIME ZONE timezone)::date INTO STRICT d FROM platform.companies WHERE (tenant_id,id)=(t,c);
 IF NOT travel.agent_is_held(t,c,k,r.rule,d) THEN RETURN NEW; END IF;
 IF (r.request->>'approved')::boolean IS NOT TRUE OR (r.request->>'maker')::uuid IS DISTINCT FROM maker
 OR (r.request->>'day')::date IS DISTINCT FROM d OR amount IS NULL OR amount<=0 OR amount>(r.request->>'ceiling')::numeric
 THEN RAISE EXCEPTION 'TICKET_AGENT_HOLD' USING ERRCODE='23514'; END IF;
 INSERT INTO travel.agent_reviews(tenant_id,company_id,agent_id,version,actor,operation_id,command,rule)
 VALUES(t,c,k,r.version+1,a,accounting.journal_uuid_v7(),jsonb_build_object('action','agent-used','note','Exception used','sale',sale,'ceiling',amount::text),r.rule);
 RETURN NEW;
END $$;
CREATE TRIGGER enforce_agent_hold BEFORE UPDATE OF status ON travel.ticket_documents
 FOR EACH ROW WHEN (NEW.kind='sale' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION travel.agent_sale_guard();
CREATE TRIGGER enforce_agent_service_hold BEFORE INSERT ON finance.service_events
 FOR EACH ROW WHEN (NEW.kind='invoice') EXECUTE FUNCTION travel.agent_sale_guard();

CREATE FUNCTION travel.agent_centre(subject text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 k uuid:=(args->>'agent')::uuid; act text:=args->>'action'; op uuid:=(args->>'operationId')::uuid;
 mode text:=coalesce(args->>'activity','overview'); pg int:=coalesce((args->>'page')::int,0);
 d date; zone text; r travel.agent_reviews; prior travel.agent_reviews; ver int; rule_name text; pending jsonb;
 can_review boolean; can_manage boolean; costs boolean; held boolean; summary jsonb; rows jsonb;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR a IS NULL OR k IS NULL OR subject IS NULL OR platform.operating_branch() IS NOT NULL
 OR NOT coalesce(accounting.workflow_actor_has(t,c,a,subject,'travel.master.read')
 AND accounting.workflow_actor_has(t,c,a,subject,'travel.reporting.read')
 AND accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.read')
 AND accounting.workflow_actor_has(t,c,a,subject,'accounting.account.read')
 AND accounting.workflow_actor_has(t,c,a,subject,'accounting.ledger.read'),false)
 THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 SELECT timezone,(now() AT TIME ZONE timezone)::date INTO STRICT zone,d FROM platform.companies WHERE (tenant_id,id)=(t,c) AND status='active';
 IF act='list' THEN
  PERFORM 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,k,'agent');
 ELSE
  PERFORM 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,k,'agent') FOR UPDATE;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 can_review:=coalesce(accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.approve'),false);
 can_manage:=coalesce(accounting.workflow_actor_has(t,c,a,subject,'travel.master.manage'),false);
 costs:=coalesce(accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.cost'),false);
 SELECT * INTO r FROM travel.agent_reviews WHERE (tenant_id,company_id,agent_id)=(t,c,k) ORDER BY version DESC LIMIT 1;
 ver:=coalesce(r.version,0); rule_name:=coalesce(r.rule,'open');
 held:=travel.agent_is_held(t,c,k,rule_name,d);
 IF (r.request->>'day')::date=d THEN pending:=r.request; END IF;
 IF act IS DISTINCT FROM 'list' THEN
  IF op IS NULL OR (args->>'source')::uuid IS DISTINCT FROM k OR coalesce(length(btrim(args->>'note')),0) NOT BETWEEN 3 AND 350 THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
  SELECT * INTO prior FROM travel.agent_reviews WHERE (tenant_id,company_id,actor,operation_id)=(t,c,a,op);
  IF FOUND THEN
   IF prior.command<>args THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
   RETURN '{"saved":true}';
  END IF;
  IF ver IS DISTINCT FROM (args->>'version')::int THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
  IF act='agent-rule' AND can_manage AND args->>'rule' IN ('open','overdue','suspended') THEN
    rule_name:=args->>'rule'; pending:=NULL;
  ELSIF act='agent-request' AND held AND pending IS NULL AND accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.draft')
   AND args->>'ceiling' ~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,2})?$' AND (args->>'ceiling')::numeric>0 THEN
   pending:=jsonb_build_object('maker',a,'staff',(SELECT display_name FROM platform.users WHERE id=a),'day',d,'approved',false,'reason',args->>'note','ceiling',args->>'ceiling');
  ELSIF act IN ('agent-approve','agent-decline') AND can_review AND (pending->>'maker')::uuid<>a AND pending->>'approved'='false' THEN
   pending:=CASE WHEN act='agent-approve' THEN pending||'{"approved":true}'::jsonb END;
  ELSIF act='agent-cancel' AND (pending->>'maker')::uuid=a AND accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.draft') THEN
   pending:=NULL;
  ELSE RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
  INSERT INTO travel.agent_reviews(tenant_id,company_id,agent_id,version,actor,operation_id,command,rule,request)
   VALUES(t,c,k,ver+1,a,op,args,rule_name,pending);
  RETURN '{"saved":true}';
 END IF;
 IF pg NOT BETWEEN 0 AND 100000 OR mode NOT IN ('overview','sales','collections','changes','history') THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 WITH docs AS MATERIALIZED (
  SELECT x.* FROM travel.current_tickets() x WHERE (x.tenant_id,x.company_id,x.customer_id)=(t,c,k)
   AND x.kind IN ('sale','receipt') AND travel.ticket_visible(x,subject)
 ), posted AS (SELECT * FROM docs WHERE status='posted'),
 sv AS MATERIALIZED (
  SELECT * FROM finance.service_balances b WHERE costs AND (b.tenant_id,b.company_id)=(t,c)
   AND b.draft#>>'{customer,id}'=k::text
 ), refunds AS (
  SELECT f.*,s.document_number FROM travel.ticket_refund_revisions f JOIN posted s ON s.id=f.sale_id
  WHERE (f.tenant_id,f.company_id,f.status)=(t,c,'posted')
 ), profit_journals AS (
  SELECT journal_id FROM posted WHERE kind='sale'
  UNION SELECT e.journal_id FROM travel.receipt_edits e JOIN posted s ON s.id=e.document_id WHERE (e.tenant_id,e.company_id)=(t,c)
  UNION SELECT journal_id FROM refunds
 ), feed AS (
  SELECT x.id,x.accounting_date AS day,CASE WHEN x.kind='sale' THEN 'Ticket' ELSE 'Receive voucher' END label,
    x.document_number::text ref,x.amount,x.id doc,NULL::uuid tpl,x.status::text detail,x.prepared_by staff
   FROM posted x WHERE mode='overview' OR (mode='sales' AND x.kind='sale') OR (mode='collections' AND x.kind='receipt')
  UNION ALL
  SELECT s.id,s.day,s.template->>'name',s.number,s.sale+s.tax,s.id,s.template_id,s.state,NULL
   FROM sv s WHERE mode IN ('overview','sales') AND s.state='posted'
  UNION ALL
  SELECT e.id,e.day,initcap(e.kind),s.number,CASE WHEN e.kind='collect' THEN e.received ELSE abs(e.sale+e.tax) END,
    s.id,s.template_id,s.template->>'name',NULL FROM sv s JOIN finance.service_events e ON e.invoice_id=s.id AND e.revision=s.revision
   JOIN finance.payment_approval_requests q ON q.id=e.request_id AND q.state='posted'
   WHERE (e.tenant_id,e.company_id)=(t,c) AND ((mode='collections' AND e.kind='collect') OR (mode='changes' AND e.kind='refund'))
  UNION ALL
  SELECT f.id,(f.created_at AT TIME ZONE zone)::date,'Refund',f.document_number,(f.breakdown->>'netCredit')::numeric,
   f.sale_id,NULL,'Posted credit',f.actor_id FROM refunds f WHERE mode IN ('changes','history')
  UNION ALL
  SELECT x.id,x.day,initcap(x.kind),s.document_number,x.sell,s.id,NULL,'Ticket change',e.editor_id
   FROM travel.receipt_services x JOIN posted s ON s.id=x.document_id LEFT JOIN travel.receipt_edits e ON e.id=x.id
   WHERE mode='changes' AND (x.tenant_id,x.company_id)=(t,c)
  UNION ALL
  SELECT e.id,x.accounting_date,'Ancillary',x.document_number,(a.item->>'sell')::numeric,x.id,NULL,
   concat_ws(' · ',a.item->>'service',a.item->>'details'),x.prepared_by
   FROM posted x JOIN travel.ticket_revisions e ON (e.tenant_id,e.company_id,e.document_id,e.revision)=(t,c,x.id,x.revision)
   CROSS JOIN LATERAL jsonb_array_elements(e.draft->'lines') l
   CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') a(item) WHERE x.kind='sale' AND mode='changes'
  UNION ALL
  SELECT h.id,(h.recorded_at AT TIME ZONE zone)::date,initcap(replace(h.command->>'action','-',' ')),
   h.rule,(h.command->>'ceiling')::numeric,NULL,NULL,h.command->>'note',h.actor FROM travel.agent_reviews h
   WHERE mode='history' AND (h.tenant_id,h.company_id,h.agent_id)=(t,c,k)
  UNION ALL
  SELECT v.id,(v.occurred_at AT TIME ZONE zone)::date,initcap(replace(v.action,'-',' ')),x.document_number,NULL,x.id,NULL,
   coalesce(v.review->>'reason',''),v.actor_id FROM audit.ticketing_events v LEFT JOIN docs x ON v.document_id=x.id
   WHERE mode='history' AND (v.tenant_id,v.company_id)=(t,c) AND (x.id IS NOT NULL OR (v.party_id=k AND v.document_id IS NULL))
  UNION ALL
  SELECT h.id,(h.recorded_at AT TIME ZONE zone)::date,'Follow-up',x.document_number,(h.command->>'promise')::numeric,
   x.id,NULL,h.command->>'note',h.actor FROM audit.control_events h JOIN docs x ON x.id=h.source
   WHERE mode='history' AND (h.tenant_id,h.company_id,h.area)=(t,c,'collections') AND h.command->>'party'=k::text
 ), portion AS (
   SELECT * FROM feed ORDER BY day DESC,id DESC,detail,amount OFFSET pg*50 LIMIT 51
 )
 SELECT jsonb_build_object('sales',coalesce(sum(amount) FILTER(WHERE kind='sale'),0)::text,
  'received',coalesce(sum(amount) FILTER(WHERE kind='receipt'),0)::text,
  'lastPayment',max(accounting_date) FILTER(WHERE kind='receipt'),
  'profit',CASE WHEN costs THEN (SELECT coalesce(sum(l.base_credit-l.base_debit),0)::text FROM accounting.journal_lines l JOIN profit_journals j ON j.journal_id=l.journal_id
   WHERE (l.tenant_id,l.company_id)=(t,c) AND l.account_classification IN ('income','expense')) END,
  'serviceSales',CASE WHEN costs THEN (SELECT coalesce(sum(sale+tax),0)::text FROM sv WHERE state='posted') END,
  'serviceReceived',CASE WHEN costs THEN (SELECT coalesce(sum(received),0)::text FROM sv WHERE state='posted') END,
  'serviceDue',CASE WHEN costs THEN (SELECT coalesce(sum(due),0)::text FROM sv WHERE state='posted') END),
  (SELECT jsonb_agg(jsonb_build_object('id',i.id,'day',i.day,'kind',coalesce(i.label,'Invoice'),'reference',coalesce(i.ref,''),
  'amount',i.amount::text,'document',i.doc,'template',i.tpl,'detail',coalesce(i.detail,''),'actor',coalesce(u.display_name,'')) ORDER BY i.day DESC,i.id DESC,i.detail,i.amount)
   FROM portion i LEFT JOIN platform.users u ON u.id=i.staff)
 INTO summary,rows FROM posted;
 RETURN summary||jsonb_build_object('agent',k,'actor',a,'today',d,'version',ver,'rule',rule_name,'held',held,'canReview',can_review,
  'canManage',can_manage,'request',pending,'entries',coalesce(rows-50,'[]'),'more',coalesce(jsonb_array_length(rows)>50,false));
END $$;
REVOKE ALL ON FUNCTION travel.agent_centre(text,jsonb),travel.agent_is_held(uuid,uuid,uuid,text,date),travel.agent_sale_guard() FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION travel.agent_centre(text,jsonb) TO erp_app_runtime;

-- The call reminder and the promised payment date may be different. Preserve historic behaviour.
DO $patch$
DECLARE orig text:=pg_get_functiondef('business.control_access(text,text,jsonb)'::regprocedure); revised text;
BEGIN
 revised:=replace(orig,$find$'promise',h.command->>'promise','state'$find$,$new$'promisedOn',h.command->>'promisedOn','promise',h.command->>'promise','state'$new$);
 IF revised=orig THEN RAISE EXCEPTION 'Unexpected collection contract'; END IF;
 revised:=replace(revised,$find$WHEN (h.command->>'due')::date<today AND h.command->>'promise'$find$,
  $new$WHEN coalesce(h.command->>'promisedOn',h.command->>'due')::date<today AND h.command->>'promise'$new$);
 revised:=replace(revised,'IF next_day IS NULL OR next_day<today OR v<=0',
  $new$IF ((args->>'promisedOn') IS NOT NULL AND (v IS NULL OR (args->>'promisedOn')::date<today)) OR next_day IS NULL OR next_day<today OR v<=0$new$);
 EXECUTE revised;
END $patch$;
