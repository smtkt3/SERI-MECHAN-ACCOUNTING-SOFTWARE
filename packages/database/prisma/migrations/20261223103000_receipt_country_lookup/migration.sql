BEGIN;
SET LOCAL lock_timeout='5s';

-- Interpret local trunk numbers in the company's edition. Do not rewrite
-- directory entries, merge customers or change existing receipt snapshots.
CREATE FUNCTION travel.receipt_phone_key(phone text, edition text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN edition='BD' AND btrim(phone) ~ '^0[0-9(). -]+$'
              AND digits ~ '^0[1-9][0-9]{6,10}$'
              THEN '880'||substr(digits,2)
              ELSE travel.customer_phone_key(phone) END
  FROM (SELECT regexp_replace(phone,'[^0-9]','','g') AS digits) n
$$;
REVOKE ALL ON FUNCTION travel.receipt_phone_key(text,text) FROM PUBLIC;

DO $migration$
DECLARE
  src text := pg_get_functiondef('travel.cash_customer_matches(text,text,text,text)'::regprocedure);
BEGIN
  IF strpos(src,'exact_phone text := travel.customer_phone_key(phrase);')=0
     OR strpos(src,'travel.customer_phone_key(p.phone)')=0 THEN
    RAISE EXCEPTION 'Unexpected customer lookup';
  END IF;
  src:=replace(src,'exact_phone text := travel.customer_phone_key(phrase);',
   $code$market text := coalesce((SELECT ce.edition FROM platform.company_editions ce
              WHERE (ce.tenant_id,ce.company_id)=(t,c)),(SELECT CASE WHEN co.base_currency='BDT' THEN 'BD' ELSE 'MY' END
              FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c)));
  exact_phone text := travel.receipt_phone_key(phrase,market);$code$);
  EXECUTE replace(src,'travel.customer_phone_key(p.phone)','travel.receipt_phone_key(p.phone,market)');
END $migration$;
COMMIT;
