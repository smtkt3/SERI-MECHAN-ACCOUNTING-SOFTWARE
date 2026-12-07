BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- Read the immutable, posted ticket occurrences through the existing company report boundary.
CREATE FUNCTION travel.ticket_issuance_summary(subject text, requested_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  issue_day text := to_char(requested_date, 'YYYY-MM-DD');
BEGIN
  IF platform.current_scope_level() IS DISTINCT FROM 'company'
    OR NOT accounting.journal_company_scope(tenant, company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.workflow_actor_has(tenant, company, actor, subject, 'travel.reporting.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE = '42501';
  END IF;
  IF requested_date IS NULL OR requested_date < DATE '0001-01-01'
    OR requested_date > DATE '9999-12-31' THEN
    RAISE EXCEPTION 'TICKET_ISSUANCE_DATE_INVALID' USING ERRCODE = '23514';
  END IF;

  RETURN (
    WITH dated_occurrences AS (
      -- A matched provider receipt supplies the issue date even when a sale uses another date.
      SELECT occurrence.document_id, occurrence.revision, occurrence.line_number
      FROM integration.sabre_sale_claims claim
      JOIN travel.issued_ticket_occurrences occurrence
        ON (occurrence.tenant_id, occurrence.company_id, occurrence.document_id, occurrence.ticket_number) =
           (claim.tenant_id, claim.company_id, claim.sale_id, claim.number)
      WHERE (claim.tenant_id, claim.company_id, claim.issued_on) = (tenant, company, requested_date)
        AND occurrence.issuer = left(claim.number, 3)
      UNION ALL
      SELECT occurrence.document_id, occurrence.revision, occurrence.line_number
      FROM travel.ticket_revisions revision
      JOIN travel.issued_ticket_occurrences occurrence
        ON (occurrence.tenant_id, occurrence.company_id, occurrence.document_id, occurrence.revision) =
           (revision.tenant_id, revision.company_id, revision.document_id, revision.revision)
      WHERE (revision.tenant_id, revision.company_id) = (tenant, company)
        AND revision.draft->>'businessDate' = issue_day
        AND NOT EXISTS (
          SELECT 1
          FROM integration.sabre_sale_claims claim
          WHERE (claim.tenant_id, claim.company_id, claim.sale_id, claim.number) =
                (tenant, company, occurrence.document_id, occurrence.ticket_number)
            AND occurrence.issuer = left(claim.number, 3)
        )
    ), issued AS MATERIALIZED (
      SELECT
        CASE WHEN line.carrier ~ '^[A-Z0-9]{2,3}$' THEN line.carrier ELSE 'Unknown' END AS airline,
        CASE WHEN party.kind = 'agent' THEN party.id END AS agent_id,
        CASE WHEN party.kind IN ('agent','direct') THEN party.kind ELSE 'unrecorded' END AS customer_kind,
        CASE party.kind
          WHEN 'agent' THEN concat_ws(' · ', party.code, party.name)
          WHEN 'direct' THEN 'Direct customers'
          ELSE 'Customer not recorded'
        END AS agent_label,
        nullif(btrim(regexp_replace(revision.draft->>'issuedByStaff', '[[:space:]]+', ' ', 'g')), '') AS staff_label
      FROM dated_occurrences occurrence
      JOIN travel.ticket_documents document
        ON (document.tenant_id, document.company_id, document.id, document.revision,
            document.kind, document.status) =
           (tenant, company, occurrence.document_id, occurrence.revision, 'sale', 'posted')
      JOIN travel.ticket_revisions revision
        ON (revision.tenant_id, revision.company_id, revision.document_id, revision.revision) =
           (tenant, company, occurrence.document_id, occurrence.revision)
      LEFT JOIN travel.ticket_parties party
        ON (party.tenant_id, party.company_id, party.id) = (tenant, company, document.customer_id)
      CROSS JOIN LATERAL (
        SELECT revision.draft->'lines'->(occurrence.line_number - 1)->>'carrier' AS carrier
      ) line
    ), airlines AS (
      SELECT airline, count(*) AS ticket_count
      FROM issued GROUP BY airline
    ), agent_counts AS (
      SELECT agent_id, customer_kind, agent_label, airline, count(*) AS ticket_count
      FROM issued GROUP BY agent_id, customer_kind, agent_label, airline
    ), agent_rows AS (
      SELECT agent_id, customer_kind, agent_label, sum(ticket_count) AS total,
        jsonb_agg(jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline) AS airlines
      FROM agent_counts GROUP BY agent_id, customer_kind, agent_label
    ), staff_counts AS (
      SELECT lower(staff_label) AS staff_key, min(staff_label COLLATE "C") AS staff_label,
        airline, count(*) AS ticket_count
      FROM issued GROUP BY lower(staff_label), airline
    ), staff_rows AS (
      SELECT min(staff_label COLLATE "C") AS staff_label, sum(ticket_count) AS total,
        jsonb_agg(jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline) AS airlines
      FROM staff_counts GROUP BY staff_key
    )
    SELECT jsonb_build_object(
      'date', issue_day,
      'total', (SELECT count(*) FROM issued),
      'airlines', coalesce((SELECT jsonb_agg(
        jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline
      ) FROM airlines), '[]'::jsonb),
      'agents', coalesce((SELECT jsonb_agg(
        jsonb_build_object('id', agent_id, 'kind', customer_kind, 'label', agent_label,
          'total', total, 'airlines', airlines)
        ORDER BY CASE customer_kind WHEN 'agent' THEN 0 WHEN 'direct' THEN 1 ELSE 2 END,
          lower(agent_label), agent_id
      ) FROM agent_rows), '[]'::jsonb),
      'staff', coalesce((SELECT jsonb_agg(
        jsonb_build_object('label', staff_label, 'total', total, 'airlines', airlines)
        ORDER BY lower(staff_label) NULLS LAST, staff_label
      ) FROM staff_rows), '[]'::jsonb)
    )
  );
END
$$;

REVOKE ALL ON FUNCTION travel.ticket_issuance_summary(text, date) FROM PUBLIC, erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION travel.ticket_issuance_summary(text, date) FROM %I', external_role);
    END IF;
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION travel.ticket_issuance_summary(text, date) TO erp_app_runtime;

COMMIT;
