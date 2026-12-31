-- Retain the full ledger balance and the existing change stamp. Ticket corrections
-- affect closing cash but are not new receipts or payments (Cash Book convention).
BEGIN;
CREATE OR REPLACE FUNCTION business.cash_position(t uuid,c uuid,k uuid,d date)
RETURNS TABLE(opening numeric,received numeric,paid numeric,expected numeric,stamp text)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH movements AS (
   SELECT j.accounting_date,j.posted_at,l.base_debit,l.base_credit,
     coalesce(j.source_module='travel_ticketing' AND
       j.source_document_type IN ('supplier_correction','receipt_adjustment'),false) AS corrective
   FROM accounting.journal_lines l
   JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
   WHERE (l.tenant_id,l.company_id,l.account_id)=(t,c,k) AND j.accounting_date<=d
 )
 SELECT coalesce(sum(base_debit-base_credit) FILTER(WHERE accounting_date<d),0),
   coalesce(sum(base_debit) FILTER(WHERE accounting_date=d AND NOT corrective),0),
   coalesce(sum(base_credit) FILTER(WHERE accounting_date=d AND NOT corrective),0),
   coalesce(sum(base_debit-base_credit),0),
   md5(concat(count(*),'/',sum(base_debit),'/',sum(base_credit),'/',max(posted_at)))
 FROM movements;
$$;
REVOKE ALL ON FUNCTION business.cash_position(uuid,uuid,uuid,date) FROM PUBLIC,erp_app_runtime;

-- Amend only the daily-cash projection and physical-count validation. Keep the
-- existing scope, lock, replay, independent approval and audit paths unchanged.
DO $patch$
DECLARE
 original text:=pg_get_functiondef('business.control_access(text,text,jsonb)'::regprocedure);
 projection text:=$src$'paid',x.paid::text,'expected',x.expected::text$src$;
 validation text:=$src$v:=(args->>'counted')::numeric;$src$;
 revised text;
BEGIN
 IF cardinality(string_to_array(original,projection))<>2 OR
    cardinality(string_to_array(original,validation))<>2 THEN
   RAISE EXCEPTION 'Unexpected daily cash control definition';
 END IF;
 revised:=replace(original,projection,
   $dst$'paid',x.paid::text,'adjustment',(x.expected-x.opening-x.received+x.paid)::text,'expected',x.expected::text$dst$);
 revised:=replace(revised,validation,
   $dst$IF (args->>'counted') !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,2}0{0,2})?$' THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 v:=(args->>'counted')::numeric;$dst$);
 EXECUTE revised;
END $patch$;
COMMIT;
