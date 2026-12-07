BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE travel.ticket_master_entries DROP CONSTRAINT ticket_master_entries_kind_check,
  ADD CONSTRAINT ticket_master_entries_kind_check CHECK (kind IN ('carrier','route','sector','source','hotel'));

CREATE TABLE travel.commercial_voucher_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind IN ('hotel','incentive','quotation')),
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  correlation_id varchar(128) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  draft jsonb NOT NULL,
  summary jsonb NOT NULL,
  CONSTRAINT commercial_voucher_company_fk FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT commercial_voucher_revision_key UNIQUE (tenant_id,company_id,document_id,revision),
  CONSTRAINT commercial_voucher_operation_key UNIQUE (tenant_id,company_id,actor_id,operation_id)
);
CREATE INDEX commercial_voucher_register_idx
  ON travel.commercial_voucher_revisions (tenant_id,company_id,kind,document_id DESC,revision DESC);
ALTER TABLE travel.commercial_voucher_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.commercial_voucher_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY commercial_voucher_owner_scope ON travel.commercial_voucher_revisions TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER commercial_voucher_immutable BEFORE UPDATE OR DELETE ON travel.commercial_voucher_revisions
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER commercial_voucher_no_truncate BEFORE TRUNCATE ON travel.commercial_voucher_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();
REVOKE ALL ON travel.commercial_voucher_revisions FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.commercial_voucher(subject text, correlation text, mode text, input jsonb)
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
        SELECT DISTINCT ON (document_id) document_id,summary
        FROM travel.commercial_voucher_revisions
        WHERE tenant_id=t AND company_id=c AND kind=doc_kind
          AND ((input->>'cursor') IS NULL OR document_id < (input->>'cursor')::uuid)
        ORDER BY document_id DESC,revision DESC
      ), matches AS (
        SELECT document_id,summary,row_number() OVER (ORDER BY document_id DESC) AS position
        FROM latest WHERE strpos(lower((summary->>'number')||' '||(summary->>'title')),
          coalesce(lower(input->>'search'),''))>0 ORDER BY document_id DESC LIMIT 26
      )
      SELECT jsonb_build_object('items',coalesce(jsonb_agg(summary ORDER BY position) FILTER (WHERE position<=25),'[]'),
        'nextCursor',CASE WHEN count(*)>25 THEN (array_agg(document_id ORDER BY position))[25] END)
      FROM matches
    );
  ELSIF mode='detail' THEN
    RETURN (SELECT summary||jsonb_build_object('draft',r.draft)
      FROM travel.commercial_voucher_revisions r WHERE (tenant_id,company_id,document_id)=(t,c,doc)
      ORDER BY revision DESC LIMIT 1);
  END IF;
  IF mode IS DISTINCT FROM 'save'
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF operation IS NULL OR jsonb_typeof(draft) IS DISTINCT FROM 'object'
    OR NOT coalesce((draft->>'entryDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',false)
    OR coalesce(length(correlation),0) NOT BETWEEN 1 AND 128
    OR doc_kind IS NULL OR doc_kind NOT IN ('hotel','incentive','quotation')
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
    SELECT * INTO previous FROM travel.commercial_voucher_revisions
      WHERE (tenant_id,company_id,document_id)=(t,c,doc) ORDER BY revision DESC LIMIT 1;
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
    SELECT sum((item->>'quantity')::numeric*(item->>'unitAmount')::numeric),
           sum(coalesce((item->>'taxAmount')::numeric,0)) INTO gross,tax
      FROM jsonb_array_elements(draft->'lines') AS l(item);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'lines') AS l(item)
      WHERE (item->>'unitAmount')::numeric<>trunc((item->>'unitAmount')::numeric,minor_units)
         OR coalesce((item->>'taxAmount')::numeric,0)<>trunc(coalesce((item->>'taxAmount')::numeric,0),minor_units))
      THEN RAISE EXCEPTION 'INVALID_TRANSACTION_CURRENCY_PRECISION' USING ERRCODE='23514'; END IF;
    IF doc_kind='quotation' THEN
      label:=draft->>'passengerName';
      doc_status:=draft->>'status';
      tax:=(draft->>'taxAmount')::numeric;
      discount:=(draft->>'discount')::numeric;
      advance:=(draft->>'proposedAdvance')::numeric;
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
  details:=jsonb_build_object(
    'id',doc,'kind',doc_kind,'revision',seq,'title',label,'date',draft->>'entryDate',
    'status',doc_status,'currency',currency,
    'number',CASE doc_kind WHEN 'hotel' THEN 'HOT-' WHEN 'incentive' THEN 'INC-' ELSE 'QUO-' END||doc,
    'totals',jsonb_strip_nulls(jsonb_build_object('gross',gross::numeric(20,4)::text,
      'tax',tax::numeric(20,4)::text,'net',net::numeric(20,4)::text,
      'balance',(net-advance)::numeric(20,4)::text,'nights',nights::text))
  );
  INSERT INTO travel.commercial_voucher_revisions
    (id,tenant_id,company_id,document_id,revision,kind,actor_id,operation_id,correlation_id,draft,summary)
    VALUES(accounting.journal_uuid_v7(),t,c,doc,seq,doc_kind,actor,operation,correlation,draft,details);
  RETURN details||jsonb_build_object('draft',draft);
END $$;
REVOKE ALL ON FUNCTION travel.commercial_voucher(text,text,text,jsonb) FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION travel.commercial_voucher(text,text,text,jsonb) TO erp_app_runtime;

CREATE FUNCTION accounting.assert_payment_voucher_accounts(t uuid,c uuid,lines jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
    WHERE NOT EXISTS (
      SELECT 1 FROM accounting.accounts a JOIN platform.companies co
        ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
      WHERE (a.tenant_id,a.company_id,a.id)=(t,c,coalesce(item->>'accountId',item#>>'{target,accountId}')::uuid)
        AND item->>'currency'=co.base_currency AND item->>'classification'=a.classification::text
        AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
        AND (a.currency_code IS NULL OR a.currency_code=co.base_currency)
        AND CASE WHEN item->>'direction'='credit' THEN accounting.contra_account_eligible(a,co.base_currency)
          ELSE NOT coalesce(a.account_subtype IN ('cash_in_hand','petty_cash','bank_account'),false) END
    )
  ) THEN RAISE EXCEPTION 'PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION accounting.assert_payment_voucher_accounts(uuid,uuid,jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.guard_payment_voucher_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE lines jsonb:=NEW.draft->'lines';
BEGIN
  IF NEW.draft->>'voucherKind' IS DISTINCT FROM 'payment' THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(lines,'[]'::jsonb)) AS l(item) WHERE item ? 'payee')
      THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.draft->>'accountingDate' IS NULL OR NEW.draft->>'businessDate' IS DISTINCT FROM NEW.draft->>'accountingDate'
    OR NEW.draft->>'description' IS NULL OR NEW.draft ? 'branchId'
    OR jsonb_array_length(lines)<2
    OR (SELECT count(*) FROM jsonb_array_elements(lines) AS l(item) WHERE item->>'direction'='credit')<>1
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
      WHERE item - ARRAY['accountId','direction','currency','amount','classification','description','payee'] <> '{}'::jsonb
        OR (item->>'direction'='debit') IS DISTINCT FROM (item ? 'payee')
    )
    OR (SELECT sum(CASE WHEN item->>'direction'='debit' THEN (item->>'amount')::numeric ELSE -(item->>'amount')::numeric END)
        FROM jsonb_array_elements(lines) AS l(item))<>0
  THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER' USING ERRCODE='23514'; END IF;
  PERFORM accounting.assert_payment_voucher_accounts(NEW.tenant_id,NEW.company_id,lines);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION accounting.guard_payment_voucher_revision() FROM PUBLIC;
CREATE TRIGGER guard_payment_voucher_revision BEFORE INSERT ON accounting.journal_workflow_revisions
  FOR EACH ROW EXECUTE FUNCTION accounting.guard_payment_voucher_revision();

CREATE OR REPLACE FUNCTION accounting.validate_manual_draft(draft jsonb, reversal boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  item jsonb;
  disputed text;
BEGIN
  IF jsonb_typeof(draft) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
  END IF;
  IF reversal THEN
    IF draft - ARRAY['accountingDate','reason'] <> '{}'::jsonb
      OR draft->>'accountingDate' IS NULL OR draft->>'reason' IS NULL
      OR length(btrim(draft->>'reason')) NOT BETWEEN 10 AND 500 THEN
      RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
  ELSIF draft - ARRAY['accountingDate','businessDate','description','branchId','lines','backdateReason','voucherKind'] <> '{}'::jsonb
    OR (draft ? 'voucherKind' AND NOT coalesce(draft->>'voucherKind' IN ('contra','payment'),false))
    OR jsonb_typeof(draft->'lines') IS DISTINCT FROM 'array'
    OR jsonb_array_length(draft->'lines') > 250
    OR (draft ? 'description' AND (jsonb_typeof(draft->'description') <> 'string'
      OR length(btrim(draft->>'description')) NOT BETWEEN 1 AND 500))
    OR (draft ? 'backdateReason' AND (jsonb_typeof(draft->'backdateReason') <> 'string'
      OR length(btrim(draft->>'backdateReason')) NOT BETWEEN 10 AND 500)) THEN
    RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
  END IF;
  FOREACH disputed IN ARRAY ARRAY[draft->>'accountingDate',draft->>'businessDate'] LOOP
    IF disputed IS NOT NULL AND (disputed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR to_char(disputed::date,'YYYY-MM-DD')<>disputed) THEN
      RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF draft->>'branchId' IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(t,c,(draft->>'branchId')::uuid)
  ) THEN
    RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE='23514';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(draft->'lines','[]'::jsonb)) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object'
      OR item - ARRAY['accountId','direction','currency','amount','classification','branchId','departmentId','costCentreId',
        'profitCentreId','salesChannelId','productLineId','projectId','sourceLineId','description','payee'] <> '{}'::jsonb
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
      OR (item->>'amount') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' OR (item->>'amount')::numeric<=0
      OR NOT coalesce(item->>'currency' ~ '^[A-Z]{3}$',false)
      OR NOT coalesce(item->>'direction' IN ('debit','credit'),false)
      OR NOT coalesce(item->>'classification' IN ('asset','liability','equity','income','expense'),false)
      OR (item ? 'payee' AND (jsonb_typeof(item->'payee')<>'string' OR length(btrim(item->>'payee')) NOT BETWEEN 1 AND 160))
      OR length(item->>'description')>500 OR length(item->>'sourceLineId')>128
      THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.accounts WHERE (tenant_id,company_id,id)=(t,c,(item->>'accountId')::uuid)) THEN
      RAISE EXCEPTION 'ACCOUNT_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    IF (item->>'branchId' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(t,c,(item->>'branchId')::uuid)))
      OR (item->>'departmentId' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM platform.departments WHERE (tenant_id,company_id,id)=(t,c,(item->>'departmentId')::uuid)))
      OR EXISTS (
        SELECT 1 FROM (VALUES
          ('costCentreId','cost_centre'),('profitCentreId','profit_centre'),
          ('salesChannelId','sales_channel'),('productLineId','product_line'),('projectId','project')
        ) AS tags(input,kind)
        WHERE item->>tags.input IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM config.financial_dimensions d WHERE
          (d.tenant_id,d.company_id,d.id)=(t,c,(item->>tags.input)::uuid) AND d.dimension_type::text=tags.kind)
      ) THEN RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE='23514';
    END IF;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION accounting.manual_journal_command(w accounting.journal_workflows, draft jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  body jsonb;
  original_branch uuid;
BEGIN
  IF w.kind='reverse' THEN
    SELECT branch_id INTO STRICT original_branch FROM accounting.journal_entries
      WHERE (tenant_id,company_id,id)=(w.tenant_id,w.company_id,w.original_journal_id);
    body := jsonb_build_object('reversesId',w.original_journal_id,'reason',draft->>'reason',
      'branchId',original_branch,'businessDate',draft->>'accountingDate','description',draft->>'reason');
  ELSE
    body := (draft - ARRAY['lines','voucherKind']) || jsonb_build_object('lines',(
      SELECT coalesce(jsonb_agg((item - ARRAY['accountId','amount','payee']) ||
        jsonb_build_object('target',jsonb_build_object('kind','account','accountId',(item->>'accountId')::uuid),
          'amount',((item->>'amount')::numeric(20,4))::text) ORDER BY seq),'[]'::jsonb)
      FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS l(item,seq)
    ));
  END IF;
  RETURN jsonb_strip_nulls(body || jsonb_build_object('accountingDate',draft->>'accountingDate',
    'kind',w.kind,'sourceModule','manual_journal','sourceDocumentType',CASE draft->>'voucherKind' WHEN 'contra' THEN 'contra_voucher' WHEN 'payment' THEN 'payment_voucher' ELSE 'journal_workflow' END,'sourceDocumentId',w.id,
    'sourceEventId',w.id,'sourceEventVersion',1,'idempotencyKey','manual:'||w.id,
    'approvalId',coalesce(w.authorization_id,w.id)));
END
$$;

CREATE OR REPLACE FUNCTION accounting.review_journal_effect(command jsonb)
RETURNS TABLE (effect_hash text, effect jsonb, issue text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  locked_effect jsonb;
BEGIN
  IF command->>'accountingDate' IS NULL OR command->>'businessDate' IS NULL OR command->>'description' IS NULL
     OR (command->>'kind'='post' AND jsonb_array_length(command->'lines') < 2) THEN
    issue := 'INCOMPLETE_JOURNAL_DRAFT';
  ELSE
    BEGIN
      IF command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType'='contra_voucher' THEN
        PERFORM accounting.assert_contra_accounts(platform.current_tenant_id(),platform.current_company_id(),command->'lines');
      ELSIF command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType'='payment_voucher' THEN
        PERFORM accounting.assert_payment_voucher_accounts(platform.current_tenant_id(),platform.current_company_id(),command->'lines');
      END IF;
      SELECT x.resolved_effect INTO STRICT locked_effect FROM accounting.resolve_journal_effect(command,accounting.journal_uuid_v7()) x;
      effect_hash := accounting.journal_effect_digest(locked_effect);
      effect := jsonb_set(locked_effect || jsonb_build_object('businessDate',command->>'businessDate'),'{lines}',(
        SELECT jsonb_agg(value || jsonb_build_object(
          'transaction_amount',value->>'transaction_amount','applied_rate',value->>'applied_rate',
          'base_debit',value->>'base_debit','base_credit',value->>'base_credit') ORDER BY position)
        FROM jsonb_array_elements(locked_effect->'lines') WITH ORDINALITY AS l(value,position)
      ));
    EXCEPTION WHEN check_violation OR unique_violation THEN
      GET STACKED DIAGNOSTICS issue = MESSAGE_TEXT;
      IF issue !~ '^[A-Z][A-Z_]+$' THEN RAISE; END IF;
    END;
  END IF;
  RETURN NEXT;
END
$$;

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
  IF maker.draft->>'voucherKind'='contra' THEN
    PERFORM accounting.assert_contra_accounts(w.tenant_id,w.company_id,maker.draft->'lines');
  ELSIF maker.draft->>'voucherKind'='payment' THEN
    PERFORM accounting.assert_payment_voucher_accounts(w.tenant_id,w.company_id,maker.draft->'lines');
  END IF;
  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id OR maker.prepared_by_id IS DISTINCT FROM receipt.prepared_by_id
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,issuer.actor_id,issuer.actor_subject,'accounting.journal.approve')
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,maker.prepared_by_id,maker.prepared_subject,'accounting.journal.create')
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION travel.ticket_master(subject text,aal text,correlation_id text,mode text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  entry_kind text := input->>'kind';
  entry_code text := upper(btrim(input->>'code'));
  query_text text := lower(btrim(input->>'search'));
  operation uuid := (input->>'operationId')::uuid;
  hash text;
  entry travel.ticket_master_entries%ROWTYPE;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF mode NOT IN ('create','list','operation') OR mode IS NULL
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,
      CASE WHEN mode='list' THEN 'travel.master.read' ELSE 'travel.master.manage' END) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF mode='list' THEN
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'code',m.code,
      'name',m.name,'sector',m.sector) ORDER BY m.code),'[]'::jsonb)
      FROM (SELECT id,kind,code,name,sector FROM travel.ticket_master_entries
        WHERE (tenant_id,company_id,kind)=(t,c,entry_kind) AND
          (nullif(query_text,'') IS NULL OR strpos(lower(code||' '||name),query_text)>0)
        ORDER BY code LIMIT 250) m);
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF operation IS NULL OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,mode='create');
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT * INTO entry FROM travel.ticket_master_entries
    WHERE (tenant_id,company_id,created_by,operation_id)=(t,c,actor,operation);
  IF mode='operation' THEN
    RETURN CASE WHEN FOUND THEN jsonb_build_object('outcome','committed','id',entry.id)
      ELSE jsonb_build_object('outcome','absent') END;
  END IF;
  hash := encode(sha256(convert_to((input-'operationId')::text,'UTF8')),'hex');
  IF entry.id IS NOT NULL THEN
    IF entry.fingerprint<>hash THEN
      RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('id',entry.id,'replayed',true);
  END IF;
  IF correlation_id IS NULL OR length(correlation_id) NOT BETWEEN 1 AND 128
    OR entry_kind IS NULL OR entry_kind NOT IN ('carrier','route','sector','source','hotel')
    OR coalesce(length(entry_code),0) NOT BETWEEN 1 AND 40
    OR entry_code !~ '^[A-Z0-9][A-Z0-9/._-]*$'
    OR coalesce(length(btrim(input->>'name')),0) NOT BETWEEN 1 AND 80
    OR (entry_kind='route' AND coalesce(length(btrim(input->>'sector')),0) NOT BETWEEN 1 AND 80)
    OR (entry_kind<>'route' AND input->>'sector' IS NOT NULL) THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,sector,created_by,correlation,operation_id,fingerprint)
    VALUES(accounting.journal_uuid_v7(),t,c,entry_kind,entry_code,btrim(input->>'name'),btrim(input->>'sector'),
      actor,correlation_id,operation,hash)
    ON CONFLICT ON CONSTRAINT ticket_master_company_kind_code_key DO NOTHING
    RETURNING * INTO entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_CODE_EXISTS' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('id',entry.id);
END $$;

DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON travel.commercial_voucher_revisions FROM %I',external_role);
      EXECUTE format('REVOKE ALL ON FUNCTION travel.commercial_voucher(text,text,text,jsonb) FROM %I',external_role);
    END IF;
  END LOOP;
END $$;

COMMIT;

