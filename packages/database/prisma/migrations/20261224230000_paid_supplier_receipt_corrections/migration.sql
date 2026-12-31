-- ADR-060. Paid supplier corrections only for locally enrolled receipt companies.
-- No changes to posted documents, original allocations or ledger history.
BEGIN;

-- Separate settlement entries from cost movements within a single approved
-- journal. Reference the actual amounts, dates, accounts and IDs from the GL.
CREATE INDEX receipt_supplier_offsets ON travel.receipt_edits(tenant_id,company_id,journal_id)
 WHERE financial_change ? 'offsetStart';

CREATE VIEW finance.receipt_supplier_offsets WITH (security_invoker=true) AS
 SELECT l.id,l.tenant_id,l.company_id,e.document_id,j.accounting_date,i.id AS item_id,
    l.base_debit-l.base_credit AS amount,e.financial_change->>'offsetKind' AS kind
 FROM travel.receipt_edits e
 JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(e.tenant_id,e.company_id,e.journal_id)
 JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(j.tenant_id,j.company_id,j.id)
 JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.kind,i.control_account_id)=(l.tenant_id,l.company_id,'payable',l.account_id)
   AND l.subledger_type='ticket_supplier' AND l.subledger_id=i.id::text
 WHERE e.financial_change ? 'offsetStart' AND l.line_number >= (e.financial_change->>'offsetStart')::int;
REVOKE ALL ON finance.receipt_supplier_offsets FROM PUBLIC,erp_app_runtime;

DO $patch$
DECLARE q text;
BEGIN
 q:=rtrim(pg_get_viewdef('travel.receipt_item_activity'::regclass,true),E'; \n');
 IF strpos(q,'createdItems')=0 THEN RAISE EXCEPTION 'Unexpected cost projection'; END IF;
 EXECUTE 'CREATE OR REPLACE VIEW travel.receipt_item_activity WITH (security_invoker=true) AS '||q||
   ' AND (NOT coalesce(e.financial_change ? ''offsetStart'',false) OR l.line_number < (e.financial_change->>''offsetStart'')::int)';
END $patch$;

CREATE OR REPLACE FUNCTION travel.ticket_remaining(t uuid, c uuid, item uuid, original numeric, as_of date)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT original - coalesce((SELECT sum(amount) FROM finance.receipt_supplier_offsets
     WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) -
    coalesce((SELECT sum(CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)
      FROM finance.ticket_open_items i JOIN travel.receipt_item_activity e ON (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)
      WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND i.id=e.item_id AND e.day>as_of),0) - coalesce((SELECT sum(amount) FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) - coalesce((SELECT sum(amount) FROM finance.dated_ticket_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)
    + coalesce((SELECT sum(x.amount) FROM finance.ticket_supplier_allocations a JOIN finance.ticket_supplier_corrections x
         ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item) AND x.accounting_date<=as_of),0)
    - coalesce((SELECT sum(amount) FROM finance.ticket_supplier_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)
$function$;

CREATE OR REPLACE FUNCTION travel.ticket_open_balances(t uuid, c uuid, as_of date)
 RETURNS TABLE(id uuid, document_id uuid, party_id uuid, kind text, accounting_date date, due_date date, remaining numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  WITH allocated AS (
    SELECT item_id,sum(amount) AS amount FROM (
      SELECT i.id AS item_id,CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END AS amount
      FROM travel.receipt_item_activity e JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.document_id)=(t,c,e.document_id)
      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.day>as_of AND i.id=e.item_id
      UNION ALL SELECT item_id,amount FROM finance.receipt_supplier_offsets WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT item_id,amount FROM finance.dated_ticket_allocations WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT item_id,amount FROM travel.refund_offsets WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT item_id,amount FROM finance.ticket_supplier_allocations WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT a.item_id,-x.amount FROM finance.ticket_supplier_allocations a JOIN finance.ticket_supplier_corrections x
        ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) WHERE (a.tenant_id,a.company_id)=(t,c) AND x.accounting_date<=as_of
    ) allocations GROUP BY item_id
  )
  SELECT i.id,i.document_id,i.party_id,i.kind,i.accounting_date,i.due_date,i.amount-coalesce(a.amount,0)
  FROM finance.current_ticket_open_items i LEFT JOIN allocated a ON a.item_id=i.id
  WHERE (i.tenant_id,i.company_id)=(t,c) AND i.accounting_date<=as_of
$function$;

CREATE OR REPLACE FUNCTION travel.ticket_supplier_capacity(t uuid, c uuid, item uuid, face numeric, from_day date)
 RETURNS TABLE(payable numeric, correctable numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
 WITH events AS (
   SELECT a.accounting_date AS day,a.amount FROM finance.ticket_supplier_allocations a
   WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item)
   UNION ALL SELECT x.accounting_date,-x.amount FROM finance.ticket_supplier_allocations a
   JOIN finance.ticket_supplier_corrections x ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id)
   WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item)
   UNION ALL SELECT accounting_date,amount FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item)
   UNION ALL SELECT accounting_date,amount FROM finance.receipt_supplier_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item)
   UNION ALL SELECT from_day,0::numeric
 ), closing AS (
   SELECT day,sum(sum(amount)) OVER (ORDER BY day) AS settled FROM events GROUP BY day
 )
 SELECT face-max(settled+coalesce((
     SELECT sum(e.cost) FROM travel.receipt_item_activity e JOIN finance.ticket_open_items i
       ON (i.tenant_id,i.company_id,i.document_id)=(t,c,e.document_id)
     WHERE (e.tenant_id,e.company_id,i.id)=(t,c,item) AND i.id=e.item_id AND e.day>closing.day),0)),min(settled) FROM closing WHERE day>=from_day
$function$;

CREATE OR REPLACE FUNCTION travel.ticket_statement(t uuid, c uuid, party uuid, as_of date, first_day date, last_day date, anchor jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  WITH party_items AS MATERIALIZED (
    SELECT i.* FROM finance.current_ticket_open_items i
      WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,party) AND i.accounting_date<=as_of
  ),
  activity AS (
    SELECT i.id,i.document_id,i.accounting_date AS day,i.due_date,i.kind,
      CASE WHEN i.kind='receivable' THEN i.amount-coalesce(ex.sell,0) ELSE 0 END AS debit,
      CASE WHEN i.kind='payable' THEN i.amount-coalesce(ex.cost,0) ELSE 0 END AS credit,
      travel.ticket_remaining(t,c,i.id,i.amount,as_of) AS remaining
    FROM party_items i
    LEFT JOIN LATERAL (SELECT sum(e.sell) sell,sum(e.cost) cost FROM travel.receipt_item_activity e
      WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id) AND i.id=e.item_id) ex ON true
    UNION ALL
    SELECT e.id,i.document_id,e.day,i.due_date,e.kind,
       greatest(CASE WHEN i.kind='receivable' THEN e.sell ELSE -e.cost END,0),greatest(CASE WHEN i.kind='payable' THEN e.cost ELSE -e.sell END,0),
       travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN travel.receipt_item_activity e ON (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)
    WHERE e.day<=as_of AND (CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)<>0 AND i.id=e.item_id
    UNION ALL
    SELECT a.id,a.document_id,a.accounting_date,i.due_date,'collection',greatest(-a.amount,0),greatest(a.amount,0),
      travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN finance.dated_ticket_allocations a ON (a.tenant_id,a.company_id,a.item_id)=(t,c,i.id)
    WHERE a.accounting_date<=as_of
    UNION ALL
    SELECT f.id,f.document_id,f.accounting_date,i.due_date,f.kind,greatest(f.amount,0),greatest(-f.amount,0),
     travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN finance.receipt_supplier_offsets f ON (f.tenant_id,f.company_id,f.item_id)=(t,c,i.id)
    WHERE f.accounting_date<=as_of
    UNION ALL
    SELECT a.id,a.document_id,a.accounting_date,i.due_date,'supplier_payment',a.amount,0,travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN finance.ticket_supplier_allocations a ON (a.tenant_id,a.company_id,a.item_id)=(t,c,i.id)
    WHERE a.accounting_date<=as_of
    UNION ALL
    SELECT r.id,r.document_id,r.accounting_date,i.due_date,'refund',CASE WHEN i.kind='payable' THEN r.amount ELSE 0 END,CASE WHEN i.kind='receivable' THEN r.amount ELSE 0 END,
       travel.ticket_remaining(t,c,i.id,i.amount,as_of) FROM party_items i JOIN travel.refund_offsets r ON (r.tenant_id,r.company_id,r.item_id)=(t,c,i.id) WHERE r.amount>0 AND r.accounting_date<=as_of
    UNION ALL
    SELECT x.id,x.document_id,x.accounting_date,i.due_date,'supplier_correction',0,x.amount,travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN finance.ticket_supplier_allocations a ON (a.tenant_id,a.company_id,a.item_id)=(t,c,i.id)
    JOIN finance.ticket_supplier_corrections x ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) WHERE x.accounting_date<=as_of
  ),
  running AS (
    SELECT *,sum(debit-credit) OVER (
      ORDER BY day,id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
    FROM activity
  ),
  page AS (
    SELECT e.*,w.document_number FROM running e
    JOIN travel.current_tickets() w ON (w.tenant_id,w.company_id,w.id)=(t,c,e.document_id)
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
      'supplierCredit',CASE WHEN p.kind='supplier' THEN travel.ticket_party_view(p,as_of)->>'applicableCredits' ELSE '0' END,
      'balance',travel.ticket_party_view(p,as_of)->>'outstanding','overdue',travel.ticket_party_view(p,as_of)->>'overdue'),
    'opening',CASE WHEN p.kind='supplier' THEN (-totals.opening)::text ELSE totals.opening::text END,
    'activityDebit',totals.debit::text,'activityCredit',totals.credit::text,
    'next',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT jsonb_build_array(to_char(day,'YYYY-MM-DD'),id) FROM page ORDER BY day,id OFFSET 49 LIMIT 1) END)
  FROM travel.ticket_parties p CROSS JOIN totals WHERE (p.tenant_id,p.company_id,p.id)=(t,c,party)
$function$;

-- Positive balances are bills. Preserve each supplier debit separately so
-- unrelated open invoices cannot silently consume an advance.
CREATE OR REPLACE FUNCTION travel.ticket_party_view(p travel.ticket_parties, as_of date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_build_object('id',p.id,'kind',p.kind,'name',p.name,'code',p.code,'active',p.active,
    'termsDays',p.terms_days,'creditLimit',p.credit_limit::text,'phone',p.phone,
    'outstanding',coalesce(sum(i.balance),0)::text,'overdue',coalesce(sum(i.balance) FILTER (WHERE i.due_date<as_of AND (p.kind<>'supplier' OR i.balance>0)),0)::text,
    'availableCredit',CASE WHEN p.credit_limit IS NULL THEN NULL ELSE (p.credit_limit-coalesce(sum(i.balance),0))::text END,
    'applicableCredits',CASE WHEN p.kind='supplier' THEN coalesce(sum(-i.balance) FILTER (WHERE i.balance<0),0)::text ELSE '0.0000' END)
  FROM (SELECT o.due_date,travel.ticket_remaining(p.tenant_id,p.company_id,o.id,o.amount,as_of) balance
    FROM finance.current_ticket_open_items o WHERE (o.tenant_id,o.company_id,o.party_id)=(p.tenant_id,p.company_id,p.id)
      AND o.accounting_date<=as_of) i
$function$;

-- A matched bank payment may stay in its original allocation. It may not
-- be relabelled while the account has reviewed statement evidence.
CREATE FUNCTION travel.supplier_item_state(t uuid,c uuid,item uuid,day date)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH payments AS (
   SELECT v.id,v.document_number,v.journal_id,v.accounting_date,r.draft,a.amount,a.id AS allocation
    FROM finance.ticket_supplier_allocations a
    JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(t,c,a.document_id)
    JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,v.id,v.revision)
    WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item)
 ), offsets AS (
   SELECT f.id,f.amount,f.accounting_date FROM finance.receipt_supplier_offsets f
   WHERE (f.tenant_id,f.company_id,f.item_id)=(t,c,item)
 )
 SELECT jsonb_build_object('itemId',i.id,'supplierId',i.party_id,'supplier',p.name,
   'face',i.amount::text,'paid',(i.amount-bal.n)::text,'credit',greatest(-bal.n,0)::text,
   'vouchers',coalesce((SELECT string_agg(document_number,', ' ORDER BY id) FROM payments),'Linked allocation'),
   'stamp',accounting.journal_effect_digest(jsonb_build_array(
     (SELECT jsonb_agg(jsonb_build_array(allocation,amount) ORDER BY allocation) FROM payments),
     (SELECT jsonb_agg(x.id ORDER BY x.id) FROM finance.ticket_supplier_corrections x JOIN payments y ON y.allocation=x.allocation_id
       WHERE (x.tenant_id,x.company_id)=(t,c)),(SELECT jsonb_agg(id ORDER BY id) FROM offsets))),
   'matched',EXISTS(SELECT FROM payments v CROSS JOIN LATERAL jsonb_array_elements(v.draft->'payments') rowp
      JOIN finance.bank_review_revisions b ON (b.tenant_id,b.company_id,b.account_id)=(t,c,(rowp->>'accountId')::uuid)
       AND (rowp->>'valueDate')::date BETWEEN b.start_date AND b.end_date
      WHERE b.matches<>'[]'::jsonb),
   'pending',EXISTS(SELECT FROM travel.ticket_documents v JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,v.id,v.revision)
      WHERE (v.tenant_id,v.company_id,v.supplier_id)=(t,c,i.party_id) AND v.status NOT IN ('posted','cancelled')
       AND ((v.kind='supplier_payment' AND r.draft->'allocations' @> jsonb_build_array(jsonb_build_object('itemId',item)))
         OR (v.kind='supplier_correction' AND v.original_payment_id IN (SELECT id FROM payments))))
     OR EXISTS(SELECT FROM payments v WHERE v.accounting_date>day)
     OR EXISTS(SELECT FROM finance.ticket_supplier_corrections sc JOIN payments y ON sc.allocation_id=y.allocation
       WHERE (sc.tenant_id,sc.company_id)=(t,c) AND sc.accounting_date>day)
     OR EXISTS(SELECT FROM offsets WHERE accounting_date>day))
 FROM finance.current_ticket_open_items i
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,i.party_id)
 CROSS JOIN LATERAL (SELECT travel.ticket_remaining(t,c,item,i.amount,day) AS n) bal
 WHERE (i.tenant_id,i.company_id,i.id,i.kind)=(t,c,item,'payable')
$$;

CREATE FUNCTION travel.may_correct_supplier(t uuid,c uuid,subject text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.pay')
    AND accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.correct')) IS TRUE
$$;

CREATE FUNCTION travel.review_paid_move(w travel.ticket_documents,subject text,day date,prev jsonb,edits jsonb,plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=w.tenant_id; c uuid:=w.company_id; item record; decision jsonb; evidence text; mode text;
 moves jsonb:='[]'; states jsonb:='[]'; fields jsonb:=plan->'fields'; n int:=0; paid numeric; moved numeric;
 sent numeric; before_due numeric; after_due numeric; target record; st jsonb; picked int;
BEGIN
 FOR item IN
   SELECT i.id,i.party_id,i.booking_index,
     (x->>'amount')::numeric delta
   FROM jsonb_array_elements(plan->'legs') x JOIN finance.ticket_open_items i
    ON (i.tenant_id,i.company_id,i.id)=(t,c,(x->>'id')::uuid)
   WHERE (x->>'amount')::numeric<0 ORDER BY i.booking_index
 LOOP
  st:=travel.supplier_item_state(t,c,item.id,day);
  paid:=(st->>'paid')::numeric;
  IF paid<=0 THEN CONTINUE; END IF;
  IF NOT travel.may_correct_supplier(t,c,subject) THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  SELECT count(*), (jsonb_agg(q->'settlement')->0) INTO picked,decision
    FROM jsonb_array_elements(edits) q WHERE q->>'kind'='source' AND q ? 'settlement'
    AND travel.booking_payable(t,c,w.id,(q->>'line')::int)=item.id;
  mode:=decision->>'recipient'; evidence:=btrim(decision->>'evidence');
  IF picked<>1 OR mode IS NULL OR mode NOT IN ('original','corrected','split') OR
     coalesce(length(evidence),0) NOT BETWEEN 1 AND 120 OR jsonb_typeof(decision->'redirects') IS DISTINCT FROM 'array'
     OR decision-ARRAY['recipient','evidence','redirects']<>'{}' OR (st->>'pending')::boolean
     OR (mode<>'original' AND (st->>'matched')::boolean)
     OR (mode<>'split' AND decision->'redirects'<>'[]')
     OR EXISTS(SELECT FROM jsonb_array_elements(decision->'redirects') a WHERE
      a-ARRAY['line','amount']<>'{}' OR a->>'line' IS NULL OR a->>'amount' IS NULL
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(edits) q WHERE q->>'kind'='source' AND
       (q->>'line')::int=(a->>'line')::int AND travel.booking_payable(t,c,w.id,(q->>'line')::int)=item.id))
     OR EXISTS(SELECT FROM jsonb_array_elements(decision->'redirects') a GROUP BY (a->>'line')::int HAVING count(*)>1)
  THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
  n:=n+1; moved:=0;
  states:=states||jsonb_build_array(st);
  before_due:=(st->>'face')::numeric-paid;
  FOR target IN
    WITH groups AS (
     SELECT (plan->'slots'->>travel.booking_no(plan->'draft',(q->>'line')::int))::int slot,
      sum(coalesce(travel.ticket_amount(a->>'amount'),0)) FILTER (WHERE a IS NOT NULL) destination
     FROM jsonb_array_elements(edits) q LEFT JOIN jsonb_array_elements(decision->'redirects') a
      ON (a->>'line')::int=(q->>'line')::int
     WHERE q->>'kind'='source' AND travel.booking_payable(t,c,w.id,(q->>'line')::int)=item.id GROUP BY 1
    )
    SELECT g.slot,g.destination, (l->>'amount')::numeric AS face,p.name,p.id,count(*) OVER() AS targets
    FROM groups g JOIN jsonb_array_elements(plan->'legs') l ON (l->>'slot')::int=g.slot AND l->>'id' IS NULL
    JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,(l->>'supplier')::uuid)
    ORDER BY g.slot
  LOOP
   IF mode='corrected' AND target.targets<>1 THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   sent:=CASE mode WHEN 'corrected' THEN least(paid,target.face) ELSE coalesce(target.destination,0) END;
   IF sent<0 OR sent>target.face OR sent+moved>paid THEN RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514'; END IF;
   moved:=moved+sent;
   IF sent>0 THEN
    moves:=moves||jsonb_build_array(jsonb_build_object('from',item.id,'slot',target.slot,'amount',sent));
   END IF;
   fields:=fields||jsonb_build_array(jsonb_build_object('label',target.name||' · corrected payable',
      'before',w.currency||' 0.00','after',concat('Cost ',round(target.face,2),' · paid ',round(sent,2),' · due ',round(target.face-sent,2))));
  END LOOP;
  IF (mode<>'original' AND moved<=0) OR (mode='original' AND moved<>0) THEN
   RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
  after_due:=before_due+item.delta+moved;
  fields:=fields||jsonb_build_array(jsonb_build_object('label',(st->>'supplier')||' · original payable',
    'before',concat('Paid ',round(paid,2),' · due ',round(greatest(0,before_due),2),' · credit ',round(greatest(0,-before_due),2)),
    'after',concat('Paid ',round(paid-moved,2),' · due ',round(greatest(0,after_due),2),' · credit ',round(greatest(0,-after_due),2))),
    jsonb_build_object('label','Payment evidence · '||mode,'before',st->>'vouchers','after',evidence));
 END LOOP;
 IF n<>(SELECT count(*) FROM jsonb_array_elements(edits) x WHERE x ? 'settlement') THEN
   RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
  -- Include net balances for the same supplier and authorised branch
  -- without mixing the moved cost with its settlement amount.
  IF n>0 THEN
    FOR item IN
      WITH changes AS (
        SELECT (l->>'supplier')::uuid supplier, (l->>'amount')::numeric delta FROM jsonb_array_elements(plan->'legs') l
        UNION ALL SELECT i.party_id, (mv->>'amount')::numeric FROM jsonb_array_elements(moves) mv
          JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,(mv->>'from')::uuid)
        UNION ALL SELECT (l->>'supplier')::uuid,-(mv->>'amount')::numeric FROM jsonb_array_elements(moves) mv
          JOIN jsonb_array_elements(plan->'legs') l ON l->>'slot'=mv->>'slot'
      ), totals AS (SELECT supplier,sum(delta) delta FROM changes GROUP BY supplier)
      SELECT p.id,p.name,g.delta,coalesce(sum(travel.ticket_remaining(t,c,i.id,i.amount,day)),0) AS balance
      FROM totals g JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,g.supplier)
      LEFT JOIN finance.current_ticket_open_items i ON (i.tenant_id,i.company_id,i.party_id,i.kind)=(t,c,p.id,'payable')
       AND i.accounting_date<=day AND EXISTS(SELECT FROM travel.ticket_documents d JOIN accounting.journal_entries j
         ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
         WHERE (d.tenant_id,d.company_id,d.id)=(t,c,i.document_id) AND j.branch_id=(prev->>'branchId')::uuid
         AND travel.ticket_obligation_allowed(d,platform.current_actor_id(),subject,'travel.ticketing.pay_company_items'))
      GROUP BY p.id,p.name,g.delta ORDER BY p.id
    LOOP
      fields:=fields||jsonb_build_array(jsonb_build_object('label',item.name||' · visible branch balance',
        'before',concat(CASE WHEN item.balance<0 THEN 'Credit ' ELSE 'Due ' END,round(abs(item.balance),2)),
        'after',concat(CASE WHEN item.balance+item.delta<0 THEN 'Credit ' ELSE 'Due ' END,round(abs(item.balance+item.delta),2))));
    END LOOP;
  END IF;
 RETURN plan||jsonb_build_object('fields',fields,'states',states,'moves',moves);
END $$;

-- Preserve the original quote/slot checks. Lift only the unconditional paid
-- block and require an independently validated payment decision below.
CREATE OR REPLACE FUNCTION travel.receipt_source_plan(w travel.ticket_documents, subject text, day date, policy uuid, prev jsonb, nxt jsonb, edits jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
 t uuid:=w.tenant_id; c uuid:=w.company_id; i int; pos int; original_idx int; new_idx int;
 old_slots jsonb:=travel.source_slots(t,c,w.id); slots jsonb:='[]'; extras jsonb:='[]';
 keys text[]:=ARRAY['sourceId','purchaseSource','routeId','route','pnr','sector','travelDate'];
 old_part jsonb; part jsonb; line jsonb; lines jsonb:='[]'; item record; head jsonb;
 next_slot int; slot int; old_slot int; parties jsonb; supplier uuid; target uuid; src uuid;
 label text; party text; prior_party text; lookup jsonb:='{}'; grouping text; affected jsonb:='{}';
 fields jsonb:='[]'; legs jsonb:='[]'; risk numeric:=0; mapping jsonb; rule jsonb;
BEGIN
 IF EXISTS(SELECT FROM jsonb_array_elements(edits) x WHERE x->>'kind'='source' AND
   ((x-ARRAY['kind','sourceId','line','settlement'])<>'{}' OR x->>'sourceId' IS NULL OR x->>'line' IS NULL
    OR (x->>'line')::int NOT BETWEEN 0 AND jsonb_array_length(prev->'lines')-1)) THEN
  RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514';
 END IF;
 SELECT jsonb_object_agg((x->>'line')::int::text,x->>'sourceId') INTO mapping
 FROM jsonb_array_elements(edits) x WHERE x->>'kind'='source';
 SELECT policy_payload#>'{ticketDirectSaleV1,sources}' INTO STRICT parties
 FROM config.accounting_policy_versions WHERE (tenant_id,company_id,id,status)=(t,c,policy,'approved');
 PERFORM 1 FROM finance.ticket_open_items WHERE (tenant_id,company_id,document_id,kind)=(t,c,w.id,'payable')
    ORDER BY booking_index FOR UPDATE;
 SELECT max(booking_index) INTO next_slot FROM finance.ticket_open_items
 WHERE (tenant_id,company_id,document_id,kind)=(t,c,w.id,'payable');

 FOR i IN 0..jsonb_array_length(nxt->'lines')-1 LOOP
  line:=nxt->'lines'->i;
  original_idx:=travel.booking_no(prev,i);
  old_slot:=coalesce((old_slots->>original_idx)::int,original_idx);
  old_part:=travel.booking(prev,original_idx);
  src:=(old_part->>'sourceId')::uuid;
  target:=coalesce((mapping->>(i::text))::uuid,src);
  IF src IS NULL OR (mapping ? i::text AND target=src) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514';
  END IF;
  grouping:=original_idx||'/'||target;
  new_idx:=(lookup->>grouping)::int;
  IF new_idx IS NULL THEN
   new_idx:=jsonb_array_length(slots);
   lookup:=lookup||jsonb_build_object(grouping,new_idx);
   supplier:=(parties->target::text->>'supplierId')::uuid;
   SELECT jsonb_object_agg(key,value) INTO part FROM jsonb_each(old_part) WHERE key=ANY(keys);
   IF supplier IS NULL OR NOT EXISTS(SELECT FROM finance.ticket_open_items oi
    WHERE (oi.tenant_id,oi.company_id,oi.document_id,oi.kind,oi.booking_index,oi.party_id)=
     (t,c,w.id,'payable',old_slot,(parties->src::text->>'supplierId')::uuid)) THEN
    RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514';
   END IF;
   IF src=target THEN slot:=old_slot;
   ELSE
    SELECT s.name,p.name INTO label,party FROM travel.ticket_master_entries s JOIN travel.ticket_parties p
     ON (p.tenant_id,p.company_id,p.id,p.kind,p.active)=(t,c,supplier,'supplier',true)
     WHERE (s.tenant_id,s.company_id,s.id,s.kind,s.active)=(t,c,target,'source',true) FOR SHARE OF s,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
    next_slot:=next_slot+1; slot:=next_slot;
    part:=part||jsonb_build_object('sourceId',target,'purchaseSource',label);
    affected:=affected||jsonb_build_object(old_slot::text,true);
   END IF;
   slots:=slots||jsonb_build_array(slot);
   IF new_idx=0 THEN head:=part||jsonb_build_object('supplierId',supplier);
   ELSE extras:=extras||jsonb_build_array(part); END IF;
  END IF;
  IF target<>src THEN
   SELECT p.name INTO STRICT prior_party FROM travel.ticket_parties p
    WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(parties->src::text->>'supplierId')::uuid);
   part:=CASE WHEN new_idx=0 THEN head ELSE extras->(new_idx-1) END;
   SELECT p.name INTO STRICT party FROM travel.ticket_parties p
    WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(parties->target::text->>'supplierId')::uuid);
   fields:=fields||jsonb_build_array(jsonb_build_object('label','Ticket '||(i+1)||' · '||(line->>'ticketNumber')||' · Source',
     'before',concat_ws(' · ',old_part->>'purchaseSource',prior_party,w.currency||' '||round((prev->'lines'->i->>'cost')::numeric,2)),
     'after',concat_ws(' · ',part->>'purchaseSource',party,w.currency||' '||round((line->>'cost')::numeric,2))));
   risk:=risk+greatest((prev->'lines'->i->>'cost')::numeric,(line->>'cost')::numeric);
  END IF;
  lines:=lines||jsonb_build_array(CASE WHEN new_idx=0 THEN line-'bookingIndex'
    ELSE line||jsonb_build_object('bookingIndex',new_idx) END);
 END LOOP;
 nxt:=(nxt-keys-'extraBookings')||head||jsonb_build_object('lines',lines);
 IF extras<>'[]' THEN nxt:=nxt||jsonb_build_object('extraBookings',extras); END IF;
 rule:=accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,
    nxt||jsonb_build_object('accountingDate',day,'businessDate',day));
 IF rule->>'policyId' IS DISTINCT FROM policy::text THEN
   RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514';
 END IF;

 -- Compute one signed liability change per immutable slot. Refuse to
 -- re-attribute a paid obligation or one awaiting a supplier payment.
 FOR item IN
  WITH balances AS (
    SELECT (slots->>coalesce((l->>'bookingIndex')::int,0))::int AS n, sum((l->>'cost')::numeric) AS amount
    FROM jsonb_array_elements(lines) l GROUP BY 1
  ), old AS (
    SELECT a.id,a.booking_index AS n,a.party_id,a.purpose,a.control_account_id,b.amount
    FROM finance.ticket_open_items a JOIN finance.current_ticket_open_items b
      ON (a.tenant_id,a.company_id,a.id)=(b.tenant_id,b.company_id,b.id)
    WHERE (a.tenant_id,a.company_id,a.document_id,a.kind)=(t,c,w.id,'payable')
  )
  SELECT coalesce(old.n,balances.n) AS n,old.id,old.party_id,old.purpose,old.control_account_id,
   coalesce(balances.amount,0)-coalesce(old.amount,0) AS delta
  FROM old FULL JOIN balances USING(n) ORDER BY 1
 LOOP
  IF item.delta=0 AND NOT affected ? item.n::text THEN CONTINUE; END IF;
  IF item.id IS NOT NULL THEN
    IF item.purpose<>'trade_payables' OR NOT EXISTS(SELECT FROM finance.ticket_open_items a
      WHERE (a.tenant_id,a.company_id,a.id,a.control_account_id)=(t,c,w.payable_item_id,item.control_account_id))
     OR (travel.supplier_item_state(t,c,item.id,day)->>'pending')::boolean
     OR EXISTS(SELECT FROM travel.ticket_documents v JOIN travel.ticket_revisions r
       ON (v.tenant_id,v.company_id,v.id,v.revision)=(r.tenant_id,r.company_id,r.document_id,r.revision)
       WHERE (v.tenant_id,v.company_id,v.kind,v.supplier_id)=(t,c,'supplier_payment',item.party_id)
        AND v.status NOT IN ('posted','cancelled') AND r.draft->'allocations' @> jsonb_build_array(jsonb_build_object('itemId',item.id)))
    THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
    supplier:=item.party_id;
  ELSE
    SELECT ord::int-1 INTO STRICT pos FROM jsonb_array_elements_text(slots) WITH ORDINALITY s(n,ord) WHERE n::int=item.n;
    supplier:=(parties->(travel.booking(nxt,pos)->>'sourceId')->>'supplierId')::uuid;
    IF item.delta<=0 THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
  END IF;
  IF item.delta<>0 THEN
   legs:=legs||jsonb_build_array(jsonb_build_object('slot',item.n,'id',item.id,'supplier',supplier,'amount',item.delta));
  END IF;
 END LOOP;
 RETURN travel.review_paid_move(w,subject,day,prev,edits,jsonb_build_object('draft',nxt,'slots',slots,'legs',legs,'fields',fields,'risk',risk));
END $function$;

-- Resolve only a documented debit arising from a supplier transfer. No
-- generic journal editor, cross-supplier netting or outbound money movement.
CREATE FUNCTION travel.review_supplier_credit(w travel.ticket_documents,subject text,day date,change jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=w.tenant_id; c uuid:=w.company_id; dest jsonb:=change->'destination'; amt numeric:=travel.ticket_amount(change->>'amount');
 evidence text:=btrim(change->>'evidence'); item uuid:=(change->>'itemId')::uuid; other uuid:=(dest->>'targetId')::uuid;
 account uuid:=(dest->>'accountId')::uuid; prior jsonb; next_item jsonb; available numeric; details text; label text;
 target travel.ticket_documents%ROWTYPE; v record; booked numeric; original_branch uuid;
BEGIN
 IF NOT travel.may_correct_supplier(t,c,subject) THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF amt IS NULL OR amt<=0 OR coalesce(length(evidence),0) NOT BETWEEN 1 AND 120
   OR change-ARRAY['kind','destination','evidence','amount','itemId']<>'{}'
   OR NOT EXISTS(SELECT FROM finance.ticket_open_items i JOIN travel.receipt_edits e
      ON (e.tenant_id,e.company_id,e.document_id)=(t,c,w.id) AND e.financial_change->'paidItems' ? i.id::text
      WHERE (i.tenant_id,i.company_id,i.document_id,i.id,i.kind)=(t,c,w.id,item,'payable'))
 THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id)=(t,c) AND i.id IN (item,other) ORDER BY i.id FOR UPDATE;
 prior:=travel.supplier_item_state(t,c,item,day); available:=(prior->>'credit')::numeric;
 IF available IS NULL OR available<amt OR (prior->>'pending')::boolean THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
 IF dest->>'mode'='apply' THEN
   SELECT d.* INTO target FROM finance.ticket_open_items i JOIN travel.ticket_documents d ON
     (d.tenant_id,d.company_id,d.id,d.status,d.kind)=(t,c,i.document_id,'posted','sale')
     JOIN finance.ticket_open_items orig ON (orig.tenant_id,orig.company_id,orig.id)=(t,c,item)
     JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
     JOIN accounting.journal_entries j0 ON (j0.tenant_id,j0.company_id,j0.id,j0.branch_id)=(t,c,w.journal_id,j.branch_id)
    WHERE (i.tenant_id,i.company_id,i.id,i.kind,i.party_id,i.purpose,i.control_account_id)=(t,c,other,'payable',orig.party_id,orig.purpose,orig.control_account_id)
     AND i.accounting_date<=day AND d.currency=w.currency;
   IF NOT FOUND OR other=item OR dest-ARRAY['mode','targetId']<>'{}'
    OR travel.ticket_obligation_allowed(target,platform.current_actor_id(),subject,'travel.ticketing.pay_company_items') IS NOT TRUE
   THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   next_item:=travel.supplier_item_state(t,c,other,day);
   SELECT payable INTO booked FROM travel.ticket_supplier_capacity(t,c,other,(next_item->>'face')::numeric,day);
   IF booked IS NULL OR amt>booked OR (next_item->>'pending')::boolean THEN RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514'; END IF;
   label:='Supplier credit applied'; details:=concat(target.document_number,' · due ',round(booked,2),' → ',round(booked-amt,2));
 ELSIF dest->>'mode'='refund' THEN
   IF dest-ARRAY['mode','method','accountId']<>'{}' OR account IS NULL OR coalesce(dest->>'method','') NOT IN ('cash','bank')
     OR accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.collect') IS NOT TRUE
     OR EXISTS(SELECT FROM finance.bank_review_revisions b WHERE (b.tenant_id,b.company_id,b.account_id)=(t,c,account)
       AND day BETWEEN b.start_date AND b.end_date AND b.matches<>'[]'::jsonb)
     OR EXISTS(SELECT FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id)=(t,c)
         AND e.financial_change->>'offsetKind'='supplier_return'
         AND e.financial_change->>'funding'=account::text AND lower(e.financial_change->>'evidence')=lower(evidence))
   THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   IF travel.validate_collection_rows(t,c,w.currency,day,jsonb_build_array(jsonb_build_object('accountId',account,'amount',change->>'amount',
     'method',dest->>'method','valueDate',day,'currency',w.currency,'reference',evidence))) IS DISTINCT FROM amt
   THEN RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514'; END IF;
   SELECT name INTO STRICT details FROM accounting.accounts WHERE (tenant_id,company_id,id)=(t,c,account);
   label:='Supplier refund received';
 ELSE RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('risk',amt,'states',jsonb_build_array(prior,next_item),'moves',jsonb_build_array(
    jsonb_build_object('from',item,'target',other,'account',account,'amount',amt)),
    'fields',jsonb_build_array(jsonb_build_object('label',label||' · '||(prior->>'supplier'),
      'before',concat('Credit ',round(available,2)),'after',concat(details,' · ',round(amt,2),' · remaining credit ',round(available-amt,2),' · ',evidence))));
END $$;

REVOKE ALL ON FUNCTION travel.review_paid_move(travel.ticket_documents,text,date,jsonb,jsonb,jsonb),
 travel.review_supplier_credit(travel.ticket_documents,text,date,jsonb),
 travel.supplier_item_state(uuid,uuid,uuid,date), travel.may_correct_supplier(uuid,uuid,text) FROM PUBLIC,erp_app_runtime;

CREATE UNIQUE INDEX supplier_return_reference ON travel.receipt_edits
 (tenant_id,company_id,(financial_change->>'funding'),lower(financial_change->>'evidence'))
 WHERE financial_change->>'offsetKind'='supplier_return';

-- Extend the existing preview, approval, digest and post path. Never use a
-- client supplied journal, supplier, GL amount, slot or cash balance.
DO $patch$
DECLARE body text:=replace(pg_get_functiondef('travel.receipt_control'::regproc),chr(13),'');
BEGIN
 body:=replace(body,'source_plan jsonb;', $b$settlement_plan jsonb; slots_by_id jsonb:='{}'; dest_id uuid; source_plan jsonb;$b$);
 body:=replace(body,$a$ ELSIF change->>'kind'='source' THEN$a$, $b$ ELSIF change->>'kind'='supplierCredit' THEN
    IF jsonb_array_length(edits)<>1 OR submitted->>'kind'<>'supplierCredit' THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
    settlement_plan:=travel.review_supplier_credit(w,subject,day,change);
    fields:=settlement_plan->'fields';
    flags:=flags||'["Use supplier credit"]';
    gross_cost:=gross_cost+(settlement_plan->>'risk')::numeric;
    meta:=meta||jsonb_build_object('evidence',btrim(change->>'evidence'),'funding',change#>>'{destination,accountId}');
 ELSIF change->>'kind'='source' THEN$b$);
 body:=replace(body,$a$   nxt:=source_plan->'draft';$a$,$b$
   settlement_plan:=source_plan;
   IF source_plan->'states'<>'[]' THEN
    flags:=flags||'["Paid supplier correction"]';
    meta:=meta||jsonb_build_object('paidItems',(SELECT jsonb_agg(s->>'itemId') FROM jsonb_array_elements(source_plan->'states') s));
   END IF;
   nxt:=source_plan->'draft';$b$);
 body:=replace(body,$a$entries,change,snapshot,effect,rev,routing) || coalesce(source_plan->'legs','[]'::jsonb)$a$,
  $b$entries,change,snapshot,effect,rev,routing) || coalesce(source_plan->'legs','[]'::jsonb)
     || coalesce(settlement_plan->'states','[]') || coalesce(settlement_plan->'moves','[]')$b$);
 body:=replace(body,'new_items:=new_items||jsonb_build_array(item_id);',$b$
      slots_by_id:=slots_by_id||jsonb_build_object(entry->>'slot',item_id);
      new_items:=new_items||jsonb_build_array(item_id);$b$);
 body:=replace(body,'  IF jsonb_array_length(entries)>0 THEN',$b$
  IF jsonb_array_length(settlement_plan->'moves')>0 THEN
    meta:=meta||jsonb_build_object('offsetStart',jsonb_array_length(entries)+1,
      'offsetKind',CASE WHEN source_plan IS NOT NULL THEN 'supplier_reallocation'
        WHEN meta->>'funding' IS NOT NULL THEN 'supplier_return' ELSE 'supplier_credit_applied' END);
    FOR entry IN SELECT value FROM jsonb_array_elements(settlement_plan->'moves') LOOP
     dest_id:=coalesce((entry->>'target')::uuid,(slots_by_id->>(entry->>'slot'))::uuid);
     IF (dest_id IS NULL)=(entry->>'account' IS NULL) THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
     entries:=entries||jsonb_build_array(
       travel.ticket_line('credit',w.currency,(entry->>'amount')::numeric,'liability',
        jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',(entry->>'from')::uuid),
       CASE WHEN dest_id IS NOT NULL THEN travel.ticket_line('debit',w.currency,(entry->>'amount')::numeric,'liability',
        jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',dest_id)
       ELSE travel.ticket_line('debit',w.currency,(entry->>'amount')::numeric,'asset',
        jsonb_build_object('kind','account','accountId',entry->>'account')) END);
    END LOOP;
  END IF;
  IF jsonb_array_length(entries)>0 THEN$b$);
 body:=replace(body,' INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,',$b$
 IF req.id IS NOT NULL AND settlement_plan->'states'<>'[]' THEN
   fields:=fields||jsonb_build_array(jsonb_build_object('label','Approved by','before',NULL,
    'after',(SELECT string_agg(a.payload->>'staff',', ' ORDER BY a.created_at,a.id) FROM travel.receipt_control_events a
      WHERE (a.tenant_id,a.company_id,a.request_id,a.action)=(t,c,req.id,'approve'))));
 END IF;
 INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,$b$);
 IF strpos(body,'Approved by')=0 OR strpos(body,'slots_by_id:=')=0 OR strpos(body,'review_supplier_credit')=0 OR strpos(body,'supplier_reallocation')=0
  OR strpos(body,'Paid supplier correction')=0 OR strpos(body,'coalesce(settlement_plan')=0
 THEN RAISE EXCEPTION 'Unexpected receipt control contract'; END IF;
 EXECUTE body;
END $patch$;

CREATE FUNCTION travel.payment_item_protected(t uuid,c uuid,item uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM travel.receipt_edits e JOIN finance.ticket_open_items i
   ON (i.tenant_id,i.company_id,i.document_id)=(e.tenant_id,e.company_id,e.document_id)
   WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND e.financial_change->'paidItems' ? item::text)
$$;
REVOKE ALL ON FUNCTION travel.payment_item_protected(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Retain cost locks on settled lines, including those paid by reallocation.
CREATE OR REPLACE FUNCTION travel.receipt_edit_info(w travel.ticket_documents, subject text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  policy uuid:=travel.receipt_adjustment_policy(w,subject);
  can_collect boolean:=accounting.workflow_actor_has(w.tenant_id,w.company_id,platform.current_actor_id(),subject,'travel.ticketing.collect');
BEGIN
  RETURN jsonb_build_object(
   'supplierSettlements',CASE WHEN travel.may_correct_supplier(w.tenant_id,w.company_id,subject)
    AND travel.receipt_edit_allowed(w,subject) THEN (
     WITH assignment AS MATERIALIZED (
       SELECT travel.booking_payable(w.tenant_id,w.company_id,w.id,n) item,jsonb_agg(n ORDER BY n) lines
       FROM generate_series(0,w.ticket_count-1) n GROUP BY 1
     ), states AS MATERIALIZED (
       SELECT i.id,travel.supplier_item_state(i.tenant_id,i.company_id,i.id,(transaction_timestamp() AT TIME ZONE co.timezone)::date)
         ||jsonb_build_object('lines',coalesce(a.lines,'[]'::jsonb)) AS details
       FROM finance.ticket_open_items i JOIN platform.companies co ON (co.tenant_id,co.id)=(i.tenant_id,i.company_id)
       LEFT JOIN assignment a ON a.item=i.id
       WHERE (i.tenant_id,i.company_id,i.document_id,i.kind)=(w.tenant_id,w.company_id,w.id,'payable')
     )
     SELECT coalesce(jsonb_agg(details-'stamp' ORDER BY id) FILTER(WHERE (details->>'paid')::numeric>0 OR
       (details->>'pending')::boolean),'[]') FROM states) ELSE '[]'::jsonb END,
    'supplierSettled',EXISTS(
   SELECT FROM finance.ticket_supplier_allocations a
   WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.payable_item_id)),
   'settledLines',coalesce((
   SELECT jsonb_agg(n ORDER BY n) FROM generate_series(0,w.ticket_count-1) n
    WHERE EXISTS (SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=
     (w.tenant_id,w.company_id,travel.booking_payable(w.tenant_id,w.company_id,w.id,n))) OR EXISTS(
      SELECT FROM finance.receipt_supplier_offsets f WHERE (f.tenant_id,f.company_id,f.item_id)=
       (w.tenant_id,w.company_id,travel.booking_payable(w.tenant_id,w.company_id,w.id,n)))),'[]'::jsonb),
   'financialCorrections',
   travel.ticket_service_policy(w,subject,(SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date FROM platform.companies co WHERE (co.tenant_id,co.id)=(w.tenant_id,w.company_id))) IS NOT NULL,
   'canEdit',travel.receipt_edit_allowed(w,subject),'canPostChange',
    travel.ticket_service_policy(w,subject,(SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date
       FROM platform.companies co WHERE (co.tenant_id,co.id)=(w.tenant_id,w.company_id))) IS NOT NULL,
    'canAdjustAmounts',policy IS NOT NULL AND NOT EXISTS(SELECT FROM travel.receipt_edits e
        WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id) AND e.ticket_service IS NOT NULL),
    'canAdjustCollection',travel.receipt_payments_allowed(w,subject,policy),
    'collected',(SELECT coalesce(sum(a.amount),0)::text FROM finance.current_ticket_allocations a
      WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)),
    'payments',CASE WHEN can_collect THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'voucherId',v.id,'accountId',x.id,'editable',v.direct_posting AND v.prepared_by=platform.current_actor_id() AND v.amount>0,'method',p->>'method','account',x.name,'reference',p->>'reference',
        'valueDate',p->>'valueDate','amount',p->>'amount') ORDER BY v.id,seq),'[]'::jsonb)
      FROM finance.current_ticket_allocations a
      JOIN travel.current_tickets() v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
      JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(v.tenant_id,v.company_id,v.id,v.revision)
      CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') WITH ORDINALITY pay(p,seq)
      JOIN accounting.accounts x ON (x.tenant_id,x.company_id,x.id)=(v.tenant_id,v.company_id,(p->>'accountId')::uuid)
      WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)
        AND v.status='posted' AND v.amount=a.amount AND travel.ticket_visible(v,subject)) ELSE '[]'::jsonb END,
    'changes',(SELECT coalesce(jsonb_agg(jsonb_build_object('version',e.version,'time',e.created_at,
        'editor',e.editor_name,'reason',e.reason,'journalId',e.journal_id,'service',travel.current_service(e),'fields',
        CASE WHEN can_collect THEN e.fields ELSE (SELECT coalesce(jsonb_agg(f),'[]') FROM jsonb_array_elements(e.fields) f
          WHERE f->>'label'<>'Payment') END) ORDER BY e.version DESC),'[]'::jsonb)
      FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id))
  );
END $function$;

DO $patch$
DECLARE q text; src text; fn regproc;
BEGIN
 -- Once part of a voucher has been reclassified, stop the generic supplier
 -- correction command from also reversing that payment as a cash return.
 q:=pg_get_functiondef('travel.ticket_prepare'::regproc);
 src:=replace(q,'IF row_amount>available OR (draft', 'IF travel.payment_item_protected(t,c,candidate.item_id) OR row_amount>available OR (draft');
 IF src=q THEN RAISE EXCEPTION 'Unexpected payment contract'; END IF;
 EXECUTE src;
 q:=pg_get_functiondef('travel.ticketing_read_before_branch'::regproc);
 src:=replace(q,$a$'available',(a.amount-coalesce$a$, $b$'available',CASE WHEN travel.payment_item_protected(t,c,i.id) THEN '0' ELSE (a.amount-coalesce$b$);
 src:=replace(src,$a$(t,c,a.id)),0))::text) ORDER BY i.id$a$, $b$(t,c,a.id)),0))::text END) ORDER BY i.id$b$);
 src:=replace(src,$a$'suppliers',(SELECT coalesce(jsonb_agg(travel.ticket_party_view(p.item,today) ORDER$a$,$b$'suppliers',(SELECT coalesce(jsonb_agg(travel.ticket_party_view(p.item,today)||
   CASE WHEN can_cost AND travel.may_correct_supplier(t,c,subject) THEN jsonb_build_object('creditReceipts',(
     SELECT coalesce(jsonb_agg(jsonb_build_object('number',cr.document_number,'id',cr.id,'amount',cr.credit::text) ORDER BY cr.id),'[]')
     FROM (SELECT d.document_number,d.id,sum(-a.left_due) credit
       FROM finance.current_ticket_open_items i JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,i.document_id)
       CROSS JOIN LATERAL (SELECT travel.ticket_remaining(t,c,i.id,i.amount,today) left_due) a
       WHERE (i.tenant_id,i.company_id,i.party_id,i.kind)=(t,c,p.id,'payable') AND i.accounting_date<=today AND a.left_due<0
         AND travel.receipt_edit_allowed(d,subject) GROUP BY d.id,d.document_number) cr))
   ELSE '{}'::jsonb END ORDER$b$);
 IF strpos(src,'creditReceipts')=0 OR strpos(src,'payment_item_protected')=0 THEN RAISE EXCEPTION 'Unexpected supplier lookup contract'; END IF;
 EXECUTE src;
 -- Legacy cost editors must never reduce a newly settled payable.
 FOREACH fn IN ARRAY ARRAY['travel.receipt_control'::regproc,'travel.receipt_adjustment_policy'::regproc,'travel.apply_receipt_difference'::regproc] LOOP
  q:=pg_get_functiondef(fn);
  src:=replace(q,'FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)',
   'FROM (SELECT s.tenant_id,s.company_id,s.item_id FROM finance.ticket_supplier_allocations s UNION ALL SELECT s.tenant_id,s.company_id,s.item_id FROM finance.receipt_supplier_offsets s) a WHERE (a.tenant_id,a.company_id,a.item_id)');
  IF src<>q THEN EXECUTE src; END IF;
 END LOOP;
END $patch$;
COMMIT;
