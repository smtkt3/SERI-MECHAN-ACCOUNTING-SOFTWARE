BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '90s';

ALTER TABLE travel.ticket_revisions ADD COLUMN collection_plan jsonb, ADD COLUMN account_labels jsonb;
ALTER TABLE travel.ticket_documents ADD COLUMN plan_sale_id uuid, ADD COLUMN plan_revision integer,
  ADD CONSTRAINT ticket_collection_plan_link CHECK ((plan_sale_id IS NULL)=(plan_revision IS NULL) AND (plan_sale_id IS NULL OR kind='receipt')),
  ADD CONSTRAINT ticket_collection_plan_source FOREIGN KEY (tenant_id,company_id,plan_sale_id,plan_revision)
    REFERENCES travel.ticket_revisions(tenant_id,company_id,document_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT ticket_collection_plan_once UNIQUE (tenant_id,company_id,plan_sale_id,plan_revision);
ALTER TABLE config.ticketing_cash_accounts ADD COLUMN default_cash boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ticket_default_cash_method CHECK (NOT default_cash OR method='cash');
CREATE UNIQUE INDEX ticket_one_default_cash ON config.ticketing_cash_accounts(tenant_id,company_id) WHERE default_cash;
CREATE INDEX ticket_document_maker_date ON travel.ticket_documents(tenant_id,company_id,prepared_by,accounting_date DESC,id DESC);

CREATE POLICY ticket_mapping_audit_write ON audit.financial_configuration_events FOR INSERT TO erp_migrator
  WITH CHECK(entity_type='receiving_account' AND accounting.journal_company_scope(tenant_id,company_id) AND actor_user_id=platform.current_actor_id());
CREATE POLICY ticket_mapping_audit_read ON audit.financial_configuration_events FOR SELECT TO erp_migrator
  USING(entity_type='receiving_account' AND accounting.journal_company_scope(tenant_id,company_id) AND actor_user_id=platform.current_actor_id());
CREATE UNIQUE INDEX ticket_mapping_operation ON audit.financial_configuration_events(tenant_id,company_id,actor_user_id,(new_values->>'operationId')) WHERE entity_type='receiving_account';

-- Operational reads. Financial reporting and ledger balances retain their legal-company basis.
CREATE FUNCTION travel.ticket_visible(d travel.ticket_documents, subject text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT accounting.journal_company_scope(d.tenant_id,d.company_id) AND (
    d.prepared_by=platform.current_actor_id()
    OR ((d.status='submitted' OR d.approved_by=platform.current_actor_id())
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.approve'))
    OR (d.executor_id=platform.current_actor_id() AND d.status IN ('approved','posted')
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.post')))
$$;
REVOKE ALL ON FUNCTION travel.ticket_visible(travel.ticket_documents,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.ticket_receiving_method(a accounting.accounts, currency text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN a.account_subtype='bank_account' THEN 'bank'
              WHEN a.account_subtype IN ('cash_in_hand','petty_cash') THEN 'cash' END
  WHERE a.status='active' AND a.is_posting_account AND NOT a.is_control_account
    AND a.classification='asset' AND a.normal_balance='debit' AND (a.currency_code IS NULL OR a.currency_code=currency)
$$;
REVOKE ALL ON FUNCTION travel.ticket_receiving_method(accounting.accounts,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.validate_collection_rows(t uuid,c uuid,ccy text,account_day date,payments jsonb)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE line jsonb; total numeric:=0;
BEGIN
  IF jsonb_typeof(payments) IS DISTINCT FROM 'array' OR jsonb_array_length(payments) NOT BETWEEN 1 AND 24 THEN
    RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.companies co WHERE (co.tenant_id,co.id,co.base_currency)=(t,c,ccy)) THEN
    RAISE EXCEPTION 'TICKET_BASE_CURRENCY_ONLY' USING ERRCODE='23514';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(payments) LOOP
    IF line->>'currency' IS DISTINCT FROM ccy THEN RAISE EXCEPTION 'TICKET_BASE_CURRENCY_ONLY' USING ERRCODE='23514'; END IF;
    IF (line->>'valueDate')::date IS NULL OR (line->>'valueDate')::date>account_day THEN
      RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    IF line->>'method'='bank' AND nullif(btrim(line->>'reference'),'') IS NULL THEN
      RAISE EXCEPTION 'TICKET_BANK_REFERENCE' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM config.ticketing_cash_accounts m JOIN accounting.accounts a
      ON (a.tenant_id,a.company_id,a.id)=(m.tenant_id,m.company_id,m.account_id)
      WHERE (m.tenant_id,m.company_id,m.account_id,m.method)=(t,c,(line->>'accountId')::uuid,line->>'method')
        AND travel.ticket_receiving_method(a,ccy)=m.method AND greatest(m.effective_from,a.effective_from)<=(line->>'valueDate')::date
        AND (a.effective_to IS NULL OR a.effective_to>=(line->>'valueDate')::date)) THEN
      RAISE EXCEPTION 'TICKET_RECEIVING_ACCOUNT_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    total:=total+travel.ticket_amount(line->>'amount');
  END LOOP;
  RETURN total;
END $$;
REVOKE ALL ON FUNCTION travel.validate_collection_rows(uuid,uuid,text,date,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.ticketing_write(subject text,aal text,correlation text,action_name text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  op uuid := (input->>'operationId')::uuid;
  fingerprint text := encode(sha256(convert_to(jsonb_build_array(action_name,requested,input-'operationId')::text,'UTF8')),'hex');
  prior audit.ticketing_events%ROWTYPE;
  w travel.ticket_documents%ROWTYPE;
  draft jsonb;
  document_kind text;
  party travel.ticket_parties%ROWTYPE;
  permission text;
  draft_permission text;
  prepared jsonb;
  command jsonb;
  digest text;
  receipt jsonb;
  approval_id uuid;
  nominee uuid;
  nominee_subject text;
  source_sale travel.ticket_documents%ROWTYPE;
  receiving_method text;
  validation_draft jsonb;
  allocation jsonb;
  tender_total numeric;
  previous_mapping jsonb;
  action_at timestamptz;
  journal uuid;
  updated_history jsonb;
  original travel.ticket_documents%ROWTYPE;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL
    OR op IS NULL OR coalesce(length(btrim(correlation)),0) NOT BETWEEN 1 AND 128
    OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  PERFORM accounting.lock_journal_company(t,c,true);
  SELECT * INTO prior FROM audit.ticketing_events WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
  IF prior.id IS NOT NULL AND prior.fingerprint<>fingerprint THEN
    RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505';
  END IF;

  IF action_name='receiving-account' THEN
    IF aal IS DISTINCT FROM 'aal2' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') THEN
      RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    SELECT e.new_values INTO previous_mapping FROM audit.financial_configuration_events e WHERE
      (e.tenant_id,e.company_id,e.actor_user_id,e.entity_type,e.new_values->>'operationId')=(t,c,actor,'receiving_account',op::text);
    IF FOUND THEN
      IF previous_mapping IS DISTINCT FROM input THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
      RETURN jsonb_build_object('id',input->>'accountId');
    END IF;
    SELECT travel.ticket_receiving_method(a,co.base_currency) INTO receiving_method
      FROM accounting.accounts a JOIN platform.companies co ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
      WHERE (a.tenant_id,a.company_id,a.id)=(t,c,(input->>'accountId')::uuid);
    IF receiving_method IS NULL OR (receiving_method<>'cash' AND (input->>'defaultCash')::boolean) THEN
      RAISE EXCEPTION 'TICKET_RECEIVING_ACCOUNT_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    SELECT to_jsonb(m) INTO previous_mapping FROM config.ticketing_cash_accounts m
      WHERE (m.tenant_id,m.company_id,m.account_id)=(t,c,(input->>'accountId')::uuid);
    IF previous_mapping IS NOT NULL AND (previous_mapping->>'effective_from')::date<>(input->>'effectiveFrom')::date THEN
      RAISE EXCEPTION 'TICKET_MAPPING_DATE_FIXED' USING ERRCODE='23514';
    END IF;
    IF (input->>'defaultCash')::boolean THEN
      UPDATE config.ticketing_cash_accounts SET default_cash=false WHERE tenant_id=t AND company_id=c AND default_cash;
    END IF;
    INSERT INTO config.ticketing_cash_accounts(id,tenant_id,company_id,account_id,method,effective_from,default_cash)
      VALUES(accounting.journal_uuid_v7(),t,c,(input->>'accountId')::uuid,receiving_method,(input->>'effectiveFrom')::date,(input->>'defaultCash')::boolean)
      ON CONFLICT(tenant_id,company_id,account_id) DO UPDATE SET default_cash=excluded.default_cash;
    INSERT INTO audit.financial_configuration_events(id,tenant_id,company_id,actor_user_id,actor_subject,entity_type,entity_id,action,previous_values,new_values,correlation_id)
      VALUES(accounting.journal_uuid_v7(),t,c,actor,subject,'receiving_account',input->>'accountId','configure',previous_mapping,input,correlation);
    RETURN jsonb_build_object('id',input->>'accountId');
  END IF;
  IF action_name IN ('party-create','party-edit','party-disable') THEN
    IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
    IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
      RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    IF prior.id IS NOT NULL THEN RETURN jsonb_build_object('id',prior.party_id); END IF;
    IF action_name='party-create' THEN
      INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days,credit_limit,phone)
        VALUES(accounting.journal_uuid_v7(),t,c,input->>'kind',input->>'code',input->>'name',
          (input->>'termsDays')::int,CASE WHEN input->>'creditLimit' IS NOT NULL THEN travel.ticket_amount(input->>'creditLimit',true) END,
          input->>'phone') RETURNING * INTO party;
    ELSE
      SELECT * INTO party FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,requested) FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
      IF action_name='party-edit' AND input->>'kind' IS DISTINCT FROM party.kind THEN
        RAISE EXCEPTION 'TICKET_PARTY_KIND_FIXED' USING ERRCODE='23514';
      END IF;
      IF action_name='party-edit' THEN
        UPDATE travel.ticket_parties SET code=input->>'code',name=input->>'name',terms_days=(input->>'termsDays')::int,
          credit_limit=CASE WHEN input->>'creditLimit' IS NOT NULL THEN travel.ticket_amount(input->>'creditLimit',true) END,
          phone=input->>'phone'
          WHERE (tenant_id,company_id,id)=(t,c,party.id);
      ELSE
        UPDATE travel.ticket_parties SET active=false WHERE (tenant_id,company_id,id)=(t,c,party.id);
      END IF;
    END IF;
    PERFORM travel.ticket_bump(t,c);
    INSERT INTO audit.ticketing_events(id,tenant_id,company_id,party_id,actor_id,action,correlation,operation_id,fingerprint)
      VALUES(accounting.journal_uuid_v7(),t,c,party.id,actor,action_name,correlation,op,fingerprint);
    RETURN jsonb_build_object('id',party.id);
  END IF;

  IF action_name='create' AND prior.id IS NULL THEN
    draft := input->'draft';
    document_kind := draft->>'kind';
  ELSE
    SELECT * INTO w FROM travel.ticket_documents
      WHERE (tenant_id,company_id,id)=(t,c,coalesce(prior.document_id,requested)) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF NOT travel.ticket_visible(w,subject) THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    document_kind := w.kind;
    SELECT r.draft INTO STRICT draft FROM travel.ticket_revisions r
      WHERE (tenant_id,company_id,document_id,revision)=(t,c,w.id,w.revision);
  END IF;
  IF document_kind IS NULL OR document_kind NOT IN ('sale','receipt','supplier_payment','supplier_correction') THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
  draft_permission := CASE WHEN document_kind='supplier_correction' THEN 'travel.ticketing.correct' WHEN document_kind='supplier_payment' THEN 'travel.ticketing.pay' WHEN document_kind='sale' THEN 'travel.ticketing.draft' ELSE 'travel.ticketing.collect' END;
  permission := CASE
    WHEN action_name='withdraw' AND actor=w.approved_by THEN 'travel.ticketing.approve'
    WHEN action_name='approve' OR (action_name='check' AND actor IS DISTINCT FROM w.prepared_by) THEN 'travel.ticketing.approve'
    WHEN action_name='post' THEN 'travel.ticketing.post' ELSE draft_permission END;
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,permission)
    OR ((document_kind IN ('supplier_payment','supplier_correction') OR (document_kind='sale' AND action_name<>'post')) AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF action_name IN ('approve','post') AND aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF action_name='approve' AND w.prepared_by=actor THEN
    RAISE EXCEPTION 'JOURNAL_SELF_APPROVAL' USING ERRCODE='42501';
  END IF;
  IF action_name='post' AND (w.executor_id IS DISTINCT FROM actor OR NOT travel.ticket_nominated(t,c,actor,subject,w.accounting_date)) THEN
    RAISE EXCEPTION 'JOURNAL_EXECUTOR_INELIGIBLE' USING ERRCODE='42501';
  END IF;
  IF prior.id IS NOT NULL THEN
    RETURN jsonb_strip_nulls(jsonb_build_object('id',w.id,
      'journalId',CASE WHEN action_name='post' THEN w.journal_id END,'replayed',true));
  END IF;
  IF action_name<>'create' AND w.version IS DISTINCT FROM (input->>'expectedVersion')::int THEN
    RAISE EXCEPTION 'WORKFLOW_VERSION_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF document_kind IN ('supplier_payment','supplier_correction') AND action_name IN ('create','revise','check','submit','approve','post') THEN
    validation_draft:=CASE WHEN action_name IN ('create','revise') THEN input->'draft' ELSE draft END;
    IF document_kind='supplier_correction' AND NOT EXISTS(SELECT 1 FROM travel.ticket_documents d WHERE
        (d.tenant_id,d.company_id,d.id,d.prepared_by)=(t,c,(validation_draft->>'originalPaymentId')::uuid,coalesce(w.prepared_by,actor))) THEN
      RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514';
    END IF;
    IF document_kind='supplier_payment' AND EXISTS(SELECT 1 FROM jsonb_array_elements(validation_draft->'allocations') l
      WHERE NOT EXISTS(SELECT 1 FROM finance.ticket_open_items i JOIN travel.ticket_documents d
        ON (d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.document_id)
        WHERE (i.tenant_id,i.company_id,i.id,d.prepared_by)=(t,c,(l->>'itemId')::uuid,coalesce(w.prepared_by,actor)))) THEN
      RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF document_kind='receipt' AND action_name IN ('create','revise','check','submit','approve','post') THEN
    validation_draft:=CASE WHEN action_name IN ('create','revise') THEN input->'draft' ELSE draft END;
    tender_total:=travel.validate_collection_rows(t,c,validation_draft->>'currency',(validation_draft->>'accountingDate')::date,validation_draft->'payments');
    IF tender_total IS DISTINCT FROM (SELECT sum(travel.ticket_amount(x->>'amount')) FROM jsonb_array_elements(validation_draft->'allocations') x) THEN
      RAISE EXCEPTION 'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED' USING ERRCODE='23514';
    END IF;
    FOR allocation IN SELECT value FROM jsonb_array_elements(validation_draft->'allocations') LOOP
      SELECT * INTO source_sale FROM travel.ticket_documents s WHERE (s.tenant_id,s.company_id,s.id,s.kind,s.status,s.customer_id,s.currency)=
        (t,c,(allocation->>'itemId')::uuid,'sale','posted',(validation_draft->>'customerId')::uuid,validation_draft->>'currency')
        AND s.accounting_date<=(validation_draft->>'accountingDate')::date
        AND s.prepared_by=coalesce(w.prepared_by,actor);
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514'; END IF;
      IF travel.ticket_amount(allocation->>'amount')>travel.ticket_remaining(t,c,source_sale.id,source_sale.amount,'infinity'::date) THEN
        RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514';
      END IF;
    END LOOP;
    source_sale:=NULL;
  END IF;
  IF action_name IN ('create','revise') THEN
    draft := input->'draft';
    IF document_kind IS DISTINCT FROM draft->>'kind' OR draft->>'accountingDate' IS NULL OR (document_kind<>'supplier_correction' AND draft->>'businessDate' IS NULL) THEN
      RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
    END IF;
    IF document_kind='supplier_correction' THEN
      SELECT * INTO original FROM travel.ticket_documents o WHERE
        (o.tenant_id,o.company_id,o.id,o.kind,o.status)=(t,c,(draft->>'originalPaymentId')::uuid,'supplier_payment','posted');
      IF NOT FOUND OR (action_name='revise' AND w.original_payment_id IS DISTINCT FROM original.id)
        OR draft - ARRAY['kind','originalPaymentId','accountingDate','backdateReason','reason','evidenceReference','mode','allocations'] <> '{}'::jsonb THEN
        RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF document_kind='supplier_payment' THEN
      IF draft ? 'customerId' OR NOT EXISTS (SELECT 1 FROM travel.ticket_parties p
        WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid) AND p.kind='supplier') THEN
        RAISE EXCEPTION 'TICKET_SUPPLIER_INELIGIBLE' USING ERRCODE='23514';
      END IF;
    ELSE
    PERFORM 1 FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'customerId')::uuid)
      AND p.kind IN ('agent','direct') AND (p.active OR document_kind='receipt');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_CUSTOMER_INELIGIBLE' USING ERRCODE='23514'; END IF;
    END IF;
    IF document_kind='sale' AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE
      (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid) AND p.kind='supplier' AND p.active) THEN
      RAISE EXCEPTION 'TICKET_SUPPLIER_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    IF input ? 'collectionPlan' THEN
      IF document_kind<>'sale' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect') THEN
        RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
      END IF;
      IF travel.validate_collection_rows(t,c,draft->>'currency',(draft->>'accountingDate')::date,input->'collectionPlan'->'payments')
        >(SELECT sum(travel.ticket_amount(x->>'sell')) FROM jsonb_array_elements(draft->'lines') x) THEN
        RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514';
      END IF;
    END IF;
    IF input ? 'planSource' THEN
      IF document_kind<>'receipt' OR action_name<>'create' THEN RAISE EXCEPTION 'TICKET_PLAN_STALE' USING ERRCODE='23514'; END IF;
      SELECT s.* INTO source_sale FROM travel.ticket_documents s JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(s.tenant_id,s.company_id,s.id,s.revision)
        WHERE (s.tenant_id,s.company_id,s.id,s.revision,s.kind,s.status,s.customer_id,s.currency,s.prepared_by)=
        (t,c,(input->'planSource'->>'saleId')::uuid,(input->'planSource'->>'revision')::int,'sale','posted',(validation_draft->>'customerId')::uuid,validation_draft->>'currency',actor)
        AND r.collection_plan IS NOT NULL AND s.amount=travel.ticket_remaining(t,c,s.id,s.amount,'infinity'::date)
        AND NOT EXISTS(SELECT 1 FROM travel.ticket_documents used WHERE (used.tenant_id,used.company_id,used.plan_sale_id,used.plan_revision)=(t,c,s.id,s.revision));
      IF source_sale.id IS NULL OR jsonb_array_length(draft->'allocations')<>1 OR (draft->'allocations'->0->>'itemId')::uuid IS DISTINCT FROM source_sale.id THEN
        RAISE EXCEPTION 'TICKET_PLAN_STALE' USING ERRCODE='23514';
      END IF;
    END IF;
    IF action_name='create' THEN
      INSERT INTO travel.ticket_documents(id,tenant_id,company_id,kind,original_payment_id,customer_id,supplier_id,accounting_date,currency,prepared_by,prepared_subject,plan_sale_id,plan_revision,payable_item_id)
        VALUES(accounting.journal_uuid_v7(),t,c,document_kind,original.id,(draft->>'customerId')::uuid,CASE WHEN document_kind='supplier_correction' THEN original.supplier_id WHEN document_kind='supplier_payment' THEN (draft->>'supplierId')::uuid END,(draft->>'accountingDate')::date,
          coalesce(original.currency::text,draft->>'currency'),actor,subject,source_sale.id,source_sale.revision,CASE WHEN document_kind='sale' THEN accounting.journal_uuid_v7() END)
        RETURNING * INTO w;
    ELSE
      IF w.status<>'draft' OR w.prepared_by<>actor THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
      UPDATE travel.ticket_documents SET customer_id=(draft->>'customerId')::uuid,supplier_id=CASE WHEN document_kind='supplier_correction' THEN original.supplier_id WHEN document_kind='supplier_payment' THEN (draft->>'supplierId')::uuid END,accounting_date=(draft->>'accountingDate')::date,
        currency=coalesce(original.currency::text,draft->>'currency'),version=version+1,revision=revision+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    END IF;
    INSERT INTO travel.ticket_revisions(id,tenant_id,company_id,document_id,revision,draft,collection_plan,account_labels)
      VALUES(accounting.journal_uuid_v7(),t,c,w.id,w.revision,draft,input->'collectionPlan',
        (SELECT jsonb_object_agg(a.id,a.code||' · '||a.name) FROM jsonb_array_elements(draft->'payments') l JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(l->>'accountId')::uuid)));
  ELSIF action_name='withdraw' THEN
    IF document_kind NOT IN ('supplier_payment','supplier_correction') OR w.status NOT IN ('submitted','approved')
      OR (actor<>w.prepared_by AND actor IS DISTINCT FROM w.approved_by)
      OR (w.status='approved' AND aal IS DISTINCT FROM 'aal2') THEN
      RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    UPDATE travel.ticket_documents SET status='draft',version=version+1,review=NULL,review_digest=NULL,
      authorization_id=NULL,expires_at=NULL,approved_by=NULL,approved_subject=NULL,executor_id=NULL
      WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
  ELSIF action_name='cancel' THEN
    IF w.prepared_by<>actor OR w.status NOT IN ('draft','submitted','approved') THEN
      RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    IF w.status='approved' AND aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
    UPDATE travel.ticket_documents SET status='cancelled',version=version+1,
      authorization_id=NULL,expires_at=NULL,approved_by=NULL,approved_subject=NULL,executor_id=NULL
      WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
  ELSE
    IF NOT (CASE action_name
      WHEN 'check' THEN (w.status='draft' AND w.prepared_by=actor) OR (w.status='submitted' AND w.prepared_by<>actor)
      WHEN 'submit' THEN w.status='draft' AND w.prepared_by=actor
      WHEN 'approve' THEN w.status='submitted' AND w.prepared_by<>actor
      WHEN 'post' THEN w.status='approved' AND w.expires_at>clock_timestamp()
      ELSE false END) THEN
      RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    prepared := travel.ticket_prepare(w,draft);
    command := prepared->'command';
    digest := encode(sha256(convert_to((jsonb_build_array(draft,command,prepared->>'effectHash') || CASE WHEN w.kind='supplier_correction' THEN jsonb_build_array(w.tenant_id,w.company_id,w.supplier_id,w.currency,(SELECT journal_id FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,w.original_payment_id))) ELSE '[]'::jsonb END)::text,'UTF8')),'hex');
    IF action_name='check' THEN
      updated_history := prepared->'effect';
      UPDATE travel.ticket_documents SET review=updated_history,review_digest=digest
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    ELSIF action_name='submit' THEN
      UPDATE travel.ticket_documents SET status='submitted',version=version+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    ELSIF action_name IN ('approve','post') THEN
      IF w.review_digest IS DISTINCT FROM digest
        OR (action_name='approve' AND input->>'digest' IS DISTINCT FROM digest) THEN
        RAISE EXCEPTION 'JOURNAL_REVIEW_STALE' USING ERRCODE='23514';
      END IF;
      IF NOT accounting.workflow_actor_has(t,c,w.prepared_by,w.prepared_subject,draft_permission)
        OR (w.kind IN ('sale','supplier_payment','supplier_correction') AND NOT accounting.workflow_actor_has(t,c,w.prepared_by,w.prepared_subject,'travel.ticketing.cost')) THEN
        RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
      END IF;
      IF action_name='approve' THEN
        IF input->>'executor'='preparer' THEN nominee:=w.prepared_by; nominee_subject:=w.prepared_subject;
        ELSIF input->>'executor'='approver' THEN nominee:=actor; nominee_subject:=subject;
        ELSE RAISE EXCEPTION 'JOURNAL_EXECUTOR_INELIGIBLE' USING ERRCODE='42501'; END IF;
        IF NOT travel.ticket_nominated(t,c,nominee,nominee_subject,w.accounting_date) THEN
          RAISE EXCEPTION 'JOURNAL_EXECUTOR_INELIGIBLE' USING ERRCODE='42501';
        END IF;
        action_at := clock_timestamp();
        approval_id := accounting.journal_uuid_v7();
        INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
          evidence_ref,request_hash,effect_hash,approved_at,expires_at)
        VALUES(approval_id,t,c,w.prepared_by,actor,nominee,'ticket-review:'||w.id||':'||w.revision,
          accounting.journal_request_hash(command),prepared->>'effectHash',action_at,action_at+interval '24 hours');
        UPDATE travel.ticket_documents SET status='approved',version=version+1,authorization_id=approval_id,
          approved_by=actor,approved_subject=subject,executor_id=nominee,expires_at=action_at+interval '24 hours'
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      ELSE
        PERFORM set_config('app.verified_aal',aal,true);
        UPDATE travel.ticket_documents SET status='posting' WHERE (tenant_id,company_id,id)=(t,c,w.id);
        IF document_kind='sale' THEN
          INSERT INTO travel.issued_ticket_occurrences(id,tenant_id,company_id,document_id,revision,line_number,issuer,ticket_number)
            SELECT accounting.journal_uuid_v7(),t,c,w.id,w.revision,position,item->>'issuer',item->>'ticketNumber'
            FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS x(item,position);
          INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,accounting_date,due_date,amount)
            SELECT w.id,t,c,w.id,w.customer_id,'receivable',(prepared->>'arPurpose')::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->0->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'amount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
            UNION ALL
            SELECT w.payable_item_id,t,c,w.id,p.id,'payable','trade_payables'::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->3->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'supplierAmount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid);
        ELSIF document_kind='supplier_correction' THEN
          INSERT INTO finance.ticket_supplier_corrections(id,tenant_id,company_id,document_id,allocation_id,accounting_date,amount)
            SELECT accounting.journal_uuid_v7(),t,c,w.id,(a->>'allocationId')::uuid,w.accounting_date,travel.ticket_amount(a->>'amount')
            FROM jsonb_array_elements(draft->'allocations') a ORDER BY a->>'allocationId';
        ELSIF document_kind='supplier_payment' THEN
          INSERT INTO finance.ticket_supplier_allocations(id,tenant_id,company_id,document_id,item_id,accounting_date,amount)
            SELECT accounting.journal_uuid_v7(),t,c,w.id,(a->>'itemId')::uuid,w.accounting_date,travel.ticket_amount(a->>'amount')
            FROM jsonb_array_elements(draft->'allocations') AS x(a) ORDER BY a->>'itemId';
        ELSE
          INSERT INTO finance.ticket_receipt_payments(id,tenant_id,company_id,document_id,line_number,method,
            account_id,currency,amount,value_date,reference)
            SELECT accounting.journal_uuid_v7(),t,c,w.id,position,p->>'method',(p->>'accountId')::uuid,w.currency,
              travel.ticket_amount(p->>'amount'),(p->>'valueDate')::date,p->>'reference'
            FROM jsonb_array_elements(draft->'payments') WITH ORDINALITY AS x(p,position);
          INSERT INTO finance.ticket_receipt_allocations(id,tenant_id,company_id,document_id,item_id,accounting_date,amount)
            SELECT accounting.journal_uuid_v7(),t,c,w.id,(a->>'itemId')::uuid,w.accounting_date,travel.ticket_amount(a->>'amount')
            FROM jsonb_array_elements(draft->'allocations') AS x(a) ORDER BY a->>'itemId';
        END IF;
        command := command||jsonb_build_object('approvalId',w.authorization_id);
        receipt := accounting.post_journal(subject,correlation,command);
        journal := (receipt->>'journalId')::uuid;
        UPDATE travel.ticket_documents SET status='posted',version=version+1,journal_id=journal,
          document_number=(CASE WHEN document_kind='supplier_correction' THEN 'SC-' WHEN document_kind='supplier_payment' THEN 'SP-' WHEN document_kind='sale' THEN 'TS-' ELSE 'RV-' END)||(receipt->>'journalNumber'),
          amount=(prepared->>'amount')::numeric,supplier_amount=(prepared->>'supplierAmount')::numeric,
          ticket_count=(prepared->>'ticketCount')::int
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
        PERFORM travel.ticket_bump(t,c);
      END IF;
    END IF;
  END IF;
  INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
    VALUES(accounting.journal_uuid_v7(),t,c,w.id,actor,action_name,correlation,op,fingerprint,updated_history);
  RETURN jsonb_strip_nulls(jsonb_build_object('id',w.id,'journalId',w.journal_id,
    'receipt',receipt,'command',CASE WHEN receipt IS NOT NULL THEN command END));
END $$;

CREATE OR REPLACE FUNCTION travel.sale_receipt_register(subject text, filters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  requested_page integer := coalesce((filters->>'page')::integer,1);
  page_size integer := coalesce((filters->>'pageSize')::integer,50);
  start_day date := (filters->>'from')::date;
  end_day date := (filters->>'to')::date;
  can_cost boolean;
  can_contact boolean;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  can_cost := accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost');
  can_contact := accounting.workflow_actor_has(tenant,company,actor,subject,'travel.master.read');
  IF filters->>'phone' IS NOT NULL AND NOT can_contact THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF page_size NOT IN (25,50,100) OR requested_page NOT BETWEEN 1 AND 99999
     OR (start_day IS NULL)<>(end_day IS NULL)
     OR (start_day IS NOT NULL AND (end_day<start_day OR end_day-start_day>365)) THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;

  RETURN (
    WITH matched AS MATERIALIZED (
      SELECT d.id,d.accounting_date,d.version
      FROM travel.ticket_documents d
      JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
      WHERE (d.tenant_id,d.company_id,d.kind)=(tenant,company,'sale')
        AND travel.ticket_visible(d,subject)
        AND (start_day IS NULL OR d.accounting_date BETWEEN start_day AND end_day)
        AND (filters->>'customerId' IS NULL OR d.customer_id=(filters->>'customerId')::uuid)
        AND (filters->>'status' IS NULL OR d.status=filters->>'status')
        AND (filters->>'preparer' IS NULL OR d.prepared_by=actor)
        AND (filters->>'sector' IS NULL OR strpos(lower(r.draft->>'sector'),lower(filters->>'sector'))>0)
        AND (filters->>'source' IS NULL OR strpos(lower(r.draft->>'purchaseSource'),lower(filters->>'source'))>0)
        AND (filters->>'pnr' IS NULL OR strpos(lower(r.draft->>'pnr'),lower(filters->>'pnr'))>0)
        AND (filters->>'phone' IS NULL OR strpos(
          regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'),regexp_replace(filters->>'phone','[^0-9]','','g'))>0)
        AND (filters->>'carrier' IS NULL AND filters->>'flight' IS NULL
          AND filters->>'ticket' IS NULL AND filters->>'category' IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(r.draft->'lines') ticket
            WHERE (filters->>'carrier' IS NULL OR ticket->>'carrier'=upper(filters->>'carrier'))
              AND (filters->>'flight' IS NULL OR strpos(lower(ticket->>'flight'),lower(filters->>'flight'))>0)
              AND (filters->>'ticket' IS NULL OR strpos(ticket->>'ticketNumber',filters->>'ticket')>0)
              AND (filters->>'category' IS NULL OR ticket->>'category'=filters->>'category')
          ))
    ), pagination AS (
      SELECT count(*) AS total, least(requested_page,greatest(1,(count(*)+page_size-1)/page_size)) AS page
      FROM matched
    ), selected AS MATERIALIZED (
      SELECT id,accounting_date FROM matched ORDER BY CASE WHEN filters->>'sort'='oldest' THEN accounting_date END ASC,accounting_date DESC,
         CASE WHEN filters->>'sort'='oldest' THEN id END ASC,id DESC
      OFFSET (SELECT (page-1)*page_size FROM pagination) LIMIT page_size
    ), page_drafts AS MATERIALIZED (
      SELECT d AS document,r.draft,p.name,p.phone
      FROM selected s
      JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(tenant,company,s.id)
      JOIN travel.ticket_revisions r
        ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
    ), authors AS MATERIALIZED (
      SELECT preparer_id,preparer_subject,
        CASE WHEN identity->'user'->>'id'=preparer_id::text THEN identity->'user'->>'displayName' END AS name
      FROM (
        SELECT DISTINCT (document).prepared_by AS preparer_id,(document).prepared_subject AS preparer_subject
        FROM page_drafts
      ) unique_author
      CROSS JOIN LATERAL platform.resolve_user_memberships('supabase',preparer_subject) identity
    ), register_rows AS (
      SELECT (p.document).accounting_date AS entry_date,(p.document).id AS id,jsonb_build_object(
        'id',(p.document).id,'currency',(p.document).currency,'documentNumber',(p.document).document_number,
        'accountingDate',(p.document).accounting_date,'customer',p.name,'contactPhone',CASE WHEN can_contact THEN p.phone END,
        'sector',p.draft->>'sector','source',p.draft->>'purchaseSource','pnr',p.draft->>'pnr',
        'status',(p.document).status,'preparedBy',a.name,'selling',lines.selling,
        'cost',lines.cost,'collected',((p.document).amount-balance.value)::text,'outstanding',balance.value::text,
        'tickets',lines.tickets
      ) AS details
      FROM page_drafts p
      LEFT JOIN authors a ON (a.preparer_id,a.preparer_subject)=((p.document).prepared_by,(p.document).prepared_subject)
      CROSS JOIN LATERAL (
        SELECT CASE WHEN (p.document).status='posted'
          THEN travel.ticket_remaining(tenant,company,(p.document).id,(p.document).amount,'infinity'::date) END AS value
      ) balance
      CROSS JOIN LATERAL (
        SELECT sum((item->>'sell')::numeric(20,4))::text AS selling,
          CASE WHEN can_cost THEN sum((item->>'cost')::numeric(20,4))::text END AS cost,
          jsonb_agg(jsonb_build_object('number',item->>'ticketNumber','category',item->>'category',
            'carrier',item->>'carrier','flight',item->>'flight','sell',item->>'sell',
            'cost',CASE WHEN can_cost THEN item->>'cost' END) ORDER BY position) AS tickets
        FROM jsonb_array_elements(p.draft->'lines') WITH ORDINALITY AS line(item,position)
      ) lines
    )
    SELECT jsonb_build_object('snapshot',md5(jsonb_build_array(tenant,company,actor,can_cost,can_contact,(SELECT version FROM finance.ticketing_report_versions WHERE tenant_id=tenant AND company_id=company),(SELECT array_agg(md5(id::text||':'||version::text) ORDER BY id) FROM matched))::text),'total',total,'page',page,'pageSize',page_size,
      'savedOutsideFilters',(SELECT d.id FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.kind,d.id)=(tenant,company,'sale',(filters->>'focusId')::uuid) AND travel.ticket_visible(d,subject) AND NOT EXISTS(SELECT 1 FROM matched x WHERE x.id=d.id)),
      'items',(SELECT coalesce(jsonb_agg(details ORDER BY CASE WHEN filters->>'sort'='oldest' THEN entry_date END ASC,entry_date DESC, CASE WHEN filters->>'sort'='oldest' THEN id END ASC,id DESC),'[]'::jsonb) FROM register_rows))
    FROM pagination
  );
END $$;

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
      'accounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'method',m.method,'effectiveFrom',greatest(m.effective_from,a.effective_from),'effectiveTo',a.effective_to,'mappingFrom',m.effective_from,'defaultCash',m.default_cash)
        ORDER BY a.code,a.id),'[]'::jsonb)
        FROM config.ticketing_cash_accounts m JOIN accounting.accounts a
        ON (a.tenant_id,a.company_id,a.id)=(m.tenant_id,m.company_id,m.account_id)
        WHERE (m.tenant_id,m.company_id)=(t,c) AND travel.ticket_receiving_method(a,company.base_currency)=m.method AND a.status='active'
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
      WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,requested) AND s.prepared_by=actor AND i.kind='payable' AND s.status='posted'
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
        WHERE d.prepared_by=actor AND b.party_id=party.id AND b.kind='receivable' AND b.remaining>0 ORDER BY b.due_date,b.id LIMIT 250) i);
  ELSIF view_name='documents' THEN
    search_text:=lower(coalesce(input->>'search',''));
    RETURN (WITH items AS (
      SELECT d AS item,d.id FROM travel.ticket_documents d
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,coalesce(d.customer_id,d.supplier_id))
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id)=(t,c)
      AND travel.ticket_visible(d,subject)
      AND (d.kind NOT IN ('supplier_payment','supplier_correction') OR can_cost)
      AND (input->>'kind' IS NULL OR d.kind=input->>'kind')
      AND (input->>'cursor' IS NULL OR d.id<(input->>'cursor')::uuid)
      AND (input->>'from' IS NULL OR d.accounting_date>=(input->>'from')::date)
      AND (input->>'to' IS NULL OR d.accounting_date<=(input->>'to')::date)
      AND (search_text='' OR strpos(lower(concat_ws(' ',p.name,p.code,CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN p.phone END,d.document_number,r.draft->>'pnr',
        r.draft->>'purchaseSource',r.draft->>'sector',d.status,d.prepared_by::text)),search_text)>0
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.draft->'lines','[]')) line
           WHERE strpos(lower(concat_ws(' ',line->>'ticketNumber',line->>'carrier',line->>'flight',line->>'passenger')),search_text)>0))
      ORDER BY d.id DESC LIMIT 51)
      SELECT jsonb_build_object('items',coalesce(jsonb_agg(travel.ticket_document_view(i.item,can_cost) ORDER BY i.id DESC),'[]'::jsonb),
        'nextCursor',CASE WHEN (SELECT count(*) FROM items)>50 THEN (SELECT id FROM items ORDER BY id DESC OFFSET 49 LIMIT 1) END)
      FROM (SELECT * FROM items ORDER BY id DESC LIMIT 50) i);
  ELSIF view_name='document' THEN
    SELECT * INTO w FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,requested) AND travel.ticket_visible(d,subject);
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
        WHERE (a.tenant_id,a.company_id,a.document_id)=(t,c,w.id) AND travel.ticket_visible(sale,subject)) ELSE '[]'::jsonb END,
      'corrections',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'number',d.document_number,'date',d.accounting_date,'status',d.status,'amount',d.amount::text) ORDER BY d.accounting_date,d.id),'[]'::jsonb)
        FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.original_payment_id)=(t,c,w.id) AND travel.ticket_visible(d,subject)),
      'allocationLabels',CASE WHEN w.kind='receipt' THEN (SELECT coalesce(jsonb_object_agg(sale.id,sale.document_number),'{}'::jsonb)
        FROM jsonb_array_elements(draft->'allocations') a JOIN travel.ticket_documents sale ON
          (sale.tenant_id,sale.company_id,sale.id,sale.kind)=(t,c,(a->>'itemId')::uuid,'sale')
        WHERE travel.ticket_visible(sale,subject)) ELSE '{}'::jsonb END,
      'allocationSources',CASE WHEN w.kind='supplier_payment' THEN (SELECT coalesce(jsonb_object_agg(i.id,i.document_id),'{}'::jsonb)
        FROM finance.ticket_open_items i JOIN jsonb_array_elements(draft->'allocations') a ON i.id=(a->>'itemId')::uuid
        WHERE (i.tenant_id,i.company_id,i.party_id,i.kind)=(t,c,w.supplier_id,'payable') AND EXISTS(SELECT 1 FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,i.document_id) AND travel.ticket_visible(d,subject))) ELSE '{}'::jsonb END,
      'accountLabels',(SELECT r.account_labels FROM travel.ticket_revisions r WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)),
      'collectionPlan',(SELECT r.collection_plan || jsonb_build_object('voucherId',
        (SELECT v.id FROM travel.ticket_documents v WHERE (v.tenant_id,v.company_id,v.plan_sale_id,v.plan_revision)=(t,c,w.id,w.revision) AND travel.ticket_visible(v,subject)))
        FROM travel.ticket_revisions r WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
          AND w.prepared_by=actor AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect')),
      'paymentHistory',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'reference',v.document_number,'date',a.accounting_date,'amount',a.amount::text)
        ORDER BY a.accounting_date,v.id),'[]'::jsonb) FROM finance.ticket_receipt_allocations a
        JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
        WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND travel.ticket_visible(v,subject)),
      'terms',CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN travel.ticket_party_view(party,today) END,'executorChoices',choices,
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

CREATE OR REPLACE FUNCTION travel.ticket_compare(subject text, mode text, from_date date, to_date date, selected_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  output jsonb;
  row_count integer;
  base_currency text;
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.cost') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF from_date IS NULL OR to_date IS NULL OR to_date < from_date OR to_date - from_date > 365
    OR mode IS NULL OR mode NOT IN ('sources','rows')
    OR (selected_source IS NOT NULL AND length(selected_source) NOT BETWEEN 8 AND 87) THEN
    RAISE EXCEPTION 'TICKET_COMPARE_FILTER_INVALID' USING ERRCODE='23514';
  END IF;

  IF mode = 'sources' THEN
    SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('key',s.key,'label',s.label)
      ORDER BY lower(s.label),s.key),'[]'::jsonb) INTO row_count,output
    FROM (
      SELECT id_key AS key, label
      FROM (
        SELECT 'master:'||m.id AS id_key, m.code||' · '||m.name AS label
        FROM travel.ticket_master_entries m
        WHERE (m.tenant_id,m.company_id,m.kind)=(tenant,company,'source')
        UNION ALL
        SELECT DISTINCT 'legacy:'||(r.draft->>'purchaseSource'),(r.draft->>'purchaseSource')||' · legacy'
        FROM travel.ticket_documents d
        JOIN travel.ticket_revisions r
          ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
        WHERE (d.tenant_id,d.company_id,d.status,d.kind)=(tenant,company,'posted','sale')
          AND travel.ticket_visible(d,subject) AND d.accounting_date BETWEEN from_date AND to_date
          AND r.draft->>'sourceId' IS NULL AND r.draft->>'purchaseSource' IS NOT NULL
      ) choices LIMIT 1501
    ) s;
    IF row_count>1500 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_SOURCES' USING ERRCODE='23514'; END IF;
    RETURN output;
  END IF;

  SELECT c.base_currency::text INTO STRICT base_currency FROM platform.companies c
    WHERE (c.tenant_id,c.id)=(tenant,company);
  SELECT count(*),coalesce(jsonb_agg(row_data ORDER BY ticket_number,issuer,occurrence_id),'[]'::jsonb)
    INTO row_count,output
  FROM (
    SELECT o.ticket_number,o.issuer,o.id AS occurrence_id,jsonb_build_object(
      'id',o.id,'documentId',d.id,'receiptNumber',d.document_number,'date',d.accounting_date,
      'ticketNumber',o.ticket_number,'issuer',o.issuer,'source',r.draft->>'purchaseSource',
      'currency',d.currency,'cost',(r.draft->'lines'->(o.line_number-1)->>'cost')::numeric(20,4)::text
    ) AS row_data
    FROM travel.ticket_documents d
    JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
    JOIN travel.issued_ticket_occurrences o
      ON (o.tenant_id,o.company_id,o.document_id,o.revision)=(r.tenant_id,r.company_id,r.document_id,r.revision)
    WHERE (d.tenant_id,d.company_id,d.status,d.kind)=(tenant,company,'posted','sale')
      AND travel.ticket_visible(d,subject) AND d.accounting_date BETWEEN from_date AND to_date
      AND (selected_source IS NULL OR selected_source=coalesce(
        'master:'||(r.draft->>'sourceId'),'legacy:'||(r.draft->>'purchaseSource')))
    LIMIT 5001
  ) rows;
  IF row_count>5000 THEN RAISE EXCEPTION 'TICKET_COMPARE_TOO_MANY_ROWS' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('currency',base_currency,'rows',output);
END $$;

CREATE OR REPLACE FUNCTION travel.ticket_refund(subject text, correlation text, action_name text, requested uuid, input jsonb)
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
        AND EXISTS (SELECT 1 FROM travel.ticket_refund_revisions first_rev WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.refund_id,first_rev.revision,first_rev.actor_id)=(tenant,company,r.refund_id,1,actor))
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
      WHERE (sale.tenant_id,sale.company_id,sale.kind,sale.status)=(tenant,company,'sale','posted') AND sale.prepared_by=actor
        AND (search_text='' OR strpos(lower(concat_ws(' ',sale.document_number,r.draft->>'pnr')),search_text)>0)
      ORDER BY sale.id DESC LIMIT 25
    ) page);
  ELSIF action_name='source' THEN
    RETURN (SELECT jsonb_build_object('id',sale.id,'number',sale.document_number,
      'issueDate',r.draft->>'businessDate','travelDate',r.draft->>'travelDate',
      'customer',p.name,'customerKind',p.kind,'pnr',r.draft->>'pnr','source',r.draft->>'purchaseSource',
      'route',r.draft->>'route','sector',r.draft->>'sector','currency',sale.currency,
      'creditLimit',CASE WHEN accounting.workflow_actor_has(tenant,company,actor,subject,'travel.master.read')
        THEN p.credit_limit::text END,'tickets',(
        SELECT jsonb_agg(jsonb_build_object('line',line_no,'number',line->>'ticketNumber',
          'issuer',line->>'issuer','carrier',line->>'carrier','passenger',line->>'passenger',
          'sell',line->>'sell','cost',line->>'cost','tax',line->>'supplierTax') ORDER BY line_no)
        FROM jsonb_array_elements(r.draft->'lines') WITH ORDINALITY AS ticket(line,line_no)
      ))
      FROM travel.ticket_documents sale
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=
        (sale.tenant_id,sale.company_id,sale.id,sale.revision)
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(sale.tenant_id,sale.company_id,sale.customer_id)
      WHERE (sale.tenant_id,sale.company_id,sale.id,sale.kind,sale.status)=(tenant,company,requested,'sale','posted') AND sale.prepared_by=actor);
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
    WHERE (r.tenant_id,r.company_id,r.refund_id)=(tenant,company,requested) AND EXISTS (SELECT 1 FROM travel.ticket_refund_revisions first_rev WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.refund_id,first_rev.revision,first_rev.actor_id)=(tenant,company,r.refund_id,1,actor)) ORDER BY r.revision DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    RETURN travel.ticket_refund_record(saved);
  END IF;

  IF action_name NOT IN ('save','discard','operation') OR current_setting('transaction_isolation')<>'read committed'
    OR NOT accounting.workflow_actor_has(tenant,company,actor,subject,'travel.ticketing.draft') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  PERFORM accounting.lock_journal_company(tenant,company,action_name<>'operation');
  IF action_name='operation' THEN operation_key := requested; END IF;
  SELECT * INTO saved FROM travel.ticket_refund_revisions r
  WHERE (r.tenant_id,r.company_id,r.actor_id,r.operation_id)=(tenant,company,actor,operation_key);
  IF action_name='operation' THEN
    IF NOT FOUND THEN RETURN jsonb_build_object('outcome','absent'); END IF;
    RETURN jsonb_build_object('outcome','committed','id',saved.refund_id);
  END IF;
  IF operation_key IS NULL OR coalesce(length(btrim(correlation)),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'TICKET_REFUND_INVALID' USING ERRCODE='23514';
  END IF;
  IF saved.id IS NOT NULL THEN
    IF (saved.status='discarded')<>(action_name='discard')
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
    WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status)=(tenant,company,chosen_sale,'sale','posted') AND d.prepared_by=actor;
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
    ) existing WHERE status='draft' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(existing.draft->'tickets') previous
      JOIN jsonb_array_elements(proposed->'tickets') current_line ON current_line=previous
    )) THEN RAISE EXCEPTION 'TICKET_REFUND_DUPLICATE' USING ERRCODE='23505'; END IF;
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
    id,tenant_id,company_id,refund_id,sale_id,revision,status,draft,actor_id,operation_id,correlation
  ) VALUES (
    saved.id,tenant,company,coalesce(requested,saved.id),chosen_sale,coalesce(expected_version,0)+1,
    CASE WHEN action_name='discard' THEN 'discarded' ELSE 'draft' END,proposed,actor,operation_key,correlation
  ) RETURNING * INTO saved;
  RETURN jsonb_build_object('id',saved.refund_id);
END $$;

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
      'cost',CASE WHEN jsonb_array_length(r.draft->'tickets')=1
        THEN (r.draft->'supplier'->>'amount')::numeric(20,4)::text END,
      'amountIssue',CASE WHEN r.draft->'supplier'->>'amount' IS NULL THEN 'missing'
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
    WHERE (r.tenant_id,r.company_id,r.status)=(tenant,company,'draft')
      AND EXISTS (SELECT 1 FROM travel.ticket_refund_revisions first_rev WHERE (first_rev.tenant_id,first_rev.company_id,first_rev.refund_id,first_rev.revision,first_rev.actor_id)=(tenant,company,r.refund_id,1,actor)) AND sale.prepared_by=actor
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

CREATE OR REPLACE FUNCTION travel.commercial_voucher(subject text, correlation text, mode text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  doc uuid := coalesce(input->>'documentId',input->>'id')::uuid;
  operation uuid := (input->>'operationId')::uuid;
  draft jsonb := input->'draft';
  doc_kind text := coalesce(draft->>'kind',input->>'kind');
  previous travel.commercial_voucher_revisions%ROWTYPE;
  replay travel.commercial_voucher_revisions%ROWTYPE;
  seq integer;
  details jsonb;
  label text;
  doc_status text := 'draft';
  currency text;
  minor_units integer;
  nights integer;
  sector_label text;
  carrier_label text;
  gross numeric := 0;
  tax numeric := 0;
  discount numeric := 0;
  advance numeric := 0;
  net numeric;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF mode='list' THEN
    RETURN (
      WITH latest AS (
        SELECT DISTINCT ON (document_id) document_id,summary,r.draft AS latest_draft
        FROM travel.commercial_voucher_revisions r
        WHERE EXISTS (SELECT 1 FROM travel.commercial_voucher_revisions maker WHERE (maker.tenant_id,maker.company_id,maker.document_id,maker.revision,maker.actor_id)=(t,c,r.document_id,1,actor)) AND tenant_id=t AND company_id=c AND kind=doc_kind
          AND ((input->>'cursor') IS NULL OR document_id < (input->>'cursor')::uuid)
        ORDER BY document_id DESC,revision DESC
      ), matches AS (
        SELECT document_id,summary,row_number() OVER (ORDER BY document_id DESC) AS position
        FROM latest WHERE strpos(lower((summary->>'number')||' '||(summary->>'title')),
          coalesce(lower(input->>'search'),''))>0
          AND (input->>'from' IS NULL OR summary->>'date'>=input->>'from')
          AND (input->>'to' IS NULL OR summary->>'date'<=input->>'to')
          AND (input->>'sectorId' IS NULL OR latest_draft->>'sectorId'=input->>'sectorId')
          AND (input->>'carrierId' IS NULL OR latest_draft->>'carrierId'=input->>'carrierId')
        ORDER BY document_id DESC LIMIT 26
      )
      SELECT jsonb_build_object('items',coalesce(jsonb_agg(summary ORDER BY position) FILTER (WHERE position<=25),'[]'),
        'nextCursor',CASE WHEN count(*)>25 THEN (array_agg(document_id ORDER BY position))[25] END)
      FROM matches
    );
  ELSIF mode='detail' THEN
    RETURN (SELECT summary||jsonb_build_object('draft',r.draft)
      FROM travel.commercial_voucher_revisions r WHERE (tenant_id,company_id,document_id)=(t,c,doc) AND EXISTS (SELECT 1 FROM travel.commercial_voucher_revisions maker WHERE (maker.tenant_id,maker.company_id,maker.document_id,maker.revision,maker.actor_id)=(t,c,r.document_id,1,actor))
      ORDER BY revision DESC LIMIT 1);
  END IF;
  IF mode IS DISTINCT FROM 'save'
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF operation IS NULL OR jsonb_typeof(draft) IS DISTINCT FROM 'object'
    OR NOT coalesce((draft->>'entryDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',false)
    OR coalesce(length(correlation),0) NOT BETWEEN 1 AND 128
    OR doc_kind IS NULL OR doc_kind NOT IN ('hotel','incentive','quotation','tax-invoice')
    OR current_setting('transaction_isolation') <> 'read committed'
    THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('commercial-voucher:'||t||':'||c,0));
  SELECT * INTO replay FROM travel.commercial_voucher_revisions
    WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,operation);
  IF FOUND THEN
    IF replay.draft<>draft OR (doc IS NOT NULL AND (replay.document_id<>doc OR replay.revision<>(input->>'expectedRevision')::int+1))
      OR (doc IS NULL AND replay.revision<>1)
      THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN replay.summary||jsonb_build_object('draft',replay.draft);
  END IF;
  IF doc IS NULL THEN doc:=accounting.journal_uuid_v7(); seq:=1;
  ELSE
    SELECT * INTO previous FROM travel.commercial_voucher_revisions r
      WHERE (tenant_id,company_id,document_id)=(t,c,doc) AND EXISTS (SELECT 1 FROM travel.commercial_voucher_revisions maker WHERE (maker.tenant_id,maker.company_id,maker.document_id,maker.revision,maker.actor_id)=(t,c,r.document_id,1,actor)) ORDER BY revision DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='23514'; END IF;
    IF previous.kind<>doc_kind OR previous.revision IS DISTINCT FROM (input->>'expectedRevision')::integer
      THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_CHANGED' USING ERRCODE='23514'; END IF;
    seq:=previous.revision+1;
  END IF;
  SELECT co.base_currency,cur.minor_unit_scale INTO STRICT currency,minor_units
    FROM platform.companies co JOIN config.currencies cur ON cur.code=co.base_currency
    WHERE co.tenant_id=t AND co.id=c;
  IF previous.id IS NOT NULL AND previous.summary->>'currency'<>currency
    THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_CHANGED' USING ERRCODE='23514'; END IF;

  IF doc_kind='hotel' THEN
    label:=draft->>'clientName';
    gross:=(draft->>'sellingAmount')::numeric;
    nights:=(draft->>'checkOut')::date-(draft->>'checkIn')::date;
    IF nights<=0 OR NOT EXISTS (SELECT 1 FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,kind,id)=(t,c,'hotel',(draft->>'hotelId')::uuid))
      THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_LOOKUP' USING ERRCODE='23514'; END IF;
    IF EXISTS (SELECT 1 FROM (VALUES ('costAccountId','expense'),('sellingAccountId','income')) AS ref(field,class)
      WHERE draft ? ref.field AND NOT EXISTS (SELECT 1 FROM accounting.accounts a
        WHERE (a.tenant_id,a.company_id,a.id)=(t,c,(draft->>ref.field)::uuid)
          AND a.status='active' AND a.classification::text=ref.class
          AND a.is_posting_account AND NOT a.is_control_account))
      THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_LOOKUP' USING ERRCODE='23514'; END IF;
    IF (draft->>'costAmount')::numeric<0
      OR (draft->>'costAmount')::numeric<>trunc((draft->>'costAmount')::numeric,minor_units)
      THEN RAISE EXCEPTION 'INVALID_TRANSACTION_CURRENCY_PRECISION' USING ERRCODE='23514'; END IF;
  ELSE
    IF doc_kind='tax-invoice' AND (
      NOT coalesce(draft->>'status' IN ('draft','ready_for_review'),false)
      OR coalesce(length(btrim(draft->>'passengerName')),0) NOT BETWEEN 1 AND 160
      OR draft->>'advanceAmount' IS NULL OR draft->>'taxAmount' IS NULL OR draft->>'discount' IS NULL
      OR (draft->>'returnDateTime' IS NOT NULL
        AND (draft->>'departureDateTime' IS NULL
          OR (draft->>'returnDateTime')::timestamp < (draft->>'departureDateTime')::timestamp))
    ) THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
    SELECT sum((item->>'quantity')::numeric*(item->>'unitAmount')::numeric),
           sum(coalesce((item->>'taxAmount')::numeric,0)) INTO gross,tax
      FROM jsonb_array_elements(draft->'lines') AS l(item);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'lines') AS l(item)
      WHERE (item->>'unitAmount')::numeric<>trunc((item->>'unitAmount')::numeric,minor_units)
         OR coalesce((item->>'taxAmount')::numeric,0)<>trunc(coalesce((item->>'taxAmount')::numeric,0),minor_units))
      THEN RAISE EXCEPTION 'INVALID_TRANSACTION_CURRENCY_PRECISION' USING ERRCODE='23514'; END IF;
    IF doc_kind IN ('quotation','tax-invoice') THEN
      label:=draft->>'passengerName';
      doc_status:=draft->>'status';
      tax:=(draft->>'taxAmount')::numeric;
      discount:=(draft->>'discount')::numeric;
      advance:=(CASE doc_kind WHEN 'tax-invoice' THEN draft->>'advanceAmount' ELSE draft->>'proposedAdvance' END)::numeric;
      IF (draft ? 'agentId' AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties
         WHERE (tenant_id,company_id,id)=(t,c,(draft->>'agentId')::uuid) AND active AND kind='agent'))
         OR EXISTS (SELECT 1 FROM (VALUES ('carrierId','carrier'),('sectorId','sector')) AS ref(field,master_kind)
           WHERE draft ? ref.field AND NOT EXISTS (SELECT 1 FROM travel.ticket_master_entries
             WHERE (tenant_id,company_id,kind,id)=(t,c,ref.master_kind,(draft->>ref.field)::uuid)))
        THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_LOOKUP' USING ERRCODE='23514'; END IF;
    ELSE
      label:=draft->>'name';
    END IF;
  END IF;
  net:=gross-discount+tax;
  IF gross IS NULL OR gross<=0 OR tax<0 OR discount<0 OR advance<0
    OR discount>gross OR advance>net OR net>=1e16 OR gross>=1e16 OR tax>=1e16
    THEN RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
  IF gross<>trunc(gross,minor_units) OR tax<>trunc(tax,minor_units)
    OR discount<>trunc(discount,minor_units) OR advance<>trunc(advance,minor_units)
    THEN RAISE EXCEPTION 'INVALID_TRANSACTION_CURRENCY_PRECISION' USING ERRCODE='23514'; END IF;
  IF doc_kind='tax-invoice' THEN
    SELECT m.code||' · '||m.name INTO sector_label FROM travel.ticket_master_entries m
      WHERE (m.tenant_id,m.company_id,m.kind,m.id)=(t,c,'sector',(draft->>'sectorId')::uuid);
    SELECT m.code||' · '||m.name INTO carrier_label FROM travel.ticket_master_entries m
      WHERE (m.tenant_id,m.company_id,m.kind,m.id)=(t,c,'carrier',(draft->>'carrierId')::uuid);
  END IF;
  details:=jsonb_build_object(
    'id',doc,'kind',doc_kind,'revision',seq,'title',label,'date',draft->>'entryDate',
    'status',doc_status,'currency',currency,
    'number',CASE doc_kind WHEN 'hotel' THEN 'HOT-' WHEN 'incentive' THEN 'INC-' WHEN 'tax-invoice' THEN 'TAX-DRAFT-' ELSE 'QUO-' END||doc,
    'totals',jsonb_strip_nulls(jsonb_build_object('gross',gross::numeric(20,4)::text,
      'tax',tax::numeric(20,4)::text,'net',net::numeric(20,4)::text,
      'balance',(net-advance)::numeric(20,4)::text,'nights',nights::text,
      'advance',CASE WHEN doc_kind='tax-invoice' THEN advance::numeric(20,4)::text END))
  ) || jsonb_strip_nulls(jsonb_build_object('sector',sector_label,'carrier',carrier_label));
  INSERT INTO travel.commercial_voucher_revisions
    (id,tenant_id,company_id,document_id,revision,kind,actor_id,operation_id,correlation_id,draft,summary)
    VALUES(accounting.journal_uuid_v7(),t,c,doc,seq,doc_kind,actor,operation,correlation,draft,details);
  RETURN details||jsonb_build_object('draft',draft);
END $$;
-- Operational voucher visibility follows the original maker and explicit review or execution assignment.
CREATE FUNCTION accounting.journal_workflow_visible(work_id uuid, subject text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  RETURN EXISTS(SELECT 1 FROM accounting.journal_workflows w
    JOIN accounting.journal_workflow_revisions first_rev ON (first_rev.tenant_id,first_rev.company_id,first_rev.workflow_id,first_rev.revision)=(w.tenant_id,w.company_id,w.id,1)
    LEFT JOIN accounting.posting_authorizations auth ON (auth.tenant_id,auth.company_id,auth.id)=(w.tenant_id,w.company_id,w.authorization_id)
    WHERE w.id=work_id AND accounting.journal_company_scope(w.tenant_id,w.company_id)
    AND (first_rev.prepared_by_id=platform.current_actor_id()
      OR (accounting.workflow_actor_has(w.tenant_id,w.company_id,platform.current_actor_id(),subject,'accounting.journal.approve') AND
        (w.status='submitted' OR auth.approved_by_id=platform.current_actor_id() OR EXISTS(SELECT 1 FROM audit.journal_workflow_events e
          WHERE (e.tenant_id,e.company_id,e.workflow_id,e.actor_id)=(w.tenant_id,w.company_id,w.id,platform.current_actor_id()) AND e.action IN ('approve','reject'))))
      OR (auth.executor_id=platform.current_actor_id() AND accounting.workflow_actor_has(w.tenant_id,w.company_id,platform.current_actor_id(),subject,'accounting.journal.post'))));
END $$;
REVOKE ALL ON FUNCTION accounting.journal_workflow_visible(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.journal_workflow_visible(uuid,text) TO erp_app_runtime;
CREATE OR REPLACE FUNCTION finance.cheque_register(subject text, correlation text, mode text, payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '4s' SET DateStyle = 'ISO, YMD' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  entry_kind text := payload->>'kind';
  op uuid;
  entry finance.cheque_entries%ROWTYPE;
  source finance.cheque_entries%ROWTYPE;
  credit accounting.accounts%ROWTYPE;
  debit accounting.accounts%ROWTYPE;
  minor_units integer;
BEGIN
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.journal_company_scope(t, c) OR actor IS NULL
     OR NOT accounting.workflow_actor_has(t, c, actor, subject, 'accounting.ledger.read') THEN
    RETURN jsonb_build_object('error', 'INSUFFICIENT_PERMISSIONS');
  END IF;

  IF mode = 'search' THEN
    RETURN (
      WITH page AS (
        SELECT e FROM finance.cheque_entries e
        WHERE (e.tenant_id, e.company_id, e.kind) = (t, c, entry_kind) AND e.actor_id = actor
          AND ((payload->>'from') IS NULL OR e.entry_date >= (payload->>'from')::date)
          AND ((payload->>'to') IS NULL OR e.entry_date <= (payload->>'to')::date)
          AND ((payload->>'cursor') IS NULL OR e.id < (payload->>'cursor')::uuid)
          AND strpos(lower(concat_ws(' ', e.cheque_number, e.bank_name, e.voucher_reference, e.id)),
            coalesce(lower(payload->>'search'), '')) > 0
          AND (NOT coalesce((payload->>'eligible')::boolean, false) OR (
            e.kind = 'receive' AND NOT EXISTS (
              SELECT 1 FROM finance.cheque_entries d
              WHERE (d.tenant_id, d.company_id, d.received_cheque_id) = (t, c, e.id))))
        ORDER BY e.id DESC
        LIMIT 51
      ), numbered AS (
        SELECT e, row_number() OVER (ORDER BY (e).id DESC) AS position FROM page
      )
      SELECT jsonb_build_object(
        'items', coalesce(jsonb_agg(finance.cheque_entry_json(e) ORDER BY position)
          FILTER (WHERE position <= 50), '[]'::jsonb),
        'nextCursor', CASE WHEN count(*) > 50 THEN (array_agg((e).id ORDER BY position))[50] END)
      FROM numbered
    );
  END IF;

  IF mode IS DISTINCT FROM 'record' OR entry_kind NOT IN ('receive', 'payment', 'deposit')
     OR NOT accounting.workflow_actor_has(t, c, actor, subject, 'accounting.journal.create')
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(
         platform.resolve_user_memberships('supabase', subject)->'roleAssignments') AS roles(a)
       WHERE a->>'roleCode' = 'external_auditor' AND a->>'status' = 'active'
         AND (a->>'tenantId')::uuid = t
         AND (a->>'scopeLevel' = 'tenant'
           OR (a->>'scopeLevel' = 'company' AND (a->>'companyId')::uuid = c))
     ) THEN
    RETURN jsonb_build_object('error', 'INSUFFICIENT_PERMISSIONS');
  END IF;

  op := (payload->>'operationId')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended('cheque:' || c || ':' || actor || ':' || op, 0));
  SELECT e.* INTO entry FROM finance.cheque_entries e
  WHERE (e.tenant_id, e.company_id, e.actor_id, e.operation_id) = (t, c, actor, op);
  IF FOUND THEN
    IF entry.request IS DISTINCT FROM payload THEN
      RETURN jsonb_build_object('error', 'CHEQUE_OPERATION_CONFLICT');
    END IF;
    RETURN finance.cheque_entry_json(entry);
  END IF;

  entry.entry_date := (payload->>'entryDate')::date;
  entry.financial_year_id := (payload->>'financialYearId')::uuid;
  IF NOT EXISTS (
    SELECT 1 FROM accounting.financial_years fy
    WHERE (fy.tenant_id, fy.company_id, fy.id) = (t, c, entry.financial_year_id)
      AND entry.entry_date BETWEEN fy.start_date AND fy.end_date
  ) THEN
    RETURN jsonb_build_object('error', 'CHEQUE_FISCAL_YEAR');
  END IF;
  SELECT co.base_currency, cur.minor_unit_scale INTO STRICT entry.currency, minor_units
  FROM platform.companies co JOIN config.currencies cur ON cur.code = co.base_currency
  WHERE co.tenant_id = t AND co.id = c;

  IF entry_kind = 'deposit' THEN
    SELECT e.* INTO source FROM finance.cheque_entries e
    WHERE (e.tenant_id, e.company_id, e.id, e.kind) =
      (t, c, (payload->>'receivedChequeId')::uuid, 'receive') AND e.actor_id = actor;
    IF NOT FOUND OR source.currency <> entry.currency THEN
      RETURN jsonb_build_object('error', 'CHEQUE_SOURCE');
    END IF;
    IF entry.entry_date < greatest(source.cheque_date, source.entry_date) THEN
      RETURN jsonb_build_object('error', 'CHEQUE_DATE');
    END IF;
    entry.received_cheque_id := source.id;
    entry.cheque_number := source.cheque_number;
    entry.cheque_date := source.cheque_date;
    entry.bank_name := source.bank_name;
    entry.amount := source.amount;
    entry.cash_cheque := source.cash_cheque;
    entry.credit_account_id := source.credit_account_id;
  ELSE
    IF NOT coalesce(payload->>'amount' ~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$', false)
       OR (payload->>'amount')::numeric <= 0
       OR trunc((payload->>'amount')::numeric, minor_units) <> (payload->>'amount')::numeric THEN
      RETURN jsonb_build_object('error', 'INVALID_TRANSACTION_CURRENCY_PRECISION');
    END IF;
    entry.cheque_number := btrim(payload->>'chequeNumber');
    entry.cheque_date := (payload->>'chequeDate')::date;
    entry.amount := (payload->>'amount')::numeric;
    entry.cash_cheque := (payload->>'cashCheque')::boolean;
    entry.credit_account_id := (payload->>'creditAccountId')::uuid;
    SELECT a.* INTO credit FROM accounting.accounts a
    WHERE (a.tenant_id, a.company_id, a.id) = (t, c, entry.credit_account_id)
      AND a.is_posting_account AND a.status = 'active'
      AND (a.effective_from IS NULL OR a.effective_from <= entry.entry_date)
      AND (a.effective_to IS NULL OR a.effective_to >= entry.entry_date)
      AND (a.currency_code IS NULL OR a.currency_code = entry.currency)
      AND (entry_kind = 'receive' OR (a.account_subtype = 'bank_account' AND NOT a.is_control_account));
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'CHEQUE_ACCOUNT'); END IF;
    entry.bank_name := CASE WHEN entry_kind = 'payment' THEN credit.name ELSE btrim(payload->>'bankName') END;
  END IF;

  IF entry_kind IN ('payment', 'deposit') THEN
    entry.debit_account_id := (payload->>'debitAccountId')::uuid;
    SELECT a.* INTO debit FROM accounting.accounts a
    WHERE (a.tenant_id, a.company_id, a.id) = (t, c, entry.debit_account_id)
      AND a.id <> entry.credit_account_id AND a.is_posting_account AND a.status = 'active'
      AND (a.effective_from IS NULL OR a.effective_from <= entry.entry_date)
      AND (a.effective_to IS NULL OR a.effective_to >= entry.entry_date)
      AND (a.currency_code IS NULL OR a.currency_code = entry.currency)
      AND (entry_kind = 'payment' OR (a.account_subtype = 'bank_account' AND NOT a.is_control_account));
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'CHEQUE_ACCOUNT'); END IF;
  END IF;

  INSERT INTO finance.cheque_entries
    (id, tenant_id, company_id, kind, entry_date, financial_year_id, cheque_number, cheque_date,
     bank_name, currency, amount, cash_cheque, credit_account_id, debit_account_id, received_cheque_id,
     voucher_reference, note, actor_id, operation_id, request, correlation_id)
  VALUES
    (accounting.journal_uuid_v7(), t, c, entry_kind, entry.entry_date, entry.financial_year_id, entry.cheque_number,
     entry.cheque_date, entry.bank_name, entry.currency, entry.amount, entry.cash_cheque,
     entry.credit_account_id, entry.debit_account_id, entry.received_cheque_id,
     coalesce(payload->>'voucherReference', ''), payload->>'note', actor, op, payload, correlation)
  ON CONFLICT DO NOTHING RETURNING * INTO entry;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error',
      CASE WHEN entry_kind = 'deposit' THEN 'CHEQUE_ALREADY_DEPOSITED' ELSE 'CHEQUE_DUPLICATE' END);
  END IF;
  RETURN finance.cheque_entry_json(entry);
END
$$;

-- Scope operator imports without narrowing company-wide duplicate-ticket checks.
CREATE OR REPLACE FUNCTION integration.sabre_observation_view(item integration.sabre_observations, include_cost boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'id',item.id,'reference',item.reference,'pcc',item.pcc,'kind',item.kind,'environment',item.environment,
    'fetchedAt',item.fetched_at,'digest',item.digest,'error',item.error,'service',item.service,'providerCode',item.provider_code,
    'mappingVersion',item.mapping_version,
    'linkedSaleId',(SELECT d.id FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by)=(item.tenant_id,item.company_id,integration.sabre_linked_sale(item),platform.current_actor_id())),
    'booking',CASE WHEN include_cost OR item.booking IS NULL THEN item.booking ELSE
      jsonb_set(item.booking,'{documents}',coalesce((
        SELECT jsonb_agg(value || '{"baseFare":null,"taxes":null,"total":null,"commission":null,"commissionCurrency":null,"taxBreakdown":[]}'::jsonb ORDER BY position)
        FROM jsonb_array_elements(item.booking->'documents') WITH ORDINALITY AS doc(value,position)
      ),'[]'::jsonb)) END
  )
$$;

CREATE OR REPLACE FUNCTION travel.sabre_import(subject text, aal text, correlation_id text, operation text, scope jsonb, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  connection uuid := (scope->>'connectionId')::uuid;
  branch uuid := (scope->>'branchId')::uuid;
  env text := scope->>'environment';
  pcc_code text := scope->>'pcc';
  item integration.sabre_observations%ROWTYPE;
  draft jsonb;
  tickets jsonb;
  candidates jsonb;
  linked uuid;
  result jsonb;
  can_cost boolean;
  customer_hint uuid;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
    WHERE (b->>'tenantId',b->>'companyId',b->>'branchId',b->>'branchStatus',b->>'membershipStatus')
      =(t::text,c::text,branch::text,'active','active')
  ) THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  can_cost := accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost');
  IF operation IN ('stage','diagnostic','create','link')
    AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF operation IN ('diagnostic','create','link') AND NOT can_cost THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF connection IS NULL OR env IS NULL OR pcc_code IS NULL THEN
    RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501';
  END IF;

  IF operation='list' THEN
    RETURN (WITH page AS MATERIALIZED (
      SELECT x AS observed,x.id FROM integration.sabre_observations x
      WHERE (x.tenant_id,x.company_id,x.connection_id,x.environment,x.pcc)=(t,c,connection,env,pcc_code)
        AND x.actor_id=actor AND x.branch_id IS NOT DISTINCT FROM branch
        AND (input->>'cursor' IS NULL OR x.id<(input->>'cursor')::uuid)
        AND (input->>'from' IS NULL OR (x.fetched_at AT TIME ZONE 'UTC')::date>=(input->>'from')::date)
        AND (input->>'to' IS NULL OR (x.fetched_at AT TIME ZONE 'UTC')::date<=(input->>'to')::date)
        AND (input->>'reference' IS NULL OR upper(x.reference)=upper(input->>'reference'))
        AND (input->>'status' IS NULL OR (input->>'status'='failed')=(x.error IS NOT NULL))
      ORDER BY x.id DESC LIMIT 31
    ) SELECT jsonb_build_object(
      'items',coalesce(jsonb_agg(integration.sabre_observation_view(observed,can_cost) ORDER BY id DESC),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>30 THEN (SELECT id FROM page ORDER BY id DESC OFFSET 29 LIMIT 1) END,
      'lastChecks',(SELECT coalesce(jsonb_object_agg(latest.service,jsonb_build_object('fetchedAt',latest.fetched_at,
        'error',latest.error,'authVerified',latest.auth_verified)),'{}'::jsonb)
        FROM (SELECT DISTINCT ON (o.service) o.service,o.fetched_at,o.error,o.auth_verified FROM integration.sabre_observations o
          WHERE (o.tenant_id,o.company_id,o.connection_id,o.environment,o.pcc,o.credential_version)
            =(t,c,connection,env,pcc_code,scope->>'credentialVersion') AND o.actor_id=actor AND o.branch_id IS NOT DISTINCT FROM branch
          ORDER BY o.service,o.id DESC) latest)
      ) FROM (SELECT * FROM page ORDER BY id DESC LIMIT 30) visible);
  ELSIF operation='stage' THEN
    INSERT INTO integration.sabre_observations(id,tenant_id,company_id,connection_id,branch_id,environment,pcc,
      credential_version,reference,kind,service,actor_id,correlation,digest,error,provider_code,auth_verified,booking,redacted_response)
    VALUES (accounting.journal_uuid_v7(),t,c,connection,branch,env,pcc_code,scope->>'credentialVersion',
      input->>'reference',input->>'kind',input->>'service',actor,correlation_id,input->>'digest',input->>'error',
      input->>'providerCode',(input->>'authVerified')::boolean,nullif(input->'booking','null'::jsonb),nullif(input->'response','null'::jsonb))
    RETURNING * INTO item;
    RETURN integration.sabre_observation_view(item,can_cost);
  END IF;

  SELECT * INTO item FROM integration.sabre_observations x
    WHERE (x.tenant_id,x.company_id,x.connection_id,x.environment,x.pcc,x.id)=(t,c,connection,env,pcc_code,(input->>'id')::uuid)
      AND x.actor_id=actor AND x.branch_id IS NOT DISTINCT FROM branch;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF scope->>'matchDkToPartyCode'='true' AND operation IN ('review','create','link') THEN
    SELECT (array_agg(id))[1] INTO customer_hint FROM travel.ticket_parties
    WHERE (tenant_id,company_id,code)=(t,c,item.booking->>'agencyCustomerNumber')
      AND kind IN ('agent','direct') AND active HAVING count(*)=1;
  END IF;
  IF operation='diagnostic' THEN
    RETURN jsonb_build_object('observation',integration.sabre_observation_view(item,true),'response',item.redacted_response);
  ELSIF operation='review' THEN
    RETURN jsonb_build_object('observation',integration.sabre_observation_view(item,can_cost),
      'companyCurrency',(SELECT base_currency FROM platform.companies WHERE (tenant_id,id)=(t,c)),
      'suggestedCustomerId',customer_hint,
      'candidates',CASE WHEN env='PROD' THEN (SELECT coalesce(jsonb_agg(candidate),'[]'::jsonb) FROM jsonb_array_elements(integration.sabre_sale_candidates(item)) candidate JOIN travel.ticket_documents sale ON (sale.tenant_id,sale.company_id,sale.id,sale.prepared_by)=(t,c,(candidate->>'id')::uuid,actor)) ELSE '[]'::jsonb END);
  END IF;

  IF env<>'PROD' OR item.error IS NOT NULL OR operation NOT IN ('create','link')
     OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,true);
  linked := integration.sabre_linked_sale(item);
  SELECT jsonb_agg(doc) INTO tickets FROM jsonb_array_elements(item.booking->'documents') doc WHERE doc->>'kind'='TICKET';
  IF tickets IS NULL OR item.booking->>'ticketed' IS DISTINCT FROM 'true'
    OR item.booking->>'content' IS DISTINCT FROM 'ATPCO'
    OR (item.booking->'warnings') - 'ANCILLARIES_PRESENT'::text IS DISTINCT FROM '[]'::jsonb
    OR jsonb_array_length(tickets) NOT BETWEEN 1 AND 60
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(tickets) doc LEFT JOIN platform.companies owner ON (owner.tenant_id,owner.id)=(t,c)
      WHERE doc->>'event' IS DISTINCT FROM 'issued' OR doc->>'issuingPcc' IS DISTINCT FROM pcc_code
        OR doc->>'issueDate' IS NULL OR doc->>'travelerIndex' IS NULL
        OR doc->>'currency' IS DISTINCT FROM owner.base_currency OR doc->>'total' IS NULL
    ) THEN RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF linked IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale WHERE (sale.tenant_id,sale.company_id,sale.id,sale.prepared_by)=(t,c,linked,actor)) THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
    IF (operation='link' AND linked<>(input->>'documentId')::uuid) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(tickets) doc WHERE NOT EXISTS (
        SELECT 1 FROM integration.sabre_sale_claims claim WHERE (claim.tenant_id,claim.company_id,claim.sale_id,claim.number,
          claim.issued_on,claim.issuing_pcc)=(t,c,linked,doc->>'number',(doc->>'issueDate')::date,doc->>'issuingPcc')
      )
    ) THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',linked,'replayed',true);
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(tickets) doc JOIN integration.sabre_sale_claims claim
      ON (claim.tenant_id,claim.company_id,claim.number)=(t,c,doc->>'number')
  ) THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
  candidates := integration.sabre_sale_candidates(item);
  IF operation='create' THEN
    IF jsonb_array_length(candidates)>0 THEN RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505'; END IF;
    draft := input->'draft';
    IF draft->>'sourceId' IS NULL OR draft->>'routeId' IS NULL
      OR upper(draft->>'pnr') IS DISTINCT FROM upper(item.booking->>'locator')
      OR jsonb_array_length(draft->'lines') IS DISTINCT FROM jsonb_array_length(tickets)
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(tickets) doc
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(draft->'lines') line WHERE (line->>'ticketNumber',line->>'issuer',line->>'carrier')
            =(doc->>'number',left(doc->>'number',3),doc->>'carrier')
        )
      ) THEN RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
    result := travel.ticketing_write(subject,aal,correlation_id,'create',NULL,
      jsonb_build_object('operationId',input->>'operationId','draft',draft));
    linked := (result->>'id')::uuid;
  ELSE
    linked := (input->>'documentId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale WHERE (sale.tenant_id,sale.company_id,sale.id,sale.prepared_by)=(t,c,linked,actor)) THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(candidates) candidate WHERE (candidate->>'id',candidate->>'exact')=(linked::text,'true')) THEN
      RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505';
    END IF;
    SELECT r.draft INTO STRICT draft FROM travel.ticket_documents d JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id,d.id)=(t,c,linked);
  END IF;
  INSERT INTO integration.sabre_sale_claims(id,tenant_id,company_id,observation_id,sale_id,number,issued_on,issuing_pcc,actor_id,correlation,selection)
  SELECT accounting.journal_uuid_v7(),t,c,item.id,linked,doc->>'number',(doc->>'issueDate')::date,doc->>'issuingPcc',actor,correlation_id,
    jsonb_build_object('rule',CASE WHEN customer_hint::text=draft->>'customerId' THEN 'exact-master-dk-code-v1'
      ELSE 'operator-reviewed-v1' END,'operation',operation,'customerId',draft->>'customerId',
      'supplierId',draft->>'supplierId','sourceId',draft->>'sourceId','routeId',draft->>'routeId',
      'sourceDk',item.booking->>'agencyCustomerNumber')
  FROM jsonb_array_elements(tickets) doc;
  RETURN jsonb_build_object('id',linked);
END $$;

CREATE OR REPLACE FUNCTION travel.sabre_iur(subject text,aal text,correlation text,op text,feed jsonb,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id(); c uuid := platform.current_company_id(); actor uuid := platform.current_actor_id();
  p text := feed->>'pcc'; env text := feed->>'environment'; f integration.sabre_iur_files%ROWTYPE;
  proposed_draft jsonb := input->'draft'; result jsonb; matched_customer text;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level() IS DISTINCT FROM 'company'
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
    OR (t,c) IS DISTINCT FROM ((feed->>'tenantId')::uuid,(feed->>'companyId')::uuid)
    OR env IS NULL OR env NOT IN ('CERT','PROD') OR p IS NULL OR p !~ '^[A-Z0-9]{4}$'
    THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  IF op IN ('receive','draft') AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF op='receive' THEN
    IF subject IS DISTINCT FROM feed->>'actorSubject' OR (input->>'pcc' IS NOT NULL AND input->>'pcc'<>p)
      OR (input->>'pcc' IS NULL AND (input->>'reference' IS NOT NULL OR input->'tickets'<>'[]'::jsonb OR input->'customerCodes'<>'[]'::jsonb))
      THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
    INSERT INTO integration.sabre_iur_files(id,tenant_id,company_id,pcc,environment,digest,record)
      VALUES(accounting.journal_uuid_v7(),t,c,p,env,input->>'digest',input) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT f FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment,x.digest)=(t,c,p,env,input->>'digest');
    IF f.record IS DISTINCT FROM input THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',f.id);
  ELSIF op='list' THEN
    RETURN (WITH page AS MATERIALIZED (SELECT x FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment)=(t,c,p,env)
      AND subject=feed->>'actorSubject' AND (x.sale_id IS NULL OR EXISTS(SELECT 1 FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by)=(t,c,x.sale_id,actor)))
      AND (input->>'cursor' IS NULL OR x.id<(input->>'cursor')::uuid) ORDER BY x.id DESC LIMIT 31)
      SELECT jsonb_build_object('enabled',true,'items',coalesce((SELECT jsonb_agg(integration.iur_view(x) ORDER BY (x).id DESC)
        FROM (SELECT x FROM page ORDER BY (x).id DESC LIMIT 30) q),'[]'::jsonb),
        'nextCursor',(SELECT (x).id FROM page ORDER BY (x).id DESC OFFSET 29 LIMIT 1)
          ) || CASE WHEN (SELECT count(*) FROM page)<=30 THEN '{"nextCursor":null}'::jsonb ELSE '{}'::jsonb END);
  END IF;
  IF op='draft' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED'; END IF;
    PERFORM accounting.lock_journal_company(t,c,true);
  END IF;
  SELECT * INTO f FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment,x.id)=(t,c,p,env,(input->>'id')::uuid)
    AND subject=feed->>'actorSubject' AND (x.sale_id IS NULL OR EXISTS(SELECT 1 FROM travel.ticket_documents d WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by)=(t,c,x.sale_id,actor)));
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF op='detail' THEN RETURN integration.iur_view(f); END IF;
  IF op<>'draft' OR env<>'PROD' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
    OR input->>'originalIssueConfirmed' IS DISTINCT FROM 'true' OR f.record->>'transaction' IS DISTINCT FROM '1'
    OR (f.record->'warnings')-'customer' IS DISTINCT FROM '[]'::jsonb OR f.record->>'pcc' IS DISTINCT FROM p
    OR proposed_draft->>'pnr' IS NULL OR upper(proposed_draft->>'pnr') IS DISTINCT FROM f.record->>'reference'
    OR jsonb_array_length(f.record->'tickets') NOT BETWEEN 1 AND 60
    OR jsonb_array_length(f.record->'tickets') IS DISTINCT FROM jsonb_array_length(proposed_draft->'lines')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(f.record->'tickets') ticket WHERE
      (SELECT count(*) FROM jsonb_array_elements(proposed_draft->'lines') l WHERE l->>'ticketNumber' ~ '^[0-9]{13}$'
        AND left(l->>'ticketNumber',3)=l->>'issuer' AND right(l->>'ticketNumber',10)=ticket->>'serial'
        AND (l->>'carrier',l->>'passenger',l->>'category')=(ticket->>'carrier',ticket->>'passenger',ticket->>'category'))<>1)
    THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF f.sale_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM travel.ticket_revisions r WHERE
      (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,f.sale_id,1) AND r.draft=proposed_draft)
      THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',f.sale_id,'replayed',true);
  END IF;
  matched_customer := integration.iur_view(f)->'customer'->>'id';
  IF matched_customer IS NOT NULL AND matched_customer IS DISTINCT FROM proposed_draft->>'customerId'
    THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM travel.ticket_documents d JOIN travel.ticket_revisions r
     ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision),
     LATERAL jsonb_array_elements(r.draft->'lines') existing, LATERAL jsonb_array_elements(proposed_draft->'lines') incoming
     WHERE (d.tenant_id,d.company_id,d.kind)=(t,c,'sale') AND existing->>'ticketNumber'=incoming->>'ticketNumber')
    THEN RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505'; END IF;
  result := travel.ticketing_write(subject,aal,correlation,'create',NULL,jsonb_build_object('operationId',input->>'operationId','draft',proposed_draft));
  UPDATE integration.sabre_iur_files SET sale_id=(result->>'id')::uuid WHERE id=f.id;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION travel.sabre_ens(subject text, aal text, correlation_id text, operation text, scope jsonb, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='3s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  connection uuid := (scope->>'connectionId')::uuid;
  subscription uuid := (scope->>'subscriptionId')::uuid;
  branch uuid := (scope->>'branchId')::uuid;
  env text := scope->>'environment';
  pcc_code text := scope->>'pcc';
  job integration.sabre_ens_events%ROWTYPE;
  observed uuid;
  digest text := input->>'evidence';
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR connection IS NULL
    OR subscription IS NULL OR env IS NULL OR pcc_code IS NULL OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') OR
    (operation NOT IN ('status','party') AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
    WHERE (b->>'tenantId',b->>'companyId',b->>'branchId',b->>'branchStatus',b->>'membershipStatus')
      =(t::text,c::text,branch::text,'active','active')
  ) THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;

  IF operation='enqueue' THEN
    INSERT INTO integration.sabre_ens_events(id,tenant_id,company_id,connection_id,branch_id,subscription_id,message_id,reference,environment,pcc)
    SELECT accounting.journal_uuid_v7(),t,c,connection,branch,subscription,input->>'messageId',r,env,pcc_code
      FROM jsonb_array_elements_text(input->'references') r
    ON CONFLICT (tenant_id,company_id,connection_id,subscription_id,message_id,reference) DO NOTHING;
    RETURN 'true'::jsonb;
  ELSIF operation='status' THEN
    RETURN (WITH events AS MATERIALIZED (
      SELECT e.status,e.reference,e.received_at,e.observation_id,e.id
      FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.environment,e.pcc)=(t,c,connection,env,pcc_code)
        AND e.branch_id IS NOT DISTINCT FROM branch AND lower(subject)=scope->>'assignedSubject'
    ) SELECT jsonb_build_object('enabled',true,
      'pending',(SELECT count(*) FROM events WHERE status='pending'),
      'failed',(SELECT count(*) FROM events WHERE status='failed'),
      'lastReceivedAt',(SELECT max(received_at) FROM events),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('observationId',obs,'reference',ref,'receivedAt',received,'customer',customer))
        FROM (SELECT e.observation_id obs,e.reference ref,e.received_at received,
                  integration.sabre_ens_customer(t,c,o.booking,scope) customer FROM events e
          JOIN integration.sabre_observations o ON (o.tenant_id,o.company_id,o.id)=(t,c,e.observation_id)
          WHERE e.status='confirmed' AND integration.sabre_linked_sale(o) IS NULL
          ORDER BY e.received_at DESC,e.id DESC LIMIT 20) visible),'[]'::jsonb)));
  ELSIF operation='party' THEN
    RETURN (SELECT jsonb_build_object('customer',integration.sabre_ens_customer(t,c,o.booking,scope))
      FROM integration.sabre_observations o
      WHERE (o.tenant_id,o.company_id,o.connection_id,o.environment,o.pcc,o.id)=(t,c,connection,env,pcc_code,(input->>'id')::uuid)
        AND o.actor_id=actor AND o.branch_id IS NOT DISTINCT FROM branch AND EXISTS (
          SELECT 1 FROM integration.sabre_ens_events e WHERE (e.tenant_id,e.company_id,e.observation_id,e.status)=(t,c,o.id,'confirmed')
        ));
  ELSIF operation='claim' THEN
    WITH due AS (
      SELECT e.id FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.subscription_id,e.environment,e.pcc)=(t,c,connection,subscription,env,pcc_code)
        AND e.branch_id IS NOT DISTINCT FROM branch AND e.status='pending' AND e.due_at<=clock_timestamp()
      ORDER BY e.due_at,e.id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE integration.sabre_ens_events e SET attempts=e.attempts+1,due_at=clock_timestamp()+interval '40 seconds'
      FROM due WHERE e.id=due.id RETURNING e.* INTO job;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',job.id,'reference',job.reference,'attempt',job.attempts);
  ELSIF operation<>'complete' THEN
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;

  SELECT * INTO job FROM integration.sabre_ens_events e
    WHERE (e.tenant_id,e.company_id,e.connection_id,e.subscription_id,e.environment,e.pcc,e.id)=(t,c,connection,subscription,env,pcc_code,(input->>'id')::uuid)
      AND e.branch_id IS NOT DISTINCT FROM branch AND e.status='pending' AND e.attempts=(input->>'attempt')::int FOR UPDATE;
  IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
  IF input->>'status'='retry' THEN
    UPDATE integration.sabre_ens_events SET due_at=clock_timestamp()+make_interval(secs=>least(greatest((input->>'seconds')::int,1),300)) WHERE id=job.id;
  ELSIF input->>'status' IN ('failed','unticketed') THEN
    UPDATE integration.sabre_ens_events SET status=input->>'status' WHERE id=job.id;
  ELSIF input->>'status'='confirmed' AND digest IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ens-observation:'||t||':'||c||':'||connection||':'||env||':'||pcc_code||':'||job.reference||':'||digest,0));
    SELECT observation_id INTO observed FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.environment,e.pcc,e.reference,e.evidence)=(t,c,connection,env,pcc_code,job.reference,digest)
        AND e.branch_id IS NOT DISTINCT FROM branch;
    IF observed IS NOT NULL THEN
      UPDATE integration.sabre_ens_events SET status='duplicate',observation_id=observed WHERE id=job.id;
    ELSE
      observed := (travel.sabre_import(subject,aal,correlation_id,'stage',scope,
        (input->'snapshot')||jsonb_build_object('reference',job.reference,'kind','booking','service','getBooking'))->>'id')::uuid;
      UPDATE integration.sabre_ens_events SET status='confirmed',observation_id=observed,evidence=digest WHERE id=job.id;
    END IF;
  ELSE
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN 'true'::jsonb;
END $$;

COMMIT;
