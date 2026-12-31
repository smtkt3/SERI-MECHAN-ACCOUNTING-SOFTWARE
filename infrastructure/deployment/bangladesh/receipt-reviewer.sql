-- Run once, with the local BD installer, after verifying the two voucher reviewers.
-- No shared role grants are changed. Keep the reviewer independent of the maker.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL app.current_scope_level='tenant';
SET LOCAL app.current_tenant_id='019b4a00-0faa-7000-8000-000000004868';
SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:019b4a00-0faa-7000-8001-000000004868',0));
SELECT u.id AS staff, i.subject AS sub
 FROM platform.users u JOIN platform.external_identities i ON i.user_id=u.id AND i.provider='supabase'
 JOIN platform.company_memberships m ON m.user_id=u.id AND m.status='active'
 JOIN platform.role_assignments a ON a.user_id=m.user_id AND a.company_id=m.company_id AND a.status='active'
 JOIN platform.roles r ON r.id=a.role_id AND r.code='bd_voucher_reviewer' AND r.status='active'
 WHERE m.company_id='019b4a00-0faa-7000-8001-000000004868' AND m.tenant_id=platform.current_tenant_id()
 AND u.primary_email='bd-voucher-reviewer-1@bd.serimechan.localhost' \gset
SET LOCAL app.current_actor_id=:'staff';
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:='019b4a00-0faa-7000-8001-000000004868';
 rid uuid; wanted_codes text[]:=ARRAY['travel.ticketing.approve','travel.ticketing.cost','travel.ticketing.read'];
BEGIN
 IF current_database()<>'seri_bd_development' OR NOT EXISTS(SELECT FROM platform.companies
  WHERE tenant_id=t AND id=c AND registration_number='DEV-BD-4868' AND base_currency='BDT' AND timezone='Asia/Dhaka' AND status='active')
 THEN RAISE EXCEPTION 'Local BD development only'; END IF;
 SELECT id INTO rid FROM platform.roles WHERE tenant_id=t AND code='bd_receipt_reviewer' AND NOT is_system AND scope_level='company' AND status='active';
 IF NOT FOUND THEN
   rid:=gen_random_uuid();
   INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at)
   VALUES(rid,t,'bd_receipt_reviewer','BD Ticket Reviewer','company',false,now());
   INSERT INTO platform.role_permissions(role_id,permission_id)
   SELECT rid,id FROM platform.permissions WHERE code=ANY(wanted_codes) AND is_implemented;
 END IF;
 IF (SELECT array_agg(p.code::text ORDER BY p.code) FROM platform.role_permissions rp JOIN platform.permissions p ON p.id=rp.permission_id
 WHERE rp.role_id=rid) IS DISTINCT FROM wanted_codes OR EXISTS(SELECT FROM platform.role_assignments
 WHERE role_id=rid AND status='active' AND (user_id<>platform.current_actor_id() OR company_id IS DISTINCT FROM c))
 THEN RAISE EXCEPTION 'Unexpected reviewer scope'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE erp_migrator;
SET LOCAL app.internal_privileged_tenant_id='019b4a00-0faa-7000-8000-000000004868';
WITH bound AS (
 INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
 SELECT gen_random_uuid(),tenant_id,:'staff',r.id,'company','019b4a00-0faa-7000-8001-000000004868','active',now()
 FROM platform.roles r WHERE tenant_id=platform.current_tenant_id() AND code='bd_receipt_reviewer'
 AND NOT EXISTS (SELECT FROM platform.role_assignments a WHERE a.role_id=r.id AND a.status='active')
 RETURNING tenant_id,company_id,user_id)
INSERT INTO audit.security_events(id,tenant_id,company_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
 SELECT gen_random_uuid(),tenant_id,company_id,user_id,:'sub','user_access',user_id::text,'admin.bootstrap.provisioned','success',
 'local-bd-bootstrap','{"role":"bd_receipt_reviewer","provisionedBy":"local installer"}'::jsonb FROM bound;
RESET ROLE;
DO $$
DECLARE staff record; granted boolean;
BEGIN
 FOR staff IN
  SELECT u.primary_email,u.id,i.subject FROM platform.users u JOIN platform.external_identities i ON i.user_id=u.id AND i.provider='supabase'
    WHERE u.primary_email IN ('bd-voucher-reviewer-1@bd.serimechan.localhost','bd-voucher-reviewer-2@bd.serimechan.localhost')
 LOOP
  FOREACH granted IN ARRAY ARRAY(SELECT accounting.workflow_actor_has(platform.current_tenant_id(),'019b4a00-0faa-7000-8001-000000004868',staff.id,staff.subject,code)
   FROM unnest(ARRAY['travel.ticketing.read','travel.ticketing.approve','travel.ticketing.cost']) code)
  LOOP
   IF granted IS DISTINCT FROM (staff.primary_email LIKE 'bd-voucher-reviewer-1@%') THEN RAISE EXCEPTION 'Reviewer check failed'; END IF;
  END LOOP;
 END LOOP;
END $$;
COMMIT;
