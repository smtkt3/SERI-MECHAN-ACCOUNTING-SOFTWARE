
BEGIN;
SET LOCAL lock_timeout = '8s';
CREATE TABLE finance.agent_advance_drafts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  prepared_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  payment_date date NOT NULL,
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  cash numeric(20,4) NOT NULL CHECK (cash >= 0),
  bank numeric(20,4) NOT NULL CHECK (bank >= 0),
  reference varchar(120) NOT NULL,
  recorded_at timestamptz(6) NOT NULL DEFAULT now(),
  CHECK (cash > 0 OR bank > 0),
  CONSTRAINT fk_agent_advance_party FOREIGN KEY (tenant_id,company_id,agent_id)
    REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT uq_agent_advance_operation UNIQUE (tenant_id,company_id,agent_id,operation_id)
);
ALTER TABLE finance.agent_advance_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.agent_advance_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_advance_read ON finance.agent_advance_drafts FOR SELECT TO erp_app_runtime
  USING (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  );
CREATE POLICY agent_advance_append ON finance.agent_advance_drafts FOR INSERT TO erp_app_runtime
  WITH CHECK (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND prepared_by = platform.current_actor_id()
  );
REVOKE ALL ON finance.agent_advance_drafts FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON finance.agent_advance_drafts TO erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON finance.agent_advance_drafts FROM %I', external_role);
    END IF;
  END LOOP;
END $$;
COMMIT;
