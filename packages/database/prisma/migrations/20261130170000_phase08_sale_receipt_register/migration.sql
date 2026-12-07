BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION travel.sale_receipt_register(subject text, filters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  requested_page integer := coalesce((filters->>'page')::integer,1);
  page_size integer := coalesce((filters->>'pageSize')::integer,50);
  start_day date := (filters->>'from')::date;
  end_day date := (filters->>'to')::date;
  can_cost boolean;
  can_contact boolean;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  can_cost := accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost');
  can_contact := accounting.workflow_actor_has(tenant,company,actor,subject,'travel.master.read');
  IF filters->>'phone' IS NOT NULL AND NOT can_contact THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF page_size NOT IN (25,50,100) OR requested_page NOT BETWEEN 1 AND 99999
     OR (start_day IS NULL)<>(end_day IS NULL)
     OR (start_day IS NOT NULL AND (end_day<start_day OR end_day-start_day>365)) THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;

  RETURN (
    WITH matched AS MATERIALIZED (
      SELECT d.id,d.accounting_date
      FROM travel.ticket_documents d
      JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
      WHERE (d.tenant_id,d.company_id,d.kind)=(tenant,company,'sale')
        AND (start_day IS NULL OR d.accounting_date BETWEEN start_day AND end_day)
        AND (filters->>'customerId' IS NULL OR d.customer_id=(filters->>'customerId')::uuid)
        AND (filters->>'status' IS NULL OR d.status=filters->>'status')
        AND (filters->>'preparer' IS NULL OR d.prepared_by=actor)
        AND (filters->>'sector' IS NULL OR strpos(lower(r.draft->>'sector'),lower(filters->>'sector'))>0)
        AND (filters->>'source' IS NULL OR strpos(lower(r.draft->>'purchaseSource'),lower(filters->>'source'))>0)
        AND (filters->>'pnr' IS NULL OR strpos(lower(r.draft->>'pnr'),lower(filters->>'pnr'))>0)
        AND (filters->>'phone' IS NULL OR strpos(
          regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'),regexp_replace(filters->>'phone','[^0-9]','','g'))>0)
        AND (filters->>'carrier' IS NULL AND filters->>'flight' IS NULL
          AND filters->>'ticket' IS NULL AND filters->>'category' IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(r.draft->'lines') ticket
            WHERE (filters->>'carrier' IS NULL OR ticket->>'carrier'=upper(filters->>'carrier'))
              AND (filters->>'flight' IS NULL OR strpos(lower(ticket->>'flight'),lower(filters->>'flight'))>0)
              AND (filters->>'ticket' IS NULL OR strpos(ticket->>'ticketNumber',filters->>'ticket')>0)
              AND (filters->>'category' IS NULL OR ticket->>'category'=filters->>'category')
          ))
    ), pagination AS (
      SELECT count(*) AS total, least(requested_page,greatest(1,(count(*)+page_size-1)/page_size)) AS page
      FROM matched
    ), selected AS MATERIALIZED (
      SELECT id,accounting_date FROM matched ORDER BY accounting_date DESC,id DESC
      OFFSET (SELECT (page-1)*page_size FROM pagination) LIMIT page_size
    ), page_drafts AS MATERIALIZED (
      SELECT d AS document,r.draft,p.name,p.phone
      FROM selected s
      JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(tenant,company,s.id)
      JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
    ), authors AS MATERIALIZED (
      SELECT preparer_id,preparer_subject,
        CASE WHEN identity->'user'->>'id'=preparer_id::text THEN identity->'user'->>'displayName' END AS name
      FROM (
        SELECT DISTINCT (document).prepared_by AS preparer_id,(document).prepared_subject AS preparer_subject
        FROM page_drafts
      ) unique_author
      CROSS JOIN LATERAL platform.resolve_user_memberships('supabase',preparer_subject) identity
    ), register_rows AS (
      SELECT (p.document).accounting_date AS entry_date,(p.document).id AS id,jsonb_build_object(
        'id',(p.document).id,'currency',(p.document).currency,'documentNumber',(p.document).document_number,
        'accountingDate',(p.document).accounting_date,'customer',p.name,'contactPhone',CASE WHEN can_contact THEN p.phone END,
        'sector',p.draft->>'sector','source',p.draft->>'purchaseSource','pnr',p.draft->>'pnr',
        'status',(p.document).status,'preparedBy',a.name,'selling',lines.selling,
        'cost',lines.cost,'collected',((p.document).amount-balance.value)::text,'outstanding',balance.value::text,
        'tickets',lines.tickets
      ) AS details
      FROM page_drafts p
      LEFT JOIN authors a ON (a.preparer_id,a.preparer_subject)=((p.document).prepared_by,(p.document).prepared_subject)
      CROSS JOIN LATERAL (
        SELECT CASE WHEN (p.document).status='posted'
          THEN travel.ticket_remaining(tenant,company,(p.document).id,(p.document).amount,'infinity'::date) END AS value
      ) balance
      CROSS JOIN LATERAL (
        SELECT sum((item->>'sell')::numeric(20,4))::text AS selling,
          CASE WHEN can_cost THEN sum((item->>'cost')::numeric(20,4))::text END AS cost,
          jsonb_agg(jsonb_build_object('number',item->>'ticketNumber','category',item->>'category',
            'carrier',item->>'carrier','flight',item->>'flight','sell',item->>'sell',
            'cost',CASE WHEN can_cost THEN item->>'cost' END) ORDER BY position) AS tickets
        FROM jsonb_array_elements(p.draft->'lines') WITH ORDINALITY AS line(item,position)
      ) lines
    )
    SELECT jsonb_build_object('total',total,'page',page,'pageSize',page_size,
      'items',(SELECT coalesce(jsonb_agg(details ORDER BY entry_date DESC,id DESC),'[]'::jsonb) FROM register_rows))
    FROM pagination
  );
END $$;

REVOKE ALL ON FUNCTION travel.sale_receipt_register(text,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION travel.sale_receipt_register(text,jsonb) FROM %I',external_role);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.sale_receipt_register(text,jsonb) TO erp_app_runtime;
COMMIT;
