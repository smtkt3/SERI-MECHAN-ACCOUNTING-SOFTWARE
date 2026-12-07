BEGIN;
CREATE OR REPLACE FUNCTION travel.ticket_prepare(w travel.ticket_documents, draft jsonb)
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
  original travel.ticket_documents%ROWTYPE;
  candidate record;
  available numeric;
  funding uuid;
  calc record;
  posting_branch uuid;
  branch_groups integer;
  command jsonb;
  entries jsonb := '[]';
BEGIN
  SELECT * INTO STRICT company FROM platform.companies WHERE (tenant_id,id)=(t,c) FOR SHARE;
  today := (transaction_timestamp() AT TIME ZONE company.timezone)::date;
  IF w.currency<>company.base_currency OR (w.kind<>'supplier_correction' AND (draft->>'currency') IS DISTINCT FROM company.base_currency::text) THEN
    RAISE EXCEPTION 'TICKET_BASE_CURRENCY_ONLY' USING ERRCODE='23514';
  END IF;
  IF record_day>today OR (draft->>'businessDate')::date>today
    OR (w.kind IN ('receipt','supplier_payment') AND (draft->>'businessDate')::date>record_day) THEN
    RAISE EXCEPTION 'TICKET_DATE_INELIGIBLE' USING ERRCODE='23514';
  END IF;
  IF record_day<today AND coalesce(length(btrim(draft->>'backdateReason')),0)<10 THEN
    RAISE EXCEPTION 'JOURNAL_BACKDATE_REASON_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT * INTO buyer FROM travel.ticket_parties
    WHERE (tenant_id,company_id,id)=(t,c,coalesce(w.customer_id,w.supplier_id)) AND
      ((w.kind IN ('supplier_payment','supplier_correction') AND kind='supplier') OR (w.kind NOT IN ('supplier_payment','supplier_correction') AND kind IN ('agent','direct')))
      AND (active OR w.kind<>'sale') FOR UPDATE;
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
  ELSIF w.kind='supplier_correction' THEN
    SELECT * INTO original FROM travel.ticket_documents o WHERE
      (o.tenant_id,o.company_id,o.id,o.kind,o.status)=(t,c,w.original_payment_id,'supplier_payment','posted') FOR KEY SHARE;
    IF NOT FOUND OR original.supplier_id IS DISTINCT FROM w.supplier_id OR original.currency<>w.currency
      OR (draft->>'originalPaymentId')::uuid IS DISTINCT FROM original.id OR record_day<original.accounting_date
      OR coalesce(length(btrim(draft->>'reason')),0) NOT BETWEEN 10 AND 500
      OR coalesce(length(btrim(draft->>'evidenceReference')),0) NOT BETWEEN 1 AND 120
      OR coalesce(draft->>'mode','') NOT IN ('partial','full_remaining')
      OR coalesce(jsonb_array_length(draft->'allocations'),0) NOT BETWEEN 1 AND 60
      OR draft - ARRAY['kind','originalPaymentId','accountingDate','backdateReason','reason','evidenceReference','mode','allocations'] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'allocations') d
      GROUP BY d->>'allocationId' HAVING count(*)>1) THEN
      RAISE EXCEPTION 'TICKET_DUPLICATE_ALLOCATION' USING ERRCODE='23514';
    END IF;
    SELECT l.account_id INTO funding FROM accounting.journal_lines l
      JOIN config.ticketing_cash_accounts f ON (f.tenant_id,f.company_id,f.account_id)=(t,c,l.account_id)
      WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,original.journal_id)
      AND l.base_credit=original.amount AND l.account_classification='asset' AND f.effective_from<=record_day;
    IF funding IS NULL THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;
    FOR candidate IN SELECT a.*,o.control_account_id,o.purpose,o.amount AS face,d.value AS selection
      FROM jsonb_array_elements(draft->'allocations') d
      JOIN finance.ticket_supplier_allocations a ON (a.tenant_id,a.company_id,a.document_id,a.id)=(t,c,original.id,(d.value->>'allocationId')::uuid)
      JOIN finance.ticket_open_items o ON (o.tenant_id,o.company_id,o.id,o.party_id)=(t,c,a.item_id,w.supplier_id)
      ORDER BY o.id FOR UPDATE OF o,a
    LOOP
      IF candidate.selection - ARRAY['allocationId','amount'] <> '{}'::jsonb THEN RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
      row_amount:=travel.ticket_amount(candidate.selection->>'amount');
      SELECT candidate.amount-coalesce(sum(x.amount),0) INTO available FROM finance.ticket_supplier_corrections x
        WHERE (x.tenant_id,x.company_id,x.allocation_id)=(t,c,candidate.id);
      IF row_amount>available OR (draft->>'mode'='full_remaining' AND row_amount<>available) THEN
        RAISE EXCEPTION 'TICKET_CORRECTION_LIMIT' USING ERRCODE='23514';
      END IF;
      IF row_amount>(SELECT correctable FROM travel.ticket_supplier_capacity(t,c,candidate.item_id,candidate.face,record_day)) THEN
        RAISE EXCEPTION 'TICKET_CORRECTION_LIMIT' USING ERRCODE='23514';
      END IF;
      IF NOT EXISTS(SELECT 1 FROM accounting.journal_lines l JOIN accounting.control_account_mappings m
        ON (m.tenant_id,m.company_id,m.account_id)=(t,c,l.account_id)
        WHERE (l.tenant_id,l.company_id,l.journal_id,l.account_id)=(t,c,original.journal_id,candidate.control_account_id)
        AND l.subledger_type='ticket_supplier' AND l.subledger_id=candidate.item_id::text AND l.base_debit=candidate.amount
        AND m.purpose=candidate.purpose AND m.scope_qualifier='default' AND m.status='active') THEN
        RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514';
      END IF;
      n:=coalesce(n,0)+1;
      sale_total:=sale_total+row_amount;
      entries:=entries||jsonb_build_array(travel.ticket_line('credit',w.currency,row_amount,'liability',
        jsonb_build_object('kind','control','purpose',candidate.purpose,'scopeQualifier','default'),'ticket_supplier',candidate.item_id));
    END LOOP;
    IF coalesce(n,0)<>jsonb_array_length(draft->'allocations') THEN RAISE EXCEPTION 'TICKET_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
    IF draft->>'mode'='full_remaining' AND EXISTS (
      SELECT 1 FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.document_id)=(t,c,original.id)
      AND a.amount>coalesce((SELECT sum(x.amount) FROM finance.ticket_supplier_corrections x WHERE (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id)),0)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'allocations') d WHERE (d->>'allocationId')::uuid=a.id)
    ) THEN RAISE EXCEPTION 'TICKET_CORRECTION_LIMIT' USING ERRCODE='23514'; END IF;
    entries:=jsonb_build_array(travel.ticket_line('debit',w.currency,sale_total,'asset',jsonb_build_object('kind','account','accountId',funding)))||entries;
    n:=0;
  ELSE
    n := 0;
    IF w.kind='supplier_payment' AND (jsonb_array_length(draft->'payments') IS DISTINCT FROM 1
      OR (draft->>'supplierId')::uuid IS DISTINCT FROM w.supplier_id
      OR coalesce(length(btrim(draft->'payments'->0->>'reference')),0) NOT BETWEEN 1 AND 120
      OR draft - ARRAY['kind','supplierId','accountingDate','businessDate','currency','backdateReason','notes','payments','allocations'] <> '{}'::jsonb
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'payments') p WHERE
        p - ARRAY['method','accountId','amount','currency','valueDate','reference'] <> '{}'::jsonb)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'allocations') a WHERE a - ARRAY['itemId','amount'] <> '{}'::jsonb)) THEN
      RAISE EXCEPTION 'TICKET_SUPPLIER_PAYMENT_INVALID' USING ERRCODE='23514';
    END IF;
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
      entries := entries||jsonb_build_array(travel.ticket_line(CASE WHEN w.kind='supplier_payment' THEN 'credit' ELSE 'debit' END,w.currency,row_amount,'asset',
        jsonb_build_object('kind','account','accountId',row_value->>'accountId')));
    END LOOP;
    FOR row_value IN SELECT value FROM jsonb_array_elements(draft->'allocations') ORDER BY value->>'itemId' LOOP
      row_amount := travel.ticket_amount(row_value->>'amount');
      SELECT * INTO item FROM finance.ticket_open_items o
        WHERE (o.tenant_id,o.company_id,o.id)=(t,c,(row_value->>'itemId')::uuid)
          AND o.party_id=buyer.id AND o.kind=(CASE WHEN w.kind='supplier_payment' THEN 'payable' ELSE 'receivable' END) AND o.accounting_date<=record_day FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514'; END IF;
      IF w.kind='supplier_payment' AND NOT EXISTS (SELECT 1 FROM travel.ticket_documents sale
        JOIN accounting.journal_lines line ON (line.tenant_id,line.company_id,line.journal_id)=(t,c,sale.journal_id)
        WHERE (sale.tenant_id,sale.company_id,sale.id)=(t,c,item.document_id) AND sale.kind='sale' AND sale.status='posted'
          AND sale.currency=w.currency AND sale.payable_item_id=item.id AND item.purpose='trade_payables'
          AND line.account_id=item.control_account_id AND line.base_credit=item.amount) THEN
        RAISE EXCEPTION 'TICKET_ALLOCATION_INELIGIBLE' USING ERRCODE='23514';
      END IF;
      IF (w.kind='supplier_payment' AND row_amount>(SELECT payable FROM travel.ticket_supplier_capacity(t,c,item.id,item.amount,record_day))) OR
         (w.kind='receipt' AND row_amount>travel.ticket_remaining(t,c,item.id,item.amount,'infinity'::date)) THEN
        RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514';
      END IF;
      SELECT account_id INTO mapped_id FROM accounting.control_account_mappings m
      WHERE (m.tenant_id,m.company_id,m.purpose,m.scope_qualifier)=(t,c,item.purpose,'default') AND m.status='active';
      IF mapped_id IS DISTINCT FROM item.control_account_id THEN
        RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514';
      END IF;
      allocation_total := allocation_total+row_amount;
      entries := entries||jsonb_build_array(travel.ticket_line(CASE WHEN w.kind='supplier_payment' THEN 'debit' ELSE 'credit' END,w.currency,row_amount,CASE WHEN w.kind='supplier_payment' THEN 'liability' ELSE 'asset' END,
        jsonb_build_object('kind','control','purpose',item.purpose,'scopeQualifier','default'),CASE WHEN w.kind='supplier_payment' THEN 'ticket_supplier' ELSE 'ticket_customer' END,item.id));
    END LOOP;
    IF sale_total<>allocation_total THEN
      RAISE EXCEPTION 'TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF sale_total>=1e16 OR cost_total>=1e16 THEN RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
  -- A collection belongs to the originating sale, including each cash/bank leg.
  IF w.kind='sale' THEN
    posting_branch := (draft->>'branchId')::uuid;
    IF posting_branch IS NULL AND EXISTS (
      SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,status)=(t,c,'active')
    ) THEN RAISE EXCEPTION 'TICKET_BRANCH_REQUIRED' USING ERRCODE='23514'; END IF;
    IF posting_branch IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id,status)=(t,c,posting_branch,'active') FOR SHARE
    ) THEN RAISE EXCEPTION 'TICKET_BRANCH_INELIGIBLE' USING ERRCODE='23514'; END IF;
  ELSIF w.kind='supplier_correction' THEN
    SELECT j.branch_id INTO STRICT posting_branch FROM accounting.journal_entries j
    WHERE (j.tenant_id,j.company_id,j.id)=(t,c,original.journal_id);
  ELSE
    SELECT count(*),(array_agg(b.branch_id))[1] INTO branch_groups,posting_branch FROM (
      SELECT DISTINCT j.branch_id FROM jsonb_array_elements(draft->'allocations') a
      JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,(a->>'itemId')::uuid)
      JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id,s.kind,s.status)=(t,c,i.document_id,'sale','posted')
      JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,s.journal_id)
    ) b;
    IF branch_groups<>1 THEN RAISE EXCEPTION 'TICKET_SEPARATE_BRANCH_ALLOCATIONS' USING ERRCODE='23514'; END IF;
  END IF;
  command := jsonb_strip_nulls(jsonb_build_object('kind','post','branchId',posting_branch,'sourceModule','travel_ticketing',
    'sourceDocumentType',CASE WHEN w.kind IN ('supplier_payment','supplier_correction') THEN w.kind WHEN w.kind='sale' THEN 'ticket_sale' ELSE 'receipt_voucher' END,
    'sourceDocumentId',w.id,'sourceEventId',w.id,'sourceEventVersion',w.revision,'idempotencyKey','travel-ticketing:'||w.id,
    'businessDate',coalesce(draft->>'businessDate',to_char(record_day,'YYYY-MM-DD')),'accountingDate',to_char(record_day,'YYYY-MM-DD'),
    'description',CASE WHEN w.kind='supplier_correction' THEN 'Supplier payment accounting correction' WHEN w.kind='supplier_payment' THEN 'Supplier payment' WHEN w.kind='sale' THEN 'Ticket sale' ELSE 'Receipt voucher' END,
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

ALTER FUNCTION travel.ticketing_read(text,text,text,uuid,jsonb) RENAME TO ticketing_read_before_branch;
REVOKE EXECUTE ON FUNCTION travel.ticketing_read_before_branch(text,text,text,uuid,jsonb) FROM PUBLIC,erp_app_runtime;
CREATE FUNCTION travel.ticketing_read(subject text,aal text,view_name text,requested uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  result := travel.ticketing_read_before_branch(subject,aal,view_name,requested,input);
  IF view_name='lookups' THEN
    result := result || jsonb_build_object('branches',(
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name) ORDER BY code,id),'[]')
      FROM platform.branches WHERE (tenant_id,company_id,status)=(platform.current_tenant_id(),platform.current_company_id(),'active')
    ));
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION travel.ticketing_read(text,text,text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticketing_read(text,text,text,uuid,jsonb) TO erp_app_runtime;
CREATE FUNCTION travel.ticket_issuance_summary(subject text, requested_date date, requested_branch text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  issue_day text := to_char(requested_date, 'YYYY-MM-DD');
BEGIN
  IF platform.current_scope_level() IS DISTINCT FROM 'company'
    OR NOT accounting.journal_company_scope(tenant, company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.workflow_actor_has(tenant, company, actor, subject, 'travel.reporting.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE = '42501';
  END IF;
  IF requested_date IS NULL OR requested_date < DATE '0001-01-01'
    OR requested_date > DATE '9999-12-31' THEN
    RAISE EXCEPTION 'TICKET_ISSUANCE_DATE_INVALID' USING ERRCODE = '23514';
  END IF;

  RETURN (
    WITH dated_occurrences AS (
      -- A matched provider receipt supplies the issue date even when a sale uses another date.
      SELECT occurrence.document_id, occurrence.revision, occurrence.line_number
      FROM integration.sabre_sale_claims claim
      JOIN travel.issued_ticket_occurrences occurrence
        ON (occurrence.tenant_id, occurrence.company_id, occurrence.document_id, occurrence.ticket_number) =
           (claim.tenant_id, claim.company_id, claim.sale_id, claim.number)
      WHERE (claim.tenant_id, claim.company_id, claim.issued_on) = (tenant, company, requested_date)
        AND occurrence.issuer = left(claim.number, 3)
      UNION ALL
      SELECT occurrence.document_id, occurrence.revision, occurrence.line_number
      FROM travel.ticket_revisions revision
      JOIN travel.issued_ticket_occurrences occurrence
        ON (occurrence.tenant_id, occurrence.company_id, occurrence.document_id, occurrence.revision) =
           (revision.tenant_id, revision.company_id, revision.document_id, revision.revision)
      WHERE (revision.tenant_id, revision.company_id) = (tenant, company)
        AND revision.draft->>'businessDate' = issue_day
        AND NOT EXISTS (
          SELECT 1
          FROM integration.sabre_sale_claims claim
          WHERE (claim.tenant_id, claim.company_id, claim.sale_id, claim.number) =
                (tenant, company, occurrence.document_id, occurrence.ticket_number)
            AND occurrence.issuer = left(claim.number, 3)
        )
    ), issued AS MATERIALIZED (
      SELECT
        CASE WHEN line.carrier ~ '^[A-Z0-9]{2,3}$' THEN line.carrier ELSE 'Unknown' END AS airline,
        CASE WHEN party.kind = 'agent' THEN party.id END AS agent_id,
        CASE WHEN party.kind IN ('agent','direct') THEN party.kind ELSE 'unrecorded' END AS customer_kind,
        CASE party.kind
          WHEN 'agent' THEN concat_ws(' · ', party.code, party.name)
          WHEN 'direct' THEN 'Direct customers'
          ELSE 'Customer not recorded'
        END AS agent_label,
        nullif(btrim(regexp_replace(revision.draft->>'issuedByStaff', '[[:space:]]+', ' ', 'g')), '') AS staff_label
      FROM dated_occurrences occurrence
      JOIN travel.ticket_documents document
        ON (document.tenant_id, document.company_id, document.id, document.revision,
            document.kind, document.status) =
           (tenant, company, occurrence.document_id, occurrence.revision, 'sale', 'posted')
      JOIN travel.ticket_revisions revision
        ON (revision.tenant_id, revision.company_id, revision.document_id, revision.revision) =
           (tenant, company, occurrence.document_id, occurrence.revision)
      JOIN accounting.journal_entries journal
        ON (journal.tenant_id,journal.company_id,journal.id)=(tenant,company,document.journal_id)
      LEFT JOIN travel.ticket_parties party
        ON (party.tenant_id, party.company_id, party.id) = (tenant, company, document.customer_id)
      CROSS JOIN LATERAL (
        SELECT revision.draft->'lines'->(occurrence.line_number - 1)->>'carrier' AS carrier
      ) line
      WHERE requested_branch IS NULL OR coalesce(journal.branch_id::text,'unassigned')=requested_branch
    ), airlines AS (
      SELECT airline, count(*) AS ticket_count
      FROM issued GROUP BY airline
    ), agent_counts AS (
      SELECT agent_id, customer_kind, agent_label, airline, count(*) AS ticket_count
      FROM issued GROUP BY agent_id, customer_kind, agent_label, airline
    ), agent_rows AS (
      SELECT agent_id, customer_kind, agent_label, sum(ticket_count) AS total,
        jsonb_agg(jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline) AS airlines
      FROM agent_counts GROUP BY agent_id, customer_kind, agent_label
    ), staff_counts AS (
      SELECT lower(staff_label) AS staff_key, min(staff_label COLLATE "C") AS staff_label,
        airline, count(*) AS ticket_count
      FROM issued GROUP BY lower(staff_label), airline
    ), staff_rows AS (
      SELECT min(staff_label COLLATE "C") AS staff_label, sum(ticket_count) AS total,
        jsonb_agg(jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline) AS airlines
      FROM staff_counts GROUP BY staff_key
    )
    SELECT jsonb_build_object(
      'date', issue_day,
      'branches', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'code',b.code,'name',b.name) ORDER BY b.code,b.id),'[]') FROM platform.branches b WHERE (b.tenant_id,b.company_id)=(tenant,company)),
      'total', (SELECT count(*) FROM issued),
      'airlines', coalesce((SELECT jsonb_agg(
        jsonb_build_object('code', airline, 'count', ticket_count) ORDER BY airline
      ) FROM airlines), '[]'::jsonb),
      'agents', coalesce((SELECT jsonb_agg(
        jsonb_build_object('id', agent_id, 'kind', customer_kind, 'label', agent_label,
          'total', total, 'airlines', airlines)
        ORDER BY CASE customer_kind WHEN 'agent' THEN 0 WHEN 'direct' THEN 1 ELSE 2 END,
          lower(agent_label), agent_id
      ) FROM agent_rows), '[]'::jsonb),
      'staff', coalesce((SELECT jsonb_agg(
        jsonb_build_object('label', staff_label, 'total', total, 'airlines', airlines)
        ORDER BY lower(staff_label) NULLS LAST, staff_label
      ) FROM staff_rows), '[]'::jsonb)
    )
  );
END
$$;

REVOKE ALL ON FUNCTION travel.ticket_issuance_summary(text,date,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_issuance_summary(text,date,text) TO erp_app_runtime;
ALTER FUNCTION travel.ticket_dashboard(uuid,uuid,date,date,date,boolean) RENAME TO ticket_dashboard_before_branch;
CREATE FUNCTION travel.ticket_dashboard(t uuid,c uuid,as_of date,first_day date,last_day date,disclose_cash boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE result jsonb; balances jsonb;
BEGIN
  result := travel.ticket_dashboard_before_branch(t,c,as_of,first_day,last_day,disclose_cash);
  IF disclose_cash AND result#>>'{debtCoverage,receivable,book}' IS NOT NULL AND result#>>'{debtCoverage,payable,book}' IS NOT NULL THEN
    WITH balances_by_branch AS (
      SELECT l.branch_id,
        sum(l.base_debit-l.base_credit) FILTER (WHERE a.side='receivable') AS receivable,
        sum(l.base_credit-l.base_debit) FILTER (WHERE a.side='payable') AS payable
      FROM travel.trade_debt_catalog(t,c,as_of) a
      JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.account_id)=(t,c,a.id)
      JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
      WHERE j.accounting_date<=as_of GROUP BY l.branch_id
    ), offices AS (
      SELECT id,code,name FROM platform.branches WHERE (tenant_id,company_id)=(t,c)
      UNION ALL SELECT NULL::uuid,NULL,'Unassigned' WHERE EXISTS(SELECT 1 FROM balances_by_branch WHERE branch_id IS NULL)
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('branchId',o.id,'name',o.name,
      'receivable',coalesce(b.receivable,0.0000)::text,'payable',coalesce(b.payable,0.0000)::text) ORDER BY o.code NULLS LAST),'[]')
    INTO balances FROM offices o LEFT JOIN balances_by_branch b ON o.id IS NOT DISTINCT FROM b.branch_id;
  END IF;
  RETURN result || jsonb_build_object('branchDebt',balances);
END $$;
REVOKE ALL ON FUNCTION travel.ticket_dashboard(uuid,uuid,date,date,date,boolean) FROM PUBLIC,erp_app_runtime;
COMMIT;
