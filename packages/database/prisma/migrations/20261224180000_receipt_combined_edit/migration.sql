BEGIN;

-- ADR-059. One confirmation, version and accounting effect for the complete
-- receipt. Flatten legacy and combined changes only at the projection boundary.
CREATE VIEW travel.receipt_change_parts WITH (security_invoker=true) AS
 SELECT e.tenant_id,e.company_id,e.document_id,e.id,e.version,p.value AS financial_change
 FROM travel.receipt_edits e
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(e.financial_change->'parts',
     jsonb_build_array(e.financial_change))) p
 WHERE e.financial_change IS NOT NULL;
REVOKE ALL ON travel.receipt_change_parts FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE VIEW travel.revised_vouchers WITH (security_invoker=true) AS
 SELECT DISTINCT ON (tenant_id,company_id,(financial_change->>'voucherId'))
  tenant_id,company_id,document_id AS sale_id,(financial_change->>'voucherId')::uuid AS voucher_id,
  (financial_change->>'voucherTotal')::numeric(20,4) AS amount, financial_change->'payments' AS payments
 FROM travel.receipt_change_parts WHERE financial_change->>'voucherId' IS NOT NULL
 ORDER BY tenant_id,company_id,(financial_change->>'voucherId'),version DESC;

CREATE OR REPLACE VIEW finance.dated_ticket_allocations WITH (security_invoker=true) AS
 SELECT a.id,a.tenant_id,a.company_id,a.document_id,a.item_id,a.accounting_date,a.amount-coalesce(x.total,0) AS amount
 FROM finance.current_ticket_allocations a LEFT JOIN LATERAL (
 SELECT sum((e.financial_change->>'paymentDelta')::numeric) total FROM travel.receipt_change_parts e
 WHERE (e.tenant_id,e.company_id,e.document_id)=(a.tenant_id,a.company_id,a.item_id)
 AND e.financial_change->>'voucherId'=a.document_id::text) x ON true
 UNION ALL
 SELECT e.id,e.tenant_id,e.company_id,(e.financial_change->>'voucherId')::uuid,e.document_id,
 (e.financial_change->>'day')::date,(e.financial_change->>'paymentDelta')::numeric
 FROM travel.receipt_change_parts e WHERE (e.financial_change->>'paymentDelta')::numeric<>0;

CREATE OR REPLACE VIEW travel.receipt_services WITH (security_invoker=true) AS
 SELECT tenant_id,company_id,document_id,id,(ticket_service->>'changeDate')::date AS day,
 (ticket_service->>'lineIndex')::integer AS line_index,(ticket_service->>'sellDelta')::numeric AS sell,
 (ticket_service->>'costDelta')::numeric AS cost,ticket_service->>'kind' AS kind
 FROM travel.receipt_edits WHERE ticket_service IS NOT NULL
 UNION ALL
 SELECT tenant_id,company_id,document_id,id,(financial_change->>'day')::date,
 (financial_change->>'line')::int,(financial_change->>'sellDelta')::numeric,(financial_change->>'costDelta')::numeric,'correction'
 FROM travel.receipt_change_parts WHERE financial_change->>'line' IS NOT NULL;

CREATE OR REPLACE FUNCTION travel.current_service(e travel.receipt_edits) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT x.financial_change->'service' FROM travel.receipt_change_parts x
  WHERE (x.tenant_id,x.company_id,x.document_id)=(e.tenant_id,e.company_id,e.document_id)
  AND x.financial_change->>'serviceVersion'=e.version::text ORDER BY x.version DESC LIMIT 1),e.ticket_service)
$$;

-- Extend the existing single-change validator in place so every leg is checked
-- under the same sale lock, policy, original journals and maker permissions.
DO $migration$
DECLARE orig text; def text; f record;
BEGIN
 FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='travel'::regnamespace
 AND proname='ticket_dashboard_before_branch' LOOP
   orig:=pg_get_functiondef(f.oid);
   def:=replace(orig,$a$FROM travel.receipt_edits e JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(t,c,(e.financial_change->>'voucherId')::uuid)$a$,
     $b$FROM travel.receipt_change_parts e JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(t,c,(e.financial_change->>'voucherId')::uuid)$b$);
   IF def=orig THEN RAISE EXCEPTION 'Unexpected dashboard definition'; END IF;
   EXECUTE def;
 END LOOP;

 orig:=pg_get_functiondef('travel.receipt_edit_info(travel.ticket_documents,text)'::regprocedure);
 def:=replace(orig,$a$'financialCorrections',$a$,$b$'supplierSettled',EXISTS(
   SELECT FROM finance.ticket_supplier_allocations a
   WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.payable_item_id)),
   'financialCorrections',$b$);
 IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt edit definition'; END IF;
 EXECUTE def;

 orig:=replace(pg_get_functiondef('travel.receipt_control(text,text,text,jsonb,text)'::regprocedure),chr(13),'');
 def:=replace(orig,$a$  fields jsonb;$a$,$b$  fields jsonb;
  submitted jsonb; parts jsonb:='[]'; edits jsonb; all_fields jsonb:='[]';
  totals_before jsonb:='[]'; totals_after jsonb:='[]';
  gross_sell numeric:=0; gross_cost numeric:=0; collected_before numeric:=0; collected_after numeric:=0;$b$);
 def:=replace(def,$a$ IF change->>'kind'='payment' THEN$a$,$b$
 submitted:=change;
 edits:=CASE WHEN submitted->>'kind'='batch' THEN submitted->'changes' ELSE jsonb_build_array(submitted) END;
 IF jsonb_typeof(edits) IS DISTINCT FROM 'array' OR jsonb_array_length(edits)<1 OR
   EXISTS(SELECT FROM jsonb_array_elements(edits) x GROUP BY x->>'kind',
      CASE x->>'kind' WHEN 'payment' THEN (x->>'voucherId')::uuid::text
        WHEN 'service' THEN (x->>'version')::int::text ELSE (x->>'line')::int::text END,
      CASE WHEN x->>'kind'='included' THEN (x->>'index')::int END HAVING count(*)>1)
 THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
 -- Fares exclude all services as originally read. Lock vouchers in stable order.
 FOR change IN SELECT value FROM jsonb_array_elements(edits) WITH ORDINALITY
   ORDER BY CASE value->>'kind' WHEN 'fare' THEN 0 WHEN 'payment' THEN 2 ELSE 1 END,
     value->>'voucherId',ordinality LOOP
   service_ver:=NULL; fields:='[]'; tax:=0; sale_delta:=0; cost_delta:=0; cash_delta:=0;
   meta:=jsonb_build_object('day',day,'kind',change->>'kind');
 IF change->>'kind'='payment' THEN$b$);
 def:=replace(def,$a$line_old:=prev->'lines'->idx;$a$,$b$line_old:=nxt->'lines'->idx;$b$);
 def:=replace(def,$a$nxt:=jsonb_set(prev,ARRAY['lines',idx::text],line);$a$,
   $b$nxt:=jsonb_set(nxt,ARRAY['lines',idx::text],line);$b$);
 def:=replace(def,$a$   PERFORM travel.validate_included_services(nxt);
   fields:=coalesce(fields,'[]')||travel.receipt_diff(old_name,old_name,prev,nxt);$a$,$b$
   gross_sell:=gross_sell+abs(sale_delta);
   gross_cost:=gross_cost+abs(cost_delta);$b$);
 -- Evaluate possible duplicates against the final split, excluding every
 -- replaced voucher. No intermediate payment is visible to other requests.
 def:=replace(def,$a$   SELECT EXISTS(SELECT FROM (
      SELECT x FROM jsonb_array_elements(rows_after) x
      UNION ALL SELECT x FROM finance.current_ticket_allocations a JOIN travel.current_ticket_revisions r
       ON (r.tenant_id,r.company_id,r.document_id)=(t,c,a.document_id)
       JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id,v.revision)=(t,c,r.document_id,r.revision)
       CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') x
       WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND a.document_id<>voucher.id) all_rows
      GROUP BY x->>'accountId',(x->>'amount')::numeric,upper(btrim(coalesce(x->>'reference',''))) HAVING count(*)>1)
     INTO duplicate;$a$,
   $b$totals_before:=totals_before||rows_before; totals_after:=totals_after||rows_after;
   collected_before:=collected_before+prev_total; collected_after:=collected_after+issued_total;$b$);
 def:=replace(def,$a$  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO new_sell,new_cost$a$,$b$
   parts:=parts||jsonb_build_array(meta);
   all_fields:=all_fields||fields;
 END LOOP;
 change:=submitted;
 meta:=CASE WHEN change->>'kind'='batch' THEN jsonb_build_object('kind','batch','parts',parts,'day',day)
       ELSE parts->0 END;
 fields:=all_fields;
 IF prev IS DISTINCT FROM nxt THEN
    PERFORM travel.validate_included_services(nxt);
    fields:=fields||travel.receipt_diff(old_name,old_name,prev,nxt);
 END IF;
 rows_before:=totals_before; rows_after:=totals_after;
 prev_total:=collected_before; issued_total:=collected_after;
 cash_delta:=issued_total-prev_total;
 IF changed_payment THEN
   SELECT EXISTS(SELECT FROM (
      SELECT x FROM jsonb_array_elements(rows_after) x
      UNION ALL SELECT x FROM finance.current_ticket_allocations a JOIN travel.current_ticket_revisions r
       ON (r.tenant_id,r.company_id,r.document_id)=(t,c,a.document_id)
       JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id,v.revision)=(t,c,r.document_id,r.revision)
       CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') x
       WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id)
       AND NOT EXISTS(SELECT FROM jsonb_array_elements(parts) z WHERE z->>'voucherId'=a.document_id::text)) all_rows
      GROUP BY x->>'accountId',(x->>'amount')::numeric,upper(btrim(coalesce(x->>'reference',''))) HAVING count(*)>1)
     INTO duplicate;
 END IF;
 SELECT coalesce(jsonb_agg(flag ORDER BY first_seen),'[]') INTO flags FROM (
    SELECT value AS flag,min(ordinality) first_seen FROM jsonb_array_elements(flags) WITH ORDINALITY GROUP BY value
 ) distinct_flags;
 SELECT coalesce(sum((x->>'sellDelta')::numeric),0),coalesce(sum((x->>'costDelta')::numeric),0)
   INTO sale_delta,cost_delta FROM jsonb_array_elements(parts) x;
  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO new_sell,new_cost$b$);
 def:=replace(def,'greatest(abs(cash_delta),abs(sale_delta),abs(cost_delta),','greatest(abs(cash_delta),gross_sell,gross_cost,');
 IF strpos(def,'FOR change IN SELECT')=0 OR strpos(def,'totals_before:=totals_before')=0
    OR strpos(def,'gross_sell:=gross_sell')=0 OR strpos(def,'nxt:=jsonb_set(nxt')=0
    OR strpos(def,'line_old:=nxt')=0 OR strpos(def,'change:=submitted')=0
    OR strpos(def,'gross_sell,gross_cost')=0 OR strpos(def,'submitted jsonb')=0
 THEN RAISE EXCEPTION 'Unexpected correction validator'; END IF;
 EXECUTE def;
END $migration$;
COMMIT;
