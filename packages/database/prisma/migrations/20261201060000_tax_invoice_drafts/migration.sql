BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';

ALTER TABLE travel.commercial_voucher_revisions DROP CONSTRAINT commercial_voucher_revisions_kind_check,
  ADD CONSTRAINT commercial_voucher_revisions_kind_check CHECK (kind IN ('hotel','incentive','quotation','tax-invoice'));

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
        WHERE tenant_id=t AND company_id=c AND kind=doc_kind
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
      FROM travel.commercial_voucher_revisions r WHERE (tenant_id,company_id,document_id)=(t,c,doc)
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

COMMIT;
