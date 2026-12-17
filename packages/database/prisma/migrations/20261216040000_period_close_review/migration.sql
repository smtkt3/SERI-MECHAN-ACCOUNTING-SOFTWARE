BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE accounting.period_close_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  financial_year_id uuid NOT NULL,
  period_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  period_version integer NOT NULL CHECK (period_version > 0),
  ledger_version bigint NOT NULL CHECK (ledger_version >= 0),
  checklist jsonb NOT NULL CHECK (jsonb_typeof(checklist) = 'object'),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) <= 100),
  prepared_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reviewed_by uuid REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recorded_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fk_period_close_review_period FOREIGN KEY (tenant_id, company_id, financial_year_id, period_id)
    REFERENCES accounting.accounting_periods(tenant_id, company_id, financial_year_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT uq_period_close_review_revision UNIQUE (tenant_id, company_id, period_id, revision),
  CONSTRAINT ck_period_close_review_independent CHECK (reviewed_by IS NULL OR prepared_by <> reviewed_by)
);

ALTER TABLE accounting.period_close_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.period_close_reviews FORCE ROW LEVEL SECURITY;

CREATE POLICY period_close_review_read ON accounting.period_close_reviews FOR SELECT TO erp_app_runtime
  USING (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  );
CREATE POLICY period_close_review_append ON accounting.period_close_reviews FOR INSERT TO erp_app_runtime
  WITH CHECK (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND coalesce(reviewed_by, prepared_by) = platform.current_actor_id()
  );

REVOKE ALL ON accounting.period_close_reviews FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON accounting.period_close_reviews TO erp_app_runtime;

DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON accounting.period_close_reviews FROM %I', external_role);
    END IF;
  END LOOP;
END $$;
COMMIT;
