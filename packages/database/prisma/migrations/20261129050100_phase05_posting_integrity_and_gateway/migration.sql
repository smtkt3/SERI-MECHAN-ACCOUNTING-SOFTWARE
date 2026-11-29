BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION accounting.journal_company_scope(t uuid, c uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$
  SELECT (platform.current_scope_level() = 'company'
      AND platform.current_tenant_id() = t AND platform.current_company_id() = c) IS TRUE
$$;
REVOKE ALL ON FUNCTION accounting.journal_company_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.journal_company_scope(uuid, uuid) TO erp_app_runtime;

-- FORCE RLS applies to the gateway owner as well. These policies permit the
-- owner to resolve and lock only the current legal company's configuration.
DO $$
DECLARE
  relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'platform.branches'::regclass, 'platform.departments'::regclass,
    'config.company_financial_profiles'::regclass, 'config.accounting_policy_versions'::regclass,
    'config.company_currencies'::regclass, 'config.exchange_rates'::regclass,
    'config.document_numbering_policies'::regclass, 'config.financial_dimensions'::regclass,
    'accounting.financial_years'::regclass, 'accounting.accounting_periods'::regclass,
    'accounting.accounts'::regclass, 'accounting.control_account_mappings'::regclass,
    'accounting.posting_account_mappings'::regclass
  ] LOOP
    EXECUTE format(
      'CREATE POLICY journal_gateway_owner_read ON %s FOR SELECT TO erp_migrator
       USING (accounting.journal_company_scope(tenant_id, company_id) AND current_setting(''app.journal_gateway'', true) = ''on'')', relation);
    EXECUTE format(
      'CREATE POLICY journal_gateway_owner_pin ON %s FOR UPDATE TO erp_migrator
       USING (accounting.journal_company_scope(tenant_id, company_id) AND current_setting(''app.journal_gateway'', true) = ''on'') WITH CHECK (%s)', relation,
      CASE WHEN relation IN ('config.company_financial_profiles'::regclass, 'accounting.accounts'::regclass)
           THEN 'accounting.journal_company_scope(tenant_id, company_id)' ELSE 'false' END);
  END LOOP;

  FOREACH relation IN ARRAY ARRAY[
    'accounting.posting_authorizations'::regclass, 'accounting.journal_entries'::regclass,
    'accounting.journal_lines'::regclass, 'accounting.document_number_counters'::regclass,
    'audit.financial_posting_events'::regclass, 'integration.outbox_events'::regclass
  ] LOOP
    EXECUTE format(
      'CREATE POLICY journal_gateway_owner ON %s FOR ALL TO erp_migrator
       USING (accounting.journal_company_scope(tenant_id, company_id))
       WITH CHECK (accounting.journal_company_scope(tenant_id, company_id))', relation);
  END LOOP;

  FOREACH relation IN ARRAY ARRAY[
    'accounting.journal_entries'::regclass, 'accounting.journal_lines'::regclass,
    'audit.financial_posting_events'::regclass
  ] LOOP
    EXECUTE format('GRANT SELECT ON TABLE %s TO erp_app_runtime', relation);
    EXECUTE format(
      'CREATE POLICY journal_company_read ON %s FOR SELECT TO erp_app_runtime
       USING (accounting.journal_company_scope(tenant_id, company_id))', relation);
  END LOOP;
END
$$;

CREATE POLICY journal_gateway_company_read ON platform.companies FOR SELECT TO erp_migrator
USING (accounting.journal_company_scope(tenant_id, id) AND current_setting('app.journal_gateway', true) = 'on');
CREATE POLICY journal_gateway_company_pin ON platform.companies FOR UPDATE TO erp_migrator
USING (accounting.journal_company_scope(tenant_id, id) AND current_setting('app.journal_gateway', true) = 'on') WITH CHECK (false);

ALTER TABLE accounting.posting_authorizations
ADD CONSTRAINT ck_journal_approval_separation CHECK (
  prepared_by_id <> approved_by_id AND btrim(evidence_ref) <> ''
  AND request_hash ~ '^[a-f0-9]{64}$' AND (expires_at IS NULL OR expires_at > approved_at)
);
ALTER TABLE accounting.journal_entries
ADD CONSTRAINT ck_journal_entry_identity CHECK (
  source_event_version > 0 AND request_hash ~ '^[a-f0-9]{64}$'
  AND base_minor_units >= 0 AND base_minor_units <= 4 AND reverses_id IS DISTINCT FROM id
  AND ((reverses_id IS NULL AND reversal_reason IS NULL)
       OR (reverses_id IS NOT NULL AND length(btrim(reversal_reason)) >= 10 AND reversal_reason IS NOT NULL))
);
ALTER TABLE accounting.journal_lines
ADD CONSTRAINT ck_journal_line_effect CHECK (
  line_number >= 1 AND line_number <= 250 AND transaction_amount > 0 AND transaction_amount < 'Infinity'::numeric
  AND applied_rate > 0 AND applied_rate < 'Infinity'::numeric
  AND base_debit >= 0 AND base_debit < 'Infinity'::numeric
  AND base_credit >= 0 AND base_credit < 'Infinity'::numeric
  AND ((direction = 'debit' AND base_debit > 0 AND base_credit = 0)
       OR (direction = 'credit' AND base_credit > 0 AND base_debit = 0))
  AND ((exchange_rate_id IS NULL AND applied_rate = 1 AND rate_date IS NULL AND rate_source = 'base_currency')
       OR (exchange_rate_id IS NOT NULL AND rate_date IS NOT NULL))
  AND ((subledger_type IS NULL AND subledger_id IS NULL)
       OR (subledger_type IS NOT NULL AND subledger_id IS NOT NULL AND subledger_type <> '' AND subledger_id <> ''))
  AND ((control_mapping_id IS NULL AND control_mapping_version IS NULL)
       OR (control_mapping_id IS NOT NULL AND control_mapping_version IS NOT NULL AND control_mapping_version > 0))
  AND ((posting_mapping_id IS NULL AND posting_mapping_version IS NULL)
       OR (posting_mapping_id IS NOT NULL AND posting_mapping_version IS NOT NULL AND posting_mapping_version > 0))
);
ALTER TABLE accounting.document_number_counters ADD CONSTRAINT ck_journal_counter_positive CHECK (last_value > 0);

CREATE FUNCTION accounting.protect_posting_history()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'POSTING_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END
$$;
REVOKE ALL ON FUNCTION accounting.protect_posting_history() FROM PUBLIC;

DO $$
DECLARE
  relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'accounting.posting_authorizations'::regclass, 'accounting.journal_entries'::regclass,
    'accounting.journal_lines'::regclass, 'audit.financial_posting_events'::regclass,
    'integration.outbox_events'::regclass
  ] LOOP
    EXECUTE format('CREATE TRIGGER no_posting_edits BEFORE UPDATE OR DELETE ON %s
      FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history()', relation);
    EXECUTE format('CREATE TRIGGER no_posting_truncate BEFORE TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history()', relation);
  END LOOP;
END
$$;

CREATE FUNCTION accounting.require_unfinalised_journal_line()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM accounting.journal_entries
    WHERE (tenant_id, company_id, id) = (NEW.tenant_id, NEW.company_id, NEW.journal_id) FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM audit.financial_posting_events
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.journal_id)
  ) THEN
    RAISE EXCEPTION 'POSTING_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounting.require_unfinalised_journal_line() FROM PUBLIC;
CREATE TRIGGER guard_journal_line_insert BEFORE INSERT ON accounting.journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting.require_unfinalised_journal_line();

CREATE FUNCTION accounting.check_committed_journal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  n integer;
  max_sequence integer;
  debits numeric;
  credits numeric;
BEGIN
  SELECT count(*), max(line_number), sum(base_debit), sum(base_credit)
    INTO n, max_sequence, debits, credits
    FROM accounting.journal_lines
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id);
  IF n < 2 OR max_sequence <> n OR debits <> credits OR debits <= 0 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit.financial_posting_events
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id))
    OR NOT EXISTS (SELECT 1 FROM integration.outbox_events
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id)) THEN
    RAISE EXCEPTION 'JOURNAL_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION accounting.check_committed_journal() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER check_committed_journal AFTER INSERT ON accounting.journal_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION accounting.check_committed_journal();

-- The existing Phase 04 fields become monotonically set by the gateway.
CREATE FUNCTION accounting.protect_first_posting_flags()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'accounts' THEN
      IF NEW.has_posted_activity THEN RAISE EXCEPTION 'POSTING_FLAG_PROTECTED' USING ERRCODE = '23514'; END IF;
    ELSIF NEW.first_posting_locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'POSTING_FLAG_PROTECTED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'accounts' THEN
    IF NEW.has_posted_activity IS DISTINCT FROM OLD.has_posted_activity
      AND (current_user <> 'erp_migrator' OR OLD.has_posted_activity OR NOT NEW.has_posted_activity) THEN
      RAISE EXCEPTION 'POSTING_FLAG_PROTECTED' USING ERRCODE = '23514';
    END IF;
    -- These fields affect historical reporting or currency interpretation.
    IF OLD.has_posted_activity AND
      (NEW.classification, NEW.reporting_subcategory, NEW.normal_balance, NEW.code,
       NEW.is_posting_account, NEW.is_contra, NEW.currency_code, NEW.parent_account_id,
       NEW.reporting_group_code, NEW.account_subtype) IS DISTINCT FROM
      (OLD.classification, OLD.reporting_subcategory, OLD.normal_balance, OLD.code,
       OLD.is_posting_account, OLD.is_contra, OLD.currency_code, OLD.parent_account_id,
       OLD.reporting_group_code, OLD.account_subtype) THEN
      RAISE EXCEPTION 'POSTED_ACCOUNT_STRUCTURE_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.first_posting_locked_at IS DISTINCT FROM OLD.first_posting_locked_at
      AND (current_user <> 'erp_migrator' OR OLD.first_posting_locked_at IS NOT NULL OR NEW.first_posting_locked_at IS NULL) THEN
      RAISE EXCEPTION 'POSTING_FLAG_PROTECTED' USING ERRCODE = '23514';
    END IF;
    IF OLD.first_posting_locked_at IS NOT NULL AND
      (NEW.accounting_framework, NEW.financial_year_end_month, NEW.financial_year_end_day)
        IS DISTINCT FROM (OLD.accounting_framework, OLD.financial_year_end_month, OLD.financial_year_end_day) THEN
      RAISE EXCEPTION 'POSTED_PROFILE_STRUCTURE_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounting.protect_first_posting_flags() FROM PUBLIC;
CREATE TRIGGER protect_first_posted_use BEFORE INSERT OR UPDATE ON accounting.accounts
FOR EACH ROW EXECUTE FUNCTION accounting.protect_first_posting_flags();
CREATE TRIGGER protect_first_posted_use BEFORE INSERT OR UPDATE ON config.company_financial_profiles
FOR EACH ROW EXECUTE FUNCTION accounting.protect_first_posting_flags();

-- Internal helpers are available only to the owner through the posting gateway.
CREATE FUNCTION accounting.journal_uuid_v7()
RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
    || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid
$$;
REVOKE ALL ON FUNCTION accounting.journal_uuid_v7() FROM PUBLIC;

CREATE FUNCTION accounting.journal_request_hash(command jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT encode(sha256(convert_to((command - 'idempotencyKey' - 'approvalId')::text, 'UTF8')), 'hex')
$$;
REVOKE ALL ON FUNCTION accounting.journal_request_hash(jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.assert_journal_actor(subject text, is_reversal boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  claims jsonb;
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  has_post boolean;
  has_reverse boolean;
BEGIN
  IF NOT accounting.journal_company_scope(t, c)
    OR current_setting('transaction_isolation') <> 'read committed'
    OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'POSTING_SCOPE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  claims := platform.resolve_user_memberships('supabase', subject);
  IF (claims->'user'->>'id')::uuid IS DISTINCT FROM actor
    OR claims->'user'->>'status' IS DISTINCT FROM 'active'
    OR claims->'user'->>'identityStatus' IS DISTINCT FROM 'active'
    OR NOT EXISTS (SELECT 1 FROM platform.companies WHERE tenant_id=t AND id=c AND status='active') THEN
    RAISE EXCEPTION 'POSTING_PERMISSION_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(bool_or(a->'permissions' ? 'accounting.journal.post'), false),
    coalesce(bool_or(a->'permissions' ? 'accounting.journal.reverse'), false)
  INTO has_post, has_reverse
  FROM jsonb_array_elements(claims->'roleAssignments') assignments(a)
  WHERE (a->>'tenantId')::uuid = t AND a->>'status' = 'active'
    AND (a->>'scopeLevel' = 'tenant' OR (a->>'scopeLevel' = 'company' AND (a->>'companyId')::uuid = c
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') cm
        WHERE (cm->>'tenantId')::uuid=t AND (cm->>'companyId')::uuid=c
          AND cm->>'membershipStatus'='active' AND cm->>'companyStatus'='active')));
  IF NOT has_post OR (is_reversal AND NOT has_reverse) THEN
    RAISE EXCEPTION 'POSTING_PERMISSION_REQUIRED' USING ERRCODE = '42501';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION accounting.assert_journal_actor(text, boolean) FROM PUBLIC;

CREATE FUNCTION accounting.lock_journal_company(t uuid, c uuid, exclusive_coa boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('accounting_calendar:' || t || ':' || c, 0));
  IF exclusive_coa THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting_coa:' || t || ':' || c, 0));
  ELSE
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('accounting_coa:' || t || ':' || c, 0));
  END IF;
END
$$;
REVOKE ALL ON FUNCTION accounting.lock_journal_company(uuid, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION accounting.find_journal_replay(t uuid, c uuid, command jsonb, fingerprint text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  result accounting.journal_entries%ROWTYPE;
BEGIN
  SELECT * INTO result FROM accounting.journal_entries
    WHERE tenant_id=t AND company_id=c AND idempotency_key=command->>'idempotencyKey';
  IF FOUND THEN
    IF result.request_hash <> fingerprint OR result.authorization_id IS DISTINCT FROM (command->>'approvalId')::uuid THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH' USING ERRCODE = '23505';
    END IF;
    IF result.posted_by_id IS DISTINCT FROM platform.current_actor_id() THEN
      RAISE EXCEPTION 'POSTING_PERMISSION_REQUIRED' USING ERRCODE = '42501';
    END IF;
    RETURN result.id;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting.journal_entries
    WHERE tenant_id=t AND company_id=c AND source_module=command->>'sourceModule'
      AND source_event_id=command->>'sourceEventId') THEN
    RAISE EXCEPTION 'DUPLICATE_FINANCIAL_EVENT' USING ERRCODE = '23505';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION accounting.find_journal_replay(uuid, uuid, jsonb, text) FROM PUBLIC;

CREATE FUNCTION accounting.journal_receipt(t uuid, c uuid, journal uuid, replayed boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('journalId', j.id, 'journalNumber', j.journal_number,
    'baseCurrency', j.base_currency, 'baseMinorUnits', j.base_minor_units, 'roundingMode', j.rounding_mode,
    'replayed', replayed,
    'lines', (SELECT jsonb_agg(jsonb_build_object('direction', l.direction, 'currency', l.transaction_currency,
      'amount', l.transaction_amount::text, 'appliedRate', l.applied_rate::text,
      'baseDebit', l.base_debit::text, 'baseCredit', l.base_credit::text) ORDER BY l.line_number)
      FROM accounting.journal_lines l WHERE l.tenant_id=t AND l.company_id=c AND l.journal_id=j.id))
  FROM accounting.journal_entries j WHERE j.tenant_id=t AND j.company_id=c AND j.id=journal
$$;
REVOKE ALL ON FUNCTION accounting.journal_receipt(uuid, uuid, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION accounting.journal_round(value numeric, minor_units integer, mode config.monetary_rounding_mode)
RETURNS numeric LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN mode = 'half_even' AND value * (10::numeric ^ minor_units)
      - trunc(value * (10::numeric ^ minor_units)) = 0.5
      AND mod(trunc(value * (10::numeric ^ minor_units)), 2) = 0
    THEN trunc(value, minor_units)
    ELSE round(value, minor_units)
  END
$$;
REVOKE ALL ON FUNCTION accounting.journal_round(numeric, integer, config.monetary_rounding_mode) FROM PUBLIC;

CREATE FUNCTION accounting.pinned_journal_rates(t uuid, c uuid, base text, day date,
  fx_policy config.fx_rate_policy_mode, lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  snapshot jsonb;
BEGIN
  -- Resolve every currency from one READ COMMITTED statement snapshot. A row
  -- selected before an overlapping rate approval can still belong to that snapshot.
  WITH pairs AS (
    SELECT DISTINCT item->>'currency' AS code FROM jsonb_array_elements(lines) AS raw(item)
  )
  SELECT jsonb_object_agg(p.code, to_jsonb(r)) INTO snapshot
  FROM pairs p
  CROSS JOIN LATERAL (
    SELECT x.id, x.rate::text AS rate, x.effective_date, x.source, x.quotation_convention
    FROM config.exchange_rates x
    WHERE x.tenant_id=t AND x.company_id=c AND x.source_currency_code=p.code
      AND x.target_currency_code=base AND x.status='approved' AND x.is_immutable
      AND x.effective_date <= day
      AND x.rate_type = (CASE fx_policy
        WHEN 'spot_daily' THEN 'spot'
        WHEN 'bnm_middle' THEN 'spot'
        WHEN 'iata_roe' THEN 'iata_roe'
        WHEN 'monthly_average' THEN 'average'
        WHEN 'contract_custom' THEN 'bank_contract'
      END)::config.fx_rate_type
      AND (fx_policy <> 'bnm_middle' OR x.source IN ('bnm', 'bnm_manual_entry'))
    ORDER BY x.effective_date DESC, x.id
    LIMIT 1 FOR SHARE
  ) r WHERE p.code <> base;
  RETURN coalesce(snapshot,'{}'::jsonb);
END
$$;
REVOKE ALL ON FUNCTION accounting.pinned_journal_rates(uuid, uuid, text, date, config.fx_rate_policy_mode, jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.resolve_journal_line(t uuid, c uuid, day date, base text,
  base_minor_units integer, rounding config.monetary_rounding_mode, rates jsonb,
  journal uuid, seq integer, posting_branch uuid, item jsonb)
RETURNS accounting.journal_lines
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  result accounting.journal_lines%ROWTYPE;
  account accounting.accounts%ROWTYPE;
  control accounting.control_account_mappings%ROWTYPE;
  mapping accounting.posting_account_mappings%ROWTYPE;
  target jsonb := item->'target';
  r jsonb;
  resolved_id uuid;
  money numeric;
  minor_units integer;
  tag record;
BEGIN
  result.id := accounting.journal_uuid_v7();
  result.tenant_id := t;
  result.company_id := c;
  result.journal_id := journal;
  result.line_number := seq;

  IF target->>'kind' = 'control' THEN
    SELECT * INTO control FROM accounting.control_account_mappings
      WHERE tenant_id=t AND company_id=c AND status='active' AND purpose::text=target->>'purpose'
        AND scope_qualifier=coalesce(target->>'scopeQualifier','default') FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'MISSING_CONTROL_MAPPING' USING ERRCODE = '23514';
    END IF;
    resolved_id := control.account_id;
    result.control_mapping_id := control.id;
    result.control_mapping_version := control.version;
  ELSIF target->>'kind' = 'posting' THEN
    SELECT * INTO mapping FROM accounting.posting_account_mappings
      WHERE tenant_id=t AND company_id=c AND status='active' AND event_code::text=target->>'eventCode'
        AND mapping_role=target->>'mappingRole' AND (effective_from IS NULL OR effective_from <= day)
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'MISSING_POSTING_MAPPING' USING ERRCODE = '23514';
    END IF;
    resolved_id := mapping.account_id;
    result.posting_mapping_id := mapping.id;
    result.posting_mapping_version := mapping.version;
  ELSIF target->>'kind' = 'account' THEN
    resolved_id := (target->>'accountId')::uuid;
  ELSE
    RAISE EXCEPTION 'INVALID_POSTING_COMMAND' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO account FROM accounting.accounts
    WHERE tenant_id=t AND company_id=c AND id=resolved_id AND status='active' AND is_posting_account
      AND (effective_from IS NULL OR effective_from <= day)
      AND (effective_to IS NULL OR effective_to >= day) FOR SHARE;
  IF NOT FOUND OR account.classification::text IS DISTINCT FROM item->>'classification'
     OR (account.currency_code IS NOT NULL AND account.currency_code IS DISTINCT FROM item->>'currency') THEN
    RAISE EXCEPTION 'ACCOUNT_INELIGIBLE' USING ERRCODE = '23514';
  END IF;

  result.subledger_type := item->'subledger'->>'type';
  result.subledger_id := item->'subledger'->>'id';
  IF account.is_control_account AND (control.id IS NULL OR result.subledger_type IS NULL OR result.subledger_id IS NULL)
    OR control.id IS NOT NULL AND NOT account.is_control_account THEN
    RAISE EXCEPTION 'CONTROL_ACCOUNT_ORIGIN_REQUIRED' USING ERRCODE = '23514';
  END IF;
  result.account_id := account.id;
  result.account_classification := account.classification;

  result.branch_id := coalesce((item->>'branchId')::uuid, posting_branch);
  result.department_id := (item->>'departmentId')::uuid;
  IF result.branch_id IS NOT NULL AND (
    (posting_branch IS NOT NULL AND result.branch_id <> posting_branch) OR NOT EXISTS (
    SELECT 1 FROM platform.branches WHERE (tenant_id, company_id, id) = (t,c,result.branch_id)
      AND status='active' FOR SHARE)
  ) THEN
    RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE = '23514';
  END IF;
  IF result.department_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.departments WHERE (tenant_id, company_id, id) = (t,c,result.department_id)
      AND status='active' AND (branch_id IS NULL OR branch_id=result.branch_id) FOR SHARE
  ) THEN
    RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE = '23514';
  END IF;

  result.cost_centre_id := (item->>'costCentreId')::uuid;
  result.profit_centre_id := (item->>'profitCentreId')::uuid;
  result.sales_channel_id := (item->>'salesChannelId')::uuid;
  result.product_line_id := (item->>'productLineId')::uuid;
  result.project_id := (item->>'projectId')::uuid;
  FOR tag IN SELECT * FROM (VALUES
    (result.cost_centre_id, 'cost_centre'), (result.profit_centre_id, 'profit_centre'),
    (result.sales_channel_id, 'sales_channel'), (result.product_line_id, 'product_line'),
    (result.project_id, 'project')
  ) AS requested(dimension_id, dimension_type) WHERE dimension_id IS NOT NULL ORDER BY dimension_id
  LOOP
    PERFORM 1 FROM config.financial_dimensions d WHERE (d.tenant_id, d.company_id, d.id) = (t,c,tag.dimension_id)
      AND d.status='active' AND d.dimension_type::text=tag.dimension_type FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  SELECT ref.minor_unit_scale INTO minor_units FROM config.company_currencies x
    JOIN config.currencies ref ON ref.code=x.currency_code AND ref.status='active'
    WHERE x.tenant_id=t AND x.company_id=c AND x.currency_code=item->>'currency'
      AND x.status='active' AND x.is_transaction_enabled FOR SHARE OF x;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOURNAL_CURRENCY_DISABLED' USING ERRCODE = '23514';
  END IF;
  IF jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
    OR item->>'amount' !~ '^(0|[1-9][0-9]{0,15})\.[0-9]{4}$'
    OR item->>'direction' NOT IN ('debit','credit') OR item->>'direction' IS NULL THEN
    RAISE EXCEPTION 'INVALID_POSTING_COMMAND' USING ERRCODE = '23514';
  END IF;
  money := (item->>'amount')::numeric;
  IF money <= 0 OR trunc(money, minor_units) <> money THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION_CURRENCY_PRECISION' USING ERRCODE = '23514';
  END IF;
  result.transaction_amount := money;
  result.transaction_currency := item->>'currency';
  result.direction := (item->>'direction')::accounting.normal_balance_direction;
  result.rate_quotation := 'direct';
  IF result.transaction_currency = base THEN
    result.applied_rate := 1;
    result.rate_source := 'base_currency';
  ELSE
    r := rates->(item->>'currency');
    IF r IS NULL THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_NOT_FOUND' USING ERRCODE = '23514';
    END IF;
    result.exchange_rate_id := (r->>'id')::uuid;
    result.applied_rate := (r->>'rate')::numeric;
    result.rate_date := (r->>'effective_date')::date;
    result.rate_source := r->>'source';
    result.rate_quotation := (r->>'quotation_convention')::config.fx_quotation_convention;
  END IF;
  money := accounting.journal_round(money * result.applied_rate, base_minor_units, rounding);
  IF money <= 0 OR money >= 10000000000000000::numeric THEN
    RAISE EXCEPTION 'INVALID_BASE_CURRENCY_AMOUNT' USING ERRCODE = '23514';
  END IF;
  result.base_debit := CASE WHEN result.direction='debit' THEN money ELSE 0 END;
  result.base_credit := CASE WHEN result.direction='credit' THEN money ELSE 0 END;
  result.description := item->>'description';
  result.source_line_id := item->>'sourceLineId';
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION accounting.resolve_journal_line(uuid, uuid, date, text, integer, config.monetary_rounding_mode, jsonb, uuid, integer, uuid, jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.journal_number_stem(p config.document_numbering_policies,
  branch_code text, fy_code text, day date)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF p.include_branch_code AND branch_code IS NULL THEN
    RAISE EXCEPTION 'NUMBERING_BRANCH_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN concat_ws(p.separator,
    p.prefix,
    CASE WHEN p.include_branch_code THEN upper(branch_code) END,
    CASE WHEN p.include_financial_year OR p.reset_frequency='yearly' THEN fy_code END,
    CASE WHEN p.reset_frequency='monthly' THEN to_char(day, 'YYYY-MM') END
  ) || p.separator;
END
$$;
REVOKE ALL ON FUNCTION accounting.journal_number_stem(config.document_numbering_policies, text, text, date) FROM PUBLIC;

CREATE FUNCTION accounting.reconcile_journal(subject text, command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  existing uuid;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  PERFORM accounting.assert_journal_actor(subject, command->>'kind' = 'reverse');
  PERFORM accounting.lock_journal_company(t,c,false);
  PERFORM accounting.assert_journal_actor(subject, command->>'kind' = 'reverse');
  existing := accounting.find_journal_replay(t,c,command,accounting.journal_request_hash(command));
  RETURN accounting.journal_receipt(t,c,existing,true);
END
$$;
REVOKE ALL ON FUNCTION accounting.reconcile_journal(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.reconcile_journal(text, jsonb) TO erp_app_runtime;

CREATE FUNCTION accounting.post_journal(subject text, correlation text, command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  day date := (command->>'accountingDate')::date;
  auth_id uuid := (command->>'approvalId')::uuid;
  fingerprint text := accounting.journal_request_hash(command);
  is_reversal boolean := command->>'kind' = 'reverse';
  original_id uuid := (command->>'reversesId')::uuid;
  branch_id_requested uuid := (command->>'branchId')::uuid;
  branch_code text;
  existing uuid;
  j uuid := accounting.journal_uuid_v7();
  company platform.companies%ROWTYPE;
  profile config.company_financial_profiles%ROWTYPE;
  policy config.accounting_policy_versions%ROWTYPE;
  year accounting.financial_years%ROWTYPE;
  period accounting.accounting_periods%ROWTYPE;
  number_policy config.document_numbering_policies%ROWTYPE;
  original accounting.journal_entries%ROWTYPE;
  l accounting.journal_lines%ROWTYPE;
  lines accounting.journal_lines[] := '{}';
  input record;
  rates jsonb;
  minor_units integer;
  rounding config.monetary_rounding_mode;
  namespace text;
  next_value bigint;
  sequence_limit bigint;
  journal_number text;
  debit_total numeric := 0;
  credit_total numeric := 0;
  posted_at timestamptz;
  event_type text;
  payload jsonb;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF (command->>'kind') IS NULL OR command->>'kind' NOT IN ('post','reverse')
     OR day IS NULL OR auth_id IS NULL OR btrim(correlation) = '' OR correlation IS NULL
     OR command->>'idempotencyKey' IS NULL THEN
    RAISE EXCEPTION 'INVALID_POSTING_COMMAND' USING ERRCODE = '23514';
  END IF;
  PERFORM accounting.assert_journal_actor(subject,is_reversal);
  PERFORM accounting.lock_journal_company(t,c,true);
  PERFORM accounting.assert_journal_actor(subject,is_reversal);

  existing := accounting.find_journal_replay(t,c,command,fingerprint);
  IF existing IS NOT NULL THEN
    RETURN accounting.journal_receipt(t,c,existing,true);
  END IF;

  PERFORM 1 FROM accounting.posting_authorizations
    WHERE tenant_id=t AND company_id=c AND id=auth_id AND request_hash=fingerprint
      AND prepared_by_id=actor AND approved_by_id<>actor AND approved_at<=clock_timestamp()
      AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO company FROM platform.companies
    WHERE tenant_id=t AND id=c AND status='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_PERMISSION_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO profile FROM config.company_financial_profiles
    WHERE tenant_id=t AND company_id=c FOR UPDATE;
  IF NOT FOUND OR profile.configuration_status <> 'approved'
    OR profile.professional_approval_status <> 'approved'
    OR nullif(btrim(profile.professional_approval_ref),'') IS NULL
    OR profile.approved_by_user_id IS NULL OR profile.approved_at IS NULL
    OR profile.accounting_framework='unconfigured' OR profile.financial_year_end_month IS NULL
    OR profile.financial_year_end_day IS NULL OR profile.reporting_currency_code IS NULL
    OR profile.fx_rate_policy='unconfigured' OR profile.principal_vs_agent_policy='unconfigured'
  THEN
    RAISE EXCEPTION 'POSTING_PROFILE_NOT_APPROVED' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO policy FROM config.accounting_policy_versions
    WHERE tenant_id=t AND company_id=c AND profile_id=profile.id
      AND status IN ('approved','superseded') AND effective_from<=day
      AND (effective_to IS NULL OR effective_to>=day)
    ORDER BY effective_from DESC, policy_version DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND OR policy.base_currency_code <> company.base_currency OR policy.accounting_framework='unconfigured'
    OR nullif(btrim(policy.professional_approval_ref),'') IS NULL
    OR policy.fx_rate_policy='unconfigured' OR policy.principal_vs_agent_policy='unconfigured'
    OR policy.approved_at IS NULL OR policy.approved_by_user_id IS NULL
  THEN
    RAISE EXCEPTION 'POSTING_POLICY_NOT_FOUND' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO year FROM accounting.financial_years
    WHERE tenant_id=t AND company_id=c AND day BETWEEN start_date AND end_date AND status='open'
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_YEAR_NOT_OPEN' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO period FROM accounting.accounting_periods
    WHERE tenant_id=t AND company_id=c AND financial_year_id=year.id AND day BETWEEN start_date AND end_date
      AND period_type='ordinary' AND status='open' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_PERIOD_NOT_OPEN' USING ERRCODE = '23514';
  END IF;

  SELECT r.minor_unit_scale INTO minor_units FROM config.currencies r
    JOIN config.company_currencies x ON x.currency_code=r.code
    WHERE r.code=company.base_currency AND r.status='active' AND x.tenant_id=t AND x.company_id=c
      AND x.is_transaction_enabled AND x.status='active' AND x.is_base_currency FOR SHARE OF x;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOURNAL_CURRENCY_DISABLED' USING ERRCODE = '23514';
  END IF;
  rounding := policy.monetary_rounding_mode;

  IF is_reversal THEN
    SELECT * INTO original FROM accounting.journal_entries
      WHERE tenant_id=t AND company_id=c AND id=original_id AND reverses_id IS NULL FOR SHARE;
    IF NOT FOUND OR original.base_currency <> company.base_currency
      OR day < original.accounting_date OR length(btrim(command->>'reason')) < 10
      OR command->>'reason' IS NULL OR branch_id_requested IS DISTINCT FROM original.branch_id THEN
      RAISE EXCEPTION 'INELIGIBLE_JOURNAL_REVERSAL' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.journal_entries
      WHERE tenant_id=t AND company_id=c AND reverses_id=original_id) THEN
      RAISE EXCEPTION 'JOURNAL_ALREADY_REVERSED' USING ERRCODE = '23505';
    END IF;
    minor_units := original.base_minor_units;
    rounding := original.rounding_mode;
    FOR l IN SELECT * FROM accounting.journal_lines
      WHERE tenant_id=t AND company_id=c AND journal_id=original_id ORDER BY line_number
    LOOP
      PERFORM 1 FROM accounting.accounts
        WHERE tenant_id=t AND company_id=c AND id=l.account_id AND has_posted_activity AND status='active'
          AND is_posting_account AND (effective_from IS NULL OR day>=effective_from)
          AND (effective_to IS NULL OR day<=effective_to) FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'REVERSAL_ACCOUNT_REMEDIATION_REQUIRED' USING ERRCODE = '23514';
      END IF;
      l.journal_id := j;
      l.original_line_id := l.id;
      l.id := accounting.journal_uuid_v7();
      l.direction := CASE WHEN l.direction='debit' THEN 'credit' ELSE 'debit' END;
      SELECT l.base_credit, l.base_debit INTO l.base_debit, l.base_credit;
      lines := array_append(lines,l);
    END LOOP;
  ELSE
    IF original_id IS NOT NULL OR jsonb_typeof(command->'lines') IS DISTINCT FROM 'array'
      OR jsonb_array_length(command->'lines') NOT BETWEEN 2 AND 250 THEN
      RAISE EXCEPTION 'INVALID_POSTING_COMMAND' USING ERRCODE = '23514';
    END IF;
    rates := accounting.pinned_journal_rates(t,c,company.base_currency,day,policy.fx_rate_policy,command->'lines');
    FOR input IN SELECT * FROM jsonb_array_elements(command->'lines') WITH ORDINALITY AS items(item, seq)
    LOOP
      l := accounting.resolve_journal_line(t,c,day,company.base_currency,minor_units,rounding,
        rates,j,input.seq::integer,branch_id_requested,input.item);
      lines := array_append(lines,l);
    END LOOP;
  END IF;

  FOREACH l IN ARRAY lines LOOP
    debit_total := debit_total + l.base_debit;
    credit_total := credit_total + l.base_credit;
  END LOOP;
  IF cardinality(lines)<2 OR debit_total<=0 OR debit_total<>credit_total THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED' USING ERRCODE = '23514';
  END IF;

  IF branch_id_requested IS NOT NULL THEN
    SELECT code INTO branch_code FROM platform.branches
      WHERE tenant_id=t AND company_id=c AND id=branch_id_requested AND status='active' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT * INTO number_policy FROM config.document_numbering_policies
    WHERE tenant_id=t AND company_id=c AND document_type='journal_entry' AND status='active'
      AND effective_from<=day AND (branch_id=branch_id_requested OR branch_id IS NULL)
    ORDER BY (branch_id IS NOT NULL) DESC, effective_from DESC, version DESC, id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOURNAL_NUMBER_POLICY_NOT_FOUND' USING ERRCODE = '23514';
  END IF;

  namespace := accounting.journal_number_stem(number_policy,branch_code,year.code,day);
  sequence_limit := (10::numeric ^ number_policy.sequence_length)::bigint - 1;
  INSERT INTO accounting.document_number_counters AS counter (tenant_id, company_id, namespace, last_value)
    VALUES (t,c,namespace,number_policy.starting_value)
    ON CONFLICT ON CONSTRAINT document_number_counters_pkey
    DO UPDATE SET last_value=greatest(counter.last_value+1, excluded.last_value)
    RETURNING last_value INTO next_value;
  IF next_value > sequence_limit THEN
    RAISE EXCEPTION 'JOURNAL_SEQUENCE_EXHAUSTED' USING ERRCODE = '23514';
  END IF;
  -- Width changes can make different numeric histories render the same number.
  -- Preserve existing numbers and fail closed on any legacy/cross-stem collision.
  journal_number := namespace || lpad(next_value::text,number_policy.sequence_length,'0');

  posted_at := clock_timestamp();
  INSERT INTO accounting.journal_entries (
    id,tenant_id,company_id,journal_number,number_policy_version,number_policy_id,financial_year_id,period_id,
    policy_version_id,authorization_id,posted_by_id,branch_id,reverses_id,business_date,accounting_date,posted_at,
    source_module,source_document_type,source_document_id,source_event_id,source_event_version,idempotency_key,
    request_hash,description,base_currency,base_minor_units,rounding_mode,correlation_id,causation_id,reversal_reason
  ) VALUES (
    j,t,c,journal_number,number_policy.version,number_policy.id,year.id,period.id,policy.id,auth_id,actor,
    branch_id_requested,original_id,(command->>'businessDate')::date,day,posted_at,
    command->>'sourceModule',command->>'sourceDocumentType',command->>'sourceDocumentId',command->>'sourceEventId',
    (command->>'sourceEventVersion')::integer,command->>'idempotencyKey',fingerprint,command->>'description',
    company.base_currency,minor_units,rounding,correlation,command->>'causationId',command->>'reason'
  );
  INSERT INTO accounting.journal_lines SELECT * FROM unnest(lines);
  UPDATE config.company_financial_profiles SET first_posting_locked_at=posted_at
    WHERE tenant_id=t AND company_id=c AND id=profile.id AND first_posting_locked_at IS NULL;
  UPDATE accounting.accounts a SET has_posted_activity=true
    WHERE a.tenant_id=t AND a.company_id=c AND NOT a.has_posted_activity
      AND a.id IN (SELECT x.account_id FROM unnest(lines) x);

  event_type := CASE WHEN is_reversal THEN 'accounting.journal.reversed.v1' ELSE 'accounting.journal.posted.v1' END;
  INSERT INTO audit.financial_posting_events (
    id,tenant_id,company_id,journal_id,event_type,occurred_at,correlation_id,causation_id,actor_id,request_hash,authorization_id,reason
  ) VALUES (accounting.journal_uuid_v7(),t,c,j,event_type,posted_at,correlation,command->>'causationId',actor,fingerprint,auth_id,command->>'reason');
  payload := jsonb_strip_nulls(jsonb_build_object('journalId',j,'reversesId',original_id));
  INSERT INTO integration.outbox_events (
    id,tenant_id,company_id,journal_id,event_type,occurred_at,correlation_id,causation_id,schema_version,payload,payload_hash
  ) VALUES (accounting.journal_uuid_v7(),t,c,j,event_type,posted_at,correlation,command->>'causationId',1,
    payload,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));

  RETURN accounting.journal_receipt(t,c,j,false);
END
$$;
REVOKE ALL ON FUNCTION accounting.post_journal(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.post_journal(text, text, jsonb) TO erp_app_runtime;

UPDATE platform.permissions SET description = CASE code
  WHEN 'accounting.journal.create' THEN 'Prepare financial journal commands under an approved workflow'
  WHEN 'accounting.journal.approve' THEN 'Independently approve financial journal commands prepared by another actor'
  WHEN 'accounting.journal.post' THEN 'Post independently approved journal commands through the accounting engine'
  WHEN 'accounting.journal.reverse' THEN 'Execute independently approved full reversals of posted journals'
END WHERE code IN ('accounting.journal.create','accounting.journal.approve','accounting.journal.post','accounting.journal.reverse');

COMMIT;
