-- Company-managed labels for the Chart of Accounts and management reports.
CREATE TABLE accounting.account_groups (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  classification accounting.account_classification NOT NULL,
  parent_id uuid,
  name varchar(120) NOT NULL CHECK (name = btrim(name) AND name <> ''),
  status varchar(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','deleted')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT uq_account_groups_scope_class UNIQUE (tenant_id, company_id, id, classification),
  CONSTRAINT fk_account_groups_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_account_groups_parent FOREIGN KEY (tenant_id, company_id, parent_id, classification)
    REFERENCES accounting.account_groups (tenant_id, company_id, id, classification)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX uq_account_groups_name
  ON accounting.account_groups (tenant_id, company_id, classification, parent_id, lower(name))
  NULLS NOT DISTINCT WHERE status <> 'deleted';
CREATE INDEX idx_account_groups_parent ON accounting.account_groups (tenant_id, company_id, parent_id);

ALTER TABLE accounting.accounts ADD COLUMN account_group_id uuid,
  ADD CONSTRAINT fk_accounts_account_group
    FOREIGN KEY (tenant_id, company_id, account_group_id, classification)
    REFERENCES accounting.account_groups (tenant_id, company_id, id, classification)
    ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX idx_accounts_account_group ON accounting.accounts (tenant_id, company_id, account_group_id);

ALTER TABLE accounting.account_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.account_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY account_groups_select ON accounting.account_groups FOR SELECT TO erp_app_runtime
  USING (tenant_id=platform.current_tenant_id() AND platform.matches_company_scope(company_id));
CREATE POLICY account_groups_insert ON accounting.account_groups FOR INSERT TO erp_app_runtime
  WITH CHECK (tenant_id=platform.current_tenant_id() AND platform.matches_company_scope(company_id)
    AND platform.current_scope_level() IN ('company','tenant'));
CREATE POLICY account_groups_update ON accounting.account_groups FOR UPDATE TO erp_app_runtime
  USING (tenant_id=platform.current_tenant_id() AND platform.matches_company_scope(company_id)
    AND platform.current_scope_level() IN ('company','tenant'))
  WITH CHECK (tenant_id=platform.current_tenant_id() AND platform.matches_company_scope(company_id)
    AND platform.current_scope_level() IN ('company','tenant'));
REVOKE ALL ON accounting.account_groups FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON accounting.account_groups TO erp_app_runtime;

CREATE FUNCTION accounting.check_account_group_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND (
    (NEW.id, NEW.tenant_id, NEW.company_id, NEW.classification, NEW.parent_id)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.company_id, OLD.classification, OLD.parent_id)
    OR OLD.status='deleted'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.parent_id IS NOT NULL AND NEW.status='active'
    AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status)
    AND NOT EXISTS (
      SELECT 1 FROM accounting.account_groups p
      WHERE (p.tenant_id,p.company_id,p.id,p.classification)=
        (NEW.tenant_id,NEW.company_id,NEW.parent_id,NEW.classification)
        AND p.parent_id IS NULL AND p.status='active'
    )
  THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_PARENT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND NEW.status<>'active' THEN
    RAISE EXCEPTION 'New groups must be active' USING ERRCODE='23514';
  END IF;
  IF NEW.status='deleted' AND (
    EXISTS (
      SELECT 1 FROM accounting.account_groups child
      WHERE (child.tenant_id,child.company_id,child.parent_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
        AND child.status<>'deleted'
    ) OR EXISTS (
      SELECT 1 FROM accounting.accounts a
      WHERE (a.tenant_id,a.company_id,a.account_group_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
    )
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_IN_USE' USING ERRCODE='23514';
  END IF;
  IF NEW.status<>'deleted' AND EXISTS (
    SELECT 1 FROM accounting.account_groups g
    WHERE (g.tenant_id,g.company_id,g.classification)=(NEW.tenant_id,NEW.company_id,NEW.classification)
      AND g.parent_id IS NOT DISTINCT FROM NEW.parent_id AND lower(g.name)=lower(NEW.name)
      AND g.id<>NEW.id AND g.status<>'deleted'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_DUPLICATE' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION accounting.check_account_group_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.account_group_id IS NULL OR (TG_OP='UPDATE'
    AND (NEW.account_group_id, NEW.classification) IS NOT DISTINCT FROM (OLD.account_group_id, OLD.classification))
  THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM accounting.account_groups g
    LEFT JOIN accounting.account_groups p
      ON (p.tenant_id,p.company_id,p.id,p.classification)=(g.tenant_id,g.company_id,g.parent_id,g.classification)
    WHERE (g.tenant_id,g.company_id,g.id,g.classification)=
      (NEW.tenant_id,NEW.company_id,NEW.account_group_id,NEW.classification)
      AND g.status='active' AND (g.parent_id IS NULL OR p.status='active')
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_NOT_ASSIGNABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION accounting.check_account_group_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION accounting.check_account_group_assignment() FROM PUBLIC;
CREATE TRIGGER trg_account_groups_lock_company_coa BEFORE INSERT OR UPDATE ON accounting.account_groups
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.lock_company_configuration_write('accounting_coa');
CREATE TRIGGER trg_account_groups_validate BEFORE INSERT OR UPDATE ON accounting.account_groups
  FOR EACH ROW EXECUTE FUNCTION accounting.check_account_group_write();
CREATE TRIGGER trg_accounts_check_group_assignment
  BEFORE INSERT OR UPDATE OF account_group_id, classification ON accounting.accounts
  FOR EACH ROW EXECUTE FUNCTION accounting.check_account_group_assignment();
