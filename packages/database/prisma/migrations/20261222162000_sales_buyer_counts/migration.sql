BEGIN;
-- Keep the installed current-ticket/branch projection and existing function grants.
-- Count a buyer once in each period, even when they bought multiple tickets.
DO $migration$
DECLARE
  source text := pg_get_functiondef('travel.dashboard_sales_insights(uuid,uuid,date)'::regprocedure);
  original text;
  replacement text;
BEGIN
  IF position('travel.current_tickets()' in source) = 0 THEN
    RAISE EXCEPTION 'Current ticket projection missing';
  END IF;
  FOR original,replacement IN SELECT * FROM (VALUES
    ('count(f.amount) AS tickets,', $sql$count(f.amount) AS tickets,
         count(DISTINCT f.party_id) FILTER (WHERE f.kind='direct') AS customers,
         count(DISTINCT f.party_id) FILTER (WHERE f.kind='agent') AS buyers,$sql$),
    ('AS bucket,sum(amount) AS amount,count(*) AS tickets', $sql$AS bucket,sum(amount) AS amount,count(*) AS tickets,
         count(DISTINCT party_id) FILTER (WHERE kind='direct') AS customers,
         count(DISTINCT party_id) FILTER (WHERE kind='agent') AS buyers$sql$),
    ('coalesce(b.tickets,0) AS tickets', 'coalesce(b.tickets,0) AS tickets,
         coalesce(b.customers,0) AS customers,coalesce(b.buyers,0) AS buyers'),
    ($sql$'tickets',t.tickets,$sql$, $sql$'tickets',t.tickets,'customers',t.customers,'buyingAgents',t.buyers,$sql$),
    ($sql$'tickets',b.tickets,$sql$, $sql$'tickets',b.tickets,'customers',b.customers,'buyingAgents',b.buyers,$sql$)
  ) AS edits(pattern,edited)
  LOOP
    IF array_length(string_to_array(source,original),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected dashboard report definition';
    END IF;
    source := replace(source,original,replacement);
  END LOOP;
  EXECUTE source;
END
$migration$;
COMMIT;
