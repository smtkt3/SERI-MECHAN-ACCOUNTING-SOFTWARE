BEGIN;
SET LOCAL lock_timeout = '5s';

-- An unqualified id in a SQL function resolves to the column before the
-- parameter. A different posted sale must never clear an unlinked import.
CREATE OR REPLACE FUNCTION business.exception_sale_is_posted(t uuid, c uuid, id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM travel.ticket_documents d
    WHERE (d.tenant_id, d.company_id, d.id, d.kind, d.status)
        = ($1, $2, $3, 'sale', 'posted')
  )
$$;

COMMIT;
