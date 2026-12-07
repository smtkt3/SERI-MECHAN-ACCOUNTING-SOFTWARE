BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION travel.ticket_compare(subject text, mode text, from_date date, to_date date, selected_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  output jsonb;
  row_count integer;
  base_currency text;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF from_date IS NULL OR to_date IS NULL OR to_date < from_date OR to_date - from_date > 365
    OR mode IS NULL OR mode NOT IN ('sources','rows')
    OR (selected_source IS NOT NULL AND length(selected_source) NOT BETWEEN 8 AND 87) THEN
    RAISE EXCEPTION 'TICKET_COMPARE_FILTER_INVALID' USING ERRCODE='23514';
  END IF;

  IF mode = 'sources' THEN
    SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('key',s.key,'label',s.label)
      ORDER BY lower(s.label),s.key),'[]'::jsonb) INTO row_count,output
    FROM (
      SELECT id_key AS key, label
      FROM (
        SELECT 'master:'||m.id AS id_key, m.code||' · '||m.name AS label
        FROM travel.ticket_master_entries m
        WHERE (m.tenant_id,m.company_id,m.kind)=(tenant,company,'source')
        UNION ALL
        SELECT DISTINCT 'legacy:'||(r.draft->>'purchaseSource'),(r.draft->>'purchaseSource')||' · legacy'
        FROM travel.ticket_documents d
        JOIN travel.ticket_revisions r
          ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
        WHERE (d.tenant_id,d.company_id,d.status,d.kind)=(tenant,company,'posted','sale')
          AND d.accounting_date BETWEEN from_date AND to_date
          AND r.draft->>'sourceId' IS NULL AND r.draft->>'purchaseSource' IS NOT NULL
      ) choices LIMIT 1501
    ) s;
    IF row_count>1500 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_SOURCES' USING ERRCODE='23514'; END IF;
    RETURN output;
  END IF;

  SELECT c.base_currency::text INTO STRICT base_currency FROM platform.companies c
    WHERE (c.tenant_id,c.id)=(tenant,company);
  SELECT count(*),coalesce(jsonb_agg(row_data ORDER BY ticket_number,issuer,occurrence_id),'[]'::jsonb)
    INTO row_count,output
  FROM (
    SELECT o.ticket_number,o.issuer,o.id AS occurrence_id,jsonb_build_object(
      'id',o.id,'documentId',d.id,'receiptNumber',d.document_number,'date',d.accounting_date,
      'ticketNumber',o.ticket_number,'issuer',o.issuer,'source',r.draft->>'purchaseSource',
      'currency',d.currency,'cost',(r.draft->'lines'->(o.line_number-1)->>'cost')::numeric(20,4)::text
    ) AS row_data
    FROM travel.ticket_documents d
    JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
    JOIN travel.issued_ticket_occurrences o
      ON (o.tenant_id,o.company_id,o.document_id,o.revision)=(r.tenant_id,r.company_id,r.document_id,r.revision)
    WHERE (d.tenant_id,d.company_id,d.status,d.kind)=(tenant,company,'posted','sale')
      AND d.accounting_date BETWEEN from_date AND to_date
      AND (selected_source IS NULL OR selected_source=coalesce(
        'master:'||(r.draft->>'sourceId'),'legacy:'||(r.draft->>'purchaseSource')))
    LIMIT 5001
  ) rows;
  IF row_count>5000 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_ROWS' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('currency',base_currency,'rows',output);
END $$;

REVOKE ALL ON FUNCTION travel.ticket_compare(text,text,date,date,text) FROM PUBLIC,erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION travel.ticket_compare(text,text,date,date,text) FROM %I',external_role);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.ticket_compare(text,text,date,date,text) TO erp_app_runtime;
COMMIT;
