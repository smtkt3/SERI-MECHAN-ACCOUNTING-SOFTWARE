BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE integration.company_portal_settings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  myinvois_environment varchar(12) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz(6) NOT NULL,
  CONSTRAINT uq_company_portal_settings_company UNIQUE (tenant_id, company_id),
  CONSTRAINT fk_company_portal_settings_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT ck_company_portal_settings_environment CHECK (myinvois_environment IN ('sandbox', 'production')),
  CONSTRAINT ck_company_portal_settings_version CHECK (version > 0)
);

ALTER TABLE integration.company_portal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.company_portal_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY company_portal_settings_scope ON integration.company_portal_settings
  FOR ALL TO erp_app_runtime
  USING (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  )
  WITH CHECK (
    platform.current_scope_level() = 'company'
    AND tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
  );

REVOKE ALL ON integration.company_portal_settings FROM PUBLIC, erp_app_runtime;
GRANT USAGE ON SCHEMA integration TO erp_app_runtime;
GRANT SELECT, INSERT ON integration.company_portal_settings TO erp_app_runtime;
GRANT UPDATE (myinvois_environment, version, updated_at) ON integration.company_portal_settings TO erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = external_role) THEN
      EXECUTE format('REVOKE ALL ON integration.company_portal_settings FROM %I', external_role);
    END IF;
  END LOOP;
END $$;
COMMIT;
