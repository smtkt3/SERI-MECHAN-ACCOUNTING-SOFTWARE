-- ADR-043. Testcontainers only, run once after the complete migration history,
-- BEFORE bootstrap of the synthetic operator. Never part of Prisma deployment.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $install$
DECLARE
  db_oid oid := (SELECT oid FROM pg_database WHERE datname=current_database());
BEGIN
  IF current_database() <> 'seri_edition_rehearsal'
    OR current_user <> 'erp_migrator' OR session_user <> 'erp_migrator'
    OR current_setting('app.install_edition_rehearsal',true) IS DISTINCT FROM 'disposable'
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname IN ('auth','storage'))
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon','authenticated','supabase_admin'))
    OR to_regprocedure('platform.edition_rehearsal_enabled(text,text)') IS NOT NULL
    THEN RAISE EXCEPTION 'DISPOSABLE_REHEARSAL_REQUIRED' USING ERRCODE='42501'; END IF;
  -- Require an unused instance. The policy is removed within the transaction.
  CREATE POLICY rehearsal_preflight ON platform.tenants FOR SELECT TO erp_migrator USING (true);
  IF EXISTS (SELECT 1 FROM platform.tenants)
    THEN RAISE EXCEPTION 'EMPTY_REHEARSAL_REQUIRED' USING ERRCODE='42501'; END IF;
  DROP POLICY rehearsal_preflight ON platform.tenants;
  EXECUTE format($sql$
    CREATE FUNCTION platform.edition_rehearsal_database() RETURNS boolean
    LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $f$
      SELECT current_database()='seri_edition_rehearsal'
        AND EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND oid=%s)
    $f$ $sql$,db_oid);
END $install$;
REVOKE ALL ON FUNCTION platform.edition_rehearsal_database() FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION platform.edition_rehearsal_enabled(subject text, assurance text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  op constant uuid := '019b4a00-0faa-7000-8000-000000000068';
  principal jsonb;
  prior text:=current_setting('app.internal_privileged_tenant_id',true);
  ok boolean;
BEGIN
  IF NOT platform.edition_rehearsal_database() OR assurance IS DISTINCT FROM 'aal2'
     OR subject IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'tenant'
     OR platform.current_tenant_id() IS DISTINCT FROM op OR platform.current_actor_id() IS NULL
    THEN RETURN false; END IF;
  principal:=platform.resolve_user_memberships('supabase',subject);
  PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
  ok:=(principal->'user'->>'id')::uuid=platform.current_actor_id()
    AND principal->'user' @> '{"primaryEmail":"operator@edition.example.invalid","isPlatformAdmin":true,"status":"active","identityStatus":"active"}'
    AND EXISTS (SELECT FROM platform.tenants WHERE id=op AND code='edition-test-operator' AND status='active')
    AND EXISTS (SELECT FROM jsonb_array_elements(principal->'roleAssignments') r WHERE r->>'tenantId'=op::text
      AND r->>'roleCode'='platform_super_admin' AND r->>'scopeLevel'='platform' AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.manage')
    AND EXISTS (SELECT FROM jsonb_array_elements(principal->'tenantMemberships') m WHERE m->>'tenantId'=op::text
      AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active');
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  RETURN ok IS TRUE;
END $$;
REVOKE ALL ON FUNCTION platform.edition_rehearsal_enabled(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.edition_rehearsal_enabled(text,text) TO erp_app_runtime;

-- Only the legal company's dates use its zone. Pricing, cash received and
-- commercial month boundaries remain in the operator's MYR/Kuala Lumpur context.
CREATE FUNCTION platform.edition_rehearsal_day(profile jsonb, at_time timestamptz DEFAULT statement_timestamp())
RETURNS date LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT (at_time AT TIME ZONE (CASE profile->>'edition' WHEN 'BD' THEN 'Asia/Dhaka' WHEN 'MY' THEN 'Asia/Kuala_Lumpur' END))::date
$$;
REVOKE ALL ON FUNCTION platform.edition_rehearsal_day(jsonb,timestamptz) FROM PUBLIC,erp_app_runtime;

ALTER TABLE platform.subscriptions DROP CONSTRAINT ck_subscription_edition;
ALTER TABLE platform.subscriptions ADD CONSTRAINT ck_subscription_edition CHECK (
  jsonb_typeof(profile)='object' AND profile ? 'edition' AND (profile->>'edition' IN ('MY','BD')) IS TRUE
  AND operator_id='019b4a00-0faa-7000-8000-000000000068'
  AND ((profile->>'email') ~ '^[a-zA-Z0-9._+-]+@example[.]invalid$') IS TRUE
  AND coalesce(nullif(profile->>'contactEmail',''),'test@example.invalid') ~ '^[a-zA-Z0-9._+-]+@example[.]invalid$'
  AND coalesce(nullif(profile->>'billingEmail',''),'test@example.invalid') ~ '^[a-zA-Z0-9._+-]+@example[.]invalid$'
  AND coalesce(profile->>'pendingEmail','test@example.invalid') ~ '^[a-zA-Z0-9._+-]+@example[.]invalid$'
);
CREATE FUNCTION platform.guard_rehearsal_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT platform.edition_rehearsal_database() THEN RAISE insufficient_privilege; END IF;
  IF TG_OP='INSERT' THEN
    NEW.created:=platform.edition_rehearsal_day(NEW.profile);
  ELSIF (NEW.profile->>'edition', NEW.tenant_id, NEW.company_id)
         IS DISTINCT FROM (OLD.profile->>'edition', OLD.tenant_id, OLD.company_id) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_EDITION_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.guard_rehearsal_subscription() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER guard_rehearsal_subscription BEFORE INSERT OR UPDATE ON platform.subscriptions
 FOR EACH ROW EXECUTE FUNCTION platform.guard_rehearsal_subscription();

CREATE OR REPLACE FUNCTION platform.bind_subscriber_edition() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE prior text:=current_setting('app.internal_privileged_tenant_id',true);
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
  INSERT INTO platform.company_editions (id,tenant_id,company_id,edition)
    VALUES (accounting.journal_uuid_v7(),NEW.tenant_id,NEW.company_id,NEW.profile->>'edition');
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION platform.subscription_access() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s platform.subscriptions; prior text:=current_setting('app.internal_privileged_tenant_id',true); d date;
BEGIN
  IF NOT platform.edition_rehearsal_database() OR platform.current_tenant_id() IS NULL THEN RETURN 'blocked'; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',platform.current_tenant_id()::text,true);
  SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=platform.current_tenant_id();
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  d:=platform.edition_rehearsal_day(s.profile);
  RETURN CASE WHEN platform.current_tenant_id()='019b4a00-0faa-7000-8000-000000000068' THEN 'active'
    WHEN s.tenant_id IS NULL OR d IS NULL OR s.suspended OR d<s.starts OR platform.subscription_staff_blocked(s) THEN 'blocked'
    WHEN d>s.ends+CASE WHEN s.trial THEN 0 ELSE coalesce((s.profile->>'graceDays')::integer,0) END THEN 'read' ELSE 'active' END;
END $$;

-- Exercise the real console's existing identity checks, idempotency, locks, audit,
-- versioning and invitations. Fail atomically on any changed source fragment.
DO $adapt$
DECLARE
  src text:=replace(pg_get_functiondef('platform.subscription_console(text,text,uuid,text,jsonb,uuid)'::regprocedure),E'\r\n',E'\n');
  patch record;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ($old$my_permissions CONSTANT text[]$old$,
     $new$country text := coalesce(cmd->>'edition','MY');
  business_zone text;
  my_permissions text[]$new$),
    ($old$auth:=platform.resolve_user_memberships('supabase',subject);$old$,
     $new$IF platform.edition_rehearsal_enabled(subject,assurance) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  auth:=platform.resolve_user_memberships('supabase',subject);$new$),
    ($old$jsonb_build_object('today',d,$old$,
     $new$jsonb_build_object('today',d,'dhakaToday',platform.edition_rehearsal_day('{"edition":"BD"}'::jsonb),$new$),
    ($old$starts>d$old$,$new$starts>platform.edition_rehearsal_day(profile)$new$),
    ($old$ends<d$old$,$new$ends<platform.edition_rehearsal_day(profile)$new$),
    ($old$starts<=d$old$,$new$starts<=platform.edition_rehearsal_day(profile)$new$),
    ($old$ends BETWEEN d AND d+30$old$,$new$ends BETWEEN platform.edition_rehearsal_day(profile) AND platform.edition_rehearsal_day(profile)+30$new$),
    ($old$ends BETWEEN d AND d+reminder$old$,$new$ends BETWEEN platform.edition_rehearsal_day(profile) AND platform.edition_rehearsal_day(profile)+reminder$new$),
    ($old$d BETWEEN starts AND ends$old$,$new$platform.edition_rehearsal_day(profile) BETWEEN starts AND ends$new$),
    ($old$'edition','MY','id',b.tenant_id$old$,$new$'edition',b.profile->>'edition','id',b.tenant_id$new$),
    ($old$label:=s.profile->>'name';$old$,
     $new$label:=s.profile->>'name';
    country:=s.profile->>'edition';
    d:=platform.edition_rehearsal_day(s.profile);$new$),
    ($old$IF coalesce(cmd->>'edition','MY')<>'MY'$old$,
     $new$business_zone:=CASE country WHEN 'MY' THEN 'Asia/Kuala_Lumpur' WHEN 'BD' THEN 'Asia/Dhaka' END;
    IF business_zone IS NULL OR (cmd ? 'edition' AND cmd->>'edition' IS NULL)$new$),
    ($old$'edition','MY','branchName'$old$,$new$'edition',country,'branchName'$new$),
    ($old$label,'Asia/Kuala_Lumpur',now()$old$,$new$label,business_zone,now()$new$),
    ($old$'MYR','Asia/Kuala_Lumpur',now()$old$,
     $new$CASE country WHEN 'BD' THEN 'BDT' ELSE 'MYR' END,business_zone,now()$new$),
    ($old$ops_role:=accounting.journal_uuid_v7();$old$,
     $new$IF country='BD' THEN
        my_permissions:=ARRAY['platform.company.read','platform.branch.read','travel.master.read',
          'travel.master.manage','travel.reporting.read','travel.ticketing.read'];
      END IF;
      ops_role:=accounting.journal_uuid_v7();$new$),
    ($old$'Malaysian accounting administrator'$old$,
     $new$CASE country WHEN 'BD' THEN 'BD rehearsal directory and reports' ELSE 'Malaysian accounting administrator' END$new$),
    ($old$pr.scope_level='company'$old$,
     $new$(pr.scope_level='company' OR (country='BD' AND pr.scope_level='branch'))$new$),
    ($old$Incomplete Malaysian subscriber permission catalogue$old$,$new$Incomplete subscriber permission catalogue$new$),
    ($old$(r.is_system AND r.code='company_admin')$old$,$new$(country='MY' AND r.is_system AND r.code='company_admin')$new$),
    ($old$IF affected<>2 THEN$old$,$new$IF affected<>(CASE country WHEN 'BD' THEN 1 ELSE 2 END) THEN$new$),
    ($old$'baseRole','company_admin','additionalPermissions'$old$,
     $new$'baseRole',CASE country WHEN 'MY' THEN 'company_admin' END,'edition',country,'additionalPermissions'$new$)
  ) AS edits(needle,replacement) LOOP
    IF strpos(src,patch.needle)=0 THEN RAISE EXCEPTION 'REHEARSAL_CONSOLE_VERSION_MISMATCH: %',patch.needle; END IF;
    src:=replace(src,patch.needle,patch.replacement);
  END LOOP;
  EXECUTE src;
END $adapt$;
COMMIT;
