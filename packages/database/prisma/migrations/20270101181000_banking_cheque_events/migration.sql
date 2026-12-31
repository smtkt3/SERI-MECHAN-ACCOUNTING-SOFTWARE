BEGIN;
SET LOCAL lock_timeout='5s';
-- The cheque register only references existing journals. Nothing here posts or changes the GL.
CREATE TABLE finance.cheque_events (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, entry_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 operation_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('clear','bounce','cancel')),
 happened_on date NOT NULL, reference varchar(100) NOT NULL CHECK(length(btrim(reference))>0),
 reason varchar(240) NOT NULL CHECK(length(btrim(reason))>=3),
 journal_id uuid, line_id uuid, request jsonb NOT NULL,
 correlation_id varchar(128) NOT NULL, created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,company_id,entry_id) REFERENCES finance.cheque_entries(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,line_id) REFERENCES accounting.journal_lines(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 UNIQUE(tenant_id,company_id,actor_id,operation_id),
 UNIQUE(tenant_id,company_id,entry_id,action),
 UNIQUE(tenant_id,company_id,line_id),
 CHECK ((journal_id IS NULL)=(line_id IS NULL)),
 CHECK (action<>'clear' OR journal_id IS NOT NULL),
 CHECK (action<>'cancel' OR journal_id IS NULL)
);
ALTER TABLE finance.cheque_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.cheque_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.cheque_events FROM PUBLIC,erp_app_runtime;
CREATE POLICY cheque_event_scope ON finance.cheque_events TO erp_migrator USING (
 accounting.journal_company_scope(tenant_id,company_id)
 AND EXISTS (SELECT FROM finance.cheque_entries ce WHERE (ce.tenant_id,ce.company_id,ce.id)=
   (cheque_events.tenant_id,cheque_events.company_id,cheque_events.entry_id)));
CREATE TRIGGER cheque_events_immutable BEFORE UPDATE OR DELETE ON finance.cheque_events
 FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER cheque_events_no_truncate BEFORE TRUNCATE ON finance.cheque_events
 FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION finance.cheque_status(entry finance.cheque_entries)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $state$
 WITH target AS (
  SELECT coalesce((SELECT id FROM finance.cheque_entries d
     WHERE (d.tenant_id,d.company_id,d.received_cheque_id)=(entry.tenant_id,entry.company_id,entry.id)),entry.id) AS id)
 SELECT coalesce((SELECT CASE action WHEN 'bounce' THEN 'bounced' WHEN 'cancel' THEN 'cancelled' ELSE 'cleared' END
  FROM finance.cheque_events ev WHERE (tenant_id,company_id,entry_id)=(entry.tenant_id,entry.company_id,target.id)
  ORDER BY action='bounce' DESC LIMIT 1),
  CASE WHEN entry.kind='payment' THEN 'issued' WHEN entry.kind='deposit' OR target.id<>entry.id THEN 'deposited' ELSE 'awaiting_deposit' END)
 FROM target
$state$;
REVOKE ALL ON FUNCTION finance.cheque_status(finance.cheque_entries) FROM PUBLIC,erp_app_runtime;

ALTER FUNCTION finance.cheque_entry_json(finance.cheque_entries) RENAME TO cheque_entry_base;
CREATE FUNCTION finance.cheque_entry_json(entry finance.cheque_entries)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $detail$
 SELECT finance.cheque_entry_base(entry)||jsonb_build_object(
   'status',finance.cheque_status(entry),
   'journalId',(array_agg(journal_id ORDER BY action='bounce' DESC) FILTER (WHERE journal_id IS NOT NULL))[1],
   'events',coalesce(jsonb_agg(jsonb_build_object('action',action,'date',happened_on,'reference',reference,
     'reason',reason,'journalId',journal_id) ORDER BY action='bounce',created_at),'[]'::jsonb))
 FROM finance.cheque_events ev WHERE (ev.tenant_id,ev.company_id,ev.entry_id)=
  (entry.tenant_id,entry.company_id,coalesce((SELECT id FROM finance.cheque_entries d
     WHERE (d.tenant_id,d.company_id,d.received_cheque_id)=(entry.tenant_id,entry.company_id,entry.id)),entry.id))
$detail$;
REVOKE ALL ON FUNCTION finance.cheque_entry_json(finance.cheque_entries) FROM PUBLIC,erp_app_runtime;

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
  is_owner boolean; today date; eligible boolean:=coalesce((payload->>'eligible')::boolean,false);
  saved finance.cheque_events; original finance.cheque_events; current_state text;
  act text:=payload->>'action'; event_day date; evidence text:=nullif(btrim(payload->>'journalNumber'),'');
  cheque_branch uuid; journals uuid[]; lines uuid[];
BEGIN
  PERFORM set_config('app.journal_gateway', 'on', true);
  IF NOT accounting.journal_company_scope(t, c) OR actor IS NULL
     OR NOT accounting.workflow_actor_has(t, c, actor, subject, 'accounting.ledger.read') THEN
    RETURN jsonb_build_object('error', 'INSUFFICIENT_PERMISSIONS');
  END IF;

  is_owner:=coalesce(platform.company_owner(t,c)=actor,false);
  SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO STRICT today FROM platform.companies WHERE (tenant_id,id)=(t,c);
  IF mode = 'search' THEN
    RETURN (
      WITH matching AS MATERIALIZED (
        SELECT e,finance.cheque_status(e) AS state FROM finance.cheque_entries e
        WHERE (e.tenant_id,e.company_id,e.kind)=(t,c,entry_kind)
          AND (e.actor_id=actor OR is_owner OR (entry_kind='receive' AND eligible
             AND accounting.workflow_actor_has(t,c,actor,subject,'finance.cheque.deposit_company')))
          AND ((payload->>'from') IS NULL OR e.entry_date >= (payload->>'from')::date)
          AND ((payload->>'to') IS NULL OR e.entry_date <= (payload->>'to')::date)
          AND strpos(lower(concat_ws(' ',e.cheque_number,e.bank_name,e.voucher_reference,e.id)),coalesce(lower(payload->>'search'),''))>0
      ), filtered AS (
        SELECT e,state,
          (entry_kind='receive' AND state='awaiting_deposit' OR entry_kind='payment' AND state='issued'
            OR entry_kind='deposit' AND state='deposited') AS outstanding
        FROM matching WHERE NOT eligible OR state='awaiting_deposit'
      ), numbered AS (
        SELECT e,row_number() OVER (ORDER BY (e).id DESC) AS position FROM filtered
        WHERE payload->>'cursor' IS NULL OR (e).id<(payload->>'cursor')::uuid
        ORDER BY (e).id DESC LIMIT 51
      )
      SELECT jsonb_build_object(
        'items',coalesce(jsonb_agg(finance.cheque_entry_json(e) ORDER BY position) FILTER(WHERE position<=50),'[]'::jsonb),
        'nextCursor',CASE WHEN count(*)>50 THEN (array_agg((e).id ORDER BY position))[50] END,
        'summary',(SELECT jsonb_build_object(
          'outstanding',count(*) FILTER(WHERE outstanding),
          'overdue',count(*) FILTER(WHERE outstanding AND greatest((e).cheque_date,(e).entry_date)<today),
          'bounced',count(*) FILTER(WHERE state='bounced'),'cancelled',count(*) FILTER(WHERE state='cancelled'),
          'cleared',count(*) FILTER(WHERE state='cleared')) FROM filtered))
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

  SELECT ev.* INTO saved FROM finance.cheque_events ev WHERE (ev.tenant_id,ev.company_id,ev.actor_id,ev.operation_id)=(t,c,actor,op);
  IF FOUND AND saved.request IS DISTINCT FROM payload THEN
    RETURN jsonb_build_object('error','CHEQUE_OPERATION_CONFLICT');
  END IF;
  IF payload?'action' THEN
    SELECT e.* INTO entry FROM finance.cheque_entries e
     WHERE (e.tenant_id,e.company_id,e.id,e.kind)=(t,c,(payload->>'id')::uuid,entry_kind)
      AND (e.actor_id=actor OR is_owner);
    IF NOT FOUND THEN RETURN jsonb_build_object('error','CHEQUE_SOURCE'); END IF;
    IF saved.id IS NOT NULL THEN RETURN finance.cheque_entry_json(entry); END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('cheque-entry:'||c||':'||coalesce(entry.received_cheque_id,entry.id),0));
    current_state:=finance.cheque_status(entry);
    event_day:=(payload->>'date')::date;
    IF (CASE act WHEN 'cancel' THEN current_state IN ('issued','awaiting_deposit')
       WHEN 'clear' THEN entry_kind IN ('payment','deposit') AND current_state IN ('issued','deposited')
       WHEN 'bounce' THEN entry_kind IN ('payment','deposit') AND current_state IN ('issued','deposited','cleared')
       ELSE false END) IS NOT TRUE
       OR event_day IS NULL OR event_day>today OR event_day<entry.entry_date
       OR (act<>'cancel' AND event_day<entry.cheque_date)
       OR coalesce(length(btrim(payload->>'reference')),0) NOT BETWEEN 1 AND 100
       OR coalesce(length(btrim(payload->>'reason')),0) NOT BETWEEN 3 AND 240
       OR EXISTS(SELECT FROM finance.cheque_events ev WHERE (ev.tenant_id,ev.company_id,ev.entry_id)=(t,c,entry.id) AND ev.happened_on>event_day)
    THEN RETURN jsonb_build_object('error','CHEQUE_STATE'); END IF;

    IF (act='clear' OR current_state='cleared') AND evidence IS NULL
       OR act='cancel' AND evidence IS NOT NULL OR length(evidence)>120
    THEN RETURN jsonb_build_object('error','CHEQUE_JOURNAL'); END IF;
    IF evidence IS NOT NULL THEN
      SELECT ev.* INTO original FROM finance.cheque_events ev
       WHERE (ev.tenant_id,ev.company_id,ev.entry_id,ev.action)=(t,c,entry.id,'clear');
      SELECT rb.branch_id INTO cheque_branch FROM platform.record_branches rb
       WHERE (rb.tenant_id,rb.company_id,rb.family,rb.record_id)=(t,c,'cheque',entry.id);
      SELECT array_agg(j.id),array_agg(l.id) INTO journals,lines
      FROM accounting.journal_entries j
      JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(t,c,j.id)
      LEFT JOIN platform.record_branches rb ON (rb.tenant_id,rb.company_id,rb.family,rb.record_id)=(t,c,'journal',j.id)
      WHERE (j.tenant_id,j.company_id,j.journal_number)=(t,c,evidence)
        AND j.accounting_date<=event_day
        AND l.account_id=CASE WHEN entry_kind='deposit' THEN entry.debit_account_id ELSE entry.credit_account_id END
        AND l.direction::text=CASE WHEN (entry_kind='deposit')=(act='clear') THEN 'debit' ELSE 'credit' END
        AND l.transaction_currency=entry.currency AND l.transaction_amount=entry.amount
        AND coalesce(l.branch_id,j.branch_id,rb.branch_id) IS NOT DISTINCT FROM cheque_branch
        AND (j.reverses_id IS NULL OR act='bounce')
        AND (original.id IS NULL OR (j.reverses_id=original.journal_id AND l.original_line_id=original.line_id))
        AND NOT EXISTS(SELECT FROM accounting.journal_entries rev WHERE (rev.tenant_id,rev.company_id,rev.reverses_id)=(t,c,j.id));
      IF cardinality(lines) IS DISTINCT FROM 1 THEN RETURN jsonb_build_object('error','CHEQUE_JOURNAL'); END IF;
    END IF;
    INSERT INTO finance.cheque_events(id,tenant_id,company_id,entry_id,actor_id,operation_id,action,happened_on,
      reference,reason,journal_id,line_id,request,correlation_id)
     VALUES (accounting.journal_uuid_v7(),t,c,entry.id,actor,op,act,event_day,btrim(payload->>'reference'),
       btrim(payload->>'reason'),journals[1],lines[1],payload,correlation)
     ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','CHEQUE_JOURNAL'); END IF;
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
    PERFORM pg_advisory_xact_lock(hashtextextended('cheque-entry:'||c||':'||(payload->>'receivedChequeId')::uuid,0));
    SELECT e.* INTO source FROM finance.cheque_entries e
    WHERE (e.tenant_id, e.company_id, e.id, e.kind) =
      (t, c, (payload->>'receivedChequeId')::uuid, 'receive') AND (e.actor_id=actor OR accounting.workflow_actor_has(t,c,actor,subject,'finance.cheque.deposit_company'));
    IF NOT FOUND OR source.currency <> entry.currency THEN
      RETURN jsonb_build_object('error', 'CHEQUE_SOURCE');
    END IF;
    IF finance.cheque_status(source)='cancelled' THEN RETURN jsonb_build_object('error','CHEQUE_STATE'); END IF;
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
  IF entry_kind='deposit' AND platform.operating_branch() IS NULL THEN
    INSERT INTO platform.record_branches(tenant_id,company_id,family,record_id,branch_id)
      SELECT t,c,'cheque',entry.id,rb.branch_id FROM platform.record_branches rb
      WHERE (rb.tenant_id,rb.company_id,rb.family,rb.record_id)=(t,c,'cheque',source.id)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN finance.cheque_entry_json(entry);
END
$$;

-- A cancellation resolves the same pending-deposit reminder as a deposit.
DO $detector$
DECLARE
 definition text; anchor text:=$old$CASE WHEN deposit.id IS NULL THEN 'active' ELSE 'cleared' END$old$;
BEGIN
 SELECT pg_get_functiondef('business.exception_candidates_bound(text,text,text,text)'::regprocedure) INTO definition;
 IF array_length(string_to_array(definition,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected cheque reminder source';
 END IF;
 EXECUTE replace(definition,anchor,$new$CASE WHEN deposit.id IS NULL AND finance.cheque_status(e)='awaiting_deposit' THEN 'active' ELSE 'cleared' END$new$);
END $detector$;
COMMIT;
