BEGIN;
SET LOCAL lock_timeout = '8s';

-- Primary failure can expedite the initial fallback and recovery of an
-- expired lease. A finished retry has no lease and must respect its due_at.
-- Replace only this predicate, preserving the scoped gateway and its grants.
DO $migration$
DECLARE
  definition text;
  original constant text := $old$(e.stage='fallback' AND EXISTS($old$;
  replacement constant text := $new$(e.stage='fallback' AND (e.attempts=0 OR e.lease_until IS NOT NULL) AND EXISTS($new$;
BEGIN
  SELECT pg_get_functiondef('finance.payment_approval_email(text,text,jsonb)'::regprocedure)
    INTO STRICT definition;
  IF cardinality(string_to_array(definition, original)) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected approval delivery gateway revision';
  END IF;
  EXECUTE replace(definition, original, replacement);
END
$migration$;
COMMIT;
