BEGIN;
SET LOCAL lock_timeout = '5s';

-- refund_used subtracts only what the supplier actually returned. Reserve any
-- unrecovered cost against the service, so it cannot be claimed on the flight.
CREATE OR REPLACE FUNCTION travel.included_services(t uuid,c uuid,sale uuid,n bigint,l jsonb)
RETURNS TABLE(items jsonb,reserved_sell numeric,reserved_cost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH breakdown AS (
    SELECT a,idx,(a->>'sell')::numeric+(a->>'agencyFee')::numeric AS gross,(a->>'cost')::numeric AS cost,
      (SELECT (f.breakdown->>'supplierCredit')::numeric FROM travel.ticket_refund_revisions f WHERE
        (f.tenant_id,f.company_id,f.sale_id,f.status)=(t,c,sale,'posted')
        AND (f.draft#>>'{pricing,ancillaryIndex}')::int=idx AND (f.draft#>>'{tickets,0}')::int=n) AS recovered
    FROM jsonb_array_elements(l->'ancillaries') WITH ORDINALITY x(a,idx)
  )
  SELECT jsonb_agg(jsonb_build_object('index',idx,'service',a->>'service','reference',a->>'reference',
      'details',a->>'details','gross',gross::text,'supplierCredit',cost::text,'refunded',recovered IS NOT NULL) ORDER BY idx),
    coalesce(sum(gross) FILTER(WHERE recovered IS NULL),0),coalesce(sum(cost-coalesce(recovered,0)),0)
  FROM breakdown
$$;
COMMIT;
