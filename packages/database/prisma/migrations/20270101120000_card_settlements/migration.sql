-- ADR-068. Card settings apply prospectively. Captures snapshot both GL legs.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE finance.card_bank_settings(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,bank_id uuid NOT NULL,clearing_id uuid NOT NULL,expense_id uuid NOT NULL,
 enabled boolean NOT NULL,fee_rate numeric(8,4) NOT NULL CHECK(fee_rate>=0 AND fee_rate<100),
 delay_days int NOT NULL CHECK(delay_days BETWEEN 0 AND 365), version int NOT NULL CHECK(version>0),
 PRIMARY KEY(tenant_id,company_id,bank_id), CHECK(bank_id<>clearing_id AND clearing_id<>expense_id AND bank_id<>expense_id),
 FOREIGN KEY(tenant_id,company_id,bank_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,clearing_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,expense_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT
);
ALTER TABLE finance.card_bank_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.card_bank_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.card_bank_settings FROM PUBLIC,erp_app_runtime;
CREATE POLICY card_configuration ON finance.card_bank_settings TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK(accounting.journal_company_scope(tenant_id,company_id));


-- ADR-068. A capture is evidence of gross receipt from the buyer. The destination
-- bank remains on its tender row for traceability; clearing takes the GL debit.
CREATE TABLE finance.card_captures (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid,
  bank_id uuid NOT NULL,
  clearing_id uuid NOT NULL,
  expense_id uuid NOT NULL,
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  amount numeric(20,4) NOT NULL CHECK (amount>0 AND amount=round(amount,2)),
  fee numeric(20,4) NOT NULL CHECK (fee>=0 AND fee<amount AND fee=round(fee,2)),
  fee_rate numeric(7,4) CHECK (fee_rate>=0 AND fee_rate<100 AND fee=round(amount*fee_rate/100,2)),
  brand text CHECK (brand IN ('visa','mastercard','amex','other')),
  expected_on date NOT NULL,
  captured_on date NOT NULL CHECK (expected_on>=captured_on),
  reference varchar(120) NOT NULL CHECK (btrim(reference)<>'' AND reference !~ '([0-9][ -]?){13}'),
  voucher_id uuid NOT NULL,
  sale_id uuid NOT NULL CHECK (sale_id<>voucher_id),
  line_number integer NOT NULL CHECK (line_number BETWEEN 1 AND 24),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,voucher_id,line_number),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,bank_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,clearing_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,expense_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,sale_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,voucher_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,voucher_id,line_number)
    REFERENCES finance.ticket_receipt_payments(tenant_id,company_id,document_id,line_number) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (bank_id<>clearing_id AND bank_id<>expense_id AND expense_id<>clearing_id)
);
CREATE UNIQUE INDEX card_captures_bank_reference ON finance.card_captures(tenant_id,company_id,bank_id,upper(btrim(reference)));
CREATE INDEX card_captures_sale ON finance.card_captures(tenant_id,company_id,sale_id);
CREATE INDEX card_captures_due ON finance.card_captures(tenant_id,company_id,branch_id,expected_on,id);
ALTER TABLE finance.card_captures ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.card_captures FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.card_captures FROM PUBLIC,erp_app_runtime;
CREATE POLICY card_captures_read ON finance.card_captures FOR SELECT USING (
  accounting.journal_company_scope(tenant_id,company_id)
  AND (platform.operating_branch() IS NULL OR branch_id=platform.operating_branch()));
CREATE POLICY card_captures_add ON finance.card_captures FOR INSERT WITH CHECK (
  accounting.journal_company_scope(tenant_id,company_id)
  AND (platform.operating_branch() IS NULL OR branch_id=platform.operating_branch()));

CREATE FUNCTION finance.card_capture_mapping(t uuid,c uuid,ccy text,account_day date,leg jsonb)
RETURNS finance.card_bank_settings LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $body$
DECLARE
  details jsonb:=leg->'card';
  cfg finance.card_bank_settings%ROWTYPE;
  gross numeric;
  charge numeric;
  captured date;
  expected date;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR platform.current_actor_id() IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(details) IS DISTINCT FROM 'object'
    OR leg-ARRAY['accountId','amount','method','reference','valueDate','currency','card']<>'{}'::jsonb
    OR leg->>'method' IS DISTINCT FROM 'bank' OR leg->>'currency' IS DISTINCT FROM ccy
    OR jsonb_typeof(leg->'reference') IS DISTINCT FROM 'string'
    OR length(btrim(leg->>'reference')) NOT BETWEEN 1 AND 120
    OR leg->>'reference' ~ '([0-9][ -]?){13}'
    OR jsonb_typeof(leg->'amount') IS DISTINCT FROM 'string'
    OR coalesce(leg->>'valueDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR details-ARRAY['expectedDate','fee','feeRate','brand']<>'{}'::jsonb
    OR coalesce(details->>'expectedDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR jsonb_typeof(details->'fee') IS DISTINCT FROM 'string'
    OR (details ? 'brand' AND coalesce(details->>'brand','') NOT IN ('visa','mastercard','amex','other'))
    OR (details ? 'feeRate' AND (jsonb_typeof(details->'feeRate') IS DISTINCT FROM 'string'
      OR details->>'feeRate' !~ '^(0|[1-9][0-9]?)([.][0-9]{1,4})?$'))
  THEN RAISE EXCEPTION 'CARD_INVALID' USING ERRCODE='23514'; END IF;
  BEGIN
    captured:=(leg->>'valueDate')::date;
    expected:=(details->>'expectedDate')::date;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RAISE EXCEPTION 'CARD_INVALID' USING ERRCODE='23514';
  END;
  gross:=travel.ticket_amount(leg->>'amount');
  charge:=travel.ticket_amount(details->>'fee',true);
  IF account_day IS NULL OR captured>account_day OR expected<captured OR gross<>round(gross,2)
    OR charge<>round(charge,2) OR charge>=gross
    OR (details ? 'feeRate' AND charge<>round(gross*(details->>'feeRate')::numeric/100,2))
  THEN RAISE EXCEPTION 'CARD_INVALID' USING ERRCODE='23514'; END IF;

  -- Pin the exact mapping for both the engine review and its capture evidence.
  SELECT s.* INTO cfg FROM finance.card_bank_settings s
    JOIN platform.companies co ON (co.tenant_id,co.id,co.base_currency)=(t,c,ccy)
    JOIN config.currencies u ON u.code=co.base_currency AND u.minor_unit_scale=2
    JOIN accounting.accounts b ON (b.tenant_id,b.company_id,b.id)=(t,c,s.bank_id)
    JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,s.clearing_id)
    JOIN accounting.accounts e ON (e.tenant_id,e.company_id,e.id)=(t,c,s.expense_id)
    WHERE (s.tenant_id,s.company_id,s.bank_id)=(t,c,(leg->>'accountId')::uuid) AND s.enabled
      AND travel.ticket_receiving_method(b,ccy)='bank'
      AND (b.effective_from IS NULL OR b.effective_from<=captured) AND (b.effective_to IS NULL OR b.effective_to>=account_day)
      AND a.classification='asset' AND a.normal_balance='debit' AND a.status='active'
      AND a.is_posting_account AND NOT a.is_control_account AND NOT a.is_contra
      AND travel.ticket_receiving_method(a,ccy) IS NULL
      AND (a.currency_code IS NULL OR a.currency_code=ccy)
      AND (a.effective_from IS NULL OR a.effective_from<=account_day) AND (a.effective_to IS NULL OR a.effective_to>=account_day)
      AND e.classification='expense' AND e.normal_balance='debit' AND e.status='active'
      AND e.is_posting_account AND NOT e.is_control_account AND NOT e.is_contra
      AND (e.currency_code IS NULL OR e.currency_code=ccy)
      AND (e.effective_from IS NULL OR e.effective_from<=account_day) AND (e.effective_to IS NULL OR e.effective_to>=account_day)
    FOR SHARE OF s,b,a,e;
  IF NOT FOUND THEN RAISE EXCEPTION 'CARD_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN cfg;
END
$body$;
REVOKE ALL ON FUNCTION finance.card_capture_mapping(uuid,uuid,text,date,jsonb) FROM PUBLIC,erp_app_runtime;


-- Record a capture only when a sale-linked voucher completes its posted transition.
-- Both direct and approved posting paths have already inserted the tender, allocation
-- and immutable journal inside this transaction. A mismatch rolls back all of them.
CREATE FUNCTION finance.record_card_captures() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $body$
DECLARE
  t uuid:=NEW.tenant_id;
  c uuid:=NEW.company_id;
  doc jsonb;
  source_plan jsonb;
  branch uuid;
  leg jsonb;
  pos integer;
  cfg finance.card_bank_settings%ROWTYPE;
  constraint_id text;
BEGIN
  SELECT r.draft INTO STRICT doc FROM travel.ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,NEW.id,NEW.revision);
  IF NOT jsonb_path_exists(doc,'$.payments[*].card') THEN RETURN NEW; END IF;
  SELECT sj.branch_id,sr.collection_plan INTO branch,source_plan
  FROM travel.ticket_documents s
  JOIN travel.current_ticket_revisions sr ON (sr.tenant_id,sr.company_id,sr.document_id,sr.revision)=(t,c,s.id,s.revision)
  JOIN accounting.journal_entries sj ON (sj.tenant_id,sj.company_id,sj.id)=(t,c,s.journal_id)
  JOIN accounting.journal_entries vj ON (vj.tenant_id,vj.company_id,vj.id)=(t,c,NEW.journal_id)
    AND vj.branch_id IS NOT DISTINCT FROM sj.branch_id
    AND vj.source_document_type='receipt_voucher' AND vj.source_document_id::text=NEW.id::text
  JOIN finance.ticket_receipt_allocations al ON (al.tenant_id,al.company_id,al.document_id,al.item_id,al.amount)
    =(t,c,NEW.id,s.id,NEW.amount)
  WHERE (s.tenant_id,s.company_id,s.id,s.revision,s.kind,s.status,s.customer_id,s.currency)
    =(t,c,NEW.plan_sale_id,NEW.plan_revision,'sale','posted',NEW.customer_id,NEW.currency);
  IF NOT FOUND OR jsonb_array_length(doc->'allocations') IS DISTINCT FROM 1
    OR source_plan->'payments' IS DISTINCT FROM doc->'payments'
  THEN RAISE EXCEPTION 'CARD_RECEIPT_REQUIRED' USING ERRCODE='23514'; END IF;

  FOR leg,pos IN SELECT p,ord FROM jsonb_array_elements(doc->'payments') WITH ORDINALITY AS rows(p,ord)
    WHERE p ? 'card' ORDER BY (p->>'accountId')::uuid,upper(btrim(p->>'reference'))
  LOOP
    cfg:=finance.card_capture_mapping(t,c,NEW.currency,NEW.accounting_date,leg);
    BEGIN
      INSERT INTO finance.card_captures (tenant_id,company_id,branch_id,bank_id,clearing_id,expense_id,
        currency,amount,fee,fee_rate,brand,expected_on,captured_on,reference,voucher_id,sale_id,line_number)
      SELECT t,c,branch,cfg.bank_id,cfg.clearing_id,cfg.expense_id,p.currency,p.amount,
        (leg#>>'{card,fee}')::numeric,(leg#>>'{card,feeRate}')::numeric,leg#>>'{card,brand}',
        (leg#>>'{card,expectedDate}')::date,p.value_date,btrim(p.reference),NEW.id,NEW.plan_sale_id,p.line_number
      FROM finance.ticket_receipt_payments p
      WHERE (p.tenant_id,p.company_id,p.document_id,p.line_number)=(t,c,NEW.id,pos)
        AND (p.account_id,p.method,p.currency,p.amount,p.reference,p.value_date)
          =(cfg.bank_id,'bank',NEW.currency,travel.ticket_amount(leg->>'amount'),leg->>'reference',(leg->>'valueDate')::date);
      IF NOT FOUND THEN RAISE EXCEPTION 'CARD_LEDGER_MISMATCH' USING ERRCODE='23514'; END IF;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS constraint_id=CONSTRAINT_NAME;
      IF constraint_id='card_captures_bank_reference' THEN
        RAISE EXCEPTION 'CARD_REFERENCE_DUPLICATE' USING ERRCODE='23514';
      END IF;
      RAISE;
    END;
  END LOOP;

  -- Reconcile the whole split, including ordinary bank rows using the same bank.
  IF EXISTS (
    WITH expected AS (
      SELECT coalesce(k.clearing_id,p.account_id) AS account_id,sum(p.amount) AS total
      FROM finance.ticket_receipt_payments p
      LEFT JOIN finance.card_captures k ON (k.tenant_id,k.company_id,k.voucher_id,k.line_number)=(t,c,NEW.id,p.line_number)
      WHERE (p.tenant_id,p.company_id,p.document_id)=(t,c,NEW.id) GROUP BY 1
    ), actual AS (
      SELECT l.account_id,sum(l.base_debit) AS total FROM accounting.journal_lines l
      WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,NEW.journal_id) AND l.base_debit>0 GROUP BY 1
    )
    SELECT FROM expected FULL JOIN actual USING (account_id) WHERE expected.total IS DISTINCT FROM actual.total
  ) THEN RAISE EXCEPTION 'CARD_LEDGER_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$body$;
REVOKE ALL ON FUNCTION finance.record_card_captures() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER ticket_posted_card_captures AFTER UPDATE OF status ON travel.ticket_documents
  FOR EACH ROW WHEN (NEW.kind='receipt' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION finance.record_card_captures();

-- Payment corrections may still edit ordinary legs. Compare the complete multiset
-- of card legs, allowing harmless decimal formatting and row ordering differences.
CREATE FUNCTION finance.receipt_card_legs(payments jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $body$
  SELECT coalesce(jsonb_agg(norm ORDER BY norm),'[]'::jsonb)
  FROM (
    SELECT p || jsonb_build_object('amount',(p->>'amount')::numeric,
      'card', (p->'card') || jsonb_build_object('fee',(p#>>'{card,fee}')::numeric) ||
        CASE WHEN (p->'card') ? 'feeRate' THEN jsonb_build_object('feeRate',(p#>>'{card,feeRate}')::numeric)
        ELSE '{}'::jsonb END) AS norm
    FROM jsonb_array_elements(payments) p WHERE p ? 'card'
  ) card_rows
$body$;
REVOKE ALL ON FUNCTION finance.receipt_card_legs(jsonb) FROM PUBLIC,erp_app_runtime;


-- Match only the expected gateway expressions. Stop on migration drift rather
-- than silently retaining a bank debit or replacing unrelated logic.
DO $install_card_receipts$
DECLARE
  patch record;
  code text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('travel.ticket_prepare(travel.ticket_documents,jsonb)'::regprocedure,
      $before$jsonb_build_object('kind','account','accountId',row_value->>'accountId')$before$,
      $after$jsonb_build_object('kind','account','accountId',CASE
          WHEN w.kind='receipt' AND row_value ? 'card' THEN
            (finance.card_capture_mapping(t,c,w.currency,record_day,row_value)).clearing_id::text
          ELSE row_value->>'accountId' END)$after$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
      $before$IF input ? 'planSource' THEN$before$,
      $after$IF jsonb_path_exists(input,'$.collectionPlan.payments[*].card') THEN
      IF document_kind<>'sale' OR NOT record_receipt OR direct_rule IS NULL THEN
        RAISE EXCEPTION 'CARD_RECEIPT_REQUIRED' USING ERRCODE='23514';
      END IF;
      PERFORM finance.card_capture_mapping(t,c,draft->>'currency',(draft->>'accountingDate')::date,leg_row)
        FROM jsonb_array_elements(input#>'{collectionPlan,payments}') leg_row WHERE leg_row ? 'card';
      IF EXISTS (SELECT FROM jsonb_array_elements(input#>'{collectionPlan,payments}') leg_row
          WHERE leg_row ? 'card' GROUP BY (leg_row->>'accountId')::uuid,upper(btrim(leg_row->>'reference')) HAVING count(*)>1)
      THEN RAISE EXCEPTION 'CARD_REFERENCE_DUPLICATE' USING ERRCODE='23514'; END IF;
    END IF;
    IF jsonb_path_exists(draft,'$.payments[*].card') AND
       (document_kind<>'receipt' OR action_name<>'create' OR NOT (input ? 'planSource')) THEN
      RAISE EXCEPTION 'CARD_RECEIPT_REQUIRED' USING ERRCODE='23514';
    END IF;
    IF action_name='revise' AND document_kind='receipt' AND EXISTS (
      SELECT FROM travel.ticket_revisions r
        WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
        AND jsonb_path_exists(r.draft,'$.payments[*].card'))
    THEN RAISE EXCEPTION 'CARD_CAPTURE_LOCKED' USING ERRCODE='23514'; END IF;
    IF input ? 'planSource' THEN$after$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
      $before$IF source_sale.id IS NULL OR jsonb_array_length(draft->'allocations')<>1$before$,
      $after$IF EXISTS (SELECT FROM (SELECT tenant_id,company_id,document_id,revision,collection_plan FROM travel.current_ticket_revisions) r
        WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,source_sale.id,source_sale.revision)
          AND (jsonb_path_exists(r.collection_plan,'$.payments[*].card') OR jsonb_path_exists(draft,'$.payments[*].card'))
          AND r.collection_plan->'payments' IS DISTINCT FROM draft->'payments')
      THEN RAISE EXCEPTION 'CARD_RECEIPT_REQUIRED' USING ERRCODE='23514'; END IF;
      IF source_sale.id IS NULL OR jsonb_array_length(draft->'allocations')<>1$after$),
    ('finance._review_credit_event(text,text,text,jsonb,boolean,finance.payment_approval_requests,text)'::regprocedure,
      $before$amt:=travel.validate_collection_rows(t,c,ccy,d,legs);$before$,
      $after$IF jsonb_path_exists(legs,'$[*].card') THEN RAISE EXCEPTION 'CARD_RECEIPT_REQUIRED' USING ERRCODE='23514'; END IF;
   amt:=travel.validate_collection_rows(t,c,ccy,d,legs);$after$),
    ('travel.receipt_edit_info(travel.ticket_documents,text)'::regprocedure,
      $before$'valueDate',p->>'valueDate','amount',p->>'amount') ORDER BY v.id,seq)$before$,
      $after$'valueDate',p->>'valueDate','amount',p->>'amount') ||
         CASE WHEN p ? 'card' THEN jsonb_build_object('card',p->'card') ELSE '{}'::jsonb END ORDER BY v.id,seq)$after$),
    ('travel.receipt_control(text,text,text,jsonb,text)'::regprocedure,
      $before$rows_after:=change->'payments';$before$,
      $after$rows_after:=change->'payments';
   IF finance.receipt_card_legs(rows_before) IS DISTINCT FROM finance.receipt_card_legs(rows_after)
   THEN RAISE EXCEPTION 'CARD_CAPTURE_LOCKED' USING ERRCODE='23514'; END IF;$after$),
    ('travel.receipt_control(text,text,text,jsonb,text)'::regprocedure,
      $before$jsonb_array_elements(rows_after) x WHERE x-ARRAY['accountId','amount','method','reference','valueDate','currency']$before$,
      $after$jsonb_array_elements(rows_after) x WHERE x-ARRAY['accountId','amount','method','reference','valueDate','currency','card']$after$),
    ('travel.apply_receipt_difference(travel.ticket_documents,text,text,uuid,integer,jsonb,jsonb,jsonb,jsonb,text)'::regprocedure,
      $before$new_paid:=travel.validate_collection_rows(t,c,w.currency,w.accounting_date,plan->'payments');$before$,
      $after$IF finance.receipt_card_legs(prior_plan->'payments') IS DISTINCT FROM finance.receipt_card_legs(plan->'payments')
    THEN RAISE EXCEPTION 'CARD_CAPTURE_LOCKED' USING ERRCODE='23514'; END IF;
    new_paid:=travel.validate_collection_rows(t,c,w.currency,w.accounting_date,plan->'payments');$after$),
    ('travel.apply_receipt_difference(travel.ticket_documents,text,text,uuid,integer,jsonb,jsonb,jsonb,jsonb,text)'::regprocedure,
      $before$p-ARRAY['accountId','amount','method','reference','valueDate','currency']$before$,
      $after$p-ARRAY['accountId','amount','method','reference','valueDate','currency','card']$after$)
  ) AS changes(proc,needle,replacement) LOOP
    code:=replace(pg_get_functiondef(patch.proc),chr(13),'');
    IF cardinality(string_to_array(code,patch.needle)) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'ADR-068 gateway drift in %', patch.proc;
    END IF;
    EXECUTE replace(code,patch.needle,patch.replacement);
  END LOOP;
END
$install_card_receipts$;


CREATE TABLE finance.card_operations(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL,operation_id uuid NOT NULL,
 actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN('configure','reschedule','settle','exception')),
 details jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,operation_id),FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
CREATE TABLE finance.card_exceptions(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, capture_id uuid NOT NULL, operation_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('dispute','release','chargeback','recovery')), happened_on date NOT NULL,
 reference text NOT NULL, reason text NOT NULL, journal_id uuid,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,operation_id),FOREIGN KEY(tenant_id,company_id,capture_id) REFERENCES finance.card_captures(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT,
 CHECK((kind IN('chargeback','recovery'))=(journal_id IS NOT NULL))
);
CREATE INDEX card_exception_history ON finance.card_exceptions(tenant_id,company_id,capture_id,created_at DESC);
CREATE UNIQUE INDEX card_exception_evidence ON finance.card_exceptions(tenant_id,company_id,capture_id,kind,upper(reference)) WHERE journal_id IS NOT NULL;
CREATE INDEX card_reschedules ON finance.card_operations(tenant_id,company_id,(details->>'id'),created_at DESC) WHERE kind='reschedule';
DO $rls$
DECLARE rel regclass;
BEGIN
 FOREACH rel IN ARRAY ARRAY['finance.card_operations'::regclass,'finance.card_exceptions'::regclass] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
  EXECUTE format('CREATE POLICY card_history ON %s FOR SELECT TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id))',rel);
  EXECUTE format('CREATE POLICY card_evidence ON %s FOR INSERT TO erp_migrator WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))',rel);
 END LOOP;
END $rls$;


-- ADR-068. Settlements are append-only. A capture can belong to exactly one deposit.
CREATE TABLE finance.card_payouts (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, branch_id uuid, bank_id uuid NOT NULL,
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'), paid_on date NOT NULL,
 gross numeric(20,4) NOT NULL, fee numeric(20,4) NOT NULL, net numeric(20,4) NOT NULL,
 reference text NOT NULL CHECK(reference=btrim(reference) AND length(reference) BETWEEN 1 AND 150),
 actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, fingerprint text NOT NULL, journal_id uuid NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,operation_id),
 CHECK(gross>fee AND fee>=0 AND net=gross-fee AND gross=round(gross,2) AND fee=round(fee,2)),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,bank_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX card_bank_deposit_ref ON finance.card_payouts(tenant_id,company_id,bank_id,upper(reference));
CREATE INDEX card_payout_period ON finance.card_payouts(tenant_id,company_id,paid_on);
CREATE TABLE finance.card_payout_lines (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, payout_id uuid NOT NULL, capture_id uuid NOT NULL,
 fee numeric(20,4) NOT NULL CHECK(fee>=0 AND fee=round(fee,2)),
 PRIMARY KEY(tenant_id,company_id,capture_id),
 FOREIGN KEY(tenant_id,company_id,payout_id) REFERENCES finance.card_payouts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,capture_id) REFERENCES finance.card_captures(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE INDEX card_payout_batch ON finance.card_payout_lines(tenant_id,company_id,payout_id);
ALTER TABLE finance.card_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.card_payouts FORCE ROW LEVEL SECURITY;
ALTER TABLE finance.card_payout_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.card_payout_lines FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.card_payouts,finance.card_payout_lines FROM PUBLIC,erp_app_runtime;
CREATE POLICY payout_read ON finance.card_payouts FOR SELECT TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY payout_add ON finance.card_payouts FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND actor=platform.current_actor_id());
CREATE POLICY payout_line_read ON finance.card_payout_lines FOR SELECT TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY payout_line_add ON finance.card_payout_lines FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND EXISTS (
  SELECT 1 FROM finance.card_payouts p WHERE (p.tenant_id,p.company_id,p.id,p.actor)=
   (card_payout_lines.tenant_id,card_payout_lines.company_id,card_payout_lines.payout_id,platform.current_actor_id())));

-- The journal gateway rechecks the same scope, actor and effect-bound mandate at execution.
CREATE FUNCTION finance.card_authority(sub text,cmd jsonb,proof accounting.posting_authorizations)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $card$
DECLARE typ text:=cmd->>'sourceDocumentType';
BEGIN
 IF cmd->>'sourceModule' IS DISTINCT FROM 'travel_ticketing' OR cmd->>'kind' IS DISTINCT FROM 'post'
  OR (typ IN ('card_settlement','card_chargeback','card_recovery')) IS NOT TRUE
  OR cmd->>'sourceEventId' IS DISTINCT FROM cmd->>'sourceDocumentId'
  OR cmd->>'idempotencyKey' IS DISTINCT FROM typ||':'||(cmd->>'sourceEventId')
  OR proof.prepared_by_id IS DISTINCT FROM platform.current_actor_id() OR proof.executor_id IS DISTINCT FROM proof.prepared_by_id
  OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
  OR proof.ticket_sale_policy_id IS NULL
  OR proof.ticket_sale_policy_id IS DISTINCT FROM finance.credit_owner(sub,(cmd->>'accountingDate')::date,typ='card_chargeback')
  OR proof.request_hash IS DISTINCT FROM accounting.journal_request_hash(cmd)
  OR proof.evidence_ref IS DISTINCT FROM 'ticket-card-policy:'||accounting.journal_effect_digest(jsonb_build_array(
    proof.tenant_id,proof.company_id,proof.prepared_by_id,proof.ticket_sale_policy_id,proof.request_hash,proof.effect_hash))
 THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
END $card$;
REVOKE ALL ON FUNCTION finance.card_authority(text,jsonb,accounting.posting_authorizations) FROM PUBLIC,erp_app_runtime;

DO $card_gateway$
DECLARE def text; anchor text:='ticket-(sale|collection|voucher|adjustment|credit)-policy';
BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT def FROM pg_constraint
  WHERE conrelid='accounting.posting_authorizations'::regclass AND conname='ck_posting_authorization_issuer';
 IF strpos(def,anchor)=0 THEN RAISE EXCEPTION 'Unexpected card posting authority constraint'; END IF;
 ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer;
 EXECUTE 'ALTER TABLE accounting.posting_authorizations ADD CONSTRAINT ck_posting_authorization_issuer '||
   replace(def,anchor,'ticket-(sale|collection|voucher|adjustment|credit|card)-policy');

 def:=pg_get_functiondef('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure);
 anchor:=$a$IF a.evidence_ref LIKE 'ticket-credit-policy:%'$a$;
 IF array_length(string_to_array(def,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected journal authority guard'; END IF;
 EXECUTE replace(def,anchor,$b$IF a.evidence_ref LIKE 'ticket-card-policy:%'
    OR command->>'sourceDocumentType' IN ('card_settlement','card_chargeback','card_recovery') THEN
  PERFORM finance.card_authority(subject,command,a); RETURN;
 END IF;
 $b$||anchor);

 def:=pg_get_functiondef('accounting.resolve_journal_effect(jsonb,uuid)'::regprocedure);
 anchor:=$a$'receipt_adjustment','party_credit'$a$;
 IF array_length(string_to_array(def,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected journal source guard'; END IF;
 EXECUTE replace(def,anchor,anchor||$b$,'card_settlement','card_chargeback','card_recovery'$b$);
END $card_gateway$;

CREATE FUNCTION finance.card_payout_actor(sub text,b uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $card$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR platform.current_scope_level() IS DISTINCT FROM 'company'
    OR a IS NULL OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,a,sub,'accounting.ledger.read') IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.collect') IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF platform.operating_branch() IS NOT NULL AND b IS DISTINCT FROM platform.operating_branch()
    OR platform.staff_branch_ids() IS NOT NULL AND (b=ANY(platform.staff_branch_ids())) IS NOT TRUE
    OR (b IS NOT NULL AND NOT EXISTS(SELECT FROM platform.branches WHERE (tenant_id,company_id,id,status)=(t,c,b,'active')))
 THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
END $card$;
REVOKE ALL ON FUNCTION finance.card_payout_actor(text,uuid) FROM PUBLIC,erp_app_runtime;

-- Invoked only by trusted card command functions under the company's transaction lock.
-- This is a receipt of net proceeds, or a linked processor withdrawal or recovery.
CREATE FUNCTION finance.card_journal(sub text,input jsonb,typ text,doc uuid,b uuid,bank uuid,
 ccy text,gross_value numeric,bank_value numeric,entries jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $card$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 d date:=(input->>'date')::date; today date; ref text:=btrim(input->>'reference');
 why text:=nullif(btrim(input->>'backdateReason'),''); paying boolean:=typ='card_chargeback';
 category text:=CASE WHEN paying THEN 'payment' ELSE 'receipt' END;
 policy uuid; cmd jsonb; effect record; proof uuid; stamp timestamptz; finger text; receipt jsonb; j uuid;
BEGIN
 PERFORM finance.card_payout_actor(sub,b);
 SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO STRICT today
  FROM platform.companies WHERE (tenant_id,id,status,base_currency)=(t,c,'active',ccy);
 IF doc IS NULL OR (input->>'operationId')::uuid IS NULL OR typ NOT IN ('card_settlement','card_chargeback','card_recovery')
    OR coalesce(length(ref),0) NOT BETWEEN 1 AND 150 OR ref ~ '[[:cntrl:]]'
    OR d IS NULL OR d>today OR d::text IS DISTINCT FROM input->>'date'
    OR bank_value IS NULL OR gross_value IS NULL OR bank_value<=0 OR gross_value<bank_value
    OR bank_value<>round(bank_value,2) OR gross_value<>round(gross_value,2)
 THEN RAISE EXCEPTION 'CARD_INVALID_PAYOUT' USING ERRCODE='23514'; END IF;
 IF d<today AND (coalesce(length(why),0) NOT BETWEEN 10 AND 500 OR
    accounting.workflow_actor_has(t,c,a,sub,'accounting.journal.backdate') IS NOT TRUE)
 THEN RAISE EXCEPTION 'JOURNAL_BACKDATE_REASON_REQUIRED' USING ERRCODE='42501'; END IF;
 policy:=finance.credit_owner(sub,d,paying);
 IF policy IS NULL THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 -- Some local profiles predate the custom approval matrix. Never bypass an active approval.
 IF to_regprocedure('finance.needs_review(text,numeric,jsonb)') IS NOT NULL THEN
  IF finance.needs_review(category,gross_value,CASE WHEN b IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(b) END) IS NOT FALSE
  THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 ELSIF finance.payment_approval_active() IS NOT FALSE THEN
  RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501';
 END IF;
 PERFORM travel.validate_collection_rows(t,c,ccy,d,jsonb_build_array(jsonb_build_object(
  'currency',ccy,'valueDate',d,'reference',ref,'method','bank','accountId',bank,'amount',bank_value::numeric(20,4)::text)));
 cmd:=jsonb_strip_nulls(jsonb_build_object('kind','post','branchId',b,'sourceModule','travel_ticketing','sourceDocumentType',typ,
   'sourceDocumentId',doc,'sourceEventId',doc,'sourceEventVersion',1,'idempotencyKey',typ||':'||doc,
   'businessDate',d,'accountingDate',d,'backdateReason',why,'description',
   CASE typ WHEN 'card_settlement' THEN 'Card settlement' WHEN 'card_chargeback' THEN 'Card chargeback' ELSE 'Card recovery' END
     ||' · '||left(ref,80),'lines',entries));
 SELECT * INTO STRICT effect FROM accounting.review_journal_effect(cmd);
 IF effect.issue IS NOT NULL THEN RAISE EXCEPTION '%',effect.issue USING ERRCODE='23514'; END IF;
 IF effect.effect->>'policyVersionId' IS DISTINCT FROM policy::text THEN RAISE EXCEPTION 'CARD_POLICY_CHANGED' USING ERRCODE='23514'; END IF;
 proof:=accounting.journal_uuid_v7(); stamp:=clock_timestamp(); finger:=accounting.journal_request_hash(cmd);
 INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,ticket_sale_policy_id,
   evidence_ref,request_hash,effect_hash,approved_at,expires_at)
 VALUES(proof,t,c,a,a,policy,'ticket-card-policy:'||accounting.journal_effect_digest(
   jsonb_build_array(t,c,a,policy,finger,effect.effect_hash)),finger,effect.effect_hash,stamp,stamp+interval '1 minute');
 receipt:=accounting.post_journal(sub,input->>'operationId',cmd||jsonb_build_object('approvalId',proof));
 j:=(receipt->>'journalId')::uuid;
 IF j IS NULL OR NOT EXISTS(SELECT FROM accounting.journal_lines l WHERE
   (l.tenant_id,l.company_id,l.journal_id,l.account_id,l.base_debit-l.base_credit)=(t,c,j,bank,CASE WHEN paying THEN -bank_value ELSE bank_value END))
 THEN RAISE EXCEPTION 'CARD_JOURNAL_MISMATCH' USING ERRCODE='23514'; END IF;
 -- Include these new document types in the existing staff/day approval limits.
 IF to_regclass('audit.approval_usage') IS NOT NULL THEN
  INSERT INTO audit.approval_usage(tenant_id,company_id,journal_id,maker,kind,local_day,amount)
   VALUES(t,c,j,a,category,today,gross_value) ON CONFLICT (tenant_id,company_id,journal_id) DO NOTHING;
 END IF;
 RETURN j;
END $card$;
REVOKE ALL ON FUNCTION finance.card_journal(text,jsonb,text,uuid,uuid,uuid,text,numeric,numeric,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.card_payout_account(acct uuid,cls text,ccy text,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $card$
 SELECT EXISTS(SELECT FROM accounting.accounts a
  WHERE (a.tenant_id,a.company_id,a.id)=(platform.current_tenant_id(),platform.current_company_id(),acct)
    AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
    AND a.classification::text=cls AND a.normal_balance='debit'
    AND (a.currency_code IS NULL OR a.currency_code=ccy) AND (a.effective_from IS NULL OR a.effective_from<=d)
    AND (a.effective_to IS NULL OR a.effective_to>=d) AND travel.ticket_receiving_method(a,ccy) IS NULL)
$card$;
REVOKE ALL ON FUNCTION finance.card_payout_account(uuid,text,text,date) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.card_settle(sub text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $card$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 d date:=(input->>'date')::date; bank uuid:=(input->>'bankId')::uuid; ref text:=btrim(input->>'reference');
 op uuid:=(input->>'operationId')::uuid; fp text:=accounting.journal_effect_digest(input);
 key_id uuid:=accounting.journal_uuid_v7(); prev finance.card_payouts; b uuid; ccy text; j uuid;
 item record; n integer:=0; total numeric:=0; charges numeric:=0; entries jsonb;
BEGIN
 IF t IS NULL OR c IS NULL OR a IS NULL OR op IS NULL OR bank IS NULL OR d IS NULL
   OR jsonb_typeof(input->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(input->'lines') NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'CARD_INVALID_PAYOUT' USING ERRCODE='23514'; END IF;
 -- The parent command acquires this lock before any capture, exception, or payout can change.
 PERFORM accounting.lock_journal_company(t,c,true);
 SELECT * INTO prev FROM finance.card_payouts p WHERE (p.tenant_id,p.company_id,p.operation_id)=(t,c,op);
 IF FOUND THEN
  PERFORM finance.card_payout_actor(sub,prev.branch_id);
  IF prev.fingerprint IS DISTINCT FROM fp OR prev.actor IS DISTINCT FROM a
  THEN RAISE EXCEPTION 'CARD_OPERATION_CONFLICT' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('id',prev.id,'journalId',prev.journal_id);
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(input->'lines') line
   WHERE jsonb_typeof(line->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(line->'fee') IS DISTINCT FROM 'string'
     OR line->>'fee' !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,2}0{0,2})?$')
   OR (SELECT count(DISTINCT (line->>'id')::uuid) FROM jsonb_array_elements(input->'lines') line)<>jsonb_array_length(input->'lines')
 THEN RAISE EXCEPTION 'CARD_INVALID_PAYOUT' USING ERRCODE='23514'; END IF;
 -- Read immutable captures, never a client-supplied gross, currency, clearing or fee account.
 FOR item IN
  SELECT x.*, (line->>'fee')::numeric AS actual_fee,
   EXISTS(SELECT FROM finance.card_payout_lines l WHERE (l.tenant_id,l.company_id,l.capture_id)=(t,c,x.id)) AS paid,
   (SELECT e.kind FROM finance.card_exceptions e WHERE (e.tenant_id,e.company_id,e.capture_id)=(t,c,x.id)
    ORDER BY e.created_at DESC LIMIT 1) AS last_kind
   FROM jsonb_array_elements(input->'lines') line JOIN finance.card_captures x
    ON (x.tenant_id,x.company_id,x.id)=(t,c,(line->>'id')::uuid)
   ORDER BY x.id
 LOOP
  IF n=0 THEN b:=item.branch_id; ccy:=item.currency; PERFORM finance.card_payout_actor(sub,b); END IF;
  IF item.paid OR item.last_kind IN ('dispute','chargeback','refund')
    OR item.branch_id IS DISTINCT FROM b OR item.currency IS DISTINCT FROM ccy OR item.bank_id IS DISTINCT FROM bank
    OR item.captured_on>d OR EXISTS(SELECT FROM finance.card_exceptions e
        WHERE (e.tenant_id,e.company_id,e.capture_id)=(t,c,item.id) AND e.happened_on>d)
    OR item.actual_fee>=item.amount OR item.actual_fee<>round(item.actual_fee,2)
    OR item.amount<=0 OR item.amount<>round(item.amount,2)
  THEN RAISE EXCEPTION 'CARD_CAPTURE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  IF NOT finance.card_payout_account(item.clearing_id,'asset',ccy,d)
     OR (item.actual_fee>0 AND NOT finance.card_payout_account(item.expense_id,'expense',ccy,d))
  THEN RAISE EXCEPTION 'CARD_ACCOUNT_INELIGIBLE' USING ERRCODE='23514'; END IF;
  n:=n+1; total:=total+item.amount; charges:=charges+item.actual_fee;
 END LOOP;
 IF n<>jsonb_array_length(input->'lines') OR total>=10000000000000000
 THEN RAISE EXCEPTION 'CARD_CAPTURE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT FROM finance.card_payouts p WHERE (p.tenant_id,p.company_id,p.bank_id,upper(p.reference))=(t,c,bank,upper(ref)))
 THEN RAISE EXCEPTION 'CARD_DEPOSIT_DUPLICATE' USING ERRCODE='23505'; END IF;
 -- Aggregate only like-for-like mapped accounts. Never net separate clearing or expense ledgers.
 WITH selected AS (
   SELECT x.clearing_id,x.expense_id,x.amount,(line->>'fee')::numeric AS actual_fee
    FROM jsonb_array_elements(input->'lines') line JOIN finance.card_captures x
     ON (x.tenant_id,x.company_id,x.id)=(t,c,(line->>'id')::uuid)
 ), legs(ord,side,account_id,cls,amount) AS (
   SELECT 1,'debit',bank,'asset',total-charges
   UNION ALL SELECT 2,'debit',expense_id,'expense',sum(actual_fee) FROM selected WHERE actual_fee>0 GROUP BY expense_id
   UNION ALL SELECT 3,'credit',clearing_id,'asset',sum(amount) FROM selected GROUP BY clearing_id
 )
 SELECT jsonb_agg(travel.ticket_line(side,ccy,amount,cls,jsonb_build_object('kind','account','accountId',account_id))
   ORDER BY ord,account_id) INTO entries FROM legs;
 j:=finance.card_journal(sub,input,'card_settlement',key_id,b,bank,ccy,total,total-charges,entries);
 INSERT INTO finance.card_payouts(id,tenant_id,company_id,branch_id,bank_id,currency,paid_on,gross,fee,net,reference,
   actor,operation_id,fingerprint,journal_id)
 VALUES(key_id,t,c,b,bank,ccy,d,total,charges,total-charges,ref,a,op,fp,j);
 INSERT INTO finance.card_payout_lines(tenant_id,company_id,payout_id,capture_id,fee)
  SELECT t,c,key_id,(line->>'id')::uuid,(line->>'fee')::numeric FROM jsonb_array_elements(input->'lines') line;
 RETURN jsonb_build_object('id',key_id,'journalId',j);
END $card$;
REVOKE ALL ON FUNCTION finance.card_settle(text,jsonb) FROM PUBLIC,erp_app_runtime;

-- Only the exception command may invoke this helper. It owns case state, evidence,
-- idempotent replay and the capture-to-journal link in the same transaction.
CREATE FUNCTION finance.card_dispute_post(sub text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $card$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); op uuid:=(input->>'operationId')::uuid;
 d date:=(input->>'date')::date; k text:=input->>'kind'; x record; entries jsonb; j uuid;
BEGIN
 IF t IS NULL OR c IS NULL OR op IS NULL OR d IS NULL OR (k IN ('chargeback','recovery')) IS NOT TRUE
  OR coalesce(length(btrim(input->>'reason')),0) NOT BETWEEN 1 AND 500
 THEN RAISE EXCEPTION 'CARD_INVALID_DISPUTE' USING ERRCODE='23514'; END IF;
 PERFORM accounting.lock_journal_company(t,c,true);
 SELECT cap.*,p.paid_on INTO x FROM finance.card_captures cap
  JOIN finance.card_payout_lines l ON (l.tenant_id,l.company_id,l.capture_id)=(cap.tenant_id,cap.company_id,cap.id)
  JOIN finance.card_payouts p ON (p.tenant_id,p.company_id,p.id)=(l.tenant_id,l.company_id,l.payout_id)
  WHERE (cap.tenant_id,cap.company_id,cap.id)=(t,c,(input->>'captureId')::uuid);
 IF NOT FOUND OR x.paid_on>d OR NOT finance.card_payout_account(x.clearing_id,'asset',x.currency,d)
 THEN RAISE EXCEPTION 'CARD_CAPTURE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 -- The original processing fee is retained. The customer allocation is untouched.
 entries:=jsonb_build_array(
   travel.ticket_line('debit',x.currency,x.amount,'asset',jsonb_build_object('kind','account','accountId',
    CASE WHEN k='chargeback' THEN x.clearing_id ELSE x.bank_id END)),
   travel.ticket_line('credit',x.currency,x.amount,'asset',jsonb_build_object('kind','account','accountId',
    CASE WHEN k='chargeback' THEN x.bank_id ELSE x.clearing_id END)));
 j:=finance.card_journal(sub,input,'card_'||k,op,x.branch_id,x.bank_id,x.currency,x.amount,x.amount,entries);
 RETURN jsonb_build_object('journalId',j);
END $card$;
REVOKE ALL ON FUNCTION finance.card_dispute_post(text,jsonb) FROM PUBLIC,erp_app_runtime;


CREATE FUNCTION finance.card_workspace(sub text,aal text,act text,input jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE
 t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();
 br uuid:=platform.operating_branch(); allowed uuid[]:=platform.staff_branch_ids();
 cur text;today date; bank uuid; clearing uuid; expense uuid;op uuid;
 saved finance.card_operations%ROWTYPE; result jsonb; capture uuid; x record; k text; d date; previous text;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR a IS NULL OR
  accounting.workflow_actor_has(t,c,a,sub,'travel.master.read') IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';END IF;
 PERFORM set_config('app.verified_aal',aal,true);
 SELECT base_currency,(clock_timestamp() AT TIME ZONE timezone)::date INTO STRICT cur,today FROM platform.companies WHERE (tenant_id,id,status)=(t,c,'active');
 IF act='operation' THEN
   PERFORM accounting.lock_journal_company(t,c,false);
   SELECT r.result INTO result FROM finance.card_operations r WHERE (r.tenant_id,r.company_id,r.operation_id,r.actor)=(t,c,(input->>'id')::uuid,a);
   RETURN coalesce(result||'{"outcome":"committed"}'::jsonb,'{"outcome":"absent"}'::jsonb);
 END IF;
 IF act IN ('settings','configure') THEN
   IF allowed IS NOT NULL OR accounting.workflow_actor_has(t,c,a,sub,'accounting.posting_config.manage') IS NOT TRUE
   THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 ELSIF act<>'options' AND (accounting.workflow_actor_has(t,c,a,sub,'accounting.ledger.read') IS NOT TRUE OR
         accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.collect') IS NOT TRUE)
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF act IN ('settings','options') THEN
    SELECT jsonb_build_object('banks',coalesce(jsonb_agg(jsonb_build_object(
     'bankId',s.bank_id,'bank',b.code||' · '||b.name,'expenseId',s.expense_id,'expense',e.code||' · '||e.name,
     'clearingId',s.clearing_id,'clearing',g.code||' · '||g.name,'feeRate',trim_scale(s.fee_rate)::text,
     'enabled',s.enabled,'version',s.version,'delayDays',s.delay_days) ORDER BY b.code),'[]')) INTO result
    FROM finance.card_bank_settings s
     JOIN accounting.accounts b ON b.id=s.bank_id JOIN accounting.accounts e ON e.id=s.expense_id JOIN accounting.accounts g ON g.id=s.clearing_id
     WHERE (s.tenant_id,s.company_id)=(t,c) AND (s.enabled OR act='settings');
    IF act='settings' THEN
     SELECT result||jsonb_build_object('accounts',coalesce(jsonb_agg(jsonb_build_object('id',acc.id,'label',acc.code||' · '||acc.name,'type',acc.classification) ORDER BY acc.code),'[]'))
     INTO result FROM accounting.accounts acc WHERE (acc.tenant_id,acc.company_id)=(t,c)
      AND (acc.classification='expense' OR (acc.classification='asset' AND acc.reporting_subcategory='current_asset' AND travel.ticket_receiving_method(acc,cur) IS NULL))
      AND acc.status='active' AND acc.is_posting_account AND NOT acc.is_control_account AND NOT acc.is_contra AND acc.normal_balance='debit'
      AND (acc.currency_code IS NULL OR acc.currency_code=cur);
    END IF;
    RETURN result;
 END IF;
 IF act='register' THEN
    SELECT jsonb_build_object('today',today,'items',coalesce(jsonb_agg(jsonb_build_object(
      'id',v.id,'saleId',v.sale_id,'receipt',s.document_number,'voucherId',v.voucher_id,'bankId',b.id,'bank',b.code||' · '||b.name,
      'branchId',v.branch_id,'branch',bn.code,'reference',v.reference,'capturedOn',v.captured_on,'entryDate',s.accounting_date,
      'expectedDate',coalesce(r.eta,v.expected_on),'amount',v.amount::text,'fee',coalesce(l.fee,v.fee)::text,'net',(v.amount-coalesce(l.fee,v.fee))::text,
      'brand',v.brand,'payoutId',p.id,'paidOn',p.paid_on,'depositReference',p.reference,'journalId',p.journal_id,
      'status',CASE WHEN h.latest IN ('dispute','chargeback') THEN h.latest WHEN p.id IS NOT NULL THEN 'settled' ELSE 'pending' END,
      'history',coalesce(h.events,'[]')||coalesce(r.events,'[]')) ORDER BY v.captured_on DESC,v.id DESC),'[]'))
    INTO result FROM finance.card_captures v
    JOIN travel.ticket_documents s ON s.id=v.sale_id JOIN accounting.accounts b ON b.id=v.bank_id
    LEFT JOIN platform.branches bn ON bn.id=v.branch_id
    LEFT JOIN finance.card_payout_lines l ON (l.tenant_id,l.company_id,l.capture_id)=(t,c,v.id)
    LEFT JOIN finance.card_payouts p ON p.id=l.payout_id
    LEFT JOIN LATERAL (SELECT (array_agg(e.kind ORDER BY e.created_at DESC))[1] latest,
      jsonb_agg(jsonb_build_object('kind',e.kind,'date',e.happened_on,'reference',e.reference,'reason',e.reason,'journalId',e.journal_id) ORDER BY e.created_at DESC) events
      FROM finance.card_exceptions e WHERE (e.tenant_id,e.company_id,e.capture_id)=(t,c,v.id)) h ON true
    LEFT JOIN LATERAL (SELECT (array_agg((e.details->>'expectedDate')::date ORDER BY e.created_at DESC))[1] eta,
      jsonb_agg(jsonb_build_object('kind','reschedule','date',e.details->>'expectedDate','reference',null,'reason',e.details->>'reason','journalId',null) ORDER BY e.created_at DESC) events
      FROM finance.card_operations e WHERE e.kind='reschedule' AND (e.tenant_id,e.company_id,e.details->>'id')=(t,c,v.id::text)) r ON true
    WHERE (v.tenant_id,v.company_id)=(t,c) AND (br IS NULL OR br=v.branch_id) AND (allowed IS NULL OR v.branch_id=ANY(allowed));
    RETURN result;
 END IF;
 IF act IS NULL OR act NOT IN ('configure','reschedule','settle','exception') OR input->>'operationId' IS NULL
   OR platform.workspace_assurance_satisfied(aal) IS NOT TRUE OR (input?'action' AND input->>'action' IS DISTINCT FROM act)
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';END IF;
 PERFORM accounting.lock_journal_company(t,c,true);
 op:=(input->>'operationId')::uuid;
 SELECT * INTO saved FROM finance.card_operations WHERE (tenant_id,company_id,operation_id)=(t,c,op);
 IF FOUND THEN
    IF (saved.actor,saved.kind,saved.details) IS DISTINCT FROM (a,act,input)
    THEN RAISE EXCEPTION 'CARD_OPERATION_CONFLICT' USING ERRCODE='23505'; END IF;
    RETURN saved.result;
 END IF;


 IF act='configure' THEN
   bank:=(input->>'bankId')::uuid; clearing:=(input->>'clearingId')::uuid;expense:=(input->>'expenseId')::uuid;
   IF NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,bank)
        AND travel.ticket_receiving_method(b,cur)='bank')
      OR NOT finance.card_payout_account(clearing,'asset',cur,today)
      OR NOT EXISTS (SELECT FROM accounting.accounts WHERE id=clearing AND reporting_subcategory='current_asset')
      OR NOT finance.card_payout_account(expense,'expense',cur,today)
      OR coalesce(input->>'feeRate','') !~ '^(0|[1-9][0-9]?)([.][0-9]{1,4})?$'
   THEN RAISE EXCEPTION 'CARD_ACCOUNT_INELIGIBLE' USING ERRCODE='23514'; END IF;
   IF coalesce((SELECT version FROM finance.card_bank_settings WHERE (tenant_id,company_id,bank_id)=(t,c,bank)),0)
      IS DISTINCT FROM (input->>'version')::int
   THEN RAISE EXCEPTION 'CARD_OPERATION_CONFLICT' USING ERRCODE='23505'; END IF;
   INSERT INTO finance.card_bank_settings AS s(tenant_id,company_id,bank_id,clearing_id,expense_id,enabled,fee_rate,delay_days,version)
   VALUES(t,c,bank,clearing,expense,(input->>'enabled')::boolean,(input->>'feeRate')::numeric,(input->>'delayDays')::int,1)
   ON CONFLICT (tenant_id,company_id,bank_id) DO UPDATE SET clearing_id=excluded.clearing_id,expense_id=excluded.expense_id,
      enabled=excluded.enabled,fee_rate=excluded.fee_rate,delay_days=excluded.delay_days,version=s.version+1;
   result:=jsonb_build_object('id',bank);
 ELSIF act='settle' THEN
   IF (input->>'reference') ~ '([0-9][ -]?){13}' THEN RAISE EXCEPTION 'CARD_INVALID_PAYOUT' USING ERRCODE='23514'; END IF;
   result:=finance.card_settle(sub,input);
 ELSE
   capture:=(CASE WHEN act='reschedule' THEN input->>'id' ELSE input->>'captureId' END)::uuid;
   SELECT cap.*,p.paid_on INTO x FROM finance.card_captures cap
    LEFT JOIN finance.card_payout_lines line ON (line.tenant_id,line.company_id,line.capture_id)=(t,c,cap.id)
    LEFT JOIN finance.card_payouts p ON p.id=line.payout_id WHERE (cap.tenant_id,cap.company_id,cap.id)=(t,c,capture);
   IF NOT FOUND OR (br IS NOT NULL AND br IS DISTINCT FROM x.branch_id)
      OR (allowed IS NOT NULL AND (x.branch_id=ANY(allowed)) IS NOT TRUE)
   THEN RAISE EXCEPTION 'CARD_CAPTURE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
   SELECT e.kind INTO previous FROM finance.card_exceptions e WHERE (e.tenant_id,e.company_id,e.capture_id)=(t,c,capture) ORDER BY created_at DESC LIMIT 1;
   result:=jsonb_build_object('id',capture);
   IF act='reschedule' THEN
      IF x.paid_on IS NOT NULL OR previous='dispute' OR input->>'expectedDate' IS NULL OR (input->>'expectedDate')::date<x.captured_on
         OR coalesce(length(btrim(input->>'reason')),0) NOT BETWEEN 3 AND 240
      THEN RAISE EXCEPTION 'CARD_CAPTURE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
   ELSE
      k:=input->>'kind';d:=(input->>'date')::date;
      IF d IS NULL OR d<coalesce(x.paid_on,x.captured_on) OR d>today OR coalesce(length(btrim(input->>'reference')),0) NOT BETWEEN 1 AND 120
         OR (input->>'reference') ~ '([0-9][ -]?){13}' OR coalesce(length(btrim(input->>'reason')),0) NOT BETWEEN 10 AND 240
         OR EXISTS(SELECT FROM finance.card_exceptions e WHERE (e.tenant_id,e.company_id,e.capture_id)=(t,c,capture) AND e.happened_on>d)
         OR (CASE k WHEN 'dispute' THEN coalesce(previous,'') NOT IN('dispute','chargeback')
                    WHEN 'release' THEN previous='dispute'
                    WHEN 'chargeback' THEN x.paid_on IS NOT NULL AND coalesce(previous,'')<>'chargeback'
                    WHEN 'recovery' THEN previous='chargeback' END) IS NOT TRUE
      THEN RAISE EXCEPTION 'CARD_INVALID_DISPUTE' USING ERRCODE='23514'; END IF;
      IF k IN ('chargeback','recovery') THEN result:=result||finance.card_dispute_post(sub,input); END IF;
      INSERT INTO finance.card_exceptions(tenant_id,company_id,capture_id,operation_id,kind,happened_on,reference,reason,journal_id)
      VALUES(t,c,capture,op,k,d,btrim(input->>'reference'),input->>'reason',(result->>'journalId')::uuid);
   END IF;
 END IF;
 INSERT INTO finance.card_operations(tenant_id,company_id,operation_id,actor,kind,details,result)
 VALUES(t,c,op,a,act,input,result);
 RETURN result;
END $body$;
REVOKE ALL ON FUNCTION finance.card_workspace(text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.card_workspace(text,text,text,jsonb) TO erp_app_runtime;
COMMIT;
