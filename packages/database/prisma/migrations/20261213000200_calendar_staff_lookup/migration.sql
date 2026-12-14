BEGIN;
CREATE OR REPLACE FUNCTION business.calendar_staff(t uuid,c uuid,actor uuid)
RETURNS TABLE(id uuid,name text,email text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  old_tenant text:=current_setting('app.internal_privileged_tenant_id',true);
  old_user text:=current_setting('app.current_auth_user_id',true);
  member uuid;
  members uuid[];
  display text;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS DISTINCT FROM platform.current_actor_id() THEN RETURN; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
  SELECT array_agg(cm.user_id) INTO members
    FROM platform.company_memberships cm WHERE (cm.tenant_id,cm.company_id,cm.status)=(t,c,'active');
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_tenant,''),true);
  FOREACH member IN ARRAY coalesce(members,ARRAY[]::uuid[]) LOOP
    display:=business.exception_staff(t,c,member,ARRAY['platform.company.read']);
    IF display IS NOT NULL THEN
      PERFORM set_config('app.current_auth_user_id',member::text,true);
      RETURN QUERY SELECT u.id,display,u.primary_email::text FROM platform.users u WHERE u.id=member AND u.status='active';
    END IF;
  END LOOP;
  PERFORM set_config('app.current_auth_user_id',coalesce(old_user,''),true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_tenant,''),true);
  PERFORM set_config('app.current_auth_user_id',coalesce(old_user,''),true);
  RAISE;
END $$;
COMMIT;
