BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE platform.workspace_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  name_key varchar(120) NOT NULL CHECK (name_key = lower(name)),
  workflow varchar(40),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL,
  CONSTRAINT workspace_event_company FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT workspace_event_name UNIQUE (tenant_id,company_id,name_key),
  CONSTRAINT workspace_event_workflow UNIQUE (tenant_id,company_id,workflow)
);

ALTER TABLE platform.workspace_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.workspace_events FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_event_company_scope ON platform.workspace_events TO erp_app_runtime
  USING (tenant_id=platform.current_tenant_id()
    AND platform.current_scope_level()='company'
    AND company_id=platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL)
  WITH CHECK (tenant_id=platform.current_tenant_id()
    AND platform.current_scope_level()='company'
    AND company_id=platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL);

REVOKE ALL ON platform.workspace_events FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON platform.workspace_events TO erp_app_runtime;
GRANT UPDATE(name, name_key, workflow, version, updated_at) ON platform.workspace_events TO erp_app_runtime;

COMMIT;
