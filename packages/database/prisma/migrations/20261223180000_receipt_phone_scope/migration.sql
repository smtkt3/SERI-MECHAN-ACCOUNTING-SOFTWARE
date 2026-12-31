BEGIN;
SET LOCAL lock_timeout = '5s';

-- The company and edition are protected by RLS. PL/pgSQL initialises the
-- DECLARE block before the gateway opens, leaving the phone key (and thus
-- the per-phone lock) null on new requests. Resolve it after authorisation.
DO $migration$
DECLARE
  src text := replace(pg_get_functiondef(
    'travel.cash_customer_matches(text,text,text,text)'::regprocedure
  ), E'\r\n', E'\n');
  old_init text := replace($original$market text := coalesce((SELECT ce.edition FROM platform.company_editions ce
              WHERE (ce.tenant_id,ce.company_id)=(t,c)),(SELECT CASE WHEN co.base_currency='BDT' THEN 'BD' ELSE 'MY' END
              FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c)));
  exact_phone text := travel.receipt_phone_key(phrase,market);$original$, E'\r\n', E'\n');
  marker text := 'IF NOT directory AND exact_phone IS NULL THEN';
BEGIN
  IF strpos(src,old_init)=0 OR strpos(src,marker)=0 THEN
    RAISE EXCEPTION 'Unexpected customer phone lookup definition';
  END IF;
  src := replace(src,old_init,'market text; exact_phone text;');
  EXECUTE replace(src,marker,$lookup$SELECT coalesce(ce.edition, CASE WHEN co.base_currency='BDT' THEN 'BD' ELSE 'MY' END)
    INTO STRICT market
    FROM platform.companies co LEFT JOIN platform.company_editions ce
      ON (ce.tenant_id,ce.company_id)=(co.tenant_id,co.id)
    WHERE (co.tenant_id,co.id)=(t,c);
  exact_phone := travel.receipt_phone_key(phrase,market);
  $lookup$ || marker);
END $migration$;
COMMIT;
