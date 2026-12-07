BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE finance.cheque_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('receive', 'payment', 'deposit')),
  entry_date date NOT NULL,
  financial_year_id uuid NOT NULL,
  cheque_number varchar(40) NOT NULL CHECK (btrim(cheque_number) <> ''),
  cheque_date date NOT NULL,
  bank_name varchar(200) NOT NULL CHECK (btrim(bank_name) <> ''),
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  amount numeric(20,4) NOT NULL CHECK (amount > 0),
  cash_cheque boolean NOT NULL,
  credit_account_id uuid NOT NULL,
  debit_account_id uuid,
  received_cheque_id uuid,
  voucher_reference varchar(64) NOT NULL,
  note varchar(500) NOT NULL,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  request jsonb NOT NULL,
  correlation_id varchar(128) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT cheque_scope_key UNIQUE (tenant_id, company_id, id),
  CONSTRAINT cheque_operation_key UNIQUE (tenant_id, company_id, actor_id, operation_id),
  CONSTRAINT cheque_company_fk FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT cheque_year_fk FOREIGN KEY (tenant_id, company_id, financial_year_id)
    REFERENCES accounting.financial_years(tenant_id, company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT cheque_credit_fk FOREIGN KEY (tenant_id, company_id, credit_account_id)
    REFERENCES accounting.accounts(tenant_id, company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT cheque_debit_fk FOREIGN KEY (tenant_id, company_id, debit_account_id)
    REFERENCES accounting.accounts(tenant_id, company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT cheque_source_fk FOREIGN KEY (tenant_id, company_id, received_cheque_id)
    REFERENCES finance.cheque_entries(tenant_id, company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((kind = 'deposit') = (received_cheque_id IS NOT NULL)),
  CHECK ((kind = 'receive') = (debit_account_id IS NULL)),
  CHECK (credit_account_id <> debit_account_id),
  CHECK (kind <> 'deposit' OR cheque_date <= entry_date),
  CHECK (kind = 'payment' OR voucher_reference = '')
);
CREATE UNIQUE INDEX cheque_one_deposit ON finance.cheque_entries (tenant_id, company_id, received_cheque_id)
  WHERE received_cheque_id IS NOT NULL;
CREATE UNIQUE INDEX cheque_unique_received ON finance.cheque_entries
  (tenant_id, company_id, credit_account_id, lower(bank_name), lower(cheque_number), cheque_date)
  WHERE kind = 'receive';
CREATE UNIQUE INDEX cheque_unique_payment ON finance.cheque_entries
  (tenant_id, company_id, credit_account_id, lower(cheque_number))
  WHERE kind = 'payment';
CREATE INDEX cheque_register_idx ON finance.cheque_entries (tenant_id, company_id, kind, id DESC);

ALTER TABLE finance.cheque_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.cheque_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY cheque_company_scope ON finance.cheque_entries TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id, company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id, company_id));
CREATE TRIGGER cheque_immutable BEFORE UPDATE OR DELETE ON finance.cheque_entries
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER cheque_no_truncate BEFORE TRUNCATE ON finance.cheque_entries
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();
REVOKE ALL ON finance.cheque_entries FROM PUBLIC, erp_app_runtime;

CREATE FUNCTION finance.cheque_entry_json(entry finance.cheque_entries)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'id', entry.id, 'kind', entry.kind, 'entryDate', to_char(entry.entry_date, 'YYYY-MM-DD'),
    'financialYearId', fy.id, 'financialYearCode', fy.code,
    'chequeNumber', entry.cheque_number, 'chequeDate', to_char(entry.cheque_date, 'YYYY-MM-DD'),
    'currency', entry.currency, 'amount', entry.amount::text, 'bankName', entry.bank_name,
    'cashCheque', entry.cash_cheque, 'creditAccountId', cr.id, 'creditAccountName', cr.code || ' · ' || cr.name,
    'debitAccountId', dr.id, 'debitAccountName', dr.code || ' · ' || dr.name,
    'receivedChequeId', entry.received_cheque_id, 'voucherReference', entry.voucher_reference,
    'note', entry.note, 'deposited', entry.kind = 'receive' AND EXISTS (
      SELECT 1 FROM finance.cheque_entries d
      WHERE (d.tenant_id, d.company_id, d.received_cheque_id) = (entry.tenant_id, entry.company_id, entry.id)))
  FROM accounting.financial_years fy
  JOIN accounting.accounts cr ON (cr.tenant_id, cr.company_id, cr.id) =
    (entry.tenant_id, entry.company_id, entry.credit_account_id)
  LEFT JOIN accounting.accounts dr ON (dr.tenant_id, dr.company_id, dr.id) =
    (entry.tenant_id, entry.company_id, entry.debit_account_id)
  WHERE (fy.tenant_id, fy.company_id, fy.id) = (entry.tenant_id, entry.company_id, entry.financial_year_id)
$$;
REVOKE ALL ON FUNCTION finance.cheque_entry_json(finance.cheque_entries) FROM PUBLIC;

CREATE FUNCTION finance.cheque_register(subject text, correlation text, mode text, payload jsonb)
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
        WHERE (e.tenant_id, e.company_id, e.kind) = (t, c, entry_kind)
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
      (t, c, (payload->>'receivedChequeId')::uuid, 'receive');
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
REVOKE ALL ON FUNCTION finance.cheque_register(text, text, text, jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA finance TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION finance.cheque_register(text, text, text, jsonb) TO erp_app_runtime;
COMMIT;
