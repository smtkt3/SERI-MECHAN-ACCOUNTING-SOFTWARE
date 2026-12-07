-- One-time owner operation on the isolated local HQ database.
-- The caller verifies the ERP identity and runs this in the installation transaction.
DO $$
DECLARE
  hq_tenant CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000001';
  hq_company CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000002';
  admin_id CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000004';
  workspace_role CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000013';
  role_code CONSTANT text := 'hq_travel_workspace';
  requested CONSTANT text[] := ARRAY[
    'accounting.ledger.read',
    'travel.master.read',
    'travel.reporting.read',
    'travel.ticketing.collect',
    'travel.ticketing.cost',
    'travel.ticketing.read',
    'travel.ticketing.supervise_sales'
  ];
  inbox_permission CONSTANT text := 'operations.exceptions.read';
  desired_permissions text[];
  previous_permissions text[];
  missing_permissions text[];
  assignment_id uuid;
  role_exists boolean;
  inserted_count integer;
BEGIN
  IF current_database() <> 'seri_hq' OR session_user <> 'erp_migrator' THEN
    RAISE EXCEPTION 'The local HQ installation owner is required';
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id', hq_tenant::text, true);
  IF NOT EXISTS (
    SELECT 1 FROM platform.companies WHERE (tenant_id,id)=(hq_tenant,hq_company)
      AND legal_name='Seri Mechan Travel' AND status='active'
  ) OR NOT EXISTS (
    SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(hq_tenant,hq_company,'019b0aaa-3000-7000-8000-000000000003')
      AND code='HQ' AND status='active'
  ) THEN
    RAISE EXCEPTION 'Seri Mechan Travel HQ identity mismatch';
  END IF;

  SELECT array_agg(code ORDER BY code) INTO desired_permissions
    FROM unnest(array_append(requested,inbox_permission)) AS permissions(code);
  SELECT EXISTS (SELECT 1 FROM platform.roles r WHERE r.id=workspace_role OR (r.tenant_id=hq_tenant AND r.code=role_code))
    INTO role_exists;
  IF role_exists THEN
    -- Extend only the original, active HQ assignment. A revoked grant stays revoked.
    SELECT a.id INTO assignment_id FROM platform.roles r
    JOIN platform.role_assignments a ON a.role_id=r.id
    WHERE (r.id,r.tenant_id,r.code)=(workspace_role,hq_tenant,role_code)
      AND r.scope_level='company' AND NOT r.is_system AND r.status='active'
      AND (a.tenant_id,a.company_id,a.user_id)=(hq_tenant,hq_company,admin_id)
      AND a.scope_level='company' AND a.status='active' AND a.expires_at IS NULL;
    IF NOT FOUND OR EXISTS (
      SELECT 1 FROM platform.role_assignments a WHERE a.role_id=workspace_role AND a.status='active'
        AND a.id<>assignment_id
    ) THEN
      RAISE EXCEPTION 'Existing HQ travel role or assignment needs owner review';
    END IF;
    SELECT array_agg(p.code::text ORDER BY p.code) INTO previous_permissions
      FROM platform.role_permissions rp JOIN platform.permissions p ON p.id=rp.permission_id
      WHERE rp.role_id=workspace_role;
    IF previous_permissions=desired_permissions THEN RETURN; END IF;
    IF previous_permissions IS DISTINCT FROM requested THEN
      RAISE EXCEPTION 'Existing HQ role permissions need owner review';
    END IF;
  END IF;
  missing_permissions := CASE WHEN role_exists THEN ARRAY[inbox_permission] ELSE desired_permissions END;

  -- These INSERT policies are visible only within this transaction. The application
  -- cannot use them and the transaction drops them before commit.
  CREATE POLICY hq_workspace_install_role ON platform.roles FOR INSERT TO erp_migrator
    WITH CHECK (current_database()='seri_hq' AND tenant_id='019b0aaa-3000-7000-8000-000000000001'
      AND id='019b0aaa-3000-7000-8000-000000000013' AND code='hq_travel_workspace'
      AND scope_level='company' AND NOT is_system AND status='active');
  CREATE POLICY hq_workspace_install_permissions ON platform.role_permissions FOR INSERT TO erp_migrator
    WITH CHECK (current_database()='seri_hq' AND role_id='019b0aaa-3000-7000-8000-000000000013'
      AND EXISTS (SELECT 1 FROM platform.permissions p WHERE p.id=permission_id AND p.is_implemented
        AND p.code IN ('accounting.ledger.read', 'operations.exceptions.read', 'travel.master.read', 'travel.reporting.read',
          'travel.ticketing.collect', 'travel.ticketing.cost', 'travel.ticketing.read',
          'travel.ticketing.supervise_sales')));

  IF NOT role_exists THEN
    INSERT INTO platform.roles (id,tenant_id,code,name,scope_level,is_system,status,updated_at)
      VALUES (workspace_role,hq_tenant,role_code,'HQ Travel Workspace','company',false,'active',now());
    assignment_id := accounting.journal_uuid_v7();
    INSERT INTO platform.role_assignments (id,tenant_id,company_id,user_id,role_id,scope_level,status,updated_at)
      VALUES (assignment_id,hq_tenant,hq_company,admin_id,workspace_role,'company','active',now());
  END IF;
  INSERT INTO platform.role_permissions (role_id,permission_id)
    SELECT workspace_role,p.id FROM platform.permissions p WHERE p.code=ANY(missing_permissions) AND p.is_implemented;
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  IF inserted_count <> cardinality(missing_permissions) THEN
    RAISE EXCEPTION 'HQ travel permission catalogue is incomplete';
  END IF;
  INSERT INTO audit.security_events
    (id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,reason,metadata)
    VALUES (accounting.journal_uuid_v7(),hq_tenant,hq_company,'database:'||session_user,'role_assignment',
      assignment_id::text,CASE WHEN role_exists THEN 'hq.travel_workspace.expanded' ELSE 'hq.travel_workspace.granted' END,
      'success','hq-travel-workspace',
      'Installation owner authorised read access to the HQ workspace',
      jsonb_build_object('userId',admin_id,'scope','company','roleCode',role_code,
        'permissions',to_jsonb(desired_permissions),'added',to_jsonb(missing_permissions)));

  DROP POLICY hq_workspace_install_permissions ON platform.role_permissions;
  DROP POLICY hq_workspace_install_role ON platform.roles;
END $$;
