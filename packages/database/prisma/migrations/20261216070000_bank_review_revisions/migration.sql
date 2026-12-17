
BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE finance.bank_review_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  account_id uuid NOT NULL,
  statement_hash varchar(64) NOT NULL CHECK (statement_hash ~ '^[a-f0-9]{64}$'),
  start_date date NOT NULL,
  end_date date NOT NULL,
  currency char(3) NOT NULL,
  ledger_version bigint NOT NULL CHECK (ledger_version >= 0),
  revision integer NOT NULL CHECK (revision > 0),
  matches jsonb NOT NULL CHECK (jsonb_typeof(matches) = 'array' AND jsonb_array_length(matches) <= 2000),
  prepared_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recorded_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT ck_bank_review_dates CHECK (end_date - start_date BETWEEN 0 AND 365),
  CONSTRAINT fk_bank_review_account FOREIGN KEY (tenant_id, company_id, account_id)
    REFERENCES accounting.accounts(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_bank_review_currency FOREIGN KEY (currency)
    REFERENCES config.currencies(code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT uq_bank_review_revision UNIQUE (tenant_id, company_id, account_id, statement_hash, revision)
);

ALTER TABLE finance.bank_review_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.bank_review_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_review_read ON finance.bank_review_revisions
  FOR SELECT TO erp_app_runtime USING (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  );
CREATE POLICY bank_review_append ON finance.bank_review_revisions
  FOR INSERT TO erp_app_runtime WITH CHECK (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND prepared_by = platform.current_actor_id()
  );
REVOKE ALL ON finance.bank_review_revisions FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON finance.bank_review_revisions TO erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON finance.bank_review_revisions FROM %I', external_role);
    END IF;
  END LOOP;
END $$;
COMMIT;
