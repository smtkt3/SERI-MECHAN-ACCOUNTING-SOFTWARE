-- ADR-059. Source corrections are reviewed financial changes to a manual sale.
-- Preserve the original issuance, ticket order, journals and open items.
BEGIN;

-- An immutable payable slot belongs to its original supplier. The ordered array
-- maps the latest effective bookings onto slots, including after the first ticket
-- moves. Later edits without source changes inherit the most recent assignment.
CREATE INDEX receipt_source_versions ON travel.receipt_edits
 (tenant_id,company_id,document_id,version DESC) WHERE financial_change ? 'sourceSlots';

CREATE FUNCTION travel.source_slots(t uuid,c uuid,doc uuid) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog AS $$
 SELECT financial_change->'sourceSlots' FROM travel.receipt_edits
 WHERE (tenant_id,company_id,document_id)=(t,c,doc) AND financial_change ? 'sourceSlots'
 ORDER BY version DESC LIMIT 1
$$;

CREATE FUNCTION travel.item_booking(t uuid,c uuid,doc uuid,item uuid,d jsonb) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog AS $$
 SELECT travel.booking(d,CASE WHEN slots IS NULL THEN i.booking_index ELSE
   (SELECT ord::int-1 FROM jsonb_array_elements_text(slots) WITH ORDINALITY s(n,ord) WHERE n::int=i.booking_index) END)
 FROM finance.ticket_open_items i CROSS JOIN LATERAL travel.source_slots(t,c,doc) slots
 WHERE (i.tenant_id,i.company_id,i.document_id,i.id)=(t,c,doc,item)
$$;

CREATE OR REPLACE FUNCTION travel.booking_payable(t uuid,c uuid,doc uuid,idx int) RETURNS uuid LANGUAGE sql STABLE
SET search_path=pg_catalog AS $$
 SELECT i.id FROM finance.ticket_open_items i JOIN travel.ticket_documents d
   ON (d.tenant_id,d.company_id,d.id)=(t,c,doc)
 JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,doc,d.revision)
 LEFT JOIN LATERAL (SELECT draft,financial_change->'sourceSlots' AS slots FROM travel.receipt_edits
   WHERE (tenant_id,company_id,document_id)=(t,c,doc) AND financial_change ? 'sourceSlots'
   ORDER BY version DESC LIMIT 1) e ON true
 CROSS JOIN LATERAL travel.booking_no(coalesce(e.draft,r.draft),idx) n
 WHERE (i.tenant_id,i.company_id,i.document_id,i.kind,i.booking_index)=
   (t,c,doc,'payable',coalesce((e.slots->>n)::int,n))
$$;

-- Attribute supplier changes to the item actually charged in the journal at
-- the time. Never move a historical service when a later edit moves a ticket.
-- A new payable starts at its first credit on the correction date.
CREATE VIEW travel.receipt_item_activity WITH (security_invoker=true) AS
 SELECT e.tenant_id,e.company_id,e.document_id,e.id,e.day,e.sell,0::numeric AS cost,e.kind,e.document_id AS item_id
 FROM travel.receipt_services e
 UNION ALL
 SELECT e.tenant_id,e.company_id,e.document_id,l.id,j.accounting_date,0::numeric,
   l.base_credit-l.base_debit,coalesce(e.ticket_service->>'kind','correction'),i.id
 FROM travel.receipt_edits e
 JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(e.tenant_id,e.company_id,e.journal_id)
 JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(j.tenant_id,j.company_id,j.id)
 JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.document_id,i.kind)=(e.tenant_id,e.company_id,e.document_id,'payable')
   AND l.subledger_type='ticket_supplier' AND l.subledger_id=i.id::text
 WHERE NOT coalesce(e.financial_change->'createdItems' ? i.id::text,false);

CREATE OR REPLACE VIEW finance.current_ticket_open_items AS
 SELECT i.id,i.tenant_id,i.company_id,i.document_id,i.party_id,i.kind,i.purpose,i.control_account_id,i.accounting_date,i.due_date,
   coalesce(CASE WHEN i.kind='receivable' THEN p.sale_amount
   WHEN EXISTS (SELECT FROM finance.ticket_open_items sibling WHERE (sibling.tenant_id,sibling.company_id,sibling.document_id)=(i.tenant_id,i.company_id,i.document_id) AND sibling.booking_index>0)
   THEN i.amount+coalesce((SELECT sum(e.cost) FROM travel.receipt_item_activity e
     WHERE (e.tenant_id,e.company_id,e.document_id,e.item_id)=(i.tenant_id,i.company_id,i.document_id,i.id)),0)
   ELSE p.supplier_amount END,i.amount)::numeric(20,4) AS amount
 FROM finance.ticket_open_items i LEFT JOIN travel.receipt_prices p ON
   (p.tenant_id,p.company_id,p.document_id)=(i.tenant_id,i.company_id,i.document_id);

REVOKE ALL ON travel.receipt_item_activity FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON FUNCTION travel.source_slots(uuid,uuid,uuid),travel.item_booking(uuid,uuid,uuid,uuid,jsonb)
 FROM PUBLIC,erp_app_runtime;

DO $patch$
DECLARE fn regproc; src text; modified text;
BEGIN
 FOREACH fn IN ARRAY ARRAY['travel.ticket_remaining'::regproc,'travel.ticket_open_balances'::regproc,
    'travel.ticket_statement'::regproc,'travel.ticket_supplier_capacity'::regproc] LOOP
  src:=replace(pg_get_functiondef(fn),chr(13),'');
  modified:=replace(replace(src,'travel.receipt_services e','travel.receipt_item_activity e'),
    '(i.kind=''receivable'' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int))','i.id=e.item_id');
  IF modified=src OR strpos(modified,'e.line_index')>0 THEN RAISE EXCEPTION 'Unexpected activity query %',fn; END IF;
  EXECUTE modified;
 END LOOP;

 -- Original policy evidence must always verify against the issued document.
 -- Newly added slots are separately validated when the change posts.
 FOREACH fn IN ARRAY ARRAY['travel.ticket_service_policy'::regproc,'travel.receipt_adjustment_policy'::regproc] LOOP
  src:=pg_get_functiondef(fn);
  modified:=replace(src,'AND oi.booking_index>0',
    'AND oi.booking_index BETWEEN 1 AND coalesce(jsonb_array_length(orig->''extraBookings''),0)');
  IF modified=src THEN RAISE EXCEPTION 'Unexpected original proof %',fn; END IF;
  EXECUTE modified;
 END LOOP;
 -- Supplier payments must prove the original credit for this particular
 -- payable. A transferred item originates in the linked adjustment journal.
 src:=pg_get_functiondef('travel.ticket_prepare'::regproc);
 modified:=replace(src,$a$JOIN accounting.journal_lines line ON (line.tenant_id,line.company_id,line.journal_id)=(t,c,sale.journal_id)$a$,
   $b$JOIN accounting.journal_lines line ON (line.tenant_id,line.company_id,line.journal_id)=(t,c,coalesce((
     SELECT e.journal_id FROM travel.receipt_edits e
     WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,sale.id) AND e.financial_change->'createdItems' ? item.id::text
   ),sale.journal_id))$b$);
 IF modified=src THEN RAISE EXCEPTION 'Unexpected payment evidence'; END IF;
 EXECUTE modified;
 src:=pg_get_functiondef('travel.receipt_edit_info'::regproc);
 modified:=replace(src,$a$'financialCorrections',$a$, $b$'settledLines',coalesce((
   SELECT jsonb_agg(n ORDER BY n) FROM generate_series(0,w.ticket_count-1) n
    WHERE EXISTS (SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=
     (w.tenant_id,w.company_id,travel.booking_payable(w.tenant_id,w.company_id,w.id,n)))),'[]'::jsonb),
   'financialCorrections',$b$);
 IF modified=src THEN RAISE EXCEPTION 'Unexpected correction eligibility'; END IF;
 EXECUTE modified;
 src:=pg_get_functiondef('travel.ticketing_read_before_branch'::regproc);
 modified:=replace(src,'travel.booking(r.draft,(SELECT k.booking_index FROM finance.ticket_open_items k WHERE (k.tenant_id,k.company_id,k.id)=(t,c,i.id)))',
    'travel.item_booking(t,c,i.document_id,i.id,r.draft)');
 IF modified=src THEN RAISE EXCEPTION 'Unexpected supplier reference'; END IF;
 EXECUTE modified;
END $patch$;


-- Only the ticket position and new master source are supplied by the operator.
-- Resolve the party, account and full ticket cost (including services) here.
CREATE FUNCTION travel.receipt_source_plan(w travel.ticket_documents, subject text, day date, policy uuid,
    prev jsonb,nxt jsonb,edits jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=w.tenant_id; c uuid:=w.company_id; i int; pos int; original_idx int; new_idx int;
 old_slots jsonb:=travel.source_slots(t,c,w.id); slots jsonb:='[]'; extras jsonb:='[]';
 keys text[]:=ARRAY['sourceId','purchaseSource','routeId','route','pnr','sector','travelDate'];
 old_part jsonb; part jsonb; line jsonb; lines jsonb:='[]'; item record; head jsonb;
 next_slot int; slot int; old_slot int; parties jsonb; supplier uuid; target uuid; src uuid;
 label text; party text; prior_party text; lookup jsonb:='{}'; grouping text; affected jsonb:='{}';
 fields jsonb:='[]'; legs jsonb:='[]'; risk numeric:=0; mapping jsonb; rule jsonb;
BEGIN
 IF EXISTS(SELECT FROM jsonb_array_elements(edits) x WHERE x->>'kind'='source' AND
   ((x-ARRAY['kind','sourceId','line'])<>'{}' OR x->>'sourceId' IS NULL OR x->>'line' IS NULL
    OR (x->>'line')::int NOT BETWEEN 0 AND jsonb_array_length(prev->'lines')-1)) THEN
  RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514';
 END IF;
 SELECT jsonb_object_agg((x->>'line')::int::text,x->>'sourceId') INTO mapping
 FROM jsonb_array_elements(edits) x WHERE x->>'kind'='source';
 SELECT policy_payload#>'{ticketDirectSaleV1,sources}' INTO STRICT parties
 FROM config.accounting_policy_versions WHERE (tenant_id,company_id,id,status)=(t,c,policy,'approved');
 PERFORM 1 FROM finance.ticket_open_items WHERE (tenant_id,company_id,document_id,kind)=(t,c,w.id,'payable')
    ORDER BY booking_index FOR UPDATE;
 SELECT max(booking_index) INTO next_slot FROM finance.ticket_open_items
 WHERE (tenant_id,company_id,document_id,kind)=(t,c,w.id,'payable');

 FOR i IN 0..jsonb_array_length(nxt->'lines')-1 LOOP
  line:=nxt->'lines'->i;
  original_idx:=travel.booking_no(prev,i);
  old_slot:=coalesce((old_slots->>original_idx)::int,original_idx);
  old_part:=travel.booking(prev,original_idx);
  src:=(old_part->>'sourceId')::uuid;
  target:=coalesce((mapping->>(i::text))::uuid,src);
  IF src IS NULL OR (mapping ? i::text AND target=src) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514';
  END IF;
  grouping:=original_idx||'/'||target;
  new_idx:=(lookup->>grouping)::int;
  IF new_idx IS NULL THEN
   new_idx:=jsonb_array_length(slots);
   lookup:=lookup||jsonb_build_object(grouping,new_idx);
   supplier:=(parties->target::text->>'supplierId')::uuid;
   SELECT jsonb_object_agg(key,value) INTO part FROM jsonb_each(old_part) WHERE key=ANY(keys);
   IF supplier IS NULL OR NOT EXISTS(SELECT FROM finance.ticket_open_items oi
    WHERE (oi.tenant_id,oi.company_id,oi.document_id,oi.kind,oi.booking_index,oi.party_id)=
     (t,c,w.id,'payable',old_slot,(parties->src::text->>'supplierId')::uuid)) THEN
    RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514';
   END IF;
   IF src=target THEN slot:=old_slot;
   ELSE
    SELECT s.name,p.name INTO label,party FROM travel.ticket_master_entries s JOIN travel.ticket_parties p
     ON (p.tenant_id,p.company_id,p.id,p.kind,p.active)=(t,c,supplier,'supplier',true)
     WHERE (s.tenant_id,s.company_id,s.id,s.kind,s.active)=(t,c,target,'source',true) FOR SHARE OF s,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
    next_slot:=next_slot+1; slot:=next_slot;
    part:=part||jsonb_build_object('sourceId',target,'purchaseSource',label);
    affected:=affected||jsonb_build_object(old_slot::text,true);
   END IF;
   slots:=slots||jsonb_build_array(slot);
   IF new_idx=0 THEN head:=part||jsonb_build_object('supplierId',supplier);
   ELSE extras:=extras||jsonb_build_array(part); END IF;
  END IF;
  IF target<>src THEN
   SELECT p.name INTO STRICT prior_party FROM travel.ticket_parties p
    WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(parties->src::text->>'supplierId')::uuid);
   part:=CASE WHEN new_idx=0 THEN head ELSE extras->(new_idx-1) END;
   SELECT p.name INTO STRICT party FROM travel.ticket_parties p
    WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(parties->target::text->>'supplierId')::uuid);
   fields:=fields||jsonb_build_array(jsonb_build_object('label','Ticket '||(i+1)||' · '||(line->>'ticketNumber')||' · Source',
     'before',concat_ws(' · ',old_part->>'purchaseSource',prior_party,w.currency||' '||round((prev->'lines'->i->>'cost')::numeric,2)),
     'after',concat_ws(' · ',part->>'purchaseSource',party,w.currency||' '||round((line->>'cost')::numeric,2))));
   risk:=risk+greatest((prev->'lines'->i->>'cost')::numeric,(line->>'cost')::numeric);
  END IF;
  lines:=lines||jsonb_build_array(CASE WHEN new_idx=0 THEN line-'bookingIndex'
    ELSE line||jsonb_build_object('bookingIndex',new_idx) END);
 END LOOP;
 nxt:=(nxt-keys-'extraBookings')||head||jsonb_build_object('lines',lines);
 IF extras<>'[]' THEN nxt:=nxt||jsonb_build_object('extraBookings',extras); END IF;
 rule:=accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,
    nxt||jsonb_build_object('accountingDate',day,'businessDate',day));
 IF rule->>'policyId' IS DISTINCT FROM policy::text THEN
   RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514';
 END IF;

 -- Compute one signed liability change per immutable slot. Refuse to
 -- re-attribute a paid obligation or one awaiting a supplier payment.
 FOR item IN
  WITH balances AS (
    SELECT (slots->>coalesce((l->>'bookingIndex')::int,0))::int AS n, sum((l->>'cost')::numeric) AS amount
    FROM jsonb_array_elements(lines) l GROUP BY 1
  ), old AS (
    SELECT a.id,a.booking_index AS n,a.party_id,a.purpose,a.control_account_id,b.amount
    FROM finance.ticket_open_items a JOIN finance.current_ticket_open_items b
      ON (a.tenant_id,a.company_id,a.id)=(b.tenant_id,b.company_id,b.id)
    WHERE (a.tenant_id,a.company_id,a.document_id,a.kind)=(t,c,w.id,'payable')
  )
  SELECT coalesce(old.n,balances.n) AS n,old.id,old.party_id,old.purpose,old.control_account_id,
   coalesce(balances.amount,0)-coalesce(old.amount,0) AS delta
  FROM old FULL JOIN balances USING(n) ORDER BY 1
 LOOP
  IF item.delta=0 AND NOT affected ? item.n::text THEN CONTINUE; END IF;
  IF item.id IS NOT NULL THEN
    IF item.purpose<>'trade_payables' OR NOT EXISTS(SELECT FROM finance.ticket_open_items a
      WHERE (a.tenant_id,a.company_id,a.id,a.control_account_id)=(t,c,w.payable_item_id,item.control_account_id))
     OR EXISTS(SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item.id))
     OR EXISTS(SELECT FROM travel.ticket_documents v JOIN travel.ticket_revisions r
       ON (v.tenant_id,v.company_id,v.id,v.revision)=(r.tenant_id,r.company_id,r.document_id,r.revision)
       WHERE (v.tenant_id,v.company_id,v.kind,v.supplier_id)=(t,c,'supplier_payment',item.party_id)
        AND v.status NOT IN ('posted','cancelled') AND r.draft->'allocations' @> jsonb_build_array(jsonb_build_object('itemId',item.id)))
    THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
    supplier:=item.party_id;
  ELSE
    SELECT ord::int-1 INTO STRICT pos FROM jsonb_array_elements_text(slots) WITH ORDINALITY s(n,ord) WHERE n::int=item.n;
    supplier:=(parties->(travel.booking(nxt,pos)->>'sourceId')->>'supplierId')::uuid;
    IF item.delta<=0 THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
  END IF;
  IF item.delta<>0 THEN
   legs:=legs||jsonb_build_array(jsonb_build_object('slot',item.n,'id',item.id,'supplier',supplier,'amount',item.delta));
  END IF;
 END LOOP;
 RETURN jsonb_build_object('draft',nxt,'slots',slots,'legs',legs,'fields',fields,'risk',risk);
END $$;
REVOKE ALL ON FUNCTION travel.receipt_source_plan(travel.ticket_documents,text,date,uuid,jsonb,jsonb,jsonb)
 FROM PUBLIC,erp_app_runtime;


-- The candidate directory returns a display name for eligible staff, not a
-- Supabase subject. Verify identity via workflow_actor_has and route by user ID.
CREATE OR REPLACE FUNCTION travel.receipt_reviewer(t uuid,c uuid,staff uuid,subject text,maker uuid,routing jsonb,stage integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (staff<>maker AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.approve')
   AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.read')
   AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.cost')
   AND accounting.workflow_actor_has(t,c,staff,subject,'accounting.ledger.read')
   AND (routing='{}' OR (finance.approval_candidate_subject(t,c,staff,'supplier_correction') IS NOT NULL
      AND accounting.workflow_actor_has(t,c,staff,subject,'accounting.journal.post')
      AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.post')
      AND CASE WHEN stage=1 THEN staff=(routing->>'secondId')::uuid ELSE
        staff=(routing->>'primaryId')::uuid OR (staff=(routing->>'fallbackId')::uuid AND
         ((routing->>'primaryId')::uuid=maker OR now()>=(routing->>'fallbackAt')::timestamptz)) END))) IS TRUE
$$;

-- Extend the existing preview, approval, replay and central posting path.
-- All supplier IDs and amounts come from the reviewed server-side plan.
DO $patch$
DECLARE src text:=replace(pg_get_functiondef('travel.receipt_control'::regproc),chr(13),''); body text;
BEGIN
 body:=replace(src,'row_number() OVER (ORDER BY a.id)-1 AS pos','row_number() OVER (ORDER BY a.created_at,a.id)-1 AS pos');
 body:=replace(body,'changed_payment boolean:=false;', $s$changed_payment boolean:=false;
  source_plan jsonb; new_items jsonb:='[]'; item_id uuid; entry jsonb;$s$);
 body:=replace(body,$a$ ELSE RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;$a$,
 $b$ ELSIF change->>'kind'='source' THEN
   meta:=meta||jsonb_build_object('ticket',change->'line','sourceId',change->'sourceId');
 ELSE RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;$b$);
 body:=replace(body,' fields:=all_fields;', $b$
 IF edits @> '[{"kind":"source"}]' THEN
   source_plan:=travel.receipt_source_plan(w,subject,day,policy,prev,nxt,edits);
   nxt:=source_plan->'draft';
   meta:=meta||jsonb_build_object('sourceSlots',source_plan->'slots');
   flags:=flags||'["Supplier reassignment"]';
   gross_cost:=gross_cost+(source_plan->>'risk')::numeric;
   all_fields:=all_fields||(source_plan->'fields');
 END IF;
 fields:=all_fields;$b$);
 body:=replace(body,$a$  FOR leg IN
    SELECT travel.booking_payable$a$, $b$  IF source_plan IS NOT NULL THEN
    -- The expense changes only by the net cost correction. Equal-cost
    -- reassignments have just the two payables, with no income or cash leg.
    IF cost_delta<>0 THEN
      entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,
       w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')));
    END IF;
    IF (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(source_plan->'legs') x) IS DISTINCT FROM cost_delta THEN
      RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514';
    END IF;
  ELSE
  FOR leg IN
    SELECT travel.booking_payable$b$);
 body:=replace(body,$a$  END LOOP;
  IF changed_payment THEN$a$, $b$  END LOOP;
  END IF;
  IF changed_payment THEN$b$);
 body:=replace(body,'entries,change,snapshot,effect,rev,routing));',
   'entries,change,snapshot,effect,rev,routing) || coalesce(source_plan->''legs'',''[]''::jsonb));');
 body:=replace(body,'  IF jsonb_array_length(entries)>0 THEN', $b$
  IF source_plan IS NOT NULL THEN
   FOR entry IN SELECT value FROM jsonb_array_elements(source_plan->'legs') LOOP
    item_id:=(entry->>'id')::uuid;
    IF item_id IS NULL THEN
      item_id:=accounting.journal_uuid_v7();
      INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,
        accounting_date,due_date,amount,booking_index)
      SELECT item_id,t,c,w.id,p.id,'payable',ap.purpose,ap.control_account_id,day,day+p.terms_days,
         (entry->>'amount')::numeric,(entry->>'slot')::int
      FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id,p.kind,p.active)=(t,c,(entry->>'supplier')::uuid,'supplier',true);
      IF NOT FOUND THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
      new_items:=new_items||jsonb_build_array(item_id);
    END IF;
    entries:=entries||jsonb_build_array(travel.ticket_line(
     CASE WHEN (entry->>'amount')::numeric>0 THEN 'credit' ELSE 'debit' END,w.currency,abs((entry->>'amount')::numeric),
     'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',item_id));
   END LOOP;
   meta:=meta||jsonb_build_object('createdItems',new_items);
  END IF;
  IF jsonb_array_length(entries)>0 THEN$b$);
 IF strpos(body,'Supplier reassignment')=0 OR strpos(body,'ELSIF change->>''kind''=''source''')=0
   OR strpos(body,'Equal-cost')=0 OR strpos(body,'meta||jsonb_build_object(''createdItems''')=0
   OR strpos(body,'routing) || coalesce(source_plan')=0 THEN RAISE EXCEPTION 'Unexpected receipt controls'; END IF;
 EXECUTE body;
END $patch$;

COMMIT;
