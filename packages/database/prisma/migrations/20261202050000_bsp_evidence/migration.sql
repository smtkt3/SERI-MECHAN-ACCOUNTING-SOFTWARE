BEGIN;
SET LOCAL lock_timeout='8s';
CREATE TABLE integration.bsp_feeds (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  config jsonb NOT NULL,
  version integer NOT NULL,
  updated_at timestamptz(6) NOT NULL,
  CONSTRAINT bsp_feeds_company_fk FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX bsp_feeds_tenant_id_company_id_key ON integration.bsp_feeds (tenant_id,company_id);
ALTER TABLE integration.bsp_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_feeds FORCE ROW LEVEL SECURITY;
CREATE POLICY company_only ON integration.bsp_feeds USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
REVOKE ALL ON integration.bsp_feeds FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_feeds TO erp_app_runtime;
CREATE TABLE integration.bsp_raw_objects (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  digest char(64) NOT NULL,
  size integer NOT NULL,
  created_at timestamptz(6) NOT NULL,
  CONSTRAINT bsp_raw_objects_company_fk FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX bsp_raw_objects_tenant_id_company_id_digest_key ON integration.bsp_raw_objects (tenant_id,company_id,digest);
ALTER TABLE integration.bsp_raw_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_raw_objects FORCE ROW LEVEL SECURITY;
CREATE POLICY company_only ON integration.bsp_raw_objects USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
REVOKE ALL ON integration.bsp_raw_objects FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_raw_objects TO erp_app_runtime;
CREATE TABLE integration.bsp_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  feed_version integer NOT NULL,
  config jsonb NOT NULL,
  actor uuid NOT NULL,
  channel text NOT NULL,
  name text,
  digest char(64),
  size integer,
  modified integer,
  marker text,
  next_check timestamptz(6),
  finished_at timestamptz(6),
  status text NOT NULL,
  reason text,
  revision_id uuid,
  at timestamptz(6) NOT NULL,
  CONSTRAINT bsp_attempts_company_fk FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX ON integration.bsp_attempts (tenant_id,company_id,status,at);
ALTER TABLE integration.bsp_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY company_only ON integration.bsp_attempts USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
REVOKE ALL ON integration.bsp_attempts FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_attempts TO erp_app_runtime;
CREATE TABLE integration.bsp_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  cycle text NOT NULL,
  document text NOT NULL,
  number integer NOT NULL,
  canonical char(64) NOT NULL,
  raw_digest char(64) NOT NULL,
  statement jsonb NOT NULL,
  previous uuid,
  preparer uuid NOT NULL,
  at timestamptz(6) NOT NULL,
  CONSTRAINT bsp_revisions_company_fk FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX bsp_revisions_tenant_id_company_id_cycle_document_number_key ON integration.bsp_revisions (tenant_id,company_id,cycle,document,number);
ALTER TABLE integration.bsp_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY company_only ON integration.bsp_revisions USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
REVOKE ALL ON integration.bsp_revisions FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_revisions TO erp_app_runtime;
CREATE TABLE integration.bsp_decisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  snapshot char(64) NOT NULL,
  actor uuid NOT NULL,
  decision text NOT NULL,
  reason text NOT NULL,
  at timestamptz(6) NOT NULL,
  CONSTRAINT bsp_decisions_company_fk FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE UNIQUE INDEX bsp_decision_replay_key ON integration.bsp_decisions (tenant_id,company_id,revision_id,snapshot,actor,decision);
ALTER TABLE integration.bsp_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.bsp_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY company_only ON integration.bsp_decisions USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL);
REVOKE ALL ON integration.bsp_decisions FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON integration.bsp_decisions TO erp_app_runtime;
GRANT UPDATE(config,version,updated_at) ON integration.bsp_feeds TO erp_app_runtime;
GRANT UPDATE(status,reason,revision_id,next_check,finished_at) ON integration.bsp_attempts TO erp_app_runtime;
ALTER TABLE integration.bsp_raw_objects ADD CHECK (size BETWEEN 1 AND 160000 AND digest ~ '^[0-9a-f]{64}$');
ALTER TABLE integration.bsp_revisions ADD CHECK (number > 0 AND canonical ~ '^[0-9a-f]{64}$');
ALTER TABLE integration.bsp_decisions ADD CHECK (decision IN ('accept','flag'));
CREATE UNIQUE INDEX bsp_revisions_tenant_id_company_id_id_key ON integration.bsp_revisions (tenant_id,company_id,id);
ALTER TABLE integration.bsp_revisions ADD CONSTRAINT bsp_revision_raw_fk FOREIGN KEY(tenant_id,company_id,raw_digest) REFERENCES integration.bsp_raw_objects(tenant_id,company_id,digest) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE integration.bsp_revisions ADD CONSTRAINT bsp_revision_prior_fk FOREIGN KEY(tenant_id,company_id,previous) REFERENCES integration.bsp_revisions(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE integration.bsp_attempts ADD CONSTRAINT bsp_attempt_revision_fk FOREIGN KEY(tenant_id,company_id,revision_id) REFERENCES integration.bsp_revisions(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE integration.bsp_decisions ADD CONSTRAINT bsp_decision_revision_fk FOREIGN KEY(tenant_id,company_id,revision_id) REFERENCES integration.bsp_revisions(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE integration.bsp_attempts ADD CHECK (
 channel IN ('settings','manual','sftp') AND feed_version > 0 AND
 ((digest IS NULL AND size IS NULL AND revision_id IS NULL AND reason IS NULL AND status IN
 ('enabled','disabled','retry-requested','connected','interrupted','auth-failed','host-key-failed',
 'config-invalid','file-changing','too-large','unsafe-file','incomplete','storage-unavailable','directory-limit','retry-required','parse-failed'))
 OR (digest ~ '^[0-9a-f]{64}$' AND digest IS NOT NULL AND size IS NOT NULL AND size BETWEEN 1 AND 160000 AND name IS NOT NULL
 AND (marker IS NULL OR marker=digest) AND
 ((status IN ('parsed','duplicate') AND revision_id IS NOT NULL AND finished_at IS NOT NULL AND reason IS NULL)
 OR (status IN ('pending-verification','quarantined') AND revision_id IS NULL AND reason IS NOT NULL AND finished_at IS NOT NULL)
 OR (status IN ('awaiting-parse','storage-pending') AND revision_id IS NULL AND reason IS NULL AND finished_at IS NULL)))));
CREATE FUNCTION integration.bsp_attempt_transition() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.digest IS NOT NULL AND NEW.status <> 'storage-pending' THEN RAISE EXCEPTION 'BSP_INVALID_INITIAL_STATE' USING ERRCODE='23514'; END IF;
 ELSIF NOT (
   (OLD.status IN ('storage-pending','awaiting-parse') AND NEW.status=OLD.status)
   OR (OLD.status='storage-pending' AND NEW.status='awaiting-parse')
   OR (OLD.status='awaiting-parse' AND NEW.status IN ('parsed','duplicate','quarantined','pending-verification'))
   OR (OLD.status='quarantined' AND OLD.reason='missing-predecessor' AND NEW.status='awaiting-parse')
 ) THEN RAISE EXCEPTION 'BSP_INVALID_TRANSITION' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION integration.bsp_attempt_transition() FROM PUBLIC;
CREATE TRIGGER bsp_attempt_state BEFORE INSERT OR UPDATE ON integration.bsp_attempts
FOR EACH ROW EXECUTE FUNCTION integration.bsp_attempt_transition();
COMMIT;
