BEGIN;

CREATE TABLE config.receipt_exchange_rates (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  source_currency_code char(3) NOT NULL,
  target_currency_code char(3) NOT NULL,
  rate numeric(20, 10) NOT NULL,
  effective_date date NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_receipt_exchange_rates_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_receipt_exchange_rates_source FOREIGN KEY (source_currency_code)
    REFERENCES config.currencies (code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_receipt_exchange_rates_target FOREIGN KEY (target_currency_code)
    REFERENCES config.currencies (code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_receipt_exchange_rates_creator FOREIGN KEY (created_by_user_id)
    REFERENCES platform.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT ck_receipt_exchange_rates_pair CHECK (source_currency_code <> target_currency_code),
  CONSTRAINT ck_receipt_exchange_rates_positive CHECK (rate > 0 AND rate <> 'NaN'::numeric)
);

CREATE INDEX idx_receipt_exchange_rates_pair_date ON config.receipt_exchange_rates
  (tenant_id, company_id, source_currency_code, target_currency_code, effective_date DESC, created_at DESC, id DESC);

ALTER TABLE config.receipt_exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.receipt_exchange_rates FORCE ROW LEVEL SECURITY;

CREATE POLICY receipt_exchange_rates_read ON config.receipt_exchange_rates
  FOR SELECT TO erp_app_runtime
  USING (tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_scope_level() IN ('company', 'branch'));

CREATE POLICY receipt_exchange_rates_save ON config.receipt_exchange_rates
  FOR INSERT TO erp_app_runtime
  WITH CHECK (tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_scope_level() = 'company'
    AND created_by_user_id = platform.current_actor_id());

REVOKE ALL ON config.receipt_exchange_rates FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON config.receipt_exchange_rates TO erp_app_runtime;

COMMIT;
