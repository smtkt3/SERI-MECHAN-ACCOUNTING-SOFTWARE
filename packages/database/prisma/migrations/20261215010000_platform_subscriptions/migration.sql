BEGIN;
-- Management data belongs to the operator. No subscriber journals or documents are exposed.
CREATE TABLE platform.subscription_plans (
  operator_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  name varchar(48) NOT NULL, terms jsonb NOT NULL, version integer NOT NULL DEFAULT 1,
  PRIMARY KEY(operator_id,name)
);
CREATE TABLE platform.subscriptions (
  tenant_id uuid PRIMARY KEY REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  operator_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL, code varchar(40) UNIQUE NOT NULL, profile jsonb NOT NULL,
  plan varchar(48) NOT NULL, cycle text NOT NULL CHECK(cycle IN ('Monthly','Yearly')),
  price numeric(20,2) NOT NULL CHECK(price>=0), paid numeric(20,2) NOT NULL DEFAULT 0 CHECK(paid>=0),
  starts date NOT NULL, ends date NOT NULL, trial boolean NOT NULL, suspended boolean NOT NULL DEFAULT false,
  seats integer NOT NULL CHECK(seats>0), branches integer NOT NULL CHECK(branches>0),
  login varchar(64) UNIQUE NOT NULL, owner_subject uuid UNIQUE, version integer NOT NULL DEFAULT 1,
  created date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date),
  FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(operator_id,plan) REFERENCES platform.subscription_plans(operator_id,name) ON DELETE RESTRICT,
  CHECK(ends>=starts AND tenant_id<>operator_id AND paid<=price)
);
CREATE TABLE platform.subscription_events (
  id uuid PRIMARY KEY, operator_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  tenant_id uuid REFERENCES platform.subscriptions(tenant_id) ON DELETE RESTRICT,
  occurred timestamptz NOT NULL DEFAULT clock_timestamp(), action text NOT NULL, label text NOT NULL,
  detail text NOT NULL, amount numeric(20,2), ref text, fingerprint text NOT NULL,
  UNIQUE(tenant_id,ref)
);
CREATE INDEX ON platform.subscription_events(operator_id,occurred DESC);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_plans','subscriptions','subscription_events'] LOOP
    EXECUTE format('ALTER TABLE platform.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE platform.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY control_only ON platform.%I FOR ALL TO erp_migrator USING (operator_id=platform.internal_privileged_tenant_id()) WITH CHECK (operator_id=platform.internal_privileged_tenant_id())',t);
    EXECUTE format('REVOKE ALL ON platform.%I FROM PUBLIC,erp_app_runtime',t);
  END LOOP;
END $$;
CREATE POLICY check_subscription ON platform.subscriptions FOR SELECT TO erp_migrator
  USING (tenant_id=platform.internal_privileged_tenant_id());

-- Applied to newly subscribed companies only. Staff and branch creation use the same row lock.
CREATE FUNCTION platform.subscription_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,platform AS $$
DECLARE s platform.subscriptions; prior text:=current_setting('app.internal_privileged_tenant_id',true); n bigint;
BEGIN
  IF NEW.status<>'active' OR (TG_OP='UPDATE' AND OLD.status='active') THEN RETURN NEW; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
  SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id;
  IF FOUND THEN
    PERFORM set_config('app.internal_privileged_tenant_id',s.operator_id::text,true);
    SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id FOR UPDATE;
    PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
  END IF;
  IF FOUND THEN
    IF TG_TABLE_NAME='branches' THEN
      SELECT count(*) INTO n FROM platform.branches WHERE tenant_id=s.tenant_id AND status='active';
      IF n>=s.branches THEN RAISE EXCEPTION 'SUBSCRIPTION_BRANCH_LIMIT'; END IF;
    ELSE
      SELECT count(*) INTO n FROM platform.tenant_memberships WHERE tenant_id=s.tenant_id AND status='active';
      IF n>=s.seats THEN RAISE EXCEPTION 'SUBSCRIPTION_STAFF_LIMIT'; END IF;
    END IF;
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.subscription_limit() FROM PUBLIC;
CREATE TRIGGER subscription_branch_limit BEFORE INSERT OR UPDATE OF status ON platform.branches FOR EACH ROW EXECUTE FUNCTION platform.subscription_limit();
CREATE TRIGGER subscription_staff_limit BEFORE INSERT OR UPDATE OF status ON platform.tenant_memberships FOR EACH ROW EXECUTE FUNCTION platform.subscription_limit();

CREATE FUNCTION platform.subscription_access() RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,platform AS $$
DECLARE s platform.subscriptions; prior text:=current_setting('app.internal_privileged_tenant_id',true);
  d date:=(statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
BEGIN
  IF platform.current_tenant_id() IS NULL THEN RETURN 'blocked'; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',platform.current_tenant_id()::text,true);
  SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=platform.current_tenant_id();
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prior,''),true);
  RETURN CASE WHEN s.tenant_id IS NULL THEN 'active'
      WHEN s.suspended OR d<s.starts THEN 'blocked'
      WHEN d>s.ends THEN 'read' ELSE 'active' END;
END $$;
REVOKE ALL ON FUNCTION platform.subscription_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_access() TO erp_app_runtime;

CREATE POLICY subscription_role ON platform.roles FOR INSERT TO erp_migrator
 WITH CHECK (NOT is_system AND tenant_id=platform.internal_privileged_tenant_id() AND code='subscriber_operations' AND scope_level='company');
CREATE POLICY subscription_grant ON platform.role_permissions FOR INSERT TO erp_migrator
 WITH CHECK (EXISTS(SELECT 1 FROM platform.roles r WHERE r.id=role_id AND r.tenant_id=platform.internal_privileged_tenant_id() AND r.code='subscriber_operations'));
CREATE FUNCTION platform.subscription_console(subject text, assurance text, request_id uuid, fingerprint text, cmd jsonb, new_subject uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,platform AS $$
DECLARE
  op uuid:=platform.current_tenant_id(); actor uuid:=platform.current_actor_id();
  business_info jsonb; auth jsonb; target uuid:=(cmd->>'id')::uuid; co uuid; uid uuid;
  d date:=(statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  a text:=cmd->>'action'; s platform.subscriptions; p platform.subscription_plans;
  prior_event platform.subscription_events; label text; detail text:=''; amt numeric(20,2); reference text;
  res jsonb; ops_role uuid;
BEGIN
  IF op IS NULL OR actor IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'tenant'
     OR assurance IS DISTINCT FROM 'aal2' THEN RAISE insufficient_privilege; END IF;
  auth:=platform.resolve_user_memberships('supabase',subject);
  IF auth IS NULL OR (auth->'user'->>'id')::uuid IS DISTINCT FROM actor
    OR NOT (auth->'user' @> '{"isPlatformAdmin":true,"status":"active","identityStatus":"active"}')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(auth->'roleAssignments') r WHERE r->>'tenantId'=op::text
      AND r->>'roleCode'='platform_super_admin' AND r->>'scopeLevel'='platform' AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.manage')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(auth->'tenantMemberships') m
      WHERE m->>'tenantId'=op::text AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    THEN RAISE insufficient_privilege; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
  IF a='list' THEN
    SELECT jsonb_build_object('today',d,
      'plans',coalesce((SELECT jsonb_agg(terms||jsonb_build_object('version',version) ORDER BY (terms->>'seats')::int,name)
        FROM platform.subscription_plans WHERE operator_id=op),'[]'::jsonb),
      'events',coalesce((SELECT jsonb_agg(e ORDER BY e.at DESC) FROM (
        SELECT id,tenant_id AS target, action,subscription_events.label,occurred AS at,subscription_events.detail
        FROM platform.subscription_events WHERE operator_id=op ORDER BY occurred DESC LIMIT 500) e),'[]'::jsonb),
      'collected',coalesce((SELECT sum(amount) FROM platform.subscription_events WHERE operator_id=op),0)::text,
      'monthlyRevenue',round(coalesce(sum(CASE WHEN cycle='Yearly' THEN price/12 ELSE price END) FILTER
        (WHERE NOT suspended AND NOT trial AND d BETWEEN starts AND ends),0),2)::text,
      'outstanding',coalesce(sum(price-paid) FILTER(WHERE NOT trial AND starts<=d),0)::text,
      'businesses',coalesce(jsonb_agg(b.profile||jsonb_build_object('id',tenant_id,'companyId',company_id,'code',code,'plan',plan,
        'cycle',cycle,'price',price::text,'paid',paid::text,'due',CASE WHEN trial THEN '0' ELSE (price-paid)::text END,
        'seats',seats,'branches',branches,'suspended',suspended,'trial',trial,'start',starts,'end',ends,'created',created,
        'version',version,'login',login,'linked',owner_subject IS NOT NULL,
        'status',CASE WHEN suspended THEN 'Suspended' WHEN starts>d THEN 'Scheduled' WHEN ends<d THEN 'Expired'
        WHEN trial THEN 'Trial' ELSE 'Active' END) ORDER BY created DESC,code),'[]'::jsonb))
      INTO res FROM platform.subscriptions b WHERE operator_id=op;
    RETURN res;
  END IF;
  IF request_id IS NULL OR fingerprint IS NULL THEN RAISE insufficient_privilege; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(op::text,0));
  SELECT * INTO prior_event FROM platform.subscription_events WHERE id=request_id AND operator_id=op;
  IF FOUND THEN
    IF prior_event.fingerprint<>fingerprint OR prior_event.actor_id<>actor THEN RETURN '{"error":"Request conflict"}'; END IF;
    RETURN jsonb_build_object('id',prior_event.tenant_id,'replay',true);
  END IF;
  IF target IS NOT NULL THEN
    SELECT * INTO s FROM platform.subscriptions WHERE tenant_id=target AND operator_id=op FOR UPDATE;
    IF NOT FOUND OR s.version IS DISTINCT FROM (cmd->>'version')::int THEN RETURN '{"error":"The business changed. Refresh and try again."}'; END IF;
    label:=s.profile->>'name';
  END IF;
  business_info:=jsonb_build_object('name',cmd->>'name','registration',cmd->>'registration','owner',cmd->>'owner',
    'phone',cmd->>'phone','address',cmd->>'address','email',cmd->>'email');
  IF a='plan' THEN
    SELECT * INTO p FROM platform.subscription_plans WHERE operator_id=op AND lower(name)=lower(cmd->>'name');
    IF coalesce(p.version,0)<>(cmd->>'version')::int OR (p.name IS NOT NULL AND p.name<>cmd->>'name') THEN RETURN '{"error":"Plan already exists or has changed."}'; END IF;
    label:=cmd->>'name'; detail:='Updated plan defaults';
    INSERT INTO platform.subscription_plans(operator_id,name,terms) VALUES(op,label,cmd-'action'-'version')
      ON CONFLICT(operator_id,name) DO UPDATE SET terms=EXCLUDED.terms,version=subscription_plans.version+1;
  ELSIF a='create' THEN
    IF EXISTS(SELECT 1 FROM platform.subscriptions WHERE code=cmd->>'code') THEN RETURN '{"error":"Business code is in use."}'; END IF;
    target:=accounting.journal_uuid_v7(); co:=accounting.journal_uuid_v7(); label:=cmd->>'name'; detail:=cmd->>'plan';
    PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
    INSERT INTO platform.tenants(id,code,name,default_timezone,updated_at) VALUES(target,cmd->>'code',label,'Asia/Kuala_Lumpur',now());
    INSERT INTO platform.companies(id,tenant_id,code,legal_name,registration_number,base_currency,timezone,updated_at)
      VALUES(co,target,upper(cmd->>'code'),label,nullif(cmd->>'registration',''),'MYR','Asia/Kuala_Lumpur',now());
    INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at) VALUES(accounting.journal_uuid_v7(),target,co,'HQ','HQ',now());
    PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
    INSERT INTO platform.subscriptions(tenant_id,operator_id,company_id,code,profile,plan,cycle,price,starts,ends,trial,seats,branches,login)
      VALUES(target,op,co,cmd->>'code',business_info,cmd->>'plan',cmd->>'cycle',(cmd->>'price')::numeric,
        (cmd->>'start')::date,(cmd->>'end')::date,(cmd->>'trial')::boolean,(cmd->>'seats')::integer,(cmd->>'branches')::integer,
        (cmd->>'code')||'-admin');
  ELSIF target IS NULL THEN RAISE insufficient_privilege;
  ELSIF a='profile' THEN
    PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
    UPDATE platform.companies SET legal_name=cmd->>'name',registration_number=nullif(cmd->>'registration',''),updated_at=now(),version=version+1 WHERE tenant_id=target AND id=s.company_id;
    UPDATE platform.tenants SET name=cmd->>'name',updated_at=now(),version=version+1 WHERE id=target;
    PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
    UPDATE platform.subscriptions SET profile=business_info,version=version+1 WHERE tenant_id=target;
    label:=cmd->>'name'; detail:='Updated business information';
  ELSIF a='terms' THEN
    IF s.paid>0 AND ((cmd->>'price')::numeric<s.paid OR (cmd->>'trial')::boolean OR s.starts<>(cmd->>'start')::date)
      THEN RETURN '{"error":"A paid term must retain its start date and cover all recorded payments."}'; END IF;
    PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
    IF (SELECT count(*) FROM platform.branches WHERE tenant_id=target AND status='active')>(cmd->>'branches')::int OR
       (SELECT count(*) FROM platform.tenant_memberships WHERE tenant_id=target AND status='active')>(cmd->>'seats')::int THEN
       RETURN '{"error":"The selected limits are below current usage."}'; END IF;
    PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
    UPDATE platform.subscriptions SET plan=cmd->>'plan', cycle=cmd->>'cycle',price=(cmd->>'price')::numeric,
      starts=(cmd->>'start')::date, ends=(cmd->>'end')::date,trial=(cmd->>'trial')::boolean,
      seats=(cmd->>'seats')::int,branches=(cmd->>'branches')::int,version=version+1 WHERE tenant_id=target;
    detail:=(cmd->>'plan')||' · '||(cmd->>'cycle');
  ELSIF a='payment' THEN
    amt:=(cmd->>'amount')::numeric; reference:=lower(btrim(cmd->>'reference'));
    IF s.trial OR amt<=0 OR amt>s.price-s.paid THEN RETURN '{"error":"Enter a positive payment within the outstanding amount."}'; END IF;
    IF EXISTS(SELECT 1 FROM platform.subscription_events WHERE tenant_id=target AND ref=reference) THEN RETURN '{"error":"Payment reference already recorded."}'; END IF;
    UPDATE platform.subscriptions SET paid=paid+amt,version=version+1 WHERE tenant_id=target;
    detail:='RM '||amt::text||' · '||(cmd->>'reference');
  ELSIF a='renew' THEN
    IF NOT s.trial AND s.paid<>s.price THEN RETURN '{"error":"Settle the current term before renewal."}'; END IF;
    IF (cmd->>'end')::date<=s.ends OR (cmd->>'end')::date<d THEN RETURN '{"error":"Choose a later renewal date."}'; END IF;
    UPDATE platform.subscriptions SET starts=least(d,s.ends+1),ends=(cmd->>'end')::date,trial=false,paid=0,version=version+1 WHERE tenant_id=target;
    detail:='Through '||(cmd->>'end');
  ELSIF a IN ('suspend','resume') THEN
    UPDATE platform.subscriptions SET suspended=(a='suspend'),version=version+1 WHERE tenant_id=target;
    detail:=coalesce(cmd->>'reason','Restored subscription access');
  ELSIF a='invite' THEN
    IF s.suspended THEN RETURN '{"error":"Resume the business before inviting an administrator."}'; END IF;
    IF new_subject IS NULL THEN RETURN jsonb_build_object('login',s.login,'subject',s.owner_subject); END IF;
    IF s.owner_subject IS NOT NULL AND s.owner_subject<>new_subject THEN RAISE insufficient_privilege; END IF;
    IF s.owner_subject IS NULL THEN
      uid:=accounting.journal_uuid_v7();
      PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
      PERFORM set_config('app.internal_user_provisioning','allowed',true);
      INSERT INTO platform.users(id,display_name,primary_email,status,is_platform_admin,updated_at)
        VALUES(uid,s.profile->>'owner',s.login||'@subscriber.serimechan.localhost','active',false,now());
      INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
        VALUES(accounting.journal_uuid_v7(),uid,'supabase',new_subject::text,s.login||'@subscriber.serimechan.localhost','active',now());
      INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at)
        VALUES(accounting.journal_uuid_v7(),target,uid,'active',now());
      INSERT INTO platform.company_memberships(id,tenant_id,user_id,company_id,tenant_membership_id,status,updated_at)
        SELECT accounting.journal_uuid_v7(),target,uid,s.company_id,id,'active',now() FROM platform.tenant_memberships WHERE tenant_id=target AND user_id=uid;
      ops_role:=accounting.journal_uuid_v7();
      INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
        VALUES(ops_role,target,'subscriber_operations','Agency operations','company',false,'active',now());
      INSERT INTO platform.role_permissions(role_id,permission_id)
        SELECT ops_role,pr.id FROM platform.permissions pr WHERE pr.code IN (
          'accounting.ledger.read','accounting.currency.read','accounting.financial_year.manage','accounting.period.manage',
          'accounting.account.create','accounting.account.update','accounting.journal.create','travel.ticketing.read','travel.master.read',
          'travel.master.manage','travel.ticketing.cost','travel.ticketing.draft','operations.exceptions.read','travel.reporting.read');
      INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
        SELECT accounting.journal_uuid_v7(),target,uid,r.id,'company',s.company_id,'active',now() FROM platform.roles r
        WHERE (r.is_system AND r.code='company_admin') OR r.id=ops_role;
      PERFORM set_config('app.internal_user_provisioning','',true);
      PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
      UPDATE platform.subscriptions SET owner_subject=new_subject,version=version+1 WHERE tenant_id=target;
    END IF;
    detail:='Issued a local activation link';
  ELSE RAISE insufficient_privilege;
  END IF;
  INSERT INTO platform.subscription_events(id,operator_id,actor_id,tenant_id,action,label,detail,amount,ref,fingerprint)
    VALUES(request_id,op,actor,target,a,label,detail,amt,reference,fingerprint);
  INSERT INTO audit.security_events(id,tenant_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
    VALUES(accounting.journal_uuid_v7(),op,actor,subject,'subscription',coalesce(target,op)::text,'subscription.'||a,'success',request_id::text,jsonb_build_object('action',a));
  RETURN jsonb_build_object('id',target);
EXCEPTION WHEN unique_violation THEN RETURN '{"error":"This code, reference or login already exists."}';
END $$;
REVOKE ALL ON FUNCTION platform.subscription_console(text,text,uuid,text,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_console(text,text,uuid,text,jsonb,uuid) TO erp_app_runtime;
COMMIT;
