BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';

-- Run after master data resolution. Historic revisions are never rewritten.
CREATE FUNCTION travel.receipt_booking_snapshot(d jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE
  path text := upper(regexp_replace(d->>'sector','[[:space:]]','','g'));
  carrier text := upper(d#>>'{lines,0,carrier}');
  extra text := d->>'secondaryPhone';
BEGIN
  IF d->>'bookingType' IS NULL AND extra IS NULL THEN RETURN d; END IF;
  IF path ~ '^[A-Z]{3}(-[A-Z]{3})+$' THEN path:=replace(path,'-','/'); END IF;
  path:=regexp_replace(path,'-[A-Z0-9]{2,3}$','');
  IF coalesce(d->>'bookingType','') NOT IN ('FIT','GROUP')
    OR (d->>'bookingType'='FIT' AND jsonb_array_length(d->'lines')>9)
    OR coalesce(path,'') !~ '^[A-Z]{3}(/[A-Z]{3})+$'
    OR coalesce(carrier,'') !~ '^[A-Z0-9]{2,3}$'
    OR length(path||'-'||carrier)>80
    OR (extra IS NOT NULL AND (extra !~ '^\+[1-9][0-9]{6,14}$' OR split_part(path,'/',3)=''))
    OR coalesce(d->>'pnr','') !~ '^[A-Z0-9]{1,6}$'
    OR EXISTS(SELECT FROM jsonb_array_elements(d->'lines') x WHERE coalesce(x->>'ticketNumber','') !~ '^[0-9]{8,13}$')
  THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN d || jsonb_build_object('sector',path,'route',path||'-'||carrier);
END $$;
REVOKE ALL ON FUNCTION travel.receipt_booking_snapshot(jsonb) FROM PUBLIC;

-- Abort on drift instead of leaving a partially updated gateway.
CREATE FUNCTION pg_temp.receipt_anchor(src text, needle text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF strpos(src,needle)=0 THEN RAISE EXCEPTION 'Missing receipt migration anchor %',needle; END IF;
END $$;

DO $migrate$
DECLARE body text;
BEGIN

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_master_snapshot' AND pronargs=0;
  PERFORM pg_temp.receipt_anchor(body,$old$  RETURN NEW;$old$);
  body := replace(body,$old$  RETURN NEW;$old$,$new$  NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);
  RETURN NEW;$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_prepare' AND pronargs=2;
  PERFORM pg_temp.receipt_anchor(body,$old$n IS NULL OR n NOT BETWEEN 1 AND 60 OR$old$);
  body := replace(body,$old$n IS NULL OR n NOT BETWEEN 1 AND 60 OR$old$,$new$n IS NULL OR n < 1 OR$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_refund_draft' AND pronargs=5;
  PERFORM pg_temp.receipt_anchor(body,$old$jsonb_array_length(proposed->'tickets') NOT BETWEEN 1 AND 60$old$);
  body := replace(body,$old$jsonb_array_length(proposed->'tickets') NOT BETWEEN 1 AND 60$old$,$new$jsonb_array_length(proposed->'tickets') < 1$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='refund_pricing' AND pronargs=3;
  PERFORM pg_temp.receipt_anchor(body,$old$count_lines NOT BETWEEN 1 AND 60$old$);
  body := replace(body,$old$count_lines NOT BETWEEN 1 AND 60$old$,$new$count_lines < 1$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write' AND pronargs=6;
  PERFORM pg_temp.receipt_anchor(body,$old$      IF draft ? 'customerPhone' THEN$old$);
  body := replace(body,$old$      IF draft ? 'customerPhone' THEN$old$,$new$      IF platform.staff_branch_ids() IS NOT NULL AND NOT coalesce((draft->>'branchId')::uuid = ANY(platform.staff_branch_ids()),false)
        THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
      IF draft ? 'bookingType' AND NOT EXISTS (SELECT FROM platform.branches b
          WHERE (b.tenant_id,b.company_id,b.id,b.status)=(t,c,(draft->>'branchId')::uuid,'active'))
        THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
      IF draft ? 'customerPhone' OR draft ? 'secondaryPhone' THEN$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$SELECT jsonb_build_object('customerPhone',r.draft->'customerPhone')$old$);
  body := replace(body,$old$SELECT jsonb_build_object('customerPhone',r.draft->'customerPhone')$old$,$new$SELECT (CASE WHEN r.draft ? 'customerPhone' THEN jsonb_build_object('customerPhone',r.draft->'customerPhone') ELSE '{}'::jsonb END)
            || (CASE WHEN r.draft ? 'secondaryPhone' THEN jsonb_build_object('secondaryPhone',r.draft->'secondaryPhone') ELSE '{}'::jsonb END)$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$AND r.draft ? 'customerPhone'$old$);
  body := replace(body,$old$AND r.draft ? 'customerPhone'$old$,$new$AND (r.draft ? 'customerPhone' OR r.draft ? 'secondaryPhone')$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticketing_read' AND pronargs=5;
  PERFORM pg_temp.receipt_anchor(body,$old$result #- '{draft,customerPhone}'$old$);
  body := replace(body,$old$result #- '{draft,customerPhone}'$old$,$new$result #- '{draft,customerPhone}' #- '{draft,secondaryPhone}'$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$company_id(),'active')$old$);
  body := replace(body,$old$company_id(),'active')$old$,$new$company_id(),'active') AND (platform.staff_branch_ids() IS NULL OR id=ANY(platform.staff_branch_ids()))$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='correct_receipt' AND pronargs=7;
  PERFORM pg_temp.receipt_anchor(body,$old$'pnr','customerPhone','route'$old$);
  body := replace(body,$old$'pnr','customerPhone','route'$old$,$new$'pnr','customerPhone','secondaryPhone','bookingType','route'$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$  FOR row_data IN$old$);
  body := replace(body,$old$  FOR row_data IN$old$,$new$  nxt:=travel.receipt_booking_snapshot(nxt);
  FOR row_data IN$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='receipt_diff' AND pronargs=4;
  PERFORM pg_temp.receipt_anchor(body,$old$(7,'notes','Notes')$old$);
  body := replace(body,$old$(7,'notes','Notes')$old$,$new$(7,'notes','Notes'),(8,'secondaryPhone','Second phone'),(9,'bookingType','Booking type')$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='sale_receipt_register' AND pronargs=2;
  PERFORM pg_temp.receipt_anchor(body,$old$AND (filters->>'partyKind' IS NULL$old$);
  body := replace(body,$old$AND (filters->>'partyKind' IS NULL$old$,$new$AND (filters->>'bookingType' IS NULL OR coalesce(r.draft->>'bookingType','unclassified')=filters->>'bookingType')
        AND (filters->>'partyKind' IS NULL$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$regexp_replace(filters->>'phone','[^0-9]','','g'))>0)$old$);
  body := replace(body,$old$regexp_replace(filters->>'phone','[^0-9]','','g'))>0)$old$,$new$regexp_replace(filters->>'phone','[^0-9]','','g'))>0 OR
          strpos(regexp_replace(r.draft->>'secondaryPhone','[^0-9]','','g'),regexp_replace(filters->>'phone','[^0-9]','','g'))>0)$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$'contactPhone',CASE WHEN can_contact THEN p.phone END,$old$);
  body := replace(body,$old$'contactPhone',CASE WHEN can_contact THEN p.phone END,$old$,$new$'contactPhone',CASE WHEN can_contact THEN p.phone END,
        'secondaryPhone',CASE WHEN can_contact THEN p.draft->>'secondaryPhone' END,'bookingType',p.draft->>'bookingType',$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_refund_record' AND pronargs=1;
  PERFORM pg_temp.receipt_anchor(body,$old$'pnr',source.draft->>'pnr',$old$);
  body := replace(body,$old$'pnr',source.draft->>'pnr',$old$,$new$'pnr',source.draft->>'pnr','bookingType',source.draft->>'bookingType',$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='ticket_issuance_summary' AND pronargs=3;
  PERFORM pg_temp.receipt_anchor(body,$old$requested_branch text)$old$);
  body := replace(body,$old$requested_branch text)$old$,$new$requested_branch text, requested_booking text)$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$' ', 'g')), '') AS staff_label$old$);
  body := replace(body,$old$' ', 'g')), '') AS staff_label$old$,$new$' ', 'g')), '') AS staff_label,coalesce(revision.draft->>'bookingType','unclassified') AS booking_type$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$WHERE requested_branch IS NULL OR coalesce(journal.branch_id::text,'unassigned')=requested_branch$old$);
  body := replace(body,$old$WHERE requested_branch IS NULL OR coalesce(journal.branch_id::text,'unassigned')=requested_branch$old$,$new$WHERE (requested_branch IS NULL OR coalesce(journal.branch_id::text,'unassigned')=requested_branch)
        AND (requested_booking IS NULL OR coalesce(revision.draft->>'bookingType','unclassified')=requested_booking)$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$'total', (SELECT count(*) FROM issued),$old$);
  body := replace(body,$old$'total', (SELECT count(*) FROM issued),$old$,$new$'total', (SELECT count(*) FROM issued),
      'bookings',(SELECT jsonb_build_object('FIT',count(*) FILTER (WHERE booking_type='FIT'),
        'GROUP',count(*) FILTER (WHERE booking_type='GROUP'),'unclassified',count(*) FILTER (WHERE booking_type='unclassified')) FROM issued),$new$);
  EXECUTE body;

  SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
    WHERE pronamespace='travel'::regnamespace AND proname='dashboard_sales_insights' AND pronargs=3;
  PERFORM pg_temp.receipt_anchor(body,$old$p.name AS party_name,$old$);
  body := replace(body,$old$p.name AS party_name,$old$,$new$p.name AS party_name,r.draft->>'bookingType' AS booking_type,$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$s.kind,s.party_id$old$);
  body := replace(body,$old$s.kind,s.party_id$old$,$new$s.booking_type,s.kind,s.party_id$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$count(f.amount) FILTER (WHERE f.issued) AS tickets,$old$);
  body := replace(body,$old$count(f.amount) FILTER (WHERE f.issued) AS tickets,$old$,$new$count(f.amount) FILTER (WHERE f.issued) AS tickets,
         count(*) FILTER (WHERE f.issued AND f.booking_type='FIT') AS fit_count,
         count(*) FILTER (WHERE f.issued AND f.booking_type='GROUP') AS group_count,$new$);
  PERFORM pg_temp.receipt_anchor(body,$old$'tickets',t.tickets,$old$);
  body := replace(body,$old$'tickets',t.tickets,$old$,$new$'tickets',t.tickets,'fitTickets',t.fit_count,'groupTickets',t.group_count,$new$);
  EXECUTE body;
END $migrate$;
REVOKE ALL ON FUNCTION travel.ticket_issuance_summary(text,date,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_issuance_summary(text,date,text,text) TO erp_app_runtime;
COMMIT;
