-- Append-only route directory. Preserve old codes for saved references, cursors
-- and replays. Allocate new numbers under a company lock before replay lookup.
BEGIN;
DO $migration$
DECLARE
 body text := pg_get_functiondef('travel.ticket_master(text,text,text,text,jsonb)'::regprocedure);
BEGIN
 IF strpos(body,$q$'costPrice','referenceFare','commissionRate','sourceCommissions'$q$)=0
    OR strpos(body,$q$'sourceCommissions',entry.details->'sourceCommissions'$q$)=0
    OR strpos(body,$q$  IF mode='list' THEN$q$)=0
    OR strpos(body,$q$  hash := encode(sha256(convert_to((input-'operationId')$q$)=0
    OR strpos(body,$q$  IF entry_kind IS NULL OR entry_kind NOT IN$q$)=0
    OR strpos(body,$q$'taxAmount','referenceFare','commissionRate','sourceCommissions'$q$)=0
    OR strpos(body,'''routeFee''')>0
 THEN RAISE EXCEPTION 'Unexpected ticket master definition'; END IF;

 -- Apply the same permission and preservation rules as supplier cost.
 body:=replace(body,$q$'commissionRate','sourceCommissions']$q$,$q$'commissionRate','sourceCommissions','routeFee']$q$);
 body:=replace(body,$q$'sourceCommissions',entry.details->'sourceCommissions'$q$,
                    $q$'sourceCommissions',entry.details->'sourceCommissions','routeFee',entry.details->'routeFee'$q$);

 -- Resolve legacy aliases before search, active filters and pagination. Include
 -- inactive records. New RT numbers are above the prior number of rows, so they
 -- never take an existing alias. Keep the original code as the API cursor.
 body:=replace(body,$q$  IF mode='list' THEN$q$,$new$
  IF mode='list' AND entry_kind='route' THEN
    RETURN (WITH routes AS MATERIALIZED (
      SELECT id,code,name,sector,active,version,details,created_at
      FROM travel.ticket_master_entries WHERE (tenant_id,company_id,kind)=(t,c,'route')
    ), legacy AS (
      SELECT id,row_number() OVER(ORDER BY created_at,id) rn FROM routes WHERE code LIKE 'RTE-%'
    ), slots AS (
      SELECT 'RT-'||lpad(n::text,greatest(4,length(n::text)),'0') label,row_number() OVER(ORDER BY n) rn
      FROM generate_series(1,(SELECT count(*) FROM routes)) n
      WHERE NOT EXISTS (SELECT FROM routes WHERE code='RT-'||lpad(n::text,greatest(4,length(n::text)),'0'))
    ), visible AS (
      SELECT r.*,coalesce(s.label,r.code) AS short_code
      FROM routes r LEFT JOIN legacy l USING (id) LEFT JOIN slots s ON s.rn=l.rn
    ), page AS (
      SELECT * FROM visible
      WHERE (input->>'includeInactive'='true' OR active)
        AND (input->>'after' IS NULL OR code>input->>'after')
        AND (nullif(query_text,'') IS NULL OR strpos(lower(short_code||' '||code||' '||name),query_text)>0)
      ORDER BY code LIMIT CASE WHEN input->>'includeInactive'='true' THEN 51 ELSE 250 END
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'kind','route','code',m.code,'displayCode',m.short_code,
      'name',m.name,'sector',m.sector,'active',m.active,'version',m.version,
      'details', CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
       THEN m.details ELSE m.details - ARRAY['costPrice','referenceFare','commissionRate','sourceCommissions','routeFee'] END)
      ORDER BY m.code),'[]'::jsonb) FROM page m);
  END IF;
  IF mode='list' THEN$new$);

 body:=replace(body,$q$  hash := encode(sha256(convert_to((input-'operationId')$q$,$new$
  IF entry_kind='route' AND mode='create' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ticket-route:'||t::text||':'||c::text,0));
  END IF;
  hash := encode(sha256(convert_to((input-'operationId')$new$);
 body:=replace(body,$q$  IF entry_kind IS NULL OR entry_kind NOT IN$q$,$new$
  IF entry_kind='route' AND mode='create' AND (entry_code LIKE 'RTE-%' OR entry_code ~ '^RT-[0-9]+$') THEN
    SELECT 'RT-'||lpad(n::text,greatest(4,length(n::text)),'0') INTO entry_code
    FROM (SELECT greatest(count(*),max(substring(code from '^RT-([0-9]+)$')::numeric))+1 n
          FROM travel.ticket_master_entries WHERE (tenant_id,company_id,kind)=(t,c,'route')) x;
  END IF;
  IF entry_details ? 'routeFee' AND NOT coalesce(
    CASE entry_details#>>'{routeFee,mode}'
    WHEN 'auto' THEN entry_details->'routeFee'='{"mode":"auto"}'::jsonb
    WHEN 'fixed' THEN (entry_details->'routeFee')-'amount'='{"mode":"fixed"}'::jsonb
      AND jsonb_typeof(entry_details#>'{routeFee,amount}')='string'
      AND entry_details#>>'{routeFee,amount}' ~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,4})?$'
    WHEN 'percentage' THEN (entry_details->'routeFee')-'rate'='{"mode":"percentage"}'::jsonb
      AND jsonb_typeof(entry_details#>'{routeFee,rate}')='string'
      AND entry_details#>>'{routeFee,rate}' ~ '^(([0-9]|[1-9][0-9])([.][0-9]{1,4})?|100([.]0{1,4})?)$'
    ELSE false END,false)
  THEN RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514'; END IF;
  IF entry_kind IS NULL OR entry_kind NOT IN$new$);
 EXECUTE body;
END $migration$;
COMMIT;
