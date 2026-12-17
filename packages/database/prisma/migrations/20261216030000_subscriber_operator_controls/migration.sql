BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

-- Provision only a non-system tenant role with the single read permission.
CREATE POLICY console_delegate_insert ON platform.roles FOR INSERT TO erp_migrator
 WITH CHECK (NOT is_system AND tenant_id=platform.internal_privileged_tenant_id() AND code='console_delegate'
   AND scope_level='tenant' AND current_setting('app.internal_user_provisioning',true)='allowed');
CREATE POLICY console_delegate_permission ON platform.role_permissions FOR INSERT TO erp_migrator
 WITH CHECK (permission_id='01937000-0000-7100-8000-000000000001' AND current_setting('app.internal_user_provisioning',true)='allowed'
   AND EXISTS(SELECT FROM platform.roles r WHERE r.id=role_id AND r.tenant_id=platform.internal_privileged_tenant_id()
    AND r.code='console_delegate' AND r.scope_level='tenant' AND NOT r.is_system));
-- Append-only, protected by the existing FORCE RLS and gateway-only grants.
ALTER TABLE platform.subscription_events ADD COLUMN operation jsonb,
 ADD CONSTRAINT ck_console_operation CHECK (
  (operation IS NULL AND action NOT IN ('teamInvite','teamChange','backupEvidence')) OR
  (operation IS NOT NULL AND tenant_id IS NULL AND action IN ('teamInvite','teamChange','backupEvidence'))
 );
CREATE INDEX subscription_team_versions ON platform.subscription_events
 (operator_id,(operation->>'userId'),occurred DESC) WHERE action IN ('teamInvite','teamChange');
CREATE INDEX subscription_backup_dates ON platform.subscription_events
 (operator_id,(operation->>'kind'),(operation->>'completed') DESC) WHERE action='backupEvidence';

DO $install$
DECLARE
 gateway text:=replace(pg_get_functiondef('platform.subscription_console(text,text,uuid,text,jsonb,uuid)'::regprocedure),E'\r\n',E'\n');
 patch record;
BEGIN
 IF strpos(gateway,'settings_revision')=0 OR strpos(gateway,'console_delegate')>0 THEN RAISE EXCEPTION 'Unexpected subscription baseline'; END IF;
 FOR patch IN SELECT * FROM (VALUES
 ($o$opts jsonb; page_no integer;$o$,$n$
  staff_state jsonb; op_record jsonb; op_role text:='Owner'; op_email text; op_name text;
  role_list CONSTANT text[]:=ARRAY['Administrator','Billing manager','Support executive','Technical administrator','Auditor'];
  opts jsonb; page_no integer;$n$),
 ($o$OR NOT (auth->'user' @> '{"isPlatformAdmin":true,"status":"active","identityStatus":"active"}')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(auth->'roleAssignments') r WHERE r->>'tenantId'=op::text
      AND r->>'roleCode'='platform_super_admin' AND r->>'scopeLevel'='platform' AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.manage')$o$,
 $n$OR (auth->'user' @> '{"status":"active","identityStatus":"active"}') IS NOT TRUE$n$),
 ($o$-- ADR-037. Independent$o$,$n$
  -- Preserve the original owner test. A non-owner has only the explicit ADR-044 allowlist.
  IF (auth->'user' @> '{"isPlatformAdmin":true}' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(auth->'roleAssignments') r WHERE r->>'tenantId'=op::text
       AND r->>'roleCode'='platform_super_admin' AND r->>'scopeLevel'='platform' AND r->>'status'='active'
       AND r->'permissions' ? 'platform.tenant.manage')) IS NOT TRUE THEN
    IF assurance<>'aal2' OR new_subject IS NOT NULL OR a IS NULL
       OR (auth->'user' @> '{"isPlatformAdmin":false}') IS NOT TRUE
       OR NOT EXISTS(SELECT FROM jsonb_array_elements(auth->'roleAssignments') r
         WHERE r->>'tenantId'=op::text AND r->>'roleCode'='console_delegate' AND r->>'scopeLevel'='tenant'
           AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.read')
      THEN RAISE insufficient_privilege; END IF;
    -- Serialize holds and role changes against delegated commands, including in-flight requests.
    PERFORM pg_advisory_xact_lock(hashtextextended(op::text,0));
    SELECT e.operation INTO staff_state FROM platform.subscription_events e
     WHERE e.operator_id=op AND e.action IN ('teamInvite','teamChange') AND e.operation->>'userId'=actor::text
     ORDER BY e.occurred DESC,e.id DESC LIMIT 1;
    op_role:=staff_state->>'role';
    IF (staff_state->>'paused'='false' AND op_role=ANY(role_list) AND (
        a='operatorPanel' OR (op_role='Administrator' AND a IN ('suspend','resume','renew')) OR
        (op_role='Billing manager' AND a IN ('payment','renew')) OR
        (op_role='Support executive' AND a IN ('support','resolve')) OR
        (op_role='Technical administrator' AND a='backupEvidence')
    )) IS NOT TRUE THEN RETURN '{"error":"Operator access denied."}'; END IF;
  END IF;
  IF a IN ('operatorPanel','teamInvite','teamChange','backupEvidence') AND
    (assurance<>'aal2' OR target IS NOT NULL OR op='019b4a00-0faa-7000-8000-000000000067') THEN RAISE insufficient_privilege; END IF;
  -- ADR-037. Independent$n$),
 ($o$IF a NOT IN ('browse','list') THEN$o$,$n$IF a NOT IN ('browse','list','operatorPanel') THEN$n$),
 ($o$IF a='browse' THEN$o$,$n$
  IF a='operatorPanel' THEN
    page_no:=greatest(1,least(100000,(cmd->>'page')::int));
    WITH clients AS MATERIALIZED (
      SELECT b.* FROM platform.subscriptions b WHERE op_role IN ('Administrator','Billing manager','Support executive','Auditor')
       AND b.operator_id=op AND strpos(lower(b.profile->>'name'),lower(coalesce(cmd->>'search','')))>0
       ORDER BY b.code LIMIT 21 OFFSET (page_no-1)*20
    ), shown AS (SELECT * FROM clients ORDER BY code LIMIT 20)
    SELECT jsonb_build_object('role',op_role,'name',auth->'user'->>'displayName','checkedAt',clock_timestamp(),
      'idleMinutes',coalesce((pref#>>'{security,idleMinutes}')::int,30),
      'team',coalesce((SELECT jsonb_agg(x.operation ORDER BY x.operation->>'name') FROM (
        SELECT DISTINCT ON (e.operation->>'userId') e.operation FROM platform.subscription_events e
          WHERE op_role='Owner' AND e.operator_id=op AND e.action IN ('teamInvite','teamChange')
          ORDER BY e.operation->>'userId',e.occurred DESC,e.id DESC) x),'[]'),
      'records',coalesce((SELECT jsonb_agg(x.rec ORDER BY x.done DESC,x.at DESC) FROM (
         SELECT e.operation||jsonb_build_object('actor',platform.subscription_member_name(e.actor_id),'at',e.occurred) rec,
           e.operation->>'completed' done,e.occurred AS at,
           row_number() OVER(PARTITION BY e.operation->>'kind' ORDER BY e.operation->>'completed' DESC,e.occurred DESC) AS seq
         FROM platform.subscription_events e WHERE e.operator_id=op AND e.action='backupEvidence'
          AND op_role IN ('Owner','Technical administrator','Auditor')) x WHERE x.seq<=10),'[]'),
      'history',coalesce((SELECT jsonb_agg(jsonb_build_object('actor',platform.subscription_member_name(x.actor_id),
        'action',x.action,'label',x.label,'detail',CASE WHEN op_role='Auditor' THEN '' ELSE x.detail END,'at',x.occurred) ORDER BY x.occurred DESC) FROM
        (SELECT e.* FROM platform.subscription_events e WHERE e.operator_id=op AND
          ((op_role='Owner' AND e.action IN ('teamInvite','teamChange')) OR op_role='Auditor')
          ORDER BY e.occurred DESC LIMIT 30) x),'[]'),
      'clients',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',b.tenant_id,'version',b.version,
        'name',b.profile->>'name','end',b.ends,'trial',b.trial,'suspended',b.suspended,
        'due',CASE WHEN op_role IN ('Billing manager','Auditor') THEN (CASE WHEN b.trial THEN 0 ELSE b.price-b.paid END)::text END)) ORDER BY b.code) FROM shown b),'[]'),
      'tickets',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'target',t.tenant_id,'subject',t.detail)) FROM platform.subscription_events t
        JOIN shown b ON t.tenant_id=b.tenant_id WHERE op_role='Support executive' AND t.operator_id=op AND t.action='support'
        AND NOT EXISTS(SELECT FROM platform.subscription_events z WHERE z.operator_id=op AND z.ref='ticket/'||t.id::text AND z.action='resolve')),'[]'),
      'methods',CASE WHEN op_role='Billing manager' THEN coalesce(pref#>'{billing,methods}','["Bank transfer","Cash","Card","Cheque","Other"]') ELSE '[]'::jsonb END,
      'more',(SELECT count(*)>20 FROM clients)) INTO res;
    RETURN res;
  END IF;
  IF a='browse' THEN$n$),
 ($o$IF a='settings' THEN$o$,$n$
  IF a IN ('teamInvite','teamChange','backupEvidence') THEN
    IF a='backupEvidence' THEN
      IF (cmd->>'kind' IN ('Database','Files','Restore drill') AND cmd->>'outcome' IN ('Succeeded','Failed')
        AND length(cmd->>'reference') BETWEEN 1 AND 96 AND (cmd->>'completed')::timestamptz<=clock_timestamp()) IS NOT TRUE
        THEN RETURN '{"error":"Check the reference and completion time. Future observations cannot be recorded."}'; END IF;
      IF EXISTS(SELECT FROM platform.subscription_events e WHERE e.operator_id=op AND e.action=a
         AND e.operation->>'kind'=cmd->>'kind' AND lower(e.operation->>'reference')=lower(cmd->>'reference'))
        THEN RETURN '{"error":"This job has already been recorded."}'; END IF;
      op_record:=cmd-'action'; label:=cmd->>'kind'; detail:=(cmd->>'outcome')||' · '||(cmd->>'reference');
    ELSE
      IF op_role<>'Owner' OR (cmd->>'role'=ANY(role_list)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
      IF a='teamInvite' THEN
        op_email:=lower(btrim(cmd->>'email'));op_name:=btrim(cmd->>'name');
        IF (length(op_name) BETWEEN 1 AND 120 AND length(op_email) BETWEEN 5 AND 254 AND op_email LIKE '%@%.%'
          AND op_email NOT LIKE '%.localhost') IS NOT TRUE OR op_email=lower(auth->'user'->>'primaryEmail') OR
          EXISTS (SELECT FROM platform.subscriptions b WHERE b.operator_id=op AND op_email IN
            (lower(b.profile->>'email'),lower(b.profile->>'pendingEmail'))) OR
          EXISTS (SELECT FROM platform.subscription_events e WHERE e.operator_id=op AND e.action='teamInvite' AND e.operation->>'email'=op_email)
         THEN RETURN '{"error":"Use a new dedicated team address."}'; END IF;
        IF new_subject IS NULL THEN RETURN jsonb_build_object('email',op_email); END IF;
        IF platform.resolve_user_memberships('supabase',new_subject::text)->'user'->>'id' IS NOT NULL THEN RAISE insufficient_privilege; END IF;
        PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
        PERFORM set_config('app.internal_user_provisioning','allowed',true);
        uid:=accounting.journal_uuid_v7();
        INSERT INTO platform.users(id,display_name,primary_email,status,is_platform_admin,updated_at)
          VALUES(uid,op_name,op_email,'active',false,now());
        INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
          VALUES(accounting.journal_uuid_v7(),uid,'supabase',new_subject::text,op_email,'active',now());
        INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at)
          VALUES(accounting.journal_uuid_v7(),op,uid,'active',now());
        SELECT id INTO ops_role FROM platform.roles WHERE tenant_id=op AND code='console_delegate' AND NOT is_system AND status='active' AND scope_level='tenant';
        IF NOT FOUND THEN
          ops_role:=accounting.journal_uuid_v7();
          INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
            VALUES(ops_role,op,'console_delegate','Restricted console operator','tenant',false,'active',now());
          INSERT INTO platform.role_permissions(role_id,permission_id)
            SELECT ops_role,pr.id FROM platform.permissions pr WHERE pr.code='platform.tenant.read' AND pr.is_implemented AND pr.scope_level='tenant';
          IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
        END IF;
        IF (SELECT array_agg(pr.code::text) FROM platform.role_permissions rp JOIN platform.permissions pr ON pr.id=rp.permission_id
          WHERE rp.role_id=ops_role) IS DISTINCT FROM ARRAY['platform.tenant.read'] THEN RAISE insufficient_privilege; END IF;
        INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,status,updated_at)
          VALUES(accounting.journal_uuid_v7(),op,uid,ops_role,'tenant','active',now());
        PERFORM set_config('app.internal_user_provisioning','',true);
        op_record:=jsonb_build_object('userId',uid,'name',op_name,'email',op_email,'role',cmd->>'role','paused',false,'version',1);
        detail:='Invited · '||(cmd->>'role');
      ELSE
        uid:=(cmd->>'userId')::uuid;
        SELECT e.operation INTO staff_state FROM platform.subscription_events e WHERE e.operator_id=op AND
         e.action IN ('teamInvite','teamChange') AND e.operation->>'userId'=uid::text ORDER BY e.occurred DESC,e.id DESC LIMIT 1;
        IF staff_state IS NULL OR uid=actor OR jsonb_typeof(cmd->'paused') IS DISTINCT FROM 'boolean'
         OR coalesce(length(btrim(cmd->>'reason')),0) NOT BETWEEN 1 AND 180 THEN RAISE insufficient_privilege; END IF;
        IF (staff_state->>'version')::int IS DISTINCT FROM (cmd->>'version')::int THEN RETURN '{"error":"Team access changed. Refresh and review."}'; END IF;
        op_record:=staff_state||jsonb_build_object('role',cmd->>'role','paused',cmd->'paused','version',(cmd->>'version')::int+1);
        detail:=CASE WHEN (cmd->>'paused')::boolean THEN 'Paused' ELSE 'Enabled' END||' · '||(cmd->>'role')||' · '||(cmd->>'reason');
        IF staff_state->'paused' IS DISTINCT FROM cmd->'paused' THEN
          IF (cmd->>'paused')::boolean THEN
            UPDATE platform.tenant_memberships SET status='suspended',updated_at=clock_timestamp() WHERE tenant_id=op AND user_id=uid AND status='active';
          ELSE
            UPDATE platform.tenant_memberships SET status='active',updated_at=clock_timestamp() WHERE tenant_id=op AND user_id=uid AND status='suspended';
          END IF;
          IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
        END IF;
      END IF;
      label:=op_record->>'name';
      INSERT INTO audit.security_events(id,tenant_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
        VALUES(accounting.journal_uuid_v7(),op,actor,subject,'operator',uid::text,'operator.'||a,'success',request_id::text,
          jsonb_build_object('role',op_record->>'role','paused',op_record->'paused','assurance',assurance));
    END IF;
    INSERT INTO platform.subscription_events(id,operator_id,actor_id,action,label,detail,fingerprint,operation)
      VALUES(request_id,op,actor,a,label,detail,fingerprint,op_record);
    RETURN jsonb_build_object('id',request_id);
  ELSIF a='settings' THEN$n$),
 ($o$IF a IN ('create','profile') AND (EXISTS$o$,$n$IF a IN ('create','profile','changeEmail') AND EXISTS
    (SELECT FROM platform.subscription_events e WHERE e.operator_id=op AND e.action='teamInvite'
     AND e.operation->>'email'=lower(CASE WHEN a='changeEmail' THEN cmd->>'newEmail' ELSE cmd->>'email' END))
     THEN RETURN '{"error":"A console address cannot be used for subscriber sign-in."}'; END IF;
  IF a IN ('create','profile') AND (EXISTS$n$)
 ) AS edits(needle,replacement) LOOP
   IF strpos(gateway,patch.needle)=0 THEN RAISE EXCEPTION 'Unexpected operator gateway fragment %',left(patch.needle,70); END IF;
   gateway:=replace(gateway,patch.needle,patch.replacement);
 END LOOP;
 EXECUTE gateway;
END $install$;
COMMIT;
