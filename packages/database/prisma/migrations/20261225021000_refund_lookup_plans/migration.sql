BEGIN;
SET LOCAL lock_timeout='5s';

-- Keep PostgreSQL from compiling the receipt projections for each interactive
-- lookup. These settings are scoped to the named calls and restored on return.
ALTER FUNCTION travel.ticket_refund(text,text,text,text,uuid,jsonb) SET jit TO off;
ALTER FUNCTION travel.ticket_refund_draft(text,text,text,uuid,jsonb) SET jit TO off;
ALTER FUNCTION travel.refund_review(travel.ticket_refund_revisions) SET jit TO off;
ALTER FUNCTION travel.ticket_refund_compare(text,date,date) SET jit TO off;
ALTER FUNCTION travel.sale_receipt_register(text,jsonb) SET jit TO off;
COMMIT;
