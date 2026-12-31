-- Keep the existing credit register guards, scopes and projections. Expose the
-- original voucher and leg keys so clients never guess by date, name or amount.
DO $migration$
DECLARE
  body text := pg_get_functiondef('finance.credit_register(text)'::regprocedure);
  src text := $a$'source',e.item_id,'requestId'$a$;
  leg text := $a$'method',l->>'method','reference',l->>'reference'$a$;
BEGIN
  IF array_length(string_to_array(body,src),1) IS DISTINCT FROM 2 OR
     array_length(string_to_array(body,leg),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected credit register definition';
  END IF;
  body := replace(body,src,$b$'source',e.item_id,'voucherId',e.receipt_id,'requestId'$b$);
  EXECUTE replace(body,leg,leg || $b$,'accountId',x.id,'valueDate',l->>'valueDate'$b$);
END
$migration$;
