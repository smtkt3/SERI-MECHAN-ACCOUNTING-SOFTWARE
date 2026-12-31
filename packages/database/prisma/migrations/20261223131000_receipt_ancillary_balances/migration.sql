BEGIN;
SET LOCAL lock_timeout = '5s';

-- A credit can reduce the open balance without the customer making a payment.
-- Use the same active allocations as receipt details, including split tenders.
DO $fix$
DECLARE
  body text := pg_get_functiondef('travel.sale_receipt_register(text,jsonb)'::regprocedure);
  prior text := body;
BEGIN
  body := replace(body,$old$((p.document).amount-balance.value)::text$old$,
    $new$CASE WHEN balance.value IS NOT NULL THEN
          (SELECT coalesce(sum(payment.amount),0)::text FROM finance.current_ticket_allocations payment
           WHERE (payment.tenant_id,payment.company_id,payment.item_id)=(tenant,company,(p.document).id))
        END$new$);
  IF body = prior THEN RAISE EXCEPTION 'Receipt register collection expression changed'; END IF;
  prior := body;
  body := replace(body,$old$WHERE platform.staff_branch_ids() IS NULL OR b.id=ANY(platform.staff_branch_ids())$old$,
    $new$WHERE (platform.staff_branch_ids() IS NULL OR b.id=ANY(platform.staff_branch_ids()))
            AND (platform.operating_branch() IS NULL OR b.id=platform.operating_branch())$new$);
  IF body = prior THEN RAISE EXCEPTION 'Ancillary branch filter changed'; END IF;
  EXECUTE body;
END $fix$;
COMMIT;
