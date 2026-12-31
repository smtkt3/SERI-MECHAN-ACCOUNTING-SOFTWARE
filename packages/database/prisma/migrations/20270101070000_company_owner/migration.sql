-- ADR-066. No implicit role-to-owner conversion, no postings and no seed data.
CREATE TABLE platform.company_owner_history (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 owner_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('enrol','configure','nominate','accept','cancel')),
 successor uuid REFERENCES platform.users(id) ON DELETE RESTRICT,
 expires timestamptz, policy jsonb, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,version),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 CHECK ((action='nominate')=(successor IS NOT NULL) AND (successor IS NULL)=(expires IS NULL) AND successor<>owner_id)
);
ALTER TABLE platform.company_owner_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.company_owner_history FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_private ON platform.company_owner_history TO erp_migrator
 USING(tenant_id=platform.internal_privileged_tenant_id() OR
 (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_scope_level()='company'));
REVOKE ALL ON platform.company_owner_history FROM PUBLIC,erp_app_runtime;
CREATE TABLE audit.company_direct_decisions (
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,authorization_id uuid NOT NULL,actor_id uuid NOT NULL,
 version integer NOT NULL,category text NOT NULL,amount numeric NOT NULL CHECK(amount>0),effect_hash text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,authorization_id),
 FOREIGN KEY(tenant_id,company_id,version) REFERENCES platform.company_owner_history(tenant_id,company_id,version) ON DELETE RESTRICT
);
ALTER TABLE audit.company_direct_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.company_direct_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY direct_private ON audit.company_direct_decisions TO erp_migrator USING
 (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id() AND platform.current_scope_level()='company');
REVOKE ALL ON audit.company_direct_decisions FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION platform.company_owner(t uuid,c uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE prior text:=current_setting('app.internal_privileged_tenant_id',true); result uuid; sub uuid;
BEGIN
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT owner_id INTO result FROM platform.company_owner_history WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
 IF result IS NULL THEN
  SELECT owner_subject INTO sub FROM platform.subscriptions WHERE (tenant_id,company_id)=(t,c);
  IF sub IS NOT NULL THEN
   result:=(platform.resolve_user_memberships('supabase',sub::text)->'user'->>'id')::uuid;
   IF result IS NULL THEN RAISE EXCEPTION 'OWNER_BINDING_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  END IF;
 END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION platform.company_owner(uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Only a designated operator can enrol a standalone local company. Verify its existing mandate.
CREATE FUNCTION platform.enrol_company_owner(t uuid,c uuid,u uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE prior text:=current_setting('app.internal_privileged_tenant_id',true);
BEGIN
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 IF platform.company_owner(t,c) IS NOT NULL OR EXISTS(SELECT FROM platform.subscriptions WHERE tenant_id=t)
 OR NOT EXISTS(SELECT FROM platform.company_memberships cm JOIN platform.tenant_memberships tm USING(tenant_id,user_id)

  WHERE (cm.tenant_id,cm.company_id,cm.user_id)=(t,c,u) AND cm.status='active' AND tm.status='active')
 OR (SELECT authority_ref FROM config.voucher_posting_rules WHERE (tenant_id,company_id)=(t,c) ORDER BY installed_at DESC,id DESC LIMIT 1)
 IS DISTINCT FROM 'owner-managed-v1:'||u::text THEN RAISE insufficient_privilege; END IF;
 INSERT INTO platform.company_owner_history(tenant_id,company_id,version,owner_id,actor_id,action) VALUES(t,c,1,u,u,'enrol');
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
END $$;
REVOKE ALL ON FUNCTION platform.enrol_company_owner(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION platform.protect_company_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior text:=current_setting('app.internal_privileged_tenant_id',true); co uuid; row_data jsonb:=to_jsonb(OLD);
BEGIN
 IF OLD.status<>'active' OR (TG_OP='UPDATE' AND NEW.status='active' AND
  (to_jsonb(NEW)-ARRAY['updated_at','version'])=(row_data-ARRAY['updated_at','version'])) THEN RETURN coalesce(NEW,OLD); END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',OLD.tenant_id::text,true);
 FOR co IN SELECT company_id FROM platform.company_owner_history WHERE tenant_id=OLD.tenant_id
  UNION SELECT company_id FROM platform.subscriptions WHERE tenant_id=OLD.tenant_id AND owner_subject IS NOT NULL
 LOOP
  IF (row_data->>'company_id' IS NULL OR row_data->>'company_id'=co::text) AND platform.company_owner(OLD.tenant_id,co)=OLD.user_id
   THEN RAISE EXCEPTION 'COMPANY_OWNER_PROTECTED' USING ERRCODE='42501'; END IF;
 END LOOP;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 RETURN coalesce(NEW,OLD);
END $$;
REVOKE ALL ON FUNCTION platform.protect_company_owner() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER protect_owner BEFORE UPDATE OR DELETE ON platform.tenant_memberships FOR EACH ROW EXECUTE FUNCTION platform.protect_company_owner();
CREATE TRIGGER protect_owner BEFORE UPDATE OR DELETE ON platform.company_memberships FOR EACH ROW EXECUTE FUNCTION platform.protect_company_owner();
CREATE TRIGGER protect_owner BEFORE UPDATE OR DELETE ON platform.role_assignments FOR EACH ROW EXECUTE FUNCTION platform.protect_company_owner();

-- Always called with the scoped tenant set by the caller. Invitations reserve a seat once.
CREATE FUNCTION platform.staff_meter(t uuid,c uuid,skip_email text DEFAULT NULL)
 RETURNS TABLE(active int,reserved int) LANGUAGE plpgsql SET search_path=pg_catalog AS $$
 DECLARE prev text:=current_setting('app.internal_user_provisioning',true);
 BEGIN
 PERFORM set_config('app.internal_user_provisioning','allowed',true);
 RETURN QUERY
 WITH members AS MATERIALIZED (
 SELECT tm.user_id,lower(trim(u.primary_email)) AS mail FROM platform.tenant_memberships tm
 JOIN platform.users u ON u.id=tm.user_id WHERE tm.tenant_id=t AND tm.status='active'
 )
 SELECT (SELECT count(*)::int FROM members WHERE user_id IS DISTINCT FROM platform.company_owner(t,c)),
 (SELECT count(DISTINCT lower(trim(i.email)))::int FROM platform.user_invitations i
 WHERE i.tenant_id=t AND i.status='pending' AND i.expires_at>clock_timestamp()
 AND lower(trim(i.email)) IS DISTINCT FROM lower(trim(skip_email))
 AND NOT EXISTS(SELECT FROM members WHERE mail=lower(trim(i.email))));
 PERFORM set_config('app.internal_user_provisioning',coalesce(prev,''),true);
 END
$$;
REVOKE ALL ON FUNCTION platform.staff_meter(uuid,uuid,text) FROM PUBLIC,erp_app_runtime;
CREATE INDEX ix_pending_staff_seats ON platform.user_invitations(tenant_id,expires_at,lower(trim(email))) WHERE status='pending';

CREATE OR REPLACE FUNCTION platform.subscription_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE s platform.subscriptions; prior text:=current_setting('app.internal_privileged_tenant_id',true);
 prev text:=current_setting('app.internal_user_provisioning',true); n bigint; mail text; adding boolean:=true;
BEGIN
 IF TG_TABLE_NAME='user_invitations' THEN
  IF NEW.status<>'pending' OR NEW.expires_at<=clock_timestamp() THEN RETURN NEW; END IF;
  mail:=NEW.email;
 ELSE
  IF NEW.status<>'active' OR (TG_OP='UPDATE' AND OLD.status='active') THEN RETURN NEW; END IF;
 END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
 SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id;
 IF FOUND THEN
  PERFORM set_config('app.internal_privileged_tenant_id',s.operator_id::text,true);
  SELECT * INTO STRICT s FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id FOR UPDATE;
  PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
  IF TG_TABLE_NAME='branches' THEN
   SELECT count(*) INTO n FROM platform.branches WHERE tenant_id=s.tenant_id AND status='active';
   IF n>=s.branches THEN RAISE EXCEPTION 'SUBSCRIPTION_BRANCH_LIMIT'; END IF;
  ELSE
   PERFORM set_config('app.internal_user_provisioning','allowed',true);
   IF TG_TABLE_NAME='tenant_memberships' THEN
    SELECT primary_email INTO mail FROM platform.users WHERE id=NEW.user_id;
    adding:=NEW.user_id IS DISTINCT FROM platform.company_owner(s.tenant_id,s.company_id);
   ELSE
    adding:=NOT EXISTS(SELECT FROM platform.tenant_memberships m JOIN platform.users u ON u.id=m.user_id
       WHERE m.tenant_id=s.tenant_id AND m.status='active' AND lower(trim(u.primary_email))=lower(trim(mail)));
   END IF;
   PERFORM set_config('app.internal_user_provisioning',coalesce(prev,''),true);
   SELECT active+reserved INTO n FROM platform.staff_meter(s.tenant_id,s.company_id,mail);
   IF adding AND n>=s.seats THEN RAISE EXCEPTION 'SUBSCRIPTION_STAFF_LIMIT' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_staff_seat BEFORE INSERT OR UPDATE ON platform.user_invitations FOR EACH ROW EXECUTE FUNCTION platform.subscription_limit();

DO $$
DECLARE body text;
BEGIN
 body:=pg_get_functiondef('platform.subscriber_capacity(uuid,uuid,boolean)'::regprocedure);
 IF strpos(body,'SELECT count(*) INTO staff FROM platform.tenant_memberships')=0 THEN RAISE EXCEPTION 'Missing capacity guard'; END IF;
 EXECUTE replace(body,'SELECT count(*) INTO staff FROM platform.tenant_memberships WHERE tenant_id=t AND status=''active'';',
  'SELECT m.active+m.reserved INTO staff FROM platform.staff_meter(t,c) m;');
 body:=pg_get_functiondef('platform.subscription_console(text,text,uuid,text,jsonb,uuid)'::regprocedure);
 IF strpos(body,'SELECT count(*) FROM platform.tenant_memberships WHERE tenant_id=target')=0 THEN RAISE EXCEPTION 'Missing renewal guard'; END IF;
 EXECUTE replace(body,'(SELECT count(*) FROM platform.tenant_memberships WHERE tenant_id=target AND status=''active'')',
  '(SELECT (platform.subscriber_capacity(target,s.company_id,false)->>''staff'')::int)');
END $$;

-- Versioned controls share the existing scoped approval settings endpoint and assurance check.
CREATE FUNCTION platform.owner_controls(t uuid,c uuid,actor uuid,input jsonb) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE prev text:=current_setting('app.internal_user_provisioning',true); u uuid:=platform.company_owner(t,c); h platform.company_owner_history; sub platform.subscriptions;
 prior text:=current_setting('app.internal_privileged_tenant_id',true); choice uuid; op text:=input->>'action';
 candidates jsonb; gate jsonb; k text; ver integer; profile jsonb; baseline jsonb;
 kinds text[]:=ARRAY['payment','contra','journal','supplier_payment','supplier_bill','receive','receipt'];
BEGIN
 IF u IS NULL THEN
  IF input IS NOT NULL THEN RAISE insufficient_privilege; END IF;
  RETURN NULL;
 END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 SELECT * INTO sub FROM platform.subscriptions WHERE (tenant_id,company_id)=(t,c);
 SELECT * INTO h FROM platform.company_owner_history WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
 ver:=coalesce(h.version,0);
 SELECT coalesce(jsonb_agg(jsonb_build_object('name',a.name,'id',a.id) ORDER BY a.name,a.id),'[]') INTO candidates
 FROM business.calendar_staff(t,c,actor) a WHERE a.id<>u AND sub.tenant_id IS NULL
 AND business.exception_staff(t,c,a.id,ARRAY['accounting.configuration.read','accounting.posting_config.manage','identity.user.invite']) IS NOT NULL;
 IF input IS NOT NULL THEN
  IF (input->>'expectedVersion')::integer IS DISTINCT FROM ver THEN
    RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
  IF op='accept' THEN
   IF h.successor IS DISTINCT FROM actor OR h.expires<=clock_timestamp() OR actor=u THEN RAISE insufficient_privilege; END IF;
   choice:=actor;
  ELSIF actor IS DISTINCT FROM u THEN RAISE insufficient_privilege;
  ELSIF op='nominate' THEN
   choice:=(input->>'successor')::uuid;
  ELSIF op='cancel' THEN
   IF h.successor IS NULL THEN RAISE insufficient_privilege; END IF;
  ELSIF op='configure' THEN
   profile:=input->'policy';
   IF jsonb_typeof(profile) IS DISTINCT FROM 'object' OR NOT (profile ?& kinds) OR profile-kinds<>'{}' THEN
    RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
   FOREACH k IN ARRAY kinds LOOP
    IF jsonb_typeof(profile->k) IS DISTINCT FROM 'object' OR NOT (profile->k ?& ARRAY['owner','staff'])
     OR (profile->k)-ARRAY['owner','staff']<>'{}' THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
    FOR gate IN SELECT value FROM jsonb_each(profile->k) LOOP
     IF jsonb_typeof(gate) IS DISTINCT FROM 'object' OR coalesce(gate->>'mode','') NOT IN ('direct','review','limit')
       OR (CASE WHEN gate->>'mode'='limit' THEN jsonb_typeof(gate->'limit') IS DISTINCT FROM 'string'
        OR coalesce(gate->>'limit','') !~ '^[0-9]{1,18}([.][0-9]{1,4})?$' OR (gate->>'limit')::numeric<=0 OR gate-ARRAY['mode','limit']<>'{}'
        ELSE gate-'mode'<>'{}' END)
      THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
    END LOOP;
   END LOOP;
  ELSE RAISE insufficient_privilege; END IF;
  IF op IN ('nominate','accept') THEN
   IF choice IS NULL OR NOT EXISTS(SELECT FROM jsonb_array_elements(candidates) a WHERE a->>'id'=choice::text)
    THEN RAISE insufficient_privilege; END IF;
   PERFORM 1 FROM platform.tenant_memberships WHERE tenant_id=t AND user_id IN (u,choice) AND status='active' ORDER BY user_id FOR UPDATE;
   PERFORM 1 FROM platform.company_memberships WHERE (tenant_id,company_id,user_id)=(t,c,choice) AND status='active' FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END IF;
  IF op='accept' THEN u:=actor; END IF;
  INSERT INTO platform.company_owner_history(tenant_id,company_id,version,owner_id,actor_id,action,successor,expires,policy)
  VALUES(t,c,ver+1,u,actor,op,CASE WHEN op='nominate' THEN choice END,
   CASE WHEN op='nominate' THEN clock_timestamp()+interval '24 hours' END,coalesce(profile,h.policy)) RETURNING * INTO h;
  ver:=h.version;
 END IF;
 SELECT jsonb_object_agg(kind,jsonb_build_object('owner',jsonb_build_object('mode',CASE
  WHEN kind NOT IN ('receive','receipt') AND finance.payment_approval_active() THEN 'review' ELSE 'direct' END),
  'staff',jsonb_build_object('mode','review'))) INTO baseline FROM unnest(kinds) kind;
 PERFORM set_config('app.internal_user_provisioning','allowed',true);
 SELECT jsonb_build_object('name',(SELECT display_name FROM platform.users WHERE id=u),'userId',u,'isOwner',u=actor,
  'subscribed',sub.tenant_id IS NOT NULL,'active',m.active,'reserved',m.reserved,'seats',sub.seats,'version',ver,
  'policy',coalesce(h.policy,baseline),'configured',h.policy IS NOT NULL,
  'candidates',CASE WHEN actor=u THEN candidates ELSE '[]'::jsonb END,
  'transfer',CASE WHEN h.expires>clock_timestamp() THEN jsonb_build_object('name',(SELECT display_name FROM platform.users WHERE id=h.successor),
   'expires',h.expires,'canAccept',actor=h.successor) END,
  'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('action',ev.action,'name',usr.display_name,'at',ev.recorded_at,'version',ev.version) ORDER BY ev.version DESC)
    FROM (SELECT * FROM platform.company_owner_history WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 10) ev
    JOIN platform.users usr ON usr.id=ev.actor_id),'[]'::jsonb))
 INTO profile FROM platform.staff_meter(t,c) m;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
 PERFORM set_config('app.internal_user_provisioning',coalesce(prev,''),true);
 RETURN profile;
END $$;
REVOKE ALL ON FUNCTION platform.owner_controls(uuid,uuid,uuid,jsonb) FROM PUBLIC,erp_app_runtime;

DO $$
DECLARE src text:=pg_get_functiondef('finance.approval_settings(text,text,jsonb)'::regprocedure);
BEGIN
 src:=replace(src,'PERFORM accounting.lock_journal_company(t,c,true);',$patch$
 PERFORM accounting.lock_journal_company(t,c,true);
 IF input ? 'action' THEN
   IF input ? 'rules' THEN RAISE insufficient_privilege; END IF;
   PERFORM platform.owner_controls(t,c,actor,input);
   input:=NULL;
 ELSIF coalesce(platform.company_owner(t,c),actor)<>actor THEN RAISE insufficient_privilege;
 END IF;
 $patch$);
 src:=replace(src,'RETURN jsonb_build_object(''revision'',','RETURN jsonb_build_object(''ownership'',platform.owner_controls(t,c,actor,NULL),''revision'',');
 IF strpos(src,'platform.owner_controls(t,c,actor,input)')=0 OR strpos(src,'''ownership''')=0 THEN RAISE EXCEPTION 'Settings drift'; END IF;
 EXECUTE src;
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='receipt_control';
 IF strpos(src,'IF action_name=''settings'' THEN')=0 THEN RAISE EXCEPTION 'Correction control drift'; END IF;
 EXECUTE replace(src,'IF action_name=''settings'' THEN','IF action_name=''settings'' THEN
  IF coalesce(platform.company_owner(t,c),actor)<>actor THEN RAISE insufficient_privilege; END IF;');
END $$;

-- Only restrict already-authorized posting capabilities. Never turn a policy choice into a role.
CREATE FUNCTION finance.posting_gate(h platform.company_owner_history, maker uuid, kind text)
 RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT h.policy->(CASE WHEN kind IN ('hotel','incentive') THEN 'supplier_bill' ELSE kind END)
   ->(CASE WHEN maker=h.owner_id THEN 'owner' ELSE 'staff' END)
$$;
REVOKE ALL ON FUNCTION finance.posting_gate(platform.company_owner_history,uuid,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.gate_options(options jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE h platform.company_owner_history; k text; gate jsonb; allowed text[]:='{}'; routed text[]:='{}'; limits jsonb:='{}';
BEGIN
 SELECT * INTO h FROM platform.company_owner_history WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id()) ORDER BY version DESC LIMIT 1;
 IF h.policy IS NULL THEN RETURN options; END IF;
 FOR k IN SELECT jsonb_array_elements_text(options->'kinds') LOOP
  gate:=finance.posting_gate(h,platform.current_actor_id(),k);
  IF gate->>'mode' IN ('direct','limit') THEN
    allowed:=array_append(allowed,k);
    IF gate->>'mode'='limit' THEN limits:=limits||jsonb_build_object(k,gate->>'limit'); END IF;
  ELSE routed:=array_append(routed,k); END IF;
 END LOOP;
 RETURN options||jsonb_build_object('kinds',allowed,'approvalKinds',routed,'limits',limits);
END $$;
REVOKE ALL ON FUNCTION finance.gate_options(jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.record_company_authority(t uuid,c uuid,command jsonb,proof accounting.posting_authorizations)
 RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE h platform.company_owner_history; category text; gate jsonb; total numeric; calc record;
BEGIN
 IF proof.approved_by_id IS NOT NULL OR proof.prepared_by_id IS DISTINCT FROM platform.current_actor_id()
   OR proof.executor_id IS DISTINCT FROM proof.prepared_by_id OR command->>'kind'<>'post' THEN RETURN false; END IF;
 IF proof.voucher_rule_id IS NOT NULL THEN category:=proof.voucher_kind;
 ELSIF proof.ticket_sale_policy_id IS NOT NULL AND proof.evidence_ref LIKE 'ticket-voucher-policy:%' THEN
  category:=CASE command->>'sourceDocumentType' WHEN 'supplier_payment' THEN 'supplier_payment' WHEN 'receipt_voucher' THEN 'receipt' END;
 END IF;
 IF category IS NULL THEN RETURN false; END IF;
 SELECT * INTO h FROM platform.company_owner_history WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
 IF h.policy IS NULL THEN RETURN false; END IF;
 gate:=finance.posting_gate(h,proof.prepared_by_id,category);
 SELECT * INTO STRICT calc FROM accounting.review_journal_effect(command);
 IF calc.issue IS NOT NULL OR calc.effect_hash IS NULL OR calc.effect_hash IS DISTINCT FROM proof.effect_hash
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_EFFECT_MISMATCH' USING ERRCODE='23514'; END IF;
 SELECT sum((line->>'base_debit')::numeric) INTO total FROM jsonb_array_elements(calc.effect->'lines') line;
 IF total IS NULL OR total<=0 OR NOT coalesce(gate->>'mode'='direct' OR
   (gate->>'mode'='limit' AND total<=(gate->>'limit')::numeric),false)
 THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO audit.company_direct_decisions(tenant_id,company_id,authorization_id,actor_id,version,category,amount,effect_hash)
 VALUES(t,c,proof.id,proof.prepared_by_id,h.version,category,total,calc.effect_hash);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION finance.record_company_authority(uuid,uuid,jsonb,accounting.posting_authorizations) FROM PUBLIC,erp_app_runtime;

DO $$
DECLARE src text:=pg_get_functiondef('accounting.direct_voucher_options(text)'::regprocedure);
BEGIN
 src:=replace(src,'RETURN jsonb_build_object(''kinds'',array_remove(array_remove(rule.kinds,''hotel''),''incentive''));',
 'RETURN finance.gate_options(jsonb_build_object(''kinds'',array_remove(array_remove(rule.kinds,''hotel''),''incentive'')));');
 src:=replace(src,'RETURN jsonb_build_object(''kinds'',rule.kinds,''accounts'',rule.accounts);',
 'RETURN finance.gate_options(jsonb_build_object(''kinds'',rule.kinds,''accounts'',rule.accounts));');
 IF regexp_count(src,'finance.gate_options')<>2 THEN RAISE EXCEPTION 'Direct options drift'; END IF;
 EXECUTE src;
 src:=pg_get_functiondef('finance.assert_payment_approval(uuid,uuid,jsonb,accounting.posting_authorizations)'::regprocedure);
 IF strpos(src,'IF NOT finance.payment_approval_active() OR')=0 THEN RAISE EXCEPTION 'Final approval guard drift'; END IF;
 EXECUTE replace(src,'IF NOT finance.payment_approval_active() OR',
 'IF finance.record_company_authority(t,c,command,proof) THEN RETURN; END IF;
 IF NOT finance.payment_approval_active() OR');
END $$;
