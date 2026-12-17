
BEGIN;
SET LOCAL lock_timeout = '8s';
CREATE TABLE travel.ticket_change_drafts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  prepared_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'object'),
  recorded_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT fk_ticket_change_sale FOREIGN KEY (tenant_id, company_id, sale_id)
    REFERENCES travel.ticket_documents(tenant_id, company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT uq_ticket_change_operation UNIQUE (tenant_id, company_id, sale_id, operation_id)
);
ALTER TABLE travel.ticket_change_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.ticket_change_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_change_read ON travel.ticket_change_drafts FOR SELECT TO erp_app_runtime
  USING (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  );
CREATE POLICY ticket_change_append ON travel.ticket_change_drafts FOR INSERT TO erp_app_runtime
  WITH CHECK (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND prepared_by = platform.current_actor_id()
  );
REVOKE ALL ON travel.ticket_change_drafts FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON travel.ticket_change_drafts TO erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON travel.ticket_change_drafts FROM %I', external_role);
    END IF;
  END LOOP;
END $$;
COMMIT;
