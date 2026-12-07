BEGIN;
SET LOCAL lock_timeout='8s';
ALTER TABLE travel.ticket_refund_revisions
 DROP CONSTRAINT ticket_refund_revisions_status_check,
 ADD CHECK(status IN ('draft','submitted','approved','posted','discarded')),
 ADD COLUMN breakdown jsonb,
 ADD COLUMN authorization_id uuid,
 ADD COLUMN journal_id uuid,
 ADD COLUMN actor_subject text,
 ADD COLUMN command_action text,
 ADD CONSTRAINT refund_authorization_fk FOREIGN KEY(tenant_id,company_id,authorization_id) REFERENCES accounting.posting_authorizations(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 ADD CONSTRAINT refund_journal_fk FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 ADD CHECK((status='posted')=(journal_id IS NOT NULL));
CREATE UNIQUE INDEX refund_posted_once ON travel.ticket_refund_revisions(tenant_id,company_id,refund_id) WHERE status='posted';
CREATE INDEX refund_posted_sale ON travel.ticket_refund_revisions(tenant_id,company_id,sale_id) WHERE status='posted';

-- Posted offsets are separate from collections and supplier remittances.
CREATE VIEW travel.refund_offsets WITH (security_invoker=true) AS
 SELECT r.tenant_id,r.company_id,r.id,r.sale_id AS document_id, i.id AS item_id,
 (r.draft->>'entryDate')::date AS accounting_date,
 CASE WHEN i.kind='receivable' THEN (r.breakdown->>'dueOffset')::numeric ELSE (r.breakdown->>'supplierOffset')::numeric END AS amount
 FROM travel.ticket_refund_revisions r JOIN finance.ticket_open_items i ON
 (i.tenant_id,i.company_id,i.document_id)=(r.tenant_id,r.company_id,r.sale_id)
 WHERE r.status='posted';
REVOKE ALL ON travel.refund_offsets FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.refund_used(t uuid,c uuid,sale uuid)
RETURNS TABLE(line int,gross numeric,supplier numeric) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (p->>'line')::int,sum((p->>'gross')::numeric),sum((p->>'supplierCredit')::numeric)
 FROM travel.ticket_refund_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.draft->'pricing'->'lines') p
 WHERE (r.tenant_id,r.company_id,r.sale_id,r.status)=(t,c,sale,'posted') GROUP BY 1
$$;

CREATE FUNCTION travel.refund_pricing(t uuid,c uuid,d jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
 sale travel.ticket_documents%ROWTYPE; original jsonb; p jsonb:=d->'pricing'; count_lines int;
 gross numeric; supplier numeric; penalty numeric; fee numeric; credit numeric; due numeric; used numeric;
 invalid boolean; supplier_offset numeric:=0; ap_account uuid;
BEGIN
 SELECT * INTO STRICT sale FROM travel.ticket_documents WHERE (tenant_id,company_id,id,kind,status)=(t,c,(d->>'saleId')::uuid,'sale','posted');
 SELECT draft INTO STRICT original FROM travel.ticket_revisions WHERE (tenant_id,company_id,document_id,revision)=(t,c,sale.id,sale.revision);
 SELECT count(*),sum(travel.ticket_amount(x->>'gross',true)),sum(travel.ticket_amount(x->>'supplierCredit',true)),
 bool_or(o.ticket IS NULL OR (x->>'gross')::numeric > (o.ticket->>'sell')::numeric-coalesce(u.gross,0)
 OR (x->>'supplierCredit')::numeric > (o.ticket->>'cost')::numeric-coalesce(u.supplier,0))
 INTO count_lines,gross,supplier,invalid FROM jsonb_array_elements(p->'lines') AS x
 LEFT JOIN jsonb_array_elements(original->'lines') WITH ORDINALITY o(ticket,n) ON o.n=(x->>'line')::int
 LEFT JOIN travel.refund_used(t,c,sale.id) u ON u.line=o.n;
 IF invalid IS DISTINCT FROM false OR count_lines NOT BETWEEN 1 AND 60 OR
 (SELECT jsonb_agg((x->>'line')::int ORDER BY (x->>'line')::int) FROM jsonb_array_elements(p->'lines') x)
 IS DISTINCT FROM (SELECT jsonb_agg(DISTINCT n::int ORDER BY n::int) FROM jsonb_array_elements_text(d->'tickets') n)
 OR ((p->>'airlinePenalty')::numeric>0 AND coalesce(p->>'penaltyBearer','') NOT IN ('customer','agency')) THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
 penalty:=travel.ticket_amount(p->>'airlinePenalty',true); fee:=travel.ticket_amount(p->>'agencyFee',true);
 credit:=gross-fee-CASE WHEN p->>'penaltyBearer'='customer' THEN penalty ELSE 0 END;
 IF credit<0 THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
 due:=travel.ticket_remaining(t,c,sale.id,sale.amount,'infinity'::date);
 IF due<0 THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
 used:=least(due,credit);
 SELECT control_account_id INTO STRICT ap_account FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,sale.payable_item_id);
 IF ap_account=(d->'supplier'->>'accountId')::uuid THEN supplier_offset:=supplier; END IF;
 RETURN jsonb_build_object('gross',gross::numeric(20,4)::text,'supplierCredit',supplier::numeric(20,4)::text,'netCredit',credit::numeric(20,4)::text,
 'dueBefore',due::numeric(20,4)::text,'dueOffset',used::numeric(20,4)::text,'payout',(credit-used)::numeric(20,4)::text,'dueAfter',(due-used)::numeric(20,4)::text,'supplierOffset',supplier_offset::numeric(20,4)::text);
END $$;

CREATE FUNCTION travel.refund_review(r travel.ticket_refund_revisions)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=r.tenant_id;c uuid:=r.company_id;d jsonb:=r.draft;p jsonb:=d->'pricing';
 day date:=(d->>'entryDate')::date; sale travel.ticket_documents%ROWTYPE; j accounting.journal_entries%ROWTYPE;
 pol config.accounting_policy_versions%ROWTYPE; cfg jsonb; b jsonb; ar finance.ticket_open_items%ROWTYPE; ap finance.ticket_open_items%ROWTYPE;
 entries jsonb:='[]'; command jsonb; calc record; a record; original_revenue uuid; original_cost uuid;
BEGIN
 SELECT * INTO STRICT sale FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,r.sale_id);
 SELECT * INTO STRICT j FROM accounting.journal_entries WHERE (tenant_id,company_id,id)=(t,c,sale.journal_id);
 SELECT * INTO pol FROM config.accounting_policy_versions WHERE (tenant_id,company_id)=(t,c) AND status IN ('approved','superseded')
 AND effective_from<=day AND (effective_to IS NULL OR effective_to>=day) ORDER BY effective_from DESC,policy_version DESC LIMIT 1;
 cfg:=pol.policy_payload->'ticketRefundV1';
 IF cfg->>'recognition' IS DISTINCT FROM 'evidenced_base_currency_settlement' OR cfg->>'taxTreatment' IS DISTINCT FROM 'no_separate_tax_adjustment'
 OR pol.policy_payload->'ticketingV1'->>'recognition' IS DISTINCT FROM 'principal_gross'
 OR nullif(btrim(cfg->>'approvalReference'),'') IS NULL THEN RAISE EXCEPTION 'REFUND_POLICY_REQUIRED' USING ERRCODE='23514'; END IF;
 SELECT original_policy.policy_payload->'ticketingV1'->>'revenueAccountId',original_policy.policy_payload->'ticketingV1'->>'costAccountId' INTO original_revenue,original_cost
 FROM config.accounting_policy_versions original_policy WHERE (original_policy.tenant_id,original_policy.company_id,original_policy.id)=(t,c,j.policy_version_id)
 AND original_policy.policy_payload->'ticketingV1'->>'recognition'='principal_gross';
 IF original_revenue IS NULL OR original_cost IS NULL THEN RAISE EXCEPTION 'REFUND_POLICY_REQUIRED' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,sale.id) FOR UPDATE;
 SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,sale.payable_item_id) FOR UPDATE;
 b:=travel.refund_pricing(t,c,d);
 IF d->>'action' IS DISTINCT FROM 'applied' OR nullif(btrim(d->>'raNumber'),'') IS NULL
 OR day<sale.accounting_date OR day>(SELECT (clock_timestamp() AT TIME ZONE timezone)::date FROM platform.companies WHERE (tenant_id,id)=(t,c))
 OR ((b->>'payout')::numeric>0 AND (nullif(btrim(p->>'payoutReference'),'') IS NULL OR (d->'customer'->>'date')::date<>day))
 OR ((b->>'supplierCredit')::numeric>0 AND (d->'supplier'->>'date')::date<>day)
 THEN RAISE EXCEPTION 'REFUND_EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
 IF (b->>'payout')::numeric<>coalesce((d->'customer'->>'amount')::numeric,0) OR
 (b->>'dueBefore')::numeric<>travel.ticket_remaining(t,c,ar.id,ar.amount,day) OR
 (b->>'supplierOffset')::numeric>least(travel.ticket_remaining(t,c,ap.id,ap.amount,day),travel.ticket_remaining(t,c,ap.id,ap.amount,'infinity'::date))
 THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
 FOR a IN SELECT * FROM (VALUES
 ('debit','income',original_revenue,(b->>'gross')::numeric),
 ('credit','income',(cfg->>'feeAccountId')::uuid,(p->>'agencyFee')::numeric),
 ('credit','income',(cfg->>'penaltyRecoveryAccountId')::uuid,CASE WHEN p->>'penaltyBearer'='customer' THEN (p->>'airlinePenalty')::numeric ELSE 0 END),
 ('credit','asset',(d->'customer'->>'accountId')::uuid,(b->>'payout')::numeric),
 ('debit','asset',(d->'supplier'->>'accountId')::uuid,(b->>'supplierCredit')::numeric-(b->>'supplierOffset')::numeric),
 ('credit','expense',original_cost,(b->>'supplierCredit')::numeric)) vals(side,class,account,amt) WHERE amt>0 LOOP
   IF a.account IS NULL THEN RAISE EXCEPTION 'REFUND_POLICY_REQUIRED' USING ERRCODE='23514'; END IF;
   IF a.class='asset' AND NOT EXISTS(SELECT 1 FROM config.ticketing_cash_accounts f WHERE (f.tenant_id,f.company_id,f.account_id)=(t,c,a.account) AND f.effective_from<=day) THEN RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514'; END IF;
   entries:=entries||jsonb_build_array(travel.ticket_line(a.side,sale.currency,a.amt,a.class,jsonb_build_object('kind','account','accountId',a.account)));
 END LOOP;
 IF (b->>'dueOffset')::numeric>0 THEN entries:=entries||jsonb_build_array(travel.ticket_line('credit',sale.currency,(b->>'dueOffset')::numeric,'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',ar.id)); END IF;
 IF (b->>'supplierOffset')::numeric>0 THEN entries:=entries||jsonb_build_array(travel.ticket_line('debit',sale.currency,(b->>'supplierOffset')::numeric,'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id)); END IF;
 command:=jsonb_strip_nulls(jsonb_build_object('kind','post','branchId',j.branch_id,'sourceModule','travel_ticketing','sourceDocumentType','ticket_refund','sourceDocumentId',r.refund_id,'sourceEventId',r.refund_id,'sourceEventVersion',1,'idempotencyKey','ticket-refund:'||r.refund_id,'businessDate',day,'accountingDate',day,'backdateReason',p->>'backdateReason','description','Ticket refund against '||sale.document_number,'lines',entries));
 SELECT * INTO STRICT calc FROM accounting.review_journal_effect(command);
 IF calc.issue IS NOT NULL THEN RAISE EXCEPTION '%',calc.issue USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(calc.effect->'lines') l WHERE
 (l->>'subledger_id'=ar.id::text AND (l->>'account_id')::uuid<>ar.control_account_id) OR
 (l->>'subledger_id'=ap.id::text AND (l->>'account_id')::uuid<>ap.control_account_id))
 THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('command',command,'effectHash',calc.effect_hash,'breakdown',b);
END $$;

CREATE OR REPLACE FUNCTION travel.ticket_remaining(t uuid,c uuid,item uuid,original numeric,as_of date)
RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT original - coalesce((SELECT sum(amount) FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) - coalesce((SELECT sum(amount) FROM finance.ticket_receipt_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)
    + coalesce((SELECT sum(x.amount) FROM finance.ticket_supplier_allocations a JOIN finance.ticket_supplier_corrections x
         ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item) AND x.accounting_date<=as_of),0)
    - coalesce((SELECT sum(amount) FROM finance.ticket_supplier_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)
$$;
CREATE OR REPLACE FUNCTION travel.ticket_open_balances(t uuid,c uuid,as_of date)
RETURNS TABLE(id uuid,document_id uuid,party_id uuid,kind text,accounting_date date,due_date date,remaining numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH allocated AS (
    SELECT item_id,sum(amount) AS amount FROM (
      SELECT item_id,amount FROM finance.ticket_receipt_allocations WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT item_id,amount FROM travel.refund_offsets WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT item_id,amount FROM finance.ticket_supplier_allocations WHERE (tenant_id,company_id)=(t,c) AND accounting_date<=as_of
      UNION ALL SELECT a.item_id,-x.amount FROM finance.ticket_supplier_allocations a JOIN finance.ticket_supplier_corrections x
        ON (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) WHERE (a.tenant_id,a.company_id)=(t,c) AND x.accounting_date<=as_of
    ) allocations GROUP BY item_id
  )
  SELECT i.id,i.document_id,i.party_id,i.kind,i.accounting_date,i.due_date,i.amount-coalesce(a.amount,0)
  FROM finance.ticket_open_items i LEFT JOIN allocated a ON a.item_id=i.id
  WHERE (i.tenant_id,i.company_id)=(t,c) AND i.accounting_date<=as_of
$$;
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
CREATE OR REPLACE FUNCTION travel.ticket_refund_record(refund travel.ticket_refund_revisions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'id',refund.refund_id,'reference','RF-'||upper(right(refund.refund_id::text,12)),
    'journalId',refund.journal_id,'breakdown',refund.breakdown,
    'isOwner',(SELECT actor_id=platform.current_actor_id() FROM travel.ticket_refund_revisions WHERE id=refund.refund_id),
    'canReview',refund.status='submitted' AND refund.actor_id<>platform.current_actor_id(),
    'canPost',refund.status='approved' AND refund.actor_id=platform.current_actor_id(),'version',refund.revision,'status',refund.status,'draft',refund.draft,
    'receiptNumber',sale.document_number,'pnr',source.draft->>'pnr','billedTo',party.name,'currency',sale.currency)
  FROM travel.ticket_documents sale
  JOIN travel.ticket_revisions source ON (source.tenant_id,source.company_id,source.document_id,source.revision)=
    (sale.tenant_id,sale.company_id,sale.id,sale.revision)
  JOIN travel.ticket_parties party ON (party.tenant_id,party.company_id,party.id)=(sale.tenant_id,sale.company_id,sale.customer_id)
  WHERE (sale.tenant_id,sale.company_id,sale.id)=(refund.tenant_id,refund.company_id,refund.sale_id)
$$;
CREATE FUNCTION travel.refund_can_read(t uuid,c uuid,refund uuid,subject text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM travel.ticket_refund_revisions first_rev
 JOIN travel.ticket_documents sale ON (sale.tenant_id,sale.company_id,sale.id)=(t,c,first_rev.sale_id)
 WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.id)=(t,c,refund) AND (first_rev.actor_id=platform.current_actor_id()
 OR (accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.approve')
 AND travel.ticket_obligation_allowed(sale,platform.current_actor_id(),subject,'travel.ticketing.refund_company_sources')
 AND (SELECT status FROM travel.ticket_refund_revisions r WHERE (r.tenant_id,r.company_id,r.refund_id)=(t,c,refund) ORDER BY revision DESC LIMIT 1) IN ('submitted','approved','posted'))))
$$;

CREATE OR REPLACE FUNCTION travel.ticket_refund_draft(subject text, correlation text, action_name text, requested uuid, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  search_text text := lower(coalesce(input->>'search',''));
  operation_key uuid := (input->>'operationId')::uuid;
  chosen_sale uuid := (input->'draft'->>'saleId')::uuid;
  expected_version integer := (input->>'expectedVersion')::integer;
  proposed jsonb := input->'draft';
  saved travel.ticket_refund_revisions%ROWTYPE;
  prior travel.ticket_refund_revisions%ROWTYPE;
  source travel.ticket_documents%ROWTYPE;
  source_draft jsonb;
  leg jsonb;
  leg_name text;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL
    OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;

  IF action_name='list' THEN
    RETURN (WITH latest AS MATERIALIZED (
      SELECT DISTINCT ON (r.refund_id) r AS revision,r.refund_id
      FROM travel.ticket_refund_revisions r
      WHERE (r.tenant_id,r.company_id)=(tenant,company)
        AND travel.refund_can_read(tenant,company,r.refund_id,subject)
        AND (input->>'cursor' IS NULL OR r.refund_id<(input->>'cursor')::uuid)
      ORDER BY r.refund_id DESC,r.revision DESC
    ), matching AS MATERIALIZED (
      SELECT l.refund_id,entry.record FROM latest l
      CROSS JOIN LATERAL (SELECT travel.ticket_refund_record(l.revision) AS record OFFSET 0) entry
      WHERE search_text='' OR strpos(lower(concat_ws(' ',entry.record->>'reference',
        entry.record->>'receiptNumber',entry.record->>'pnr',entry.record->>'billedTo',
        entry.record->'draft'->>'raNumber')),search_text)>0
      ORDER BY l.refund_id DESC LIMIT 31
    )
    SELECT jsonb_build_object('items',coalesce(jsonb_agg(record ORDER BY refund_id DESC),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM matching)>30
        THEN (SELECT refund_id FROM matching ORDER BY refund_id DESC OFFSET 29 LIMIT 1) END)
    FROM (SELECT * FROM matching ORDER BY refund_id DESC LIMIT 30) page);
  ELSIF action_name='sources' THEN
    RETURN (SELECT coalesce(jsonb_agg(item ORDER BY id DESC),'[]'::jsonb) FROM (
      SELECT sale.id,jsonb_build_object('id',sale.id,'number',sale.document_number,
        'issueDate',r.draft->>'businessDate','customer',p.name,'pnr',r.draft->>'pnr') AS item
      FROM travel.ticket_documents sale
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=
        (sale.tenant_id,sale.company_id,sale.id,sale.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(sale.tenant_id,sale.company_id,sale.customer_id)
      WHERE (sale.tenant_id,sale.company_id,sale.kind,sale.status)=(tenant,company,'sale','posted') AND travel.ticket_obligation_allowed(sale,actor,subject,'travel.ticketing.refund_company_sources')
        AND (search_text='' OR strpos(lower(concat_ws(' ',sale.document_number,r.draft->>'pnr')),search_text)>0)
      ORDER BY sale.id DESC LIMIT 25
    ) page);
  ELSIF action_name='source' THEN
    RETURN (SELECT jsonb_build_object('id',sale.id,'number',sale.document_number,
      'issueDate',r.draft->>'businessDate','travelDate',r.draft->>'travelDate',
      'customer',p.name,'customerKind',p.kind,'pnr',r.draft->>'pnr','source',r.draft->>'purchaseSource',
      'route',r.draft->>'route','sector',r.draft->>'sector','currency',sale.currency,
      'due',travel.ticket_remaining(tenant,company,sale.id,sale.amount,'infinity'::date)::text,
      'supplierControlAccount',(SELECT control_account_id FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(tenant,company,sale.payable_item_id)),
      'creditLimit',CASE WHEN accounting.workflow_actor_has(tenant,company,actor,subject,'travel.master.read')
        THEN p.credit_limit::text END,'tickets',(
        SELECT jsonb_agg(jsonb_build_object('line',line_no,'number',ticket.line->>'ticketNumber',
          'issuer',ticket.line->>'issuer','carrier',ticket.line->>'carrier','passenger',ticket.line->>'passenger',
          'grossRemaining',((ticket.line->>'sell')::numeric-coalesce(u.gross,0))::text,'supplierRemaining',((ticket.line->>'cost')::numeric-coalesce(u.supplier,0))::text,'sell',ticket.line->>'sell','cost',ticket.line->>'cost','tax',ticket.line->>'supplierTax') ORDER BY line_no)
        FROM jsonb_array_elements(r.draft->'lines') WITH ORDINALITY AS ticket(line,line_no) LEFT JOIN travel.refund_used(tenant,company,sale.id) u ON u.line=line_no
      ))
      FROM travel.ticket_documents sale
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=
        (sale.tenant_id,sale.company_id,sale.id,sale.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(sale.tenant_id,sale.company_id,sale.customer_id)
      WHERE (sale.tenant_id,sale.company_id,sale.id,sale.kind,sale.status)=(tenant,company,requested,'sale','posted') AND travel.ticket_obligation_allowed(sale,actor,subject,'travel.ticketing.refund_company_sources'));
  ELSIF action_name='options' THEN
    RETURN jsonb_build_object(
      'receiveAccounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name)
        ORDER BY a.code,a.id),'[]'::jsonb) FROM accounting.accounts a
        WHERE (a.tenant_id,a.company_id)=(tenant,company) AND a.status='active' AND a.is_posting_account),
      'paymentAccounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,
        'effectiveFrom',m.first_date) ORDER BY a.code,a.id),'[]'::jsonb)
        FROM (SELECT account_id,min(effective_from) AS first_date FROM config.ticketing_cash_accounts
          WHERE (tenant_id,company_id)=(tenant,company) GROUP BY account_id) m
        JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(tenant,company,m.account_id)
        WHERE a.status='active' AND a.classification='asset' AND a.normal_balance='debit'
          AND a.is_posting_account AND NOT a.is_control_account),
      'years',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',y.code,'startDate',y.start_date,'endDate',y.end_date)
        ORDER BY y.start_date DESC),'[]'::jsonb) FROM accounting.financial_years y
        WHERE (y.tenant_id,y.company_id)=(tenant,company)));
  ELSIF action_name='detail' THEN
    SELECT * INTO saved FROM travel.ticket_refund_revisions r
    WHERE (r.tenant_id,r.company_id,r.refund_id)=(tenant,company,requested) AND travel.refund_can_read(tenant,company,r.refund_id,subject) ORDER BY r.revision DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    RETURN travel.ticket_refund_record(saved);
  END IF;

  IF action_name NOT IN ('save','discard','operation') OR current_setting('transaction_isolation')<>'read committed'
    OR (action_name<>'operation' AND NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.draft')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  PERFORM accounting.lock_journal_company(tenant,company,action_name<>'operation');
  IF action_name='operation' THEN operation_key := requested; END IF;
  SELECT * INTO saved FROM travel.ticket_refund_revisions r
  WHERE (r.tenant_id,r.company_id,r.actor_id,r.operation_id)=(tenant,company,actor,operation_key);
  IF action_name='operation' THEN
    IF NOT FOUND THEN RETURN jsonb_build_object('outcome','absent'); END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object('outcome','committed','id',saved.refund_id,'journalId',saved.journal_id));
  END IF;
  IF operation_key IS NULL OR coalesce(length(btrim(correlation)),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
  END IF;
  IF saved.id IS NOT NULL THEN
    IF saved.command_action IS NOT NULL OR (saved.status='discarded')<>(action_name='discard')
      OR (saved.revision-1) IS DISTINCT FROM coalesce(expected_version,0)
      OR (saved.revision=1 AND requested IS NOT NULL)
      OR (saved.revision>1 AND saved.refund_id IS DISTINCT FROM requested)
      OR (action_name='save' AND saved.draft IS DISTINCT FROM proposed) THEN
      RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('id',saved.refund_id);
  END IF;

  IF requested IS NOT NULL THEN
    SELECT * INTO prior FROM travel.ticket_refund_revisions r
    WHERE (r.tenant_id,r.company_id,r.refund_id)=(tenant,company,requested) AND EXISTS (SELECT 1 FROM travel.ticket_refund_revisions first_rev WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.refund_id,first_rev.revision,first_rev.actor_id)=(tenant,company,r.refund_id,1,actor)) ORDER BY r.revision DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF prior.status<>'draft' OR prior.revision IS DISTINCT FROM expected_version THEN
      RAISE EXCEPTION 'TICKET_REFUND_CHANGED' USING ERRCODE='40001';
    END IF;
    IF action_name='discard' THEN
      proposed := prior.draft;
      chosen_sale := prior.sale_id;
    ELSIF chosen_sale IS DISTINCT FROM prior.sale_id THEN
      RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
    END IF;
  ELSIF expected_version IS NOT NULL OR action_name='discard' THEN
    RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
  END IF;

  IF action_name='save' THEN
    SELECT * INTO source FROM travel.ticket_documents d
    WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status)=(tenant,company,chosen_sale,'sale','posted') AND travel.ticket_obligation_allowed(d,actor,subject,'travel.ticketing.refund_company_sources');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    SELECT r.draft INTO STRICT source_draft FROM travel.ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(tenant,company,source.id,source.revision);
    IF jsonb_array_length(proposed->'tickets') NOT BETWEEN 1 AND 60
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(proposed->'tickets') line
        WHERE line::int NOT BETWEEN 1 AND jsonb_array_length(source_draft->'lines'))
      OR (proposed->>'entryDate')::date<source.accounting_date THEN
      RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM (
      SELECT DISTINCT ON (r.refund_id) r.status,r.draft
      FROM travel.ticket_refund_revisions r
      WHERE (r.tenant_id,r.company_id,r.sale_id)=(tenant,company,chosen_sale)
        AND r.refund_id IS DISTINCT FROM requested
      ORDER BY r.refund_id,r.revision DESC
    ) existing WHERE status IN ('draft','submitted','approved') AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(existing.draft->'tickets') previous
      JOIN jsonb_array_elements(proposed->'tickets') current_line ON current_line=previous
    )) THEN RAISE EXCEPTION 'TICKET_REFUND_DUPLICATE' USING ERRCODE='23505'; END IF;
    IF proposed ? 'pricing' THEN
      saved.breakdown:=travel.refund_pricing(tenant,company,proposed);
      IF coalesce((proposed->'customer'->>'amount')::numeric,0)<>(saved.breakdown->>'payout')::numeric
        OR coalesce((proposed->'supplier'->>'amount')::numeric,0)<>(saved.breakdown->>'supplierCredit')::numeric
      THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
    END IF;
    FOREACH leg_name IN ARRAY ARRAY['supplier','customer'] LOOP
      leg := proposed->leg_name;
      IF (leg->>'date')::date<(source_draft->>'businessDate')::date
        OR ((leg->>'amount')::numeric>0 AND leg->>'accountId' IS NULL) THEN
        RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
      END IF;
      IF leg->>'accountId' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM accounting.accounts a
        WHERE (a.tenant_id,a.company_id,a.id)=(tenant,company,(leg->>'accountId')::uuid)
          AND a.status='active' AND a.is_posting_account
          AND (leg_name='supplier' OR (
            a.classification='asset' AND a.normal_balance='debit' AND NOT a.is_control_account AND EXISTS (
              SELECT 1 FROM config.ticketing_cash_accounts m
              WHERE (m.tenant_id,m.company_id,m.account_id)=(tenant,company,a.id)
                AND m.effective_from<=(leg->>'date')::date
            )
          ))
      ) THEN RAISE EXCEPTION 'TICKET_REFUND_ACCOUNT' USING ERRCODE='23514'; END IF;
    END LOOP;
  END IF;

  saved.id := accounting.journal_uuid_v7();
  INSERT INTO travel.ticket_refund_revisions(
    id,tenant_id,company_id,refund_id,sale_id,revision,status,draft,actor_id,operation_id,correlation,breakdown,actor_subject
  ) VALUES (
    saved.id,tenant,company,coalesce(requested,saved.id),chosen_sale,coalesce(expected_version,0)+1,
    CASE WHEN action_name='discard' THEN 'discarded' ELSE 'draft' END,proposed,actor,operation_key,correlation,saved.breakdown,subject
  ) RETURNING * INTO saved;
  RETURN jsonb_build_object('id',saved.refund_id);
END $$;
ALTER FUNCTION travel.assert_ticket_posting(jsonb,accounting.posting_authorizations,text) RENAME TO assert_ticket_posting_before_refund;
CREATE FUNCTION travel.assert_ticket_posting(command jsonb,receipt accounting.posting_authorizations,aal text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE r travel.ticket_refund_revisions%ROWTYPE; first_rev travel.ticket_refund_revisions%ROWTYPE;
BEGIN
 IF command->>'sourceDocumentType' IS DISTINCT FROM 'ticket_refund' THEN PERFORM travel.assert_ticket_posting_before_refund(command,receipt,aal);RETURN; END IF;
 SELECT * INTO r FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,refund_id)=(receipt.tenant_id,receipt.company_id,(command->>'sourceDocumentId')::uuid) ORDER BY revision DESC LIMIT 1;
 SELECT * INTO first_rev FROM travel.ticket_refund_revisions WHERE id=r.refund_id;
 IF r.status IS DISTINCT FROM 'approved' OR aal IS DISTINCT FROM 'aal2' OR r.authorization_id IS DISTINCT FROM receipt.id
 OR r.actor_id IS DISTINCT FROM receipt.approved_by_id OR r.actor_id IS DISTINCT FROM platform.current_actor_id()
 OR first_rev.actor_id IS DISTINCT FROM receipt.prepared_by_id OR receipt.executor_id IS DISTINCT FROM r.actor_id
 OR NOT accounting.workflow_actor_has(r.tenant_id,r.company_id,r.actor_id,r.actor_subject,'travel.ticketing.approve')
 OR NOT accounting.workflow_actor_has(r.tenant_id,r.company_id,first_rev.actor_id,(SELECT actor_subject FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,refund_id,status)=(r.tenant_id,r.company_id,r.refund_id,'submitted') ORDER BY revision DESC LIMIT 1),'travel.ticketing.draft')
 THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION travel.assert_ticket_posting(jsonb,accounting.posting_authorizations,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.ticket_refund(subject text,aal text,correlation text,action_name text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 r travel.ticket_refund_revisions%ROWTYPE; first_rev travel.ticket_refund_revisions%ROWTYPE; prior travel.ticket_refund_revisions%ROWTYPE;
 op uuid:=(input->>'operationId')::uuid; v int:=(input->>'expectedVersion')::int; b jsonb; reviewed jsonb; cmd jsonb; result jsonb; a uuid; j uuid; next_status text; branch_sale travel.ticket_documents%ROWTYPE;
BEGIN
 IF action_name NOT IN ('submit','approve','post','withdraw') THEN
   RETURN travel.ticket_refund_draft(subject,correlation,action_name,requested,input);
 END IF;
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR op IS NULL OR v IS NULL OR coalesce(length(btrim(correlation)),0) NOT BETWEEN 1 AND 128 OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);PERFORM accounting.lock_journal_company(t,c,true);
 IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
 OR NOT accounting.workflow_actor_has(t,c,actor,subject,CASE action_name WHEN 'post' THEN 'travel.ticketing.post' WHEN 'approve' THEN 'travel.ticketing.approve' ELSE 'travel.ticketing.draft' END)
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF action_name IN ('approve','post') AND aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
 IF FOUND THEN
   IF prior.command_action IS DISTINCT FROM action_name OR prior.refund_id IS DISTINCT FROM requested OR prior.revision<>v+1 THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
   RETURN jsonb_strip_nulls(jsonb_build_object('id',requested,'journalId',prior.journal_id));
 END IF;
 SELECT * INTO r FROM travel.ticket_refund_revisions WHERE (tenant_id,company_id,refund_id)=(t,c,requested) ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR NOT travel.refund_can_read(t,c,requested,subject) THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 SELECT * INTO STRICT first_rev FROM travel.ticket_refund_revisions WHERE id=requested;
 SELECT * INTO STRICT branch_sale FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,r.sale_id);
 IF NOT travel.ticket_obligation_allowed(branch_sale,actor,subject,'travel.ticketing.refund_company_sources') THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF v<>r.revision OR NOT (CASE action_name
 WHEN 'submit' THEN r.status='draft' AND first_rev.actor_id=actor
 WHEN 'withdraw' THEN r.status IN ('submitted','approved') AND first_rev.actor_id=actor
 WHEN 'approve' THEN r.status='submitted' AND first_rev.actor_id<>actor
 WHEN 'post' THEN r.status='approved' AND r.actor_id=actor AND travel.ticket_nominated(t,c,actor,subject,(r.draft->>'entryDate')::date)
 ELSE false END) THEN RAISE EXCEPTION 'REFUND_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
 IF action_name='withdraw' THEN next_status:='draft';b:=r.breakdown;
 ELSE
   IF r.draft->'pricing' IS NULL THEN RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514'; END IF;
   reviewed:=travel.refund_review(r); b:=reviewed->'breakdown';cmd:=reviewed->'command';
   IF b IS DISTINCT FROM r.breakdown THEN RAISE EXCEPTION 'REFUND_AMOUNT_CHANGED' USING ERRCODE='23514'; END IF;
   IF action_name='submit' THEN next_status:='submitted';
   ELSIF action_name='approve' THEN
     IF NOT accounting.workflow_actor_has(t,c,r.actor_id,r.actor_subject,'travel.ticketing.draft') OR NOT travel.ticket_nominated(t,c,actor,subject,(r.draft->>'entryDate')::date) THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501'; END IF;
     a:=accounting.journal_uuid_v7();
     INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
     VALUES(a,t,c,first_rev.actor_id,actor,actor,'ticket-refund:'||requested||':'||v,accounting.journal_request_hash(cmd),reviewed->>'effectHash',clock_timestamp(),clock_timestamp()+interval '24 hours');next_status:='approved';
   ELSE
     a:=r.authorization_id;
     IF NOT EXISTS(SELECT 1 FROM accounting.posting_authorizations WHERE (tenant_id,company_id,id,request_hash,effect_hash)=(t,c,a,accounting.journal_request_hash(cmd),reviewed->>'effectHash') AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'REFUND_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
     PERFORM set_config('app.verified_aal',aal,true);
     result:=accounting.post_journal(subject,correlation,cmd||jsonb_build_object('approvalId',a)); j:=(result->>'journalId')::uuid;
     IF j IS NULL THEN RAISE EXCEPTION 'TICKET_POSTING_EVIDENCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
     next_status:='posted';PERFORM travel.ticket_bump(t,c);
   END IF;
 END IF;
 INSERT INTO travel.ticket_refund_revisions(id,tenant_id,company_id,refund_id,sale_id,revision,status,draft,actor_id,actor_subject,operation_id,correlation,command_action,authorization_id,journal_id,breakdown)
 VALUES(accounting.journal_uuid_v7(),t,c,requested,r.sale_id,v+1,next_status,r.draft,actor,subject,op,correlation,action_name,a,j,b);
 RETURN jsonb_strip_nulls(jsonb_build_object('id',requested,'journalId',j));
END $$;
REVOKE ALL ON FUNCTION travel.ticket_refund(text,text,text,text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_refund(text,text,text,text,uuid,jsonb) TO erp_app_runtime;

-- Preserve the draft-only call shape for a local application rollback.
CREATE OR REPLACE FUNCTION travel.ticket_refund(subject text,correlation text,action_name text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT travel.ticket_refund_draft(subject,correlation,action_name,requested,input)
$$;
REVOKE ALL ON FUNCTION travel.ticket_refund(text,text,text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_refund(text,text,text,uuid,jsonb) TO erp_app_runtime;
REVOKE ALL ON FUNCTION travel.ticket_refund_draft(text,text,text,uuid,jsonb),travel.refund_used(uuid,uuid,uuid),travel.refund_pricing(uuid,uuid,jsonb),travel.refund_review(travel.ticket_refund_revisions),travel.refund_can_read(uuid,uuid,uuid,text) FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION travel.ticket_refund_compare(subject text, from_date date, to_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  base_currency text;
  refund_rows jsonb;
  row_count integer;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL
    OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF from_date IS NULL OR to_date IS NULL OR to_date<from_date OR to_date-from_date>365 THEN
    RAISE EXCEPTION 'TICKET_COMPARE_FILTER_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT c.base_currency INTO STRICT base_currency FROM platform.companies c
  WHERE (c.tenant_id,c.id)=(tenant,company);
  SELECT count(*), coalesce(jsonb_agg(row_data ORDER BY ticket_number,occurrence_id),'[]'::jsonb)
    INTO row_count,refund_rows
  FROM (
    SELECT ticket.ticket_number,ticket.id AS occurrence_id,jsonb_build_object(
      'id',ticket.id,'documentId',sale.id,'receiptNumber',sale.document_number,
      'refundId',r.refund_id,'refundReference','RF-'||upper(right(r.refund_id::text,12)),
      'date',r.draft->>'entryDate','ticketNumber',ticket.ticket_number,'issuer',ticket.issuer,
      'source',source.draft->>'purchaseSource','currency',sale.currency,
      'cost',CASE WHEN r.draft->'pricing' IS NOT NULL THEN (SELECT (p->>'supplierCredit')::numeric(20,4)::text FROM jsonb_array_elements(r.draft->'pricing'->'lines') p WHERE (p->>'line')::int=ticket.line_number) WHEN jsonb_array_length(r.draft->'tickets')=1
        THEN (r.draft->'supplier'->>'amount')::numeric(20,4)::text END,
      'amountIssue',CASE WHEN r.draft->'pricing' IS NOT NULL THEN NULL WHEN r.draft->'supplier'->>'amount' IS NULL THEN 'missing'
        WHEN jsonb_array_length(r.draft->'tickets')>1 THEN 'combined' END
    ) AS row_data
    FROM travel.ticket_refund_revisions r
    JOIN travel.ticket_documents sale ON (sale.tenant_id,sale.company_id,sale.id)=(r.tenant_id,r.company_id,r.sale_id)
    JOIN travel.ticket_revisions source ON (source.tenant_id,source.company_id,source.document_id,source.revision)=
      (sale.tenant_id,sale.company_id,sale.id,sale.revision)
    JOIN travel.issued_ticket_occurrences ticket ON
      (ticket.tenant_id,ticket.company_id,ticket.document_id,ticket.revision)=
      (sale.tenant_id,sale.company_id,sale.id,sale.revision)
      AND (r.draft->'tickets') @> jsonb_build_array(ticket.line_number)
    WHERE (r.tenant_id,r.company_id)=(tenant,company) AND r.status<>'discarded'
      AND travel.refund_can_read(tenant,company,r.refund_id,subject) AND travel.ticket_obligation_allowed(sale,actor,subject,'travel.ticketing.refund_company_sources')
      AND (sale.kind,sale.status)=('sale','posted')
      AND (r.draft->>'entryDate')::date BETWEEN from_date AND to_date
      AND NOT EXISTS (
        SELECT 1 FROM travel.ticket_refund_revisions newer
        WHERE (newer.tenant_id,newer.company_id,newer.refund_id)=(r.tenant_id,r.company_id,r.refund_id)
          AND newer.revision>r.revision
      )
    LIMIT 5001
  ) rows;
  IF row_count>5000 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_ROWS' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('currency',base_currency,'rows',refund_rows);
END $$;
COMMIT;
