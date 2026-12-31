BEGIN;
SET LOCAL lock_timeout='5s';

-- The existing refund revision, independent approval and journal gateway stay authoritative.
-- No backfill. Historical price and receipt snapshots stay as posted.
CREATE INDEX ticket_refund_sale_posted ON travel.ticket_refund_revisions(tenant_id,company_id,sale_id,refund_id) WHERE status='posted';

CREATE FUNCTION travel.refund_stamp(t uuid,c uuid,s uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(d.revision,d.version,d.customer_id,d.amount,r.draft,
  (SELECT max(version) FROM travel.receipt_edits WHERE (tenant_id,company_id,document_id)=(t,c,s)),
  (SELECT jsonb_agg(jsonb_build_array(i.id,i.party_id,i.amount,i.control_account_id,travel.ticket_remaining(t,c,i.id,i.amount,'infinity')) ORDER BY i.id)
   FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.document_id)=(t,c,s)),
  (SELECT jsonb_agg(id ORDER BY id) FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,sale_id,status)=(t,c,s,'posted')),
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM finance.current_ticket_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,s))
 )::text,'UTF8')),'hex')
 FROM travel.current_tickets() d JOIN travel.current_ticket_revisions r
 ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,s,d.revision)
 WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status)=(t,c,s,'sale','posted')
$$;

-- Claim the expected recovery once. Later receipts of that money are not new entitlements.
CREATE OR REPLACE FUNCTION travel.refund_used(t uuid,c uuid,sale uuid)
RETURNS TABLE(line integer,gross numeric,supplier numeric) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (p->>'line')::int,sum((p->>'gross')::numeric),
  sum(CASE WHEN r.draft#>>'{pricing,plan,parentId}' IS NOT NULL THEN 0 ELSE coalesce(p->>'expected',p->>'supplierCredit')::numeric END)
 FROM travel.ticket_refund_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.draft#>'{pricing,lines}') p
 WHERE (r.tenant_id,r.company_id,r.sale_id,r.status)=(t,c,sale,'posted') GROUP BY 1
$$;

CREATE OR REPLACE FUNCTION travel.included_services(t uuid,c uuid,sale uuid,n bigint,l jsonb)
RETURNS TABLE(items jsonb,reserved_sell numeric,reserved_cost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH used AS (
   SELECT coalesce(x->>'serviceIndex',r.draft#>>'{pricing,ancillaryIndex}')::int k,
     sum((x->>'gross')::numeric) gross,sum(coalesce(x->>'expected',x->>'supplierCredit')::numeric) cost
   FROM travel.ticket_refund_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.draft#>'{pricing,lines}') x
   WHERE (r.tenant_id,r.company_id,r.sale_id,r.status)=(t,c,sale,'posted') AND (x->>'line')::int=n
     AND r.draft#>>'{pricing,plan,parentId}' IS NULL GROUP BY 1
 ), svc AS (
 SELECT a,idx,(a->>'sell')::numeric+(a->>'agencyFee')::numeric-coalesce(u.gross,0) gross,
    (a->>'cost')::numeric-coalesce(u.cost,0) cost,(a->>'purchaseSourceId')::uuid src
 FROM travel.receipt_purchases(t,c,sale,n,l) x(a,idx) LEFT JOIN used u ON u.k=idx
 )
 SELECT jsonb_agg(jsonb_build_object('index',idx,'service',a->>'service','reference',a->>'reference',
  'details',a->>'details','source',coalesce(ca.name,m.name),'card',CASE WHEN ca.id IS NOT NULL THEN jsonb_build_object('id',ca.id,'name',ca.name) END,
  'gross',gross::text,'supplierCredit',cost::text,'refunded',gross<=0,
  'payable',CASE WHEN ca.id IS NOT NULL OR i.id IS NULL THEN '0' ELSE greatest(0,travel.ticket_remaining(t,c,i.id,i.amount,'infinity'))::text END) ORDER BY idx),
  coalesce(sum(gross),0),coalesce(sum(cost),0)
 FROM svc LEFT JOIN travel.card_sources ca ON (ca.tenant_id,ca.company_id,ca.id)=(t,c,src)
 LEFT JOIN travel.ticket_master_entries m ON (m.tenant_id,m.company_id,m.id)=(t,c,src)
 LEFT JOIN finance.ticket_open_items u ON (u.tenant_id,u.company_id,u.document_id,u.purchase_source_id)=(t,c,sale,src)
 LEFT JOIN finance.current_ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,coalesce(u.id,travel.booking_payable(t,c,sale,n::int-1)))
$$;

-- Credit held for the corrected customer is separate from cash and from the original sale due.
CREATE VIEW travel.refund_carry AS
 SELECT r.tenant_id,r.company_id,r.sale_id,r.id,r.refund_id,
 coalesce((r.draft#>>'{pricing,plan,parentId}')::uuid,r.refund_id) root,
 (r.draft->>'entryDate')::date AS day,(r.breakdown->>'customerId')::uuid customer_id,
 (r.breakdown->>'arAccount')::uuid account_id,(r.breakdown->>'arPurpose')::accounting.control_account_purpose purpose,
 (r.breakdown->>'carry')::numeric amount
 FROM travel.ticket_refund_revisions r WHERE r.status='posted' AND r.breakdown ? 'carry'
    AND (r.breakdown->>'carry')::numeric<>0;
REVOKE ALL ON travel.refund_carry FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.refund_progress(r travel.ticket_refund_revisions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH items AS (
  SELECT i.value AS x,(i.value->>'expected')::numeric expected,
   (i.value->>'expected')::numeric-(i.value->>'supplierCredit')::numeric-coalesce((
    SELECT sum((v->>'supplierCredit')::numeric) FROM travel.ticket_refund_revisions f
    CROSS JOIN LATERAL jsonb_array_elements(f.draft#>'{pricing,lines}') v
    WHERE (f.tenant_id,f.company_id,f.sale_id,f.status)=(r.tenant_id,r.company_id,r.sale_id,'posted')
     AND f.draft#>>'{pricing,plan,parentId}'=r.refund_id::text AND v->>'line'=i.value->>'line'
     AND (v->>'serviceIndex') IS NOT DISTINCT FROM (i.value->>'serviceIndex')),0) remaining,
    r.breakdown->'parts'->(seq::int-1)->>'source' AS source
   FROM jsonb_array_elements(r.draft#>'{pricing,lines}') WITH ORDINALITY i(value,seq)
 ), summary AS (
 SELECT coalesce((SELECT sum(amount) FROM travel.refund_carry q WHERE (q.tenant_id,q.company_id,q.root)=(r.tenant_id,r.company_id,r.refund_id)),0) customer,
 coalesce(sum(remaining),0) supplier,coalesce(bool_or(x->>'mode' IN ('disputed','rejected') AND remaining>0),false) disputed,
 jsonb_agg(jsonb_build_object('line',x->'line','serviceIndex',x->'serviceIndex','source',source,'remaining',remaining::text,'mode',x->>'mode','expected',expected::text)) parts
 FROM items)
 SELECT CASE WHEN r.status='posted' AND r.draft#>'{pricing,plan}' IS NOT NULL AND r.draft#>>'{pricing,plan,parentId}' IS NULL
 THEN jsonb_build_object('items',parts,'customer',customer::text,'supplier',supplier::text,'disputed',disputed,
 'overdue',coalesce((supplier>0 OR (customer>0 AND r.draft#>>'{pricing,plan,hold}'='pending')) AND
 (r.draft#>>'{pricing,plan,dueDate}')::date<(SELECT (statement_timestamp() AT TIME ZONE timezone)::date FROM platform.companies WHERE (tenant_id,id)=(r.tenant_id,r.company_id)),false)) END FROM summary
$$;

CREATE FUNCTION travel.refund_route(t uuid,c uuid,s uuid,l int,k int)
RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT travel.recovery_item(t,c,s,jsonb_build_object('tickets',jsonb_build_array(l),'pricing',jsonb_build_object('ancillaryIndex',k)))
$$;


CREATE FUNCTION travel.refund_plan(t uuid,c uuid,d jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE s uuid:=(d->>'saleId')::uuid;p jsonb:=d->'pricing'; plan jsonb:=p->'plan'; par uuid:=(plan->>'parentId')::uuid;
 sale travel.ticket_documents%ROWTYPE; ar finance.current_ticket_open_items%ROWTYPE;
 original jsonb; x jsonb; prior jsonb; ticket jsonb; svc record; part jsonb; item uuid; target uuid;
 gross numeric:=0; paid numeric:=0; recovered numeric:=0; wanted numeric:=0; off_total numeric:=0;
 fee numeric:=travel.ticket_amount(p->>'agencyFee',true);penalty numeric:=travel.ticket_amount(p->>'airlinePenalty',true);
 amount numeric; cost numeric; expected numeric; g numeric; v numeric; due numeric; applied numeric; credit numeric; payout numeric; held numeric;
 k int; l int; label text; mode text; cat text:=plan->>'kind'; stamp text; ap finance.current_ticket_open_items%ROWTYPE;
 parts jsonb:='[]'; dt date:=(d->>'entryDate')::date; info jsonb; original_day date; rem numeric; offset_used numeric;
BEGIN
 SELECT * INTO STRICT sale FROM travel.current_tickets() WHERE (tenant_id,company_id,id,kind,status)=(t,c,s,'sale','posted');
 SELECT draft INTO STRICT original FROM travel.current_ticket_revisions WHERE (tenant_id,company_id,document_id,revision)=(t,c,s,sale.revision);
 SELECT * INTO STRICT ar FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,s);
 stamp:=travel.refund_stamp(t,c,s);
 IF stamp IS NULL OR plan->>'stamp' IS DISTINCT FROM stamp THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514';END IF;
 IF cat IS NULL OR cat NOT IN ('partial','full','tax','service','unused','involuntary','void','settlement')
 OR p ? 'ancillaryIndex' OR (cat='settlement')<>(par IS NOT NULL) OR nullif(btrim(plan->>'reason'),'') IS NULL
 OR plan->>'hold' IS NULL OR plan->>'hold' NOT IN ('credit','pending') OR jsonb_typeof(plan->'payouts') IS DISTINCT FROM 'array'
 OR jsonb_array_length(plan->'payouts')>20 OR (penalty>0 AND coalesce(p->>'penaltyBearer','') NOT IN ('agency','customer'))
 OR (SELECT count(*)<>count(DISTINCT (y->>'line',y->>'serviceIndex')) FROM jsonb_array_elements(p->'lines') y)
 OR (SELECT jsonb_agg(DISTINCT (y->>'line')::int ORDER BY (y->>'line')::int) FROM jsonb_array_elements(p->'lines') y)
 IS DISTINCT FROM (SELECT jsonb_agg(n::int ORDER BY n::int) FROM jsonb_array_elements_text(d->'tickets') n)
 THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';END IF;
 IF par IS NOT NULL THEN
   SELECT travel.refund_progress(r),(r.draft->>'entryDate')::date INTO prior,original_day FROM travel.ticket_refund_revisions r
   WHERE (r.tenant_id,r.company_id,r.sale_id,r.refund_id,r.status)=(t,c,s,par,'posted');
   IF prior IS NULL OR dt<original_day OR fee+penalty<>0 THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
  l:=(x->>'line')::int;k:=(x->>'serviceIndex')::int;
  ticket:=original->'lines'->(l-1);g:=travel.ticket_amount(x->>'gross',true);v:=travel.ticket_amount(x->>'supplierCredit',true);
  expected:=travel.ticket_amount(x->>'expected',true);mode:=x->>'mode';target:=(x->>'accountId')::uuid;
  IF ticket IS NULL OR l<1 OR k<1 OR mode IS NULL OR expected IS NULL OR v>expected OR
   mode NOT IN ('offset','credit','deposit','card','disputed','pending','rejected') OR
   (mode IN ('pending','disputed','rejected') AND v<>0) OR (mode='deposit')<>(target IS NOT NULL)
   OR (mode='deposit' AND NOT EXISTS(SELECT FROM config.ticketing_cash_accounts a WHERE (a.tenant_id,a.company_id,a.account_id)=(t,c,target) AND a.effective_from<=dt))
   OR (cat='service' AND k IS NULL) OR (cat IN ('unused','tax','void') AND k IS NOT NULL)
   THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
  SELECT * INTO svc FROM travel.included_services(t,c,s,l,ticket);
  label:=travel.booking(original,travel.booking_no(original,l-1))->>'purchaseSource';
  part:=NULL;
  IF k IS NULL THEN
   SELECT (ticket->>'sell')::numeric-svc.reserved_sell-coalesce(sum(u.gross),0),
     (ticket->>'cost')::numeric-svc.reserved_cost-coalesce(sum(u.supplier),0)
     INTO amount,cost FROM travel.refund_used(t,c,s) u WHERE u.line=l;
   IF cat='void' AND (dt<>sale.accounting_date OR g<>amount OR v<>cost OR fee+penalty<>0 OR svc.reserved_sell>0 OR
      EXISTS(SELECT FROM travel.refund_used(t,c,s) u WHERE u.line=l) OR EXISTS(SELECT FROM travel.receipt_edits e
       WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,s) AND e.ticket_service->>'kind'='reissue' AND (e.ticket_service->>'lineIndex')::int=l-1))
    THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
  ELSE
   SELECT a INTO part FROM jsonb_array_elements(svc.items) a WHERE (a->>'index')::int=k;
   amount:=(part->>'gross')::numeric;cost:=(part->>'supplierCredit')::numeric;label:=coalesce(part->>'source',label);
  END IF;
  IF par IS NOT NULL THEN
    SELECT a INTO info FROM jsonb_array_elements(prior->'items') a WHERE (a->>'line')::int=l AND (a->>'serviceIndex')::int IS NOT DISTINCT FROM k;
    IF info IS NULL OR g<>0 OR expected<>v OR v>(info->>'remaining')::numeric THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
  ELSIF g<=0 OR g>amount OR expected>cost OR (cat='full' AND g<>amount) THEN
    RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514';
  END IF;
  IF amount IS NULL OR cost IS NULL OR (part#>>'{card,id}' IS NOT NULL AND mode NOT IN ('pending','rejected','disputed','card'))
    OR (mode='card' AND part#>>'{card,id}' IS NULL) THEN RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514'; END IF;
  item:=travel.refund_route(t,c,s,l,k);
  SELECT * INTO STRICT ap FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,item);
  IF mode IN ('offset','credit') THEN
    SELECT payable INTO rem FROM travel.ticket_supplier_capacity(t,c,item,ap.amount,dt);
    SELECT coalesce(sum((z->>'offset')::numeric),0) INTO offset_used FROM jsonb_array_elements(parts) z WHERE z->>'item'=item::text;
    IF rem IS NULL OR (mode='offset' AND v>greatest(rem-offset_used,0)) THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
    off_total:=off_total+v;
  END IF;
  parts:=parts||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('item',item,'source',label,'ticket',ticket->>'ticketNumber',
     'card',part#>>'{card,id}','offset',CASE WHEN mode IN ('offset','credit') THEN v ELSE 0 END,
     'mode',mode,'amount',v::text,'accountId',target,'purpose',ap.purpose,'control',ap.control_account_id)));
  gross:=gross+g;recovered:=recovered+v; wanted:=wanted+expected;
 END LOOP;
 IF cat='full' AND (SELECT count(*) FROM jsonb_array_elements(original->'lines') WITH ORDINALITY a(z,n)
   CROSS JOIN LATERAL travel.included_services(t,c,s,n,z) sv
   CROSS JOIN LATERAL (SELECT (z->>'sell')::numeric-sv.reserved_sell-coalesce(sum(u.gross),0) AS face FROM travel.refund_used(t,c,s) u WHERE u.line=n
    UNION ALL SELECT (y->>'gross')::numeric FROM jsonb_array_elements(sv.items) y) lines WHERE face>0)<>jsonb_array_length(p->'lines')
 THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';END IF;
 credit:=gross-fee-CASE WHEN p->>'penaltyBearer'='customer' THEN penalty ELSE 0 END;
 due:=travel.ticket_remaining(t,c,s,ar.amount,'infinity');
 IF credit<0 OR due<0 OR due<>travel.ticket_remaining(t,c,s,ar.amount,dt) THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514';END IF;
 applied:=least(credit,due); payout:=coalesce((prior->>'customer')::numeric,credit-applied);
 FOR x IN SELECT value FROM jsonb_array_elements(plan->'payouts') LOOP
   IF nullif(btrim(x->>'reference'),'') IS NULL OR NOT EXISTS(SELECT FROM config.ticketing_cash_accounts a JOIN accounting.accounts ca
     ON (ca.tenant_id,ca.company_id,ca.id)=(t,c,a.account_id) WHERE (a.tenant_id,a.company_id,a.account_id)=(t,c,(x->>'accountId')::uuid)
      AND ca.status='active' AND ca.classification='asset' AND NOT ca.is_control_account AND ca.is_posting_account AND a.effective_from<=dt)
    THEN RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514'; END IF;
   paid:=paid+travel.ticket_amount(x->>'amount',false);
 END LOOP;
 IF paid>payout OR (par IS NOT NULL AND paid+recovered<=0) OR
   (paid>0 AND nullif(btrim(plan->>'payee'),'') IS NULL) OR
   EXISTS(SELECT FROM jsonb_array_elements(plan->'payouts') q GROUP BY q->>'accountId',lower(btrim(q->>'reference')) HAVING count(*)>1)
 THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';END IF;
 held:=payout-paid;
 RETURN jsonb_build_object('gross',gross::text,'netCredit',credit::text,'supplierCredit',recovered::text,'expected',wanted::text,'dueBefore',due::text,
   'dueOffset',applied::text,'dueAfter',(due-applied)::text,'payout',payout::text,'paidNow',paid::text,'held',held::text,'carry',(CASE WHEN par IS NOT NULL THEN -paid ELSE held END)::text,
   'arAccount',ar.control_account_id,'arPurpose',ar.purpose,'customerId',ar.party_id,'supplierOffset',off_total::text,'parts',parts,'stamp',stamp);
END $$;


CREATE FUNCTION travel.refund_plan_lines(t uuid,c uuid,s uuid,d jsonb,b jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE x record; ln jsonb:='[]'; ar finance.current_ticket_open_items%ROWTYPE; amount numeric; ccy text; r jsonb; v jsonb;
BEGIN
 SELECT currency INTO STRICT ccy FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,s);
 SELECT * INTO STRICT ar FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,s);
 IF d->>'action' IS DISTINCT FROM 'applied' OR length(btrim(d#>>'{pricing,plan,reason}'))<3
   OR nullif(btrim(d->>'raNumber'),'') IS NULL
   OR (d#>>'{pricing,plan,dueDate}')::date<(d->>'entryDate')::date
   OR ((b->>'held')::numeric>0 AND d#>>'{pricing,plan,hold}'='pending' OR (b->>'expected')::numeric>(b->>'supplierCredit')::numeric) AND d#>>'{pricing,plan,dueDate}' IS NULL
 THEN RAISE EXCEPTION 'REFUND_EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
 -- Different bank references are preserved in the immutable refund detail.
 FOR x IN SELECT (q->>'accountId')::uuid target,sum((q->>'amount')::numeric) v FROM jsonb_array_elements(d#>'{pricing,plan,payouts}') q GROUP BY 1 ORDER BY 1 LOOP
   ln:=ln||jsonb_build_array(travel.ticket_line('credit',ccy,x.v,'asset',jsonb_build_object('kind','account','accountId',x.target)));
 END LOOP;
 amount:=(b->>'carry')::numeric;
 IF amount<>0 THEN
   ln:=ln||jsonb_build_array(travel.ticket_line(CASE WHEN amount>0 THEN 'credit' ELSE 'debit' END,ccy,abs(amount),'asset',
      jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',s));
 END IF;
 FOR x IN SELECT CASE WHEN a->>'mode' IN ('offset','credit') THEN 'offset' ELSE a->>'mode' END method,
   CASE a->>'mode' WHEN 'deposit' THEN (a->>'accountId')::uuid WHEN 'card' THEN (a->>'card')::uuid ELSE (a->>'item')::uuid END target,
   sum((a->>'amount')::numeric) v
   FROM jsonb_array_elements(b->'parts') a WHERE (a->>'amount')::numeric>0 GROUP BY 1,2 ORDER BY 1,2 LOOP
   IF x.method='offset' THEN
     SELECT travel.ticket_line('debit',ccy,x.v,'liability',jsonb_build_object('kind','control','purpose',i.purpose,'scopeQualifier','default'),'ticket_supplier',x.target)
       INTO STRICT r FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,x.target);
   ELSE
     IF x.method='card' AND NOT EXISTS(SELECT FROM travel.card_sources ca WHERE (ca.tenant_id,ca.company_id,ca.id,ca.status)=(t,c,x.target,'active') AND ca.effective_from<=(d->>'entryDate')::date) THEN
       RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514';
     END IF;
     r:=travel.ticket_line('debit',ccy,x.v,CASE WHEN x.method='card' THEN 'liability' ELSE 'asset' END,jsonb_build_object('kind','account','accountId',x.target));
   END IF;
   ln:=ln||jsonb_build_array(r);
 END LOOP;
 RETURN ln;
END $$;

CREATE OR REPLACE VIEW travel.refund_offsets AS
 SELECT r.tenant_id,r.company_id,r.id,r.sale_id AS document_id,i.id AS item_id,(r.draft->>'entryDate')::date AS accounting_date,
  CASE WHEN i.kind='receivable' THEN (r.breakdown->>'dueOffset')::numeric ELSE (r.breakdown->>'supplierOffset')::numeric END amount
 FROM travel.ticket_refund_revisions r JOIN finance.ticket_open_items i
 ON (i.tenant_id,i.company_id,i.document_id)=(r.tenant_id,r.company_id,r.sale_id)
 WHERE r.status='posted' AND (i.kind='receivable' OR (NOT (r.breakdown ? 'parts') AND i.id=travel.recovery_item(r.tenant_id,r.company_id,r.sale_id,r.draft)))
 UNION ALL SELECT r.tenant_id,r.company_id,r.id,r.sale_id,(a->>'item')::uuid,(r.draft->>'entryDate')::date,sum((a->>'offset')::numeric)
 FROM travel.ticket_refund_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.breakdown->'parts') a
 WHERE r.status='posted' AND (a->>'offset')::numeric>0 GROUP BY r.id,(a->>'item')::uuid;

REVOKE ALL ON FUNCTION travel.refund_stamp(uuid,uuid,uuid),travel.refund_progress(travel.ticket_refund_revisions),
 travel.refund_route(uuid,uuid,uuid,int,int),travel.refund_plan(uuid,uuid,jsonb),travel.refund_plan_lines(uuid,uuid,uuid,jsonb,jsonb)
 FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('finance.receipt_items_as_of'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$WHERE b.retained>0 AND b.day<=at_day$old$)=0 THEN RAISE EXCEPTION 'Unexpected finance.receipt_items_as_of definition';END IF;
 f:=replace(f,$old$WHERE b.retained>0 AND b.day<=at_day$old$,$new$WHERE b.retained>0 AND b.day<=at_day
 UNION ALL SELECT h.root,h.tenant_id,h.company_id,h.sale_id,h.customer_id,i.kind,h.purpose,h.account_id,min(h.day),min(h.day),-sum(h.amount)
 FROM travel.refund_carry h JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(h.tenant_id,h.company_id,h.sale_id)
 WHERE h.day<=at_day GROUP BY h.root,h.tenant_id,h.company_id,h.sale_id,h.customer_id,i.kind,h.purpose,h.account_id HAVING sum(h.amount)>0$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_statement'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$    UNION ALL
    SELECT e.id,i.document_id,e.day$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition';END IF;
 f:=replace(f,$old$    UNION ALL
    SELECT e.id,i.document_id,e.day$old$,$new$    WHERE NOT EXISTS(SELECT FROM travel.refund_carry h WHERE (h.tenant_id,h.company_id,h.root)=(t,c,i.id))
    UNION ALL SELECT h.id,h.sale_id,h.day,h.day,'refund',greatest(-h.amount,0),greatest(h.amount,0),
      -sum(h.amount) OVER (PARTITION BY h.root ORDER BY h.day,h.id)
    FROM travel.refund_carry h WHERE (h.tenant_id,h.company_id,h.customer_id)=(t,c,party) AND h.day<=as_of
    UNION ALL
    SELECT e.id,i.document_id,e.day$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.refund_pricing'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$BEGIN
 SELECT * INTO STRICT sale$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_pricing definition';END IF;
 f:=replace(f,$old$BEGIN
 SELECT * INTO STRICT sale$old$,$new$BEGIN
 IF p ? 'plan' THEN RETURN travel.refund_plan(t,c,d);END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p->'lines') x WHERE x-ARRAY['line','gross','supplierCredit'] <> '{}'::jsonb) THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';END IF;
 SELECT * INTO STRICT sale$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.refund_review'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$((b->>'payout')::numeric>0 AND$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$((b->>'payout')::numeric>0 AND$old$,$new$(NOT (p ? 'plan') AND (b->>'payout')::numeric>0 AND$new$);
 IF strpos(f,$old$(b->>'supplierOffset')::numeric>least$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$(b->>'supplierOffset')::numeric>least$old$,$new$NOT (p ? 'plan') AND (b->>'supplierOffset')::numeric>least$new$);
 IF strpos(f,$old$('credit','asset',(d->'customer'->>'accountId')::uuid,(b->>'payout')::numeric)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$('credit','asset',(d->'customer'->>'accountId')::uuid,(b->>'payout')::numeric)$old$,$new$('credit','asset',(d->'customer'->>'accountId')::uuid,CASE WHEN p ? 'plan' THEN 0 ELSE (b->>'payout')::numeric END)$new$);
 IF strpos(f,$old$(b->>'supplierCredit')::numeric-(b->>'supplierOffset')::numeric$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$(b->>'supplierCredit')::numeric-(b->>'supplierOffset')::numeric$old$,$new$CASE WHEN p ? 'plan' THEN 0 ELSE (b->>'supplierCredit')::numeric-(b->>'supplierOffset')::numeric END$new$);
 IF strpos(f,$old$IF (b->>'supplierOffset')::numeric>0 THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$IF (b->>'supplierOffset')::numeric>0 THEN$old$,$new$IF p ? 'plan' THEN
   entries:=entries||travel.refund_plan_lines(t,c,sale.id,d,b);
 ELSIF (b->>'supplierOffset')::numeric>0 THEN$new$);
 IF strpos(f,$old$(l->>'subledger_id'=ap.id::text$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition';END IF;
 f:=replace(f,$old$(l->>'subledger_id'=ap.id::text$old$,$new$EXISTS(SELECT FROM jsonb_array_elements(b->'parts') part WHERE part->>'item'=l->>'subledger_id' AND part->>'control'<>l->>'account_id') OR
 (l->>'subledger_id'=ap.id::text$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('finance.approval_snapshot'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$'cashPayout',prepared#>>'{breakdown,payout}'$old$)=0 THEN RAISE EXCEPTION 'Unexpected finance.approval_snapshot definition';END IF;
 f:=replace(f,$old$'cashPayout',prepared#>>'{breakdown,payout}'$old$,$new$'cashPayout',coalesce(prepared#>>'{breakdown,paidNow}',prepared#>>'{breakdown,payout}')$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_refund_record'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$'journalId',refund.journal_id$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_record definition';END IF;
 f:=replace(f,$old$'journalId',refund.journal_id$old$,$new$'progress',travel.refund_progress(refund),'journalId',refund.journal_id$new$);
 EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_refund_draft'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$WHERE search_text='' OR strpos$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$WHERE search_text='' OR strpos$old$,$new$WHERE (input->>'saleId' IS NULL OR (l.revision).sale_id=(input->>'saleId')::uuid)
       AND CASE input->>'queue'
        WHEN 'review' THEN (l.revision).status IN ('submitted','approved')
        WHEN 'customer' THEN (entry.record#>>'{progress,customer}')::numeric>0
        WHEN 'supplier' THEN (entry.record#>>'{progress,supplier}')::numeric>0
        WHEN 'disputed' THEN (entry.record#>>'{progress,disputed}')::boolean
        WHEN 'overdue' THEN (entry.record#>>'{progress,overdue}')::boolean
        WHEN 'closed' THEN (l.revision).status='posted' AND coalesce((entry.record#>>'{progress,customer}')::numeric,0)+coalesce((entry.record#>>'{progress,supplier}')::numeric,0)=0
        ELSE true END
       AND (search_text='' OR strpos$new$);
 IF strpos(f,$old$'raNumber')),search_text)>0$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$'raNumber')),search_text)>0$old$,$new$'raNumber')),search_text)>0)$new$);
 IF strpos(f,$old$'supplierControlAccount',(SELECT$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$'supplierControlAccount',(SELECT$old$,$new$'stamp',travel.refund_stamp(tenant,company,sale.id),
      'previousCredit',(SELECT coalesce(sum((a.breakdown->>'netCredit')::numeric),0)::text FROM travel.ticket_refund_revisions a WHERE (a.tenant_id,a.company_id,a.sale_id,a.status)=(tenant,company,sale.id,'posted')),
      'previousRecovery',(SELECT coalesce(sum((a.breakdown->>'supplierCredit')::numeric),0)::text FROM travel.ticket_refund_revisions a WHERE (a.tenant_id,a.company_id,a.sale_id,a.status)=(tenant,company,sale.id,'posted')),
      'branch',(SELECT br.name FROM accounting.journal_entries j JOIN platform.branches br ON (br.tenant_id,br.company_id,br.id)=(tenant,company,j.branch_id) WHERE (j.tenant_id,j.company_id,j.id)=(tenant,company,sale.journal_id)),
      'phone',CASE WHEN accounting.workflow_actor_has(tenant,company,actor,subject,'travel.master.read') THEN r.draft->>'customerPhone' END,
      'collections',coalesce((SELECT jsonb_agg(jsonb_build_object('method',x->>'method','name',a.name,'accountId',a.id,'amount',x->>'amount') ORDER BY al.accounting_date,al.id)
        FROM finance.current_ticket_allocations al JOIN travel.current_tickets() v ON (v.tenant_id,v.company_id,v.id,v.status)=(tenant,company,al.document_id,'posted')
        JOIN travel.current_ticket_revisions vr ON (vr.tenant_id,vr.company_id,vr.document_id,vr.revision)=(tenant,company,v.id,v.revision)
        CROSS JOIN LATERAL jsonb_array_elements(vr.draft->'payments') x
        JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(tenant,company,(x->>'accountId')::uuid)
        WHERE (al.tenant_id,al.company_id,al.item_id)=(tenant,company,sale.id) AND al.amount>0 AND v.customer_id=sale.customer_id
          AND v.amount=al.amount),'[]'::jsonb),
      'supplierControlAccount',(SELECT$new$);
 IF strpos(f,$old$'ancillaries',coalesce(svc.items$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$'ancillaries',coalesce(svc.items$old$,$new$'payable',coalesce((SELECT greatest(0,travel.ticket_remaining(tenant,company,i.id,i.amount,'infinity'))::text FROM finance.current_ticket_open_items i
           WHERE (i.tenant_id,i.company_id,i.id)=(tenant,company,travel.booking_payable(tenant,company,sale.id,line_no::int-1))),'0'),
          'history',coalesce((SELECT jsonb_agg(jsonb_build_object('old',e.ticket_service->>'originalTicket','next',e.ticket_service->>'linkedTicket',
           'fare',coalesce(travel.current_service(e)->>'fareDifference','0'),'penalty',coalesce(travel.current_service(e)->>'airlinePenalty','0')) ORDER BY e.version)
           FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id,e.document_id)=(tenant,company,sale.id) AND e.ticket_service->>'kind'='reissue'
            AND (e.ticket_service->>'lineIndex')::int=line_no-1),'[]'::jsonb),
          'ancillaries',coalesce(svc.items$new$);
 IF strpos(f,$old$IF proposed ? 'pricing' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$IF proposed ? 'pricing' THEN$old$,$new$IF proposed#>'{pricing,plan}' IS NOT NULL AND
    ((proposed#>>'{pricing,plan,parentId}' IS NOT NULL AND NOT travel.refund_can_read(tenant,company,(proposed#>>'{pricing,plan,parentId}')::uuid,subject))
    OR proposed#>>'{supplier,accountId}' IS NOT NULL OR proposed#>>'{customer,accountId}' IS NOT NULL)
   THEN RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';END IF;
   IF proposed ? 'pricing' THEN$new$);
 IF strpos(f,$old$OR ((leg->>'amount')::numeric>0 AND leg->>'accountId' IS NULL)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition';END IF;
 f:=replace(f,$old$OR ((leg->>'amount')::numeric>0 AND leg->>'accountId' IS NULL)$old$,$new$OR (proposed#>'{pricing,plan}' IS NULL AND (leg->>'amount')::numeric>0 AND leg->>'accountId' IS NULL)$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_refund_compare'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$'source',source.draft->>'purchaseSource'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_compare definition';END IF;
 f:=replace(f,$old$'source',source.draft->>'purchaseSource'$old$,$new$'source',travel.booking(source.draft,travel.booking_no(source.draft,ticket.line_number-1))->>'purchaseSource'$new$);
 IF strpos(f,$old$(SELECT (p->>'supplierCredit')::numeric(20,4)::text$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_compare definition';END IF;
 f:=replace(f,$old$(SELECT (p->>'supplierCredit')::numeric(20,4)::text$old$,$new$(SELECT sum((p->>'supplierCredit')::numeric)::numeric(20,4)::text$new$);
 EXECUTE f;
END $upgrade$;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.sale_receipt_register'::regproc),chr(13),'');
BEGIN
 IF strpos(f,$old$CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') WITH ORDINALITY extras(a,idx)
          LEFT JOIN travel.ticket_refund_revisions f ON (f.tenant_id,f.company_id,f.sale_id,f.status)=(tenant,company,d.id,'posted')
            AND (f.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (f.draft#>>'{tickets,0}')::int=n$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.sale_receipt_register definition';END IF;
 f:=replace(f,$old$CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') WITH ORDINALITY extras(a,idx)
          LEFT JOIN travel.ticket_refund_revisions f ON (f.tenant_id,f.company_id,f.sale_id,f.status)=(tenant,company,d.id,'posted')
            AND (f.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (f.draft#>>'{tickets,0}')::int=n$old$,$new$CROSS JOIN LATERAL travel.receipt_purchases(tenant,company,d.id,n,l) extras(a,idx)
          LEFT JOIN LATERAL (SELECT jsonb_build_object(
            'netCredit',sum(CASE WHEN (fr.breakdown->>'gross')::numeric>0 THEN (fr.breakdown->>'netCredit')::numeric*(v->>'gross')::numeric/(fr.breakdown->>'gross')::numeric ELSE 0 END)::numeric(20,4),
            'supplierCredit',sum((v->>'supplierCredit')::numeric)) breakdown
            FROM travel.ticket_refund_revisions fr CROSS JOIN LATERAL jsonb_array_elements(fr.draft#>'{pricing,lines}') v
            WHERE (fr.tenant_id,fr.company_id,fr.sale_id,fr.status)=(tenant,company,d.id,'posted')
              AND coalesce(v->>'serviceIndex',fr.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (v->>'line')::int=n) f ON true$new$);
 EXECUTE f;
END $upgrade$;

COMMIT;
