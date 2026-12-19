-- ADR-053. Only explicitly enrolled local test books. No changes to original posted records.
BEGIN;
CREATE TABLE config.local_receipt_corrections (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, db_name text NOT NULL,
 enabled_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
 PRIMARY KEY (tenant_id,company_id),
 FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK ((tenant_id,company_id,db_name) IN (
 ('01937000-0000-7000-8000-000000000001'::uuid,'01937000-0000-7000-8001-000000000001'::uuid,'erp_phase07_browser'),
 ('019b4a00-0faa-7000-8000-000000004868'::uuid,'019b4a00-0faa-7000-8001-000000004868'::uuid,'seri_bd_development')))
);
ALTER TABLE config.local_receipt_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.local_receipt_corrections FORCE ROW LEVEL SECURITY;
CREATE POLICY local_correction_company ON config.local_receipt_corrections TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND current_database()=db_name);
REVOKE ALL ON config.local_receipt_corrections FROM PUBLIC,erp_app_runtime;

ALTER TABLE travel.receipt_edits
 ADD COLUMN previous_plan jsonb,
 ADD COLUMN collection_plan jsonb,
 ADD COLUMN sale_amount numeric(20,4),
 ADD COLUMN supplier_amount numeric(20,4),
 ADD COLUMN collection_amount numeric(20,4),
 ADD COLUMN journal_id uuid,
 ADD FOREIGN KEY (tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id)
   ON DELETE RESTRICT ON UPDATE RESTRICT,
 ADD UNIQUE (tenant_id,company_id,journal_id),
 ADD CONSTRAINT consistent_receipt_adjustment CHECK (
    (sale_amount IS NULL AND supplier_amount IS NULL AND collection_amount IS NULL AND journal_id IS NULL AND collection_plan IS NULL)
    OR (sale_amount IS NOT NULL AND supplier_amount IS NOT NULL AND collection_amount IS NOT NULL
      AND sale_amount>0 AND supplier_amount>0 AND collection_amount BETWEEN 0 AND sale_amount
      AND (collection_amount>0)=(collection_plan IS NOT NULL)));
CREATE INDEX receipt_latest_price ON travel.receipt_edits(tenant_id,company_id,document_id,version DESC)
 WHERE sale_amount IS NOT NULL;
CREATE VIEW travel.receipt_prices WITH (security_invoker=true) AS
 SELECT DISTINCT ON (tenant_id,company_id,document_id) tenant_id,company_id,document_id,
   sale_amount,supplier_amount,collection_amount,collection_plan
 FROM travel.receipt_edits WHERE sale_amount IS NOT NULL
 ORDER BY tenant_id,company_id,document_id,version DESC;

-- Return the existing composite type so visibility and source checks keep their strict signatures.
CREATE FUNCTION travel.current_tickets() RETURNS SETOF travel.ticket_documents LANGUAGE sql STABLE SECURITY INVOKER AS $$
 SELECT d.id,d.tenant_id,d.company_id,d.kind,d.status,d.revision,d.version,d.customer_id,d.accounting_date,d.currency,
   d.prepared_by,d.prepared_subject,d.approved_by,d.approved_subject,d.executor_id,d.authorization_id,d.expires_at,
   d.review_digest,d.review,d.journal_id,d.document_number,
   coalesce(CASE WHEN d.kind='sale' THEN p.sale_amount ELSE p.collection_amount END,d.amount),
   CASE WHEN d.kind='sale' THEN coalesce(p.supplier_amount,d.supplier_amount) ELSE d.supplier_amount END,
   d.payable_item_id,d.ticket_count,d.created_at,d.supplier_id,d.original_payment_id,d.plan_sale_id,d.plan_revision,d.direct_posting
 FROM travel.ticket_documents d LEFT JOIN travel.receipt_prices p
 ON d.status='posted' AND d.direct_posting AND d.kind IN ('sale','receipt')
 AND (p.tenant_id,p.company_id,p.document_id)=(d.tenant_id,d.company_id,coalesce(d.plan_sale_id,d.id))
$$;

CREATE VIEW finance.current_ticket_open_items WITH (security_invoker=true) AS
 SELECT i.id,i.tenant_id,i.company_id,i.document_id,i.party_id,i.kind,i.purpose,i.control_account_id,i.accounting_date,i.due_date,
   coalesce(CASE WHEN i.kind='receivable' THEN p.sale_amount ELSE p.supplier_amount END,i.amount) AS amount
 FROM finance.ticket_open_items i LEFT JOIN travel.receipt_prices p
 ON (p.tenant_id,p.company_id,p.document_id)=(i.tenant_id,i.company_id,i.document_id);
CREATE VIEW finance.current_ticket_allocations WITH (security_invoker=true) AS
 SELECT a.id,a.tenant_id,a.company_id,a.document_id,a.item_id,a.accounting_date,coalesce(p.collection_amount,a.amount) AS amount
 FROM finance.ticket_receipt_allocations a
 JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
 LEFT JOIN travel.receipt_prices p ON v.direct_posting AND v.plan_sale_id=a.item_id
 AND (p.tenant_id,p.company_id,p.document_id)=(a.tenant_id,a.company_id,a.item_id);

CREATE OR REPLACE VIEW travel.current_ticket_revisions WITH (security_invoker=true) AS
 SELECT r.id,r.tenant_id,r.company_id,r.document_id,r.revision,
   CASE WHEN d.kind='receipt' AND p.collection_plan IS NOT NULL THEN
     jsonb_set((r.draft-'payer')||p.collection_plan,'{allocations,0,amount}',to_jsonb(p.collection_amount::text))
     ELSE coalesce(e.draft,r.draft) END AS draft,r.created_at,
   CASE WHEN d.kind='sale' THEN coalesce(p.collection_plan,r.collection_plan) ELSE r.collection_plan END AS collection_plan,
   CASE WHEN d.kind='receipt' AND p.collection_plan IS NOT NULL THEN
     (SELECT jsonb_object_agg(x.id,x.code||' · '||x.name) FROM accounting.accounts x JOIN jsonb_array_elements(p.collection_plan->'payments') line
       ON (x.tenant_id,x.company_id,x.id)=(r.tenant_id,r.company_id,(line->>'accountId')::uuid))
     ELSE r.account_labels END AS account_labels
 FROM travel.ticket_revisions r
 JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(r.tenant_id,r.company_id,r.document_id)
 LEFT JOIN LATERAL (
   SELECT x.draft FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id,x.original_revision)=
    (r.tenant_id,r.company_id,r.document_id,r.revision) ORDER BY x.version DESC LIMIT 1
 ) e ON true
 LEFT JOIN travel.receipt_prices p ON d.direct_posting AND d.status='posted' AND r.revision=d.revision
 AND (p.tenant_id,p.company_id,p.document_id)=(d.tenant_id,d.company_id,coalesce(d.plan_sale_id,d.id));
REVOKE ALL ON travel.receipt_prices,finance.current_ticket_open_items,finance.current_ticket_allocations FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON FUNCTION travel.current_tickets() FROM PUBLIC,erp_app_runtime;

-- Requires an original, directly posted manual sale. Additional allocations, in-flight
-- changes, refunds and external settlements must be resolved in their own workflows.
CREATE FUNCTION travel.receipt_adjustment_policy(w travel.ticket_documents,subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
  t uuid:=w.tenant_id; c uuid:=w.company_id; rule jsonb; orig jsonb; policy uuid;
BEGIN
  IF NOT travel.receipt_edit_allowed(w,subject)
    OR NOT EXISTS (SELECT 1 FROM config.local_receipt_corrections l
      WHERE (l.tenant_id,l.company_id,l.db_name)=(t,c,current_database()))
    OR EXISTS (SELECT 1 FROM integration.sabre_sale_claims s WHERE (s.tenant_id,s.company_id,s.sale_id)=(t,c,w.id))
    OR EXISTS (SELECT 1 FROM integration.sabre_iur_files s WHERE (s.tenant_id,s.company_id,s.sale_id)=(t,c,w.id))
    OR EXISTS (SELECT 1 FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.payable_item_id))
    OR EXISTS (SELECT 1 FROM finance.ticket_receipt_allocations a JOIN travel.ticket_documents v
      ON (v.tenant_id,v.company_id,v.id)=(t,c,a.document_id) WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id)
        AND (v.plan_sale_id IS DISTINCT FROM w.id OR v.direct_posting IS NOT TRUE OR v.prepared_by<>w.prepared_by OR v.amount<>a.amount))
    OR EXISTS (SELECT 1 FROM travel.ticket_documents v WHERE (v.tenant_id,v.company_id,v.plan_sale_id)=(t,c,w.id)
      AND v.status NOT IN ('posted','cancelled'))
  THEN RETURN NULL; END IF;
  SELECT r.draft INTO STRICT orig FROM travel.ticket_revisions r WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  BEGIN
    rule:=accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,orig);
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN RETURN NULL;
  END;
  policy:=(rule->>'policyId')::uuid;
  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS (
    SELECT 1 FROM accounting.journal_entries j
    JOIN accounting.posting_authorizations a ON (a.tenant_id,a.company_id,a.id)=(t,c,w.authorization_id)
    JOIN accounting.financial_years y ON (y.tenant_id,y.company_id,y.id)=(t,c,j.financial_year_id)
    JOIN accounting.accounting_periods p ON (p.tenant_id,p.company_id,p.id)=(t,c,j.period_id)
    JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,j.branch_id)
    WHERE (j.tenant_id,j.company_id,j.id)=(t,c,w.journal_id)
      AND j.policy_version_id=policy AND j.authorization_id=a.id AND a.ticket_sale_policy_id=policy
      AND a.evidence_ref='ticket-sale-policy:'||(rule->>'reference')
      AND j.branch_id::text=orig->>'branchId' AND b.status='active'
      AND p.status='open' AND y.status='open' AND p.period_type='ordinary'
      AND w.accounting_date BETWEEN p.start_date AND p.end_date) THEN RETURN NULL; END IF;
  RETURN policy;
END $$;

CREATE FUNCTION travel.receipt_payments_allowed(w travel.ticket_documents,subject text,policy uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (policy IS NOT NULL AND accounting.workflow_actor_has(w.tenant_id,w.company_id,w.prepared_by,subject,'travel.ticketing.collect')
    AND config.ticket_collection_authority(w.tenant_id,w.company_id,policy) IS NOT NULL) IS TRUE
$$;

-- Issue a short-lived, single-effect authorization. Only this internal path can mint it.
-- The original sale policy cannot authorize adjustments, and the adjustment proof cannot authorize a new sale.
DO $migration$
DECLARE def text; old_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT def FROM pg_constraint
    WHERE conrelid='accounting.posting_authorizations'::regclass AND conname='ck_posting_authorization_issuer';
  IF strpos(def,'ticket-(sale|collection|voucher)-policy')=0 THEN RAISE EXCEPTION 'Unexpected authorization format'; END IF;
  ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer;
  EXECUTE 'ALTER TABLE accounting.posting_authorizations ADD CONSTRAINT ck_posting_authorization_issuer '||
    replace(def,'ticket-(sale|collection|voucher)-policy','ticket-(sale|collection|voucher|adjustment)-policy');
  SELECT pg_get_functiondef('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure) INTO old_def;
  def:=replace(old_def,$a$IF command->>'kind' IS DISTINCT FROM 'post'$a$,$b$IF a.evidence_ref LIKE 'ticket-adjustment-policy:%' OR command->>'sourceDocumentType'='receipt_adjustment' THEN
    SELECT * INTO w FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=
      (a.tenant_id,a.company_id,(command->>'sourceDocumentId')::uuid);
    IF NOT FOUND OR command->>'kind' IS DISTINCT FROM 'post'
       OR command->>'sourceModule' IS DISTINCT FROM 'travel_ticketing'
       OR command->>'sourceDocumentType' IS DISTINCT FROM 'receipt_adjustment'
       OR a.approved_by_id IS NOT NULL OR a.prepared_by_id IS DISTINCT FROM w.prepared_by
       OR a.executor_id IS DISTINCT FROM platform.current_actor_id()
       OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
       OR travel.receipt_adjustment_policy(w,subject) IS DISTINCT FROM a.ticket_sale_policy_id
       OR a.request_hash IS DISTINCT FROM accounting.journal_request_hash(command)
       OR a.evidence_ref IS DISTINCT FROM 'ticket-adjustment-policy:'||accounting.journal_effect_digest(
          jsonb_build_array(w.id,w.journal_id,a.ticket_sale_policy_id,a.request_hash,a.effect_hash))
       OR a.approved_at>clock_timestamp() OR a.expires_at<=clock_timestamp()
       OR command->>'accountingDate' IS DISTINCT FROM w.accounting_date::text
       OR command->>'branchId' IS DISTINCT FROM (SELECT branch_id::text FROM accounting.journal_entries j
         WHERE (j.tenant_id,j.company_id,j.id)=(w.tenant_id,w.company_id,w.journal_id))
       OR command->>'idempotencyKey' IS DISTINCT FROM 'receipt-adjustment:'||(command->>'sourceEventId')
       OR (command->>'sourceEventVersion')::integer IS DISTINCT FROM
          1+coalesce((SELECT max(e.version) FROM travel.receipt_edits e
            WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id)),w.version)
    THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    RETURN;
  END IF;
  IF command->>'kind' IS DISTINCT FROM 'post'$b$);
  IF def=old_def THEN RAISE EXCEPTION 'Unexpected direct authority'; END IF;
  EXECUTE def;
  -- Owner-managed books use their existing approved policy, period and base currency checks.
  SELECT pg_get_functiondef(p.oid) INTO STRICT old_def FROM pg_proc p
    WHERE p.pronamespace='accounting'::regnamespace AND p.proname='resolve_journal_effect';
  def:=replace(old_def,$a$('ticket_sale','receipt_voucher','supplier_payment')$a$,
                       $a$('ticket_sale','receipt_voucher','supplier_payment','receipt_adjustment')$a$);
  IF def=old_def THEN RAISE EXCEPTION 'Unexpected owner policy'; END IF;
  EXECUTE def;
END $migration$;

CREATE FUNCTION travel.receipt_plan_summary(t uuid,c uuid,plan jsonb) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT string_agg(concat_ws(' · ',initcap(x->>'method'),a.code,a.name,x->>'valueDate',x->>'reference',
    x->>'currency'||' '||(x->>'amount')), ' / ' ORDER BY seq)
  FROM jsonb_array_elements(plan->'payments') WITH ORDINALITY line(x,seq)
  JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(x->>'accountId')::uuid)
$$;

CREATE FUNCTION travel.apply_receipt_difference(w travel.ticket_documents,subject text,correlation text,
  edit_id uuid,version_no integer,prev jsonb,nxt jsonb,prior_plan jsonb,plan jsonb,why text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  t uuid:=w.tenant_id; c uuid:=w.company_id; policy uuid; settings jsonb; ar finance.ticket_open_items%ROWTYPE;
  ap finance.ticket_open_items%ROWTYPE; buyer travel.ticket_parties%ROWTYPE;
  prev_sell numeric; prev_cost numeric; new_sell numeric; new_cost numeric; prev_paid numeric:=0; new_paid numeric:=0;
  sale_delta numeric; cost_delta numeric; cash_delta numeric; leg record; entries jsonb:='[]'; calc record;
  cmd jsonb; proof uuid; result jsonb; fingerprint text; issued timestamptz; original accounting.journal_entries%ROWTYPE;
BEGIN
  policy:=travel.receipt_adjustment_policy(w,subject);
  IF policy IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT original FROM accounting.journal_entries WHERE (tenant_id,company_id,id)=(t,c,w.journal_id);
  SELECT policy_payload->'ticketingV1' INTO STRICT settings FROM config.accounting_policy_versions
    WHERE (tenant_id,company_id,id)=(t,c,policy) AND status='approved' FOR SHARE;
  PERFORM 1 FROM accounting.financial_years WHERE (tenant_id,company_id,id)=(t,c,original.financial_year_id) AND status='open' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM accounting.accounting_periods WHERE (tenant_id,company_id,id)=(t,c,original.period_id) AND status='open' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT buyer FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,w.customer_id) FOR UPDATE;
  SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;
  SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.payable_item_id) FOR UPDATE;
  IF settings->>'recognition' IS DISTINCT FROM 'principal_gross' OR settings->>'taxTreatment' IS DISTINCT FROM 'supplier_document_inclusive'
    OR NOT buyer.active OR ar.party_id<>w.customer_id OR ap.document_id<>w.id
    OR NOT EXISTS(SELECT 1 FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,w.journal_id)
        AND l.account_id=(settings->>'revenueAccountId')::uuid AND l.base_credit=w.amount)
    OR NOT EXISTS(SELECT 1 FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,w.journal_id)
        AND l.account_id=(settings->>'costAccountId')::uuid AND l.base_debit=w.supplier_amount)
    OR NOT EXISTS (SELECT 1 FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.purpose,m.account_id)=(t,c,ar.purpose,ar.control_account_id) AND m.scope_qualifier='default' AND m.status='active')
    OR NOT EXISTS (SELECT 1 FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.purpose,m.account_id)=(t,c,ap.purpose,ap.control_account_id) AND m.scope_qualifier='default' AND m.status='active')
  THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO prev_sell,prev_cost FROM jsonb_array_elements(prev->'lines') x;
  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO new_sell,new_cost FROM jsonb_array_elements(nxt->'lines') x;
  IF new_sell IS NULL OR new_cost IS NULL OR greatest(new_sell,new_cost)>=1e16 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(nxt->'lines') x WHERE travel.ticket_amount(x->>'supplierTax',true)>travel.ticket_amount(x->>'cost'))
  THEN RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
  IF prior_plan IS NOT NULL THEN
    SELECT sum(travel.ticket_amount(x->>'amount')) INTO prev_paid FROM jsonb_array_elements(prior_plan->'payments') x;
  END IF;
  IF prior_plan IS DISTINCT FROM plan AND NOT travel.receipt_payments_allowed(w,subject,policy) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514';
  END IF;
  IF plan IS NOT NULL THEN
    new_paid:=travel.validate_collection_rows(t,c,w.currency,w.accounting_date,plan->'payments');
    IF plan-ARRAY['payer','payments']<>'{}'::jsonb OR EXISTS(SELECT FROM jsonb_array_elements(plan->'payments') p WHERE
      p-ARRAY['accountId','amount','method','reference','valueDate','currency']<>'{}'::jsonb OR p->>'method' NOT IN ('cash','bank'))
    THEN RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514'; END IF;
  END IF;
  IF new_paid>new_sell THEN RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514'; END IF;
  IF prev_paid>new_paid AND finance.payment_approval_active() THEN
    RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF (SELECT coalesce(sum(a.amount),0) FROM finance.current_ticket_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id))<>prev_paid
    OR NOT EXISTS(SELECT 1 FROM travel.current_tickets() s WHERE (s.tenant_id,s.company_id,s.id,s.amount,s.supplier_amount)=(t,c,w.id,prev_sell,prev_cost))
  THEN RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514'; END IF;
  IF buyer.credit_limit IS NOT NULL AND new_sell-new_paid>prev_sell-prev_paid AND
    new_sell-new_paid+(SELECT coalesce(sum(travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date)),0)
     FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,buyer.id)
       AND i.kind='receivable' AND i.id<>w.id)>buyer.credit_limit
  THEN RAISE EXCEPTION 'TICKET_CREDIT_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;

  sale_delta:=new_sell-prev_sell; cost_delta:=new_cost-prev_cost;
  -- If the sale was originally unpaid, post its first collection through the existing voucher gateway below.
  cash_delta:=CASE WHEN prior_plan IS NULL THEN 0 ELSE new_paid-prev_paid END;
  IF sale_delta<>cash_delta THEN
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN sale_delta>cash_delta THEN 'debit' ELSE 'credit' END,
      w.currency,abs(sale_delta-cash_delta),'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',ar.id));
  END IF;
  IF sale_delta<>0 THEN
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN sale_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(sale_delta),
      'income',jsonb_build_object('kind','account','accountId',settings->>'revenueAccountId')));
  END IF;
  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;
  IF prior_plan IS NOT NULL THEN
    FOR leg IN SELECT account,sum(difference) AS delta FROM (
      SELECT x->>'accountId' AS account,travel.ticket_amount(x->>'amount') AS difference FROM jsonb_array_elements(plan->'payments') x
      UNION ALL SELECT x->>'accountId',-travel.ticket_amount(x->>'amount') FROM jsonb_array_elements(prior_plan->'payments') x
    ) legs GROUP BY account HAVING sum(difference)<>0 ORDER BY account LOOP
      entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,
        w.currency,abs(leg.delta),'asset',jsonb_build_object('kind','account','accountId',leg.account)));
    END LOOP;
  END IF;
  IF jsonb_array_length(entries)>0 THEN
    cmd:=jsonb_build_object('kind','post','sourceModule','travel_ticketing','sourceDocumentType','receipt_adjustment',
      'sourceDocumentId',w.id,'sourceEventId',edit_id,'sourceEventVersion',version_no,'branchId',original.branch_id,
      'businessDate',original.business_date,'accountingDate',w.accounting_date,'description','Receipt correction '||w.document_number,
      'causationId',w.journal_id,'idempotencyKey','receipt-adjustment:'||edit_id,'lines',entries,'backdateReason',why);
    SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);
    IF calc.issue IS NOT NULL THEN RAISE EXCEPTION '%',calc.issue USING ERRCODE='23514'; END IF;
    IF calc.effect->>'policyVersionId' IS DISTINCT FROM policy::text OR calc.effect->>'periodId' IS DISTINCT FROM original.period_id::text THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514';
    END IF;
    issued:=clock_timestamp(); proof:=accounting.journal_uuid_v7(); fingerprint:=accounting.journal_request_hash(cmd);
    INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,
      ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
    VALUES(proof,t,c,w.prepared_by,w.prepared_by,policy,'ticket-adjustment-policy:'||
      accounting.journal_effect_digest(jsonb_build_array(w.id,w.journal_id,policy,fingerprint,calc.effect_hash)),
      fingerprint,calc.effect_hash,issued,issued+interval '1 minute');
    cmd:=cmd||jsonb_build_object('approvalId',proof);
    result:=accounting.post_journal(subject,correlation,cmd);
    IF result->>'journalId' IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN jsonb_build_object('command',cmd,'receipt',result,'sale',new_sell,'cost',new_cost,'paid',new_paid,'policy',policy);
END $$;
REVOKE ALL ON FUNCTION travel.apply_receipt_difference(travel.ticket_documents,text,text,uuid,integer,jsonb,jsonb,jsonb,jsonb,text),
 travel.receipt_plan_summary(uuid,uuid,jsonb),travel.receipt_adjustment_policy(travel.ticket_documents,text),
 travel.receipt_payments_allowed(travel.ticket_documents,text,uuid) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.receipt_edit_info(w travel.ticket_documents,subject text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
  policy uuid:=travel.receipt_adjustment_policy(w,subject);
  can_collect boolean:=accounting.workflow_actor_has(w.tenant_id,w.company_id,platform.current_actor_id(),subject,'travel.ticketing.collect');
BEGIN
  RETURN jsonb_build_object(
    'canEdit',travel.receipt_edit_allowed(w,subject),'canAdjustAmounts',policy IS NOT NULL,
    'canAdjustCollection',travel.receipt_payments_allowed(w,subject,policy),
    'collected',(SELECT coalesce(sum(a.amount),0)::text FROM finance.current_ticket_allocations a
      WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)),
    'payments',CASE WHEN can_collect THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'voucherId',v.id,'method',p->>'method','account',x.name,'reference',p->>'reference',
        'valueDate',p->>'valueDate','amount',p->>'amount') ORDER BY v.id,seq),'[]'::jsonb)
      FROM finance.current_ticket_allocations a
      JOIN travel.current_tickets() v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
      JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(v.tenant_id,v.company_id,v.id,v.revision)
      CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') WITH ORDINALITY pay(p,seq)
      JOIN accounting.accounts x ON (x.tenant_id,x.company_id,x.id)=(v.tenant_id,v.company_id,(p->>'accountId')::uuid)
      WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)
        AND v.status='posted' AND v.amount=a.amount AND travel.ticket_visible(v,subject)) ELSE '[]'::jsonb END,
    'changes',(SELECT coalesce(jsonb_agg(jsonb_build_object('version',e.version,'time',e.created_at,
        'editor',e.editor_name,'reason',e.reason,'journalId',e.journal_id,'fields',
        CASE WHEN can_collect THEN e.fields ELSE (SELECT coalesce(jsonb_agg(f),'[]') FROM jsonb_array_elements(e.fields) f
          WHERE f->>'label'<>'Payment') END) ORDER BY e.version DESC),'[]'::jsonb)
      FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id))
  );
END $$;

CREATE OR REPLACE FUNCTION travel.receipt_diff(old_name text,new_name text,prev jsonb,nxt jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  WITH fields AS (
    SELECT 0 AS seq,0 AS pos,'Customer name' AS label,old_name AS old_value,new_name AS new_value
    UNION ALL
    SELECT 0,f.pos,f.label,prev->>f.key,nxt->>f.key FROM (VALUES
      (1,'customerPhone','Customer phone'),(2,'travelDate','Travel date'),(3,'route','Route'),(4,'sector','Sector'),
      (5,'pnr','PNR'),(6,'invoiceReference','Tax invoice reference'),(7,'notes','Notes')) f(pos,key,label)
    UNION ALL
    SELECT l.idx,f.pos,'Ticket '||l.idx||' · '||f.label,prev->'lines'->(l.idx::int-1)->>f.key,l.item->>f.key
      FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(item,idx)
      CROSS JOIN (VALUES (1,'passenger','Passenger'),(2,'category','Category'),(3,'ticketNumber','Ticket number'),
        (4,'issuer','Issuer'),(5,'carrier','Carrier'),(6,'flight','Flight'),(7,'sell','Selling price'),(8,'cost','Cost'),(9,'supplierTax','Supplier tax')) f(pos,key,label)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('label',label,'before',old_value,'after',new_value) ORDER BY seq,pos),'[]')
  FROM fields WHERE old_value IS DISTINCT FROM new_value
$$;
CREATE OR REPLACE FUNCTION travel.correct_receipt(subject text,aal text,correlation text,requested uuid,input jsonb,
  fingerprint text,replayed boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  w travel.ticket_documents%ROWTYPE;
  e travel.receipt_edits%ROWTYPE;
  op uuid := (input->>'operationId')::uuid;
  prev jsonb;
  nxt jsonb := input->'draft';
  old_name text;
  new_name text := btrim(input->>'customerName');
  why text := btrim(input->>'reason');
  ver integer;
  row_data record;
  orig jsonb;
  fields jsonb;
  editor_name text;
  prior_plan jsonb; plan jsonb; adj jsonb; edit_id uuid:=accounting.journal_uuid_v7();
  voucher_id uuid; current_sale travel.ticket_documents%ROWTYPE;
  allowed text[] := ARRAY['pnr','customerPhone','route','routeId','sector','travelDate','notes','invoiceReference','lines'];
  allowed_line text[] := ARRAY['passenger','category','issuer','ticketNumber','carrier','flight','sell','cost','supplierTax'];
BEGIN
  SELECT * INTO w FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,requested) FOR UPDATE;
  IF NOT FOUND OR travel.receipt_edit_allowed(w,subject) IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF replayed THEN
    SELECT * INTO STRICT e FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id,x.editor_id,x.operation_id)=(t,c,w.id,actor,op);
    RETURN jsonb_build_object('id',w.id,'journalId',coalesce(e.journal_id,w.journal_id));
  END IF;
  SELECT * INTO e FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id)=(t,c,w.id)
    ORDER BY x.version DESC LIMIT 1;
  ver:=coalesce(e.version,w.version);
  IF ver IS DISTINCT FROM (input->>'expectedVersion')::int THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(e.draft,r.draft),coalesce(e.customer_name,p.name) INTO STRICT prev,old_name
    FROM travel.ticket_revisions r JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  SELECT r.collection_plan INTO prior_plan FROM travel.current_ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  plan:=coalesce(input->'collectionPlan',prior_plan);
  IF input ? 'collectionPlan' AND (jsonb_typeof(plan->'payments') IS DISTINCT FROM 'array'
     OR coalesce(length(plan->>'payer'),0)>120) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514';
  END IF;
  IF input->'correctReceipt' IS DISTINCT FROM 'true'::jsonb OR
     input-ARRAY['operationId','draft','correctReceipt','customerName','reason','expectedVersion','collectionPlan']<>'{}'::jsonb
     OR coalesce(length(why),0) NOT BETWEEN 10 AND 300 OR coalesce(length(new_name),0) NOT BETWEEN 1 AND 120
     OR nxt-allowed IS DISTINCT FROM prev-allowed
     OR jsonb_typeof(nxt->'lines') IS DISTINCT FROM 'array'
     OR jsonb_array_length(nxt->'lines') IS DISTINCT FROM jsonb_array_length(prev->'lines')
     OR coalesce(length(btrim(nxt->>'pnr')),0) NOT BETWEEN 1 AND 35
     OR coalesce(length(btrim(nxt->>'sector')),0) NOT BETWEEN 1 AND 80
     OR coalesce(length(nxt->>'notes'),0)>500 OR coalesce(length(nxt->>'invoiceReference'),0)>100
     OR (nxt->>'customerPhone' IS NOT NULL AND (length(nxt->>'customerPhone')>35 OR nxt->>'customerPhone' !~ '^\+?[0-9(). -]+$'
       OR length(regexp_replace(nxt->>'customerPhone','[^0-9]','','g')) NOT BETWEEN 7 AND 15)) OR coalesce(length(nxt->>'route'),0)>80
     OR (nxt->>'travelDate')::date IS NULL OR ((nxt->>'travelDate')::date)::text<>nxt->>'travelDate' THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_LOCKED' USING ERRCODE='23514';
  END IF;
  IF nxt->>'routeId' IS NOT NULL THEN
    IF nxt->>'routeId'=prev->>'routeId' THEN
      nxt:=nxt || jsonb_build_object('route',prev->>'route','sector',prev->>'sector');
    ELSE
      SELECT nxt || jsonb_build_object('route',r.name,'sector',r.sector) INTO nxt FROM travel.ticket_master_entries r
        WHERE (r.tenant_id,r.company_id,r.kind,r.id)=(t,c,'route',(nxt->>'routeId')::uuid) AND r.active;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  FOR row_data IN SELECT * FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(item,idx) LOOP
    orig:=prev->'lines'->(row_data.idx::int-1);
    IF row_data.item-allowed_line IS DISTINCT FROM orig-allowed_line THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514';
    END IF;
    IF coalesce(row_data.item->>'ticketNumber','') !~ '^[0-9]{8,18}$'
       OR coalesce(row_data.item->>'carrier','') !~ '^[A-Z0-9]{2,3}$'
       OR coalesce(row_data.item->>'issuer','') !~ '^[A-Z0-9]{2,3}$'
       OR coalesce(row_data.item->>'category','') NOT IN ('adult','child','infant')
       OR coalesce(length(row_data.item->>'flight'),0)>16
       OR coalesce(length(btrim(row_data.item->>'passenger')),0) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_LOCKED' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT FROM travel.issued_ticket_occurrences o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
        (t,c,row_data.item->>'issuer',row_data.item->>'ticketNumber') AND o.document_id<>w.id)
       OR EXISTS (SELECT FROM travel.current_issued_tickets o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
        (t,c,row_data.item->>'issuer',row_data.item->>'ticketNumber') AND o.document_id<>w.id) THEN
      RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM jsonb_array_elements(nxt->'lines') x GROUP BY x->>'issuer',x->>'ticketNumber' HAVING count(*)>1)
    THEN RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514'; END IF;
  fields:=travel.receipt_diff(old_name,new_name,prev,nxt);
  IF plan IS DISTINCT FROM prior_plan THEN
    fields:=fields||jsonb_build_array(jsonb_build_object('label','Payment',
      'before',travel.receipt_plan_summary(t,c,prior_plan),'after',travel.receipt_plan_summary(t,c,plan)));
  END IF;
  IF fields='[]'::jsonb THEN RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514'; END IF;
  SELECT nullif(btrim(identity->'user'->>'displayName'),'') INTO editor_name
    FROM platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text;
  IF editor_name IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  IF plan IS DISTINCT FROM prior_plan OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(item,idx)
    WHERE (item->>'cost',item->>'sell',item->>'supplierTax') IS DISTINCT FROM
      (prev->'lines'->(idx::int-1)->>'cost',prev->'lines'->(idx::int-1)->>'sell',prev->'lines'->(idx::int-1)->>'supplierTax')
  ) THEN
    PERFORM set_config('app.verified_aal',aal,true);
    adj:=travel.apply_receipt_difference(w,subject,correlation,edit_id,ver+1,prev,nxt,prior_plan,plan,why);
  END IF;
  INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,
    reason,previous_draft,draft,previous_name,customer_name,fields,previous_plan,collection_plan,sale_amount,supplier_amount,collection_amount,journal_id)
  VALUES(edit_id,t,c,w.id,w.revision,ver+1,op,actor,editor_name,why,prev,nxt,old_name,new_name,fields,
    CASE WHEN adj IS NOT NULL THEN prior_plan END,CASE WHEN adj IS NOT NULL THEN plan END,
    (adj->>'sale')::numeric,(adj->>'cost')::numeric,(adj->>'paid')::numeric,(adj#>>'{receipt,journalId}')::uuid);
  IF prior_plan IS NULL AND plan IS NOT NULL THEN
    SELECT * INTO STRICT current_sale FROM travel.current_tickets() d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,w.id);
    voucher_id:=travel.post_confirmed_sale_collection(current_sale,subject,aal,correlation,(adj->>'policy')::uuid,nxt,plan);
  END IF;
  INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
    VALUES(accounting.journal_uuid_v7(),t,c,w.id,actor,'correct-receipt',correlation,op,fingerprint,jsonb_strip_nulls(jsonb_build_object('version',ver+1,'adjustment',adj#>>'{receipt,journalId}','voucher',voucher_id)));
  PERFORM travel.ticket_bump(t,c);
  RETURN jsonb_strip_nulls(jsonb_build_object('id',w.id,'journalId',coalesce((adj#>>'{receipt,journalId}')::uuid,w.journal_id),
    'command',adj->'command','receipt',adj->'receipt'));
END $$;



-- Scope projection changes to readers of ticket amounts and the locked allocation checks.
-- Posting evidence, original versions, and commit-time constraints still read the base tables.
DO $migration$
DECLARE target record; def text; orig text;
BEGIN
  FOR target IN SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='travel' AND p.proname IN ('ticketing_read_before_branch','ticketing_write','sale_receipt_register',
      'cash_customer_report','cash_customer_profile','dashboard_sales_insights','ticket_dashboard_before_branch',
      'ticket_statement','ticket_open_balances','ticket_remaining','ticket_party_view','ticket_prepare',
      'ticket_refund_draft','ticket_refund_record','refund_pricing','refund_review','ticket_refund','ticket_refund_compare',
      'ticket_issuance_summary','ticket_compare','trade_debt_catalog'))
      OR (n.nspname='business' AND p.proname IN ('calendar_access_scoped','calendar_bill','calendar_payable',
        'exception_candidates_bound','exception_source_metadata','payroll_commission'))
      OR (n.nspname='accounting' AND p.proname='confirmed_collection_evidence')
  LOOP
    orig:=pg_get_functiondef(target.oid);
    def:=orig;
    IF target.proname='ticketing_write' THEN
      def:=replace(def,'INTO source_sale FROM travel.ticket_documents s','INTO source_sale FROM travel.current_tickets() s');
      def:=replace(def,'INTO source_sale FROM travel.current_tickets() s JOIN travel.ticket_revisions r',
         'INTO source_sale FROM travel.current_tickets() s JOIN travel.current_ticket_revisions r');
    ELSIF target.proname='ticket_prepare' THEN
      def:=replace(def,'FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)',
                       'FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)');
      def:=replace(def,'o.amount AS face','(SELECT cur.amount FROM finance.current_ticket_open_items cur WHERE (cur.tenant_id,cur.company_id,cur.id)=(t,c,o.id)) AS face');
      def:=replace(def,$a$IF (w.kind='supplier_payment' AND row_amount>$a$,$b$SELECT cur.amount INTO STRICT item.amount FROM finance.current_ticket_open_items cur
        WHERE (cur.tenant_id,cur.company_id,cur.id)=(t,c,item.id);
      IF (w.kind='supplier_payment' AND row_amount>$b$);
    ELSE
      def:=regexp_replace(def,'(FROM|JOIN) travel.ticket_documents([[:space:]])','\1 travel.current_tickets()\2','g');
      def:=regexp_replace(def,'(FROM|JOIN) finance.ticket_receipt_allocations([[:space:]])','\1 finance.current_ticket_allocations\2','g');
      IF target.proname='refund_review' THEN
        def:=replace(def,'b:=travel.refund_pricing(t,c,d);','SELECT o.amount INTO STRICT ar.amount FROM finance.current_ticket_open_items o WHERE (o.tenant_id,o.company_id,o.id)=(t,c,sale.id);
          SELECT o.amount INTO STRICT ap.amount FROM finance.current_ticket_open_items o WHERE (o.tenant_id,o.company_id,o.id)=(t,c,sale.payable_item_id);
          b:=travel.refund_pricing(t,c,d);');
      ELSE
        def:=regexp_replace(def,'(FROM|JOIN) finance.ticket_open_items([[:space:]])','\1 finance.current_ticket_open_items\2','g');
      END IF;
      IF target.proname='confirmed_collection_evidence' THEN
        def:=replace(def,'FROM travel.ticket_revisions r','FROM travel.current_ticket_revisions r');
      ELSIF target.proname='ticket_dashboard_before_branch' THEN
        def:=replace(def,'SELECT r.journal_id, r.refund_id,','SELECT e.journal_id,e.document_id,s.accounting_date
          FROM travel.receipt_edits e JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id)=(t,c,e.document_id)
          WHERE (e.tenant_id,e.company_id)=(t,c) AND e.journal_id IS NOT NULL AND s.accounting_date<=as_of
          UNION ALL
          SELECT r.journal_id, r.refund_id,');
      ELSIF target.proname='ticketing_read_before_branch' THEN
        def:=replace(def,$a$IN ('ticket_sale','supplier_payment','supplier_correction')$a$,
          $a$IN ('ticket_sale','supplier_payment','supplier_correction','receipt_adjustment')$a$);
      END IF;
    END IF;
    IF def=orig AND target.proname IN ('ticketing_write','ticket_prepare','ticketing_read_before_branch','ticket_open_balances',
         'sale_receipt_register','confirmed_collection_evidence','ticket_dashboard_before_branch','ticket_statement','ticket_remaining') THEN
      RAISE EXCEPTION 'Unexpected ticketing function %',target.oid::regprocedure;
    END IF;
    IF def<>orig THEN EXECUTE def; END IF;
  END LOOP;
END $migration$;
COMMIT;
