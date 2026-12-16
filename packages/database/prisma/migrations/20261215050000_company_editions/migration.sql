BEGIN;

-- ADR-041/042. Neither a currency, a region nor a staff account grants an edition.
CREATE TABLE platform.company_editions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  edition varchar(2) NOT NULL CHECK (edition IN ('MY','BD')),
  bound_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT uq_company_editions_owner UNIQUE (tenant_id, company_id),
  CONSTRAINT fk_company_editions_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE platform.company_editions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.company_editions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform.company_editions FROM PUBLIC, erp_app_runtime;
GRANT SELECT ON TABLE platform.company_editions TO erp_app_runtime;

CREATE POLICY company_edition_read ON platform.company_editions FOR SELECT TO erp_app_runtime
  USING (
    tenant_id = platform.current_tenant_id()
    AND company_id = platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL
    AND (platform.current_scope_level() = 'company'
      OR (platform.current_scope_level() = 'branch' AND EXISTS (
        SELECT 1 FROM platform.branches b
        WHERE b.tenant_id = company_editions.tenant_id AND b.company_id = company_editions.company_id
          AND b.id = platform.current_branch_id() AND b.status = 'active'
      )))
  );
CREATE POLICY company_edition_owner_read ON platform.company_editions FOR SELECT TO erp_migrator
  USING (tenant_id = platform.internal_privileged_tenant_id());
CREATE POLICY company_edition_owner_insert ON platform.company_editions FOR INSERT TO erp_migrator
  WITH CHECK (tenant_id = platform.internal_privileged_tenant_id());

-- Lock the same parent row as a concurrent configuration edit. Only an explicit,
-- compatible binding is valid. An unbound legacy company retains its settings.
CREATE FUNCTION platform.validate_company_edition() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM platform.companies c
  WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_id
    AND ((NEW.edition = 'MY' AND c.base_currency = 'MYR' AND c.timezone = 'Asia/Kuala_Lumpur')
      OR (NEW.edition = 'BD' AND c.base_currency = 'BDT' AND c.timezone = 'Asia/Dhaka'))
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_EDITION_CONFIGURATION_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.validate_company_edition() FROM PUBLIC, erp_app_runtime;
CREATE TRIGGER validate_company_edition BEFORE INSERT ON platform.company_editions
  FOR EACH ROW EXECUTE FUNCTION platform.validate_company_edition();

-- Cover tenant-level updates, for which the runtime cannot read company_editions.
CREATE FUNCTION platform.protect_company_edition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE previous_scope text := current_setting('app.internal_privileged_tenant_id', true);
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id', OLD.tenant_id::text, true);
  IF EXISTS (SELECT 1 FROM platform.company_editions e
             WHERE e.tenant_id = OLD.tenant_id AND e.company_id = OLD.id) THEN
    RAISE EXCEPTION 'COMPANY_EDITION_CONFIGURATION_LOCKED' USING ERRCODE = '23514';
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id', coalesce(previous_scope,''), true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.protect_company_edition() FROM PUBLIC, erp_app_runtime;
CREATE TRIGGER protect_company_edition BEFORE UPDATE OF base_currency, timezone ON platform.companies
  FOR EACH ROW WHEN (OLD.base_currency IS DISTINCT FROM NEW.base_currency OR OLD.timezone IS DISTINCT FROM NEW.timezone)
  EXECUTE FUNCTION platform.protect_company_edition();

-- Only the current Malaysia console can subscribe businesses. Restore the
-- operator scope before returning. Errors roll back the local setting atomically.
CREATE FUNCTION platform.bind_subscriber_edition() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE previous_scope text := current_setting('app.internal_privileged_tenant_id', true);
BEGIN
  IF (NEW.profile->>'edition') IS DISTINCT FROM 'MY' THEN
    RAISE EXCEPTION 'SUBSCRIPTION_EDITION_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id', NEW.tenant_id::text, true);
  INSERT INTO platform.company_editions (id,tenant_id,company_id,edition)
    VALUES (accounting.journal_uuid_v7(),NEW.tenant_id,NEW.company_id,'MY');
  PERFORM set_config('app.internal_privileged_tenant_id', coalesce(previous_scope,''), true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.bind_subscriber_edition() FROM PUBLIC, erp_app_runtime;
CREATE TRIGGER bind_subscriber_edition AFTER INSERT ON platform.subscriptions
  FOR EACH ROW EXECUTE FUNCTION platform.bind_subscriber_edition();

-- Old Malaysian plans predating the edition field omit it. Reject JSON null,
-- an unrecognized edition or an inconsistent parent without a partial upgrade.
ALTER TABLE platform.subscriptions ADD CONSTRAINT ck_subscription_edition
  CHECK (jsonb_typeof(profile) = 'object' AND
         (NOT (profile ? 'edition') OR (profile->>'edition') IS NOT DISTINCT FROM 'MY'));

-- The read policy exists only in this DDL transaction. Each binding still
-- requires the privileged scope of the particular subscriber.
CREATE POLICY company_edition_upgrade ON platform.subscriptions FOR SELECT TO erp_migrator USING (true);
DO $$
DECLARE
  subscriber record;
  previous_scope text := current_setting('app.internal_privileged_tenant_id', true);
BEGIN
  FOR subscriber IN SELECT tenant_id,company_id FROM platform.subscriptions ORDER BY tenant_id LOOP
    PERFORM set_config('app.internal_privileged_tenant_id', subscriber.tenant_id::text, true);
    INSERT INTO platform.company_editions (id, tenant_id, company_id, edition)
      VALUES (accounting.journal_uuid_v7(), subscriber.tenant_id, subscriber.company_id, 'MY');
  END LOOP;
  PERFORM set_config('app.internal_privileged_tenant_id', coalesce(previous_scope,''), true);
END $$;
DROP POLICY company_edition_upgrade ON platform.subscriptions;
COMMIT;
