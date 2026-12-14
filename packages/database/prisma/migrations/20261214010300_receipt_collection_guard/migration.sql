BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- ADR-034: a direct sale with payments must post both documents or neither.
-- This block follows same-operation replay, permission, payment row and amount checks.
-- Companies without a direct sale policy still use the original pending receipt workflow.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
  original text;
  revised text;
BEGIN
  FOR original, revised IN VALUES
    ($old$    IF input ? 'planSource' THEN$old$,
     $new$    IF direct_rule IS NOT NULL AND input ? 'collectionPlan'
      AND config.ticket_collection_authority(t,c,(direct_rule->>'policyId')::uuid) IS NULL THEN
      RAISE EXCEPTION 'TICKET_COLLECTION_NOT_ENABLED' USING ERRCODE = '23514';
    END IF;
    IF input ? 'planSource' THEN$new$),
    -- The voucher's confirmed_collection_evidence revalidates this same authority.
    -- If eligibility changes, let it reject the transaction rather than skip the voucher.
    ($old$          AND config.ticket_collection_authority(t,c,(direct_rule->>'policyId')::uuid) IS NOT NULL THEN$old$,
     $new$        THEN$new$)
  LOOP
    IF (length(definition) - length(replace(definition, original, ''))) / length(original) <> 1 THEN
      RAISE EXCEPTION 'Unexpected ticketing gateway for paid receipt validation';
    END IF;
    definition := replace(definition, original, revised);
  END LOOP;
  EXECUTE definition;
END $migration$;

COMMIT;
