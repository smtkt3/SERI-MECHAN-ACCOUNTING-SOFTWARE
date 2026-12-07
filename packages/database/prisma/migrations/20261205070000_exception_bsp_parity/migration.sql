BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='30s';

-- Use the same matching decisions in the authorized BSP review and Inbox.
-- The caller supplies already scoped booked occurrences from travel.ticket_compare.
CREATE FUNCTION integration.compare_bsp_sale_rows(statement_rows jsonb,booked_rows jsonb)
RETURNS TABLE(row_index integer,candidates integer[],book text,difference text,outcome text)
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH billed AS (
    SELECT item.row,item.row_index::integer AS row_index
    FROM jsonb_array_elements(statement_rows) WITH ORDINALITY item(row,row_index)
  ), booked AS MATERIALIZED (
    SELECT item.row,item.row_index::integer AS row_index
    FROM jsonb_array_elements(booked_rows) WITH ORDINALITY item(row,row_index)
  ), by_reference AS MATERIALIZED (
    SELECT booked.row->>'ticketNumber' AS ticket,booked.row->>'issuer' AS issuer,
      ref.document,array_agg(booked.row_index ORDER BY booked.row_index) AS candidates
    FROM booked
    CROSS JOIN LATERAL (
      SELECT DISTINCT document
      FROM unnest(ARRAY[booked.row->>'documentId',booked.row->>'receiptNumber']) AS reference(document)
      WHERE document IS NOT NULL
    ) ref
    GROUP BY booked.row->>'ticketNumber',booked.row->>'issuer',ref.document
  ), matched AS (
    SELECT billed.*,coalesce(ref.candidates,ARRAY[]::integer[]) AS candidates,
      CASE WHEN cardinality(ref.candidates)=1 THEN booked_rows->(ref.candidates[1]-1) END AS ticket
    FROM billed
    LEFT JOIN by_reference ref
      ON billed.row->>'kind'='sale' AND billed.row->>'coupon'='ALL'
      AND (ref.ticket,ref.issuer,ref.document)=(billed.row->>'ticket',billed.row->>'issuer',billed.row->>'document')
  ), priced AS (
    SELECT matched.*,count(*) OVER(PARTITION BY ticket->>'id') AS claims,
      CASE WHEN ticket->>'currency'=row->>'currency'
        THEN round((row->>'amount')::numeric-(ticket->>'cost')::numeric,4) END AS delta
    FROM matched
  )
  SELECT priced.row_index,priced.candidates,
    CASE WHEN claims=1 THEN ticket->>'cost' END,
    CASE WHEN claims=1 THEN delta::text END,
    CASE WHEN cardinality(priced.candidates)=0 THEN 'unmatched'
      WHEN cardinality(priced.candidates)>1 THEN 'ambiguous'
      WHEN claims>1 THEN 'source-coverage-conflict'
      WHEN ticket->>'currency' IS DISTINCT FROM row->>'currency' THEN 'currency-difference'
      WHEN ticket->>'date' IS DISTINCT FROM row->>'date' THEN 'date-difference'
      WHEN delta<>0 THEN 'amount-difference'
      ELSE 'matched' END
  FROM priced ORDER BY priced.row_index
$$;
REVOKE ALL ON FUNCTION integration.compare_bsp_sale_rows(jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.compare_bsp_sale_rows(jsonb,jsonb) TO erp_app_runtime;

CREATE OR REPLACE FUNCTION business.exception_bsp_sale_facts(subject text,t uuid,c uuid,requested_source text,after_event text)
RETURNS TABLE (
  source_id text,revision text,title text,recommendation text,severity text,
  difference text,currency text,expected text,observed text,condition text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH heads AS MATERIALIZED (
    SELECT DISTINCT ON (r.cycle,r.document)
      r.id,r.at,r.statement,f.config->>'source' AS source
    FROM integration.bsp_feeds f
    JOIN integration.bsp_revisions r ON (r.tenant_id,r.company_id)=(f.tenant_id,f.company_id)
    WHERE (f.tenant_id,f.company_id)=(t,c)
    ORDER BY r.cycle,r.document,r.number DESC
  ), valid_heads AS MATERIALIZED (
    SELECT h.* FROM heads h
    WHERE h.statement->>'format'='synthetic-v1'
      AND h.statement->>'periodFrom' <= h.statement->>'periodTo'
      AND (h.statement->>'periodTo')::date-(h.statement->>'periodFrom')::date <=365
      AND (h.statement->>'count')::integer=jsonb_array_length(h.statement->'rows')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(h.statement->'rows') item
        WHERE item->>'date' NOT BETWEEN h.statement->>'periodFrom' AND h.statement->>'periodTo')
      AND (SELECT count(DISTINCT item->>'event') FROM jsonb_array_elements(h.statement->'rows') item)
        = jsonb_array_length(h.statement->'rows')
      AND (SELECT jsonb_object_agg(totals.currency,to_jsonb(totals.amount))
        FROM (SELECT item->>'currency' AS currency,sum((item->>'amount')::numeric) AS amount
          FROM jsonb_array_elements(h.statement->'rows') item GROUP BY item->>'currency') totals)
        = (SELECT jsonb_object_agg(currency,to_jsonb(amount::numeric))
          FROM jsonb_each_text(h.statement->'totals') declared(currency,amount))
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(h.statement->'rows') item
        CROSS JOIN LATERAL (SELECT encode(sha256(convert_to(item->>'event','UTF8')),'hex') AS key) event
        WHERE item->>'kind'='sale' AND item->>'coupon'='ALL'
          AND (requested_source IS NULL OR event.key=requested_source)
          AND (after_event IS NULL OR event.key COLLATE "C" > after_event COLLATE "C")
      )
  ), books AS MATERIALIZED (
    SELECT DISTINCT source,statement->>'periodFrom' AS period_from,
      statement->>'periodTo' AS period_to FROM valid_heads
  ), compared AS MATERIALIZED (
    SELECT b.*,travel.ticket_compare(subject,'rows',b.period_from::date,b.period_to::date,b.source)->'rows' AS tickets
    FROM books b
  ), classified AS (
    SELECT h.id,h.at,item.row,
      encode(sha256(convert_to(item.row->>'event','UTF8')),'hex') AS source_id,
      match.outcome,match.difference,match.book,
      (SELECT jsonb_agg(cmp.tickets->(ordinal-1) ORDER BY ordinal)
        FROM unnest(match.candidates) ordinal) AS comparable
    FROM valid_heads h
    JOIN compared cmp ON cmp.source IS NOT DISTINCT FROM h.source
      AND (cmp.period_from,cmp.period_to)=(h.statement->>'periodFrom',h.statement->>'periodTo')
    CROSS JOIN LATERAL jsonb_array_elements(h.statement->'rows') WITH ORDINALITY item(row,row_index)
    JOIN LATERAL integration.compare_bsp_sale_rows(h.statement->'rows',cmp.tickets) match
      ON match.row_index=item.row_index
    WHERE item.row->>'kind'='sale' AND item.row->>'coupon'='ALL'
  ), current_events AS (
    -- Identical cross-statement overlap is allowed by ingestion. Retain one case per event.
    -- Any outstanding coverage conflict takes precedence over an otherwise matched copy.
    SELECT DISTINCT ON (m.source_id)
      m.source_id,m.id,m.row,m.outcome,m.difference,m.book,m.comparable
    FROM classified m
    ORDER BY m.source_id,(m.outcome<>'matched') DESC,m.at DESC,m.id DESC
  )
  SELECT e.source_id,e.id::text||':'||md5(jsonb_build_array(e.outcome,e.difference,e.book,e.comparable)::text),
    CASE e.outcome
      WHEN 'unmatched' THEN 'BSP sale without a comparable posted ticket'
      WHEN 'ambiguous' THEN 'Multiple posted ticket matches for BSP sale'
      WHEN 'source-coverage-conflict' THEN 'BSP rows claim the same posted ticket'
      WHEN 'currency-difference' THEN 'BSP sale currency differs from booked currency'
      WHEN 'date-difference' THEN 'BSP sale date differs from booked date'
      WHEN 'amount-difference' THEN 'BSP sale amount differs from booked cost'
      ELSE 'BSP sale matches posted ticket'
    END,
    'Compare the current billing revision with the posted ticket on the BSP evidence desk.',
    'high',e.difference,CASE WHEN e.difference IS NOT NULL THEN e.row->>'currency' END,
    CASE WHEN e.difference IS NOT NULL THEN e.book END,
    CASE WHEN e.difference IS NOT NULL THEN e.row->>'amount' END,
    CASE WHEN e.outcome='matched' THEN 'cleared' ELSE 'active' END
  FROM current_events e
  WHERE accounting.journal_company_scope(t,c)
    AND (requested_source IS NULL OR e.source_id=requested_source)
    AND (requested_source IS NOT NULL OR e.outcome<>'matched')
    AND (after_event IS NULL OR e.source_id COLLATE "C" > after_event COLLATE "C")
  ORDER BY e.source_id COLLATE "C"
  LIMIT 101
$$;

REVOKE ALL ON FUNCTION business.exception_bsp_sale_facts(text,uuid,uuid,text,text) FROM PUBLIC,erp_app_runtime;

COMMIT;
