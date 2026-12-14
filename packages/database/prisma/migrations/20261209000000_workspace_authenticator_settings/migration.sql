BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- Local installation provisioning binds the tenant and administrator. No ERP API can create a binding.
CREATE TABLE config.workspace_authenticator_settings (
  tenant_id uuid PRIMARY KEY REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  administrator_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  mode varchar(12) NOT NULL DEFAULT 'on' CHECK (mode IN ('on','selected','off')),
  verify_draft_periods boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (mode='selected' OR verify_draft_periods=(mode='on'))
);
CREATE UNIQUE INDEX workspace_authenticator_single_binding ON config.workspace_authenticator_settings ((true));
ALTER TABLE config.workspace_authenticator_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.workspace_authenticator_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_authenticator_tenant ON config.workspace_authenticator_settings TO erp_migrator
  USING (tenant_id=platform.current_tenant_id() AND platform.current_scope_level() IN ('tenant','company','branch'))
  WITH CHECK (tenant_id=platform.current_tenant_id() AND platform.current_scope_level() IN ('tenant','company','branch'));
REVOKE ALL ON config.workspace_authenticator_settings FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION platform.workspace_authenticator_state()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('mode',s.mode,'verifyDraftPeriods',s.verify_draft_periods,'version',s.version,
    'installationAdministrator',s.administrator_id=platform.current_actor_id())
  FROM config.workspace_authenticator_settings s
  WHERE s.tenant_id=platform.current_tenant_id() AND platform.current_actor_id() IS NOT NULL
$$;

-- Keep the verified assurance value intact. The workspace policy changes the required assurance.
-- Share-lock the binding for the protected transaction so returning to On cannot race that command.
CREATE FUNCTION platform.workspace_assurance_satisfied(assurance text,ordinary_draft boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE settings config.workspace_authenticator_settings%ROWTYPE;
BEGIN
  IF assurance='aal2' THEN RETURN true; END IF;
  IF assurance IS DISTINCT FROM 'aal1' OR platform.current_actor_id() IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO settings FROM config.workspace_authenticator_settings s
    WHERE s.tenant_id=platform.current_tenant_id() FOR SHARE;
  RETURN coalesce(settings.mode='off'
    OR (ordinary_draft AND settings.mode='selected' AND NOT settings.verify_draft_periods),false);
END $$;

CREATE FUNCTION platform.save_workspace_authenticator(subject text,assurance text,expected_version integer,new_mode text,verify_draft boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  current_policy config.workspace_authenticator_settings%ROWTYPE;
  saved config.workspace_authenticator_settings%ROWTYPE;
BEGIN
  IF platform.current_scope_level() IS DISTINCT FROM 'company'
    OR new_mode IS NULL OR new_mode NOT IN ('on','selected','off')
    OR verify_draft IS NULL OR expected_version IS NULL THEN
    RETURN jsonb_build_object('error','INSUFFICIENT_PERMISSIONS');
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  SELECT * INTO current_policy FROM config.workspace_authenticator_settings s
    WHERE s.tenant_id=platform.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR current_policy.administrator_id IS DISTINCT FROM platform.current_actor_id()
    OR accounting.workflow_actor_has(current_policy.tenant_id,platform.current_company_id(),
      current_policy.administrator_id,subject,'identity.role.assign') IS NOT TRUE THEN
    RETURN jsonb_build_object('error','INSUFFICIENT_PERMISSIONS');
  END IF;
  IF assurance IS DISTINCT FROM 'aal2' AND (assurance IS DISTINCT FROM 'aal1' OR current_policy.mode<>'off') THEN
    RETURN jsonb_build_object('error','MFA_ASSURANCE_REQUIRED');
  END IF;
  IF expected_version<>current_policy.version THEN
    RETURN jsonb_build_object('error','AUTHENTICATOR_POLICY_CONFLICT');
  END IF;
  UPDATE config.workspace_authenticator_settings s SET mode=new_mode,
    verify_draft_periods=CASE new_mode WHEN 'on' THEN true WHEN 'off' THEN false ELSE verify_draft END,
    version=s.version+1 WHERE s.tenant_id=current_policy.tenant_id RETURNING * INTO saved;
  RETURN jsonb_build_object(
    'previous',jsonb_build_object('mode',current_policy.mode,'verifyDraftPeriods',current_policy.verify_draft_periods,'version',current_policy.version),
    'current',jsonb_build_object('mode',saved.mode,'verifyDraftPeriods',saved.verify_draft_periods,'version',saved.version));
END $$;

REVOKE ALL ON FUNCTION platform.workspace_authenticator_state(),platform.workspace_assurance_satisfied(text,boolean),
  platform.save_workspace_authenticator(text,text,integer,text,boolean) FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION platform.workspace_authenticator_state(),platform.workspace_assurance_satisfied(text,boolean),
  platform.save_workspace_authenticator(text,text,integer,text,boolean) TO erp_app_runtime;

-- Replace only the scoped assurance predicates in the private write and reconciliation gateways.
-- Their permissions, approval separation, command evidence and existing AAL checks on other tenants remain intact.
DO $migration$
DECLARE
  target record;
  definition text;
  rewritten text;
  changed integer := 0;
  predicate constant text := $regex$(\maal\M|\massurance\M|current_setting\('app\.verified_aal',true\)) IS DISTINCT FROM 'aal2'$regex$;
BEGIN
  FOR target IN
    SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE (n.nspname,p.proname) IN (
        ('accounting','workflow_receipt_check'), ('accounting','post_journal'),
        ('accounting','reconcile_journal'), ('accounting','manage_journal_workflow'),
        ('travel','ticketing_write'), ('travel','ticketing_read_before_branch'), ('travel','ticketing_read'),
        ('travel','assert_ticket_posting'), ('travel','assert_ticket_posting_before_refund'),
        ('travel','ticket_master'), ('travel','party_profile'), ('travel','ticket_refund_rule_draft'),
        ('travel','ticket_refund'), ('assets','asset_draft_register'),
        ('business','exception_edit'), ('business','exception_policy')
      ) AND p.prokind='f' AND p.prosrc ~ predicate
  LOOP
    definition := pg_get_functiondef(target.oid);
    rewritten := regexp_replace(definition,predicate,$replacement$NOT platform.workspace_assurance_satisfied(\1)$replacement$,'g');
    IF definition=rewritten THEN RAISE EXCEPTION 'Authenticator policy gateway was not changed'; END IF;
    EXECUTE rewritten;
    changed := changed+1;
  END LOOP;
  IF changed<>14 THEN RAISE EXCEPTION 'Unexpected scoped authenticator gateway inventory: %',changed; END IF;
END $migration$;

COMMIT;
