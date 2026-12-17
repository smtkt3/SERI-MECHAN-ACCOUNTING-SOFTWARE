BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- Resolve only a member of the gateway's verified agency. Keep the RLS
-- identity binding local to this lookup, even when a name is unavailable.
CREATE FUNCTION platform.subscription_member_name(member_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,platform AS $$
DECLARE prior text:=current_setting('app.current_auth_user_id',true); result text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships
    WHERE tenant_id=platform.internal_privileged_tenant_id() AND user_id=member_id) THEN RETURN NULL; END IF;
  PERFORM set_config('app.current_auth_user_id',member_id::text,true);
  SELECT display_name INTO result FROM platform.users WHERE id=member_id;
  PERFORM set_config('app.current_auth_user_id',coalesce(prior,''),true);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION platform.subscription_member_name(uuid) FROM PUBLIC,erp_app_runtime;

-- Access holds are overlays, never changes to user identities or memberships.
-- Resolve the owner from the provider binding, not an email or an operator input.
CREATE FUNCTION platform.subscription_staff_blocked(s platform.subscriptions) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,platform AS $$
 SELECT CASE
   WHEN (s.profile->'accessControl'->'holds') ? platform.current_actor_id()::text THEN true
   WHEN s.profile->'accessControl'->>'staffPaused'='true' THEN
     platform.current_actor_id() IS NULL OR platform.current_actor_id() IS DISTINCT FROM
       (platform.resolve_user_memberships('supabase',s.owner_subject::text)->'user'->>'id')::uuid
   ELSE false END
$$;
REVOKE ALL ON FUNCTION platform.subscription_staff_blocked(platform.subscriptions) FROM PUBLIC,erp_app_runtime;

-- The subscriber API can show a specific pause message before intake.
-- The trigger below is authoritative if a pause races with a transfer.
CREATE FUNCTION platform.subscription_uploads_paused() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,platform AS $$
DECLARE prior text:=current_setting('app.internal_privileged_tenant_id',true); paused boolean;
BEGIN
  IF platform.current_tenant_id() IS NULL OR platform.current_company_id() IS NULL OR platform.current_actor_id() IS NULL
     OR platform.current_scope_level() IS DISTINCT FROM 'company' THEN RAISE insufficient_privilege; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',platform.current_tenant_id()::text,true);
  SELECT profile->'accessControl'->>'uploadsPaused'='true' INTO paused FROM platform.subscriptions
    WHERE tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id();
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  RETURN coalesce(paused,false);
END $$;
REVOKE ALL ON FUNCTION platform.subscription_uploads_paused() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_uploads_paused() TO erp_app_runtime;

CREATE FUNCTION platform.subscription_capacity_label(seats integer,branches integer,mib bigint,controls jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT concat(seats,' staff · ',branches,' branches · ',
   CASE WHEN mib IS NULL THEN 'No file limit'
        WHEN round(round(mib::numeric*1048576/1000000000,2)*1000000000/1048576)=mib
          THEN trim_scale(round(mib::numeric*1048576/1000000000,2))::text||' GB'
        ELSE trim_scale(round(mib::numeric*1048576/1000000000,3))::text||' GB' END,
   ' · Uploads ',CASE WHEN controls->>'uploadsPaused'='true' THEN 'paused' ELSE 'enabled' END,
   ' · Staff access ',CASE WHEN controls->>'staffPaused'='true' THEN 'paused' ELSE 'enabled' END)
$$;
REVOKE ALL ON FUNCTION platform.subscription_capacity_label(integer,integer,bigint,jsonb) FROM PUBLIC,erp_app_runtime;

-- Keep the installed gateway's role checks, locked idempotency, audit and
-- provisioning paths. Reject unexpected revisions before installing any change.
DO $upgrade$
DECLARE
  gateway text:=replace(pg_get_functiondef('platform.subscription_console(text,text,uuid,text,jsonb,uuid)'::regprocedure),E'\r\n',E'\n');
  access_fn text:=pg_get_functiondef('platform.subscription_access()'::regprocedure);
  upload_fn text:=pg_get_functiondef('platform.check_subscriber_upload()'::regprocedure);
  patch record;
BEGIN
  IF strpos(access_fn,'s.suspended OR d<s.starts')=0 OR strpos(upload_fn,'IF quota IS NULL OR EXISTS')=0
     OR strpos(gateway,'subscription_capacity_label')<>0 THEN
    RAISE EXCEPTION 'Unexpected subscriber controls baseline';
  END IF;
  EXECUTE replace(access_fn,'s.suspended OR d<s.starts',
    's.suspended OR d<s.starts OR platform.subscription_staff_blocked(s)');
  -- No new attempts, including duplicate digests. Only allow finalization
  -- of transfers already reserved before the operator paused the agency.
  EXECUTE replace(upload_fn,'IF quota IS NULL OR EXISTS',$pause$
  IF account.profile->'accessControl'->>'uploadsPaused'='true' AND
    (TG_TABLE_NAME='bsp_attempts' OR NOT EXISTS (
      SELECT 1 FROM integration.bsp_attempts WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id
       AND digest=NEW.digest AND size=NEW.size AND status='storage-pending'
    )) THEN RAISE EXCEPTION 'SUBSCRIPTION_UPLOADS_PAUSED' USING ERRCODE='23514'; END IF;
  IF quota IS NULL OR EXISTS$pause$);

  FOR patch IN SELECT * FROM (VALUES
    ($old$opts jsonb; page_no integer;$old$,
     $new$controls jsonb; holds jsonb; new_controls jsonb; meter_now jsonb; owner_id uuid;
  member_name text; old_limits text; new_limits text; new_mib bigint;
  opts jsonb; page_no integer;$new$),
    ($old$opts:=cmd->'query';$old$,
     $new$opts:=cmd->'query';
    IF opts->>'view' IN ('capacityHistory','capacityStaff') AND
      (opts->>'target' IS NULL OR assurance<>'aal2') THEN RAISE insufficient_privilege; END IF;$new$),
    ($old$opts->>'filter'='Near capacity'$old$,
     $new$opts->>'filter' IN ('Near capacity','Capacity alerts')$new$),
    ($old$AS near_limit FROM base b$old$,
     $new$AS near_limit,
        coalesce((meter->>'staff')::bigint*10>=seats*8 OR (meter->>'branches')::bigint*10>=branches*8,false) AS near_people,
        coalesce(profile->'accessControl'->>'uploadsPaused'='true'
          OR profile->'accessControl'->>'staffPaused'='true'
          OR profile->'accessControl'->'holds'<>'{}'::jsonb,false) AS has_pause
        FROM base b$new$),
    ($old$WHEN 'Near capacity' THEN b.near_limit$old$,
     $new$WHEN 'Capacity alerts' THEN b.near_limit OR b.near_people
          WHEN 'Paused controls' THEN b.has_pause
          WHEN 'Near capacity' THEN b.near_limit$new$),
    ($old$'near',count(*) FILTER(WHERE near_limit),$old$,
     $new$'near',count(*) FILTER(WHERE near_limit),
        'alerts',count(*) FILTER(WHERE near_limit OR near_people),
        'paused',count(*) FILTER(WHERE has_pause),$new$),
    ($old$WHEN 'billing' THEN e.action='payment'$old$,
     $new$WHEN 'capacityHistory' THEN e.action IN ('capacity','staffAccess','terms','create')
         WHEN 'billing' THEN e.action='payment'$new$),
    -- Limit the private actor-name lookup to the displayed page.
    ($old$u.display_name AS actor$old$,$new$e.actor_id$new$),
    ($old$LEFT JOIN platform.users u ON u.id=e.actor_id$old$,$new$$new$),
    ($old$jsonb_strip_nulls(to_jsonb(h))$old$,
     $new$jsonb_strip_nulls((to_jsonb(h)-'actor_id')||jsonb_build_object('actor',platform.subscription_member_name(h.actor_id)))$new$),
    ($old$IN ('activity','support')$old$,$new$IN ('activity','support','capacityHistory')$new$),
    ($old$(b.profile-'revokedAt')$old$,$new$(b.profile-'revokedAt'-'accessControl')$new$),
    ($old$jsonb_build_object('usage',coalesce(b.meter,$old$,
     $new$jsonb_build_object('usage',jsonb_build_object(
           'uploadsPaused',coalesce((b.profile->'accessControl'->>'uploadsPaused')::boolean,false),
           'staffPaused',coalesce((b.profile->'accessControl'->>'staffPaused')::boolean,false),
           'pausedMembers',(SELECT count(*) FROM jsonb_object_keys(b.profile->'accessControl'->'holds'))
        )||coalesce(b.meter,$new$),
    ($old$INTO res FROM directory;$old$,
     $new$INTO res FROM directory;
    IF opts->>'view'='capacityStaff' THEN
      SELECT * INTO STRICT s FROM platform.subscriptions WHERE operator_id=op AND tenant_id=(opts->>'target')::uuid;
      owner_id:=(platform.resolve_user_memberships('supabase',s.owner_subject::text)->'user'->>'id')::uuid;
      IF s.owner_subject IS NOT NULL AND owner_id IS NULL THEN RAISE insufficient_privilege; END IF;
      PERFORM set_config('app.internal_privileged_tenant_id',s.tenant_id::text,true);
      WITH eligible AS MATERIALIZED (
        SELECT m.user_id AS id,platform.subscription_member_name(m.user_id) AS name,
          coalesce((s.profile->'accessControl'->'holds') ? m.user_id::text,false) AS paused
        FROM platform.tenant_memberships m
        WHERE m.tenant_id=s.tenant_id AND m.status='active' AND m.user_id IS DISTINCT FROM owner_id
          AND (coalesce(opts->>'search','')='' OR strpos(lower(platform.subscription_member_name(m.user_id)),lower(opts->>'search'))>0)
      )
      SELECT res||jsonb_build_object('staffPage',jsonb_build_object('total',count(*),
        'members',coalesce((SELECT jsonb_agg(x ORDER BY paused DESC,name,id) FROM (
          SELECT * FROM eligible ORDER BY paused DESC,name,id LIMIT 20 OFFSET (page_no-1)*20
        ) x),'[]'::jsonb))) INTO res FROM eligible;
      PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
    END IF;$new$),
    ($old$detail:=cmd->>'plan';$old$,
     $new$detail:=(cmd->>'plan')||' · '||platform.subscription_capacity_label((cmd->>'seats')::int,(cmd->>'branches')::int,
       (cmd->>'storageMiB')::bigint,'{}'::jsonb);$new$),
    ($old$ELSIF a='terms' THEN$old$,
     $new$ELSIF a IN ('terms','capacity','staffAccess') THEN
    controls:=coalesce(s.profile->'accessControl','{}'::jsonb);
    IF a<>'terms' AND (assurance<>'aal2' OR coalesce(length(btrim(cmd->>'reason')),0) NOT BETWEEN 1 AND 200)
      THEN RAISE insufficient_privilege; END IF;
    IF a='staffAccess' THEN
      IF jsonb_typeof(cmd->'paused') IS DISTINCT FROM 'boolean' THEN RAISE insufficient_privilege; END IF;
      uid:=(cmd->>'staffId')::uuid;
      owner_id:=(platform.resolve_user_memberships('supabase',s.owner_subject::text)->'user'->>'id')::uuid;
      IF (s.owner_subject IS NOT NULL AND owner_id IS NULL) OR uid IS NOT DISTINCT FROM owner_id THEN RAISE insufficient_privilege; END IF;
      PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
      SELECT platform.subscription_member_name(m.user_id) INTO member_name FROM platform.tenant_memberships m
        WHERE m.tenant_id=target AND m.user_id=uid AND m.status='active';
      IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
      holds:=coalesce(controls->'holds','{}'::jsonb);
      IF holds ? uid::text = (cmd->>'paused')::boolean THEN RETURN '{"error":"Staff access is already in this state."}'; END IF;
      holds:=CASE WHEN (cmd->>'paused')::boolean THEN holds||jsonb_build_object(uid::text,true) ELSE holds-uid::text END;
      UPDATE platform.subscriptions SET profile=profile||jsonb_build_object('accessControl',controls||jsonb_build_object('holds',holds)),
        version=version+1 WHERE tenant_id=target AND operator_id=op;
      detail:=member_name||' · '||CASE WHEN (cmd->>'paused')::boolean THEN 'Individual access paused' ELSE 'Individual hold removed' END||' · '||(cmd->>'reason');
    ELSE
      IF a='capacity' AND (NOT (cmd ?& ARRAY['storageMiB','seats','branches','staffPaused','uploadsPaused'])
         OR jsonb_typeof(cmd->'staffPaused')<>'boolean' OR jsonb_typeof(cmd->'uploadsPaused')<>'boolean')
         THEN RAISE insufficient_privilege; END IF;
      new_mib:=CASE WHEN cmd ? 'storageMiB' THEN (cmd->>'storageMiB')::bigint ELSE (s.profile->>'storageMiB')::bigint END;
      IF new_mib NOT BETWEEN 1 AND 1048576 OR (cmd->>'seats')::int NOT BETWEEN 1 AND 100000
        OR (cmd->>'branches')::int NOT BETWEEN 1 AND 10000 THEN RETURN '{"error":"Invalid capacity limits."}'; END IF;
      meter_now:=platform.subscriber_capacity(target,s.company_id,false);
      IF new_mib*1048576 < (meter_now->>'fileBytes')::bigint+(meter_now->>'reservedBytes')::bigint
        THEN RETURN '{"error":"The file limit cannot be below stored files and pending uploads."}'; END IF;
      IF (cmd->>'seats')::int<(meter_now->>'staff')::int OR (cmd->>'branches')::int<(meter_now->>'branches')::int
        THEN RETURN '{"error":"The selected limits are below current usage."}'; END IF;
      new_controls:=CASE WHEN a='capacity' THEN controls||jsonb_build_object(
        'uploadsPaused',cmd->'uploadsPaused','staffPaused',cmd->'staffPaused') ELSE controls END;
      old_limits:=platform.subscription_capacity_label(s.seats,s.branches,(s.profile->>'storageMiB')::bigint,controls);
      new_limits:=platform.subscription_capacity_label((cmd->>'seats')::int,(cmd->>'branches')::int,new_mib,new_controls);
      IF a='capacity' THEN
        IF old_limits=new_limits THEN RETURN '{"error":"No capacity changes to save."}'; END IF;
        UPDATE platform.subscriptions SET seats=(cmd->>'seats')::int,branches=(cmd->>'branches')::int,
          profile=profile||jsonb_build_object('storageMiB',new_mib,'accessControl',new_controls),version=version+1
          WHERE tenant_id=target AND operator_id=op;
        detail:=old_limits||' → '||new_limits||' · '||(cmd->>'reason');
      ELSE$new$),
    ($old$detail:=(cmd->>'plan')||' · '||(cmd->>'cycle');$old$,
     $new$detail:=(cmd->>'plan')||' · '||(cmd->>'cycle')||
        CASE WHEN old_limits<>new_limits THEN ' · '||old_limits||' → '||new_limits ELSE '' END;
      END IF;
    END IF;$new$),
    ($old$jsonb_build_object('action',a,'assurance',assurance)$old$,
     $new$jsonb_build_object('action',a,'assurance',assurance)||
       CASE WHEN a='staffAccess' THEN jsonb_build_object('staffId',uid,'paused',cmd->'paused') ELSE '{}'::jsonb END$new$)
  ) AS edits(needle,replacement) LOOP
    IF strpos(gateway,patch.needle)=0 THEN RAISE EXCEPTION 'Subscriber gateway mismatch: %',patch.needle; END IF;
    gateway:=replace(gateway,patch.needle,patch.replacement);
  END LOOP;
  EXECUTE gateway;
END $upgrade$;
COMMIT;
