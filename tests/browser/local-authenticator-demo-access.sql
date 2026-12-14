-- Used only by the synthetic localhost authenticator workspace.
DO $$
DECLARE
  demo_tenant CONSTANT uuid := '01937000-0000-7000-8000-000000000001';
  demo_role_code CONSTANT text := 'workspace_demo_administrator';
  demo_user uuid;
  demo_role uuid;
  assignment uuid;
BEGIN
  IF current_database() <> 'erp_phase07_browser' THEN
    RAISE EXCEPTION 'Demo access requires the disposable browser database';
  END IF;

  SELECT u.id INTO STRICT demo_user
    FROM config.workspace_authenticator_settings s
    JOIN platform.tenants t ON t.id = s.tenant_id
    JOIN platform.users u ON u.id = s.administrator_id
    JOIN platform.tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = u.id
    WHERE s.tenant_id = demo_tenant AND t.code = 'alpha-travel-demo'
      AND u.primary_email = 'administrator@workspace.example.invalid'
      AND u.status = 'active' AND NOT u.is_platform_admin AND m.status = 'active'
    FOR UPDATE OF s;

  INSERT INTO platform.roles (id, tenant_id, code, name, scope_level, is_system, updated_at)
    VALUES (accounting.journal_uuid_v7(), demo_tenant, demo_role_code,
      'Local workspace administrator', 'tenant', false, now())
    ON CONFLICT (tenant_id, code) DO NOTHING;

  SELECT id INTO STRICT demo_role FROM platform.roles
    WHERE tenant_id = demo_tenant AND code = demo_role_code
      AND scope_level = 'tenant' AND NOT is_system AND status = 'active';

  IF EXISTS (
    SELECT 1 FROM platform.role_assignments
    WHERE role_id = demo_role AND (user_id <> demo_user OR scope_level <> 'tenant')
  ) THEN
    RAISE EXCEPTION 'Unexpected assignment for the localhost demo role';
  END IF;

  INSERT INTO platform.role_permissions (role_id, permission_id)
    SELECT demo_role, id FROM platform.permissions
      WHERE is_implemented AND scope_level <> 'platform'
    ON CONFLICT DO NOTHING;

  INSERT INTO platform.role_assignments (id, tenant_id, user_id, role_id, scope_level, updated_at)
    SELECT accounting.journal_uuid_v7(), demo_tenant, demo_user, demo_role, 'tenant', now()
    WHERE NOT EXISTS (
      SELECT 1 FROM platform.role_assignments
      WHERE role_id = demo_role AND user_id = demo_user AND status = 'active'
    )
    RETURNING id INTO assignment;

  IF assignment IS NOT NULL THEN
    INSERT INTO audit.security_events
      (id, tenant_id, actor_subject, target_type, target_id, action, outcome, correlation_id, metadata)
      VALUES (accounting.journal_uuid_v7(), demo_tenant, 'database:' || session_user, 'role_assignment',
        assignment::text, 'demo.workspace_access.granted', 'success', 'localhost-demo-access',
        jsonb_build_object('userId', demo_user, 'roleCode', demo_role_code));
  END IF;
END $$;
