-- The booking migration's temporary assertion function survives COMMIT.
-- Release it before the ancillary migration reuses the name on a shared connection.
BEGIN;
DROP FUNCTION IF EXISTS pg_temp.receipt_anchor(text, text);
COMMIT;
