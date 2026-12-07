BEGIN;

-- Internal to the existing company-authorized ticket dashboard. No direct runtime grant.
CREATE FUNCTION travel.dashboard_sales_insights(t uuid, c uuid, through_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
WITH periods(period, starts, unit) AS (
  VALUES ('weekly', date_trunc('week', through_day::timestamp)::date, 'day'),
         ('monthly', date_trunc('month', through_day::timestamp)::date, 'day'),
         ('yearly', date_trunc('year', through_day::timestamp)::date, 'month')
), sales AS MATERIALIZED (
  SELECT d.accounting_date AS sold_on, line.value, p.kind, p.id AS party_id,
         p.name AS party_name,
         nullif(btrim(regexp_replace(r.draft->>'issuedByStaff','[[:space:]]+',' ','g')),'') AS staff
  FROM travel.ticket_documents d
  JOIN travel.ticket_revisions r
    ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,d.id,d.revision)
  JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,d.customer_id)
  CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') line(value)
  WHERE (d.tenant_id,d.company_id,d.status,d.kind)=(t,c,'posted','sale')
    AND d.accounting_date BETWEEN (SELECT min(starts) FROM periods) AND through_day
), facts AS (
  SELECT p.period,p.unit,s.sold_on,(s.value->>'sell')::numeric AS amount,
         s.kind,s.party_id,s.party_name,s.staff,
         nullif(upper(btrim(s.value->>'carrier')),'') AS airline
  FROM periods p JOIN sales s ON s.sold_on >= p.starts
), totals AS (
  SELECT p.period,coalesce(sum(f.amount),0) AS amount,count(f.amount) AS tickets,
         coalesce(sum(f.amount) FILTER (WHERE f.kind='agent'),0) AS b2b
  FROM periods p LEFT JOIN facts f USING(period) GROUP BY p.period
), bucket_sales AS (
  SELECT period,date_trunc(unit,sold_on::timestamp)::date AS bucket,sum(amount) AS amount,count(*) AS tickets
  FROM facts GROUP BY period,bucket
), buckets AS (
  SELECT p.period,g::date AS day,coalesce(b.amount,0) AS amount,coalesce(b.tickets,0) AS tickets
  FROM periods p CROSS JOIN LATERAL generate_series(p.starts::timestamp,through_day::timestamp,
    CASE p.unit WHEN 'month' THEN interval '1 month' ELSE interval '1 day' END) g
  LEFT JOIN bucket_sales b ON b.period=p.period AND b.bucket=g::date
), bars AS (
  SELECT *,coalesce(round(100*amount/nullif(max(amount) OVER (PARTITION BY period),0),3),0) AS height
  FROM buckets
), grouped AS (
  SELECT f.period,k.dimension,k.key,min(k.label COLLATE "C") AS label,sum(f.amount) AS amount,count(*) AS tickets
  FROM facts f CROSS JOIN LATERAL (VALUES
    ('agents',f.party_id::text,f.party_name),
    ('staff',lower(f.staff),f.staff),
    ('airlines',f.airline,f.airline)
  ) k(dimension,key,label)
  WHERE k.dimension <> 'agents' OR f.kind='agent'
  GROUP BY f.period,k.dimension,k.key
), ranked AS (
  SELECT *,row_number() OVER (PARTITION BY period,dimension ORDER BY (key IS NULL),amount DESC,label COLLATE "C",key) AS position
  FROM grouped
), slices AS (
  SELECT period,dimension,
    CASE WHEN key IS NULL THEN 'unknown' WHEN position>5 THEN 'rest' ELSE key END AS slice_key,
    CASE WHEN key IS NULL THEN 'unrecorded' WHEN position>5 THEN 'other' ELSE 'named' END AS category,
    CASE WHEN key IS NULL THEN 'Unrecorded' WHEN position>5 THEN 'Others' ELSE label END AS label,
    min(position) AS position,sum(amount) AS amount,sum(tickets) AS tickets
  FROM ranked GROUP BY 1,2,3,4,5
), shares AS (
  SELECT *,sum(amount) OVER (PARTITION BY period,dimension) AS denominator,
    sum(amount) OVER (PARTITION BY period,dimension ORDER BY position ROWS UNBOUNDED PRECEDING) AS running
  FROM slices
), rankings AS (
  SELECT period,dimension,jsonb_agg(jsonb_build_object(
    'label',label,'category',category,'amount',amount::text,'tickets',tickets,
    'share',coalesce(round(amount*100/nullif(denominator,0),2),0)::text,
    'through',coalesce(round(running*100/nullif(denominator,0),4),0)::text
  ) ORDER BY position) AS entries FROM shares GROUP BY period,dimension
)
SELECT jsonb_object_agg(p.period,jsonb_build_object(
  'from',p.starts,'to',through_day,'amount',t.amount::text,'tickets',t.tickets,
  'average',round(t.amount/nullif(t.tickets,0),2)::text,
  'agentShare',round(t.b2b*100/nullif(t.amount,0),1)::text,
  'buckets',(SELECT jsonb_agg(jsonb_build_object('date',b.day,'amount',b.amount::text,'tickets',b.tickets,
     'height',b.height::text) ORDER BY b.day) FROM bars b WHERE b.period=p.period),
  'agents',coalesce((SELECT entries FROM rankings r WHERE r.period=p.period AND dimension='agents'),'[]'::jsonb),
  'staff',coalesce((SELECT entries FROM rankings r WHERE r.period=p.period AND dimension='staff'),'[]'::jsonb),
  'airlines',coalesce((SELECT entries FROM rankings r WHERE r.period=p.period AND dimension='airlines'),'[]'::jsonb)
)) FROM periods p JOIN totals t USING(period)
$$;
REVOKE ALL ON FUNCTION travel.dashboard_sales_insights(uuid,uuid,date) FROM PUBLIC,erp_app_runtime;

ALTER FUNCTION travel.ticket_dashboard(uuid,uuid,date,date,date,boolean) RENAME TO ticket_dashboard_before_sales_insights;
CREATE FUNCTION travel.ticket_dashboard(t uuid,c uuid,as_of date,first_day date,last_day date,disclose_cash boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT travel.ticket_dashboard_before_sales_insights(t,c,as_of,first_day,last_day,disclose_cash)
      || jsonb_build_object('salesInsights',travel.dashboard_sales_insights(t,c,last_day))
$$;
REVOKE ALL ON FUNCTION travel.ticket_dashboard(uuid,uuid,date,date,date,boolean) FROM PUBLIC,erp_app_runtime;
COMMIT;
