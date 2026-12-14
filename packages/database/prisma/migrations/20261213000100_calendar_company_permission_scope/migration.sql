BEGIN;
ALTER FUNCTION business.calendar_access(text,text,jsonb) RENAME TO calendar_access_scoped;
REVOKE ALL ON FUNCTION business.calendar_access_scoped(text,text,jsonb) FROM PUBLIC,erp_app_runtime;
CREATE FUNCTION business.calendar_access(subject text,action text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT accounting.journal_company_scope(platform.current_tenant_id(),platform.current_company_id())
    OR platform.current_actor_id() IS NULL THEN
    RETURN jsonb_build_object('error','CALENDAR_SCOPE');
  END IF;
  -- The permission predicate reads the selected company through its gateway RLS policy.
  PERFORM set_config('app.journal_gateway','on',true);
  RETURN business.calendar_access_scoped(subject,action,args);
END $$;
REVOKE ALL ON FUNCTION business.calendar_access(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.calendar_access(text,text,jsonb) TO erp_app_runtime;
COMMIT;
