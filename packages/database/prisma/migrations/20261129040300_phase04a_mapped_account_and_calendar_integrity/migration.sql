-- Apply validation and trigger changes atomically under the existing schema owner.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

-- Lock all affected tables before inspecting data. FORCE RLS stays enabled.
-- These owner-only read policies exist only within this migration transaction.
LOCK TABLE accounting.accounts, accounting.control_account_mappings,
  accounting.posting_account_mappings, accounting.financial_years,
  accounting.accounting_periods IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  target text;
  expected_classes CONSTANT jsonb := '{"trade_receivables":"asset","b2b_agent_receivables":"asset",
    "airline_deposits":"asset","airline_refunds_receivable":"asset",
    "payment_gateway_clearing":"asset","bank_clearing":"asset",
    "trade_payables":"liability","agent_wallet_liabilities":"liability",
    "customer_advances":"liability","iata_bsp_payable":"liability",
    "direct_airline_payable":"liability","customer_refunds_payable":"liability",
    "payroll_payable":"liability","statutory_liabilities":"liability","tax_payable":"liability",
    "fx_gains":"income","fx_losses":"expense","retained_earnings":"equity"}'::jsonb;
BEGIN
  FOREACH target IN ARRAY ARRAY['accounts', 'control_account_mappings',
    'posting_account_mappings', 'financial_years', 'accounting_periods']
  LOOP
    EXECUTE format('CREATE POLICY migration_09_validate ON accounting.%I FOR SELECT TO erp_migrator USING (true)', target);
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM accounting.control_account_mappings m
    JOIN accounting.accounts a ON (a.tenant_id, a.company_id, a.id) =
      (m.tenant_id, m.company_id, m.account_id)
    WHERE m.status = 'active'
      AND (a.status <> 'active' OR NOT a.is_posting_account OR NOT a.is_control_account
        OR (expected_classes ? m.purpose::text
          AND a.classification::text <> expected_classes ->> m.purpose::text))
  ) OR EXISTS (
    SELECT 1
    FROM accounting.posting_account_mappings m
    JOIN accounting.accounts a ON (a.tenant_id, a.company_id, a.id) =
      (m.tenant_id, m.company_id, m.account_id)
    WHERE m.status = 'active' AND (a.status <> 'active' OR NOT a.is_posting_account
      OR m.effective_from > a.effective_to)
  ) THEN
    RAISE EXCEPTION 'Migration 09 requires operator review of pre-existing invalid active account mappings'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM accounting.accounting_periods p
    JOIN accounting.financial_years y ON (y.tenant_id, y.company_id, y.id) =
      (p.tenant_id, p.company_id, p.financial_year_id)
    WHERE p.start_date < y.start_date OR p.end_date > y.end_date
      OR (p.period_type = 'adjustment' AND (p.start_date <> y.end_date OR p.end_date <> y.end_date))
  ) OR EXISTS (
    SELECT 1 FROM accounting.financial_years a
    JOIN accounting.financial_years b ON (a.tenant_id, a.company_id) = (b.tenant_id, b.company_id)
      AND a.id < b.id
    WHERE daterange(a.start_date, a.end_date, '[]') && daterange(b.start_date, b.end_date, '[]')
  ) OR EXISTS (
    SELECT 1 FROM accounting.accounting_periods a
    JOIN accounting.accounting_periods b ON (a.tenant_id, a.company_id, a.financial_year_id) =
      (b.tenant_id, b.company_id, b.financial_year_id) AND a.id < b.id
    WHERE a.period_type = 'ordinary' AND b.period_type = 'ordinary'
      AND daterange(a.start_date, a.end_date, '[]') && daterange(b.start_date, b.end_date, '[]')
  ) THEN
    RAISE EXCEPTION 'Migration 09 requires operator review of pre-existing inconsistent accounting period dates'
      USING ERRCODE = '23514';
  END IF;

  FOREACH target IN ARRAY ARRAY['accounts', 'control_account_mappings',
    'posting_account_mappings', 'financial_years', 'accounting_periods']
  LOOP
    EXECUTE format('DROP POLICY migration_09_validate ON accounting.%I', target);
  END LOOP;
END
$$;

-- Acquire the same company lock as Migration 08 before PostgreSQL takes target
-- row locks. READ COMMITTED gives the validation queries a fresh view after waiting.
CREATE FUNCTION accounting.lock_company_configuration_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  tenant uuid;
  company uuid;
BEGIN
  IF current_user = 'erp_app_runtime' AND platform.current_scope_level() IN ('tenant', 'company') THEN
    tenant := platform.current_tenant_id();
    company := platform.current_company_id();
    IF tenant IS NULL OR company IS NULL THEN
      RAISE EXCEPTION 'Financial configuration writes require explicit tenant and company scope'
        USING ERRCODE = '42501';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'Financial configuration writes require READ COMMITTED'
        USING ERRCODE = '25000';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(TG_ARGV[0] || ':' || tenant || ':' || company, 0));
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER trg_accounts_lock_company_coa
  BEFORE INSERT OR UPDATE ON accounting.accounts
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_coa');
CREATE TRIGGER trg_control_mappings_lock_company_coa
  BEFORE INSERT OR UPDATE ON accounting.control_account_mappings
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_coa');
CREATE TRIGGER trg_posting_mappings_lock_company_coa
  BEFORE INSERT OR UPDATE ON accounting.posting_account_mappings
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_coa');
CREATE TRIGGER trg_financial_years_lock_company_calendar
  BEFORE INSERT OR UPDATE ON accounting.financial_years
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_calendar');
CREATE TRIGGER trg_accounting_periods_lock_company_calendar
  BEFORE INSERT OR UPDATE ON accounting.accounting_periods
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_calendar');

-- Both sides use the same control-purpose rules. Ordinary posting mappings
-- require status, posting eligibility and a usable date range, regardless of the control flag.
CREATE FUNCTION accounting.validate_mapped_account_eligibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  target record;
  expected_class text;
  expected_classes CONSTANT jsonb := '{"trade_receivables":"asset","b2b_agent_receivables":"asset",
    "airline_deposits":"asset","airline_refunds_receivable":"asset",
    "payment_gateway_clearing":"asset","bank_clearing":"asset",
    "trade_payables":"liability","agent_wallet_liabilities":"liability",
    "customer_advances":"liability","iata_bsp_payable":"liability",
    "direct_airline_payable":"liability","customer_refunds_payable":"liability",
    "payroll_payable":"liability","statutory_liabilities":"liability","tax_payable":"liability",
    "fx_gains":"income","fx_losses":"expense","retained_earnings":"equity"}'::jsonb;
BEGIN
  IF TG_TABLE_NAME = 'accounts' THEN
    IF EXISTS (
      SELECT 1 FROM accounting.control_account_mappings m
      WHERE (m.tenant_id, m.company_id, m.account_id) = (OLD.tenant_id, OLD.company_id, OLD.id)
        AND m.status = 'active'
        AND (NEW.status <> 'active' OR NOT NEW.is_posting_account OR NOT NEW.is_control_account
          OR (expected_classes ? m.purpose::text
            AND NEW.classification::text <> expected_classes ->> m.purpose::text))
    ) OR EXISTS (
      SELECT 1 FROM accounting.posting_account_mappings m
      WHERE (m.tenant_id, m.company_id, m.account_id) = (OLD.tenant_id, OLD.company_id, OLD.id)
        AND m.status = 'active'
        AND (NEW.status <> 'active' OR NOT NEW.is_posting_account OR m.effective_from > NEW.effective_to)
    ) THEN
      RAISE EXCEPTION 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT: deactivate or replace incompatible active mappings before changing account eligibility'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;

  SELECT a.status, a.is_posting_account, a.is_control_account, a.classification, a.effective_to
  INTO target
  FROM accounting.accounts a
  WHERE (a.tenant_id, a.company_id, a.id) = (NEW.tenant_id, NEW.company_id, NEW.account_id)
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mapping target must belong to the same tenant and legal company' USING ERRCODE = '23503';
  END IF;

  IF TG_TABLE_NAME = 'control_account_mappings' THEN
    IF target.status <> 'active' THEN
      RAISE EXCEPTION 'INACTIVE_CONTROL_ACCOUNT: Active control-account mapping requires an active account' USING ERRCODE = '23514';
    END IF;
    IF NOT target.is_posting_account THEN
      RAISE EXCEPTION 'CONTROL_ACCOUNT_MUST_BE_POSTING: Control-account mapping target must be an eligible posting account' USING ERRCODE = '23514';
    END IF;
    IF NOT target.is_control_account THEN
      RAISE EXCEPTION 'CONTROL_ACCOUNT_FLAG_REQUIRED: Active control-account mapping requires a control account' USING ERRCODE = '23514';
    END IF;
    expected_class := expected_classes ->> NEW.purpose::text;
    IF expected_class IS NOT NULL AND target.classification::text <> expected_class THEN
      RAISE EXCEPTION 'Control account purpose % requires classification %', NEW.purpose, expected_class
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF target.status <> 'active' OR NOT target.is_posting_account THEN
      RAISE EXCEPTION 'INVALID_POSTING_ACCOUNT_TARGET: Active posting-account mapping requires an active account with posting eligibility'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.effective_from > target.effective_to THEN
      RAISE EXCEPTION 'POSTING_MAPPING_OUTSIDE_ACCOUNT_DATES: Posting mapping starts after its account expires'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER trg_accounts_validate_mapped_eligibility
  BEFORE UPDATE OF status, is_posting_account, is_control_account, classification, effective_to
  ON accounting.accounts FOR EACH ROW EXECUTE FUNCTION accounting.validate_mapped_account_eligibility();

-- Keep the established trigger names and replace their implementation.
DROP TRIGGER trg_control_account_mappings_validate ON accounting.control_account_mappings;
CREATE TRIGGER trg_control_account_mappings_validate
  BEFORE INSERT OR UPDATE ON accounting.control_account_mappings
  FOR EACH ROW EXECUTE FUNCTION accounting.validate_mapped_account_eligibility();
DROP TRIGGER trg_posting_account_mappings_validate ON accounting.posting_account_mappings;
CREATE TRIGGER trg_posting_account_mappings_validate
  BEFORE INSERT OR UPDATE ON accounting.posting_account_mappings
  FOR EACH ROW EXECUTE FUNCTION accounting.validate_mapped_account_eligibility();

-- Extending a year must not leave an adjustment period on its former last day.
CREATE FUNCTION accounting.protect_adjustment_period_boundary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.end_date IS DISTINCT FROM OLD.end_date AND EXISTS (
    SELECT 1 FROM accounting.accounting_periods p
    WHERE (p.tenant_id, p.company_id, p.financial_year_id) = (OLD.tenant_id, OLD.company_id, OLD.id)
      AND p.period_type = 'adjustment'
      AND (p.start_date <> NEW.end_date OR p.end_date <> NEW.end_date)
  ) THEN
    RAISE EXCEPTION 'ADJUSTMENT_PERIOD_YEAR_END_CONFLICT: Adjustment period must stay on the financial year end date'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER trg_financial_years_protect_adjustment_boundary
  BEFORE UPDATE OF end_date ON accounting.financial_years
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_adjustment_period_boundary();

REVOKE ALL ON FUNCTION accounting.lock_company_configuration_write(),
  accounting.validate_mapped_account_eligibility(),
  accounting.protect_adjustment_period_boundary() FROM PUBLIC;

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION accounting.lock_company_configuration_write(), accounting.validate_mapped_account_eligibility(), accounting.protect_adjustment_period_boundary() FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;

COMMIT;
