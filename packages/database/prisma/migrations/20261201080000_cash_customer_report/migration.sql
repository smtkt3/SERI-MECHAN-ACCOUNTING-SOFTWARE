BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE FUNCTION travel.cash_customer_report(subject text, filters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET DateStyle = 'ISO, YMD' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  end_day date := (filters->>'to')::date;
  start_day date := (filters->>'from')::date;
  token text := filters->>'cursor';
  digest text;
  currency text;
BEGIN
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
     OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.reporting.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF end_day IS NULL OR start_day > end_day THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;
  SELECT base_currency INTO STRICT currency FROM platform.companies WHERE (tenant_id,id)=(t,c);
  digest := md5(jsonb_build_array(t,c,actor,filters-'cursor',
    coalesce((SELECT version FROM finance.ticketing_report_versions WHERE (tenant_id,company_id)=(t,c)),0))::text);
  IF token IS NOT NULL AND split_part(token,':',1) <> digest THEN
    RAISE EXCEPTION 'TICKET_REPORT_STALE' USING ERRCODE='23514';
  END IF;
  RETURN (
    WITH eligible AS MATERIALIZED (
      SELECT d.id,d.document_number AS number,p.name AS customer,
        i.accounting_date AS day,i.due_date,i.amount,
        travel.ticket_remaining(t,c,i.id,i.amount,end_day) AS balance
      FROM finance.ticket_open_items i
      JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.document_id)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(i.tenant_id,i.company_id,i.party_id)
      WHERE (i.tenant_id,i.company_id)=(t,c) AND i.kind='receivable' AND p.kind='direct'
        AND d.status='posted' AND (start_day IS NULL OR i.accounting_date>=start_day)
        AND i.accounting_date<=end_day
        AND ((filters->>'receipt') IS NULL OR upper(d.document_number)=upper(filters->>'receipt'))
    ), matched AS MATERIALIZED (
      SELECT * FROM eligible WHERE NOT coalesce((filters->>'dueOnly')::boolean,false)
        OR (due_date<=end_day AND balance>0)
    ), page AS (
      SELECT * FROM matched
      WHERE token IS NULL OR (day,id)<(split_part(token,':',2)::date,split_part(token,':',3)::uuid)
      ORDER BY day DESC,id DESC LIMIT 51
    ), totals AS (
      SELECT jsonb_build_object('amount',coalesce(sum(amount),0.0000)::text,
        'received',coalesce(sum(amount-balance),0.0000)::text,
        'balance',coalesce(sum(balance),0.0000)::text) AS value FROM matched
    )
    SELECT jsonb_build_object(
      'currency',currency,'totals',(SELECT value FROM totals),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>50 THEN
        (SELECT concat(digest,':',day,':',id) FROM page ORDER BY day DESC,id DESC OFFSET 49 LIMIT 1) END,
      'items',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'number',number,'customer',customer,
        'date',day,'dueDate',due_date,'amount',amount::text,'received',(amount-balance)::text,'balance',balance::text)
        ORDER BY day DESC,id DESC),'[]'::jsonb) FROM (SELECT * FROM page ORDER BY day DESC,id DESC LIMIT 50) rows)
    )
  );
END $$;

REVOKE ALL ON FUNCTION travel.cash_customer_report(text,jsonb) FROM PUBLIC;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION travel.cash_customer_report(text,jsonb) FROM %I',external_role);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.cash_customer_report(text,jsonb) TO erp_app_runtime;

CREATE FUNCTION travel.ticket_report_defaults(subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET DateStyle = 'ISO, YMD' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  today date;
BEGIN
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
     OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.configuration.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT (transaction_timestamp() AT TIME ZONE timezone)::date INTO STRICT today
    FROM platform.companies WHERE (tenant_id,id)=(t,c);
  RETURN (
    SELECT jsonb_build_object('cost',cost.code || ' · ' || cost.name,
      'income',income.code || ' · ' || income.name,'effectiveFrom',policy.effective_from)
    FROM (VALUES (1)) anchor(id)
    LEFT JOIN LATERAL (
      SELECT effective_from,policy_payload->'ticketingV1' AS payload
      FROM config.accounting_policy_versions
      WHERE (tenant_id,company_id)=(t,c) AND status IN ('approved','superseded')
        AND effective_from<=today AND (effective_to IS NULL OR effective_to>=today)
      ORDER BY effective_from DESC,policy_version DESC LIMIT 1
    ) policy ON true
    LEFT JOIN accounting.accounts cost ON (cost.tenant_id,cost.company_id)=(t,c)
      AND cost.id::text=policy.payload->>'costAccountId'
    LEFT JOIN accounting.accounts income ON (income.tenant_id,income.company_id)=(t,c)
      AND income.id::text=policy.payload->>'revenueAccountId'
  );
END $$;
REVOKE ALL ON FUNCTION travel.ticket_report_defaults(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_report_defaults(text) TO erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.ticket_statement(t uuid,c uuid,party uuid,as_of date,first_day date,last_day date,anchor jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH party_items AS MATERIALIZED (
    SELECT i.* FROM finance.ticket_open_items i
      WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,party) AND i.accounting_date<=as_of
  ),
  activity AS (
    SELECT i.id,i.document_id,i.accounting_date AS day,i.due_date,i.kind,
      CASE WHEN i.kind='receivable' THEN i.amount ELSE 0 END AS debit,
      CASE WHEN i.kind='payable' THEN i.amount ELSE 0 END AS credit,
      travel.ticket_remaining(t,c,i.id,i.amount,as_of) AS remaining
    FROM party_items i
    UNION ALL
    SELECT a.id,a.document_id,a.accounting_date,i.due_date,'collection',0,a.amount,
      travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN finance.ticket_receipt_allocations a ON (a.tenant_id,a.company_id,a.item_id)=(t,c,i.id)
    WHERE a.accounting_date<=as_of
  ),
  running AS (
    SELECT *,sum(debit-credit) OVER (
      ORDER BY day,id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
    FROM activity
  ),
  page AS (
    SELECT e.*,w.document_number FROM running e
    JOIN travel.ticket_documents w ON (w.tenant_id,w.company_id,w.id)=(t,c,e.document_id)
    WHERE e.day BETWEEN first_day AND last_day AND (anchor IS NULL OR (e.day,e.id)>((anchor->>0)::date,(anchor->>1)::uuid))
    ORDER BY e.day,e.id LIMIT 51
  ),
  totals AS (
    SELECT coalesce(sum(debit-credit) FILTER (WHERE day<first_day),0) AS opening,
      coalesce(sum(debit) FILTER (WHERE day BETWEEN first_day AND last_day),0) AS debit,
      coalesce(sum(credit) FILTER (WHERE day BETWEEN first_day AND last_day),0) AS credit
    FROM activity
  )
  SELECT jsonb_build_object('items','[]'::jsonb,'entries',(
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'documentId',e.document_id,'documentNumber',e.document_number,
      'date',to_char(e.day,'YYYY-MM-DD'),'dueDate',to_char(e.due_date,'YYYY-MM-DD'),'kind',e.kind,
      'remaining',e.remaining::text,'debit',e.debit::text,'credit',e.credit::text,
      'runningBalance',(CASE WHEN p.kind='supplier' THEN -e.balance ELSE e.balance END)::text)
      ORDER BY e.day,e.id),'[]'::jsonb)
    FROM (SELECT * FROM page ORDER BY day,id LIMIT 50) e),
    'party',jsonb_build_object('id',p.id,'code',p.code,'name',p.name,
      'balance',travel.ticket_party_view(p,as_of)->>'outstanding','overdue',travel.ticket_party_view(p,as_of)->>'overdue'),
    'opening',CASE WHEN p.kind='supplier' THEN (-totals.opening)::text ELSE totals.opening::text END,
    'activityDebit',totals.debit::text,'activityCredit',totals.credit::text,
    'next',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT jsonb_build_array(to_char(day,'YYYY-MM-DD'),id) FROM page ORDER BY day,id OFFSET 49 LIMIT 1) END)
  FROM travel.ticket_parties p CROSS JOIN totals WHERE (p.tenant_id,p.company_id,p.id)=(t,c,party)
$$;

COMMIT;
