-- The two directions share one decomposition and one settlement snapshot. Only
-- the two guarded entry points can supply a payable register to this helper.
CREATE FUNCTION travel.ticket_distribution_rows(subject text,register jsonb,buyer_view boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET jit=off AS $lines$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 d date:=(register->>'today')::date; result jsonb;
BEGIN
 WITH bills AS MATERIALIZED (
   SELECT b.id,b.doc FROM jsonb_to_recordset(register->'items') b(id uuid, doc uuid)
 ), sales AS MATERIALIZED (
   SELECT x.id AS doc,x.prepared_by,x.accounting_date,r.draft,
          i.party_id,i.amount,travel.ticket_remaining(t,c,i.id,i.amount,d) AS due
   FROM (SELECT DISTINCT doc FROM bills) b
   JOIN travel.ticket_documents x ON (x.tenant_id,x.company_id,x.id,x.kind,x.status)=(t,c,b.doc,'sale','posted')
   JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,x.id,x.revision)
   JOIN finance.receipt_items_as_of(d) i ON (i.tenant_id,i.company_id,i.document_id,i.id,i.kind)=(t,c,x.id,x.id,'receivable')
   WHERE x.accounting_date<=d AND travel.ticket_visible(x,subject)
 ), tickets AS MATERIALIZED (
   SELECT s.doc,n,l,coalesce(travel.booking(s.draft,travel.booking_no(s.draft,n::int-1))->>'pnr',s.draft->>'pnr','') pnr,travel.booking_payable(t,c,s.doc,n::int-1) item
   FROM sales s CROSS JOIN LATERAL jsonb_array_elements(s.draft->'lines') WITH ORDINALITY lines(l,n)
 ), extras AS MATERIALIZED (
   SELECT x.doc,x.n,coalesce(i.id,x.item) item,p.a->>'service' service,
     (p.a->>'cost')::numeric cost,
     (p.a->>'sell')::numeric+coalesce((p.a->>'agencyFee')::numeric,0) sell,
     card.id IS NOT NULL is_card,card.name card_name
   FROM tickets x CROSS JOIN LATERAL travel.receipt_purchases(t,c,x.doc,x.n,x.l) p
   LEFT JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.document_id,i.purchase_source_id)=(t,c,x.doc,(p.a->>'purchaseSourceId')::uuid)
   LEFT JOIN travel.card_sources card ON (card.tenant_id,card.company_id,card.id)=(t,c,(p.a->>'purchaseSourceId')::uuid)
 ), components AS (
   -- A corrected ticket includes its services. Remove those first, even external card purchases.
   SELECT x.doc,x.n,x.item,true fare,NULL::text service,
    (x.l->>'cost')::numeric-coalesce(e.cost,0) cost,(x.l->>'sell')::numeric-coalesce(e.sell,0) sell
   FROM tickets x LEFT JOIN (SELECT doc,n,sum(cost) cost,sum(sell) sell FROM extras GROUP BY doc,n) e USING(doc,n)
   UNION ALL SELECT doc,n,item,false,service,cost,sell FROM extras WHERE NOT is_card
 ), parts AS (
   SELECT u.doc,u.n,u.item,bool_or(u.fare) fare,string_agg(u.service,', ' ORDER BY u.service) services,
          sum(u.cost) cost,sum(u.sell) sell
   FROM components u JOIN bills b ON (b.doc,b.id)=(u.doc,u.item) GROUP BY u.doc,u.n,u.item
 ), rows_by_doc AS (
   SELECT p.doc,jsonb_agg(jsonb_build_object('item',p.item,'position',p.n,'ticket',coalesce(x.l->>'ticketNumber',''),
    'pnr',x.pnr,'passenger',coalesce(x.l->>'passenger',''),'airline',coalesce(x.l->>'carrier',''),
    'fare',p.fare,'services',coalesce(p.services,''),'cost',p.cost::text,'sell',p.sell::text)
    ORDER BY p.n,p.fare DESC,p.item) lines
   FROM parts p JOIN tickets x USING(doc,n) GROUP BY p.doc
 ), receipts AS (
   SELECT v.item_id,sum(v.amount) received FROM finance.dated_ticket_allocations v JOIN sales s ON v.item_id=s.doc
   WHERE (v.tenant_id,v.company_id)=(t,c) AND v.accounting_date<=d GROUP BY v.item_id
 ), refunds AS (
   SELECT f.sale_id,
     sum((f.breakdown->>'netCredit')::numeric) FILTER(WHERE f.draft#>>'{pricing,plan,parentId}' IS NULL) credit,
     sum(coalesce(f.breakdown->>'paidNow',f.breakdown->>'payout','0')::numeric) payout
   FROM travel.ticket_refund_revisions f JOIN sales s ON f.sale_id=s.doc
   WHERE (f.tenant_id,f.company_id,f.status)=(t,c,'posted') AND (f.draft->>'entryDate')::date<=d
   GROUP BY f.sale_id
 ), cards AS (
   SELECT e.doc,jsonb_agg(jsonb_build_object('position',e.n,'ticket',coalesce(x.l->>'ticketNumber',''),
    'service',coalesce(e.service,'Ancillary'),'name',e.card_name,'cost',e.cost::text,'sell',e.sell::text)
    ORDER BY e.n,e.service) lines
   FROM extras e JOIN tickets x USING(doc,n) WHERE buyer_view AND e.is_card GROUP BY e.doc
 ), kept AS (
   -- The same receipt GL reference also holds credit left with a previous buyer.
   -- Reconcile the complete receipt, without assigning that credit to the new buyer.
   SELECT s.doc,sum(m.retained) amount FROM sales s JOIN travel.buyer_moves m
    ON (m.tenant_id,m.company_id,m.document_id)=(t,c,s.doc)
   WHERE m.day<=d AND m.retained>0 GROUP BY s.doc
 ), ar AS (
   SELECT s.doc,sum(l.base_debit-l.base_credit) amount
   FROM sales s JOIN accounting.journal_lines l ON l.subledger_id=s.doc::text
   JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
   WHERE (l.tenant_id,l.company_id,l.subledger_type)=(t,c,'ticket_customer') AND j.accounting_date<=d
   GROUP BY s.doc
 ), gl AS (
   SELECT l.subledger_id,sum(l.base_credit-l.base_debit) amount
   FROM accounting.journal_lines l JOIN bills b ON l.subledger_id=b.id::text
   JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
   WHERE (l.tenant_id,l.company_id,l.subledger_type)=(t,c,'ticket_supplier') AND j.accounting_date<=d
   GROUP BY l.subledger_id
 )
 SELECT jsonb_build_object(
 'ledger',coalesce((SELECT jsonb_agg(jsonb_build_object('item',b.id,'balance',gl.amount::text) ORDER BY b.id)
   FROM bills b LEFT JOIN gl ON gl.subledger_id=b.id::text),'[]'),
 'sales',coalesce(jsonb_agg(jsonb_build_object(
   'doc',s.doc,'buyerId',p.id,'buyerCode',coalesce(p.code,''),'ledgerDue',ar.amount::text,'retained',coalesce(kept.amount,0)::text,'cards',coalesce(cards.lines,'[]'),'buyer',coalesce(p.name,'Unassigned'),'kind',coalesce(p.kind::text,'unknown'),
   'branch',coalesce(br.name,'Unassigned'),'branchId',br.id,'staffId',s.prepared_by,
   'staff',coalesce(nullif(s.draft->>'issuedByStaff',''),u.display_name,'Unassigned'),
   'issue',s.accounting_date,'gross',s.amount::text,'due',s.due::text,'received',coalesce(v.received,0)::text,
   'credit',coalesce(r.credit,0)::text,'payout',coalesce(r.payout,0)::text,'lines',coalesce(x.lines,'[]'))
   ORDER BY s.accounting_date DESC,s.doc),'[]'))
 INTO result FROM sales s
 LEFT JOIN rows_by_doc x USING(doc) LEFT JOIN ar USING(doc) LEFT JOIN kept USING(doc) LEFT JOIN cards USING(doc)
 LEFT JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,s.party_id) AND p.kind IN ('agent','direct')
 LEFT JOIN platform.branches br ON (br.tenant_id,br.company_id,br.id)=(t,c,(s.draft->>'branchId')::uuid)
 LEFT JOIN platform.users u ON u.id=s.prepared_by
 LEFT JOIN receipts v ON v.item_id=s.doc LEFT JOIN refunds r ON r.sale_id=s.doc;
 RETURN register||jsonb_build_object('distribution',result);
END $lines$;
REVOKE ALL ON FUNCTION travel.ticket_distribution_rows(text,jsonb,boolean) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.supplier_distribution(subject text, supplier uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $report$
DECLARE
 t uuid := platform.current_tenant_id();
 c uuid := platform.current_company_id();
 register jsonb;
BEGIN
 IF supplier IS NULL OR accounting.journal_company_scope(t,c) IS NOT TRUE OR platform.operating_branch() IS NOT NULL THEN
   RAISE EXCEPTION 'CONTROL_DENIED';
 END IF;
 -- Reuse every permission, visibility and company check and the exact payable population.
 register:=travel.supplier_centre(subject,jsonb_build_object('action','list','supplier',supplier));

 RETURN travel.ticket_distribution_rows(subject,register,false);
END $report$;
REVOKE ALL ON FUNCTION travel.supplier_distribution(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.supplier_distribution(text,uuid) TO erp_app_runtime;

-- One set-based, buyer-scoped register regardless of the number of suppliers.
CREATE FUNCTION travel.ticket_sourcing(subject text,buyer uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $sourcing$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 d date; zone text; buyer_kind text; bills jsonb;
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR a IS NULL OR subject IS NULL
    OR buyer IS NULL OR platform.operating_branch() IS NOT NULL THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF EXISTS(SELECT FROM unnest(ARRAY['travel.master.read','travel.ticketing.read','travel.ticketing.cost','travel.reporting.read','accounting.account.read','accounting.ledger.read']) AS req(perm)
 WHERE accounting.workflow_actor_has(t,c,a,subject,perm) IS NOT TRUE) THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 SELECT timezone,(now() AT TIME ZONE timezone)::date INTO STRICT zone,d FROM platform.companies WHERE (tenant_id,id)=(t,c) AND status='active';
 SELECT p.kind INTO buyer_kind FROM travel.ticket_parties p
 WHERE (p.tenant_id,p.company_id,p.id)=(t,c,buyer) AND p.kind IN ('direct','agent');
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;

 WITH buyer_docs AS MATERIALIZED (
   SELECT i.document_id FROM finance.receipt_items_as_of(d) i
   WHERE (i.tenant_id,i.company_id,i.party_id,i.kind)=(t,c,buyer,'receivable') AND i.id=i.document_id
 ), obligations AS MATERIALIZED (
  SELECT i.id,i.document_id doc,u.document_number ref,b.accounting_date AS day,b.due_date due,b.remaining,
   sp.id supplier_id,sp.code supplier_code,sp.name supplier_name,
   i.amount-coalesce((SELECT sum(z.cost) FROM travel.receipt_item_activity z WHERE (z.tenant_id,z.company_id,z.item_id)=(t,c,i.id) AND z.day>d),0) cost,
   coalesce(ms.name,src->>'purchaseSource',init.purchase,'Original source') source,
   coalesce(original.purchase_source_id,(src->>'sourceId')::uuid,init.srcid) source_id
  FROM travel.ticket_open_balances(t,c,d) b
  JOIN finance.current_ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,b.id)
  JOIN travel.ticket_documents u ON (u.tenant_id,u.company_id,u.id,u.status)=(t,c,i.document_id,'posted')
  JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,u.id,u.revision)
  JOIN finance.ticket_open_items original ON (original.tenant_id,original.company_id,original.id)=(t,c,i.id)
  JOIN travel.ticket_revisions rev ON (rev.tenant_id,rev.company_id,rev.document_id,rev.revision)=(t,c,u.id,u.revision)
  CROSS JOIN LATERAL travel.item_booking(t,c,i.document_id,i.id,r.draft) src
  CROSS JOIN LATERAL (SELECT raw->>'purchaseSource' purchase,(raw->>'sourceId')::uuid srcid FROM travel.booking(rev.draft,original.booking_index) raw) init
  JOIN buyer_docs bd ON bd.document_id=u.id
  JOIN travel.ticket_parties sp ON (sp.tenant_id,sp.company_id,sp.id,sp.kind)=(t,c,b.party_id,'supplier')
  LEFT JOIN travel.ticket_master_entries ms ON (ms.tenant_id,ms.company_id,ms.id,ms.kind)=(t,c,original.purchase_source_id,'source')
  WHERE b.kind='payable' AND u.kind='sale' AND u.accounting_date<=d AND travel.ticket_visible(u,subject)
 ), docs AS MATERIALIZED (SELECT DISTINCT doc FROM obligations),
 tender AS MATERIALIZED (
  SELECT x.item_id AS item,x.id,x.document_id doc,x.accounting_date AS day,x.amount,'Payment' AS kind FROM finance.ticket_supplier_allocations x JOIN obligations i ON x.item_id=i.id WHERE (x.tenant_id,x.company_id)=(t,c) AND x.accounting_date<=d
  UNION ALL SELECT x.item_id,y.id,y.document_id,y.accounting_date,-y.amount,'Payment correction' FROM finance.ticket_supplier_corrections y JOIN finance.ticket_supplier_allocations x ON (x.tenant_id,x.company_id,x.id)=(t,c,y.allocation_id)
  JOIN obligations i ON x.item_id=i.id WHERE (y.tenant_id,y.company_id)=(t,c) AND y.accounting_date<=d
 ), recoveries AS MATERIALIZED (
   SELECT h.id,h.sale_id,h.draft,h.breakdown,coalesce((h.draft->>'entryDate')::date,(h.created_at AT TIME ZONE zone)::date) AS day
   FROM travel.ticket_refund_revisions h JOIN docs x ON h.sale_id=x.doc
   WHERE (h.tenant_id,h.company_id,h.status)=(t,c,'posted')
 ), moves AS (
   SELECT item,id,day,kind,amount FROM tender
   UNION ALL SELECT i.id,h.id,h.day,'Refund',(part->>'amount')::numeric
   FROM recoveries h CROSS JOIN LATERAL jsonb_array_elements(h.breakdown->'parts') f(part)
   JOIN obligations i ON i.id=(part->>'item')::uuid
   WHERE part->>'card' IS NULL AND h.day<=d AND h.draft#>>'{pricing,plan,parentId}' IS NULL
   UNION ALL SELECT i.id,h.id,h.day,'Refund',x.amount
   FROM recoveries h JOIN travel.refund_offsets x ON (x.tenant_id,x.company_id,x.id)=(t,c,h.id)
   JOIN obligations i ON i.id=x.item_id WHERE h.breakdown->'parts' IS NULL AND h.day<=d
   UNION ALL SELECT i.id,x.id,x.accounting_date,'Credit adjustment',x.amount
   FROM finance.receipt_supplier_offsets x JOIN obligations i ON i.id=x.item_id WHERE (x.tenant_id,x.company_id)=(t,c) AND x.accounting_date<=d
 ), totals AS (
   SELECT item,sum(amount) FILTER(WHERE kind IN ('Payment','Payment correction')) paid,
     sum(amount) FILTER(WHERE kind='Refund') recovery,
     sum(amount) FILTER(WHERE kind='Credit adjustment') adjustment FROM moves GROUP BY item
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'doc',i.doc,'ref',i.ref,'source',i.source,'sourceId',i.source_id,
 'supplierId',i.supplier_id,'supplierName',i.supplier_name,'supplierCode',i.supplier_code,'day',i.day,'due',i.due,
 'cost',i.cost::text,'remaining',i.remaining::text,'paid',coalesce(mv.paid,0)::text,'tickets','[]'::jsonb,'movements','[]'::jsonb,
 'recovery',coalesce(mv.recovery,0)::text,'adjustment',coalesce(mv.adjustment,0)::text)
 ORDER BY i.day DESC,i.id),'[]') INTO bills FROM obligations i LEFT JOIN totals mv ON mv.item=i.id;
 RETURN travel.ticket_distribution_rows(subject,jsonb_build_object('buyer',buyer,'kind',buyer_kind,'today',d,'items',bills),true);
END $sourcing$;
REVOKE ALL ON FUNCTION travel.ticket_sourcing(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_sourcing(text,uuid) TO erp_app_runtime;
