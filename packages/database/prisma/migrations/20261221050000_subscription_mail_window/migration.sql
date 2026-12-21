BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Only the verified active subscriber owner can see their own term and billing
-- event identifiers. No address, payment details, amounts, references or text.
CREATE FUNCTION integration.subscription_mail_window(subject text, since_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  was_scope text := current_setting('app.internal_privileged_tenant_id',true);
  s platform.subscriptions;
  answer jsonb;
BEGIN
  IF since_at IS NULL OR tenant IS NULL OR company IS NULL OR subject IS NULL
     OR platform.current_actor_id() IS NULL
     OR platform.current_scope_level() IS DISTINCT FROM 'company'
     OR (platform.subscriber_portal(subject)->>'owner') IS DISTINCT FROM 'true'
    THEN RAISE insufficient_privilege; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',tenant::text,true);
  SELECT * INTO STRICT s FROM platform.subscriptions
  WHERE tenant_id=tenant AND company_id=company AND owner_subject::text=subject AND NOT suspended;
  PERFORM set_config('app.internal_privileged_tenant_id',s.operator_id::text,true);
  SELECT jsonb_build_object('ends',to_char(s.ends,'YYYY-MM-DD'),'trial',s.trial,
    'events',coalesce(jsonb_agg(jsonb_build_object('id',e.id,'action',e.action)
      ORDER BY e.occurred,e.id),'[]'::jsonb))
    INTO answer FROM platform.subscription_events e
    WHERE e.operator_id=s.operator_id AND e.tenant_id=tenant
      AND e.occurred>=greatest(since_at,statement_timestamp()-interval '7 days')
      AND e.occurred<=statement_timestamp()
      AND e.action IN ('payment','terms','renew');
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(was_scope,''),true);
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION integration.subscription_mail_window(text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration.subscription_mail_window(text,timestamptz) TO erp_app_runtime;
COMMIT;
