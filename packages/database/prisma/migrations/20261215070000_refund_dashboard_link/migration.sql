BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- The original debt report predates refund settlement. Include posted refund
-- revisions as source evidence for the same linked journal, never generic GL
-- movements. The existing join still checks module, source ID and exact date.
-- Preserve prior migrations, journal history, role grants and report wrappers.
DO $refund_link$
DECLARE
  definition text := pg_get_functiondef(
    'travel.ticket_dashboard_before_branch(uuid,uuid,date,date,date,boolean)'::regprocedure
  );
  anchor text := $anchor$AND kind IN ('sale','receipt','supplier_payment','supplier_correction')$anchor$;
  refunds text := $body$
    UNION ALL
    SELECT r.journal_id, r.refund_id, (r.draft->>'entryDate')::date
    FROM travel.ticket_refund_revisions r
    JOIN accounting.journal_entries j
      ON (j.tenant_id,j.company_id,j.id)=(r.tenant_id,r.company_id,r.journal_id)
    WHERE (r.tenant_id,r.company_id)=(t,c) AND r.status='posted'
      AND j.accounting_date<=as_of AND j.source_document_type='ticket_refund'
      AND j.source_event_id=r.refund_id::text$body$;
BEGIN
  IF strpos(definition,anchor)=0 OR
     strpos(substr(definition,strpos(definition,anchor)+length(anchor)),anchor)>0 OR
     strpos(definition,$link$j.source_module='travel_ticketing' AND j.source_document_id=d.id::text AND j.accounting_date=d.accounting_date$link$)=0 OR
     strpos(definition,'travel.ticket_refund_revisions')>0 THEN
    RAISE EXCEPTION 'Unexpected ticket dashboard debt reconciliation implementation';
  END IF;
  EXECUTE replace(definition,anchor,anchor||refunds);
END $refund_link$;

COMMIT;
