BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE integration.bsp_receiver_states (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  config_version integer NOT NULL CHECK (config_version > 0),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 3),
  next_poll_at timestamptz(6),
  pause_reason text CHECK (pause_reason IN ('retry-required','config-invalid','host-key-failed','auth-failed')),
  retry_id uuid,
  lease_id uuid,
  lease_until timestamptz(6),
  cursor text NOT NULL DEFAULT '',
  CONSTRAINT bsp_receiver_states_tenant_id_company_id_key UNIQUE (tenant_id, company_id),
  CONSTRAINT bsp_receiver_feed_fk FOREIGN KEY (tenant_id,company_id)
    REFERENCES integration.bsp_feeds(tenant_id,company_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK (pause_reason IS NULL OR (lease_id IS NULL AND next_poll_at IS NULL)),
  CHECK (failure_count < 3 OR pause_reason IS NOT NULL),
  CHECK (cursor = '' OR cursor ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$')
);
ALTER TABLE integration.bsp_receiver_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_receiver_states FORCE ROW LEVEL SECURITY;
CREATE POLICY bsp_receiver_company ON integration.bsp_receiver_states USING (
  platform.current_scope_level() = 'company' AND tenant_id = platform.current_tenant_id()
  AND company_id = platform.current_company_id() AND platform.current_actor_id() IS NOT NULL
);
REVOKE ALL ON integration.bsp_receiver_states FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_receiver_states TO erp_app_runtime;
GRANT UPDATE(config_version,failure_count,next_poll_at,pause_reason,retry_id,lease_id,lease_until,cursor)
  ON integration.bsp_receiver_states TO erp_app_runtime;
COMMIT;
