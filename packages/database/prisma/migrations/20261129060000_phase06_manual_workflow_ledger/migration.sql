BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE accounting.posting_authorizations ADD COLUMN executor_id uuid,
  ADD CONSTRAINT fk_posting_authorization_executor FOREIGN KEY (executor_id)
    REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE accounting.journal_workflows (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL,
  revision integer NOT NULL,
  original_journal_id uuid,
  authorization_id uuid,
  posted_journal_id uuid,
  CONSTRAINT uq_journal_workflows_scope UNIQUE (tenant_id, company_id, id),
  CONSTRAINT fk_journal_workflow_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_original FOREIGN KEY (tenant_id, company_id, original_journal_id)
    REFERENCES accounting.journal_entries(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_authorization FOREIGN KEY (tenant_id, company_id, authorization_id)
    REFERENCES accounting.posting_authorizations(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_posted FOREIGN KEY (tenant_id, company_id, posted_journal_id)
    REFERENCES accounting.journal_entries(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT ck_journal_workflow_state CHECK (
    version >= revision AND revision >= 1 AND
    ((kind='post' AND original_journal_id IS NULL) OR (kind='reverse' AND original_journal_id IS NOT NULL)) AND
    status IN ('draft','submitted','approved','rejected','cancelled','posting','posted') AND
    ((status IN ('approved','posting','posted')) = (authorization_id IS NOT NULL)) AND
    ((status='posted') = (posted_journal_id IS NOT NULL))
  )
);

CREATE TABLE accounting.journal_workflow_revisions (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  revision integer NOT NULL,
  prepared_by_id uuid NOT NULL,
  prepared_subject text NOT NULL,
  draft jsonb NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, company_id, workflow_id, revision),
  CONSTRAINT fk_journal_revision_workflow FOREIGN KEY (tenant_id, company_id, workflow_id)
    REFERENCES accounting.journal_workflows(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_revision_preparer FOREIGN KEY (prepared_by_id)
    REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE accounting.journal_workflow_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  revision integer NOT NULL,
  workflow_version integer NOT NULL,
  digest varchar(64) NOT NULL,
  request_hash varchar(64) NOT NULL,
  effect_hash varchar(64),
  effect jsonb,
  issues jsonb NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fk_journal_review_revision FOREIGN KEY (tenant_id, company_id, workflow_id, revision)
    REFERENCES accounting.journal_workflow_revisions(tenant_id, company_id, workflow_id, revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT ck_journal_review_effect CHECK ((effect_hash IS NULL) = (effect IS NULL))
);
CREATE INDEX idx_journal_reviews_revision ON accounting.journal_workflow_reviews (tenant_id, company_id, workflow_id, revision);

CREATE TABLE audit.journal_workflow_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  revision integer NOT NULL,
  version integer NOT NULL,
  actor_id uuid NOT NULL,
  actor_subject text NOT NULL,
  action text NOT NULL,
  correlation_id varchar(128) NOT NULL,
  reason varchar(500),
  operation_id uuid,
  request_digest varchar(64),
  authorization_id uuid,
  review_id uuid,
  occurred_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT uq_journal_workflow_operation UNIQUE (tenant_id, company_id, actor_id, operation_id),
  CONSTRAINT fk_journal_workflow_event_revision FOREIGN KEY (tenant_id, company_id, workflow_id, revision)
    REFERENCES accounting.journal_workflow_revisions(tenant_id, company_id, workflow_id, revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_event_actor FOREIGN KEY (actor_id)
    REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_event_authorization FOREIGN KEY (tenant_id, company_id, authorization_id)
    REFERENCES accounting.posting_authorizations(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_journal_workflow_event_review FOREIGN KEY (review_id)
    REFERENCES accounting.journal_workflow_reviews(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX idx_journal_workflow_event_history ON audit.journal_workflow_events (tenant_id, company_id, workflow_id, version, id);
CREATE INDEX idx_journal_workflow_event_approval ON audit.journal_workflow_events (tenant_id, company_id, authorization_id);

CREATE TABLE accounting.company_ledger_versions (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  version bigint NOT NULL,
  PRIMARY KEY (tenant_id, company_id),
  CONSTRAINT fk_company_ledger_version_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

DO $$
DECLARE
  rel regclass;
  api_role text;
BEGIN
  FOREACH rel IN ARRAY ARRAY[
    'accounting.journal_workflows'::regclass, 'accounting.journal_workflow_revisions'::regclass,
    'accounting.journal_workflow_reviews'::regclass, 'audit.journal_workflow_events'::regclass,
    'accounting.company_ledger_versions'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', rel);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', rel);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, erp_app_runtime', rel);
    FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', rel, api_role);
      END IF;
    END LOOP;
    EXECUTE format('CREATE POLICY workflow_owner ON %s FOR ALL TO erp_migrator
      USING (accounting.journal_company_scope(tenant_id,company_id))
      WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))', rel);
    EXECUTE format('CREATE POLICY workflow_read ON %s FOR SELECT TO erp_app_runtime
      USING (accounting.journal_company_scope(tenant_id,company_id))', rel);
  END LOOP;
  FOREACH rel IN ARRAY ARRAY[
    'accounting.journal_workflow_revisions'::regclass,
    'accounting.journal_workflow_reviews'::regclass, 'audit.journal_workflow_events'::regclass
  ] LOOP
    EXECUTE format('CREATE TRIGGER no_workflow_edits BEFORE UPDATE OR DELETE ON %s
      FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history()', rel);
    EXECUTE format('CREATE TRIGGER no_workflow_truncate BEFORE TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history()', rel);
  END LOOP;
END
$$;

GRANT SELECT ON accounting.journal_workflows, accounting.journal_workflow_reviews, accounting.company_ledger_versions TO erp_app_runtime;
GRANT SELECT (tenant_id, company_id, workflow_id, revision, prepared_by_id, draft, created_at)
  ON accounting.journal_workflow_revisions TO erp_app_runtime;
GRANT SELECT (id, tenant_id, company_id, workflow_id, revision, version, actor_id, action, correlation_id, reason, review_id, occurred_at)
  ON audit.journal_workflow_events TO erp_app_runtime;

CREATE FUNCTION accounting.guard_journal_workflow_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.tenant_id,OLD.company_id,OLD.id,OLD.kind,OLD.original_journal_id)
      IS DISTINCT FROM (NEW.tenant_id,NEW.company_id,NEW.id,NEW.kind,NEW.original_journal_id)
    OR NEW.version<>OLD.version+1
    OR NEW.revision<>(CASE WHEN NEW.status='draft' AND NEW.revision<>OLD.revision THEN OLD.revision+1 ELSE OLD.revision END)
    OR NOT (CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('draft','submitted','cancelled')
      WHEN 'submitted' THEN NEW.status IN ('approved','rejected','draft','cancelled')
      WHEN 'rejected' THEN NEW.status IN ('draft','cancelled')
      WHEN 'approved' THEN NEW.status IN ('posting','draft','cancelled')
      WHEN 'posting' THEN NEW.status IN ('approved','posted')
      ELSE false END)
    OR (NEW.status IN ('posting','posted') AND NEW.authorization_id IS DISTINCT FROM OLD.authorization_id)
    OR (OLD.status='posting' AND NEW.status='approved' AND NEW.authorization_id IS DISTINCT FROM OLD.authorization_id)
    OR (OLD.status='draft' AND NEW.status='draft' AND NEW.revision<>OLD.revision+1)
    THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounting.guard_journal_workflow_transition() FROM PUBLIC;
CREATE TRIGGER journal_workflow_transition BEFORE INSERT OR UPDATE ON accounting.journal_workflows
  FOR EACH ROW EXECUTE FUNCTION accounting.guard_journal_workflow_transition();
CREATE TRIGGER no_workflow_delete BEFORE DELETE ON accounting.journal_workflows
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER no_workflow_truncate BEFORE TRUNCATE ON accounting.journal_workflows
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION accounting.advance_company_ledger_version()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO accounting.company_ledger_versions AS v (tenant_id,company_id,version)
    VALUES (NEW.tenant_id,NEW.company_id,1)
    ON CONFLICT (tenant_id,company_id) DO UPDATE SET version=v.version+1;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounting.advance_company_ledger_version() FROM PUBLIC;
CREATE TRIGGER journal_advances_ledger_version AFTER INSERT ON accounting.journal_entries
  FOR EACH ROW EXECUTE FUNCTION accounting.advance_company_ledger_version();

CREATE FUNCTION accounting.workflow_actor_has(t uuid, c uuid, actor uuid, subject text, permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH resolved AS (SELECT platform.resolve_user_memberships('supabase',subject) AS claims)
  SELECT coalesce((claims->'user'->>'id')::uuid=actor AND claims->'user'->>'status'='active'
    AND claims->'user'->>'identityStatus'='active'
    AND EXISTS (SELECT 1 FROM platform.companies WHERE tenant_id=t AND id=c AND status='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'tenantMemberships') memberships(m)
      WHERE (m->>'tenantId')::uuid=t AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'roleAssignments') assignments(a)
      WHERE (a->>'tenantId')::uuid=t AND a->>'status'='active' AND a->'permissions' ? permission
        AND (a->>'scopeLevel'='tenant' OR (a->>'scopeLevel'='company' AND (a->>'companyId')::uuid=c
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') memberships(m)
            WHERE (m->>'tenantId')::uuid=t AND (m->>'companyId')::uuid=c
              AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')))),false)
  FROM resolved
$$;
REVOKE ALL ON FUNCTION accounting.workflow_actor_has(uuid,uuid,uuid,text,text) FROM PUBLIC;

CREATE FUNCTION accounting.journal_effect_projection(
  branch uuid, reversal uuid, day date, year_id uuid, period_id uuid, policy_id uuid,
  currency text, minor_units integer, rounding config.monetary_rounding_mode, lines accounting.journal_lines[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'branchId', branch, 'reversesId', reversal, 'accountingDate', to_char(day,'YYYY-MM-DD'),
    'financialYearId', year_id, 'periodId', period_id, 'policyVersionId', policy_id,
    'baseCurrency', currency, 'baseMinorUnits', minor_units, 'roundingMode', rounding,
    'lines', (SELECT jsonb_agg((to_jsonb(l) - ARRAY['id','tenant_id','company_id','journal_id','rate_date'])
        || jsonb_build_object('rate_date',to_char(l.rate_date,'YYYY-MM-DD')) ORDER BY l.line_number)
      FROM unnest(lines) l))
$$;
REVOKE ALL ON FUNCTION accounting.journal_effect_projection(uuid,uuid,date,uuid,uuid,uuid,text,integer,config.monetary_rounding_mode,accounting.journal_lines[]) FROM PUBLIC;

CREATE FUNCTION accounting.journal_effect_digest(effect jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT encode(sha256(convert_to(effect::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION accounting.journal_effect_digest(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION accounting.journal_effect_hash(t uuid, c uuid, journal uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT accounting.journal_effect_digest(accounting.journal_effect_projection(
    j.branch_id,j.reverses_id,j.accounting_date,j.financial_year_id,j.period_id,j.policy_version_id,
    j.base_currency,j.base_minor_units,j.rounding_mode,ARRAY(
      SELECT l FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,journal)
      ORDER BY l.line_number)))
  FROM accounting.journal_entries j WHERE (j.tenant_id,j.company_id,j.id)=(t,c,journal)
$$;


-- Keep all commit-time evidence checks, including the legacy preparer binding
-- for receipts issued before a separate executor could be nominated.
CREATE OR REPLACE FUNCTION accounting.check_committed_journal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  n integer;
  max_sequence integer;
  debits numeric;
  credits numeric;
  expected_event text := CASE WHEN NEW.reverses_id IS NULL THEN 'accounting.journal.posted.v1'
    ELSE 'accounting.journal.reversed.v1' END;
  expected_payload jsonb := jsonb_strip_nulls(jsonb_build_object(
    'journalId', NEW.id, 'reversesId', NEW.reverses_id));
  approved_effect text;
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
  IF NOT EXISTS (
    SELECT 1 FROM audit.financial_posting_events e
    WHERE (e.tenant_id,e.company_id,e.journal_id) = (NEW.tenant_id,NEW.company_id,NEW.id)
      AND (e.event_type,e.occurred_at,e.correlation_id,e.causation_id,e.actor_id,e.request_hash,e.authorization_id,e.reason)
          IS NOT DISTINCT FROM (expected_event,NEW.posted_at,NEW.correlation_id,NEW.causation_id,NEW.posted_by_id,
                                NEW.request_hash,NEW.authorization_id,NEW.reversal_reason)
  ) OR NOT EXISTS (
    SELECT 1 FROM integration.outbox_events e
    WHERE (e.tenant_id,e.company_id,e.journal_id) = (NEW.tenant_id,NEW.company_id,NEW.id)
      AND (e.event_type,e.schema_version,e.occurred_at,e.correlation_id,e.causation_id,e.payload,e.payload_hash)
          IS NOT DISTINCT FROM (expected_event,1,NEW.posted_at,NEW.correlation_id,NEW.causation_id,expected_payload,
                                encode(sha256(convert_to(expected_payload::text,'UTF8')),'hex'))
  ) THEN
    RAISE EXCEPTION 'JOURNAL_EVIDENCE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  SELECT a.effect_hash INTO approved_effect
  FROM accounting.posting_authorizations a
  WHERE (a.tenant_id,a.company_id,a.id) = (NEW.tenant_id,NEW.company_id,NEW.authorization_id)
    AND a.request_hash=NEW.request_hash AND coalesce(a.executor_id,a.prepared_by_id)=NEW.posted_by_id
    AND a.approved_at<=NEW.posted_at AND (a.expires_at IS NULL OR a.expires_at>NEW.posted_at);
  IF approved_effect IS NULL
    OR approved_effect IS DISTINCT FROM accounting.journal_effect_hash(NEW.tenant_id, NEW.company_id, NEW.id) THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_EFFECT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION accounting.resolve_journal_effect(command jsonb, j uuid)
RETURNS TABLE (
  resolved_profile_id uuid, resolved_year_id uuid, resolved_period_id uuid, resolved_policy_id uuid, resolved_base_currency text,
  resolved_base_minor_units integer, resolved_rounding_mode config.monetary_rounding_mode,
  resolved_number_policy_id uuid, resolved_number_policy_version integer, resolved_number_start bigint, resolved_number_width integer,
  resolved_number_namespace text, result_lines accounting.journal_lines[], resolved_effect jsonb
)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  day date := (command->>'accountingDate')::date;
  is_reversal boolean := command->>'kind' = 'reverse';
  original_id uuid := (command->>'reversesId')::uuid;
  branch_id_requested uuid := (command->>'branchId')::uuid;
  branch_code text;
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
  debit_total numeric := 0;
  credit_total numeric := 0;
BEGIN
  SELECT * INTO company FROM platform.companies
    WHERE tenant_id=t AND id=c AND status='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_PERMISSION_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF command->>'sourceModule'='manual_journal' AND day<(clock_timestamp() AT TIME ZONE company.timezone)::date
    AND coalesce(length(btrim(coalesce(command->>'backdateReason',command->>'reason'))),0) NOT BETWEEN 10 AND 500
    THEN RAISE EXCEPTION 'JOURNAL_BACKDATE_REASON_REQUIRED' USING ERRCODE='23514'; END IF;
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
  IF command->>'sourceModule'='manual_journal' AND EXISTS (
    SELECT 1 FROM unnest(lines) x
    JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,x.account_id)
    WHERE a.is_control_account OR x.control_mapping_id IS NOT NULL OR x.subledger_type IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'CONTROL_ACCOUNT_ORIGIN_REQUIRED' USING ERRCODE='23514';
  END IF;

  RETURN QUERY SELECT profile.id,year.id,period.id,policy.id,company.base_currency::text,minor_units,rounding,
    number_policy.id,number_policy.version,number_policy.starting_value::bigint,number_policy.sequence_length::integer,
    accounting.journal_number_stem(number_policy,branch_code,year.code,day),lines,
    accounting.journal_effect_projection(branch_id_requested,original_id,day,year.id,period.id,policy.id,
      company.base_currency,minor_units,rounding,lines);
END
$$;
REVOKE ALL ON FUNCTION accounting.resolve_journal_effect(jsonb,uuid) FROM PUBLIC;


CREATE FUNCTION accounting.validate_manual_draft(draft jsonb, reversal boolean)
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
  ELSIF draft - ARRAY['accountingDate','businessDate','description','branchId','lines','backdateReason'] <> '{}'::jsonb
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
        'profitCentreId','salesChannelId','productLineId','projectId','sourceLineId','description'] <> '{}'::jsonb
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
      OR (item->>'amount') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' OR (item->>'amount')::numeric<=0
      OR NOT coalesce(item->>'currency' ~ '^[A-Z]{3}$',false)
      OR NOT coalesce(item->>'direction' IN ('debit','credit'),false)
      OR NOT coalesce(item->>'classification' IN ('asset','liability','equity','income','expense'),false)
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
REVOKE ALL ON FUNCTION accounting.validate_manual_draft(jsonb,boolean) FROM PUBLIC;

CREATE FUNCTION accounting.manual_journal_command(w accounting.journal_workflows, draft jsonb)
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
    body := (draft - 'lines') || jsonb_build_object('lines',(
      SELECT coalesce(jsonb_agg((item - ARRAY['accountId','amount']) ||
        jsonb_build_object('target',jsonb_build_object('kind','account','accountId',(item->>'accountId')::uuid),
          'amount',((item->>'amount')::numeric(20,4))::text) ORDER BY seq),'[]'::jsonb)
      FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS l(item,seq)
    ));
  END IF;
  RETURN jsonb_strip_nulls(body || jsonb_build_object('accountingDate',draft->>'accountingDate',
    'kind',w.kind,'sourceModule','manual_journal','sourceDocumentType','journal_workflow','sourceDocumentId',w.id,
    'sourceEventId',w.id,'sourceEventVersion',1,'idempotencyKey','manual:'||w.id,
    'approvalId',coalesce(w.authorization_id,w.id)));
END
$$;
REVOKE ALL ON FUNCTION accounting.manual_journal_command(accounting.journal_workflows,jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.review_journal_effect(command jsonb)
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
REVOKE ALL ON FUNCTION accounting.review_journal_effect(jsonb) FROM PUBLIC;

CREATE FUNCTION accounting.workflow_receipt_check(command jsonb, receipt accounting.posting_authorizations, aal text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  w accounting.journal_workflows%ROWTYPE;
  issuer audit.journal_workflow_events%ROWTYPE;
  maker accounting.journal_workflow_revisions%ROWTYPE;
BEGIN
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
REVOKE ALL ON FUNCTION accounting.workflow_receipt_check(jsonb,accounting.posting_authorizations,text) FROM PUBLIC;

CREATE FUNCTION accounting.complete_manual_journal(command jsonb, j uuid, subject text, correlation text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  w accounting.journal_workflows%ROWTYPE;
BEGIN
  UPDATE accounting.journal_workflows SET status='posted',posted_journal_id=j,version=version+1
    WHERE (tenant_id,company_id,id)=(platform.current_tenant_id(),platform.current_company_id(),(command->>'sourceEventId')::uuid)
      AND status='posting' AND authorization_id=(command->>'approvalId')::uuid RETURNING * INTO w;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
  INSERT INTO audit.journal_workflow_events (id,tenant_id,company_id,workflow_id,revision,version,actor_id,actor_subject,action,correlation_id,authorization_id,reason)
    VALUES (accounting.journal_uuid_v7(),w.tenant_id,w.company_id,w.id,w.revision,w.version,platform.current_actor_id(),subject,'post',correlation,w.authorization_id,
      coalesce(command->>'backdateReason',command->>'reason'));
END
$$;
REVOKE ALL ON FUNCTION accounting.complete_manual_journal(jsonb,uuid,text,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION accounting.post_journal(subject text, correlation text, command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  day date := (command->>'accountingDate')::date;
  auth_id uuid := (command->>'approvalId')::uuid;
  fingerprint text := accounting.journal_request_hash(command);
  is_reversal boolean := command->>'kind'='reverse';
  original_id uuid := (command->>'reversesId')::uuid;
  branch_id_requested uuid := (command->>'branchId')::uuid;
  existing uuid;
  j uuid := accounting.journal_uuid_v7();
  approval accounting.posting_authorizations%ROWTYPE;
  resolved record;
  namespace text;
  next_value bigint;
  sequence_limit bigint;
  journal_number text;
  posted_at timestamptz;
  event_type text;
  payload jsonb;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF command->>'kind' IS NULL OR command->>'kind' NOT IN ('post','reverse')
     OR day IS NULL OR auth_id IS NULL OR btrim(correlation) = '' OR correlation IS NULL
     OR command->>'idempotencyKey' IS NULL THEN
    RAISE EXCEPTION 'INVALID_POSTING_COMMAND' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.assert_journal_actor(subject,is_reversal);
  PERFORM accounting.lock_journal_company(t,c,true);
  PERFORM accounting.assert_journal_actor(subject,is_reversal);
  IF command->>'sourceModule'='manual_journal' AND current_setting('app.verified_aal',true) IS DISTINCT FROM 'aal2'
    THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;

  existing := accounting.find_journal_replay(t,c,command,fingerprint);
  IF existing IS NOT NULL THEN
    RETURN accounting.journal_receipt(t,c,existing,true);
  END IF;

  SELECT * INTO approval FROM accounting.posting_authorizations
    WHERE tenant_id=t AND company_id=c AND id=auth_id AND request_hash=fingerprint
      AND coalesce(executor_id,prepared_by_id)=actor AND approved_by_id<>prepared_by_id AND approved_at<=clock_timestamp()
      AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501';
  END IF;

  PERFORM accounting.workflow_receipt_check(command,approval,current_setting('app.verified_aal',true));
  IF command->>'sourceModule'='manual_journal' AND EXISTS (
    SELECT 1 FROM platform.companies WHERE (tenant_id,id)=(t,c) AND day<(clock_timestamp() AT TIME ZONE timezone)::date
  ) AND NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.backdate')
    THEN RAISE EXCEPTION 'JOURNAL_BACKDATE_PERMISSION_REQUIRED' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT resolved FROM accounting.resolve_journal_effect(command,j);
  IF command->>'sourceModule'='manual_journal'
    AND approval.effect_hash IS DISTINCT FROM accounting.journal_effect_digest(resolved.resolved_effect) THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_EFFECT_MISMATCH' USING ERRCODE='23514';
  END IF;

  namespace := resolved.resolved_number_namespace;
  sequence_limit := (10::numeric ^ resolved.resolved_number_width)::bigint - 1;
  INSERT INTO accounting.document_number_counters AS counter (tenant_id, company_id, namespace, last_value)
    VALUES (t,c,namespace,resolved.resolved_number_start)
    ON CONFLICT ON CONSTRAINT document_number_counters_pkey
    DO UPDATE SET last_value=greatest(counter.last_value+1, excluded.last_value)
    RETURNING last_value INTO next_value;
  IF next_value > sequence_limit THEN
    RAISE EXCEPTION 'JOURNAL_SEQUENCE_EXHAUSTED' USING ERRCODE = '23514';
  END IF;
  -- Width changes can make different numeric histories render the same number.
  -- Preserve existing numbers and fail closed on any legacy/cross-stem collision.
  journal_number := namespace || lpad(next_value::text,resolved.resolved_number_width,'0');

  posted_at := clock_timestamp();
  INSERT INTO accounting.journal_entries (
    id,tenant_id,company_id,journal_number,number_policy_version,number_policy_id,financial_year_id,period_id,
    policy_version_id,authorization_id,posted_by_id,branch_id,reverses_id,business_date,accounting_date,posted_at,
    source_module,source_document_type,source_document_id,source_event_id,source_event_version,idempotency_key,
    request_hash,description,base_currency,base_minor_units,rounding_mode,correlation_id,causation_id,reversal_reason
  ) VALUES (
    j,t,c,journal_number,resolved.resolved_number_policy_version,resolved.resolved_number_policy_id,resolved.resolved_year_id,resolved.resolved_period_id,resolved.resolved_policy_id,auth_id,actor,
    branch_id_requested,original_id,(command->>'businessDate')::date,day,posted_at,
    command->>'sourceModule',command->>'sourceDocumentType',command->>'sourceDocumentId',command->>'sourceEventId',
    (command->>'sourceEventVersion')::integer,command->>'idempotencyKey',fingerprint,command->>'description',
    resolved.resolved_base_currency,resolved.resolved_base_minor_units,resolved.resolved_rounding_mode,correlation,command->>'causationId',command->>'reason'
  );
  INSERT INTO accounting.journal_lines SELECT * FROM unnest(resolved.result_lines);
  UPDATE config.company_financial_profiles SET first_posting_locked_at=posted_at
    WHERE tenant_id=t AND company_id=c AND id=resolved.resolved_profile_id AND first_posting_locked_at IS NULL;
  UPDATE accounting.accounts a SET has_posted_activity=true
    WHERE a.tenant_id=t AND a.company_id=c AND NOT a.has_posted_activity
      AND a.id IN (SELECT x.account_id FROM unnest(resolved.result_lines) x);

  event_type := CASE WHEN is_reversal THEN 'accounting.journal.reversed.v1' ELSE 'accounting.journal.posted.v1' END;
  INSERT INTO audit.financial_posting_events (
    id,tenant_id,company_id,journal_id,event_type,occurred_at,correlation_id,causation_id,actor_id,request_hash,authorization_id,reason
  ) VALUES (accounting.journal_uuid_v7(),t,c,j,event_type,posted_at,correlation,command->>'causationId',actor,fingerprint,auth_id,command->>'reason');
  payload := jsonb_strip_nulls(jsonb_build_object('journalId',j,'reversesId',original_id));
  INSERT INTO integration.outbox_events (
    id,tenant_id,company_id,journal_id,event_type,occurred_at,correlation_id,causation_id,schema_version,payload,payload_hash
  ) VALUES (accounting.journal_uuid_v7(),t,c,j,event_type,posted_at,correlation,command->>'causationId',1,
    payload,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  IF command->>'sourceModule'='manual_journal' THEN
    PERFORM accounting.complete_manual_journal(command,j,subject,correlation);
  END IF;
  RETURN accounting.journal_receipt(t,c,j,false);
END
$$;


CREATE OR REPLACE FUNCTION accounting.reconcile_journal(subject text, command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  existing uuid;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  PERFORM accounting.assert_journal_actor(subject,command->>'kind'='reverse');
  PERFORM accounting.lock_journal_company(t,c,false);
  PERFORM accounting.assert_journal_actor(subject,command->>'kind'='reverse');
  IF command->>'sourceModule'='manual_journal' AND current_setting('app.verified_aal',true) IS DISTINCT FROM 'aal2'
    THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  existing := accounting.find_journal_replay(t,c,command,accounting.journal_request_hash(command));
  RETURN accounting.journal_receipt(t,c,existing,true);
END
$$;

CREATE FUNCTION accounting.workflow_summary(w accounting.journal_workflows)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('id',w.id,'kind',w.kind,'status',w.status,'version',w.version,'revision',w.revision,
    'originalJournalId',w.original_journal_id,'postedJournalId',w.posted_journal_id)
$$;
REVOKE ALL ON FUNCTION accounting.workflow_summary(accounting.journal_workflows) FROM PUBLIC;

CREATE FUNCTION accounting.manage_journal_workflow(subject text, aal text, correlation text, action_name text, workflow uuid, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET lock_timeout = '4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  op uuid := (request->>'operationId')::uuid;
  input_digest text := accounting.journal_effect_digest(jsonb_build_array(action_name,workflow,request));
  permission text;
  can_prepare boolean;
  can_approve boolean;
  w accounting.journal_workflows%ROWTYPE;
  rev accounting.journal_workflow_revisions%ROWTYPE;
  review accounting.journal_workflow_reviews%ROWTYPE;
  prior audit.journal_workflow_events%ROWTYPE;
  auth accounting.posting_authorizations%ROWTYPE;
  executor_id uuid;
  executor_subject text;
  existing uuid;
  expected_action text := action_name;
  new_status text;
  why text := nullif(btrim(request->>'reason'),'');
  command jsonb;
  resolved record;
  approval_time timestamptz;
  result_receipt jsonb;
  issue_list jsonb;
  needs_write boolean := false;
BEGIN
  IF NOT accounting.journal_company_scope(t,c)
    OR current_setting('transaction_isolation') <> 'read committed' OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  IF op IS NULL OR length(btrim(correlation)) NOT BETWEEN 1 AND 128 OR correlation IS NULL
    OR action_name IS NULL OR action_name NOT IN (
      'create','create_reverse','revise','review','submit','approve','reject','withdraw','cancel','start_post','reconcile'
    ) THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  -- Match the engine's acquisition order before any workflow or receipt row lock.
  PERFORM accounting.lock_journal_company(t,c,true);
  permission := CASE
    WHEN action_name IN ('approve','reject') THEN 'accounting.journal.approve'
    WHEN action_name IN ('start_post','reconcile') THEN 'accounting.journal.post'
    ELSE 'accounting.journal.create'
  END;
  can_prepare := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create');
  can_approve := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.approve');
  IF (action_name IN ('review','withdraw','cancel') AND NOT (can_prepare OR can_approve))
    OR (action_name NOT IN ('review','withdraw','cancel') AND NOT accounting.workflow_actor_has(t,c,actor,subject,permission))
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF action_name IN ('approve','reject','start_post','reconcile') AND aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;

  SELECT * INTO prior FROM audit.journal_workflow_events
    WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
  IF FOUND THEN
    IF prior.request_digest<>input_digest THEN
      RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505';
    END IF;
    workflow := prior.workflow_id;
  END IF;

  IF action_name IN ('create','create_reverse') AND prior.id IS NULL THEN
    IF action_name='create_reverse' AND (NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.reverse')
      OR NOT EXISTS (SELECT 1 FROM accounting.journal_entries WHERE
        (tenant_id,company_id,id)=(t,c,(request->>'originalJournalId')::uuid) AND reverses_id IS NULL))
      THEN RAISE EXCEPTION 'INELIGIBLE_JOURNAL_REVERSAL' USING ERRCODE='23514'; END IF;
    PERFORM accounting.validate_manual_draft(request->'draft',action_name='create_reverse');
    INSERT INTO accounting.journal_workflows (id,tenant_id,company_id,kind,status,version,revision,original_journal_id)
      VALUES (accounting.journal_uuid_v7(),t,c,CASE WHEN action_name='create' THEN 'post' ELSE 'reverse' END,
        'draft',1,1,(request->>'originalJournalId')::uuid) RETURNING * INTO w;
    INSERT INTO accounting.journal_workflow_revisions (tenant_id,company_id,workflow_id,revision,prepared_by_id,prepared_subject,draft)
      VALUES (t,c,w.id,1,actor,subject,request->'draft');
  ELSE
    SELECT * INTO w FROM accounting.journal_workflows WHERE (tenant_id,company_id,id)=(t,c,workflow) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'JOURNAL_WORKFLOW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    SELECT * INTO STRICT rev FROM accounting.journal_workflow_revisions
      WHERE (tenant_id,company_id,workflow_id,revision)=(t,c,w.id,w.revision);
    IF w.kind='reverse' AND action_name IN ('revise','submit','start_post','reconcile')
      AND NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.reverse') THEN
      RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    IF action_name IN ('revise','submit') AND rev.prepared_by_id<>actor
      OR action_name IN ('review','withdraw','cancel') AND rev.prepared_by_id<>actor AND NOT can_approve
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    IF action_name IN ('withdraw','cancel') AND (w.status='approved' OR rev.prepared_by_id<>actor) AND aal IS DISTINCT FROM 'aal2' THEN
      RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
    END IF;
    IF action_name IN ('start_post','reconcile') THEN
      SELECT * INTO auth FROM accounting.posting_authorizations WHERE (tenant_id,company_id,id)=(t,c,w.authorization_id);
      IF auth.executor_id IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
      END IF;
      command := accounting.manual_journal_command(w,rev.draft);
    END IF;

    IF prior.id IS NOT NULL AND action_name<>'reconcile' THEN
      RETURN jsonb_build_object('workflow',accounting.workflow_summary(w),'command',
        CASE WHEN action_name='start_post' AND w.status IN ('posting','posted') THEN command END,
        'reviewId',prior.review_id,'shouldPost',false);
    END IF;
    IF action_name<>'reconcile' AND NOT (action_name='start_post' AND w.status='posted')
      AND w.version IS DISTINCT FROM (request->>'expectedVersion')::integer THEN
      RAISE EXCEPTION 'WORKFLOW_VERSION_CONFLICT' USING ERRCODE='23514';
    END IF;

    CASE action_name
    WHEN 'revise' THEN
      IF w.status NOT IN ('draft','rejected') THEN
        RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
      END IF;
      PERFORM accounting.validate_manual_draft(request->'draft',w.kind='reverse');
      UPDATE accounting.journal_workflows SET status='draft',revision=revision+1,version=version+1
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      INSERT INTO accounting.journal_workflow_revisions (tenant_id,company_id,workflow_id,revision,prepared_by_id,prepared_subject,draft)
        VALUES (t,c,w.id,w.revision,actor,subject,request->'draft');
    WHEN 'review', 'submit', 'approve' THEN
      IF NOT (CASE action_name
        WHEN 'review' THEN w.status IN ('draft','submitted')
        WHEN 'submit' THEN w.status='draft'
        ELSE w.status='submitted' END)
        THEN RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
      END IF;
      IF action_name='approve' AND rev.prepared_by_id=actor THEN
        RAISE EXCEPTION 'JOURNAL_SELF_APPROVAL' USING ERRCODE='42501';
      END IF;
      command := accounting.manual_journal_command(w,rev.draft);
      SELECT * INTO STRICT resolved FROM accounting.review_journal_effect(command);
      IF action_name='submit' THEN
        IF resolved.issue IS NOT NULL THEN RAISE EXCEPTION '%', resolved.issue USING ERRCODE='23514'; END IF;
        UPDATE accounting.journal_workflows SET status='submitted',version=version+1
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      ELSIF action_name='review' THEN
        issue_list := CASE WHEN resolved.issue IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(resolved.issue) END;
        INSERT INTO accounting.journal_workflow_reviews
          (id,tenant_id,company_id,workflow_id,revision,workflow_version,digest,request_hash,effect_hash,effect,issues)
          VALUES (accounting.journal_uuid_v7(),t,c,w.id,w.revision,w.version,
            accounting.journal_effect_digest(jsonb_build_array(w.id,w.revision,w.version,accounting.journal_request_hash(command),
              resolved.effect_hash,issue_list)),accounting.journal_request_hash(command),resolved.effect_hash,resolved.effect,issue_list)
          RETURNING * INTO review;
      ELSE
        SELECT * INTO review FROM accounting.journal_workflow_reviews
          WHERE (tenant_id,company_id,workflow_id,revision,workflow_version,id)=(t,c,w.id,w.revision,w.version,(request->>'reviewId')::uuid);
        IF NOT FOUND OR w.revision IS DISTINCT FROM (request->>'revision')::integer
          OR review.digest IS DISTINCT FROM request->>'expectedDigest'
          OR review.request_hash<>accounting.journal_request_hash(command)
          OR review.effect_hash IS NULL OR review.effect_hash IS DISTINCT FROM resolved.effect_hash THEN
          RAISE EXCEPTION 'JOURNAL_REVIEW_STALE' USING ERRCODE='23514';
        END IF;
        IF request->>'executor'='approver' THEN
          executor_id := actor;
          executor_subject := subject;
        ELSIF request->>'executor'='preparer' THEN
          executor_id := rev.prepared_by_id;
          executor_subject := rev.prepared_subject;
        ELSE RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
        END IF;
        IF NOT accounting.workflow_actor_has(t,c,rev.prepared_by_id,rev.prepared_subject,'accounting.journal.create')
          OR NOT accounting.workflow_actor_has(t,c,executor_id,executor_subject,'accounting.journal.post')
          OR (w.kind='reverse' AND NOT accounting.workflow_actor_has(t,c,executor_id,executor_subject,'accounting.journal.reverse'))
          OR (EXISTS (SELECT 1 FROM platform.companies WHERE (tenant_id,id)=(t,c)
            AND (command->>'accountingDate')::date<(clock_timestamp() AT TIME ZONE timezone)::date)
            AND NOT accounting.workflow_actor_has(t,c,executor_id,executor_subject,'accounting.journal.backdate'))
          THEN RAISE EXCEPTION 'JOURNAL_EXECUTOR_INELIGIBLE' USING ERRCODE='42501'; END IF;
        approval_time := clock_timestamp();
        INSERT INTO accounting.posting_authorizations (id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
              evidence_ref,request_hash,effect_hash,approved_at,expires_at)
          VALUES (accounting.journal_uuid_v7(),t,c,rev.prepared_by_id,actor,executor_id,
            'workflow-review:'||review.id,review.request_hash,review.effect_hash,approval_time,approval_time+interval '24 hours')
          RETURNING * INTO auth;
        UPDATE accounting.journal_workflows SET status='approved',authorization_id=auth.id,version=version+1
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      END IF;
      command := NULL;
    WHEN 'reject', 'withdraw', 'cancel' THEN
      IF why IS NULL OR length(why) NOT BETWEEN 10 AND 500 THEN
        RAISE EXCEPTION 'WORKFLOW_REASON_REQUIRED' USING ERRCODE='23514';
      END IF;
      IF NOT (CASE action_name
          WHEN 'reject' THEN w.status='submitted' AND rev.prepared_by_id<>actor
          WHEN 'withdraw' THEN w.status IN ('submitted','approved')
          ELSE w.status IN ('draft','submitted','approved','rejected') END) THEN
        RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
      END IF;
      auth.id := w.authorization_id;
      new_status := CASE action_name WHEN 'reject' THEN 'rejected' WHEN 'withdraw' THEN 'draft' ELSE 'cancelled' END;
      UPDATE accounting.journal_workflows SET status=new_status,authorization_id=NULL,version=version+1
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    WHEN 'start_post' THEN
      IF w.status='posted' THEN
        RETURN jsonb_build_object('workflow',accounting.workflow_summary(w),'command',command,'shouldPost',false);
      END IF;
      IF w.status='posting' THEN
        RAISE EXCEPTION 'WORKFLOW_POSTING_UNRESOLVED' USING ERRCODE='23514';
      ELSIF w.status<>'approved' THEN
        RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
      END IF;
      IF auth.expires_at<=clock_timestamp() THEN
        RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
      END IF;
      UPDATE accounting.journal_workflows SET status='posting',version=version+1
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      needs_write := true;
    WHEN 'reconcile' THEN
      PERFORM accounting.assert_journal_actor(subject,w.kind='reverse');
      existing := accounting.find_journal_replay(t,c,command,accounting.journal_request_hash(command));
      IF existing IS NOT NULL THEN
        IF w.status<>'posted' OR w.posted_journal_id IS DISTINCT FROM existing THEN
          RAISE EXCEPTION 'WORKFLOW_POSTING_UNRESOLVED' USING ERRCODE='23514';
        END IF;
        result_receipt := accounting.journal_receipt(t,c,existing,true);
      ELSIF w.status='posting' AND prior.id IS NULL THEN
        UPDATE accounting.journal_workflows SET status='approved',version=version+1
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
        expected_action := 'reconcile_absent';
      ELSIF w.status='posted' THEN
        RAISE EXCEPTION 'WORKFLOW_POSTING_UNRESOLVED' USING ERRCODE='23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'WORKFLOW_TRANSITION_INVALID' USING ERRCODE='23514';
    END CASE;
  END IF;

  IF prior.id IS NULL THEN
    INSERT INTO audit.journal_workflow_events (id,tenant_id,company_id,workflow_id,revision,version,actor_id,
      actor_subject,action,correlation_id,reason,operation_id,request_digest,authorization_id,review_id)
      VALUES (accounting.journal_uuid_v7(),t,c,w.id,w.revision,w.version,actor,subject,expected_action,
        correlation,why,op,input_digest,auth.id,review.id);
  END IF;
  RETURN jsonb_build_object('workflow',accounting.workflow_summary(w),'command',command,'shouldPost',needs_write,
    'reviewId',review.id,'receipt',result_receipt);
END
$$;
REVOKE ALL ON FUNCTION accounting.manage_journal_workflow(text,text,text,text,uuid,jsonb) FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION accounting.manage_journal_workflow(text,text,text,text,uuid,jsonb) FROM %I',api_role);
    END IF;
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION accounting.manage_journal_workflow(text,text,text,text,uuid,jsonb) TO erp_app_runtime;

UPDATE platform.permissions SET is_implemented=true,
  requires_mfa=code IN ('accounting.journal.approve','accounting.journal.post','accounting.journal.reverse')
WHERE code IN ('accounting.journal.create','accounting.journal.approve','accounting.journal.post','accounting.journal.reverse');

INSERT INTO platform.permissions (id,code,module,scope_level,sensitivity,requires_mfa,requires_sod,is_implemented,description)
  VALUES ('01937000-0000-7100-8000-000000000066','accounting.ledger.read','accounting','company','medium',false,false,true,
    'Read company journal workflows, historical journals, account ledgers and trial balances'),
    ('01937000-0000-7100-8000-000000000067','accounting.journal.backdate','accounting','company','high',true,true,true,
    'Post independently reviewed journals with an audited reason for an earlier accounting date');
SELECT set_config('app.internal_catalog_seed','allowed',true);
INSERT INTO platform.role_permissions (role_id,permission_id)
  SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p
  WHERE r.is_system AND r.tenant_id IS NULL AND (
    (p.code='accounting.ledger.read'
      AND r.code IN ('finance_controller','senior_accountant','accountant','approving_officer','external_auditor','management_viewer'))
    OR (p.code='accounting.journal.backdate' AND r.code IN ('finance_controller','senior_accountant')))
  ON CONFLICT DO NOTHING;

COMMIT;
