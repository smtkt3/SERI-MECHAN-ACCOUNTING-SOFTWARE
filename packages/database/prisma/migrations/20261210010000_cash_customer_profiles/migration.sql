BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE INDEX customer_numbered_receipts_idx
  ON travel.ticket_documents (tenant_id,company_id,customer_id,accounting_date DESC,id DESC)
  WHERE document_number IS NOT NULL AND kind IN ('sale','receipt');

-- Malaysian domestic and international forms refer to the same full phone number.
CREATE FUNCTION travel.customer_phone_key(phone text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN btrim(phone) !~ '^\+?[0-9(). -]+$' OR length(digits) NOT BETWEEN 7 AND 15 THEN NULL
    WHEN digits ~ '^00[1-9][0-9]{6,12}$' THEN substr(digits,3)
    WHEN digits ~ '^0[1-9][0-9]{7,9}$' THEN '60'||substr(digits,2)
    ELSE digits
  END
  FROM (SELECT regexp_replace(phone,'[^0-9]','','g') AS digits) normalized
$$;

CREATE FUNCTION travel.cash_customer_contact(p travel.ticket_parties)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(nullif(btrim(p.phone),''), (
    SELECT r.draft->>'customerPhone'
    FROM travel.ticket_documents d JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
    WHERE (d.tenant_id,d.company_id,d.customer_id)=(p.tenant_id,p.company_id,p.id)
      AND d.kind='sale' AND d.document_number IS NOT NULL AND d.status<>'cancelled'
      AND travel.customer_phone_key(r.draft->>'customerPhone') IS NOT NULL
    ORDER BY d.accounting_date DESC,d.id DESC LIMIT 1
  ))
$$;

CREATE FUNCTION travel.cash_customer_matches(subject text, phrase text, lookup_mode text, own_code text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  exact_phone text := travel.customer_phone_key(phrase);
  directory boolean := lookup_mode='directory';
  preparing boolean := lookup_mode='create';
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
    OR (CASE WHEN preparing THEN
          accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage')
        ELSE accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') END) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,
      CASE WHEN directory THEN 'travel.reporting.read' ELSE 'travel.ticketing.draft' END) IS NOT TRUE
    OR lookup_mode IS NULL OR lookup_mode NOT IN ('phone','directory','create') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF NOT directory AND exact_phone IS NULL THEN
    RETURN jsonb_build_object('items','[]'::jsonb,'hasMore',false);
  END IF;
  IF preparing THEN
    -- Serialise insertion of the same walk-in phone, without merging existing party records.
    PERFORM pg_advisory_xact_lock(hashtextextended('walk-in-phone:'||t||':'||c||':'||exact_phone,0));
    IF EXISTS (
      SELECT 1 FROM travel.ticket_parties p
      WHERE (p.tenant_id,p.company_id,p.kind,p.code)=(t,c,'direct',own_code)
    ) THEN RETURN jsonb_build_object('items','[]'::jsonb,'hasMore',false); END IF;
  END IF;
  RETURN (
    WITH contacts AS MATERIALIZED (
      SELECT p.id,p.code,p.name,p.active,travel.cash_customer_contact(p) AS phone
      FROM travel.ticket_parties p
      WHERE (p.tenant_id,p.company_id,p.kind)=(t,c,'direct') AND (directory OR p.active)
    ), page AS (
      SELECT p.*, EXISTS (
        SELECT 1 FROM travel.ticket_documents d
        WHERE (d.tenant_id,d.company_id,d.customer_id)=(t,c,p.id) AND d.kind='sale'
          AND d.document_number IS NOT NULL AND d.status<>'cancelled'
      ) AS has_receipts
      FROM contacts p
      WHERE CASE WHEN directory THEN
        strpos(lower(p.name),lower(phrase))>0
        OR (phrase ~ '^\+?[0-9(). -]+$' AND length(regexp_replace(phrase,'[^0-9]','','g'))>=4
          AND (travel.customer_phone_key(p.phone)=exact_phone OR
            strpos(travel.customer_phone_key(p.phone),regexp_replace(phrase,'[^0-9]','','g'))>0))
        ELSE travel.customer_phone_key(p.phone)=exact_phone
      END
      ORDER BY lower(p.name),p.id LIMIT 16
    )
    SELECT jsonb_build_object('hasMore',count(*)>15,
      'items',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'phone',phone,
          'active',active,'hasReceipts',has_receipts) ORDER BY lower(name),id)
        FROM (SELECT * FROM page ORDER BY lower(name),id LIMIT 15) shown
      ),'[]'::jsonb))
    FROM page
  );
END
$$;

CREATE FUNCTION travel.cash_customer_profile(subject text, party uuid, cursor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET DateStyle='ISO, YMD' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  customer travel.ticket_parties%ROWTYPE;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.reporting.read')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT * INTO customer FROM travel.ticket_parties p
    WHERE (p.tenant_id,p.company_id,p.kind,p.id)=(t,c,'direct',party);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN (
    WITH receipts AS MATERIALIZED (
      SELECT d.id,d.document_number AS number,d.kind,d.status,d.accounting_date AS day,
        CASE WHEN d.kind='sale' THEN coalesce(jsonb_array_length(r.draft->'lines'),d.ticket_count)
          ELSE 0 END AS ticket_count,
        d.currency,coalesce(d.amount,CASE WHEN d.kind='sale' THEN (
          SELECT sum((line->>'sell')::numeric) FROM jsonb_array_elements(r.draft->'lines') line
          WHERE line->>'sell' ~ '^[0-9]{1,16}(\.[0-9]{1,4})?$'
        ) END)::text AS amount,
        CASE WHEN d.kind='sale' THEN (r.draft->>'travelDate')::date END AS travel_day,
        nullif(r.draft->>'sector','') AS sector, nullif(r.draft->>'route','') AS route
      FROM travel.ticket_documents d JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id,d.customer_id)=(t,c,party)
        AND d.document_number IS NOT NULL AND d.kind IN ('sale','receipt')
    ), sales AS (
      SELECT * FROM receipts WHERE kind='sale' AND status<>'cancelled'
    ), counts AS (
      SELECT count(*) AS receipts,coalesce(sum(ticket_count),0) AS tickets,max(day) AS last_purchase
      FROM sales
    ), routes AS (
      SELECT coalesce(sector,route) AS sector, sum(ticket_count) AS tickets,max(travel_day) AS last_travel
      FROM sales WHERE coalesce(sector,route) IS NOT NULL
      GROUP BY coalesce(sector,route) ORDER BY max(travel_day) DESC NULLS LAST,coalesce(sector,route) LIMIT 12
    ), page AS (
      SELECT * FROM receipts r
      WHERE cursor_id IS NULL OR (r.day,r.id)<(SELECT h.day,h.id FROM receipts h WHERE h.id=cursor_id)
      ORDER BY r.day DESC,r.id DESC LIMIT 51
    )
    SELECT jsonb_build_object(
      'customer',jsonb_build_object('id',customer.id,'code',customer.code,'name',customer.name,
        'active',customer.active,'phone',travel.cash_customer_contact(customer),'hasReceipts',counts.receipts>0),
      'totals',jsonb_build_object('receipts',counts.receipts,'tickets',counts.tickets,'lastPurchase',counts.last_purchase),
      'routes',coalesce((SELECT jsonb_agg(jsonb_build_object('sector',sector,'tickets',tickets,'lastTravel',last_travel)
        ORDER BY last_travel DESC NULLS LAST,sector) FROM routes),'[]'::jsonb),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'number',number,'kind',kind,'status',status,
        'date',day,'travelDate',travel_day,'sector',sector,'route',route,'tickets',ticket_count,'currency',currency,
        'amount',amount) ORDER BY day DESC,id DESC)
        FROM (SELECT * FROM page ORDER BY day DESC,id DESC LIMIT 50) shown),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>50 THEN
        (SELECT id FROM page ORDER BY day DESC,id DESC OFFSET 49 LIMIT 1) END
    )
    FROM counts
  );
END
$$;

REVOKE ALL ON FUNCTION travel.customer_phone_key(text),travel.cash_customer_contact(travel.ticket_parties),
  travel.cash_customer_matches(text,text,text,text),travel.cash_customer_profile(text,uuid,uuid)
  FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION travel.cash_customer_matches(text,text,text,text),
  travel.cash_customer_profile(text,uuid,uuid) TO erp_app_runtime;

COMMIT;
