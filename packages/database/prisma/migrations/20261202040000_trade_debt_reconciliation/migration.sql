BEGIN;

-- A mapping identifies a business purpose. An open item retains its own original account.
CREATE FUNCTION travel.trade_debt_catalog(t uuid,c uuid,cutoff date)
RETURNS TABLE(id uuid,code text,name text,status text,side text,valuation boolean)
LANGUAGE sql STABLE ROWS 32 SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH purposes AS (
    SELECT m.account_id,m.purpose FROM accounting.control_account_mappings m
      WHERE (m.tenant_id,m.company_id)=(t,c)
    UNION
    SELECT l.account_id,m.purpose FROM accounting.journal_lines l
      JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
      JOIN accounting.control_account_mappings m ON (m.tenant_id,m.company_id,m.id)=(t,c,l.control_mapping_id)
      WHERE (l.tenant_id,l.company_id)=(t,c) AND j.accounting_date<=cutoff
  ), candidates AS (
    SELECT account_id,CASE WHEN purpose='trade_payables' THEN 'payable' ELSE 'receivable' END side
      FROM purposes WHERE purpose IN ('trade_receivables','b2b_agent_receivables','trade_payables')
    UNION
    SELECT control_account_id,kind FROM finance.ticket_open_items
      WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=cutoff
    UNION
    SELECT a.id,CASE WHEN a.account_subtype='trade_payables' THEN 'payable' ELSE 'receivable' END
      FROM accounting.accounts a WHERE (a.tenant_id,a.company_id)=(t,c) AND a.is_posting_account
      AND a.account_subtype IN ('trade_receivables','b2b_agent_receivables','corporate_receivables','receivables_impairment','trade_payables')
  )
  SELECT a.id,a.code::text,a.name::text,a.status::text,
    CASE WHEN count(DISTINCT x.side)>1 OR NOT a.is_posting_account
      OR bool_or((x.side='receivable' AND a.classification<>'asset') OR (x.side='payable' AND a.classification<>'liability'))
      OR EXISTS (SELECT 1 FROM purposes p WHERE p.account_id=a.id AND p.purpose NOT IN ('trade_receivables','b2b_agent_receivables','trade_payables'))
      THEN 'conflict' ELSE min(x.side) END,
    a.is_contra OR coalesce(a.account_subtype='receivables_impairment',false)
  FROM candidates x JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,x.account_id)
  WHERE accounting.journal_company_scope(t,c) GROUP BY a.id
$$;
REVOKE ALL ON FUNCTION travel.trade_debt_catalog(uuid,uuid,date) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.ticket_dashboard(t uuid,c uuid,as_of date,first_day date,last_day date,disclose_cash boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH open_items AS MATERIALIZED (SELECT * FROM travel.ticket_open_balances(t,c,as_of)),
  party_totals AS (
    SELECT p.id,p.code,p.name,i.kind,sum(i.remaining) balance,
      coalesce(sum(i.remaining) FILTER (WHERE i.due_date<as_of),0) overdue
    FROM open_items i JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,i.party_id)
    GROUP BY p.id,p.code,p.name,i.kind HAVING sum(i.remaining)>0
  ),
  cash AS MATERIALIZED (
    SELECT a.id AS account_id,a.code,a.name,a.status,a.currency_code,a.account_subtype,
      EXISTS (SELECT 1 FROM config.ticketing_cash_accounts m WHERE (m.tenant_id,m.company_id,m.account_id)=(t,c,a.id)
        AND m.effective_from<=as_of) AS mapped
    FROM accounting.cash_book_accounts(t,c) a WHERE disclose_cash
  ),
  selected AS (SELECT account_id FROM cash),
  gl AS (
    SELECT l.account_id,sum(l.base_debit-l.base_credit) balance,
      sum(l.base_debit-l.base_credit) FILTER (WHERE j.accounting_date<first_day) AS opening,
      sum(l.base_debit) FILTER (WHERE j.accounting_date>=first_day) AS debit,
      sum(l.base_credit) FILTER (WHERE j.accounting_date>=first_day) AS credit,
      sum(l.base_debit) FILTER (WHERE j.accounting_date>=first_day AND j.source_module='travel_ticketing'
        AND j.source_document_type='supplier_correction') AS correction
    FROM selected x JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.account_id)=(t,c,x.account_id)
    JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
    WHERE j.accounting_date<=as_of GROUP BY l.account_id
  ),
  cash_totals AS (
    SELECT CASE WHEN disclose_cash THEN coalesce(sum(g.balance),0.0000) END AS amount,
      coalesce(jsonb_agg(jsonb_build_object('id',a.account_id,'code',a.code,'name',a.name,
        'method',CASE WHEN a.account_subtype='bank_account' THEN 'bank' ELSE 'cash' END,
        'accountCurrency',a.currency_code,'active',a.status='active','mapped',a.mapped,
        'opening',coalesce(g.opening,0.0000)::text,'debit',coalesce(g.debit,0.0000)::text,
        'credit',coalesce(g.credit,0.0000)::text,'correction',coalesce(g.correction,0.0000)::text,
        'balance',coalesce(g.balance,0.0000)::text) ORDER BY a.code,a.account_id),'[]'::jsonb) breakdown
    FROM cash a LEFT JOIN gl g ON g.account_id=a.account_id
  ),
  debt_catalog AS MATERIALIZED (SELECT * FROM travel.trade_debt_catalog(t,c,as_of) WHERE disclose_cash),
  ticket_accounts AS (
    SELECT i.control_account_id,sum(o.remaining) amount FROM open_items o
    JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,o.id)
    GROUP BY i.control_account_id
  ),
  -- Only a posted, linked ticket document qualifies its journal as ticket evidence.
  posted_sources AS MATERIALIZED (
    SELECT journal_id,id,accounting_date FROM travel.ticket_documents
    WHERE (tenant_id,company_id)=(t,c) AND status='posted' AND accounting_date<=as_of
      AND kind IN ('sale','receipt','supplier_payment','supplier_correction')
  ),
  source_groups AS (
    SELECT l.account_id, d.id IS NOT NULL AS linked,
      coalesce(j.source_module,'general_ledger') module,coalesce(j.source_document_type,'journal') doc_type,
      coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE j.accounting_date<first_day),0) opening,
      coalesce(sum(l.base_debit) FILTER (WHERE j.accounting_date>=first_day),0) debit,
      coalesce(sum(l.base_credit) FILTER (WHERE j.accounting_date>=first_day),0) credit,
      sum(l.base_debit-l.base_credit) signed
    FROM debt_catalog a JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.account_id)=(t,c,a.id)
    JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
    LEFT JOIN posted_sources d ON d.journal_id=j.id
      AND j.source_module='travel_ticketing' AND j.source_document_id=d.id::text AND j.accounting_date=d.accounting_date

    WHERE j.accounting_date<=as_of GROUP BY l.account_id,(d.id IS NOT NULL),j.source_module,j.source_document_type
  ),
  account_amounts AS (
    SELECT a.*, coalesce(i.amount,0) ticket,CASE WHEN a.side='payable' THEN -1 ELSE 1 END polarity,
      coalesce(sum(g.opening),0) opening,coalesce(sum(g.debit),0) debit,coalesce(sum(g.credit),0) credit,
      coalesce(sum(g.signed),0) book,coalesce(sum(g.signed) FILTER (WHERE g.linked),0) linked_book,
      coalesce(bool_or(g.signed<>0) FILTER (WHERE NOT g.linked),false) other_difference,
      coalesce(jsonb_agg(jsonb_build_object('source',g.module,'documentType',g.doc_type,
        'balance',(CASE WHEN a.side='payable' THEN -g.signed ELSE g.signed END)::text)
        ORDER BY g.module,g.doc_type) FILTER (WHERE NOT g.linked),'[]'::jsonb) unsupported
    FROM debt_catalog a LEFT JOIN ticket_accounts i ON i.control_account_id=a.id
    LEFT JOIN source_groups g ON g.account_id=a.id
    GROUP BY a.id,a.code,a.name,a.status,a.side,a.valuation,i.amount
  ),
  account_results AS (
    SELECT *,polarity*book-ticket difference,polarity*linked_book-ticket ticket_difference,
      side<>'conflict' AND polarity*linked_book=ticket AND NOT other_difference matched
    FROM account_amounts
  ),
  configs AS (
    SELECT s.kind,coalesce(count(DISTINCT m.purpose)=CASE WHEN s.kind='receivable' THEN 2 ELSE 1 END,false) configured
    FROM (VALUES ('receivable'),('payable')) s(kind)
    LEFT JOIN accounting.control_account_mappings m ON (m.tenant_id,m.company_id)=(t,c)
      AND m.scope_qualifier='default' AND m.status='active' AND
      ((s.kind='receivable' AND m.purpose IN ('trade_receivables','b2b_agent_receivables'))
       OR (s.kind='payable' AND m.purpose='trade_payables'))
    GROUP BY s.kind
  ),
  by_side AS (
    SELECT cfg.kind,cfg.configured,
      CASE WHEN NOT disclose_cash THEN 'unavailable'
        WHEN EXISTS (SELECT 1 FROM account_results WHERE side='conflict') THEN 'classification_conflict'
        WHEN bool_or(NOT a.matched) THEN 'difference'
        WHEN count(a.id)=0 AND NOT cfg.configured THEN 'unavailable' ELSE 'matched' END numerical,
      CASE WHEN disclose_cash AND NOT EXISTS (SELECT 1 FROM account_results WHERE side='conflict') AND (count(a.id)>0 OR cfg.configured) THEN coalesce(sum(a.book*a.polarity),0) END book,
      CASE WHEN disclose_cash AND NOT EXISTS (SELECT 1 FROM account_results WHERE side='conflict') AND (count(a.id)>0 OR cfg.configured) THEN coalesce(sum(a.difference),0) END difference
    FROM configs cfg LEFT JOIN account_results a ON a.side=cfg.kind GROUP BY cfg.kind,cfg.configured
  ),
  aged AS (
    SELECT kind,sum(remaining) total,jsonb_build_object(
      'notDue',coalesce(sum(remaining) FILTER (WHERE due_date>as_of),0)::text,
      'dueToday',coalesce(sum(remaining) FILTER (WHERE due_date=as_of),0)::text,
      'days1To30',coalesce(sum(remaining) FILTER (WHERE as_of-due_date BETWEEN 1 AND 30),0)::text,
      'days31To60',coalesce(sum(remaining) FILTER (WHERE as_of-due_date BETWEEN 31 AND 60),0)::text,
      'over60',coalesce(sum(remaining) FILTER (WHERE as_of-due_date>60),0)::text,
      'unknown',coalesce(sum(remaining) FILTER (WHERE due_date IS NULL),0)::text) ageing
    FROM open_items GROUP BY kind
  ),
  coverage AS (
    SELECT jsonb_object_agg(s.kind,jsonb_build_object('configured',s.configured,'numerical',s.numerical,
      'book',s.book::text,'ticket',coalesce(aged.total,0)::text,'difference',s.difference::text,
      'catalogueOpening','unverified','sourceCoverage','ticket_only','ageing',coalesce(aged.ageing,
      '{"notDue":"0","dueToday":"0","days1To30":"0","days31To60":"0","over60":"0","unknown":"0"}'::jsonb))) AS sides
    FROM by_side s LEFT JOIN aged ON aged.kind=s.kind
  ),
  debt_rows AS (
    SELECT CASE WHEN disclose_cash THEN coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'code',code,'name',name,'status',status,'side',side,'valuation',valuation,
      'opening',(opening*polarity)::text,'debit',debit::text,'credit',credit::text,'closing',(book*polarity)::text,
      'ticket',CASE WHEN side<>'conflict' THEN ticket::text END,'otherSupported',CASE WHEN side<>'conflict' THEN '0' END,'difference',CASE WHEN side<>'conflict' THEN difference::text END,
      'ticketDifference',CASE WHEN side<>'conflict' THEN ticket_difference::text END,'unsupported',unsupported,'matched',matched)
      ORDER BY code,id),'[]'::jsonb) END rows FROM account_results
  ),
  open_totals AS (
    SELECT coalesce(sum(balance) FILTER (WHERE kind='receivable'),0) ar,
      coalesce(sum(balance) FILTER (WHERE kind='payable'),0) ap FROM party_totals
  ),
  missing AS (
    SELECT coalesce(jsonb_agg(name ORDER BY name),'[]'::jsonb) entries FROM (
      SELECT 'receivable or payable controls' AS name WHERE (
        SELECT count(DISTINCT m.purpose) FROM accounting.control_account_mappings m
        WHERE (m.tenant_id,m.company_id)=(t,c) AND m.status='active' AND m.scope_qualifier='default'
          AND m.purpose IN ('trade_receivables','b2b_agent_receivables','trade_payables'))<>3
      UNION ALL
      SELECT 'distinct receivable and payable controls' WHERE EXISTS (
        SELECT 1 FROM account_results m WHERE m.side='conflict')
    ) checks
  )
  SELECT jsonb_build_object(
    'configured',missing.entries='[]'::jsonb,'missing',missing.entries,
    'complete',missing.entries='[]'::jsonb AND cv.sides#>>'{receivable,numerical}'='matched' AND cv.sides#>>'{payable,numerical}'='matched',
    'debtCoverage',cv.sides,'debtAccounts',dr.rows,
    'cashBankBalance',b.amount::text,'customerReceivables',o.ar::text,'outstandingPayables',o.ap::text,
    'totalBalance',CASE WHEN missing.entries='[]'::jsonb THEN (b.amount+o.ar)::text END,'netAfterPayables',CASE WHEN missing.entries='[]'::jsonb THEN (b.amount+o.ar-o.ap)::text END,'cashAccounts',b.breakdown,
    'reconciliation',jsonb_build_object('arGl',cv.sides#>'{receivable,book}','arDifference',cv.sides#>'{receivable,difference}','apGl',cv.sides#>'{payable,book}','apDifference',cv.sides#>'{payable,difference}'),
    'sales',(SELECT jsonb_build_object('count',coalesce(sum(w.ticket_count),0),'amount',coalesce(sum(w.amount),0)::text)
      FROM travel.ticket_documents w WHERE (w.tenant_id,w.company_id)=(t,c) AND w.status='posted'
        AND w.kind='sale' AND w.accounting_date BETWEEN first_day AND last_day),
    'collections',(SELECT jsonb_build_object('count',count(*),'amount',coalesce(sum(w.amount),0)::text)
      FROM travel.ticket_documents w WHERE (w.tenant_id,w.company_id)=(t,c) AND w.status='posted'
        AND w.kind='receipt' AND w.accounting_date BETWEEN first_day AND last_day),
    'receivables',(SELECT coalesce(jsonb_agg((to_jsonb(r)-'kind')||jsonb_build_object('balance',r.balance::text,'overdue',r.overdue::text)
      ORDER BY r.balance DESC,r.id),'[]'::jsonb)
      FROM (SELECT * FROM party_totals WHERE kind='receivable' ORDER BY balance DESC,id LIMIT 100) r),
    'payables',(SELECT coalesce(jsonb_agg((to_jsonb(p)-'kind')||jsonb_build_object('balance',p.balance::text,'overdue',p.overdue::text)
      ORDER BY p.balance DESC,p.id),'[]'::jsonb)
      FROM (SELECT * FROM party_totals WHERE kind='payable' ORDER BY balance DESC,id LIMIT 15) p),
    'due',(SELECT coalesce(jsonb_agg(jsonb_build_object('itemId',i.id,'documentId',i.document_id,'documentNumber',i.document_number,
      'name',i.name,'kind',i.kind,'dueDate',to_char(i.due_date,'YYYY-MM-DD'),'remaining',i.remaining::text)
      ORDER BY i.due_date,i.id),'[]'::jsonb)
      FROM (SELECT o.*,p.name,w.document_number FROM open_items o
        JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,o.party_id)
        JOIN travel.ticket_documents w ON (w.tenant_id,w.company_id,w.id)=(t,c,o.document_id)
        WHERE o.remaining>0 AND o.due_date<=as_of ORDER BY o.due_date,o.id LIMIT 50) i)
  )
  FROM cash_totals b CROSS JOIN coverage cv CROSS JOIN debt_rows dr CROSS JOIN open_totals o CROSS JOIN missing
$$;

CREATE OR REPLACE FUNCTION travel.ticketing_read(subject text,aal text,view_name text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  company platform.companies%ROWTYPE;
  w travel.ticket_documents%ROWTYPE;
  event audit.ticketing_events%ROWTYPE;
  party travel.ticket_parties%ROWTYPE;
  can_cost boolean;
  disclose_cash boolean;
  draft_permission text;
  draft jsonb;
  sanitized_review jsonb;
  as_of date;
  first_day date;
  last_day date;
  today date;
  token text;
  metadata jsonb;
  dashboard jsonb;
  anchor jsonb;
  page jsonb;
  search_text text;
  choices jsonb := '[]';
  required_permission text := CASE
    WHEN view_name IN ('dashboard','receivables','payables','statement') THEN 'travel.reporting.read'
    WHEN view_name='lookups' THEN 'travel.master.read'
    WHEN view_name='supplier-items' THEN 'travel.ticketing.pay'
    WHEN view_name='open-items' THEN 'travel.ticketing.collect'
    ELSE 'travel.ticketing.read' END;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,required_permission) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT company FROM platform.companies WHERE (tenant_id,id)=(t,c);
  today:=(transaction_timestamp() AT TIME ZONE company.timezone)::date;
  can_cost:=accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost');

  IF view_name='operation' THEN
    IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
    PERFORM accounting.lock_journal_company(t,c,false);
    IF NOT accounting.workflow_actor_has(t,c,actor,subject,required_permission) THEN
      RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    SELECT * INTO event FROM audit.ticketing_events e WHERE (e.tenant_id,e.company_id,e.actor_id,e.operation_id)=(t,c,actor,requested);
    IF NOT FOUND THEN RETURN jsonb_build_object('outcome','absent'); END IF;
    IF event.action='post' AND (aal IS DISTINCT FROM 'aal2' OR
      NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.post')) THEN
      RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object('outcome','committed','id',coalesce(event.document_id,event.party_id),
      'journalId',(SELECT d.journal_id FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,event.document_id))));
  ELSIF view_name='lookups' THEN
    RETURN jsonb_build_object('currency',company.base_currency,
      'customers',(SELECT coalesce(jsonb_agg(travel.ticket_party_view(p.item,today) ORDER BY p.name,p.id),'[]'::jsonb)
        FROM (SELECT x AS item,x.name,x.id FROM travel.ticket_parties x WHERE (x.tenant_id,x.company_id)=(t,c) AND x.kind<>'supplier'
          AND (input->>'search' IS NULL OR strpos(lower(x.name||' '||x.code),lower(input->>'search'))>0)
          ORDER BY x.name,x.id LIMIT 100) p),
      'suppliers',(SELECT coalesce(jsonb_agg(travel.ticket_party_view(p.item,today) ORDER BY p.name,p.id),'[]'::jsonb)
        FROM (SELECT x AS item,x.name,x.id FROM travel.ticket_parties x WHERE (x.tenant_id,x.company_id)=(t,c) AND x.kind='supplier'
          AND (input->>'search' IS NULL OR strpos(lower(x.name||' '||x.code),lower(input->>'search'))>0)
          ORDER BY x.name,x.id LIMIT 100) p),
      'accounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'method',m.method)
        ORDER BY a.code,a.id),'[]'::jsonb)
        FROM config.ticketing_cash_accounts m JOIN accounting.accounts a
        ON (a.tenant_id,a.company_id,a.id)=(m.tenant_id,m.company_id,m.account_id)
        WHERE (m.tenant_id,m.company_id)=(t,c) AND m.effective_from<=today AND a.status='active'
          AND a.classification='asset' AND a.normal_balance='debit' AND a.is_posting_account AND NOT a.is_control_account));
  ELSIF view_name='supplier-items' THEN
    IF NOT can_cost THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    IF NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,requested) AND p.kind='supplier') THEN
      RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002';
    END IF;
    RETURN (SELECT coalesce(jsonb_agg(to_jsonb(items) ORDER BY "dueDate",id),'[]'::jsonb) FROM (
      SELECT i.id,i.document_id AS "documentId",s.document_number AS "documentNumber",i.accounting_date AS "recognitionDate",
        i.due_date AS "dueDate",i.amount::text AS "faceAmount",b.balance::text AS remaining,
        r.draft->>'settlementReference' AS reference
      FROM finance.ticket_open_items i JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id)=(t,c,i.document_id)
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,s.id,s.revision)
      CROSS JOIN LATERAL (SELECT payable AS balance FROM travel.ticket_supplier_capacity(t,c,i.id,i.amount,coalesce((input->>'asOf')::date,today))) b
      WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,requested) AND i.kind='payable' AND s.status='posted'
        AND i.accounting_date<=coalesce((input->>'asOf')::date,today) AND b.balance>0
        AND strpos(lower(concat_ws(' ',s.document_number,r.draft->>'settlementReference',r.draft->>'invoiceReference')),lower(coalesce(input->>'search','')))>0
      ORDER BY i.due_date,i.id LIMIT 250) items);
  ELSIF view_name='open-items' THEN
    SELECT * INTO party FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,requested) AND p.kind<>'supplier';
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'documentId',i.document_id,'documentNumber',i.document_number,
      'dueDate',to_char(i.due_date,'YYYY-MM-DD'),'remaining',i.remaining::text) ORDER BY i.due_date,i.id),'[]'::jsonb)
      FROM (SELECT b.*,d.document_number FROM travel.ticket_open_balances(t,c,today) b JOIN travel.ticket_documents d
        ON (d.tenant_id,d.company_id,d.id)=(t,c,b.document_id)
        WHERE b.party_id=party.id AND b.kind='receivable' AND b.remaining>0 ORDER BY b.due_date,b.id LIMIT 250) i);
  ELSIF view_name='documents' THEN
    search_text:=lower(coalesce(input->>'search',''));
    RETURN (WITH items AS (
      SELECT d AS item,d.id FROM travel.ticket_documents d
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,coalesce(d.customer_id,d.supplier_id))
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id)=(t,c)
      AND (d.kind NOT IN ('supplier_payment','supplier_correction') OR can_cost)
      AND (input->>'kind' IS NULL OR d.kind=input->>'kind')
      AND (input->>'cursor' IS NULL OR d.id<(input->>'cursor')::uuid)
      AND (input->>'from' IS NULL OR d.accounting_date>=(input->>'from')::date)
      AND (input->>'to' IS NULL OR d.accounting_date<=(input->>'to')::date)
      AND (search_text='' OR strpos(lower(concat_ws(' ',p.name,p.code,p.phone,d.document_number,r.draft->>'pnr',
        r.draft->>'purchaseSource',r.draft->>'sector',d.status,d.prepared_by::text)),search_text)>0
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.draft->'lines','[]')) line
           WHERE strpos(lower(concat_ws(' ',line->>'ticketNumber',line->>'carrier',line->>'flight',line->>'passenger')),search_text)>0))
      ORDER BY d.id DESC LIMIT 51)
      SELECT jsonb_build_object('items',coalesce(jsonb_agg(travel.ticket_document_view(i.item,can_cost) ORDER BY i.id DESC),'[]'::jsonb),
        'nextCursor',CASE WHEN (SELECT count(*) FROM items)>50 THEN (SELECT id FROM items ORDER BY id DESC OFFSET 49 LIMIT 1) END)
      FROM (SELECT * FROM items ORDER BY id DESC LIMIT 50) i);
  ELSIF view_name='document' THEN
    SELECT * INTO w FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,requested);
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF w.kind IN ('supplier_payment','supplier_correction') AND NOT can_cost THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    SELECT r.draft INTO STRICT draft FROM travel.ticket_revisions r WHERE
      (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
    SELECT * INTO STRICT party FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,coalesce(w.customer_id,w.supplier_id));
    draft_permission:=CASE WHEN w.kind='supplier_correction' THEN 'travel.ticketing.correct' WHEN w.kind='supplier_payment' THEN 'travel.ticketing.pay' WHEN w.kind='sale' THEN 'travel.ticketing.draft' ELSE 'travel.ticketing.collect' END;
    IF w.kind='sale' AND NOT can_cost THEN
      draft:=jsonb_set(draft,'{lines}',coalesce((SELECT jsonb_agg(x.item-ARRAY['cost','supplierTax'] ORDER BY x.position)
        FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS x(item,position)),'[]'::jsonb));
    END IF;
    IF w.review IS NOT NULL AND (can_cost OR w.kind='receipt') THEN
      sanitized_review:=jsonb_build_object('accountingDate',w.review->>'accountingDate','periodId',w.review->>'periodId',
        'lines',(SELECT jsonb_agg(jsonb_build_object('direction',x.item->>'direction','transaction_amount',x.item->>'transaction_amount',
          'account',a.code||' · '||a.name) ORDER BY x.position)
          FROM jsonb_array_elements(w.review->'lines') WITH ORDINALITY AS x(item,position)
          JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(x.item->>'account_id')::uuid)));
    END IF;
    IF w.status='submitted' AND actor<>w.prepared_by AND (can_cost OR w.kind='receipt')
      AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.approve') THEN
      IF travel.ticket_nominated(t,c,w.prepared_by,w.prepared_subject,w.accounting_date) THEN
        choices:=choices||jsonb_build_array(jsonb_build_object('value','preparer','label','Preparer'));
      END IF;
      IF travel.ticket_nominated(t,c,actor,subject,w.accounting_date) THEN
        choices:=choices||jsonb_build_array(jsonb_build_object('value','approver','label','Independent approver'));
      END IF;
    END IF;
    RETURN jsonb_build_object('document',travel.ticket_document_view(w,can_cost),'draft',draft,'review',sanitized_review,
      'correctable',CASE WHEN w.kind='supplier_payment' AND w.status='posted' THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'itemId',i.id,'saleNumber',sale.document_number,
        'amount',a.amount::text,'available',(a.amount-coalesce((SELECT sum(x.amount) FROM finance.ticket_supplier_corrections x
        WHERE (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id)),0))::text) ORDER BY i.id),'[]'::jsonb)
        FROM finance.ticket_supplier_allocations a JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,a.item_id)
        JOIN travel.ticket_documents sale ON (sale.tenant_id,sale.company_id,sale.id)=(t,c,i.document_id)
        WHERE (a.tenant_id,a.company_id,a.document_id)=(t,c,w.id)) ELSE '[]'::jsonb END,
      'corrections',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'number',d.document_number,'date',d.accounting_date,'status',d.status,'amount',d.amount::text) ORDER BY d.accounting_date,d.id),'[]'::jsonb)
        FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.original_payment_id)=(t,c,w.id)),
      'allocationSources',CASE WHEN w.kind='supplier_payment' THEN (SELECT coalesce(jsonb_object_agg(i.id,i.document_id),'{}'::jsonb)
        FROM finance.ticket_open_items i JOIN jsonb_array_elements(draft->'allocations') a ON i.id=(a->>'itemId')::uuid
        WHERE (i.tenant_id,i.company_id,i.party_id,i.kind)=(t,c,w.supplier_id,'payable')) ELSE '{}'::jsonb END,
      'terms',travel.ticket_party_view(party,today),'executorChoices',choices,
      'canCheck',((w.status='draft' AND actor=w.prepared_by AND accounting.workflow_actor_has(t,c,actor,subject,draft_permission))
        OR (w.status='submitted' AND actor<>w.prepared_by AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.approve'))) AND (can_cost OR w.kind='receipt'),
      'canApprove',choices<>'[]'::jsonb AND w.review_digest IS NOT NULL,
      'canPost',w.status='approved' AND w.expires_at>clock_timestamp() AND (w.executor_id=actor) AND travel.ticket_nominated(t,c,actor,subject,w.accounting_date),
      'saleItem',CASE WHEN w.kind='sale' AND w.status='posted' THEN
        jsonb_build_object('id',w.id,'remaining',travel.ticket_remaining(t,c,w.id,w.amount,'infinity'::date)::text) END,
      'history',(SELECT coalesce(jsonb_agg(jsonb_build_object('action',e.action,'actorId',e.actor_id,'occurredAt',e.occurred_at) ORDER BY e.id),'[]'::jsonb)
        FROM (SELECT * FROM audit.ticketing_events WHERE (tenant_id,company_id,document_id)=(t,c,w.id) ORDER BY id DESC LIMIT 100) e));
  ELSIF view_name NOT IN ('dashboard','receivables','payables','statement') THEN
    RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002';
  END IF;

  IF current_setting('transaction_isolation')<>'repeatable read' THEN RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
  as_of:=(input->>'asOf')::date; first_day:=(input->>'from')::date; last_day:=(input->>'to')::date;
  IF as_of IS NULL OR first_day IS NULL OR last_day IS NULL OR first_day>last_day OR last_day>as_of THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;
  disclose_cash:= coalesce((input->>'includeCash')::boolean,false)
    AND accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
    AND (can_cost OR NOT EXISTS (SELECT 1 FROM accounting.journal_entries j WHERE
      (j.tenant_id,j.company_id)=(t,c) AND j.accounting_date<=as_of AND j.source_module='travel_ticketing'
      AND j.source_document_type IN ('ticket_sale','supplier_payment','supplier_correction')));
  token:=encode(sha256(convert_to(jsonb_build_array(company.base_currency,accounting.cash_book_catalog_version(t,c),
    (SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id)::text,'[]')) FROM travel.trade_debt_catalog(t,c,as_of) a),
    (SELECT version FROM accounting.company_ledger_versions v WHERE (v.tenant_id,v.company_id)=(t,c)),
    (SELECT version FROM finance.ticketing_report_versions v WHERE (v.tenant_id,v.company_id)=(t,c)),
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM config.ticketing_cash_accounts a WHERE (a.tenant_id,a.company_id)=(t,c)),
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id)=(t,c))
  )::text,'UTF8')),'hex');
  IF input->'after' IS NOT NULL THEN
    IF input->'after'->>'version' IS DISTINCT FROM token THEN
      RAISE EXCEPTION 'TICKET_REPORT_STALE' USING ERRCODE='23514';
    END IF;
    anchor:=input->'after'->'key';
  END IF;
  metadata:=jsonb_build_object('companyId',c,'scope','company','currency',company.base_currency,
    'asOf',to_char(as_of,'YYYY-MM-DD'),'from',to_char(first_day,'YYYY-MM-DD'),'to',to_char(last_day,'YYYY-MM-DD'),'version',token,
    'inclusion','Posted base-currency ticket open items and allocations as of date; committed GL for company cash and bank posting accounts; activity by accounting date.');
  dashboard:=travel.ticket_dashboard(t,c,as_of,first_day,last_day,disclose_cash);
  IF view_name='dashboard' THEN RETURN metadata||dashboard; END IF;
  IF view_name='statement' THEN page:=travel.ticket_statement(t,c,requested,as_of,first_day,last_day,anchor);
  ELSE page:=travel.ticket_rank_page(t,c,as_of,CASE WHEN view_name='receivables' THEN 'receivable' ELSE 'payable' END,anchor); END IF;
  IF page IS NULL THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT CASE WHEN view_name='payables' OR (view_name='statement' AND EXISTS (
    SELECT 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,requested) AND kind='supplier'))
    THEN 'payable' ELSE 'receivable' END INTO draft_permission;
  RETURN metadata||page||jsonb_build_object(
    'companyNumerical',dashboard->'debtCoverage'->draft_permission->'numerical',
    'sideCoverage',dashboard->'debtCoverage'->draft_permission,
    'complete',(dashboard->'debtCoverage'->draft_permission->>'numerical')='matched'
      AND (dashboard->'debtCoverage'->draft_permission->>'configured')::boolean)
    || CASE WHEN view_name='statement' THEN jsonb_build_object('closing',
      ((page->>'opening')::numeric + CASE WHEN draft_permission='payable' THEN -1 ELSE 1 END *
      ((page->>'activityDebit')::numeric-(page->>'activityCredit')::numeric))::text) ELSE '{}'::jsonb END;
END $$;

COMMIT;
