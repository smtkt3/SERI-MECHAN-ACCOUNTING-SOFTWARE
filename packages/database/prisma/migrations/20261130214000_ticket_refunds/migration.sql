BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE travel.ticket_refund_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  status text NOT NULL CHECK (status IN ('draft','discarded')),
  draft jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  correlation varchar(128) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,refund_id,revision),
  UNIQUE (tenant_id,company_id,actor_id,operation_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,sale_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,refund_id) REFERENCES travel.ticket_refund_revisions(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((revision=1)=(id=refund_id) AND (revision>1 OR status='draft'))
);
CREATE INDEX ticket_refund_sale_idx ON travel.ticket_refund_revisions(tenant_id,company_id,sale_id,refund_id,revision DESC);
ALTER TABLE travel.ticket_refund_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.ticket_refund_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY refund_read ON travel.ticket_refund_revisions FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY refund_append ON travel.ticket_refund_revisions FOR INSERT TO erp_migrator
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND actor_id=platform.current_actor_id());
REVOKE ALL ON travel.ticket_refund_revisions FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER refund_immutable BEFORE UPDATE OR DELETE ON travel.ticket_refund_revisions
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER refund_no_truncate BEFORE TRUNCATE ON travel.ticket_refund_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION travel.ticket_refund_record(refund travel.ticket_refund_revisions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'id',refund.refund_id,'reference','RF-'||upper(right(refund.refund_id::text,12)),
    'version',refund.revision,'status',refund.status,'draft',refund.draft,
    'receiptNumber',sale.document_number,'pnr',source.draft->>'pnr','billedTo',party.name,'currency',sale.currency)
  FROM travel.ticket_documents sale
  JOIN travel.ticket_revisions source ON (source.tenant_id,source.company_id,source.document_id,source.revision)=
    (sale.tenant_id,sale.company_id,sale.id,sale.revision)
  JOIN travel.ticket_parties party ON (party.tenant_id,party.company_id,party.id)=(sale.tenant_id,sale.company_id,sale.customer_id)
  WHERE (sale.tenant_id,sale.company_id,sale.id)=(refund.tenant_id,refund.company_id,refund.sale_id)
$$;
REVOKE ALL ON FUNCTION travel.ticket_refund_record(travel.ticket_refund_revisions) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.ticket_refund(subject text, correlation text, action_name text, requested uuid, input jsonb)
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
      WHERE (sale.tenant_id,sale.company_id,sale.kind,sale.status)=(tenant,company,'sale','posted')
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
      WHERE (sale.tenant_id,sale.company_id,sale.id,sale.kind,sale.status)=(tenant,company,requested,'sale','posted'));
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
    WHERE (r.tenant_id,r.company_id,r.refund_id)=(tenant,company,requested) ORDER BY r.revision DESC LIMIT 1;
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
    WHERE (r.tenant_id,r.company_id,r.refund_id)=(tenant,company,requested) ORDER BY r.revision DESC LIMIT 1;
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
    WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status)=(tenant,company,chosen_sale,'sale','posted');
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
REVOKE ALL ON FUNCTION travel.ticket_refund(text,text,text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_refund(text,text,text,uuid,jsonb) TO erp_app_runtime;
COMMIT;
