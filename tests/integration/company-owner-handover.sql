-- On socket-only disposable restores after operator enrolment, never on a running profile.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RAISE EXCEPTION 'Isolated company fixture required'; END IF;
END $$;
SET LOCAL jit=off;
SELECT h.tenant_id AS t,h.company_id AS c,h.owner_id AS actor,i.subject AS sub,co.timezone AS zone
FROM platform.company_owner_history h JOIN platform.external_identities i ON i.user_id=h.owner_id
JOIN platform.companies co ON co.id=h.company_id WHERE h.version=1 AND h.action='enrol' \gset
SET LOCAL TIME ZONE :'zone';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.verified_aal='aal2';
SET LOCAL app.journal_gateway='on';
SET LOCAL test.owner_sub=:'sub';

-- A synthetic second company administrator in this rollback-only fixture.
SELECT gen_random_uuid() AS other,gen_random_uuid() AS extra,gen_random_uuid() AS membership \gset
INSERT INTO platform.users(id,display_name,primary_email,status,updated_at) VALUES(:'other','QA successor','qa-succ@example.invalid','active',now());
INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at) VALUES(gen_random_uuid(),:'other','supabase',gen_random_uuid()::text,'qa-succ@example.invalid','active',now());
INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES(:'membership',:'t',:'other','active',now());
INSERT INTO platform.company_memberships(id,tenant_id,user_id,company_id,tenant_membership_id,status,updated_at)
VALUES(gen_random_uuid(),:'t',:'other',:'c',:'membership','active',now());
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at)
 VALUES(:'extra',:'t','qa_successor','Test administrator','company',false,now());
INSERT INTO platform.role_permissions(role_id,permission_id) SELECT :'extra',id FROM platform.permissions
 WHERE code IN ('platform.company.read','accounting.ledger.read','accounting.configuration.read','accounting.posting_config.manage','identity.user.invite','accounting.journal.post','accounting.journal.approve','travel.ticketing.read','travel.ticketing.cost','travel.ticketing.approve','travel.ticketing.post') AND is_implemented;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
VALUES(gen_random_uuid(),:'t',:'other',:'extra','company',:'c','active',now());
SET LOCAL test.successor=:'other';
DO $$
DECLARE s text:=current_setting('test.owner_sub'); p jsonb; nxt uuid; ns text; former uuid:=platform.current_actor_id();
BEGIN
 p:=finance.approval_settings(s,'aal2')->'ownership';
 nxt:=current_setting('test.successor')::uuid;
 IF NOT (p->'candidates' @> jsonb_build_array(jsonb_build_object('id',nxt))) THEN RAISE EXCEPTION 'Not eligible'; END IF;
 SELECT subject INTO STRICT ns FROM platform.external_identities WHERE user_id=nxt LIMIT 1;
 PERFORM finance.approval_settings(s,'aal2',jsonb_build_object('action','nominate','successor',nxt,'expectedVersion',1));
 BEGIN
  PERFORM finance.approval_settings(s,'aal2','{"action":"accept","expectedVersion":2}');
  RAISE EXCEPTION 'self acceptance';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('app.current_actor_id',nxt::text,true);
 p:=finance.approval_settings(ns,'aal2','{"action":"accept","expectedVersion":2}')->'ownership';
 IF (p->>'userId')::uuid IS DISTINCT FROM nxt THEN RAISE EXCEPTION 'transfer'; END IF;
 PERFORM set_config('app.current_actor_id',former::text,true);
 BEGIN
  PERFORM finance.approval_settings(s,'aal2',jsonb_build_object('action','configure','expectedVersion',3,'policy',p->'policy'));
  RAISE EXCEPTION 'former owner kept control';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'handoff passed';
END $$;
ROLLBACK;
