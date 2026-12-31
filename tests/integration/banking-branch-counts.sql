-- Use the network-disabled MY or BD duplicate only. Every fixture and count rolls back.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL OR
   current_database() NOT IN ('seri_bd_development','erp_phase07_browser') OR
   current_setting('test.branch_cash_restore',true) IS DISTINCT FROM 'isolated'
 THEN RAISE EXCEPTION 'Requires an isolated banking restore'; END IF;
END $guard$;
SELECT c.id AS company,c.tenant_id AS tenant,m.user_id AS actor,i.subject AS maker,
 b.id AS hq,c.timezone AS zone FROM platform.companies c JOIN platform.company_memberships m ON c.id=m.company_id
 JOIN platform.external_identities i ON i.user_id=m.user_id
 JOIN platform.branches b ON b.company_id=c.id AND b.code IN ('KUL-HQ','DAC') AND b.status='active'
 JOIN config.voucher_posting_rules vr ON vr.company_id=m.company_id AND vr.authority_ref='owner-managed-v1:'||m.user_id::text
 WHERE i.status='active' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.create')
 LIMIT 1 \gset
SET LOCAL TIME ZONE :'zone';
SELECT id AS cash FROM accounting.accounts WHERE company_id=:'company' AND account_subtype='cash_in_hand' AND is_posting_account AND status='active'
 ORDER BY code LIMIT 1 \gset
SELECT m.user_id AS reviewer,i.subject AS checker FROM platform.company_memberships m
 JOIN platform.external_identities i ON i.user_id=m.user_id
 WHERE m.company_id=:'company' AND m.user_id<>:'actor'
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.approve')
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.ledger.read')
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.account.read')
 ORDER BY m.user_id LIMIT 1 \gset
INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at)
 VALUES(gen_random_uuid(),:'tenant',:'company','QA-CASH','Branch cash scope test',now()) RETURNING id AS other \gset
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.operating_branch='';
SET LOCAL test.cash_id=:'cash';
SET LOCAL test.cash_maker=:'maker';
SET LOCAL test.cash_day='1999-12-31';
CREATE FUNCTION pg_temp.cash_check(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Daily cash assertion failed: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.cash_row() RETURNS jsonb LANGUAGE sql AS $$
 SELECT r FROM jsonb_array_elements(business.control_access(current_setting('test.cash_maker'),'daily-cash',
   jsonb_build_object('action','list','asOf',current_setting('test.cash_day')))->'rows') r WHERE r->>'id'=current_setting('test.cash_id')
$$;
CREATE FUNCTION pg_temp.must_reject(who text,section text,command jsonb,reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM business.control_access(who,section,command);
 RAISE EXCEPTION 'Should have rejected %',reason;
EXCEPTION WHEN OTHERS THEN IF SQLERRM<>reason THEN RAISE; END IF;
END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.cash_row()->>'stamp' AS company_stamp \gset
SELECT jsonb_build_object('action','count','day',current_setting('test.cash_day'),'source',:'cash','operationId',gen_random_uuid(),
 'version',0,'counted','9.00','staff',:'actor','stamp',:'company_stamp','note','QA consolidated') AS company_cmd \gset
SELECT pg_temp.cash_check(business.control_access(:'maker','daily-cash',:'company_cmd')->>'saved'='true','company count');
SET LOCAL app.operating_branch=:'hq';
SELECT pg_temp.cash_row()->>'stamp' AS hq_stamp \gset
SELECT pg_temp.cash_check((pg_temp.cash_row()->>'version')::int=0 AND :'company_stamp'<>:'hq_stamp','no inherited company count');
SELECT pg_temp.must_reject(:'maker','collections','{"action":"list"}','CONTROL_DENIED');
SELECT pg_temp.must_reject(:'maker','daily-cash',:'company_cmd','CONTROL_CHANGED');
SELECT :'company_cmd'::jsonb||jsonb_build_object('stamp',:'hq_stamp','operationId',gen_random_uuid(),'note','QA branch') AS hq_cmd \gset
SELECT pg_temp.cash_check(business.control_access(:'maker','daily-cash',:'hq_cmd')->>'saved'='true','branch count');
SELECT pg_temp.cash_check(business.control_access(:'maker','daily-cash',:'hq_cmd')->>'saved'='true','branch replay');
SELECT pg_temp.cash_check(pg_temp.cash_row()->>'state'='In review' AND pg_temp.cash_row()->>'version'='1','review status');
SELECT jsonb_build_object('action','approve','day',current_setting('test.cash_day'),'source',:'cash','operationId',gen_random_uuid(),
 'version',1,'note','QA checked') AS review \gset
SELECT pg_temp.must_reject(:'maker','daily-cash',:'review'::jsonb||jsonb_build_object('stamp',:'hq_stamp'),'CONTROL_DENIED');
SET LOCAL app.operating_branch=:'other';
SELECT pg_temp.cash_check(pg_temp.cash_row()->>'state'='Open' AND pg_temp.cash_row()->>'stamp'<>:'hq_stamp','branch stamp separation');
SELECT pg_temp.cash_check(jsonb_array_length(business.control_access(:'maker','daily-cash','{"action":"list"}')->'events')=0,'second branch history');
SELECT pg_temp.must_reject(:'maker','daily-cash',:'hq_cmd','CONTROL_CHANGED');
SET LOCAL app.operating_branch=:'hq';
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.must_reject(:'checker','daily-cash',:'review','CONTROL_CHANGED');
SELECT pg_temp.must_reject(:'checker','daily-cash',:'review'::jsonb||jsonb_build_object('stamp',:'company_stamp','action','return'),'CONTROL_CHANGED');
SELECT pg_temp.cash_check(business.control_access(:'checker','daily-cash',:'review'::jsonb||jsonb_build_object('stamp',:'hq_stamp'))->>'saved'='true','branch approval');
SET LOCAL app.operating_branch='';
SELECT pg_temp.must_reject(:'checker','daily-cash',:'review'::jsonb||jsonb_build_object('stamp',:'hq_stamp','operationId',gen_random_uuid()),'CONTROL_CHANGED');
SELECT pg_temp.cash_check(business.control_access(:'checker','daily-cash',:'review'::jsonb||jsonb_build_object('operationId',gen_random_uuid()))->>'saved'='true','company approval without stamp');
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.cash_check(pg_temp.cash_row()->>'state'='Approved' AND pg_temp.cash_row()->>'version'='2','company unchanged');
SET LOCAL app.operating_branch=:'hq';
SELECT pg_temp.cash_check(pg_temp.cash_row()->>'state'='Approved' AND pg_temp.cash_row()->>'version'='2','branch unchanged');
RESET ROLE;
SELECT pg_temp.cash_check((SELECT count(*)=4 FROM audit.control_events WHERE area='daily-cash' AND source=:'cash' AND key_day=current_setting('test.cash_day')::date),'independent audit records');
-- Narrow the synthetic maker to the alternate branch, then check direct gateway calls.
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,company_membership_id,branch_id,user_id,status,version,updated_at)
 SELECT gen_random_uuid(),:'tenant',:'company',m.id,:'other',:'actor','active',1,now() FROM platform.company_memberships m
 WHERE m.company_id=:'company' AND m.user_id=:'actor' RETURNING id AS assignment \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.operating_branch=:'other';
SELECT pg_temp.cash_check(pg_temp.cash_row()->>'state'='Open','assigned branch only');
SELECT pg_temp.must_reject(:'maker','daily-cash',:'hq_cmd','CONTROL_CHANGED');
SET LOCAL app.operating_branch=:'hq';
DO $scope$BEGIN
 PERFORM pg_temp.cash_row();
 RAISE EXCEPTION 'Cross-branch read was permitted';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END$scope$;
SET LOCAL app.operating_branch='';
SELECT pg_temp.must_reject(:'maker','daily-cash','{"action":"list"}','CONTROL_DENIED');
RESET ROLE;
UPDATE platform.branch_memberships SET status='revoked',version=version+1 WHERE id=:'assignment';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.must_reject(:'maker','daily-cash','{"action":"list"}','CONTROL_DENIED');
SELECT 'branch cash scope, staff restrictions and independent review passed';
ROLLBACK;
