BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE travel.ticket_parties (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('agent','direct','supplier')),
  code varchar(40) NOT NULL,
  name varchar(140) NOT NULL,
  terms_days int NOT NULL CHECK (terms_days BETWEEN 0 AND 365),
  credit_limit numeric(20,4) CHECK (credit_limit >= 0),
  phone varchar(35),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,kind,code),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE config.ticketing_cash_accounts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  account_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('cash','bank')),
  effective_from date NOT NULL,
  UNIQUE (tenant_id,company_id,account_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE travel.ticket_documents (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sale','receipt')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','posting','posted','cancelled')),
  revision int NOT NULL DEFAULT 1 CHECK (revision > 0),
  version int NOT NULL DEFAULT 1 CHECK (version > 0),
  customer_id uuid NOT NULL,
  accounting_date date NOT NULL,
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  prepared_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  prepared_subject varchar(255) NOT NULL,
  approved_by uuid REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approved_subject varchar(255),
  executor_id uuid REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  authorization_id uuid,
  expires_at timestamptz,
  review_digest varchar(64),
  review jsonb,
  journal_id uuid,
  document_number varchar(100),
  amount numeric(20,4),
  supplier_amount numeric(20,4),
  payable_item_id uuid,
  ticket_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,document_number),
  UNIQUE (tenant_id,company_id,journal_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,customer_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,authorization_id) REFERENCES accounting.posting_authorizations(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status IN ('approved','posting','posted')) =
    (approved_by IS NOT NULL AND executor_id IS NOT NULL AND authorization_id IS NOT NULL AND expires_at IS NOT NULL)),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by),
  CHECK (executor_id IS NULL OR executor_id IN (prepared_by,approved_by)),
  CHECK ((status='posted') = (journal_id IS NOT NULL AND document_number IS NOT NULL AND amount IS NOT NULL)),
  CHECK (amount IS NULL OR amount > 0),
  CHECK (supplier_amount IS NULL OR (kind='sale' AND supplier_amount > 0)),
  CHECK ((kind='sale') = (payable_item_id IS NOT NULL))
);
CREATE INDEX ticket_documents_register_idx ON travel.ticket_documents(tenant_id,company_id,kind,id DESC);
CREATE INDEX ticket_documents_activity_idx ON travel.ticket_documents(tenant_id,company_id,status,accounting_date,kind);

CREATE TABLE travel.ticket_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision int NOT NULL CHECK (revision > 0),
  draft jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,company_id,document_id,revision),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE travel.issued_ticket_occurrences (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision int NOT NULL,
  line_number int NOT NULL,
  issuer varchar(3) NOT NULL,
  ticket_number varchar(18) NOT NULL,
  UNIQUE (tenant_id,company_id,issuer,ticket_number),
  UNIQUE (tenant_id,company_id,document_id,line_number),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id,revision) REFERENCES travel.ticket_revisions(tenant_id,company_id,document_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE finance.ticket_open_items (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  party_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('receivable','payable')),
  purpose accounting.control_account_purpose NOT NULL,
  control_account_id uuid NOT NULL,
  accounting_date date NOT NULL,
  due_date date NOT NULL CHECK (due_date >= accounting_date),
  amount numeric(20,4) NOT NULL CHECK (amount > 0),
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,document_id,kind),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,party_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,control_account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX ticket_open_items_party_idx ON finance.ticket_open_items(tenant_id,company_id,party_id,accounting_date,id);
CREATE INDEX ticket_open_items_due_idx ON finance.ticket_open_items(tenant_id,company_id,due_date,id);

CREATE TABLE finance.ticket_receipt_payments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  line_number int NOT NULL,
  method text NOT NULL CHECK (method IN ('cash','bank')),
  account_id uuid NOT NULL,
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(20,4) NOT NULL CHECK (amount > 0),
  value_date date NOT NULL,
  reference varchar(120),
  UNIQUE (tenant_id,company_id,document_id,line_number),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE finance.ticket_receipt_allocations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  item_id uuid NOT NULL,
  accounting_date date NOT NULL,
  amount numeric(20,4) NOT NULL CHECK (amount > 0),
  UNIQUE (tenant_id,company_id,document_id,item_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,item_id) REFERENCES finance.ticket_open_items(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX ticket_receipt_allocations_item_idx ON finance.ticket_receipt_allocations(tenant_id,company_id,item_id,accounting_date);

CREATE TABLE finance.ticketing_report_versions (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  PRIMARY KEY (tenant_id,company_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE audit.ticketing_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid,
  party_id uuid,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  action text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  correlation varchar(128) NOT NULL,
  operation_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  review jsonb,
  UNIQUE (tenant_id,company_id,actor_id,operation_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,party_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((document_id IS NULL) <> (party_id IS NULL))
);
CREATE INDEX ticketing_events_document_idx ON audit.ticketing_events(tenant_id,company_id,document_id,id DESC);

DO $$
DECLARE
  relation text;
  external_role text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'travel.ticket_parties','config.ticketing_cash_accounts','travel.ticket_documents','travel.ticket_revisions',
    'travel.issued_ticket_occurrences','finance.ticket_open_items','finance.ticket_receipt_payments',
    'finance.ticket_receipt_allocations','finance.ticketing_report_versions','audit.ticketing_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',relation);
    EXECUTE format('CREATE POLICY ticketing_owner_scope ON %s TO erp_migrator USING
      (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK
      (accounting.journal_company_scope(tenant_id,company_id))',relation);
    FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
        EXECUTE format('REVOKE ALL ON %s FROM %I',relation,external_role);
      END IF;
    END LOOP;
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['travel.ticket_revisions','travel.issued_ticket_occurrences',
    'finance.ticket_open_items','finance.ticket_receipt_payments','finance.ticket_receipt_allocations','audit.ticketing_events'] LOOP
    EXECUTE format('CREATE TRIGGER ticketing_immutable BEFORE UPDATE OR DELETE ON %s
      FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history()',relation);
    EXECUTE format('CREATE TRIGGER ticketing_no_truncate BEFORE TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history()',relation);
  END LOOP;
END $$;

INSERT INTO platform.permissions(id,code,module,scope_level,sensitivity,requires_mfa,requires_sod,is_implemented,description)
VALUES
  ('01937000-0000-7100-8000-000000000068','travel.master.read','travel','company','medium',false,false,true,'Read customer and supplier accounts and receipt destinations'),
  ('01937000-0000-7100-8000-000000000069','travel.master.manage','travel','company','high',true,false,true,'Maintain scoped ticket customer and supplier master data'),
  ('01937000-0000-7100-8000-000000000070','travel.ticketing.read','travel','company','medium',false,false,true,'Read ticket sales and receipt vouchers'),
  ('01937000-0000-7100-8000-000000000071','travel.ticketing.draft','travel','company','medium',false,true,true,'Prepare and submit ticket sales'),
  ('01937000-0000-7100-8000-000000000072','travel.ticketing.collect','travel','company','medium',false,true,true,'Prepare and submit receipt vouchers'),
  ('01937000-0000-7100-8000-000000000073','travel.ticketing.approve','travel','company','high',true,true,true,'Independently approve reviewed ticket and receipt revisions'),
  ('01937000-0000-7100-8000-000000000074','travel.ticketing.post','travel','company','high',true,true,true,'Finalise nominated ticket and receipt transactions'),
  ('01937000-0000-7100-8000-000000000075','travel.ticketing.cost','travel','company','medium',false,false,true,'Read selling cost, supplier tax components and margin'),
  ('01937000-0000-7100-8000-000000000076','travel.reporting.read','travel','company','medium',false,false,true,'Read ticketing dashboard, receivable and payable statements');

CREATE FUNCTION travel.ticket_amount(raw text, zero_allowed boolean DEFAULT false)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE amount numeric(20,4);
BEGIN
  IF raw IS NULL OR raw !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,4})?$' THEN
    RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514';
  END IF;
  amount := raw::numeric;
  IF amount=0 AND NOT zero_allowed THEN RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN amount;
END $$;

CREATE FUNCTION travel.ticket_remaining(t uuid,c uuid,item uuid,original numeric,as_of date)
RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT original-coalesce(sum(a.amount),0) FROM finance.ticket_receipt_allocations a
  WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,item) AND a.accounting_date<=as_of
$$;

CREATE FUNCTION travel.ticket_party_view(p travel.ticket_parties, as_of date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',p.id,'kind',p.kind,'name',p.name,'code',p.code,'active',p.active,
    'termsDays',p.terms_days,'creditLimit',p.credit_limit::text,'phone',p.phone,
    'outstanding',coalesce(sum(i.balance),0)::text,'overdue',coalesce(sum(i.balance) FILTER (WHERE i.due_date<as_of),0)::text,
    'availableCredit',CASE WHEN p.credit_limit IS NULL THEN NULL ELSE (p.credit_limit-coalesce(sum(i.balance),0))::text END,
    'applicableCredits','0.0000')
  FROM (SELECT o.due_date,travel.ticket_remaining(p.tenant_id,p.company_id,o.id,o.amount,as_of) balance
    FROM finance.ticket_open_items o WHERE (o.tenant_id,o.company_id,o.party_id)=(p.tenant_id,p.company_id,p.id)
      AND o.accounting_date<=as_of) i
$$;

CREATE FUNCTION travel.ticket_line(direction text,currency text,amount numeric,classification text,target jsonb,
  item_type text DEFAULT NULL,item_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('direction',direction,'currency',currency,'amount',amount::numeric(20,4)::text,
    'classification',classification,'target',target,
    'subledger',CASE WHEN item_id IS NOT NULL THEN jsonb_build_object('type',item_type,'id',item_id) END))
$$;

CREATE FUNCTION travel.ticket_prepare(w travel.ticket_documents, draft jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  t uuid := w.tenant_id;
  c uuid := w.company_id;
  company platform.companies%ROWTYPE;
  buyer travel.ticket_parties%ROWTYPE;
  supplier travel.ticket_parties%ROWTYPE;
  policy config.accounting_policy_versions%ROWTYPE;
  policy_settings jsonb;
  ar_purpose text;
  customer_item uuid := w.id;
  supplier_item uuid;
  record_day date := w.accounting_date;
  today date;
  row_value jsonb;
  n int;
  sale_total numeric := 0;
  cost_total numeric := 0;
  allocation_total numeric := 0;
  row_amount numeric;
  row_cost numeric;
  item finance.ticket_open_items%ROWTYPE;
  mapped_id uuid;
  calc record;
  command jsonb;
  entries jsonb := '[]';
BEGIN
  SELECT * INTO STRICT company FROM platform.companies WHERE (tenant_id,id)=(t,c) FOR SHARE;
  today := (transaction_timestamp() AT TIME ZONE company.timezone)::date;
  IF w.currency<>company.base_currency OR (draft->>'currency') IS DISTINCT FROM company.base_currency::text THEN
    RAISE EXCEPTION 'TICKET_BASE_CURRENCY_ONLY' USING ERRCODE='23514';
  END IF;
  IF record_day>today OR (draft->>'businessDate')::date>today
    OR (w.kind='receipt' AND (draft->>'businessDate')::date>record_day) THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;
  IF record_day<today AND coalesce(length(btrim(draft->>'backdateReason')),0)<10 THEN
    RAISE EXCEPTION 'JOURNAL_BACKDATE_REASON_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT * INTO buyer FROM travel.ticket_parties
    WHERE (tenant_id,company_id,id)=(t,c,w.customer_id) AND kind IN ('agent','direct')
      AND (active OR w.kind='receipt') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_CUSTOMER_INELIGIBLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO policy FROM config.accounting_policy_versions
    WHERE (tenant_id,company_id)=(t,c) AND status IN ('approved','superseded') AND effective_from<=record_day
      AND (effective_to IS NULL OR effective_to>=record_day)
    ORDER BY effective_from DESC,policy_version DESC LIMIT 1;
  policy_settings := policy.policy_payload->'ticketingV1';
  IF (policy_settings->>'taxTreatment') IS DISTINCT FROM 'supplier_document_inclusive'
    OR policy_settings->>'recognition' IS DISTINCT FROM 'principal_gross'
    OR policy.principal_vs_agent_policy NOT IN ('principal_gross','hybrid_by_product_line')
    OR policy_settings->>'revenueAccountId' IS NULL OR policy_settings->>'costAccountId' IS NULL THEN
    RAISE EXCEPTION 'TICKET_POLICY_REQUIRED' USING ERRCODE='23514';
  END IF;
  ar_purpose := CASE WHEN buyer.kind='agent' THEN 'b2b_agent_receivables' ELSE 'trade_receivables' END;

  IF w.kind='sale' THEN
    IF draft->>'settlement' IS DISTINCT FROM 'supplier_credit' THEN
      RAISE EXCEPTION 'TICKET_SETTLEMENT_UNSUPPORTED' USING ERRCODE='23514';
    END IF;
    SELECT * INTO supplier FROM travel.ticket_parties
      WHERE (tenant_id,company_id,id)=(t,c,(draft->>'supplierId')::uuid) AND kind='supplier' AND active FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_SUPPLIER_INELIGIBLE' USING ERRCODE='23514'; END IF;
    n := jsonb_array_length(draft->'lines');
    IF n IS NULL OR n NOT BETWEEN 1 AND 60 OR coalesce(length(draft->>'purchaseSource'),0)=0
      OR coalesce(length(draft->>'settlementReference'),0)=0 THEN
      RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(draft->'lines') x
       GROUP BY upper(x->>'issuer'),x->>'ticketNumber' HAVING count(*)>1
    ) OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(draft->'lines') x JOIN travel.issued_ticket_occurrences o
       ON (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=(t,c,upper(x->>'issuer'),x->>'ticketNumber')
    ) THEN RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23505'; END IF;
    FOR row_value IN SELECT value FROM jsonb_array_elements(draft->'lines') LOOP
      IF (row_value->>'issuer') IS NULL OR (row_value->>'issuer') !~ '^[A-Z0-9]{2,3}$'
        OR (row_value->>'ticketNumber') IS NULL OR (row_value->>'ticketNumber') !~ '^[0-9]{8,18}$' THEN
        RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
      END IF;
      row_cost := travel.ticket_amount(row_value->>'cost');
      IF travel.ticket_amount(row_value->>'supplierTax',true)>row_cost THEN
        RAISE EXCEPTION 'TICKET_TAX_EXCEEDS_COST' USING ERRCODE='23514';
      END IF;
      cost_total := cost_total+row_cost;
      sale_total := sale_total+travel.ticket_amount(row_value->>'sell');
    END LOOP;
    IF buyer.credit_limit IS NOT NULL AND sale_total+(SELECT coalesce(sum(
      travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date)),0)
      FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,buyer.id)
      AND i.kind='receivable')>buyer.credit_limit THEN
      RAISE EXCEPTION 'TICKET_CREDIT_LIMIT_EXCEEDED' USING ERRCODE='23514';
    END IF;
    supplier_item := w.payable_item_id;
    entries := jsonb_build_array(
      travel.ticket_line('debit',w.currency,sale_total,'asset',jsonb_build_object('kind','control','purpose',ar_purpose,'scopeQualifier','default'),'ticket_customer',customer_item),
      travel.ticket_line('credit',w.currency,sale_total,'income',jsonb_build_object('kind','account','accountId',policy_settings->>'revenueAccountId')),
      travel.ticket_line('debit',w.currency,cost_total,'expense',jsonb_build_object('kind','account','accountId',policy_settings->>'costAccountId')),
      travel.ticket_line('credit',w.currency,cost_total,'liability',jsonb_build_object('kind','control','purpose','trade_payables','scopeQualifier','default'),'ticket_supplier',supplier_item)
    );
  ELSE
    n := 0;
    IF coalesce(jsonb_array_length(draft->'payments'),0) NOT BETWEEN 1 AND 24
      OR coalesce(jsonb_array_length(draft->'allocations'),0) NOT BETWEEN 1 AND 60 THEN
      RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'allocations') x GROUP BY x->>'itemId' HAVING count(*)>1) THEN
      RAISE EXCEPTION 'TICKET_DUPLICATE_ALLOCATION' USING ERRCODE='23514';
    END IF;
    FOR row_value IN SELECT value FROM jsonb_array_elements(draft->'payments') LOOP
      IF row_value->>'currency' IS DISTINCT FROM company.base_currency::text THEN
        RAISE EXCEPTION 'TICKET_BASE_CURRENCY_ONLY' USING ERRCODE='23514';
      END IF;
      IF row_value->>'method' IS NULL OR row_value->>'method' NOT IN ('cash','bank') THEN
        RAISE EXCEPTION 'TICKET_PAYMENT_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      IF (row_value->>'valueDate')::date IS NULL OR (row_value->>'valueDate')::date>record_day THEN
        RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM config.ticketing_cash_accounts a
        WHERE (a.tenant_id,a.company_id,a.account_id)=(t,c,(row_value->>'accountId')::uuid)
          AND a.method=row_value->>'method' AND a.effective_from<=record_day) THEN
        RAISE EXCEPTION 'TICKET_RECEIVING_ACCOUNT_INELIGIBLE' USING ERRCODE='23514';
      END IF;
      row_amount := travel.ticket_amount(row_value->>'amount');
      sale_total := sale_total+row_amount;
      entries := entries||jsonb_build_array(travel.ticket_line('debit',w.currency,row_amount,'asset',
        jsonb_build_object('kind','account','accountId',row_value->>'accountId')));
    END LOOP;
    FOR row_value IN SELECT value FROM jsonb_array_elements(draft->'allocations') ORDER BY value->>'itemId' LOOP
      row_amount := travel.ticket_amount(row_value->>'amount');
      SELECT * INTO item FROM finance.ticket_open_items o
        WHERE (o.tenant_id,o.company_id,o.id)=(t,c,(row_value->>'itemId')::uuid)
          AND o.party_id=buyer.id AND o.kind='receivable' AND o.accounting_date<=record_day FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514'; END IF;
      IF row_amount>travel.ticket_remaining(t,c,item.id,item.amount,'infinity'::date) THEN
        RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514';
      END IF;
      SELECT account_id INTO mapped_id FROM accounting.control_account_mappings m
      WHERE (m.tenant_id,m.company_id,m.purpose,m.scope_qualifier)=(t,c,item.purpose,'default') AND m.status='active';
      IF mapped_id IS DISTINCT FROM item.control_account_id THEN
        RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514';
      END IF;
      allocation_total := allocation_total+row_amount;
      entries := entries||jsonb_build_array(travel.ticket_line('credit',w.currency,row_amount,'asset',
        jsonb_build_object('kind','control','purpose',item.purpose,'scopeQualifier','default'),'ticket_customer',item.id));
    END LOOP;
    IF sale_total<>allocation_total THEN
      RAISE EXCEPTION 'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF sale_total>=1e16 OR cost_total>=1e16 THEN RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
  command := jsonb_strip_nulls(jsonb_build_object('kind','post','sourceModule','travel_ticketing',
    'sourceDocumentType',CASE WHEN w.kind='sale' THEN 'ticket_sale' ELSE 'receipt_voucher' END,
    'sourceDocumentId',w.id,'sourceEventId',w.id,'sourceEventVersion',w.revision,'idempotencyKey','travel-ticketing:'||w.id,
    'businessDate',draft->>'businessDate','accountingDate',to_char(record_day,'YYYY-MM-DD'),
    'description',CASE WHEN w.kind='sale' THEN 'Ticket sale' ELSE 'Receipt voucher' END,
    'backdateReason',draft->>'backdateReason','lines',entries));
  SELECT * INTO STRICT calc FROM accounting.review_journal_effect(command);
  IF calc.issue IS NOT NULL THEN RAISE EXCEPTION '%' ,calc.issue USING ERRCODE='23514'; END IF;
  IF (calc.effect->>'policyVersionId')::uuid IS DISTINCT FROM policy.id THEN
    RAISE EXCEPTION 'TICKET_POLICY_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('command',command,'effectHash',calc.effect_hash,'effect',calc.effect,
    'amount',sale_total::numeric(20,4)::text,'supplierAmount',CASE WHEN w.kind='sale' THEN cost_total::numeric(20,4)::text END,
    'ticketCount',n,'supplierItem',supplier_item,'arPurpose',ar_purpose);
END $$;


CREATE FUNCTION travel.ticket_nominated(t uuid,c uuid,actor uuid,subject text,day date)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.post')
    AND accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.post')
    AND (day>=(transaction_timestamp() AT TIME ZONE (SELECT timezone FROM platform.companies WHERE (tenant_id,id)=(t,c)))::date
      OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.backdate'))
$$;

CREATE FUNCTION travel.ticket_bump(t uuid,c uuid)
RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $$
  INSERT INTO finance.ticketing_report_versions AS old(tenant_id,company_id,version) VALUES(t,c,1)
    ON CONFLICT (tenant_id,company_id) DO UPDATE SET version=old.version+1
$$;

CREATE FUNCTION travel.ticketing_write(subject text,aal text,correlation text,action_name text,requested uuid,input jsonb)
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
  action_at timestamptz;
  journal uuid;
  updated_history jsonb;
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
    document_kind := w.kind;
    SELECT r.draft INTO STRICT draft FROM travel.ticket_revisions r
      WHERE (tenant_id,company_id,document_id,revision)=(t,c,w.id,w.revision);
  END IF;
  IF document_kind IS NULL OR document_kind NOT IN ('sale','receipt') THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
  draft_permission := CASE WHEN document_kind='sale' THEN 'travel.ticketing.draft' ELSE 'travel.ticketing.collect' END;
  permission := CASE
    WHEN action_name='approve' OR (action_name='check' AND actor IS DISTINCT FROM w.prepared_by) THEN 'travel.ticketing.approve'
    WHEN action_name='post' THEN 'travel.ticketing.post' ELSE draft_permission END;
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,permission)
    OR (document_kind='sale' AND action_name<>'post' AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')) THEN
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
  IF action_name IN ('create','revise') THEN
    draft := input->'draft';
    IF document_kind IS DISTINCT FROM draft->>'kind' OR draft->>'accountingDate' IS NULL OR draft->>'businessDate' IS NULL THEN
      RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'customerId')::uuid)
      AND p.kind IN ('agent','direct') AND (p.active OR document_kind='receipt');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_CUSTOMER_INELIGIBLE' USING ERRCODE='23514'; END IF;
    IF document_kind='sale' AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE
      (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid) AND p.kind='supplier' AND p.active) THEN
      RAISE EXCEPTION 'TICKET_SUPPLIER_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    IF action_name='create' THEN
      INSERT INTO travel.ticket_documents(id,tenant_id,company_id,kind,customer_id,accounting_date,currency,prepared_by,prepared_subject,payable_item_id)
        VALUES(accounting.journal_uuid_v7(),t,c,document_kind,(draft->>'customerId')::uuid,(draft->>'accountingDate')::date,
          draft->>'currency',actor,subject,CASE WHEN document_kind='sale' THEN accounting.journal_uuid_v7() END)
        RETURNING * INTO w;
    ELSE
      IF w.status<>'draft' OR w.prepared_by<>actor THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
      UPDATE travel.ticket_documents SET customer_id=(draft->>'customerId')::uuid,accounting_date=(draft->>'accountingDate')::date,
        currency=draft->>'currency',version=version+1,revision=revision+1,review=NULL,review_digest=NULL
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    END IF;
    INSERT INTO travel.ticket_revisions(id,tenant_id,company_id,document_id,revision,draft)
      VALUES(accounting.journal_uuid_v7(),t,c,w.id,w.revision,draft);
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
    digest := encode(sha256(convert_to(jsonb_build_array(draft,command,prepared->>'effectHash')::text,'UTF8')),'hex');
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
        OR (w.kind='sale' AND NOT accounting.workflow_actor_has(t,c,w.prepared_by,w.prepared_subject,'travel.ticketing.cost')) THEN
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
          document_number=(CASE WHEN document_kind='sale' THEN 'TS-' ELSE 'RV-' END)||(receipt->>'journalNumber'),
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


CREATE FUNCTION travel.assert_ticket_posting(command jsonb,receipt accounting.posting_authorizations,aal text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  w travel.ticket_documents%ROWTYPE;
BEGIN
  IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  SELECT * INTO w FROM travel.ticket_documents
    WHERE (tenant_id,company_id,id)=(receipt.tenant_id,receipt.company_id,(command->>'sourceDocumentId')::uuid);
  IF NOT FOUND OR w.status<>'posting' OR w.authorization_id IS DISTINCT FROM receipt.id
    OR receipt.prepared_by_id IS DISTINCT FROM w.prepared_by OR receipt.approved_by_id IS DISTINCT FROM w.approved_by
    OR w.executor_id IS DISTINCT FROM platform.current_actor_id() OR receipt.executor_id IS DISTINCT FROM w.executor_id
    OR command->>'kind' IS DISTINCT FROM 'post' OR command->>'sourceEventId' IS DISTINCT FROM w.id::text
    OR (command->>'sourceEventVersion')::int IS DISTINCT FROM w.revision
    OR command->>'sourceDocumentType' IS DISTINCT FROM (CASE WHEN w.kind='sale' THEN 'ticket_sale' ELSE 'receipt_voucher' END)
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,w.approved_by,w.approved_subject,'travel.ticketing.approve')
    OR (w.kind='sale' AND NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,w.approved_by,w.approved_subject,'travel.ticketing.cost'))
    OR (w.kind='receipt' AND NOT EXISTS (SELECT 1 FROM finance.ticket_receipt_allocations a
      WHERE (a.tenant_id,a.company_id,a.document_id)=(w.tenant_id,w.company_id,w.id)))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(command->'lines') l
      WHERE l->'target'->>'kind'='control' AND NOT EXISTS (SELECT 1 FROM finance.ticket_open_items i
        WHERE (i.tenant_id,i.company_id,i.id)=(w.tenant_id,w.company_id,(l->'subledger'->>'id')::uuid)
        AND (CASE WHEN i.kind='receivable' THEN 'ticket_customer' ELSE 'ticket_supplier' END)=l->'subledger'->>'type'))
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION accounting.workflow_receipt_check(command jsonb, receipt accounting.posting_authorizations, aal text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  w accounting.journal_workflows%ROWTYPE;
  issuer audit.journal_workflow_events%ROWTYPE;
  maker accounting.journal_workflow_revisions%ROWTYPE;
BEGIN
  IF command->>'sourceModule'='travel_ticketing' THEN
    PERFORM travel.assert_ticket_posting(command,receipt,aal);
    RETURN;
  END IF;
  IF command->>'sourceModule' <> 'manual_journal' THEN
    IF receipt.executor_id IS NOT NULL THEN
      RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501';
    END IF;
    RETURN;
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO w FROM accounting.journal_workflows
    WHERE (tenant_id,company_id,id)=(receipt.tenant_id,receipt.company_id,(command->>'sourceEventId')::uuid)
    FOR UPDATE;
  IF NOT FOUND OR w.status<>'posting' OR w.authorization_id IS DISTINCT FROM receipt.id
    OR w.id::text<>command->>'sourceDocumentId' OR w.kind<>command->>'kind'
    OR w.original_journal_id IS DISTINCT FROM (command->>'reversesId')::uuid THEN
    RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
  SELECT * INTO issuer FROM audit.journal_workflow_events
    WHERE (tenant_id,company_id,workflow_id,revision,authorization_id)=(w.tenant_id,w.company_id,w.id,w.revision,receipt.id)
      AND action='approve';
  SELECT * INTO maker FROM accounting.journal_workflow_revisions
    WHERE (tenant_id,company_id,workflow_id,revision)=(w.tenant_id,w.company_id,w.id,w.revision);
  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id OR maker.prepared_by_id IS DISTINCT FROM receipt.prepared_by_id
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,issuer.actor_id,issuer.actor_subject,'accounting.journal.approve')
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,maker.prepared_by_id,maker.prepared_subject,'accounting.journal.create')
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
END
$$;

CREATE FUNCTION travel.reject_ticket_journal_reversal()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE original uuid;
BEGIN
  IF TG_TABLE_NAME='journal_entries' THEN original:=NEW.reverses_id;
  ELSE original:=NEW.original_journal_id; END IF;
  IF original IS NOT NULL AND EXISTS (
    SELECT 1 FROM accounting.journal_entries j
      WHERE (j.tenant_id,j.company_id,j.id)=(NEW.tenant_id,NEW.company_id,original)
      AND j.source_module='travel_ticketing'
  ) THEN RAISE EXCEPTION 'TICKET_SOURCE_REVERSAL_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ticket_source_no_ledger_reversal BEFORE INSERT ON accounting.journal_entries
  FOR EACH ROW EXECUTE FUNCTION travel.reject_ticket_journal_reversal();
CREATE TRIGGER ticket_source_no_manual_reversal BEFORE INSERT ON accounting.journal_workflows
  FOR EACH ROW EXECUTE FUNCTION travel.reject_ticket_journal_reversal();

CREATE FUNCTION travel.ticket_document_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.status IN ('posted','cancelled') THEN
    RAISE EXCEPTION 'TICKET_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ticket_document_guard BEFORE UPDATE OR DELETE ON travel.ticket_documents
  FOR EACH ROW EXECUTE FUNCTION travel.ticket_document_guard();
CREATE TRIGGER ticket_document_no_truncate BEFORE TRUNCATE ON travel.ticket_documents
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION travel.ticket_document_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE w travel.ticket_documents%ROWTYPE;
BEGIN
  SELECT * INTO STRICT w FROM travel.ticket_documents
    WHERE (tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,NEW.id);
  IF w.status='posting' OR (w.status='posted' AND NOT EXISTS (
    SELECT 1 FROM accounting.journal_entries j
    WHERE (j.tenant_id,j.company_id,j.id)=(w.tenant_id,w.company_id,w.journal_id)
      AND j.source_module='travel_ticketing' AND j.source_document_id=w.id::text
      AND j.authorization_id=w.authorization_id AND j.posted_by_id=w.executor_id
  )) THEN RAISE EXCEPTION 'TICKET_POSTING_EVIDENCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF w.status<>'posted' THEN RETURN NULL; END IF;
  IF w.kind='sale' THEN
    IF (SELECT count(*) FROM travel.issued_ticket_occurrences o WHERE (o.tenant_id,o.company_id,o.document_id)=(w.tenant_id,w.company_id,w.id))<>w.ticket_count
      OR NOT EXISTS (SELECT 1 FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.document_id,i.id)=(w.tenant_id,w.company_id,w.id,w.id)
        AND i.kind='receivable' AND i.party_id=w.customer_id AND i.amount=w.amount)
      OR NOT EXISTS (SELECT 1 FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.document_id,i.id)=(w.tenant_id,w.company_id,w.id,w.payable_item_id)
        AND i.kind='payable' AND i.amount=w.supplier_amount)
      THEN RAISE EXCEPTION 'TICKET_POSTING_EVIDENCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  ELSE
    IF (SELECT sum(p.amount) FROM finance.ticket_receipt_payments p WHERE (p.tenant_id,p.company_id,p.document_id)=(w.tenant_id,w.company_id,w.id)) IS DISTINCT FROM w.amount
      OR (SELECT sum(a.amount) FROM finance.ticket_receipt_allocations a WHERE (a.tenant_id,a.company_id,a.document_id)=(w.tenant_id,w.company_id,w.id)) IS DISTINCT FROM w.amount
      THEN RAISE EXCEPTION 'TICKET_POSTING_EVIDENCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ticket_document_commit AFTER INSERT OR UPDATE ON travel.ticket_documents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION travel.ticket_document_commit();


CREATE FUNCTION travel.ticket_open_balances(t uuid,c uuid,as_of date)
RETURNS TABLE(id uuid,document_id uuid,party_id uuid,kind text,accounting_date date,due_date date,remaining numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH allocated AS (
    SELECT a.item_id,sum(a.amount) AS amount FROM finance.ticket_receipt_allocations a
    WHERE (a.tenant_id,a.company_id)=(t,c) AND a.accounting_date<=as_of GROUP BY a.item_id
  )
  SELECT i.id,i.document_id,i.party_id,i.kind,i.accounting_date,i.due_date,i.amount-coalesce(a.amount,0)
  FROM finance.ticket_open_items i LEFT JOIN allocated a ON a.item_id=i.id
  WHERE (i.tenant_id,i.company_id)=(t,c) AND i.accounting_date<=as_of
$$;

CREATE FUNCTION travel.ticket_document_view(w travel.ticket_documents,include_cost boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',w.id,'kind',w.kind,'status',w.status,'revision',w.revision,'version',w.version,
    'customerId',w.customer_id,'customer',p.name,'accountingDate',to_char(w.accounting_date,'YYYY-MM-DD'),'currency',w.currency,
    'preparedBy',w.prepared_by,'approvedBy',w.approved_by,'executorId',w.executor_id,'expiresAt',w.expires_at,
    'documentNumber',w.document_number,'journalId',w.journal_id,
    'amount',w.amount::text,'ticketCount',w.ticket_count,'createdAt',w.created_at,
    'reviewDigest',CASE WHEN include_cost OR w.kind='receipt' THEN w.review_digest END,
    'outstanding',CASE WHEN w.status='posted' AND w.kind='sale' THEN
        travel.ticket_remaining(w.tenant_id,w.company_id,w.id,w.amount,'infinity'::date)::text END
  ) || CASE WHEN include_cost THEN jsonb_build_object('supplierAmount',w.supplier_amount::text) ELSE '{}'::jsonb END
  FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(w.tenant_id,w.company_id,w.customer_id)
$$;

CREATE FUNCTION travel.ticket_control_accounts(t uuid,c uuid)
RETURNS TABLE(account_id uuid,kind text) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT m.account_id,CASE WHEN m.purpose='trade_payables' THEN 'payable' ELSE 'receivable' END
  FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id)=(t,c)
    AND m.purpose IN ('trade_receivables','b2b_agent_receivables','trade_payables')
  UNION
  SELECT i.control_account_id,i.kind FROM finance.ticket_open_items i
    WHERE (i.tenant_id,i.company_id)=(t,c)
  UNION
  SELECT l.account_id,CASE WHEN m.purpose='trade_payables' THEN 'payable' ELSE 'receivable' END
  FROM accounting.journal_lines l JOIN accounting.control_account_mappings m
    ON (m.tenant_id,m.company_id,m.id)=(l.tenant_id,l.company_id,l.control_mapping_id)
  WHERE (l.tenant_id,l.company_id)=(t,c)
    AND m.purpose IN ('trade_receivables','b2b_agent_receivables','trade_payables')
$$;

CREATE FUNCTION travel.ticket_dashboard(t uuid,c uuid,as_of date,first_day date,last_day date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH open_items AS MATERIALIZED (SELECT * FROM travel.ticket_open_balances(t,c,as_of)),
  party_totals AS (
    SELECT p.id,p.code,p.name,i.kind,sum(i.remaining) balance,
      coalesce(sum(i.remaining) FILTER (WHERE i.due_date<as_of),0) overdue
    FROM open_items i JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,i.party_id)
    GROUP BY p.id,p.code,p.name,i.kind HAVING sum(i.remaining)>0
  ),
  cash AS MATERIALIZED (
    SELECT m.account_id,a.code,a.name,m.method FROM config.ticketing_cash_accounts m JOIN accounting.accounts a
      ON (a.tenant_id,a.company_id,a.id)=(m.tenant_id,m.company_id,m.account_id)
    WHERE (m.tenant_id,m.company_id)=(t,c) AND m.effective_from<=as_of
      AND a.classification='asset' AND a.normal_balance='debit' AND NOT a.is_control_account
  ),
  control AS MATERIALIZED (SELECT * FROM travel.ticket_control_accounts(t,c)),
  selected AS (SELECT account_id FROM cash UNION SELECT account_id FROM control),
  gl AS (
    SELECT l.account_id,sum(l.base_debit-l.base_credit) balance FROM selected x
    JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.account_id)=(t,c,x.account_id)
    JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
    WHERE j.accounting_date<=as_of GROUP BY l.account_id
  ),
  cash_totals AS (
    SELECT coalesce(sum(g.balance),0) AS amount,
      coalesce(jsonb_agg(jsonb_build_object('id',a.account_id,'code',a.code,'name',a.name,'method',a.method,
        'balance',coalesce(g.balance,0)::text) ORDER BY a.code,a.account_id),'[]'::jsonb) breakdown
    FROM cash a LEFT JOIN gl g ON g.account_id=a.account_id
  ),
  ledger_controls AS (
    SELECT coalesce(sum(g.balance) FILTER (WHERE v.kind='receivable'),0) ar,
      coalesce(-sum(g.balance) FILTER (WHERE v.kind='payable'),0) ap
    FROM control v LEFT JOIN gl g ON g.account_id=v.account_id
  ),
  open_totals AS (
    SELECT coalesce(sum(balance) FILTER (WHERE kind='receivable'),0) ar,
      coalesce(sum(balance) FILTER (WHERE kind='payable'),0) ap FROM party_totals
  ),
  missing AS (
    SELECT coalesce(jsonb_agg(name ORDER BY name),'[]'::jsonb) entries FROM (
      SELECT 'cash or bank accounts' AS name WHERE
        (SELECT count(DISTINCT method) FROM cash)<>2 OR (SELECT count(*) FROM cash) <>
          (SELECT count(*) FROM config.ticketing_cash_accounts WHERE (tenant_id,company_id)=(t,c) AND effective_from<=as_of)
      UNION ALL
      SELECT 'receivable or payable controls' WHERE (
        SELECT count(DISTINCT m.purpose) FROM accounting.control_account_mappings m
        WHERE (m.tenant_id,m.company_id)=(t,c) AND m.status='active' AND m.scope_qualifier='default'
          AND m.purpose IN ('trade_receivables','b2b_agent_receivables','trade_payables'))<>3
      UNION ALL
      SELECT 'distinct receivable and payable controls' WHERE EXISTS (
        SELECT 1 FROM control m GROUP BY m.account_id HAVING count(DISTINCT m.kind)>1)
    ) checks
  )
  SELECT jsonb_build_object(
    'configured',missing.entries='[]'::jsonb,'missing',missing.entries,
    'complete',missing.entries='[]'::jsonb AND o.ar=l.ar AND o.ap=l.ap,
    'cashBankBalance',b.amount::text,'customerReceivables',o.ar::text,'outstandingPayables',o.ap::text,
    'totalBalance',(b.amount+o.ar)::text,'netAfterPayables',(b.amount+o.ar-o.ap)::text,'cashAccounts',b.breakdown,
    'reconciliation',jsonb_build_object('arGl',l.ar::text,'arDifference',(l.ar-o.ar)::text,'apGl',l.ap::text,'apDifference',(l.ap-o.ap)::text),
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
  FROM cash_totals b CROSS JOIN ledger_controls l CROSS JOIN open_totals o CROSS JOIN missing
$$;

CREATE FUNCTION travel.ticket_rank_page(t uuid,c uuid,as_of date,report_kind text,anchor jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH totals AS (
    SELECT p.id,p.code,p.name,sum(i.remaining) balance,
      coalesce(sum(i.remaining) FILTER (WHERE i.due_date<as_of),0) overdue
    FROM travel.ticket_open_balances(t,c,as_of) i JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,i.party_id)
    WHERE i.kind=report_kind GROUP BY p.id,p.code,p.name HAVING sum(i.remaining)>0
  ), page AS (
    SELECT * FROM totals r WHERE anchor IS NULL OR r.balance<(anchor->>0)::numeric
      OR (r.balance=(anchor->>0)::numeric AND r.id>(anchor->>1)::uuid)
    ORDER BY balance DESC,id LIMIT 51
  )
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(i)||jsonb_build_object('balance',i.balance::text,'overdue',i.overdue::text)
    ORDER BY i.balance DESC,i.id),'[]'::jsonb),'entries','[]'::jsonb,'party',NULL,
    'next',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT jsonb_build_array(balance::text,id) FROM page ORDER BY balance DESC,id OFFSET 49 LIMIT 1) END)
  FROM (SELECT * FROM page ORDER BY balance DESC,id LIMIT 50) i
$$;

CREATE FUNCTION travel.ticket_statement(t uuid,c uuid,party uuid,as_of date,first_day date,last_day date,anchor jsonb)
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
  page AS (
    SELECT e.*,w.document_number FROM activity e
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
      'remaining',e.remaining::text,'debit',e.debit::text,'credit',e.credit::text) ORDER BY e.day,e.id),'[]'::jsonb)
    FROM (SELECT * FROM page ORDER BY day,id LIMIT 50) e),
    'party',jsonb_build_object('id',p.id,'code',p.code,'name',p.name,
      'balance',travel.ticket_party_view(p,as_of)->>'outstanding','overdue',travel.ticket_party_view(p,as_of)->>'overdue'),
    'opening',CASE WHEN p.kind='supplier' THEN (-totals.opening)::text ELSE totals.opening::text END,
    'activityDebit',totals.debit::text,'activityCredit',totals.credit::text,
    'next',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT jsonb_build_array(to_char(day,'YYYY-MM-DD'),id) FROM page ORDER BY day,id OFFSET 49 LIMIT 1) END)
  FROM travel.ticket_parties p CROSS JOIN totals WHERE (p.tenant_id,p.company_id,p.id)=(t,c,party)
$$;


CREATE FUNCTION travel.ticketing_read(subject text,aal text,view_name text,requested uuid,input jsonb)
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
      JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id)=(t,c)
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
    SELECT r.draft INTO STRICT draft FROM travel.ticket_revisions r WHERE
      (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
    SELECT * INTO STRICT party FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id);
    draft_permission:=CASE WHEN w.kind='sale' THEN 'travel.ticketing.draft' ELSE 'travel.ticketing.collect' END;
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
  token:=encode(sha256(convert_to(jsonb_build_array(company.base_currency,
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
    'inclusion','Posted base-currency ticket open items and allocations as of date; committed GL for mapped accounts; activity by accounting date.');
  dashboard:=travel.ticket_dashboard(t,c,as_of,first_day,last_day);
  IF view_name='dashboard' THEN RETURN metadata||dashboard; END IF;
  IF view_name='statement' THEN page:=travel.ticket_statement(t,c,requested,as_of,first_day,last_day,anchor);
  ELSE page:=travel.ticket_rank_page(t,c,as_of,CASE WHEN view_name='receivables' THEN 'receivable' ELSE 'payable' END,anchor); END IF;
  IF page IS NULL THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN metadata||page||jsonb_build_object('complete',dashboard->'complete');
END $$;

-- Private helpers have no runtime grants. Only the versioned business boundaries are callable.
DO $$
DECLARE f regprocedure;
  external_role text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='travel' AND (p.proname LIKE 'ticket%' OR p.proname IN ('assert_ticket_posting','reject_ticket_journal_reversal')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,erp_app_runtime',f);
    FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,external_role);
      END IF;
    END LOOP;
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA travel TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION travel.ticketing_read(text,text,text,uuid,jsonb) TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION travel.ticketing_write(text,text,text,text,uuid,jsonb) TO erp_app_runtime;
COMMIT;
