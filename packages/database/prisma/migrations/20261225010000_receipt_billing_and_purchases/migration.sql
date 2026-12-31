-- Receipt ownership changes and independent purchases. No changes to posted rows.
BEGIN;
SET LOCAL lock_timeout='8s';
CREATE INDEX receipt_buyer_history ON travel.receipt_edits(tenant_id,company_id,document_id,version DESC)
 WHERE financial_change->>'kind'='buyer';
CREATE VIEW travel.buyer_moves WITH(security_invoker=true) AS
 SELECT tenant_id,company_id,document_id,id,version,(financial_change->>'day')::date AS day,
        (financial_change->>'buyerId')::uuid AS buyer_id,(financial_change->>'fromId')::uuid AS old_id,
        (financial_change->>'purpose')::accounting.control_account_purpose AS purpose,
        (financial_change->>'account')::uuid AS account_id,(financial_change->>'retained')::numeric AS retained,
        financial_change->'held' AS held, (financial_change->>'terms')::int AS terms
 FROM travel.receipt_edits WHERE financial_change->>'kind'='buyer';

-- Preserve the original voucher. Reduce only the amount applied to the sale.
CREATE VIEW finance.receipt_gross_allocations WITH(security_invoker=true) AS
 SELECT a.id,
    a.tenant_id,
    a.company_id,
    a.document_id,
    a.item_id,
    a.accounting_date,
    COALESCE(z.amount, p.collection_amount, a.amount) AS amount
   FROM finance.ticket_receipt_allocations a
     JOIN travel.ticket_documents v ON v.tenant_id = a.tenant_id AND v.company_id = a.company_id AND v.id = a.document_id
     LEFT JOIN travel.receipt_prices p ON v.direct_posting AND v.plan_sale_id = a.item_id AND p.tenant_id = a.tenant_id AND p.company_id = a.company_id AND p.document_id = a.item_id
     LEFT JOIN travel.revised_vouchers z ON z.tenant_id = a.tenant_id AND z.company_id = a.company_id AND z.voucher_id = a.document_id AND z.sale_id = a.item_id;
CREATE OR REPLACE VIEW finance.current_ticket_allocations AS
 SELECT a.id,a.tenant_id,a.company_id,a.document_id,a.item_id,a.accounting_date,
   (a.amount-coalesce((SELECT sum((b.held->>a.id::text)::numeric) FROM travel.buyer_moves b
     WHERE (b.tenant_id,b.company_id,b.document_id)=(a.tenant_id,a.company_id,a.item_id)),0))::numeric(20,4) AS amount
 FROM finance.receipt_gross_allocations a;
CREATE OR REPLACE VIEW finance.dated_ticket_allocations AS
 SELECT a.id,
    a.tenant_id,
    a.company_id,
    a.document_id,
    a.item_id,
    a.accounting_date,
    a.amount - COALESCE(x.total, 0::numeric) AS amount
   FROM finance.receipt_gross_allocations a
     LEFT JOIN LATERAL ( SELECT sum((e.financial_change ->> 'paymentDelta'::text)::numeric) AS total
           FROM travel.receipt_change_parts e
          WHERE e.tenant_id = a.tenant_id AND e.company_id = a.company_id AND e.document_id = a.item_id AND (e.financial_change ->> 'voucherId'::text) = a.document_id::text) x ON true
UNION ALL
 SELECT e.id,
    e.tenant_id,
    e.company_id,
    (e.financial_change ->> 'voucherId'::text)::uuid AS document_id,
    e.document_id AS item_id,
    (e.financial_change ->> 'day'::text)::date AS accounting_date,
    (e.financial_change ->> 'paymentDelta'::text)::numeric AS amount
   FROM travel.receipt_change_parts e
  WHERE ((e.financial_change ->> 'paymentDelta'::text)::numeric) <> 0::numeric
 UNION ALL SELECT b.id,b.tenant_id,b.company_id,b.document_id,b.document_id,b.day,-b.retained
 FROM travel.buyer_moves b WHERE b.retained>0;

CREATE FUNCTION finance.receipt_items_as_of(at_day date)
 RETURNS SETOF finance.current_ticket_open_items LANGUAGE sql STABLE SET search_path TO pg_catalog AS $body$
 SELECT i.id,i.tenant_id,i.company_id,i.document_id,coalesce(b.buyer_id,i.party_id),i.kind,
    coalesce(b.purpose,i.purpose),coalesce(b.account_id,i.control_account_id),i.accounting_date,
    coalesce(i.accounting_date+b.terms,i.due_date),
    (CASE WHEN i.kind='receivable' THEN coalesce(p.sale_amount,i.amount)
     ELSE i.amount+coalesce((SELECT sum(e.cost) FROM travel.receipt_item_activity e
       WHERE (e.tenant_id,e.company_id,e.document_id,e.item_id)=(i.tenant_id,i.company_id,i.document_id,i.id)),0)
    END)::numeric(20,4)
 FROM finance.ticket_open_items i LEFT JOIN travel.receipt_prices p ON (p.tenant_id,p.company_id,p.document_id)=(i.tenant_id,i.company_id,i.document_id)
 LEFT JOIN LATERAL (SELECT * FROM travel.buyer_moves m WHERE i.kind='receivable'
   AND (m.tenant_id,m.company_id,m.document_id)=(i.tenant_id,i.company_id,i.document_id)
   AND m.day<=at_day ORDER BY m.version DESC LIMIT 1) b ON true
 UNION ALL SELECT b.id,b.tenant_id,b.company_id,b.document_id,b.old_id,i.kind,
    (e.financial_change->>'oldPurpose')::accounting.control_account_purpose,(e.financial_change->>'oldAccount')::uuid,
    b.day,b.day,-b.retained
 FROM travel.buyer_moves b JOIN travel.receipt_edits e ON e.id=b.id
 JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(b.tenant_id,b.company_id,b.document_id)
 WHERE b.retained>0 AND b.day<=at_day
$body$;
REVOKE ALL ON FUNCTION finance.receipt_items_as_of(date) FROM PUBLIC;
CREATE OR REPLACE VIEW finance.current_ticket_open_items AS SELECT * FROM finance.receipt_items_as_of('infinity');
ALTER TABLE finance.ticket_open_items ADD COLUMN purchase_source_id uuid,
 ADD CONSTRAINT independent_service_source FOREIGN KEY(tenant_id,company_id,purchase_source_id)
 REFERENCES travel.ticket_master_entries(tenant_id,company_id,id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX receipt_purchase_source ON finance.ticket_open_items(tenant_id,company_id,document_id,purchase_source_id)
 WHERE purchase_source_id IS NOT NULL;

-- Enforce classification even when a client skips the Accounts form.
ALTER TABLE accounting.accounts ADD CONSTRAINT credit_card_purchase_account CHECK (
 account_subtype IS DISTINCT FROM 'credit_card' OR
 (classification='liability' AND reporting_subcategory='current_liability' AND normal_balance='credit'
 AND is_posting_account AND NOT is_control_account AND NOT is_contra)) NOT VALID;
CREATE VIEW travel.card_sources WITH(security_invoker=true) AS
 SELECT * FROM accounting.accounts WHERE account_subtype='credit_card' AND classification='liability'
 AND reporting_subcategory='current_liability' AND normal_balance='credit'
 AND is_posting_account AND NOT is_control_account AND NOT is_contra;

CREATE FUNCTION travel.purchase_target(t uuid,c uuid,policy uuid,src uuid,dt date,cur text)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO pg_catalog AS $body$
DECLARE result jsonb;
BEGIN
 SELECT jsonb_build_object('name',a.name,'card',a.id) INTO result FROM travel.card_sources a
 WHERE (a.tenant_id,a.company_id,a.id,a.status)=(t,c,src,'active') AND coalesce(a.currency_code,cur)=cur
   AND coalesce(a.effective_from,'-infinity')<=dt AND coalesce(a.effective_to,'infinity')>=dt FOR SHARE;
 IF FOUND THEN RETURN result; END IF;
 SELECT jsonb_build_object('name',s.name,'supplier',p.id) INTO result FROM config.accounting_policy_versions v
 JOIN travel.ticket_master_entries s ON (s.tenant_id,s.company_id,s.kind,s.id,s.active)=(t,c,'source',src,true)
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.kind,p.id,p.active)=(t,c,'supplier',
   (v.policy_payload#>'{ticketDirectSaleV1,sources}'->src::text->>'supplierId')::uuid,true)
 WHERE (v.tenant_id,v.company_id,v.id,v.status)=(t,c,policy,'approved')
    AND v.policy_payload#>'{ticketDirectSaleV1,sources}'->src::text->>'reference'='confirmed_ticket_digest_v1' FOR SHARE OF s,p;
 IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
 RETURN result;
END $body$;
REVOKE ALL ON FUNCTION travel.purchase_target(uuid,uuid,uuid,uuid,date,text) FROM PUBLIC;

CREATE FUNCTION travel.separate_purchases(t uuid,c uuid,doc uuid,d jsonb,parts jsonb DEFAULT '[]')
 RETURNS TABLE(idx integer,src uuid,cost numeric) LANGUAGE sql STABLE SET search_path TO pg_catalog AS $body$
 SELECT (n-1)::int,(a->>'purchaseSourceId')::uuid,(a->>'cost')::numeric
 FROM jsonb_array_elements(d->'lines') WITH ORDINALITY l(x,n)
 CROSS JOIN LATERAL jsonb_array_elements(x->'ancillaries') a WHERE a ? 'purchaseSourceId'
 UNION ALL
 SELECT (a->>'lineIndex')::int,(a->>'purchaseSourceId')::uuid,(a->>'costDelta')::numeric
 FROM travel.receipt_edits e CROSS JOIN LATERAL (SELECT coalesce(
    (SELECT p->'service' FROM jsonb_array_elements(parts) p WHERE p->>'serviceVersion'=e.version::text),
    travel.current_service(e)) AS a) q
 WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,doc) AND e.ticket_service IS NOT NULL AND a ? 'purchaseSourceId'
$body$;
REVOKE ALL ON FUNCTION travel.separate_purchases(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC;
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.current_tickets'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$d.version,d.customer_id,$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.current_tickets definition'; END IF;
  f:=replace(f,$old$d.version,d.customer_id,$old$,$new$d.version,coalesce((SELECT m.buyer_id FROM travel.buyer_moves m WHERE (m.tenant_id,m.company_id,m.document_id)=(d.tenant_id,d.company_id,d.id) ORDER BY m.version DESC LIMIT 1),d.customer_id),$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_statement'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$finance.current_ticket_open_items$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition'; END IF;
  f:=replace(f,$old$finance.current_ticket_open_items$old$,$new$finance.receipt_items_as_of(as_of)$new$);
  IF strpos(f,$old$THEN i.amount-coalesce(ex.sell,0) ELSE 0$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition'; END IF;
  f:=replace(f,$old$THEN i.amount-coalesce(ex.sell,0) ELSE 0$old$,$new$THEN greatest(i.amount-coalesce(ex.sell,0),0) ELSE 0$new$);
  IF strpos(f,$old$THEN i.amount-coalesce(ex.cost,0) ELSE 0$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition'; END IF;
  f:=replace(f,$old$THEN i.amount-coalesce(ex.cost,0) ELSE 0$old$,$new$THEN i.amount-coalesce(ex.cost,0) ELSE greatest(-i.amount,0)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_party_view'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$finance.current_ticket_open_items$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_party_view definition'; END IF;
  f:=replace(f,$old$finance.current_ticket_open_items$old$,$new$finance.receipt_items_as_of(as_of)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_open_balances'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$finance.current_ticket_open_items$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_open_balances definition'; END IF;
  f:=replace(f,$old$finance.current_ticket_open_items$old$,$new$finance.receipt_items_as_of(as_of)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_dashboard_before_branch'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$finance.current_ticket_open_items$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_dashboard_before_branch definition'; END IF;
  f:=replace(f,$old$finance.current_ticket_open_items$old$,$new$finance.receipt_items_as_of(as_of)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.validate_included_services'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$'reference','details']$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.validate_included_services definition'; END IF;
  f:=replace(f,$old$'reference','details']$old$,$new$'reference','details','purchaseSourceId','merchant']$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_prepare'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$legs jsonb:=$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$legs jsonb:=$old$,$new$purchase record; target jsonb; legs jsonb:=$new$);
  IF strpos(f,$old$IF draft ? 'extraBookings' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$IF draft ? 'extraBookings' THEN$old$,$new$IF draft ? 'extraBookings' OR jsonb_path_exists(draft,'$.lines[*].ancillaries[*].purchaseSourceId') THEN$new$);
  IF strpos(f,$old$IN 0..jsonb_array_length(draft->'extraBookings') LOOP$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$IN 0..jsonb_array_length(draft->'extraBookings') LOOP$old$,$new$IN 0..coalesce(jsonb_array_length(draft->'extraBookings'),0) LOOP$new$);
  IF strpos(f,$old$sum(travel.ticket_amount(l->>'cost')) INTO leg_cost$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$sum(travel.ticket_amount(l->>'cost')) INTO leg_cost$old$,$new$sum(travel.ticket_amount(l->>'cost')-coalesce((SELECT sum((a->>'cost')::numeric) FROM jsonb_array_elements(l->'ancillaries') a WHERE a ? 'purchaseSourceId'),0)) INTO leg_cost$new$);
  IF strpos(f,$old$END LOOP;
    END IF;
  ELSIF w.kind='supplier_correction'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$END LOOP;
    END IF;
  ELSIF w.kind='supplier_correction'$old$,$new$END LOOP;
      FOR purchase IN SELECT p.src,sum(p.cost) amt FROM travel.separate_purchases(t,c,w.id,draft) p GROUP BY 1 ORDER BY 1 LOOP
        target:=travel.purchase_target(t,c,policy.id,purchase.src,record_day,w.currency);
        IF purchase.amt<=0 THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
        IF target ? 'card' THEN
          entries:=entries||jsonb_build_array(travel.ticket_line('credit',w.currency,purchase.amt,'liability',
            jsonb_build_object('kind','account','accountId',target->>'card')));
        ELSE
          leg_item:=accounting.journal_uuid_v7();
          legs:=legs||jsonb_build_array(jsonb_build_object('id',leg_item,'supplier',target->>'supplier',
            'amount',purchase.amt,'idx',jsonb_array_length(legs),'source',purchase.src));
          entries:=entries||jsonb_build_array(travel.ticket_line('credit',w.currency,purchase.amt,'liability',
            jsonb_build_object('kind','control','purpose','trade_payables','scopeQualifier','default'),'ticket_supplier',leg_item));
        END IF;
      END LOOP;
    END IF;
  ELSIF w.kind='supplier_correction'$new$);
  IF strpos(f,$old$AND o.party_id=buyer.id AND o.kind=$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$AND o.party_id=buyer.id AND o.kind=$old$,$new$AND o.kind=$new$);
  IF strpos(f,$old$IF w.kind='supplier_payment' AND NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition'; END IF;
  f:=replace(f,$old$IF w.kind='supplier_payment' AND NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale$old$,$new$SELECT i.purpose,i.control_account_id,i.party_id INTO STRICT item.purpose,item.control_account_id,item.party_id
        FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item.id);
      IF item.party_id<>buyer.id OR EXISTS(SELECT FROM travel.buyer_moves m WHERE
        (m.tenant_id,m.company_id,m.document_id)=(t,c,item.id) AND m.day>record_day)
      THEN RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514'; END IF;
      IF w.kind='supplier_payment' AND NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticketing_write'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$due_date,amount,booking_index)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition'; END IF;
  f:=replace(f,$old$due_date,amount,booking_index)$old$,$new$due_date,amount,booking_index,purchase_source_id)$new$);
  IF strpos(f,$old$(prepared->>'amount')::numeric,0$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition'; END IF;
  f:=replace(f,$old$(prepared->>'amount')::numeric,0$old$,$new$(prepared->>'amount')::numeric,0,NULL::uuid$new$);
  IF strpos(f,$old$(prepared->>'supplierAmount')::numeric,0$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition'; END IF;
  f:=replace(f,$old$(prepared->>'supplierAmount')::numeric,0$old$,$new$(prepared->>'supplierAmount')::numeric,0,NULL::uuid$new$);
  IF strpos(f,$old$AND NOT draft ? 'extraBookings'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition'; END IF;
  f:=replace(f,$old$AND NOT draft ? 'extraBookings'$old$,$new$AND jsonb_array_length(prepared->'bookings')=0$new$);
  IF strpos(f,$old$(leg->>'idx')::int$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition'; END IF;
  f:=replace(f,$old$(leg->>'idx')::int$old$,$new$(leg->>'idx')::int,(leg->>'source')::uuid$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.receipt_control'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$SELECT * INTO STRICT buyer FROM$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$SELECT * INTO STRICT buyer FROM$old$,$new$SELECT customer_id INTO STRICT w.customer_id FROM travel.current_tickets() WHERE (tenant_id,company_id,id)=(t,c,w.id);
  SELECT * INTO STRICT buyer FROM$new$);
  IF strpos(f,$old$SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;$old$,$new$PERFORM 1 FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;
  SELECT i.party_id,i.purpose,i.control_account_id,i.id INTO STRICT ar.party_id,ar.purpose,ar.control_account_id,ar.id
   FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.id);$new$);
  IF strpos(f,$old$buyer travel.ticket_parties%ROWTYPE;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$buyer travel.ticket_parties%ROWTYPE;$old$,$new$dest travel.ticket_parties%ROWTYPE; dest_purpose accounting.control_account_purpose; dest_account uuid; kept numeric:=0; held jsonb;
  buyer travel.ticket_parties%ROWTYPE;$new$);
  IF strpos(f,$old$ ELSIF change->>'kind'='supplierCredit'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$ ELSIF change->>'kind'='supplierCredit'$old$,$new$ ELSIF change->>'kind'='buyer' THEN
   IF submitted->>'kind'<>'buyer' OR coalesce(length(btrim(change->>'evidence')),0) NOT BETWEEN 1 AND 120
      OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect') IS NOT TRUE
      OR EXISTS (SELECT FROM finance.current_ticket_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND a.accounting_date>day)
      OR EXISTS (SELECT FROM travel.ticket_documents v JOIN travel.ticket_revisions r ON
       (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,v.id,v.revision)
       WHERE (v.tenant_id,v.company_id,v.kind)=(t,c,'receipt') AND v.status IN ('draft','submitted','approved')
       AND r.draft->'allocations' @> jsonb_build_array(jsonb_build_object('itemId',w.id)))
   THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   SELECT * INTO dest FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id,p.active)=(t,c,(change->>'customerId')::uuid,true)
     AND p.id<>buyer.id AND p.kind<>'supplier' FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   kept:=travel.ticket_amount(change->>'retained',true);
   IF kept>prev_paid OR kept IS NULL THEN RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514'; END IF;
   IF dest.credit_limit IS NOT NULL AND old_sell-prev_paid+kept>greatest((travel.ticket_party_view(dest,day)->>'availableCredit')::numeric,0)
     THEN RAISE EXCEPTION 'TICKET_CREDIT_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
   dest_purpose:=CASE WHEN dest.kind='agent' THEN 'b2b_agent_receivables' ELSE 'trade_receivables' END;
   SELECT account_id INTO STRICT dest_account FROM accounting.control_account_mappings m WHERE
     (m.tenant_id,m.company_id,m.purpose,m.scope_qualifier,m.status)=(t,c,dest_purpose,'default','active') FOR SHARE;
   SELECT coalesce(jsonb_object_agg(id,least(amount,kept-before_total)) FILTER(WHERE kept>before_total),'{}') INTO held
    FROM (SELECT a.id,a.amount,sum(a.amount) OVER(ORDER BY a.accounting_date DESC,a.id DESC)-a.amount AS before_total
      FROM finance.current_ticket_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND a.amount>0) q;
   nxt:=(prev-ARRAY['customerPhone','secondaryPhone','walkIn','walkInCustomer'])||jsonb_strip_nulls(jsonb_build_object(
     'customerId',dest.id,'customerPhone',CASE WHEN dest.phone ~ '^\+[1-9][0-9]{6,14}$' THEN dest.phone END));
   flags:=flags||'["Customer reassignment"]';
   gross_sell:=greatest(old_sell,prev_paid);
   fields:=jsonb_build_array(jsonb_build_object('label','Billed to','before',buyer.code||' · '||old_name,'after',dest.code||' · '||dest.name),
     jsonb_build_object('label','Applied to receipt','before',prev_paid::text,'after',(prev_paid-kept)::text),
     jsonb_build_object('label','Credit left with '||old_name,'before','0','after',kept::text),
     jsonb_build_object('label','Payment evidence','before',NULL,'after',btrim(change->>'evidence')));
   meta:=meta||jsonb_build_object('buyerId',dest.id,'buyerName',dest.name,'terms',dest.terms_days,'fromId',buyer.id,
     'purpose',dest_purpose,'account',dest_account,'oldPurpose',ar.purpose,'oldAccount',ar.control_account_id,'retained',kept,'held',held);
   -- Reverse and re-bill the AR side only. Cash and revenue stay untouched.
   entries:=entries||jsonb_build_array(
     travel.ticket_line('credit',w.currency,old_sell,'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',w.id),
     travel.ticket_line('debit',w.currency,old_sell,'asset',jsonb_build_object('kind','control','purpose',dest_purpose,'scopeQualifier','default'),'ticket_customer',w.id));
   IF prev_paid>kept THEN
     entries:=entries||jsonb_build_array(
       travel.ticket_line('debit',w.currency,prev_paid-kept,'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',w.id),
       travel.ticket_line('credit',w.currency,prev_paid-kept,'asset',jsonb_build_object('kind','control','purpose',dest_purpose,'scopeQualifier','default'),'ticket_customer',w.id));
   END IF;
 ELSIF change->>'kind'='supplierCredit'$new$);
  IF strpos(f,$old$paid:=prev_paid+cash_delta;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$paid:=prev_paid+cash_delta;$old$,$new$paid:=prev_paid+cash_delta-kept;$new$);
  IF strpos(f,$old$prev,nxt,old_name,old_name,fields,$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$prev,nxt,old_name,old_name,fields,$old$,$new$prev,nxt,old_name,coalesce(meta->>'buyerName',old_name),fields,$new$);
  IF strpos(f,$old$OR voucher.customer_id<>w.customer_id$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$OR voucher.customer_id<>w.customer_id$old$,$new$OR EXISTS(SELECT FROM travel.buyer_moves bm WHERE (bm.tenant_id,bm.company_id,bm.document_id)=(t,c,w.id) AND bm.held ?| ARRAY(SELECT a.id::text FROM finance.ticket_receipt_allocations a WHERE a.document_id=voucher.id)) OR voucher.customer_id<>w.customer_id$new$);
  IF strpos(f,$old$settlement_plan jsonb;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$settlement_plan jsonb;$old$,$new$purchase_item uuid; purchase jsonb; purchase_leg record; extra_slot int; new_purchases jsonb:='[]'; settlement_plan jsonb;$new$);
  IF strpos(f,$old$ELSE ARRAY['sell','cost','agencyFee']$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$ELSE ARRAY['sell','cost','agencyFee']$old$,$new$ELSE ARRAY['sell','cost','agencyFee','purchaseSourceId','merchant']$new$);
  IF strpos(f,$old$WHEN f='penaltyBearer'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$WHEN f='penaltyBearer'$old$,$new$WHEN f IN ('penaltyBearer','purchaseSourceId','merchant')$new$);
  IF strpos(f,$old$'service',was||charge||$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$'service',was||charge||$old$,$new$'service',(was-ARRAY['merchant','purchaseSourceId'])||charge||$new$);
  IF strpos(f,$old$fields:=all_fields;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$fields:=all_fields;$old$,$new$ -- Keep separately bought services outside the airline fare, including on reissue.
 IF edits @> '[{"kind":"included"}]' OR edits @> '[{"kind":"service"}]' THEN
   FOR purchase_leg IN
     SELECT x.src,sum(x.amt) AS delta FROM (
       SELECT q.src,-q.cost amt FROM travel.separate_purchases(t,c,w.id,prev) q
       UNION ALL SELECT q.src,q.cost amt FROM travel.separate_purchases(t,c,w.id,nxt,parts) q
     ) x GROUP BY x.src HAVING sum(x.amt)<>0 ORDER BY x.src
   LOOP
     IF source_plan IS NOT NULL THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
     purchase:=travel.purchase_target(t,c,policy,purchase_leg.src,day,w.currency);
     flags:=flags||'["Independent ancillary purchase"]';
     gross_cost:=gross_cost+abs(purchase_leg.delta);
     all_fields:=all_fields||jsonb_build_array(jsonb_build_object('label','Purchase · '||(purchase->>'name'),'before',NULL,'after',purchase_leg.delta::text));
     IF purchase ? 'card' THEN
        entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN purchase_leg.delta>0 THEN 'credit' ELSE 'debit' END,
          w.currency,abs(purchase_leg.delta),'liability',jsonb_build_object('kind','account','accountId',purchase_leg.src)));
     ELSE
        SELECT i.id INTO purchase_item FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.document_id,i.purchase_source_id,i.party_id)=
         (t,c,w.id,purchase_leg.src,(purchase->>'supplier')::uuid) FOR UPDATE;
        IF purchase_leg.delta<0 AND (purchase_item IS NULL OR EXISTS (SELECT FROM finance.ticket_supplier_allocations a WHERE a.item_id=purchase_item)
           OR EXISTS (SELECT FROM finance.receipt_supplier_offsets a WHERE a.item_id=purchase_item)) THEN
           RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
        IF purchase_item IS NULL THEN
           SELECT max(i.booking_index)+1+jsonb_array_length(new_purchases) INTO extra_slot FROM finance.ticket_open_items i
            WHERE (i.tenant_id,i.company_id,i.document_id)=(t,c,w.id);
        END IF;
        new_purchases:=new_purchases||jsonb_build_array(jsonb_build_object('source',purchase_leg.src,'supplier',purchase->>'supplier',
         'amount',purchase_leg.delta,'slot',extra_slot,'id',purchase_item));
     END IF;
   END LOOP;
 END IF;
 fields:=all_fields;$new$);
  IF strpos(f,$old$IF cost_delta<>0 AND EXISTS$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$IF cost_delta<>0 AND EXISTS$old$,$new$IF cost_delta<>0 AND (change->>'kind'='fare' OR NOT (was ? 'purchaseSourceId' AND charge ? 'purchaseSourceId')) AND EXISTS$new$);
  IF strpos(f,$old$  FOR leg IN
    SELECT travel.booking_payable$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$  FOR leg IN
    SELECT travel.booking_payable$old$,$new$  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,
     w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')));
  END IF;
  FOR leg IN
    SELECT travel.booking_payable$new$);
  IF strpos(f,$old$->>'cost')::numeric) AS delta
     FROM jsonb_array_elements(nxt->'lines')$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$->>'cost')::numeric) AS delta
     FROM jsonb_array_elements(nxt->'lines')$old$,$new$->>'cost')::numeric
       +coalesce((SELECT sum(q.cost) FROM travel.separate_purchases(t,c,w.id,prev) q WHERE q.idx=ord-1),0)
       -coalesce((SELECT sum(q.cost) FROM travel.separate_purchases(t,c,w.id,nxt,parts) q WHERE q.idx=ord-1),0)) AS delta
     FROM jsonb_array_elements(nxt->'lines')$new$);
  IF strpos(f,$old$     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(leg.delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(leg.delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),$old$,$new$$new$);
  IF strpos(f,$old$entries,change,snapshot,effect,rev,routing$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$entries,change,snapshot,effect,rev,routing$old$,$new$entries,change,snapshot,effect,rev,routing,new_purchases$new$);
  IF strpos(f,$old$IF source_plan IS NOT NULL THEN
   FOR entry IN SELECT value FROM jsonb_array_elements(source_plan->'legs')$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$IF source_plan IS NOT NULL THEN
   FOR entry IN SELECT value FROM jsonb_array_elements(source_plan->'legs')$old$,$new$IF source_plan IS NOT NULL OR new_purchases<>'[]' THEN
   FOR entry IN SELECT value FROM jsonb_array_elements(coalesce(source_plan->'legs','[]')||new_purchases)$new$);
  IF strpos(f,$old$accounting_date,due_date,amount,booking_index)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$accounting_date,due_date,amount,booking_index)$old$,$new$accounting_date,due_date,amount,booking_index,purchase_source_id)$new$);
  IF strpos(f,$old$(entry->>'slot')::int
      FROM travel.ticket_parties$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition'; END IF;
  f:=replace(f,$old$(entry->>'slot')::int
      FROM travel.ticket_parties$old$,$new$(entry->>'slot')::int,(entry->>'source')::uuid
      FROM travel.ticket_parties$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.receipt_source_plan'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$sum((l->>'cost')::numeric) AS amount
    FROM jsonb_array_elements(lines) l$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_source_plan definition'; END IF;
  f:=replace(f,$old$sum((l->>'cost')::numeric) AS amount
    FROM jsonb_array_elements(lines) l$old$,$new$sum((l->>'cost')::numeric-coalesce((SELECT sum(p.cost) FROM travel.separate_purchases(t,c,w.id,nxt) p WHERE p.idx=nth-1),0)) AS amount
    FROM jsonb_array_elements(lines) WITH ORDINALITY src_lines(l,nth)$new$);
  IF strpos(f,$old$WHERE (a.tenant_id,a.company_id,a.document_id,a.kind)=(t,c,w.id,'payable')$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_source_plan definition'; END IF;
  f:=replace(f,$old$WHERE (a.tenant_id,a.company_id,a.document_id,a.kind)=(t,c,w.id,'payable')$old$,$new$WHERE (a.tenant_id,a.company_id,a.document_id,a.kind)=(t,c,w.id,'payable') AND a.purchase_source_id IS NULL$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.post_ticket_service'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$SELECT * INTO STRICT buyer FROM$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$SELECT * INTO STRICT buyer FROM$old$,$new$SELECT customer_id INTO STRICT w.customer_id FROM travel.current_tickets() WHERE (tenant_id,company_id,id)=(t,c,w.id);
  SELECT * INTO STRICT buyer FROM$new$);
  IF strpos(f,$old$SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;$old$,$new$PERFORM 1 FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;
  SELECT i.party_id,i.purpose,i.control_account_id,i.id INTO STRICT ar.party_id,ar.purpose,ar.control_account_id,ar.id
   FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.id);$new$);
  IF strpos(f,$old$policy uuid;$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$policy uuid;$old$,$new$purchase jsonb; extra_id uuid; extra_slot int; extra_meta jsonb; policy uuid;$new$);
  IF strpos(f,$old$'reference','cost','sell']$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$'reference','cost','sell']$old$,$new$'reference','cost','sell','purchaseSourceId','merchant']$new$);
  IF strpos(f,$old$IF cost_delta>0 THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$IF cost_delta>0 THEN$old$,$new$IF change ? 'purchaseSourceId' THEN
    IF cost_delta<=0 OR coalesce(length(change->>'merchant'),0)>120 THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
    purchase:=travel.purchase_target(t,c,policy,(change->>'purchaseSourceId')::uuid,day,w.currency);
    IF purchase ? 'supplier' THEN
      SELECT id INTO extra_id FROM finance.ticket_open_items WHERE (tenant_id,company_id,document_id,purchase_source_id)=
        (t,c,w.id,(change->>'purchaseSourceId')::uuid) AND party_id=(purchase->>'supplier')::uuid FOR UPDATE;
      IF NOT FOUND THEN
        SELECT max(booking_index)+1 INTO extra_slot FROM finance.ticket_open_items WHERE (tenant_id,company_id,document_id)=(t,c,w.id);
        extra_id:=accounting.journal_uuid_v7();
        INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,
          accounting_date,due_date,amount,booking_index,purchase_source_id)
        SELECT extra_id,t,c,w.id,p.id,'payable',ap.purpose,ap.control_account_id,day,day+p.terms_days,cost_delta,extra_slot,(change->>'purchaseSourceId')::uuid
          FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(purchase->>'supplier')::uuid);
        extra_meta:=jsonb_build_object('createdItems',jsonb_build_array(extra_id),'day',day);
      END IF;
      ap.id:=extra_id;
    END IF;
  END IF;
  IF cost_delta>0 THEN$new$);
  IF strpos(f,$old$travel.ticket_line('credit',w.currency,cost_delta,'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$travel.ticket_line('credit',w.currency,cost_delta,'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id)$old$,$new$CASE WHEN purchase ? 'card' THEN travel.ticket_line('credit',w.currency,cost_delta,'liability',jsonb_build_object('kind','account','accountId',purchase->>'card'))
     ELSE travel.ticket_line('credit',w.currency,cost_delta,'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id) END$new$);
  IF strpos(f,$old$journal_id,ticket_service)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$journal_id,ticket_service)$old$,$new$journal_id,ticket_service,financial_change)$new$);
  IF strpos(f,$old$::uuid,change);$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition'; END IF;
  f:=replace(f,$old$::uuid,change);$old$,$new$::uuid,change,extra_meta);$new$);
  EXECUTE f;
END $upgrade$;

CREATE OR REPLACE FUNCTION travel.card_statement(t uuid, c uuid, party uuid, as_of date, first_day date, last_day date, anchor jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  WITH activity AS (
    SELECT l.id,j.id AS document_id,j.accounting_date AS day,j.accounting_date AS due_date,
      CASE WHEN l.base_credit>0 THEN 'card_charge' ELSE 'card_credit' END AS kind,
      l.base_debit AS debit,l.base_credit AS credit,j.journal_number AS document_number
    FROM accounting.journal_lines l JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
    WHERE (l.tenant_id,l.company_id,l.account_id)=(t,c,party) AND j.accounting_date<=as_of
  ),
  running AS (
    SELECT *,sum(debit-credit) OVER (
      ORDER BY day,id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
    FROM activity
  ),
  page AS (
    SELECT e.* FROM running e
    WHERE e.day BETWEEN first_day AND last_day AND (anchor IS NULL OR (e.day,e.id)>((anchor->>0)::date,(anchor->>1)::uuid))
    ORDER BY e.day,e.id LIMIT 51
  ),
  totals AS (
    SELECT coalesce(sum(debit-credit) FILTER (WHERE day<first_day),0) AS opening,
      coalesce(sum(debit) FILTER (WHERE day BETWEEN first_day AND last_day),0) AS debit,
      coalesce(sum(credit) FILTER (WHERE day BETWEEN first_day AND last_day),0) AS credit
    FROM activity
  )
  SELECT jsonb_build_object('items','[]'::jsonb,'entries',(
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'documentId',e.document_id,'documentNumber',e.document_number,
      'date',to_char(e.day,'YYYY-MM-DD'),'dueDate',to_char(e.due_date,'YYYY-MM-DD'),'kind',e.kind,
      'remaining',(-e.balance)::text,'debit',e.debit::text,'credit',e.credit::text,
      'runningBalance',(-e.balance)::text)
      ORDER BY e.day,e.id),'[]'::jsonb)
    FROM (SELECT * FROM page ORDER BY day,id LIMIT 50) e),
    'party',jsonb_build_object('id',p.id,'code',p.code,'name',p.name,
      'supplierCredit','0','balance',(-totals.opening+totals.credit-totals.debit)::text,'overdue','0'),
    'opening',(-totals.opening)::text,
    'activityDebit',totals.debit::text,'activityCredit',totals.credit::text,
    'next',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT jsonb_build_array(to_char(day,'YYYY-MM-DD'),id) FROM page ORDER BY day,id OFFSET 49 LIMIT 1) END)
  FROM travel.card_sources p CROSS JOIN totals WHERE (p.tenant_id,p.company_id,p.id)=(t,c,party)
$function$;
REVOKE ALL ON FUNCTION travel.card_statement(uuid,uuid,uuid,date,date,date,jsonb) FROM PUBLIC;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticketing_read'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$IF input->>'supplierDirectory'='true' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read definition'; END IF;
  f:=replace(f,$old$IF input->>'supplierDirectory'='true' THEN$old$,$new$IF accounting.workflow_actor_has(platform.current_tenant_id(),platform.current_company_id(),platform.current_actor_id(),subject,'travel.ticketing.cost')
       THEN
      result:=result||jsonb_build_object('cardSources',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'code',a.code,'active',
         a.status='active' AND (transaction_timestamp() AT TIME ZONE co.timezone)::date BETWEEN coalesce(a.effective_from,'-infinity') AND coalesce(a.effective_to,'infinity')) ORDER BY a.code),'[]')
        FROM travel.card_sources a JOIN platform.companies co ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
        WHERE (a.tenant_id,a.company_id)=(platform.current_tenant_id(),platform.current_company_id())
          AND coalesce(a.currency_code,co.base_currency)=co.base_currency));
    END IF;
    IF input->>'supplierDirectory'='true' THEN$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticketing_read_before_branch'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$IF view_name='dashboard' THEN
    dashboard:=travel.ticket_dashboard($old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read_before_branch definition'; END IF;
  f:=replace(f,$old$IF view_name='dashboard' THEN
    dashboard:=travel.ticket_dashboard($old$,$new$IF view_name='statement' AND EXISTS(SELECT FROM travel.card_sources a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,requested)) THEN
    IF NOT can_cost OR platform.staff_branch_ids() IS NOT NULL OR platform.operating_branch() IS NOT NULL
       OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read') IS NOT TRUE
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    page:=travel.card_statement(t,c,requested,as_of,first_day,last_day,anchor);
    RETURN metadata||page||jsonb_build_object('closing',page#>>'{party,balance}','complete',true,
      'companyNumerical','unavailable','sideCoverage',jsonb_build_object('configured',false,'numerical','unavailable',
        'book',page#>>'{party,balance}','ticket','0','difference',NULL),'inclusion','Company credit card · posted account entries');
  END IF;
  IF view_name='dashboard' THEN
    dashboard:=travel.ticket_dashboard($new$);
  f:=replace(f,$old$jsonb_agg(a-'cost' ORDER BY i)$old$,$new$jsonb_agg(a-ARRAY['cost','purchaseSourceId','merchant'] ORDER BY i)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_document_commit'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$w.supplier_amount IS DISTINCT FROM (SELECT sum(i.amount)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_document_commit definition'; END IF;
  f:=replace(f,$old$w.supplier_amount IS DISTINCT FROM (SELECT sum(i.amount)$old$,$new$w.supplier_amount IS DISTINCT FROM coalesce((SELECT sum(l.base_credit) FROM accounting.journal_lines l
          JOIN travel.card_sources a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
          WHERE (l.tenant_id,l.company_id,l.journal_id)=(w.tenant_id,w.company_id,w.journal_id) AND l.subledger_type IS NULL),0)
          + (SELECT sum(i.amount)$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.item_booking'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$SELECT travel.booking(d,CASE$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.item_booking definition'; END IF;
  f:=replace(f,$old$SELECT travel.booking(d,CASE$old$,$new$SELECT CASE WHEN i.purchase_source_id IS NOT NULL THEN
   (SELECT jsonb_build_object('sourceId',s.id,'purchaseSource',s.name) FROM travel.ticket_master_entries s
    WHERE (s.tenant_id,s.company_id,s.id)=(t,c,i.purchase_source_id))
   ELSE travel.booking(d,CASE$new$);
  IF strpos(f,$old$i.booking_index) END)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.item_booking definition'; END IF;
  f:=replace(f,$old$i.booking_index) END)$old$,$new$i.booking_index) END) END$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.correct_receipt'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$    adj:=travel.apply_receipt_difference$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.correct_receipt definition'; END IF;
  f:=replace(f,$old$    adj:=travel.apply_receipt_difference$old$,$new$    -- Legacy single-account adjustments must not bypass the reviewed workflow.
    IF EXISTS (SELECT FROM travel.buyer_moves m WHERE (m.tenant_id,m.company_id,m.document_id)=(t,c,w.id))
      OR EXISTS(SELECT FROM travel.separate_purchases(t,c,w.id,prev))
    THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
    adj:=travel.apply_receipt_difference$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.sale_receipt_register'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.status)=(tenant,company,m.id$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.sale_receipt_register definition'; END IF;
  f:=replace(f,$old$JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.status)=(tenant,company,m.id$old$,$new$JOIN travel.current_tickets() d ON (d.tenant_id,d.company_id,d.id,d.status)=(tenant,company,m.id$new$);
  EXECUTE f;
END $upgrade$;


-- Append later purchases in immutable issue order, preserving existing service indices.
CREATE FUNCTION travel.receipt_purchases(t uuid,c uuid,sale uuid,n bigint,l jsonb)
 RETURNS TABLE(a jsonb,idx bigint) LANGUAGE sql STABLE SET search_path TO pg_catalog AS $body$
  SELECT * FROM jsonb_array_elements(l->'ancillaries') WITH ORDINALITY
  UNION ALL
  SELECT travel.current_service(e),coalesce(jsonb_array_length(l->'ancillaries'),0)+row_number() OVER(ORDER BY version)
  FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,sale) AND
    e.ticket_service->>'kind'='ancillary' AND (e.ticket_service->>'lineIndex')::bigint=n-1
$body$;
REVOKE ALL ON FUNCTION travel.receipt_purchases(uuid,uuid,uuid,bigint,jsonb) FROM PUBLIC;

CREATE FUNCTION travel.recovery_source(t uuid,c uuid,doc uuid,d jsonb)
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO pg_catalog AS $body$
 SELECT (x.a->>'purchaseSourceId')::uuid FROM travel.current_tickets() s JOIN travel.current_ticket_revisions r
 ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,s.id,s.revision)
 CROSS JOIN LATERAL travel.receipt_purchases(t,c,doc,(d#>>'{tickets,0}')::bigint,r.draft->'lines'->((d#>>'{tickets,0}')::int-1)) x
 WHERE (s.tenant_id,s.company_id,s.id)=(t,c,doc) AND x.idx=(d#>>'{pricing,ancillaryIndex}')::int
$body$;
REVOKE ALL ON FUNCTION travel.recovery_source(uuid,uuid,uuid,jsonb) FROM PUBLIC;
CREATE FUNCTION travel.recovery_item(t uuid,c uuid,doc uuid,d jsonb)
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO pg_catalog AS $body$
 SELECT coalesce((SELECT i.id FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.document_id,i.purchase_source_id)=
  (t,c,doc,travel.recovery_source(t,c,doc,d))),travel.booking_payable(t,c,doc,(d#>>'{tickets,0}')::int-1))
$body$;
REVOKE ALL ON FUNCTION travel.recovery_item(uuid,uuid,uuid,jsonb) FROM PUBLIC;
CREATE OR REPLACE VIEW travel.refund_offsets AS
 SELECT r.tenant_id,r.company_id,r.id,r.sale_id AS document_id,i.id AS item_id,(r.draft->>'entryDate')::date AS accounting_date,
 (CASE WHEN i.kind='receivable' THEN r.breakdown->>'dueOffset' ELSE r.breakdown->>'supplierOffset' END)::numeric AS amount
 FROM travel.ticket_refund_revisions r JOIN finance.ticket_open_items i
 ON (i.tenant_id,i.company_id,i.document_id)=(r.tenant_id,r.company_id,r.sale_id)
 WHERE r.status='posted' AND (i.kind='receivable' OR i.id=travel.recovery_item(r.tenant_id,r.company_id,r.sale_id,r.draft));
DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.included_services'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$jsonb_array_elements(l->'ancillaries') WITH ORDINALITY x(a,idx)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.included_services definition'; END IF;
  f:=replace(f,$old$jsonb_array_elements(l->'ancillaries') WITH ORDINALITY x(a,idx)$old$,$new$travel.receipt_purchases(t,c,sale,n,l) x(a,idx)$new$);
  IF strpos(f,$old$'details',a->>'details','gross'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.included_services definition'; END IF;
  f:=replace(f,$old$'details',a->>'details','gross'$old$,$new$'details',a->>'details','card',(SELECT jsonb_build_object('id',ca.id,'name',ca.name)
        FROM travel.card_sources ca WHERE (ca.tenant_id,ca.company_id,ca.id)=(t,c,(a->>'purchaseSourceId')::uuid)),'gross'$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.refund_pricing'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_pricing definition'; END IF;
  f:=replace(f,$old$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$old$,$new$travel.recovery_item(t,c,sale.id,d)$new$);
  IF strpos(f,$old$ IF ap_account=$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_pricing definition'; END IF;
  f:=replace(f,$old$ IF ap_account=$old$,$new$ IF supplier>0 AND EXISTS(SELECT FROM travel.card_sources ca WHERE (ca.tenant_id,ca.company_id)=(t,c) AND
    ca.id IN ((d#>>'{supplier,accountId}')::uuid,travel.recovery_source(t,c,sale.id,d))
    AND (ca.id IS DISTINCT FROM (d#>>'{supplier,accountId}')::uuid OR ca.id IS DISTINCT FROM travel.recovery_source(t,c,sale.id,d)))
 THEN RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514'; END IF;
 IF ap_account=$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.refund_review'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition'; END IF;
  f:=replace(f,$old$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$old$,$new$travel.recovery_item(t,c,sale.id,d)$new$);
  IF strpos(f,$old$SELECT o.amount INTO STRICT ar.amount$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition'; END IF;
  f:=replace(f,$old$SELECT o.amount INTO STRICT ar.amount$old$,$new$SELECT o.amount,o.purpose,o.control_account_id INTO STRICT ar.amount,ar.purpose,ar.control_account_id$new$);
  IF strpos(f,$old$('debit','asset',(d->'supplier'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition'; END IF;
  f:=replace(f,$old$('debit','asset',(d->'supplier'$old$,$new$('debit',CASE WHEN EXISTS(SELECT FROM travel.card_sources ca WHERE (ca.tenant_id,ca.company_id,ca.id)=(t,c,(d#>>'{supplier,accountId}')::uuid)) THEN 'liability' ELSE 'asset' END,(d->'supplier'$new$);
  EXECUTE f;
END $upgrade$;

DO $upgrade$
DECLARE f text:=replace(pg_get_functiondef('travel.receipt_edit_info'::regproc),chr(13),'');
BEGIN
  IF strpos(f,$old$v.amount>0,'method'$old$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_edit_info definition'; END IF;
  f:=replace(f,$old$v.amount>0,'method'$old$,$new$v.amount>0 AND v.customer_id=w.customer_id,'method'$new$);
  EXECUTE f;
END $upgrade$;

COMMIT;
