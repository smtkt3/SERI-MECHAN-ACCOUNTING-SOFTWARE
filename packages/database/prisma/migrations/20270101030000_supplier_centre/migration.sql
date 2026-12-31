-- Company-scoped supplier review. Financial entries remain with their original posting workflows.
CREATE TABLE travel.supplier_contacts (
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(), tenant_id uuid NOT NULL,company_id uuid NOT NULL,
 supplier_id uuid NOT NULL, version integer NOT NULL CHECK (version>0), actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, command jsonb NOT NULL, task uuid, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY (tenant_id,company_id,supplier_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,company_id,supplier_id,version), UNIQUE(tenant_id,company_id,actor,operation_id)
);
ALTER TABLE travel.supplier_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.supplier_contacts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON travel.supplier_contacts FROM PUBLIC,erp_app_runtime;
CREATE POLICY scoped_supplier_contact ON travel.supplier_contacts TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER preserve_supplier_contacts BEFORE DELETE OR UPDATE ON travel.supplier_contacts
 FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION travel.supplier_centre(subject text,args jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 k uuid:=nullif(args->>'supplier','directory')::uuid; act text:=args->>'action'; op uuid:=(args->>'operationId')::uuid;
 d date; zone text; ver integer:=0; assignee uuid:=(args->>'staff')::uuid; next_day date:=(args->>'due')::date; task_id uuid:=(args->>'task')::uuid;
 people jsonb:='[]'; history jsonb:='[]'; bills jsonb:='[]'; totals jsonb; previous jsonb; label text;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR a IS NULL OR subject IS NULL OR platform.operating_branch() IS NOT NULL
 OR args->>'supplier' IS NULL OR act IS NULL OR act NOT IN ('list','supplier-note') THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF EXISTS(SELECT FROM unnest(ARRAY['travel.master.read','travel.ticketing.read','travel.ticketing.cost','travel.reporting.read','accounting.account.read','accounting.ledger.read']) AS req(perm)
 WHERE accounting.workflow_actor_has(t,c,a,subject,perm) IS NOT TRUE) THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 SELECT timezone,(now() AT TIME ZONE timezone)::date INTO STRICT zone,d FROM platform.companies WHERE (tenant_id,id)=(t,c) AND status='active';
 IF k IS NOT NULL THEN
   IF act='list' THEN
     SELECT name INTO label FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,k,'supplier');
   ELSE
     SELECT name INTO label FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,k,'supplier') FOR UPDATE;
   END IF;
   IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
   SELECT coalesce(max(version),0) INTO ver FROM travel.supplier_contacts WHERE (tenant_id,company_id,supplier_id)=(t,c,k);
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) ORDER BY s.name),'[]') INTO people FROM business.calendar_staff(t,c,a) s;
 END IF;
 IF act='supplier-note' THEN
   IF k IS NULL OR accounting.workflow_actor_has(t,c,a,subject,'accounting.journal.create') IS NOT TRUE
   OR (args->>'source')::uuid IS DISTINCT FROM k THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
   SELECT command INTO previous FROM travel.supplier_contacts WHERE (tenant_id,company_id,actor,operation_id)=(t,c,a,op);
   IF FOUND THEN IF previous<>args THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF; RETURN '{"saved":true}'; END IF;
   IF ver IS DISTINCT FROM (args->>'version')::int THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
   IF op IS NULL OR coalesce(length(btrim(args->>'note')),0) NOT BETWEEN 3 AND 350 OR coalesce(args->>'kind','') NOT IN ('Reminder','Note','Dispute','Resolved')
   OR NOT EXISTS(SELECT FROM jsonb_array_elements(people) s WHERE s->>'id'=assignee::text) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
   IF args->>'kind'='Resolved' THEN
     PERFORM 1 FROM business.calendar_entries e WHERE (e.tenant_id,e.company_id,e.id,e.kind,e.state)=(t,c,task_id,'task','open')
     AND EXISTS(SELECT FROM travel.supplier_contacts h WHERE (h.tenant_id,h.company_id,h.supplier_id,h.task)=(t,c,k,e.id) AND h.command->>'kind' IN ('Reminder','Dispute'))
     AND (a=e.creator_id OR a=e.assignee_id) FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
     UPDATE business.calendar_entries SET state='done',version=version+1,updated_at=clock_timestamp(),remind=false,reminder_offsets=NULL,reminder_enabled_at=NULL
       WHERE (tenant_id,company_id,id)=(t,c,task_id);
   ELSIF args->>'kind' IN ('Reminder','Dispute') THEN
     IF task_id IS NOT NULL OR next_day IS NULL OR next_day<d THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
     task_id:=accounting.journal_uuid_v7();
     PERFORM business.expense_calendar(t,c,task_id,a,jsonb_build_object('assigneeId',assignee,'reminders',CASE WHEN next_day>d THEN '[1]'::jsonb ELSE '[]'::jsonb END),
       next_day,'open',left('Supplier '||lower(args->>'kind')||' · '||label,120));
   ELSIF task_id IS NOT NULL OR next_day IS NOT NULL THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
   INSERT INTO travel.supplier_contacts(tenant_id,company_id,supplier_id,version,actor,operation_id,command,task)
    VALUES(t,c,k,ver+1,a,op,args,task_id);
   RETURN '{"saved":true}';
 END IF;

 WITH balances AS MATERIALIZED (
    SELECT i.* FROM travel.ticket_open_balances(t,c,d) i JOIN travel.ticket_parties s ON (s.tenant_id,s.company_id,s.id,s.kind)=(t,c,i.party_id,'supplier')
    WHERE i.kind='payable' AND (k IS NULL OR i.party_id=k)
 )
 SELECT jsonb_build_object('count',(SELECT count(*) FROM travel.ticket_parties WHERE (tenant_id,company_id,kind)=(t,c,'supplier') AND (k IS NULL OR id=k)),
 'due',coalesce(sum(remaining) FILTER(WHERE remaining>0),0)::text,'credit',coalesce(-sum(remaining) FILTER(WHERE remaining<0),0)::text,
 'overdue',coalesce(sum(remaining) FILTER(WHERE remaining>0 AND due_date<d),0)::text,
 'week',coalesce(sum(remaining) FILTER(WHERE remaining>0 AND due_date BETWEEN d AND d+6),0)::text) INTO totals FROM balances;
 IF k IS NOT NULL THEN
 WITH obligations AS MATERIALIZED (
  SELECT i.id,i.document_id doc,u.document_number ref,b.accounting_date AS day,b.due_date due,b.remaining,r.draft,
  i.amount-coalesce((SELECT sum(z.cost) FROM travel.receipt_item_activity z WHERE (z.tenant_id,z.company_id,z.item_id)=(t,c,i.id) AND z.day>d),0) cost,
  coalesce(src->>'purchaseSource',init.purchase,'Original source') AS source,coalesce((src->>'sourceId')::uuid,init.srcid) AS source_id
  FROM travel.ticket_open_balances(t,c,d) b
  JOIN finance.current_ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,b.id)
  JOIN travel.ticket_documents u ON (u.tenant_id,u.company_id,u.id,u.status)=(t,c,i.document_id,'posted')
  JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,u.id,u.revision)
  JOIN finance.ticket_open_items original ON (original.tenant_id,original.company_id,original.id)=(t,c,i.id)
  JOIN travel.ticket_revisions rev ON (rev.tenant_id,rev.company_id,rev.document_id,rev.revision)=(t,c,u.id,u.revision)
  CROSS JOIN LATERAL travel.item_booking(t,c,i.document_id,i.id,r.draft) src
  CROSS JOIN LATERAL (SELECT raw->>'purchaseSource' purchase,(raw->>'sourceId')::uuid srcid FROM travel.booking(rev.draft,original.booking_index) raw) init
  WHERE b.kind='payable' AND b.party_id=k AND travel.ticket_visible(u,subject)
 ), docs AS MATERIALIZED (SELECT DISTINCT ON(doc) doc,draft FROM obligations),
 lines AS MATERIALIZED (
   SELECT doc,l,ord,travel.booking_payable(t,c,doc,ord::int-1) item FROM docs CROSS JOIN LATERAL jsonb_array_elements(draft->'lines') WITH ORDINALITY rowx(l,ord)
 ), extras AS MATERIALIZED (
   SELECT x.doc,x.ord,coalesce(u.id,x.item) item,z.a part FROM lines x CROSS JOIN LATERAL travel.receipt_purchases(t,c,x.doc,x.ord,x.l) z
   LEFT JOIN finance.ticket_open_items u ON (u.tenant_id,u.company_id,u.document_id,u.purchase_source_id)=(t,c,x.doc,(z.a->>'purchaseSourceId')::uuid)
 ), component AS (
   SELECT x.item,x.l->>'ticketNumber' num,'Ticket' kind,(x.l->>'cost')::numeric-coalesce(q.cost,0) cost,(x.l->>'sell')::numeric-coalesce(q.sell,0) sell,
   x.l#>>'{pricing,commission}' commission FROM lines x
   LEFT JOIN LATERAL (SELECT sum((part->>'cost')::numeric) cost,sum((part->>'sell')::numeric+coalesce((part->>'agencyFee')::numeric,0)) sell
   FROM extras WHERE (doc,ord)=(x.doc,x.ord)) q ON true
   UNION ALL SELECT e.item,coalesce(nullif(e.part->>'reference',''),x.l->>'ticketNumber'),coalesce(e.part->>'service','Ancillary'),
   (e.part->>'cost')::numeric,(e.part->>'sell')::numeric+coalesce((e.part->>'agencyFee')::numeric,0),NULL
   FROM extras e JOIN lines x USING(doc,ord)
   WHERE NOT EXISTS(SELECT FROM travel.card_sources cs WHERE (cs.tenant_id,cs.company_id,cs.id)=(t,c,(e.part->>'purchaseSourceId')::uuid))
 ), purchases AS (
  SELECT item,jsonb_agg(jsonb_build_object('number',coalesce(num,''),'kind',kind,'cost',cost::text,'sell',sell::text,'commission',commission) ORDER BY kind,num) entries FROM component GROUP BY item
 ), tender AS MATERIALIZED (
  SELECT x.item_id AS item,x.id,x.document_id doc,x.accounting_date AS day,x.amount,'Payment' AS kind FROM finance.ticket_supplier_allocations x JOIN obligations i ON x.item_id=i.id WHERE (x.tenant_id,x.company_id)=(t,c) AND x.accounting_date<=d
  UNION ALL SELECT x.item_id,y.id,y.document_id,y.accounting_date,-y.amount,'Payment correction' FROM finance.ticket_supplier_corrections y JOIN finance.ticket_supplier_allocations x ON (x.tenant_id,x.company_id,x.id)=(t,c,y.allocation_id)
  JOIN obligations i ON x.item_id=i.id WHERE (y.tenant_id,y.company_id)=(t,c) AND y.accounting_date<=d
 ), recoveries AS MATERIALIZED (
   SELECT h.id,h.sale_id,h.draft,h.breakdown,coalesce((h.draft->>'entryDate')::date,(h.created_at AT TIME ZONE zone)::date) AS day,
    h.actor_id,travel.refund_progress(h) progress FROM travel.ticket_refund_revisions h JOIN docs x ON h.sale_id=x.doc
    WHERE (h.tenant_id,h.company_id,h.status)=(t,c,'posted')
 ), moves AS (
   SELECT p.item,p.id,p.day,p.kind,v.document_number ref,p.amount,0::numeric pending,p.doc,v.prepared_by actor,
   concat_ws(' · ',v.status,nullif(rv.draft#>>'{payments,0,reference}','')) AS detail FROM tender p JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(t,c,p.doc)
   JOIN travel.ticket_revisions rv ON (rv.tenant_id,rv.company_id,rv.document_id,rv.revision)=(t,c,v.id,v.revision)
   UNION ALL SELECT i.id,h.id,h.day,CASE WHEN h.draft#>>'{pricing,plan,parentId}' IS NULL THEN 'Refund' ELSE 'Recovery' END,
   coalesce(h.draft->>'raNumber',i.ref),(part->>'amount')::numeric,coalesce((h.progress->'items'->(n::int-1)->>'remaining')::numeric,0),
   i.doc,h.actor_id,concat_ws(' · ',part->>'ticket',part->>'mode')
   FROM recoveries h CROSS JOIN LATERAL jsonb_array_elements(h.breakdown->'parts') WITH ORDINALITY f(part,n)
   JOIN obligations i ON i.id=(part->>'item')::uuid WHERE part->>'card' IS NULL AND h.day<=d
   UNION ALL SELECT i.id,h.id,h.day,'Refund',coalesce(h.draft->>'raNumber',i.ref),x.amount,0,i.doc,h.actor_id,'Payable offset'
   FROM recoveries h JOIN travel.refund_offsets x ON (x.tenant_id,x.company_id,x.id)=(t,c,h.id)
   JOIN obligations i ON i.id=x.item_id WHERE h.breakdown->'parts' IS NULL AND h.day<=d
   UNION ALL SELECT i.id,x.id,x.accounting_date,'Credit adjustment',i.ref,x.amount,0,i.doc,NULL,x.kind
   FROM finance.receipt_supplier_offsets x JOIN obligations i ON i.id=x.item_id WHERE (x.tenant_id,x.company_id)=(t,c) AND x.accounting_date<=d
   UNION ALL SELECT i.id,x.id,x.day,initcap(x.kind),i.ref,x.cost,0,i.doc,e.editor_id,coalesce(e.reason,'Receipt adjustment')
    FROM travel.receipt_item_activity x JOIN obligations i ON i.id=x.item_id JOIN accounting.journal_lines j ON (j.tenant_id,j.company_id,j.id)=(t,c,x.id)
    LEFT JOIN travel.receipt_edits e ON e.journal_id=j.journal_id AND (e.tenant_id,e.company_id)=(t,c) WHERE (x.tenant_id,x.company_id)=(t,c) AND x.day<=d
 ), movements AS (
  SELECT item, sum(amount) FILTER(WHERE kind IN ('Payment','Payment correction')) paid,
   jsonb_agg(jsonb_build_object('id',id,'day',day,'kind',kind,'ref',coalesce(ref,''),'amount',amount::text,'pending',pending::text,
   'doc',doc,'actor',coalesce(st->>'name',''),'detail',detail) ORDER BY day DESC,id DESC) entries
  FROM moves LEFT JOIN jsonb_array_elements(people) st ON st->>'id'=actor::text GROUP BY item
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'doc',i.doc,'ref',i.ref,'source',i.source,'sourceId',i.source_id,'day',i.day,'due',i.due,
 'cost',i.cost::text,'remaining',i.remaining::text,'paid',coalesce(mv.paid,0)::text,'tickets',coalesce(p.entries,'[]'),'movements',coalesce(mv.entries,'[]'))
 ORDER BY i.due,i.id),'[]') INTO bills FROM obligations i LEFT JOIN purchases p ON p.item=i.id LEFT JOIN movements mv ON mv.item=i.id;
 WITH feed AS (
 SELECT h.id,(h.recorded_at AT TIME ZONE zone)::date AS day,h.command->>'kind' kind,coalesce(s->>'name','') ref,
 h.command->>'note' detail,h.actor,NULL::uuid doc,h.task,e.due_date due,coalesce(e.state,'') AS state
 FROM travel.supplier_contacts h LEFT JOIN business.calendar_entries e ON (e.tenant_id,e.company_id,e.id)=(t,c,h.task)
 LEFT JOIN jsonb_array_elements(people) s ON s->>'id'=h.command->>'staff'
 WHERE (h.tenant_id,h.company_id,h.supplier_id)=(t,c,k)
 UNION ALL SELECT v.id,(v.occurred_at AT TIME ZONE zone)::date,initcap(replace(v.action,'-',' ')),coalesce(x.document_number,''),coalesce(v.review->>'reason',''),v.actor_id,x.id,NULL,NULL,''
 FROM audit.ticketing_events v LEFT JOIN travel.ticket_documents x ON (x.tenant_id,x.company_id,x.id)=(t,c,v.document_id)
 WHERE (v.tenant_id,v.company_id)=(t,c) AND ((v.party_id=k AND v.document_id IS NULL) OR
    (x.supplier_id=k AND travel.ticket_visible(x,subject)))
 UNION ALL SELECT v.id,(v.created_at AT TIME ZONE zone)::date,'Source updated',x.name,'Version '||v.version,v.actor_id,NULL,NULL,NULL,''
 FROM travel.ticket_master_changes v JOIN travel.ticket_master_entries x ON (x.tenant_id,x.company_id,x.id,x.kind)=(t,c,v.entry_id,'source')
 WHERE (v.tenant_id,v.company_id)=(t,c) AND x.details->>'supplierId'=k::text
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'day',day,'kind',kind,'ref',ref,'detail',detail,'actor',coalesce(st->>'name','Former staff'),'doc',doc,'task',task,
 'due',due,'state',state) ORDER BY day DESC,id DESC),'[]') INTO history FROM feed LEFT JOIN jsonb_array_elements(people) st ON st->>'id'=actor::text;
 END IF;
 RETURN jsonb_build_object('supplier',args->>'supplier','today',d,'actor',a,'staff',people,'totals',totals,'items',bills,'events',history,'version',ver);
END $$;
REVOKE ALL ON FUNCTION travel.supplier_centre(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.supplier_centre(text,jsonb) TO erp_app_runtime;
