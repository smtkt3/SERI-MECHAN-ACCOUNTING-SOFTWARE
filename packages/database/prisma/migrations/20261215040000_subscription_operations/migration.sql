BEGIN;
-- Only the authenticated operator gateway can request capacity for a subscriber.
-- Scoped settings revert on return, including when the function raises.
CREATE FUNCTION platform.subscriber_capacity(t uuid,c uuid,measure boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,platform

 AS $$
DECLARE old_t text:=current_setting('app.current_tenant_id',true); old_c text:=current_setting('app.current_company_id',true);
 old_l text:=current_setting('app.current_scope_level',true); old_i text:=current_setting('app.internal_privileged_tenant_id',true);
 staff bigint; branches_used bigint; bytes bigint; files_count bigint; reserved bigint; rows_size bigint;
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true),
    set_config('app.current_tenant_id',t::text,true),set_config('app.current_company_id',c::text,true),
    set_config('app.current_scope_level','company',true);
  SELECT count(*) INTO staff FROM platform.tenant_memberships WHERE tenant_id=t AND status='active';
  SELECT count(*) INTO branches_used FROM platform.branches WHERE tenant_id=t AND status='active';
  SELECT count(*),coalesce(sum(size),0) INTO files_count,bytes FROM integration.bsp_raw_objects WHERE tenant_id=t AND company_id=c;
  SELECT coalesce(sum(n),0) INTO reserved FROM (
    SELECT a.digest,max(a.size) n FROM integration.bsp_attempts a
    WHERE a.tenant_id=t AND a.company_id=c AND a.status='storage-pending'
      AND NOT EXISTS (SELECT 1 FROM integration.bsp_raw_objects r WHERE r.tenant_id=t AND r.company_id=c AND r.digest=a.digest)
    GROUP BY a.digest
  ) pending;
  IF measure THEN
    SELECT coalesce((SELECT sum(pg_column_size(b)) FROM platform.branches b WHERE b.tenant_id=t AND b.company_id=c),0)
       +coalesce((SELECT sum(pg_column_size(m)) FROM platform.tenant_memberships m WHERE m.tenant_id=t),0)
       +coalesce((SELECT sum(pg_column_size(d)) FROM travel.ticket_documents d WHERE d.tenant_id=t AND d.company_id=c),0)
       +coalesce((SELECT sum(pg_column_size(j)) FROM accounting.journal_entries j WHERE j.tenant_id=t AND j.company_id=c),0)
       +coalesce((SELECT sum(pg_column_size(l)) FROM accounting.journal_lines l WHERE l.tenant_id=t AND l.company_id=c),0)
    INTO rows_size;
  END IF;
  PERFORM set_config('app.current_tenant_id',coalesce(old_t,''),true),set_config('app.current_company_id',coalesce(old_c,''),true),
   set_config('app.current_scope_level',coalesce(old_l,''),true),set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true);
  RETURN jsonb_build_object('staff',staff,'branches',branches_used,'files',files_count,'fileBytes',bytes,'reservedBytes',reserved,'rowBytes',rows_size);
END $$;
REVOKE ALL ON FUNCTION platform.subscriber_capacity(uuid,uuid,boolean) FROM PUBLIC,erp_app_runtime;

-- Reserve a digest before the BSP upload leaves the transaction. Retries and
-- already stored evidence are counted once. Existing reads always remain available.
CREATE FUNCTION platform.check_subscriber_upload() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,platform AS $$
DECLARE old_i text:=current_setting('app.internal_privileged_tenant_id',true); account platform.subscriptions; capacity jsonb; quota bigint;
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id',NEW.tenant_id::text,true);
  SELECT * INTO account FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id;
  IF NOT FOUND THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN NEW; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',account.operator_id::text,true);
  SELECT * INTO STRICT account FROM platform.subscriptions WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id FOR UPDATE;
  quota:=(account.profile->>'storageMiB')::bigint*1048576;
  IF quota IS NULL OR EXISTS(SELECT 1 FROM integration.bsp_raw_objects WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND digest=NEW.digest)
     OR EXISTS(SELECT 1 FROM integration.bsp_attempts WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND digest=NEW.digest AND status='storage-pending' AND size=NEW.size)
     THEN PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN NEW; END IF;
  capacity:=platform.subscriber_capacity(NEW.tenant_id,NEW.company_id,false);
  IF (capacity->>'fileBytes')::bigint+(capacity->>'reservedBytes')::bigint+NEW.size>quota THEN
    RAISE EXCEPTION 'SUBSCRIPTION_FILE_LIMIT' USING ERRCODE='23514';
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform.check_subscriber_upload() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER subscriber_file_limit BEFORE INSERT ON integration.bsp_attempts FOR EACH ROW
 WHEN (NEW.status='storage-pending') EXECUTE FUNCTION platform.check_subscriber_upload();
CREATE TRIGGER subscriber_raw_limit BEFORE INSERT ON integration.bsp_raw_objects FOR EACH ROW EXECUTE FUNCTION platform.check_subscriber_upload();

CREATE FUNCTION platform.subscription_cutoff() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,platform AS $$
DECLARE old_i text:=current_setting('app.internal_privileged_tenant_id',true); since bigint;
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id',platform.current_tenant_id()::text,true);
  SELECT (profile->>'revokedAt')::bigint INTO since FROM platform.subscriptions WHERE tenant_id=platform.current_tenant_id();
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN since;
END $$;
REVOKE ALL ON FUNCTION platform.subscription_cutoff() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_cutoff() TO erp_app_runtime;

CREATE FUNCTION platform.subscriber_portal(subject text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,platform AS $$
DECLARE old_i text:=current_setting('app.internal_privileged_tenant_id',true); response jsonb; t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); s platform.subscriptions; is_owner boolean; principal jsonb;
BEGIN
  IF t IS NULL OR c IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'company' OR platform.current_actor_id() IS NULL THEN RAISE insufficient_privilege; END IF;
  principal:=platform.resolve_user_memberships('supabase',subject);
  IF (principal->'user'->>'id')::uuid IS DISTINCT FROM platform.current_actor_id()
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(principal->'companyMemberships') m WHERE m->>'tenantId'=t::text AND m->>'companyId'=c::text AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')
    THEN RAISE insufficient_privilege; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
  SELECT * INTO STRICT s FROM platform.subscriptions WHERE tenant_id=t AND company_id=c AND NOT suspended;
  is_owner:=coalesce(s.owner_subject::text=subject,false);
  PERFORM set_config('app.internal_privileged_tenant_id',s.operator_id::text,true);
  response:=jsonb_strip_nulls(jsonb_build_object('owner',is_owner,
    'loginEmail',CASE WHEN is_owner THEN s.profile->>'email' END,
    'pendingEmail',CASE WHEN is_owner THEN s.profile->>'pendingEmail' END,
    'messages',coalesce((SELECT jsonb_agg(x) FROM (SELECT occurred AS at,action,detail FROM platform.subscription_events
       WHERE operator_id=s.operator_id AND tenant_id=t AND action='announce' ORDER BY occurred DESC LIMIT 10) x),'[]'::jsonb)));
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_i,''),true); RETURN response;
END $$;
REVOKE ALL ON FUNCTION platform.subscriber_portal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscriber_portal(text) TO erp_app_runtime;
CREATE OR REPLACE FUNCTION platform.subscription_console(subject text, assurance text, request_id uuid, fingerprint text, cmd jsonb, new_subject uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,platform AS $$
DECLARE
  opts jsonb; page_no integer; lim integer;
  op uuid:=platform.current_tenant_id(); actor uuid:=platform.current_actor_id();
  business_info jsonb; auth jsonb; target uuid:=(cmd->>'id')::uuid; co uuid; uid uuid;
  d date:=(statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  a text:=cmd->>'action'; s platform.subscriptions; p platform.subscription_plans;
  prior_event platform.subscription_events; label text; detail text:=''; amt numeric(20,2); reference text;
  res jsonb; ops_role uuid; affected int;
  my_permissions CONSTANT text[] := ARRAY[
    'accounting.account.create',
    'accounting.account.deactivate',
    'accounting.account.export',
    'accounting.account.import',
    'accounting.account.update',
    'accounting.coa.manage',
    'accounting.configuration.approve',
    'accounting.configuration.manage',
    'accounting.control_account.manage',
    'accounting.currency.manage',
    'accounting.dimension.manage',
    'accounting.document_numbering.manage',
    'accounting.exchange_rate.approve',
    'accounting.exchange_rate.manage',
    'accounting.financial_year.manage',
    'accounting.journal.approve',
    'accounting.journal.backdate',
    'accounting.journal.create',
    'accounting.journal.post',
    'accounting.journal.reverse',
    'accounting.ledger.read',
    'accounting.period.lock',
    'accounting.period.manage',
    'accounting.period.reopen',
    'accounting.posting_config.manage',
    'accounting.refund_policy.approve',
    'finance.cheque.deposit_company',
    'operations.exceptions.assign',
    'operations.exceptions.configure',
    'operations.exceptions.export',
    'operations.exceptions.read',
    'operations.exceptions.scan',
    'operations.exceptions.verify',
    'operations.exceptions.work',
    'travel.master.manage',
    'travel.master.read',
    'travel.reporting.read',
    'travel.ticketing.approve',
    'travel.ticketing.collect',
    'travel.ticketing.collect_company_items',
    'travel.ticketing.correct',
    'travel.ticketing.cost',
    'travel.ticketing.draft',
    'travel.ticketing.link_company_sales',
    'travel.ticketing.pay',
    'travel.ticketing.pay_company_items',
    'travel.ticketing.post',
    'travel.ticketing.read',
    'travel.ticketing.refund_company_sources',
    'travel.ticketing.supervise_sales'
  ];
BEGIN
  IF op IS NULL OR actor IS NULL OR platform.current_scope_level() IS DISTINCT FROM 'tenant'
     OR assurance IS NULL OR assurance NOT IN ('aal1','aal2') THEN RAISE insufficient_privilege; END IF;
  auth:=platform.resolve_user_memberships('supabase',subject);
  IF auth IS NULL OR (auth->'user'->>'id')::uuid IS DISTINCT FROM actor
    OR NOT (auth->'user' @> '{"isPlatformAdmin":true,"status":"active","identityStatus":"active"}')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(auth->'roleAssignments') r WHERE r->>'tenantId'=op::text
      AND r->>'roleCode'='platform_super_admin' AND r->>'scopeLevel'='platform' AND r->>'status'='active' AND r->'permissions' ? 'platform.tenant.manage')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(auth->'tenantMemberships') m
      WHERE m->>'tenantId'=op::text AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    THEN RAISE insufficient_privilege; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
  -- ADR-037. Independent of session cookies, launch flags and caller-supplied dates.
  IF assurance='aal1' OR op='019b4a00-0faa-7000-8000-000000000067' THEN
    IF current_database()<>'seri_subscriptions_test'
       OR op<>'019b4a00-0faa-7000-8000-000000000067'
       OR auth->'user'->>'primaryEmail' IS DISTINCT FROM 'super-admin@test.platform.serimechan.localhost'
       OR NOT EXISTS (SELECT 1 FROM platform.tenants t WHERE t.id=op
          AND t.code='platform-test-operator'
          AND t.created_at <= clock_timestamp()
          AND clock_timestamp() < t.created_at + interval '168 hours')
      THEN RAISE insufficient_privilege; END IF;
  END IF;
  IF a='browse' THEN
    opts:=cmd->'query';
    page_no:=greatest(1,least(1000000,coalesce((opts->>'page')::int,1)));
    lim:=CASE WHEN opts->>'view'='overview' THEN 5 ELSE 20 END;
    WITH base AS MATERIALIZED (
      SELECT b.*, CASE WHEN b.suspended THEN 'Suspended' WHEN b.starts>d THEN 'Scheduled' WHEN b.ends<d THEN 'Expired'
          WHEN b.trial THEN 'Trial' ELSE 'Active' END AS state,
        CASE WHEN b.trial THEN 0 ELSE b.price-b.paid END AS balance,
        CASE WHEN opts->>'view' IN ('usage','overview','reports') OR opts->>'filter'='Near capacity'
          THEN platform.subscriber_capacity(b.tenant_id,b.company_id,opts->>'view'='usage' AND opts->>'target'=b.tenant_id::text) END AS meter
      FROM platform.subscriptions b WHERE b.operator_id=op
    ), directory AS MATERIALIZED (
      SELECT b.*,coalesce(((meter->>'fileBytes')::bigint+(meter->>'reservedBytes')::bigint)*10 >= (profile->>'storageMiB')::bigint*1048576*8,false) AS near_limit FROM base b
    ), matched AS (
      SELECT b.* FROM directory b WHERE
        (opts->>'target' IS NULL OR b.tenant_id=(opts->>'target')::uuid)
        AND strpos(lower(concat_ws(' ',b.code,b.profile->>'name',b.profile->>'owner',b.profile->>'email',b.plan)),lower(coalesce(opts->>'search','')))>0
        AND CASE opts->>'filter'
          WHEN 'All' THEN true WHEN 'Expiring' THEN NOT b.suspended AND b.ends BETWEEN d AND d+30
          WHEN 'Unpaid' THEN b.starts<=d AND b.balance>0
          WHEN 'Unlinked' THEN b.owner_subject IS NULL
          WHEN 'Pending email' THEN b.profile->>'pendingEmail' IS NOT NULL
          WHEN 'Near capacity' THEN b.near_limit ELSE b.state=opts->>'filter' END
    ), recent AS (
      SELECT b.* FROM matched b ORDER BY CASE WHEN opts->>'view'='subscriptions' THEN b.ends END,b.created DESC,b.code LIMIT lim OFFSET (page_no-1)*lim
    ), history AS (
      SELECT e.id,e.tenant_id AS target,e.action,e.label,e.occurred AS at,e.detail,u.display_name AS actor,
        CASE WHEN e.action='support' THEN EXISTS(SELECT FROM platform.subscription_events z WHERE z.operator_id=op AND z.action='resolve' AND z.ref='ticket/'||e.id::text) END AS closed
      FROM platform.subscription_events e LEFT JOIN platform.users u ON u.id=e.actor_id
      WHERE e.operator_id=op AND (opts->>'target' IS NULL OR e.tenant_id=(opts->>'target')::uuid)
      AND CASE opts->>'view' WHEN 'billing' THEN e.action='payment'
         WHEN 'security' THEN e.action IN ('invite','reset','changeEmail','syncEmail','cancelEmail','revoke','suspend','resume')
         WHEN 'support' THEN e.action IN ('support','resolve','announce') ELSE true END
    )
    SELECT jsonb_build_object('today',d,
      'plans',coalesce((SELECT jsonb_agg(terms||jsonb_build_object('version',p2.version) ORDER BY (terms->>'seats')::int,name) FROM platform.subscription_plans p2 WHERE operator_id=op),'[]'::jsonb),
      'events',coalesce((SELECT jsonb_agg((jsonb_strip_nulls(to_jsonb(h))||jsonb_build_object('target',h.target)) ORDER BY at DESC,h.id) FROM
         (SELECT * FROM history ORDER BY at DESC,id LIMIT 20 OFFSET CASE WHEN opts->>'view' IN ('activity','support') THEN (page_no-1)*20 ELSE 0 END) h),'[]'::jsonb),
      'collected',coalesce((SELECT sum(amount) FROM platform.subscription_events WHERE operator_id=op),0)::text,
      'monthlyRevenue',round(coalesce(sum(CASE WHEN cycle='Yearly' THEN price/12 ELSE price END) FILTER(WHERE state='Active'),0),2)::text,
      'outstanding',coalesce(sum(balance) FILTER(WHERE starts<=d),0)::text,
      'summary',jsonb_build_object('total',count(*),'active',count(*) FILTER(WHERE state='Active'),
        'trial',count(*) FILTER(WHERE state='Trial'),'suspended',count(*) FILTER(WHERE suspended),
        'expiring',count(*) FILTER(WHERE NOT suspended AND ends BETWEEN d AND d+30),
        'unlinked',count(*) FILTER(WHERE owner_subject IS NULL),'expired',count(*) FILTER(WHERE state='Expired'),
        'unpaid',count(*) FILTER(WHERE balance>0 AND starts<=d),'matched',(SELECT count(*) FROM matched),
        'staff',coalesce(sum((meter->>'staff')::int),0),'files',coalesce(sum((meter->>'files')::int),0),
        'bytes',coalesce(sum((meter->>'fileBytes')::bigint),0),'near',count(*) FILTER(WHERE near_limit),
        'events',(SELECT count(*) FROM history),
        'openTickets',(SELECT count(*) FROM platform.subscription_events e WHERE e.operator_id=op AND e.action='support'
         AND NOT EXISTS(SELECT FROM platform.subscription_events z WHERE z.operator_id=op AND z.action='resolve' AND z.ref='ticket/'||e.id::text)),
        'forecast',coalesce(sum(price) FILTER(WHERE state='Active' AND ends BETWEEN d AND d+30),0)::text,
        'counts',coalesce((SELECT jsonb_agg(x) FROM (SELECT plan AS name,count(*) AS count FROM base GROUP BY plan)x),'[]'::jsonb),
        'months',(SELECT jsonb_agg(jsonb_build_object('month',to_char(m,'YYYY-MM'),
            'created',(SELECT count(*) FROM base WHERE created>=m AND created<m+interval '1 month'),
            'collected',coalesce((SELECT sum(e.amount) FROM platform.subscription_events e WHERE e.operator_id=op AND e.action='payment' AND
                e.occurred>=m AT TIME ZONE 'Asia/Kuala_Lumpur' AND e.occurred<(m+interval '1 month') AT TIME ZONE 'Asia/Kuala_Lumpur'),0)::text)
          ORDER BY m) FROM generate_series(date_trunc('month',d::timestamp)-interval '11 months',date_trunc('month',d::timestamp),interval '1 month') AS m)),
      'businesses',coalesce((SELECT jsonb_agg((b.profile-'revokedAt')||jsonb_build_object(
        'edition','MY','id',b.tenant_id,'companyId',b.company_id,'code',b.code,'plan',b.plan,'cycle',b.cycle,
        'price',b.price::text,'paid',b.paid::text,'due',b.balance::text,'seats',b.seats,'branches',b.branches,
        'suspended',b.suspended,'trial',b.trial,'start',b.starts,'end',b.ends,'created',b.created,
        'version',b.version,'login',b.login,'linked',b.owner_subject IS NOT NULL,'status',b.state)||
        jsonb_build_object('usage',coalesce(b.meter,platform.subscriber_capacity(b.tenant_id,b.company_id,opts->>'target' IS NOT NULL)))
        ORDER BY CASE WHEN opts->>'view'='subscriptions' THEN b.ends END,b.created DESC,b.code) FROM recent b),'[]'::jsonb))
      INTO res FROM directory;
    RETURN res;
  END IF;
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
      'businesses',coalesce(jsonb_agg((b.profile-'revokedAt')||jsonb_build_object('id',tenant_id,'companyId',company_id,'code',code,'plan',plan,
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
  business_info:=business_info||jsonb_build_object('contactEmail',coalesce(cmd->>'contactEmail',''),'billingEmail',coalesce(cmd->>'billingEmail',''));
  IF a IN ('create','profile') AND (EXISTS(SELECT FROM platform.subscriptions b WHERE b.operator_id=op AND b.tenant_id IS DISTINCT FROM target AND lower(cmd->>'email') IN (lower(b.profile->>'email'),lower(b.profile->>'pendingEmail')))
    OR (a='profile' AND s.owner_subject IS NOT NULL AND lower(cmd->>'email')<>lower(s.profile->>'email'))) THEN
    RETURN '{"error":"Sign-in email is linked or in use. Use the verified change process."}'; END IF;
  IF a='plan' THEN
    SELECT * INTO p FROM platform.subscription_plans WHERE operator_id=op AND lower(name)=lower(cmd->>'name');
    IF coalesce(p.version,0)<>(cmd->>'version')::int OR (p.name IS NOT NULL AND p.name<>cmd->>'name') THEN RETURN '{"error":"Plan already exists or has changed."}'; END IF;
    label:=cmd->>'name'; detail:='Updated plan defaults';
    INSERT INTO platform.subscription_plans(operator_id,name,terms) VALUES(op,label,cmd-'action'-'version')
      ON CONFLICT(operator_id,name) DO UPDATE SET terms=EXCLUDED.terms,version=subscription_plans.version+1;
  ELSIF a='create' THEN
    IF coalesce(cmd->>'edition','MY')<>'MY' THEN RETURN '{"error":"This accounting edition is unavailable."}'; END IF;
    business_info:=business_info||jsonb_build_object('edition','MY','branchName',coalesce(cmd->>'branchName','HQ'),'storageMiB',cmd->'storageMiB');
    IF EXISTS(SELECT 1 FROM platform.subscriptions WHERE code=cmd->>'code') THEN RETURN '{"error":"Business code is in use."}'; END IF;
    target:=accounting.journal_uuid_v7(); co:=accounting.journal_uuid_v7(); label:=cmd->>'name'; detail:=cmd->>'plan';
    PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
    INSERT INTO platform.tenants(id,code,name,default_timezone,updated_at) VALUES(target,cmd->>'code',label,'Asia/Kuala_Lumpur',now());
    INSERT INTO platform.companies(id,tenant_id,code,legal_name,registration_number,base_currency,timezone,updated_at)
      VALUES(co,target,upper(cmd->>'code'),label,nullif(cmd->>'registration',''),'MYR','Asia/Kuala_Lumpur',now());
    INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at) VALUES(accounting.journal_uuid_v7(),target,co,'HQ',business_info->>'branchName',now());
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
    UPDATE platform.subscriptions SET profile=profile||business_info,version=version+1 WHERE tenant_id=target;
    label:=cmd->>'name'; detail:='Updated business information';
  ELSIF a='terms' THEN
    IF s.paid>0 AND ((cmd->>'price')::numeric<s.paid OR (cmd->>'trial')::boolean OR s.starts<>(cmd->>'start')::date)
      THEN RETURN '{"error":"A paid term must retain its start date and cover all recorded payments."}'; END IF;
    PERFORM set_config('app.internal_privileged_tenant_id',target::text,true);
    IF (SELECT count(*) FROM platform.branches WHERE tenant_id=target AND status='active')>(cmd->>'branches')::int OR
       (SELECT count(*) FROM platform.tenant_memberships WHERE tenant_id=target AND status='active')>(cmd->>'seats')::int THEN
       RETURN '{"error":"The selected limits are below current usage."}'; END IF;
    PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
    UPDATE platform.subscriptions SET profile=CASE WHEN cmd ? 'storageMiB' THEN profile||jsonb_build_object('storageMiB',cmd->'storageMiB') ELSE profile END,plan=cmd->>'plan', cycle=cmd->>'cycle',price=(cmd->>'price')::numeric,
      starts=(cmd->>'start')::date, ends=(cmd->>'end')::date,trial=(cmd->>'trial')::boolean,
      seats=(cmd->>'seats')::int,branches=(cmd->>'branches')::int,version=version+1 WHERE tenant_id=target;
    detail:=(cmd->>'plan')||' · '||(cmd->>'cycle');
  ELSIF a='payment' THEN
    IF lower(btrim(cmd->>'reference')) LIKE 'ticket/%' THEN RETURN '{"error":"Reserved support ticket reference."}'; END IF;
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
  ELSIF a IN ('reset','changeEmail','syncEmail','cancelEmail','revoke','support','resolve','announce') THEN
    IF assurance<>'aal2' AND a NOT IN ('support','resolve','announce') THEN RAISE insufficient_privilege; END IF;
    IF a IN ('reset','changeEmail','syncEmail','cancelEmail') AND (s.owner_subject IS NULL OR s.suspended)
      THEN RETURN '{"error":"An active, linked administrator is required."}'; END IF;
    IF a='reset' THEN
      IF EXISTS(SELECT FROM platform.subscription_events e WHERE e.operator_id=op AND e.tenant_id=target AND e.action='reset' AND e.occurred>now()-interval '1 minute')
        THEN RETURN '{"error":"Wait a minute before requesting another recovery email."}'; END IF;
      detail:='Recovery requested · '||(cmd->>'reason');
    ELSIF a='changeEmail' THEN
      IF s.profile->>'pendingEmail' IS NOT NULL OR lower(cmd->>'newEmail')=lower(s.profile->>'email') OR EXISTS(
        SELECT FROM platform.subscriptions b WHERE b.operator_id=op AND lower(cmd->>'newEmail') IN (lower(b.profile->>'email'),lower(b.profile->>'pendingEmail')))
        THEN RETURN '{"error":"Finish the pending change or choose an unused address."}'; END IF;
      UPDATE platform.subscriptions SET profile=profile||jsonb_build_object('pendingEmail',lower(cmd->>'newEmail')),version=version+1 WHERE tenant_id=target;
      detail:='Owner confirmation requested · '||(cmd->>'reason');
    ELSIF a='syncEmail' THEN
      IF s.profile->>'pendingEmail' IS NULL THEN RETURN '{"error":"No email change is pending."}'; END IF;
      IF new_subject IS NULL THEN RETURN jsonb_build_object('subject',s.owner_subject,'email',s.profile->>'pendingEmail'); END IF;
      IF new_subject<>s.owner_subject THEN RAISE insufficient_privilege; END IF;
      UPDATE platform.subscriptions SET profile=(profile-'pendingEmail')||jsonb_build_object('email',s.profile->>'pendingEmail'),version=version+1 WHERE tenant_id=target;
      detail:='Verified sign-in email synchronized';
    ELSIF a='cancelEmail' THEN
      IF s.profile->>'pendingEmail' IS NULL THEN RETURN '{"error":"No email change is pending."}'; END IF;
      UPDATE platform.subscriptions SET profile=profile-'pendingEmail',version=version+1 WHERE tenant_id=target;
      detail:='Email proposal cancelled';
    ELSIF a='revoke' THEN
      UPDATE platform.subscriptions SET profile=profile||jsonb_build_object('revokedAt',floor(extract(epoch from clock_timestamp()))::bigint),version=version+1 WHERE tenant_id=target;
      detail:='Fresh sign-in required · '||(cmd->>'reason');
    ELSIF a='support' THEN
      detail:=(cmd->>'priority')||' · '||(cmd->>'subject');
    ELSIF a='resolve' THEN
      IF NOT EXISTS(SELECT FROM platform.subscription_events e WHERE e.id=(cmd->>'ticketId')::uuid AND e.operator_id=op AND e.tenant_id=target AND e.action='support') THEN RAISE insufficient_privilege; END IF;
      reference:='ticket/'||(cmd->>'ticketId');
      IF EXISTS(SELECT FROM platform.subscription_events e WHERE e.operator_id=op AND e.ref=reference) THEN RETURN '{"error":"This ticket has already been resolved."}'; END IF;
      detail:=cmd->>'resolution';
    ELSE
      detail:=cmd->>'message';
    END IF;
  ELSIF a='invite' THEN
    IF s.suspended THEN RETURN '{"error":"Resume the business before inviting an administrator."}'; END IF;
    IF new_subject IS NULL THEN RETURN jsonb_build_object('login',s.login,'subject',s.owner_subject,'email',s.profile->>'email'); END IF;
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
        VALUES(ops_role,target,'subscriber_operations','Malaysian accounting administrator','company',false,'active',now());
      INSERT INTO platform.role_permissions(role_id,permission_id)
        SELECT ops_role,pr.id FROM platform.permissions pr
        WHERE pr.code=ANY(my_permissions) AND pr.is_implemented AND pr.scope_level='company';
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected<>cardinality(my_permissions) THEN
        RAISE EXCEPTION 'Incomplete Malaysian subscriber permission catalogue';
      END IF;
      INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
        SELECT accounting.journal_uuid_v7(),target,uid,r.id,'company',s.company_id,'active',now() FROM platform.roles r
        WHERE r.status='active' AND r.scope_level='company'
          AND ((r.is_system AND r.code='company_admin') OR (r.id=ops_role AND r.tenant_id=target));
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected<>2 THEN RAISE EXCEPTION 'Incomplete subscriber administrator assignment'; END IF;
      PERFORM set_config('app.internal_user_provisioning','',true);
      PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
      INSERT INTO audit.security_events(id,tenant_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
        VALUES(accounting.journal_uuid_v7(),op,actor,subject,'subscription',target::text,
          'subscription.administrator.provisioned','success',request_id::text,
          jsonb_build_object('companyId',s.company_id,'userId',uid,'roleId',ops_role,'scope','company',
            'baseRole','company_admin','additionalPermissions',my_permissions,'assurance',assurance));
      UPDATE platform.subscriptions SET owner_subject=new_subject,version=version+1 WHERE tenant_id=target;
    END IF;
    detail:='Issued a local activation link';
  ELSE RAISE insufficient_privilege;
  END IF;
  INSERT INTO platform.subscription_events(id,operator_id,actor_id,tenant_id,action,label,detail,amount,ref,fingerprint)
    VALUES(request_id,op,actor,target,a,label,detail,amt,reference,fingerprint);
  INSERT INTO audit.security_events(id,tenant_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
    VALUES(accounting.journal_uuid_v7(),op,actor,subject,'subscription',coalesce(target,op)::text,'subscription.'||a,'success',request_id::text,jsonb_build_object('action',a,'assurance',assurance));
  IF a='reset' THEN RETURN jsonb_build_object('id',target,'subject',s.owner_subject,'email',s.profile->>'email'); END IF;
  RETURN jsonb_build_object('id',target);
EXCEPTION WHEN unique_violation THEN RETURN '{"error":"This code, reference or login already exists."}';
END $$;
REVOKE ALL ON FUNCTION platform.subscription_console(text,text,uuid,text,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_console(text,text,uuid,text,jsonb,uuid) TO erp_app_runtime;
COMMIT;
