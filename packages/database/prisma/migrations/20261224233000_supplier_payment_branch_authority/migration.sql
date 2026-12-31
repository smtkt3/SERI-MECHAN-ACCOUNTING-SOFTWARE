-- ADR-060. A company-wide reviewer can approve a branch supplier payment
-- for the preparer to post. Retain the ticket's existing branch on that
-- authorization. Do not change branch visibility or historic approvals.
BEGIN;
DO $patch$
DECLARE
  original text:=replace(pg_get_functiondef('platform.stamp_record_branch()'::regprocedure),chr(13),'');
  revised text;
BEGIN
  revised:=replace(original,$a$  ELSIF f='ticket' THEN$a$,$b$
  ELSIF f='authorization' AND row_data->>'evidence_ref' LIKE 'ticket-review:%'
     AND pg_input_is_valid(split_part(row_data->>'evidence_ref',':',2),'uuid') THEN
    -- Resolve the server-issued reference against the submitted document
    -- and its maker. The normal parent lookup rejects a different branch.
    SELECT d.id INTO parent_key
      FROM travel.ticket_documents d
     WHERE (d.tenant_id,d.company_id,d.id)=(NEW.tenant_id,NEW.company_id,
       split_part(row_data->>'evidence_ref',':',2)::uuid)
       AND d.kind IN ('supplier_payment','supplier_correction') AND d.status='submitted'
       AND d.prepared_by=(row_data->>'prepared_by_id')::uuid
       AND row_data->>'evidence_ref'='ticket-review:'||d.id||':'||d.revision;
    parent_family:='ticket';
  ELSIF f='ticket' THEN$b$);
  IF revised=original THEN RAISE EXCEPTION 'Unexpected branch mapping function'; END IF;
  EXECUTE revised;
END $patch$;
COMMIT;
