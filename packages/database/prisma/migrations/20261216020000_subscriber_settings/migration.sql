BEGIN;
SET LOCAL lock_timeout='5s';

-- Append revisions to the operator's existing protected history. No data backfill.
ALTER TABLE platform.subscription_events
  ADD COLUMN settings_revision integer,
  ADD COLUMN preferences jsonb,
  ADD CONSTRAINT subscription_settings_versions UNIQUE (operator_id,settings_revision),
  ADD CONSTRAINT ck_settings_payload CHECK (
    (action='settings' AND settings_revision IS NOT NULL AND settings_revision>0 AND preferences IS NOT NULL AND tenant_id IS NULL)
    OR (action<>'settings' AND settings_revision IS NULL AND preferences IS NULL)
  );
CREATE INDEX subscription_mail_activity ON platform.subscription_events(operator_id,tenant_id,occurred DESC)
  WHERE action IN ('inviteAccepted','inviteFailed','inviteUnknown','resetAccepted','resetFailed','resetUnknown');

DO $install$
DECLARE
 gateway text:=replace(pg_get_functiondef('platform.subscription_console(text,text,uuid,text,jsonb,uuid)'::regprocedure),E'\r\n',E'\n');
 access_fn text:=pg_get_functiondef('platform.subscription_access()'::regprocedure);
 patch record;
BEGIN
 IF strpos(access_fn,'WHEN d>s.ends THEN')=0 OR strpos(gateway,'subscription_capacity_label')=0
    OR strpos(gateway,'settings_revision')>0 THEN RAISE EXCEPTION 'Unexpected console baseline'; END IF;
 EXECUTE replace(access_fn,'WHEN d>s.ends THEN',
   $rule$WHEN d>s.ends+CASE WHEN s.trial THEN 0 ELSE coalesce((s.profile->>'graceDays')::integer,0) END THEN$rule$);

 FOR patch IN SELECT * FROM (VALUES
 ($o$opts jsonb; page_no integer;$o$,$n$pref jsonb; rev integer; warn integer; reminder integer; grace integer; change_keys text;
  opts jsonb; page_no integer;$n$),
 ($o$IF a='browse' THEN$o$,$n$
  IF a IN ('settings','deliveryResult','checkDelivery') AND assurance<>'aal2' THEN RAISE insufficient_privilege; END IF;
  IF a='checkDelivery' THEN RETURN '{}'::jsonb; END IF;
  -- Read defaults after acquiring the same operator lock used by provisioning.
  IF a NOT IN ('browse','list') THEN PERFORM pg_advisory_xact_lock(hashtextextended(op::text,0)); END IF;
  SELECT e.settings_revision,e.preferences INTO rev,pref FROM platform.subscription_events e
   WHERE e.operator_id=op AND e.settings_revision IS NOT NULL ORDER BY e.settings_revision DESC LIMIT 1;
  rev:=coalesce(rev,0);
  warn:=coalesce((pref#>>'{notifications,warning}')::int,80);
  reminder:=coalesce((pref#>>'{subscriptions,reminderDays}')::int,30);
  grace:=coalesce((pref#>>'{subscriptions,graceDays}')::int,0);
  IF a='browse' THEN$n$),
 ($o$opts:=cmd->'query';$o$,$n$opts:=cmd->'query';
    IF opts->>'view' IN ('settings','delivery') AND assurance<>'aal2' THEN RAISE insufficient_privilege; END IF;$n$),
 ($o$AS balance,$o$,$n$AS balance,
     CASE WHEN opts->>'view' IN ('overview','settings','delivery') OR opts->>'filter'='Mail issues' THEN
      EXISTS(SELECT 1 FROM (
        SELECT DISTINCT ON (left(e.action,3)) e.action FROM platform.subscription_events e
         WHERE e.operator_id=op AND e.tenant_id=b.tenant_id
         AND e.action IN ('inviteAccepted','inviteFailed','inviteUnknown','resetAccepted','resetFailed','resetUnknown')
         ORDER BY left(e.action,3),e.occurred DESC,e.id) attempts WHERE attempts.action NOT LIKE '%Accepted') ELSE false END AS mail_issue,$n$),
 ($o$*10 >= (profile->>'storageMiB')::bigint*1048576*8$o$,$n$*100 >= (profile->>'storageMiB')::bigint*1048576*warn$n$),
 ($o$*10>=seats*8$o$,$n$*100>=seats*warn$n$),
 ($o$*10>=branches*8$o$,$n$*100>=branches*warn$n$),
 ($o$WHEN 'Expiring' THEN NOT b.suspended AND b.ends BETWEEN d AND d+30$o$,$n$WHEN 'Expiring' THEN NOT b.suspended AND b.ends BETWEEN d AND d+reminder
          WHEN 'New today' THEN b.created=d WHEN 'Mail issues' THEN b.mail_issue$n$),
 ($o$'expiring',count(*) FILTER(WHERE NOT suspended AND ends BETWEEN d AND d+30),$o$,
  $n$'expiring',count(*) FILTER(WHERE NOT suspended AND ends BETWEEN d AND d+reminder),
        'todayCount',count(*) FILTER(WHERE created=d),'mailIssues',count(*) FILTER(WHERE mail_issue),$n$),
 ($o$WHEN 'billing' THEN e.action='payment'$o$,$n$WHEN 'delivery' THEN e.action IN ('invite','reset','inviteAccepted','inviteFailed','inviteUnknown','resetAccepted','resetFailed','resetUnknown')
         WHEN 'billing' THEN e.action='payment'$n$),
 ($o$INTO res FROM directory;$o$,$n$INTO res FROM directory;
    IF assurance='aal2' THEN
      res:=res||jsonb_build_object('settingsVersion',rev);
      IF rev>0 THEN res:=res||jsonb_build_object('preferences',pref); END IF;
      IF opts->>'view'='settings' THEN
        res:=res||jsonb_build_object('revisions',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'version',e.settings_revision,'at',e.occurred,'actor',platform.subscription_member_name(e.actor_id),
          'reason',e.detail,'preferences',e.preferences) ORDER BY e.settings_revision DESC)
          FROM (SELECT * FROM platform.subscription_events WHERE operator_id=op AND settings_revision IS NOT NULL
          ORDER BY settings_revision DESC LIMIT 5) e),'[]'::jsonb));
      END IF;
    END IF;$n$),
 ($o$IF target IS NOT NULL THEN$o$,$n$IF a='deliveryResult' THEN
    IF cmd->>'outcome' IS NULL OR cmd->>'outcome' NOT IN ('inviteAccepted','inviteFailed','inviteUnknown','resetAccepted','resetFailed','resetUnknown')
      OR target IS NULL THEN RAISE insufficient_privilege; END IF;
    SELECT * INTO STRICT s FROM platform.subscriptions WHERE tenant_id=target AND operator_id=op;
    label:=s.profile->>'name';
  ELSIF target IS NOT NULL THEN$n$),
 ($o$IF a='plan' THEN$o$,$n$IF a='settings' THEN
    IF target IS NOT NULL OR (cmd->>'version')::int IS DISTINCT FROM rev THEN
      RETURN '{"error":"Settings have changed. Refresh before saving."}'; END IF;
    IF (jsonb_typeof(cmd->'preferences')='object' AND cmd->'preferences' ?& ARRAY['general','subscriptions','email','billing','notifications']
        AND length(btrim(cmd->>'reason')) BETWEEN 1 AND 200 AND octet_length((cmd->'preferences')::text)<24000
        AND (cmd#>>'{preferences,notifications,warning}')::int BETWEEN 1 AND 99
        AND (cmd#>>'{preferences,notifications,critical}')::int BETWEEN (cmd#>>'{preferences,notifications,warning}')::int+1 AND 100
        AND (cmd#>>'{preferences,subscriptions,trialDays}')::int BETWEEN 1 AND 90
        AND (cmd#>>'{preferences,subscriptions,reminderDays}')::int BETWEEN 1 AND 90
        AND (cmd#>>'{preferences,subscriptions,graceDays}')::int BETWEEN 0 AND 30
        AND jsonb_typeof(cmd#>'{preferences,email,autoInvite}')='boolean'
        AND jsonb_typeof(cmd#>'{preferences,email,recovery}')='boolean'
        AND jsonb_array_length(cmd#>'{preferences,billing,methods}') BETWEEN 1 AND 5) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    SELECT string_agg(k,', ' ORDER BY k) INTO change_keys FROM jsonb_object_keys(cmd->'preferences') k
      WHERE pref->k IS DISTINCT FROM cmd->'preferences'->k;
    IF change_keys IS NULL THEN RETURN '{"error":"No settings changed."}'; END IF;
    label:='Settings · '||change_keys; detail:=cmd->>'reason';
  ELSIF a='deliveryResult' THEN
    a:=cmd->>'outcome';
    detail:=CASE WHEN a LIKE '%Accepted' THEN 'Provider accepted' WHEN a LIKE '%Failed' THEN 'Provider declined' ELSE 'Check inbox before retrying' END;
  ELSIF a='plan' THEN$n$),
 ($o$business_info:=business_info||jsonb_build_object('edition'$o$,
  $n$business_info:=business_info||jsonb_build_object('graceDays',CASE WHEN (cmd->>'trial')::boolean THEN 0 ELSE grace END);
    business_info:=business_info||jsonb_build_object('edition'$n$),
 ($o$UPDATE platform.subscriptions SET starts=least(d,s.ends+1)$o$,
  $n$UPDATE platform.subscriptions SET profile=profile||jsonb_build_object('graceDays',grace), starts=least(d,s.ends+1)$n$),
 ($o$ELSIF a='payment' THEN$o$,$n$ELSIF a='payment' THEN
    IF (pref IS NOT NULL AND NOT cmd ? 'method') OR (cmd ? 'method' AND
       NOT coalesce(pref#>'{billing,methods}','["Bank transfer","Cash","Card","Cheque","Other"]'::jsonb) ? (cmd->>'method'))
    THEN RETURN '{"error":"Select an accepted payment method."}'; END IF;$n$),
 ($o$detail:='RM '||amt::text$o$,$n$detail:=coalesce((cmd->>'method')||' · ','')||'RM '||amt::text$n$),
 ($o$IF a='reset' THEN
      IF EXISTS$o$,$n$IF a='reset' THEN
      IF pref#>>'{email,recovery}'='false' THEN RETURN '{"error":"Recovery emails are paused in Settings."}'; END IF;
      IF EXISTS$n$),
 ($o$detail:='Issued a local activation link';$o$,$n$detail:='Administrator invitation issued';$n$),
 ($o$action,label,detail,amount,ref,fingerprint)
    VALUES(request_id,op,actor,target,a,label,detail,amt,reference,fingerprint);$o$,
  $n$action,label,detail,amount,ref,fingerprint,settings_revision,preferences)
    VALUES(request_id,op,actor,target,a,label,detail,amt,reference,fingerprint,
      CASE WHEN a='settings' THEN rev+1 END, CASE WHEN a='settings' THEN cmd->'preferences' END);$n$),
 ($o$RETURN jsonb_build_object('id',target);$o$,
  $n$IF a='create' AND pref#>>'{email,autoInvite}'='false' THEN
       RETURN jsonb_build_object('id',target,'manualInvite',true); END IF;
  RETURN jsonb_build_object('id',target);$n$)
 ) AS edits(needle,replacement) LOOP
   IF strpos(gateway,patch.needle)=0 THEN RAISE EXCEPTION 'Unexpected settings gateway fragment %',left(patch.needle,70); END IF;
   gateway:=replace(gateway,patch.needle,patch.replacement);
 END LOOP;
 EXECUTE gateway;
END $install$;
COMMIT;
