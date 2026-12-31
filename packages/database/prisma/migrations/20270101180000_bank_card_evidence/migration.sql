BEGIN;
SET LOCAL lock_timeout = '5s';
-- Preserve the installed card authority, replay checks and journal gateway.
-- Store evidence in the existing immutable operation details and its digest.
DO $evidence$
DECLARE
  definition text := pg_get_functiondef('finance.card_settle(text,jsonb)'::regprocedure);
  anchor text := $old$ -- Aggregate only like-for-like mapped accounts.$old$;
BEGIN
  IF array_length(string_to_array(definition, anchor),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected card settlement definition';
  END IF;
  EXECUTE replace(definition, anchor, $new$
 IF jsonb_typeof(input->'statementAmount') IS DISTINCT FROM 'string'
    OR input->>'statementAmount' !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,2}0{0,2})?$'
 THEN RAISE EXCEPTION 'CARD_STATEMENT_MISMATCH' USING ERRCODE='23514'; END IF;
 IF (input->>'statementAmount')::numeric IS DISTINCT FROM total-charges
 THEN RAISE EXCEPTION 'CARD_STATEMENT_MISMATCH' USING ERRCODE='23514'; END IF;
$new$ || anchor);
END $evidence$;
COMMIT;
