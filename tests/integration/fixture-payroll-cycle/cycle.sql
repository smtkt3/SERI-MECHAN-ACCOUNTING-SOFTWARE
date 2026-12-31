\set ON_ERROR_STOP on
-- Disposable synthetic MY / BD restores only. The calling runner checks the
-- container label and network and supplies compiled report queries to psql.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('test.payroll_disposable',true) IS DISTINCT FROM 'yes'
   OR current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
   OR EXISTS(SELECT FROM business.payroll_runs) OR EXISTS(SELECT FROM business.payroll_employees)
   OR EXISTS(SELECT FROM business.payroll_policies) OR EXISTS(SELECT FROM business.payroll_advances)
 THEN RAISE EXCEPTION 'Expected isolated copy with empty payroll'; END IF;
END $guard$;
SELECT id AS co,tenant_id AS t, (clock_timestamp() AT TIME ZONE timezone)::date AS today,
 to_char(clock_timestamp() AT TIME ZONE timezone,'YYYY-MM') AS mon, base_currency='MYR' AS malaysia,
 CASE base_currency WHEN 'MYR' THEN 1 WHEN 'BDT' THEN 10 END AS factor
 FROM platform.companies WHERE code IN ('ALPHA-MY-HQ','BD-DAC') \gset
SELECT id AS hq,code AS branch FROM platform.branches WHERE company_id=:'co' AND code IN ('KUL-HQ','DAC') \gset
SELECT 1/(count(*)=8)::int AS valid, max(id::text) FILTER(WHERE code='1110') AS bank,
 max(id::text) FILTER(WHERE code='1011') AS cash,max(id::text) FILTER(WHERE code='1190') AS asset,
 max(id::text) FILTER(WHERE code='2198') AS liability,max(id::text) FILTER(WHERE code='2199') AS statutory,
 max(id::text) FILTER(WHERE code='7101') AS expense,max(id::text) FILTER(WHERE code='7102') AS commission,
 max(id::text) FILTER(WHERE code='7103') AS employer
 FROM accounting.accounts WHERE company_id=:'co' AND code IN ('1110','1011','1190','2198','2199','7101','7102','7103')
 AND status='active' AND is_posting_account AND NOT is_control_account \gset
SELECT m.user_id as u0,e.subject as s0 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.prepare') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
SELECT m.user_id as u1,e.subject as s1 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND m.user_id<>:'u0' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.approve') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
SELECT m.user_id as u2,e.subject as s2 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.release') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
-- Fourth test reviewer exists in this rolled-back, offline rehearsal only.
SELECT m.user_id AS u3,e.subject AS s3 FROM platform.company_memberships m
 JOIN platform.external_identities e ON e.user_id=m.user_id
 JOIN platform.role_assignments a ON (a.company_id,a.user_id)=(m.company_id,m.user_id) AND a.status='active'
 JOIN platform.roles ro ON ro.id=a.role_id
 WHERE m.company_id=:'co' AND m.status='active' AND e.status='active'
 AND m.user_id NOT IN (:'u0',:'u1',:'u2') AND ro.code IN ('senior_accountant','bd_voucher_reviewer','finance_controller','approving_officer')
 ORDER BY ro.code,m.user_id LIMIT 1 \gset
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,assigned_by_user_id,created_at,updated_at)
 SELECT gen_random_uuid(),:'t',:'u3',a.role_id,a.scope_level,:'co','active',:'u0',now(),now()
 FROM platform.role_assignments a JOIN platform.roles ro ON ro.id=a.role_id
 WHERE a.user_id=:'u1' AND a.company_id=:'co' AND ro.code='approving_officer'
 AND NOT accounting.workflow_actor_has(:'t',:'co',:'u3',:'s3','payroll.run.approve') LIMIT 1;
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'co';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.verified_aal='aal2';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SET LOCAL ROLE erp_app_runtime;
SELECT business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"overview"}')->>'country' AS edition \gset

SELECT 1/((:'u0'<>:'u1' AND :'u1'<>:'u2' AND :'u2'<>:'u0')::int);
-- All contributions are synthetic per-run amounts. No rate schedule, statutory
-- eligibility, employee details or business policy is imported into a company.
SELECT jsonb_agg(jsonb_build_object('code',code,'method','certified','earnings','["basic"]'::jsonb,
 'payableAccountId',:'statutory','employeeRate','0','employerRate','0','cap',null,'rounding','cent',
 'bands','[]'::jsonb,'reference','Fictional payroll test vector only')) AS rules
 FROM unnest(CASE WHEN :'edition'='MY' THEN ARRAY['EIS','EPF','HRD','PCB','SOCSO'] ELSE ARRAY['GRATUITY','PF','TDS'] END) code \gset
SELECT business.payroll_access(:'s0','aal2','sample','policy',null,jsonb_build_object('operationId',gen_random_uuid(),
 'expectedVersion',0,'effectiveFrom','2026-09-01','accounts',jsonb_build_object('salaryExpense',:'expense',
 'commissionExpense',:'commission','employerExpense',:'employer','salaryPayable',:'liability','bank',:'bank','advances',:'asset'),
 'profiles',jsonb_build_array(jsonb_build_object('name','Sample employees','rules',:'rules'::jsonb))))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT 1/(EXISTS(SELECT FROM jsonb_array_elements(business.payroll_access(:'s1','aal2','sample','read',null,'{"tab":"tasks"}')->'items') j WHERE j->>'kind'='policy'))::int;
SELECT business.payroll_access(:'s1','aal2','sample','policy-approve',null,jsonb_build_object('operationId',gen_random_uuid(),
 'expectedVersion',1,'professionalReference','Synthetic rehearsal only - no professional sign-off'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
\set start '2026-09-01'
SET LOCAL app.operating_branch=:'hq';
SELECT jsonb_build_object('expectedVersion',0,'profile','Sample employees','branchId',:'hq','commissionRate','0',
 'startDate','2026-09-01','effectiveFrom','2026-09-01') AS shared \gset
SELECT business.payroll_access(:'s0','aal2','sample','employee',null,:'shared'::jsonb||jsonb_build_object(
 'operationId',gen_random_uuid(),'code','DEMO-01','name','Alex Sample','basic',(3000*:factor)::text,'allowance',(200*:factor)::text))->>'id' AS emp1 \gset
SELECT business.payroll_access(:'s0','aal2','sample','employee',null,:'shared'::jsonb||jsonb_build_object(
 'operationId',gen_random_uuid(),'code','DEMO-02','name','Sam Example','basic',(2400*:factor)::text,'allowance','0'))->>'id' AS emp2 \gset
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"employees"}')->'employees')=2)::int;
SELECT business.payroll_access(:'s0','aal2','sample','attendance',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',0,
 'employeeId',:'emp2','period','2026-09','paidLeave',1,'unpaidDays',1,'overtime',(80*:factor)::text,'reference','Sample attendance'))->>'version';
-- @baseline
-- MY supports the earlier value date with a documented reason. BD's
-- test treasury does not. Use today's actual money date in the BD restore.
SELECT CASE WHEN :'malaysia'::boolean THEN '2026-09-01' ELSE :'today' END AS value_date,
 CASE WHEN :'malaysia'::boolean THEN '2026-09' ELSE :'mon' END AS begin_month \gset
SELECT jsonb_build_object('employeeId',:'emp1','kind','issue','date',:'value_date','firstMonth',:'begin_month',
 'instalments',3,'accountId',:'bank','amount',(1200*:factor)::text,'reference','SAMPLE-A') AS movement \gset
\ir movement.sql
SELECT :'movement_id' AS first_issue \gset
SELECT jsonb_build_object('employeeId',:'emp2','kind','issue','date',:'value_date','firstMonth',:'begin_month',
 'instalments',1,'accountId',:'cash','amount',(400*:factor)::text,'reference','SAMPLE-B') AS movement \gset
\ir movement.sql
SELECT :'movement_id' AS second_issue \gset
SELECT jsonb_build_object('employeeId',:'emp2','kind','repay','date',:'value_date','advanceId',:'second_issue',
 'accountId',:'bank','amount',(100*:factor)::text,'reference','SAMPLE-RETURN') AS movement \gset
\ir movement.sql
SELECT 1/((business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"overview"}')#>>'{summary,advances}')::numeric=1500*:factor)::int;
-- After the early repayment, the second advance has only 300 (3,000 BDT) left.
SET LOCAL test.payroll_preparer=:'s0';
SELECT set_config('test.excess_repayment', (:'movement'::jsonb || jsonb_build_object(
 'operationId',gen_random_uuid(),'amount',(300*:factor+0.01)::text,'reference','EXCESS'))::text,true) IS NOT NULL;
DO $overpay$ BEGIN
 PERFORM business.payroll_access(current_setting('test.payroll_preparer'),'aal2','sample','advance',null,
     current_setting('test.excess_repayment')::jsonb);
 RAISE EXCEPTION 'Excess repayment accepted';
EXCEPTION WHEN check_violation THEN
 IF SQLERRM <> 'PAYROLL_ADVANCE_BALANCE' THEN RAISE; END IF;
END $overpay$;
SELECT 1/(sum((emp->>'scheduled')::numeric)=700*:factor)::int FROM jsonb_array_elements(
 business.payroll_access(:'s0','aal2','sample','read',null,jsonb_build_object('tab','batch','period',:'begin_month'))->'employees') emp;
\if :malaysia
\else
-- Rollback-only clock fixture, as in payroll-advances-rehearsal.sql.
-- Advance the schedule by three months. Leave every journal, date and amount intact.
RESET ROLE;
UPDATE business.payroll_advances SET first_month='2026-09-01'
 WHERE id IN (:'first_issue',:'second_issue') AND current_setting('test.payroll_disposable')='yes';
SET LOCAL ROLE erp_app_runtime;
\endif

-- Two independent per-run examples. These are test vectors, not tax calculations.
SELECT jsonb_agg(jsonb_build_object('code',key,'employee',e::text,'employer',r::text,
 'reference','Sample amounts only')) AS sample_rules
FROM (VALUES ('EPF',100,110),('EIS',5,5),('SOCSO',10,15),('PCB',35,0),('HRD',0,10),
             ('PF',1000,1200),('TDS',500,0),('GRATUITY',0,200)) a(key,e,r)
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(:'rules') rule WHERE rule->>'code'=key) \gset

\set step 1
\ir month.sql
\set step 2
\ir month.sql
\set step 3
\ir month.sql
-- A new operation for the same employee-month must be refused, even though
-- retrying the original operation is idempotent.
SET LOCAL test.last_preview=:'req';
DO $duplicate$ BEGIN
 PERFORM business.payroll_access(current_setting('test.payroll_preparer'),'aal2','sample','preview',null,
     current_setting('test.last_preview')::jsonb || jsonb_build_object('operationId',gen_random_uuid()));
 RAISE EXCEPTION 'Duplicate payroll period accepted';
EXCEPTION WHEN unique_violation THEN
 IF SQLERRM <> 'PAYROLL_MONTH_TAKEN' THEN RAISE; END IF;
END $duplicate$;
SELECT 1/(sum((emp->>'scheduled')::numeric)=0)::int FROM jsonb_array_elements(
 business.payroll_access(:'s0','aal2','sample','read',null,jsonb_build_object('tab','batch','period','2026-12'))->'employees') emp;
SELECT business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"reports","period":"2026-11"}') AS annual \gset
SELECT 1/((count(*) FILTER(WHERE rr->>'state'='posted')=3 AND count(*) FILTER(WHERE (rr->>'returned')::boolean AND NOT rr?'people' AND rr->>'journalId' IS NULL)=1)::int) FROM jsonb_array_elements(:'annual'::jsonb->'runs') rr;
SELECT 1/((count(*)=6 AND sum((person->>'gross')::numeric)=16900*:factor AND sum((person->>'net')::numeric)=14500*:factor
 AND sum((person->>'advances')::numeric)=1500*:factor AND sum((person->>'commission')::numeric)=0)::int) FROM jsonb_array_elements(:'annual'::jsonb->'runs') rr
 CROSS JOIN LATERAL jsonb_array_elements(rr->'people') person;
SELECT 1/(sum((x->>'balance')::numeric)=0 AND sum((x->>'recovered')::numeric)=1600*:factor AND sum(jsonb_array_length(x->'history'))=4)::int
 FROM jsonb_array_elements(business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"advances"}')->'advanceRows') x WHERE x->>'kind'='issue';
SET LOCAL app.operating_branch='';

-- Three postings and one historical return remain in the company register.
SELECT 1/((count(*)=4 AND count(*) FILTER(WHERE rr->>'state'='posted')=3 AND count(*) FILTER(WHERE (rr->>'returned')::boolean)=1)::int)
FROM jsonb_array_elements(business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"reports","period":"2026-11"}')->'runs') rr;
\set unpaid 0
-- @measure
\if :malaysia
SELECT id AS other FROM platform.branches WHERE company_id=:'co' AND code='PEN-01' \gset
SET LOCAL app.operating_branch=:'other';
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"reports","period":"2026-11"}')->'runs')=0)::int;
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"advances"}')->'advanceRows')=0)::int;
\endif
RESET ROLE;
SELECT 1/(count(*)=6+3*(1+jsonb_array_length(:'rules'::jsonb)) AND bool_and(balanced))::int FROM
 (SELECT l.journal_id,sum(l.base_debit)=sum(l.base_credit) AS balanced FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id
 WHERE j.company_id=:'co' AND j.source_module='payroll' GROUP BY l.journal_id) posted;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
