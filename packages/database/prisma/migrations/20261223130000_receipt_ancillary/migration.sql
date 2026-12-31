BEGIN;
SET LOCAL lock_timeout='5s';
-- The existing sale lines remain inclusive for every consumer (posting, split
-- collection, subledgers, statements and issuer counts). Each service is a
-- component of exactly one line. Its 1-based position freezes on issue.
CREATE FUNCTION travel.validate_included_services(d jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE l jsonb; a jsonb; price numeric; expense numeric; charged numeric; supplier numeric;
BEGIN
  FOR l IN SELECT * FROM jsonb_array_elements(d->'lines') x WHERE x ? 'ancillaries' LOOP
    IF jsonb_typeof(l->'ancillaries') IS DISTINCT FROM 'array' OR jsonb_array_length(l->'ancillaries')=0
       OR EXISTS (SELECT FROM jsonb_array_elements(l->'ancillaries') x WHERE x ? 'reference'
         GROUP BY upper(btrim(x->>'reference')) HAVING count(*)>1)
    THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
    price:=0; expense:=0;
    FOR a IN SELECT * FROM jsonb_array_elements(l->'ancillaries') LOOP
      charged:=travel.ticket_amount(a->>'sell',true)+travel.ticket_amount(a->>'agencyFee',true);
      supplier:=travel.ticket_amount(a->>'cost',true);
      IF (charged=0 AND supplier=0)
        OR a-ARRAY['service','cost','sell','agencyFee','reference','details']<>'{}'
        OR coalesce(a->>'service','') NOT IN ('Baggage','Seat','Meal','Lounge','Travel insurance','Priority boarding','Wheelchair','Other')
        OR (a ? 'reference' AND coalesce(length(btrim(a->>'reference')),0) NOT BETWEEN 1 AND 80)
        OR ((a ? 'details' OR a->>'service'='Other') AND coalesce(length(btrim(a->>'details')),0) NOT BETWEEN 1 AND 160)
      THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
      price:=price+charged; expense:=expense+supplier;
    END LOOP;
    IF travel.ticket_amount(l->>'sell')<=price OR travel.ticket_amount(l->>'cost')<=expense
      OR travel.ticket_amount(l->>'supplierTax',true)>travel.ticket_amount(l->>'cost')-expense
    THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
  END LOOP;
END $$;

-- Called only inside the existing company-locked gateway. A reference may
-- cover several passengers of one group, never another active receipt.
CREATE FUNCTION travel.check_included_references(t uuid,c uuid,doc uuid,refs text[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF cardinality(refs)>0 AND (
    EXISTS(SELECT FROM travel.ticket_documents d JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,d.id,d.revision)
      CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') l
      CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') a
      WHERE (d.tenant_id,d.company_id,d.kind)=(t,c,'sale') AND d.id IS DISTINCT FROM doc
        AND d.status<>'cancelled' AND upper(btrim(a->>'reference'))=ANY(refs))
    OR EXISTS(SELECT FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id)=(t,c)
      AND e.ticket_service->>'kind'='ancillary' AND upper(e.ticket_service->>'reference')=ANY(refs))
  ) THEN RAISE EXCEPTION 'TICKET_SERVICE_DUPLICATE' USING ERRCODE='23505'; END IF;
END $$;

-- Flight-only credits cannot use amounts reserved for separately refundable
-- services. Exclude a posted service from both the reserve and the pick list.
CREATE FUNCTION travel.included_services(t uuid,c uuid,sale uuid,n bigint,l jsonb)
RETURNS TABLE(items jsonb,reserved_sell numeric,reserved_cost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH breakdown AS (
    SELECT a,idx,(a->>'sell')::numeric+(a->>'agencyFee')::numeric AS gross,(a->>'cost')::numeric AS cost,
      EXISTS(SELECT FROM travel.ticket_refund_revisions f WHERE
        (f.tenant_id,f.company_id,f.sale_id,f.status)=(t,c,sale,'posted')
        AND (f.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (f.draft#>>'{tickets,0}')::int=n) AS used
    FROM jsonb_array_elements(l->'ancillaries') WITH ORDINALITY x(a,idx)
  )
  SELECT jsonb_agg(jsonb_build_object('index',idx,'service',a->>'service','reference',a->>'reference',
      'details',a->>'details','gross',gross::text,'supplierCredit',cost::text,'refunded',used) ORDER BY idx),
    coalesce(sum(gross) FILTER(WHERE NOT used),0),coalesce(sum(cost) FILTER(WHERE NOT used),0)
  FROM breakdown
$$;
REVOKE ALL ON FUNCTION travel.included_services(uuid,uuid,uuid,bigint,jsonb),
  travel.check_included_references(uuid,uuid,uuid,text[]),travel.validate_included_services(jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION pg_temp.receipt_anchor(src text,needle text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF strpos(src,needle)=0 THEN RAISE EXCEPTION 'Missing receipt gateway anchor %',needle; END IF;
END $$;
DO $migrate$
DECLARE body text;
BEGIN

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_master_snapshot' AND pronargs=0;
  PERFORM pg_temp.receipt_anchor(body,$old$NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$old$);
  body := replace(body,$old$NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$old$,$new$PERFORM travel.validate_included_services(NEW.draft);
  PERFORM travel.check_included_references(NEW.tenant_id,NEW.company_id,NEW.document_id,ARRAY(
    SELECT DISTINCT upper(btrim(a->>'reference')) FROM jsonb_array_elements(NEW.draft->'lines') l
      CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') a WHERE a ? 'reference'));
  NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='correct_receipt' AND pronargs=7;
  PERFORM pg_temp.receipt_anchor(body,$old$FOR row_data IN SELECT * FROM jsonb_array_elements$old$);
  body := replace(body,$old$FOR row_data IN SELECT * FROM jsonb_array_elements$old$,$new$PERFORM travel.validate_included_services(nxt);
  FOR row_data IN SELECT * FROM jsonb_array_elements$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='post_ticket_service' AND pronargs=7;
  PERFORM pg_temp.receipt_anchor(body,$old$'Lounge','Other'$old$);
  body := replace(body,$old$'Lounge','Other'$old$,$new$'Lounge','Travel insurance','Priority boarding','Wheelchair','Other'$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$cost_delta:=travel.ticket_amount(change->>'cost',true);$old$);
  body := replace(body,$old$cost_delta:=travel.ticket_amount(change->>'cost',true);$old$,$new$PERFORM travel.check_included_references(t,c,NULL,ARRAY[upper(change->>'reference')]);
    cost_delta:=travel.ticket_amount(change->>'cost',true);$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticketing_read_before_branch' AND pronargs=5;
  PERFORM pg_temp.receipt_anchor(body,$old$x.item-ARRAY['cost','supplierTax']$old$);
  body := replace(body,$old$x.item-ARRAY['cost','supplierTax']$old$,$new$(x.item-ARRAY['cost','supplierTax','ancillaries']) ||
          CASE WHEN x.item ? 'ancillaries' THEN jsonb_build_object('ancillaries',(
            SELECT jsonb_agg(a-'cost' ORDER BY i) FROM jsonb_array_elements(x.item->'ancillaries') WITH ORDINALITY extra(a,i)
          )) ELSE '{}'::jsonb END$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_refund_draft' AND pronargs=5;
  PERFORM pg_temp.receipt_anchor(body,$old$'grossRemaining',((ticket.line->>'sell')::numeric-coalesce(u.gross,0))$old$);
  body := replace(body,$old$'grossRemaining',((ticket.line->>'sell')::numeric-coalesce(u.gross,0))$old$,$new$'ancillaries',coalesce(svc.items,'[]'::jsonb),
          'grossRemaining',((ticket.line->>'sell')::numeric-coalesce(u.gross,0)-svc.reserved_sell)$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$(ticket.line->>'cost')::numeric-coalesce(u.supplier,0)$old$);
  body := replace(body,$old$(ticket.line->>'cost')::numeric-coalesce(u.supplier,0)$old$,$new$(ticket.line->>'cost')::numeric-coalesce(u.supplier,0)-svc.reserved_cost$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$u ON u.line=line_no$old$);
  body := replace(body,$old$u ON u.line=line_no$old$,$new$u ON u.line=line_no
        CROSS JOIN LATERAL travel.included_services(tenant,company,sale.id,line_no,ticket.line) svc$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='refund_pricing' AND pronargs=3;
  PERFORM pg_temp.receipt_anchor(body,$old$SELECT count(*),sum(travel.ticket_amount(x->>'gross',true))$old$);
  body := replace(body,$old$SELECT count(*),sum(travel.ticket_amount(x->>'gross',true))$old$,$new$IF p ? 'ancillaryIndex' AND (jsonb_array_length(p->'lines')<>1 OR coalesce(p->>'ancillaryIndex','') !~ '^[1-9][0-9]*$') THEN
   RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT count(*),sum(travel.ticket_amount(x->>'gross',true))$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$bool_or(o.ticket IS NULL OR (x->>'gross')$old$);
  body := replace(body,$old$bool_or(o.ticket IS NULL OR (x->>'gross')$old$,$new$bool_or(o.ticket IS NULL OR
 CASE WHEN p ? 'ancillaryIndex' THEN NOT EXISTS(
    SELECT FROM jsonb_array_elements(svc.items) a WHERE (a->>'index')::int=(p->>'ancillaryIndex')::int
      AND a->>'refunded'='false' AND (x->>'gross')::numeric=(a->>'gross')::numeric
      AND (x->>'supplierCredit')::numeric<=(a->>'supplierCredit')::numeric)
 ELSE (x->>'gross')::numeric > (o.ticket->>'sell')::numeric-coalesce(u.gross,0)-svc.reserved_sell
 OR (x->>'supplierCredit')::numeric > (o.ticket->>'cost')::numeric-coalesce(u.supplier,0)-svc.reserved_cost END
 OR (x->>'gross')$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$u ON u.line=o.n;$old$);
  body := replace(body,$old$u ON u.line=o.n;$old$,$new$u ON u.line=o.n
 CROSS JOIN LATERAL travel.included_services(t,c,sale.id,o.n,o.ticket) svc;$new$);
  EXECUTE body;

  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='sale_receipt_register' AND pronargs=2;
  PERFORM pg_temp.receipt_anchor(body,$old$IF filters->>'phone' IS NOT NULL AND NOT can_contact THEN$old$);
  body := replace(body,$old$IF filters->>'phone' IS NOT NULL AND NOT can_contact THEN$old$,$new$IF filters ? 'ancillaryGroup' AND (can_cost IS NOT TRUE
    OR accounting.workflow_actor_has(tenant,company,actor,subject,'travel.reporting.read') IS NOT TRUE
    OR start_day IS NULL OR end_day IS NULL) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF filters->>'phone' IS NOT NULL AND NOT can_contact THEN$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$FROM register_rows))$old$);
  body := replace(body,$old$FROM register_rows))$old$,$new$FROM register_rows)) || CASE WHEN filters ? 'ancillaryGroup' THEN jsonb_build_object('ancillaryReport',(
      SELECT coalesce(jsonb_agg(to_jsonb(summary) ORDER BY (summary.profit)::numeric DESC,summary.label),'[]'::jsonb)
      FROM (
        SELECT label,count(*) AS count,sum(price)::text AS sell,sum(fee)::text AS fees,sum(expense)::text AS cost,
          sum(credit)::text AS refunded,sum(recovery)::text AS recovered,
          sum(price+fee-expense-credit+recovery)::text AS profit
        FROM (
          SELECT coalesce(CASE filters->>'ancillaryGroup'
            WHEN 'Service' THEN a->>'service' WHEN 'Airline' THEN l->>'carrier'
            WHEN 'Staff' THEN r.draft->>'issuedByStaff'
            WHEN 'Agent' THEN CASE WHEN p.kind='agent' THEN concat_ws(' · ',p.code,p.name) ELSE 'Direct' END
            WHEN 'Branch' THEN concat_ws(' · ',b.code,b.name)
            WHEN 'Booking type' THEN r.draft->>'bookingType' END,'Unassigned') AS label,
            (a->>'sell')::numeric AS price,(a->>'agencyFee')::numeric AS fee,(a->>'cost')::numeric AS expense,
            coalesce((f.breakdown->>'netCredit')::numeric,0) AS credit,
            coalesce((f.breakdown->>'supplierCredit')::numeric,0) AS recovery
          FROM matched m
          JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.status)=(tenant,company,m.id,'posted')
          JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(tenant,company,d.id,d.revision)
          JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(tenant,company,d.customer_id)
          LEFT JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(tenant,company,(r.draft->>'branchId')::uuid)
          CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') WITH ORDINALITY lines(l,n)
          CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') WITH ORDINALITY extras(a,idx)
          LEFT JOIN travel.ticket_refund_revisions f ON (f.tenant_id,f.company_id,f.sale_id,f.status)=(tenant,company,d.id,'posted')
            AND (f.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (f.draft#>>'{tickets,0}')::int=n
          WHERE platform.staff_branch_ids() IS NULL OR b.id=ANY(platform.staff_branch_ids())
        ) activity GROUP BY label
      ) summary
    )) ELSE '{}'::jsonb END$new$);
  EXECUTE body;
END $migrate$;
COMMIT;
