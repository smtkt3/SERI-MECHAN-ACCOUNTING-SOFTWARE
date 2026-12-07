BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE FUNCTION travel.ticket_refund_compare(subject text, from_date date, to_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  base_currency text;
  refund_rows jsonb;
  row_count integer;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL
    OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>365 THEN
    RAISE EXCEPTION 'TICKET_COMPARE_FILTER_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT c.base_currency INTO STRICT base_currency FROM platform.companies c
  WHERE (c.tenant_id,c.id)=(tenant,company);
  SELECT count(*), coalesce(jsonb_agg(row_data ORDER BY ticket_number,occurrence_id),'[]'::jsonb)
    INTO row_count,refund_rows
  FROM (
    SELECT ticket.ticket_number,ticket.id AS occurrence_id,jsonb_build_object(
      'id',ticket.id,'documentId',sale.id,'receiptNumber',sale.document_number,
      'refundId',r.refund_id,'refundReference','RF-'||upper(right(r.refund_id::text,12)),
      'date',r.draft->>'entryDate','ticketNumber',ticket.ticket_number,'issuer',ticket.issuer,
      'source',source.draft->>'purchaseSource','currency',sale.currency,
      'cost',CASE WHEN jsonb_array_length(r.draft->'tickets')=1
        THEN (r.draft->'supplier'->>'amount')::numeric(20,4)::text END,
      'amountIssue',CASE WHEN r.draft->'supplier'->>'amount' IS NULL THEN 'missing'
        WHEN jsonb_array_length(r.draft->'tickets')>1 THEN 'combined' END
    ) AS row_data
    FROM travel.ticket_refund_revisions r
    JOIN travel.ticket_documents sale ON (sale.tenant_id,sale.company_id,sale.id)=(r.tenant_id,r.company_id,r.sale_id)
    JOIN travel.ticket_revisions source ON (source.tenant_id,source.company_id,source.document_id,source.revision)=
      (sale.tenant_id,sale.company_id,sale.id,sale.revision)
    JOIN travel.issued_ticket_occurrences ticket ON
      (ticket.tenant_id,ticket.company_id,ticket.document_id,ticket.revision)=
      (sale.tenant_id,sale.company_id,sale.id,sale.revision)
      AND (r.draft->'tickets') @> jsonb_build_array(ticket.line_number)
    WHERE (r.tenant_id,r.company_id,r.status)=(tenant,company,'draft')
      AND (sale.kind,sale.status)=('sale','posted')
      AND (r.draft->>'entryDate')::date BETWEEN from_date AND to_date
      AND NOT EXISTS (
        SELECT 1 FROM travel.ticket_refund_revisions newer
        WHERE (newer.tenant_id,newer.company_id,newer.refund_id)=(r.tenant_id,r.company_id,r.refund_id)
          AND newer.revision>r.revision
      )
    LIMIT 5001
  ) rows;
  IF row_count>5000 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_ROWS' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('currency',base_currency,'rows',refund_rows);
END $$;
REVOKE ALL ON FUNCTION travel.ticket_refund_compare(text,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_refund_compare(text,date,date) TO erp_app_runtime;
COMMIT;
