BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '30s';

-- Extend the existing scoped read without changing receipt, posting, or ledger state.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('travel.sale_receipt_register(text,jsonb)'::regprocedure);
  original text := $old$        AND (filters->>'status' IS NULL OR d.status=filters->>'status')$old$;
BEGIN
  IF strpos(definition, original)=0 OR
     strpos(substr(definition, strpos(definition, original)+length(original)), original)>0 THEN
    RAISE EXCEPTION 'Unexpected sale receipt register definition';
  END IF;

  EXECUTE replace(definition, original, $new$        AND (filters->>'partyKind' IS NULL OR p.kind=filters->>'partyKind')
        AND (filters->>'receiptNumber' IS NULL OR
             strpos(lower(d.document_number),lower(filters->>'receiptNumber'))>0)
        AND (filters->>'status' IS NULL OR d.status=filters->>'status'
             OR (filters->>'status'='pending_accounting' AND d.document_number IS NOT NULL
                 AND d.status IN ('draft','submitted','approved')))$new$);
END $migration$;

COMMIT;
