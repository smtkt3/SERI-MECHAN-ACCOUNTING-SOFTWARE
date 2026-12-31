-- Real PostgreSQL reservation and account activation on disposable DBs only.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser') THEN RAISE EXCEPTION 'Offline copy required'; END IF;
END $$;
DO $$
DECLARE t uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); op uuid; owner_id uuid:=gen_random_uuid(); uid uuid:=gen_random_uuid(); second_user uuid:=gen_random_uuid();
 sub uuid:=gen_random_uuid(); role_id uuid; invite uuid:=gen_random_uuid(); used int;
BEGIN
 SELECT tenant_id INTO STRICT op FROM platform.company_owner_history WHERE version=1;
 INSERT INTO platform.tenants(id,code,name,updated_at) VALUES(t,'owntest','Test company',now());
 INSERT INTO platform.companies(id,tenant_id,code,legal_name,updated_at) VALUES(c,t,'OWNTEST','Test company',now());
 INSERT INTO platform.subscription_plans(operator_id,name,terms) VALUES(op,'QA-Staff','{"edition":"MY"}');
 INSERT INTO platform.subscriptions(tenant_id,operator_id,company_id,code,profile,plan,cycle,price,starts,ends,trial,seats,branches,login)
 VALUES(t,op,c,'QA-Staff','{"edition":"MY"}','QA-Staff','Monthly',0,current_date,current_date+31,true,1,1,'qa-staff');
 INSERT INTO platform.users(id,display_name,primary_email,status,updated_at)
 VALUES(owner_id,'Owner QA','owner-qa@example.invalid','active',now()),(uid,'Staff QA','staff-qa@example.invalid','active',now()),(second_user,'Other QA','two-qa@example.invalid','active',now());
 INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
 VALUES(gen_random_uuid(),owner_id,'supabase',sub::text,'owner-qa@example.invalid','active',now());
 INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES(gen_random_uuid(),t,owner_id,'active',now());
 INSERT INTO platform.company_memberships(id,tenant_id,user_id,company_id,tenant_membership_id,status,updated_at)
 SELECT gen_random_uuid(),t,owner_id,c,id,'active',now() FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=owner_id;
 UPDATE platform.subscriptions SET owner_subject=sub WHERE tenant_id=t;
 SELECT id INTO STRICT role_id FROM platform.roles WHERE is_system AND code='company_admin' LIMIT 1;
 IF platform.company_owner(t,c) IS DISTINCT FROM owner_id OR (platform.subscriber_capacity(t,c,false)->>'staff')::int<>0 THEN RAISE EXCEPTION 'owner counted'; END IF;
 INSERT INTO platform.user_invitations(id,tenant_id,company_id,scope_level,role_id,email,token_hash,invited_by_user_id,expires_at,updated_at)
 VALUES(invite,t,c,'company',role_id,'staff-qa@example.invalid',repeat('a',64),owner_id,now()+interval '1 day',now());
 IF (platform.subscriber_capacity(t,c,false)->>'staff')::int<>1 THEN RAISE EXCEPTION 'invitation missing'; END IF;
 BEGIN
 INSERT INTO platform.user_invitations(id,tenant_id,company_id,scope_level,role_id,email,token_hash,invited_by_user_id,expires_at,updated_at)
 VALUES(gen_random_uuid(),t,c,'company',role_id,'two-qa@example.invalid',repeat('b',64),owner_id,now()+interval '1 day',now());
 RAISE EXCEPTION 'overbooked invitation';
 EXCEPTION WHEN check_violation THEN IF SQLERRM<>'SUBSCRIPTION_STAFF_LIMIT' THEN RAISE; END IF; END;
 UPDATE platform.user_invitations SET status='cancelled',cancelled_at=now(),cancelled_by_user_id=owner_id WHERE id=invite;
 IF (platform.subscriber_capacity(t,c,false)->>'staff')::int<>0 THEN RAISE EXCEPTION 'cancelled seat'; END IF;
 INSERT INTO platform.user_invitations(id,tenant_id,company_id,scope_level,role_id,email,token_hash,invited_by_user_id,expires_at,updated_at)
 VALUES(gen_random_uuid(),t,c,'company',role_id,'STAFF-qa@example.invalid',repeat('c',64),owner_id,now()+interval '1 day',now());
 INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES(gen_random_uuid(),t,uid,'active',now());
 IF (platform.subscriber_capacity(t,c,false)->>'staff')::int<>1 THEN RAISE EXCEPTION 'double count'; END IF;
 BEGIN
 INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES(gen_random_uuid(),t,second_user,'active',now());
 RAISE EXCEPTION 'overbooked staff';
 EXCEPTION WHEN check_violation THEN IF SQLERRM<>'SUBSCRIPTION_STAFF_LIMIT' THEN RAISE; END IF; END;
 UPDATE platform.user_invitations SET status='accepted',accepted_at=now(),accepted_by_user_id=uid WHERE tenant_id=t AND status='pending';
 UPDATE platform.tenant_memberships SET status='suspended' WHERE tenant_id=t AND user_id=uid;
 INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES(gen_random_uuid(),t,second_user,'active',now());
 BEGIN
 UPDATE platform.tenant_memberships SET status='active' WHERE tenant_id=t AND user_id=uid;
 RAISE EXCEPTION 'overbooked restore';
 EXCEPTION WHEN check_violation THEN IF SQLERRM<>'SUBSCRIPTION_STAFF_LIMIT' THEN RAISE; END IF; END;
END $$;
ROLLBACK;
\echo Staff seats, protected subscriber identity, reservations, cancellation, activation, suspension and restoration passed
