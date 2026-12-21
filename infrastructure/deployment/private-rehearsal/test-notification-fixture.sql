-- Disposable localhost only. No external mail or signed-in user credentials.
BEGIN;
DO $fixture$
DECLARE
  op uuid:=gen_random_uuid(); t uuid; c uuid; a uuid; sub uuid;
  site text; zone text; alias text; day date; result jsonb;
BEGIN
  IF current_database()<>'mail_qa' THEN RAISE EXCEPTION 'Wrong test installation'; END IF;
  PERFORM platform.bootstrap_upsert_tenant_hierarchy(op,'messages-operator','Synthetic operator','Asia/Kuala_Lumpur','[]'::jsonb);
  PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
  INSERT INTO platform.subscription_plans(operator_id,name,terms) VALUES(op,'Rehearsal','{}');
  FOREACH site IN ARRAY ARRAY['MY','BD'] LOOP
    t:=gen_random_uuid(); c:=gen_random_uuid(); a:=gen_random_uuid(); sub:=gen_random_uuid();
    zone:=CASE WHEN site='MY' THEN 'Asia/Kuala_Lumpur' ELSE 'Asia/Dhaka' END;
    alias:=CASE WHEN site='MY' THEN 'fic-admin@subscriber.serimechan.localhost' ELSE 'bd-admin@bd.serimechan.localhost' END;
    day:=(now() AT TIME ZONE zone)::date;
    PERFORM platform.bootstrap_upsert_tenant_hierarchy(t,'messages-'||lower(site),'Synthetic calendar',zone,
      jsonb_build_array(jsonb_build_object('id',c,'code',site,'legalName','Fixture','timezone',zone,
      'baseCurrency',CASE WHEN site='MY' THEN 'MYR' ELSE 'BDT' END,'branches','[]'::jsonb)));
    PERFORM platform.bootstrap_upsert_user_access(a,'Fixture',alias,false,'supabase',sub::text,t,c,null,
      'company_admin','company',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
    IF site='MY' THEN
      PERFORM set_config('app.internal_privileged_tenant_id',op::text,true);
      INSERT INTO platform.subscriptions(tenant_id,operator_id,company_id,code,profile,plan,cycle,price,starts,ends,trial,seats,branches,login,owner_subject)
       VALUES(t,op,c,'fic','{"edition":"MY"}','Rehearsal','Monthly',0,day-3,day+1,true,1,1,'fic-admin',sub);
      INSERT INTO platform.subscription_events(id,operator_id,actor_id,tenant_id,action,label,detail,fingerprint)
       VALUES(gen_random_uuid(),op,a,t,'renew','not for email','not for email','synthetic');
    END IF;
  END LOOP;
END $fixture$;
COMMIT;
