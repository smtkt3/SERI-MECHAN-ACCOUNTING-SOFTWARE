-- Installed only in the separately authenticated HQ owner transaction. No application grants.
CREATE POLICY hq_install_role ON platform.roles FOR INSERT TO erp_migrator
WITH CHECK (current_database()='seri_hq' AND tenant_id='019b0aaa-3000-7000-8000-000000000001'
  AND NOT is_system AND scope_level='company' AND status='active'
  AND (id,code) IN (('019b0aaa-3000-7000-8000-000000000011','hq_fy2026_preparer'),('019b0aaa-3000-7000-8000-000000000012','hq_refund_officer')));

CREATE POLICY hq_install_role_permissions ON platform.role_permissions FOR INSERT TO erp_migrator
WITH CHECK (current_database()='seri_hq' AND EXISTS (SELECT 1 FROM platform.permissions p
  WHERE p.id=permission_id AND p.is_implemented AND ((role_id='019b0aaa-3000-7000-8000-000000000011' AND p.code IN ('platform.company.read','platform.branch.read','accounting.configuration.read','accounting.financial_year.read','accounting.financial_year.manage','accounting.period.read','accounting.period.manage','accounting.posting_config.manage'))
        OR (role_id='019b0aaa-3000-7000-8000-000000000012' AND p.code IN ('platform.company.read','platform.branch.read','accounting.configuration.read','accounting.refund_policy.approve','accounting.account.read')))));

-- Session-private, invoker rights; ordinary application connections cannot use this procedure.
CREATE FUNCTION pg_temp.onboard_hq_staff(staff text, verified_subject uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  t constant uuid := '019b0aaa-3000-7000-8000-000000000001';
  c constant uuid := '019b0aaa-3000-7000-8000-000000000002';
  staff_id uuid; role_id_new uuid; membership uuid; assignment uuid;
  role_code text; title text; capabilities text[]; until_time timestamptz;
  mail text := staff || '@hq.serimechan.localhost';
  n integer;
BEGIN
  IF current_database()<>'seri_hq' OR session_user<>'erp_migrator' OR verified_subject IS NULL THEN
    RAISE EXCEPTION 'Invalid HQ installation owner or identity';
  END IF;
  CASE staff
    WHEN 'preparer' THEN
      staff_id:='019b0aaa-3000-7000-8000-000000000005'; role_id_new:='019b0aaa-3000-7000-8000-000000000011'; role_code:='hq_fy2026_preparer';
      title:='HQ FY2026 Setup Preparer'; until_time:=statement_timestamp()+interval '60 minutes';
      capabilities:=ARRAY['platform.company.read','platform.branch.read','accounting.configuration.read','accounting.financial_year.read','accounting.financial_year.manage','accounting.period.read','accounting.period.manage','accounting.posting_config.manage'];
    WHEN 'checker' THEN
      staff_id:='019b0aaa-3000-7000-8000-000000000006'; role_id_new:='019b0aaa-3000-7000-8000-000000000012'; role_code:='hq_refund_officer';
      title:='HQ Approving Officer (refund policy)';
      capabilities:=ARRAY['platform.company.read','platform.branch.read','accounting.configuration.read','accounting.refund_policy.approve','accounting.account.read'];
    ELSE RAISE EXCEPTION 'Unknown HQ appointment';
  END CASE;

  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
  IF NOT EXISTS (SELECT 1 FROM platform.companies WHERE id=c AND tenant_id=t AND legal_name='Seri Mechan Travel' AND status='active')
    OR NOT EXISTS (SELECT 1 FROM platform.branches WHERE company_id=c AND tenant_id=t AND id='019b0aaa-3000-7000-8000-000000000003' AND code='HQ' AND status='active')
    THEN RAISE EXCEPTION 'HQ identity mismatch'; END IF;
  PERFORM set_config('app.internal_user_provisioning','allowed',true);
  -- Fail closed on replay (including revoked or expired access), collisions and identity rebinding.
  IF EXISTS (SELECT FROM platform.users WHERE id=staff_id OR lower(primary_email)=mail)
     OR EXISTS (SELECT FROM platform.external_identities WHERE provider='supabase' AND subject=verified_subject::text)
     OR EXISTS (SELECT FROM platform.roles WHERE id=role_id_new OR (tenant_id=t AND code=role_code))
     THEN RAISE EXCEPTION 'HQ appointment already exists or conflicts; verify the existing grant'; END IF;

  INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
    VALUES(role_id_new,t,role_code,title,'company',false,'active',now());
  INSERT INTO platform.role_permissions(role_id,permission_id)
    SELECT role_id_new,p.id FROM platform.permissions p WHERE p.code=ANY(capabilities) AND p.is_implemented;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>cardinality(capabilities) THEN RAISE EXCEPTION 'Incomplete permission catalogue'; END IF;
  INSERT INTO platform.users(id,display_name,primary_email,status,is_platform_admin,updated_at)
    VALUES(staff_id,staff,mail,'active',false,now());
  INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
    VALUES(accounting.journal_uuid_v7(),staff_id,'supabase',verified_subject::text,mail,'active',now());
  membership:=accounting.journal_uuid_v7();
  INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at)
    VALUES(membership,t,staff_id,'active',now());
  INSERT INTO platform.company_memberships(id,tenant_id,company_id,tenant_membership_id,user_id,status,updated_at)
    VALUES(accounting.journal_uuid_v7(),t,c,membership,staff_id,'active',now());
  assignment:=accounting.journal_uuid_v7();
  INSERT INTO platform.role_assignments(id,tenant_id,company_id,user_id,role_id,scope_level,status,expires_at,updated_at)
    VALUES(assignment,t,c,staff_id,role_id_new,'company','active',until_time,now());
  INSERT INTO audit.security_events(id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,reason,metadata)
    VALUES(accounting.journal_uuid_v7(),t,c,'database:'||session_user,'role_assignment',assignment::text,
      'hq.finance.onboarded','success','ADR-026','Installation owner approved HQ-only finance setup',
      jsonb_build_object('userId',staff_id,'scope','company','roleCode',role_code,'expiresAt',until_time,'permissions',to_jsonb(capabilities)));
  PERFORM set_config('app.internal_user_provisioning','',true);
  PERFORM set_config('app.internal_privileged_tenant_id','',true);
  RETURN until_time;
END $$;
