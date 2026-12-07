-- Executed only by the authenticated local installation owner after explicit approval.
DO $$
DECLARE
  hq_tenant CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000001';
  hq_company CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000002';
  admin_id CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000004';
  entry_role CONSTANT uuid := '019b0aaa-3000-7000-8000-000000000014';
  entry_role_code CONSTANT text := 'hq_entry_preparer';
  permissions CONSTANT text[] := ARRAY[
    'accounting.account.create',
    'accounting.account.update',
    'accounting.financial_year.manage',
    'accounting.journal.create',
    'accounting.period.manage',
    'travel.master.manage',
    'travel.ticketing.draft'
  ];
  assignment uuid;
  inserted_count integer;
BEGIN
  IF current_database() <> 'seri_hq' OR session_user <> 'erp_migrator' THEN
    RAISE EXCEPTION 'The local HQ installation owner is required';
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id', hq_tenant::text, true);
  -- Serialize with the application's role and membership management transactions.
  PERFORM 1 FROM platform.tenants WHERE id=hq_tenant AND status='active' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM platform.companies WHERE (tenant_id,id)=(hq_tenant,hq_company)
      AND legal_name='Seri Mechan Travel' AND status='active'
  ) OR NOT EXISTS (
    SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(hq_tenant,hq_company,'019b0aaa-3000-7000-8000-000000000003')
      AND code='HQ' AND status='active'
  ) OR NOT EXISTS (
    SELECT 1 FROM platform.company_memberships
      WHERE (tenant_id,company_id,user_id)=(hq_tenant,hq_company,admin_id) AND status='active'
  ) THEN
    RAISE EXCEPTION 'Seri Mechan Travel HQ identity or membership mismatch';
  END IF;

  IF EXISTS (SELECT 1 FROM platform.roles r WHERE r.id=entry_role OR (r.tenant_id=hq_tenant AND r.code=entry_role_code)) THEN
    SELECT a.id INTO assignment FROM platform.roles r
    JOIN platform.role_assignments a ON a.role_id=r.id
    WHERE (r.id,r.tenant_id,r.code)=(entry_role,hq_tenant,entry_role_code)
      AND r.scope_level='company' AND NOT r.is_system AND r.status='active'
      AND (a.tenant_id,a.company_id,a.user_id)=(hq_tenant,hq_company,admin_id)
      AND a.scope_level='company' AND a.status='active' AND a.expires_at IS NULL;
    IF NOT FOUND OR EXISTS (
      SELECT 1 FROM platform.role_assignments a
        WHERE a.role_id=entry_role AND a.status='active' AND a.id<>assignment
    ) OR permissions IS DISTINCT FROM (
      SELECT array_agg(p.code::text ORDER BY p.code)
      FROM platform.role_permissions rp JOIN platform.permissions p ON p.id=rp.permission_id
      WHERE rp.role_id=entry_role
    ) THEN
      RAISE EXCEPTION 'Existing HQ entry assignment needs owner review';
    END IF;
    RETURN;
  END IF;

  -- Restricted to this role and owner. Drop before the surrounding transaction commits.
  CREATE POLICY hq_entry_install_role ON platform.roles FOR INSERT TO erp_migrator
    WITH CHECK (current_database()='seri_hq' AND tenant_id='019b0aaa-3000-7000-8000-000000000001'
      AND id='019b0aaa-3000-7000-8000-000000000014' AND code='hq_entry_preparer'
      AND scope_level='company' AND NOT is_system AND status='active');
  CREATE POLICY hq_entry_install_permissions ON platform.role_permissions FOR INSERT TO erp_migrator
    WITH CHECK (current_database()='seri_hq' AND role_id='019b0aaa-3000-7000-8000-000000000014'
      AND EXISTS (SELECT 1 FROM platform.permissions p WHERE p.id=permission_id AND p.is_implemented
        AND p.scope_level='company' AND p.code IN (
          'accounting.account.create', 'accounting.account.update', 'accounting.financial_year.manage', 'accounting.journal.create', 'accounting.period.manage', 'travel.master.manage', 'travel.ticketing.draft'
        )));

  INSERT INTO platform.roles (id,tenant_id,code,name,scope_level,is_system,status,updated_at)
    VALUES (entry_role,hq_tenant,entry_role_code,'HQ Master Entry and Drafts','company',false,'active',now());
  INSERT INTO platform.role_permissions (role_id,permission_id)
    SELECT entry_role,p.id FROM platform.permissions p
      WHERE p.code=ANY(permissions) AND p.is_implemented AND p.scope_level='company';
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  IF inserted_count <> cardinality(permissions) THEN
    RAISE EXCEPTION 'HQ entry permission catalogue is incomplete';
  END IF;

  assignment := accounting.journal_uuid_v7();
  INSERT INTO platform.role_assignments (id,tenant_id,company_id,user_id,role_id,scope_level,status,updated_at)
    VALUES (assignment,hq_tenant,hq_company,admin_id,entry_role,'company','active',now());
  INSERT INTO audit.security_events
    (id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,reason,metadata)
    VALUES (accounting.journal_uuid_v7(),hq_tenant,hq_company,'database:'||session_user,'role_assignment',
      assignment::text,'hq.entry_access.granted','success','hq-entry-access',
      'Installation owner authorised Master Entry, fiscal calendar setup and ticket draft preparation',
      jsonb_build_object('userId',admin_id,'scope','company','roleCode',entry_role_code,'permissions',to_jsonb(permissions)));

  DROP POLICY hq_entry_install_permissions ON platform.role_permissions;
  DROP POLICY hq_entry_install_role ON platform.roles;
END $$;
