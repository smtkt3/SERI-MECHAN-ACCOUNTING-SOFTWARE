-- Read-only extension of the supplier register. No posting, allocation or new privileges on tables.
CREATE FUNCTION travel.supplier_distribution(subject text, supplier uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $report$
DECLARE
 t uuid := platform.current_tenant_id();
 c uuid := platform.current_company_id();
 register jsonb; result jsonb; d date;
BEGIN
 IF supplier IS NULL OR accounting.journal_company_scope(t,c) IS NOT TRUE OR platform.operating_branch() IS NOT NULL THEN
   RAISE EXCEPTION 'CONTROL_DENIED';
 END IF;
 -- Reuse every permission, visibility and company check and the exact payable population.
 register:=travel.supplier_centre(subject,jsonb_build_object('action','list','supplier',supplier));
 d:=(register->>'today')::date;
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
   SELECT s.doc,n,l,travel.booking_payable(t,c,s.doc,n::int-1) item
   FROM sales s CROSS JOIN LATERAL jsonb_array_elements(s.draft->'lines') WITH ORDINALITY lines(l,n)
 ), extras AS MATERIALIZED (
   SELECT x.doc,x.n,coalesce(i.id,x.item) item,p.a->>'service' service,
     (p.a->>'cost')::numeric cost,
     (p.a->>'sell')::numeric+coalesce((p.a->>'agencyFee')::numeric,0) sell,
     card.id IS NOT NULL is_card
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
    'passenger',coalesce(x.l->>'passenger',''),'airline',coalesce(x.l->>'carrier',''),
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
   'doc',s.doc,'buyerId',p.id,'buyer',coalesce(p.name,'Unassigned'),'kind',coalesce(p.kind::text,'unknown'),
   'branch',coalesce(br.name,'Unassigned'),'branchId',br.id,'staffId',s.prepared_by,
   'staff',coalesce(nullif(s.draft->>'issuedByStaff',''),u.display_name,'Unassigned'),
   'issue',s.accounting_date,'gross',s.amount::text,'due',s.due::text,'received',coalesce(v.received,0)::text,
   'credit',coalesce(r.credit,0)::text,'payout',coalesce(r.payout,0)::text,'lines',coalesce(x.lines,'[]'))
   ORDER BY s.accounting_date DESC,s.doc),'[]'))
 INTO result FROM sales s
 LEFT JOIN rows_by_doc x USING(doc)
 LEFT JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,s.party_id) AND p.kind IN ('agent','direct')
 LEFT JOIN platform.branches br ON (br.tenant_id,br.company_id,br.id)=(t,c,(s.draft->>'branchId')::uuid)
 LEFT JOIN platform.users u ON u.id=s.prepared_by
 LEFT JOIN receipts v ON v.item_id=s.doc LEFT JOIN refunds r ON r.sale_id=s.doc;
 RETURN register||jsonb_build_object('distribution',result);
END $report$;
REVOKE ALL ON FUNCTION travel.supplier_distribution(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.supplier_distribution(text,uuid) TO erp_app_runtime;
