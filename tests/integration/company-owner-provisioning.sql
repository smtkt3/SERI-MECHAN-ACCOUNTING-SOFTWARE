-- The disposable cluster retains its synthetic operator. The subscription rolls back.
-- Real PostgreSQL reservation and account activation on disposable DBs only.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser') THEN RAISE EXCEPTION 'Offline copy required'; END IF;
END $$;

ROLLBACK;
SELECT gen_random_uuid() AS op,gen_random_uuid() AS usr,gen_random_uuid()::text AS ss \gset
\connect - erp_migrator
BEGIN;
SELECT platform.bootstrap_upsert_tenant_hierarchy(:'op','qa-'||left(:'op',12),'Test Operator','Asia/Kuala_Lumpur','[]'::jsonb);
SELECT platform.bootstrap_upsert_user_access(:'usr','Test Operator',:'usr'||'@owner.example.invalid',true,'supabase',:'ss',:'op',null,null,'platform_super_admin','platform',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
COMMIT;
\connect - postgres
BEGIN;
SET LOCAL app.current_tenant_id=:'op';
SET LOCAL app.current_actor_id=:'usr';
SET LOCAL app.current_scope_level='tenant';
SET LOCAL test.ss=:'ss';
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE ss text:=current_setting('test.ss'); cmd jsonb; res jsonb; t uuid; subject uuid:=gen_random_uuid();
BEGIN
 cmd:='{"action":"plan","name":"Agency","monthly":"149.00","yearly":"1490.00","version":0,"seats":1,"branches":1,"storageMiB":3}';
 res:=platform.subscription_console(ss,'aal2',gen_random_uuid(),cmd::text,cmd,null);
 IF res?'error' THEN RAISE EXCEPTION 'plan %',res->>'error'; END IF;
 cmd:='{"action":"create","code":"test-master","name":"Test Master","owner":"Test Owner","email":"master@example.invalid","phone":"","edition":"MY","branchName":"HQ","country":"Malaysia","registration":"","plan":"Agency","cycle":"Monthly","price":"149.00","trial":false,"start":"2025-01-01","end":"2099-01-01","seats":1,"branches":1,"storageMiB":3}';
 res:=platform.subscription_console(ss,'aal2',gen_random_uuid(),cmd::text,cmd,null);
 t:=(res->>'id')::uuid; IF t IS NULL THEN RAISE EXCEPTION 'create %',res->>'error'; END IF;
 cmd:=jsonb_build_object('action','invite','id',t,'version',1);
 res:=platform.subscription_console(ss,'aal2',gen_random_uuid(),cmd::text,cmd,subject);
 IF res?'error' THEN RAISE EXCEPTION 'invite %',res->>'error'; END IF;
 PERFORM set_config('test.company_tenant',t::text,true),set_config('test.master',subject::text,true);
END $$;
RESET ROLE;
DO $$
DECLARE t uuid:=current_setting('test.company_tenant')::uuid; subject text:=current_setting('test.master'); c uuid; u uuid; data jsonb;
BEGIN
 SELECT company_id INTO STRICT c FROM platform.subscriptions WHERE tenant_id=t;
 u:=platform.company_owner(t,c);
 IF u IS NULL OR (platform.subscriber_capacity(t,c,false)->>'staff')::int<>0 THEN RAISE EXCEPTION 'not owned'; END IF;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_actor_id',u::text,true),set_config('app.current_company_id',c::text,true),set_config('app.current_scope_level','company',true);
 data:=finance.approval_settings(subject,'aal2');
 IF data#>>'{ownership,isOwner}' IS DISTINCT FROM 'true' OR data#>>'{ownership,seats}' IS DISTINCT FROM '1'
 OR NOT accounting.workflow_actor_has(t,c,u,subject,'identity.user.invite') OR NOT accounting.workflow_actor_has(t,c,u,subject,'identity.role.assign')
 THEN RAISE EXCEPTION 'missing company ownership or staff access'; END IF;
END $$;
ROLLBACK;
\echo Super Admin create, verified provider identity, owner rights, seat allowance and company controls passed
