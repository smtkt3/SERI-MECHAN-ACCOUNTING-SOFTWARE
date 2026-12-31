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
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE s text:=current_setting('test.owner_sub'); a jsonb; p jsonb; v jsonb;
BEGIN
 a:=finance.approval_settings(s,'aal2')->'ownership';
 IF NOT (a->>'isOwner')::boolean OR a->>'userId' IS DISTINCT FROM platform.current_actor_id()::text THEN RAISE EXCEPTION 'owner'; END IF;
 p:=jsonb_set(a->'policy','{payment,owner}','{"mode":"limit","limit":"20.00"}');
 v:=jsonb_build_object('action','configure','expectedVersion',1,'policy',p);
 a:=finance.approval_settings(s,'aal2',v)->'ownership';
 IF a->>'version' IS DISTINCT FROM '2' OR a#>>'{policy,payment,owner,limit}' IS DISTINCT FROM '20.00' OR finance.payment_approval_active() OR accounting.direct_voucher_options(s)#>>'{limits,payment}' IS NOT NULL THEN RAISE EXCEPTION 'draft activated early'; END IF;
 BEGIN
  PERFORM finance.approval_settings(s,'aal2',v);
  RAISE EXCEPTION 'stale version accepted';
 EXCEPTION WHEN check_violation THEN IF SQLERRM<>'PAYMENT_APPROVAL_RULE_CHANGED' THEN RAISE; END IF; END;
 BEGIN
  PERFORM finance.approval_settings(s,'aal2',jsonb_set(v||'{"expectedVersion":2}','{policy,payment,owner,limit}','"-1"'));
  RAISE EXCEPTION 'negative threshold accepted';
 EXCEPTION WHEN check_violation THEN IF SQLERRM<>'PAYMENT_APPROVAL_RULE_INVALID' THEN RAISE; END IF; END;
END $$;
RESET ROLE;
DO $$
DECLARE u uuid:=platform.current_actor_id(); t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); other_id uuid; sub text;
BEGIN
 BEGIN
  UPDATE platform.tenant_memberships SET status='suspended' WHERE tenant_id=t AND user_id=u;
  RAISE EXCEPTION 'owner suspended';
 EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'COMPANY_OWNER_PROTECTED' THEN RAISE; END IF; END;
 BEGIN
  UPDATE platform.role_assignments SET status='revoked' WHERE tenant_id=t AND user_id=u AND status='active';
  RAISE EXCEPTION 'owner removed';
 EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'COMPANY_OWNER_PROTECTED' THEN RAISE; END IF; END;
 SELECT m.user_id,i.subject INTO STRICT other_id,sub FROM platform.company_memberships m JOIN platform.external_identities i ON i.user_id=m.user_id
 WHERE m.user_id<>u AND m.company_id=c AND m.status='active' LIMIT 1;
 PERFORM set_config('app.current_actor_id',other_id::text,true);
 BEGIN
   PERFORM finance.approval_settings(sub,'aal2','{"action":"cancel","expectedVersion":2}');
   RAISE EXCEPTION 'non-owner changed controls';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('app.current_actor_id',u::text,true);
END $$;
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
DECLARE rules jsonb; p jsonb; s text:=current_setting('test.owner_sub');
BEGIN
 SELECT jsonb_agg(jsonb_build_object('kind',k,'primaryId',platform.current_actor_id(),'fallbackId',current_setting('test.successor'),'secondId',NULL,'secondFrom',NULL,'emailEnabled',true,'escalateAfterHours',24))
 INTO rules FROM unnest(ARRAY['payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill']) k;
 p:=finance.approval_settings(s,'aal2',jsonb_build_object('expectedRevision',0,'enabled',false,'rules',rules));
 IF p->>'revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'routing setup'; END IF;
 IF finance.payment_approval_active() THEN RAISE EXCEPTION 'draft activated'; END IF;
 p:=finance.approval_settings(s,'aal2','{"action":"activation","expectedRevision":1,"enabled":true}');
 IF NOT finance.payment_approval_active() OR accounting.direct_voucher_options(s)#>>'{limits,payment}' IS DISTINCT FROM '20.00' THEN RAISE EXCEPTION 'limit'; END IF;
 IF finance.posting_gate((SELECT h FROM platform.company_owner_history h WHERE h.company_id=platform.current_company_id() ORDER BY version DESC LIMIT 1),
 current_setting('test.successor')::uuid,'payment')->>'mode' IS DISTINCT FROM 'review' THEN RAISE EXCEPTION 'staff gate'; END IF;
END $$;
SELECT a.id AS expense,b.account_id AS cash,co.base_currency AS cur
 FROM accounting.accounts a JOIN config.ticketing_cash_accounts b ON b.company_id=a.company_id
 JOIN platform.companies co ON co.id=a.company_id WHERE a.company_id=:'c' AND a.classification='expense'
 AND a.is_posting_account AND NOT a.is_control_account AND a.status='active' AND b.method='cash' LIMIT 1 \gset
SET LOCAL test.debit=:'expense';
SET LOCAL test.cash=:'cash';
SET LOCAL test.cur=:'cur';
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE s text:=current_setting('test.owner_sub'); cmd jsonb; result jsonb; replay jsonb; val text; a jsonb;
BEGIN
 FOREACH val IN ARRAY ARRAY['20.00','20.01','1.00'] LOOP
 cmd:=jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
 'description','Synthetic authority check','businessDate',current_date,'accountingDate',current_date,'voucherKind','payment',
 'lines',jsonb_build_array(
 jsonb_build_object('accountId',current_setting('test.debit'),'currency',current_setting('test.cur'),'amount',val,'direction','debit','classification','expense','payee','Test supplier'),
 jsonb_build_object('accountId',current_setting('test.cash'),'currency',current_setting('test.cur'),'amount',val,'direction','credit','classification','asset'))));
 IF val='20.00' THEN
  result:=accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,cmd)->'result';
  replay:=accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,cmd)->'result';
  IF result->>'journalId' IS NULL OR result->>'journalId' IS DISTINCT FROM replay->>'journalId' THEN RAISE EXCEPTION 'replay'; END IF;
  PERFORM set_config('test.journal',result->>'journalId',true);
 ELSE
  IF val='1.00' THEN
   a:=finance.approval_settings(s,'aal2')->'ownership';
   PERFORM finance.approval_settings(s,'aal2',jsonb_build_object('action','configure','expectedVersion',2,'policy',jsonb_set(a->'policy','{payment,owner}','{"mode":"review"}')));
   IF accounting.direct_voucher_options(s)->'kinds' ? 'payment' THEN RAISE EXCEPTION 'strict policy'; END IF;
  END IF;
  BEGIN
   PERFORM accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,cmd);
   RAISE EXCEPTION 'direct payment bypassed policy';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'PAYMENT_FINAL_APPROVAL_REQUIRED' THEN RAISE; END IF; END;
 END IF;
 END LOOP;
END $$;
RESET ROLE;
DO $$BEGIN
 IF (SELECT count(*) FROM audit.company_direct_decisions WHERE category='payment' AND amount=20 AND version=2)<>1
 OR (SELECT sum(base_debit)=20 AND sum(base_credit)=20 FROM accounting.journal_lines WHERE journal_id=current_setting('test.journal')::uuid) IS NOT TRUE
 THEN RAISE EXCEPTION 'unexpected ledger or duplicate posting'; END IF;
END $$;
\ir approval-centre.psql
\if :{?check_custom}
\ir custom-matrix.psql
\endif
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
\echo Owner, privileges, version, direct limit, strict review, blocked bypass, audit, replay and balanced ledger passed
