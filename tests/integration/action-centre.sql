-- Only disconnected, disposable MY and BD restores. psql -v ON_ERROR_STOP=1 -v c=<company UUID>
BEGIN;
DO $$ BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'disconnected copies only'; END IF;
END $$;
SELECT m.tenant_id t,m.company_id c,m.user_id actor,i.subject sub FROM platform.company_memberships m
JOIN platform.external_identities i ON m.user_id=i.user_id WHERE m.company_id=:'c' AND m.user_id=(select owner_id from platform.company_owner_history where company_id=:'c' order by version desc limit 1) LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_tenant_id=:'t';SET LOCAL app.current_company_id=:'c';SET LOCAL app.current_scope_level='company';SET LOCAL app.current_actor_id=:'actor';
SET LOCAL jit=off;

SELECT business.exception_policy(:'sub',NULL,'aal2') AS old \gset
SELECT business.exception_policy(:'sub',jsonb_build_object('expectedVersion',(:'old'::jsonb->>'version')::int,'followUpDays',2,'upcomingDays',3,'longRunningDays',7,'remindersEnabled',true,'actionRules',jsonb_build_object('hour',0,'dailyEmail',true,'escalateAfter',1,'routes',jsonb_build_array(jsonb_build_object('category','receivables','priority','high','staff',:'actor')))),'aal2')->>'version';
SELECT business.exception_scan(:'sub');
RESET ROLE;
INSERT INTO business.exception_cases(tenant_id,company_id,reference,rule,source_type,source_id,source_permissions,category,title,description,department,priority,source_condition,amount,currency,recommended_action,deadline,created_by,modified_by)
SELECT :'t',:'c','TEST-'||n,'customer-debt-due','ticketing',gen_random_uuid()::text,ARRAY['travel.reporting.read'],'receivables','Example debt','Synthetic sample','Collections',3,'active','10.50',CASE WHEN current_database()='seri_bd_development' THEN 'BDT' ELSE 'MYR' END,'Check document',now()-interval '3 days',:'actor',:'actor' FROM generate_series(1,25)n;
SELECT business.action_route(:'sub',business.exception_authorize(:'sub','operations.exceptions.scan'),:'t',:'c');
SET LOCAL ROLE erp_app_runtime;
SELECT business.exception_page(:'sub','{"search":"Example debt","view":"my","grouped":true,"pageSize":1}') AS grouped \gset
SELECT :'grouped'::jsonb->>'caseTotal',:'grouped'::jsonb#>>'{items,0,groupAmount}',:'grouped'::jsonb#>>'{items,0,severity}';
SELECT 1/(((:'grouped'::jsonb#>>'{items,0,groupCount}')::int=25 AND (:'grouped'::jsonb#>>'{items,0,groupAmount}')::numeric=262.50 AND (:'grouped'::jsonb#>>'{items,0,severity}')='critical') IS TRUE)::int;
SELECT business.exception_page(:'sub',jsonb_build_object('cluster',:'grouped'::jsonb#>>'{items,0,groupId}','pageSize',10,'page',3)) AS subpage \gset
SELECT 1/((jsonb_array_length(:'subpage'::jsonb->'items')=5)::int);
SELECT :'subpage'::jsonb#>>'{items,0,id}' AS xid \gset
SELECT business.exception_edit(:'sub',:'xid','{"action":"start","expectedVersion":2}','aal2')->>'status';
SELECT business.exception_edit(:'sub',:'xid','{"action":"request_verification","expectedVersion":3}','aal2')->>'status';
SELECT business.exception_detail(:'sub',:'xid') AS detail \gset
SELECT 1/(((:'detail'::jsonb->>'status'='awaiting_verification' AND NOT (:'detail'::jsonb->'allowedActions' ? 'resolve')
 AND jsonb_array_length(:'detail'::jsonb->'activity')=3) IS TRUE)::int);
-- Verify a simulated request from a different staff member against the real mapping detector.
RESET ROLE;
INSERT INTO business.exception_cases(tenant_id,company_id,reference,rule,source_type,source_id,source_permissions,category,title,description,department,priority,source_condition,recommended_action,created_by,modified_by,status,verification_requested_by)
SELECT :'t',:'c','TEST-MAP','control-mapping-missing','ticketing','default-trade-controls',ARRAY['travel.reporting.read','accounting.ledger.read'],'reconciliations','Example mapping','Synthetic sample','Finance',2,'cleared','Check mappings',user_id,user_id,'awaiting_verification',user_id FROM platform.company_memberships WHERE company_id=:'c' AND user_id<>:'actor' AND status='active' LIMIT 1 RETURNING id AS mapping \gset
SET LOCAL ROLE erp_app_runtime;
SELECT business.exception_edit(:'sub',:'mapping','{"action":"resolve","expectedVersion":1,"note":"Independent reconciliation confirmed"}','aal2')->>'status' AS result \gset
SELECT 1/((:'result'='resolved')::int);
SELECT 1/(((business.exception_page(:'sub','{"search":"Example mapping","view":"resolved","resolvedToday":true}')->>'total')::int=1)::int);
SELECT business.exception_scan(:'sub');
RESET ROLE;
SET LOCAL app.current_actor_id='';
SET LOCAL SESSION AUTHORIZATION erp_mail_box;
SELECT integration.local_action_digest(:'t',:'c',:'actor',:'sub','claim','{}') AS job \gset
SELECT 1/(((:'job'::jsonb#>>'{summary,critical}')::int>=25)::int);
SET LOCAL app.current_actor_id='';
SELECT 1/((integration.local_action_digest(:'t',:'c',:'actor',:'sub','claim','{}') IS NULL)::int);
SET LOCAL app.current_actor_id='';
SELECT 1/((integration.local_action_digest(:'t',:'c',:'actor',:'sub','finish',jsonb_build_object('id',:'job'::jsonb->>'id','lease',:'job'::jsonb->>'lease','outcome','captured'))->>'updated')::boolean::int);
\if :{?action_mail_fixture}
SELECT jsonb_build_object('job',:'job'::jsonb-'recipient','page',:'grouped'::jsonb,'detail',:'detail'::jsonb);
\endif
ROLLBACK;
