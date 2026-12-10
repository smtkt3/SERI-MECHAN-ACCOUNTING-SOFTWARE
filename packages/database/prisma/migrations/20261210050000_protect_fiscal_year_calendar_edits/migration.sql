BEGIN;
SET LOCAL lock_timeout = '8s';

-- Fiscal-year readers need only scoped IDs. Cheque data stays behind the existing RLS policy.
CREATE INDEX cheque_financial_year_idx ON finance.cheque_entries (tenant_id, company_id, financial_year_id);

CREATE FUNCTION accounting.financial_years_with_cheques()
RETURNS TABLE (financial_year_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT DISTINCT e.financial_year_id
  FROM finance.cheque_entries e
  WHERE accounting.journal_company_scope(e.tenant_id, e.company_id)
    AND platform.current_actor_id() IS NOT NULL
$$;

REVOKE ALL ON FUNCTION accounting.financial_years_with_cheques() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.financial_years_with_cheques() TO erp_app_runtime;

-- Revalidate after waiting for a concurrent fiscal-year edit to commit.
CREATE FUNCTION finance.validate_cheque_fiscal_window()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('accounting_calendar:' || NEW.tenant_id::text || ':' || NEW.company_id::text, 0)
  );
  IF NOT EXISTS (
    SELECT 1 FROM accounting.financial_years y
    WHERE (y.tenant_id, y.company_id, y.id) = (NEW.tenant_id, NEW.company_id, NEW.financial_year_id)
      AND NEW.entry_date BETWEEN y.start_date AND y.end_date
  ) THEN
    RAISE EXCEPTION 'CHEQUE_FISCAL_YEAR' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION finance.validate_cheque_fiscal_window() FROM PUBLIC;
CREATE TRIGGER trg_cheque_fiscal_window BEFORE INSERT ON finance.cheque_entries
  FOR EACH ROW EXECUTE FUNCTION finance.validate_cheque_fiscal_window();

COMMIT;
