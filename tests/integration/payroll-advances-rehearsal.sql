-- Run with psql -v ON_ERROR_STOP=1 on disposable MY / BD restores only.
-- The caller must explicitly mark its isolated test connection.
BEGIN;
DO $check$ BEGIN
 IF current_setting('test.payroll_disposable',true) IS DISTINCT FROM 'yes' OR current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
  OR EXISTS(SELECT FROM business.payroll_runs) OR EXISTS(SELECT FROM business.payroll_employees)
  THEN RAISE EXCEPTION 'Empty disposable payroll database required'; END IF;
END $check$;

\set ON_ERROR_STOP on
SELECT id as co,tenant_id as t, (clock_timestamp() AT TIME ZONE timezone)::date as today,
 to_char((clock_timestamp() AT TIME ZONE timezone)::date,'YYYY-MM') as mon,
 to_char((clock_timestamp() AT TIME ZONE timezone)::date-interval '1 month','YYYY-MM') as lastmon,
 to_char((clock_timestamp() AT TIME ZONE timezone)::date-interval '2 month','YYYY-MM') as prev
 FROM platform.companies WHERE code IN ('ALPHA-MY-HQ','BD-DAC') LIMIT 1 \gset
SELECT b.id as hq FROM platform.branches b WHERE b.company_id=:'co' AND code in ('DAC','KUL-HQ') LIMIT 1 \gset
-- Prefer dedicated BD test accounts. MY uses temporary stand-ins only inside this rollback.
SELECT max(a.id::text) FILTER(WHERE a.code=CASE WHEN current_database()='seri_bd_development' THEN '1110' ELSE '1111' END) as bank,
 max(a.id::text) FILTER(WHERE a.code='1011') as cash,
 max(a.id::text) FILTER(WHERE a.code=CASE WHEN current_database()='seri_bd_development' THEN '1190' ELSE '1261' END) as asset,
 max(a.id::text) FILTER(WHERE a.code=CASE WHEN current_database()='seri_bd_development' THEN '7101' ELSE '7100' END) as expense,
 max(a.id::text) FILTER(WHERE a.code=CASE WHEN current_database()='seri_bd_development' THEN '2198' ELSE '2261' END) as liability
 FROM accounting.accounts a WHERE company_id=:'co' \gset
SELECT m.user_id as u0,e.subject as s0 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.prepare') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
SELECT m.user_id as u1,e.subject as s1 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.approve') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
SELECT m.user_id as u2,e.subject as s2 FROM platform.company_memberships m JOIN platform.external_identities e ON e.user_id=m.user_id
WHERE m.company_id=:'co' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,e.subject,'payroll.run.release') AND e.status='active'
ORDER BY (platform.staff_branch_ids() IS NULL) DESC LIMIT 1 \gset
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'co';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.verified_aal='aal2';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SET LOCAL ROLE erp_app_runtime;
SELECT business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"overview"}')->>'country' AS edition \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','policy',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',0,
'effectiveFrom',:'prev'||'-01','accounts',jsonb_build_object('salaryExpense',:'expense','commissionExpense',:'expense','employerExpense',:'expense',
'salaryPayable',:'liability','bank',:'bank','advances',:'asset'),
'profiles',jsonb_build_array(jsonb_build_object('name','Test','rules',(SELECT jsonb_agg(jsonb_build_object('code',k,'method','excluded','reference','Synthetic rehearsal only','rounding','cent','employeeRate','0','employerRate','0','earnings','["basic"]'::jsonb,'bands','[]'::jsonb))
 FROM unnest(CASE WHEN :'edition'='MY' THEN ARRAY['EIS','EPF','HRD','PCB','SOCSO'] ELSE ARRAY['GRATUITY','PF','TDS'] END) k))))) ->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','policy-approve',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1,'professionalReference','Disposable test only')) ->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT business.payroll_access(:'s0','aal2','pay-check','employee',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',0,'code','','name','Synthetic',
 'branchId',:'hq','startDate',:'prev'||'-01','effectiveFrom',:'prev'||'-01','basic','3000','allowance','0','commissionRate','0','profile','Test')) ->>'id' as emp \gset
SET LOCAL app.operating_branch=:'hq';
SELECT business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"employees"}')#>>'{employees,0,code}' as empcode \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','attendance',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',0,'employeeId',:'emp','period',:'prev','paidLeave',1,'unpaidDays',0,'overtime','0','reference','Synthetic leave'))->>'version';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'employeeId',:'emp','date',:'today','firstMonth',:'mon','instalments',2,
 'amount','1000.01','accountId',:'cash','kind','issue','reference','SYN-PAY-1') AS req \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','advance',null,:'req')->>'id' as adv \gset
SELECT 1/((business.payroll_access(:'s0','aal2','pay-check','advance',null,:'req')->>'id'=:'adv')::int);
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','read',null,'{"tab":"advances"}')#>>'{advanceRows,0,digest}' as digest \gset
SELECT business.payroll_access(:'s1','aal2','pay-check','advance-review',:'adv',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'digest','decision','approve'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u2';
SELECT business.payroll_access(:'s2','aal2','pay-check','advance-release',:'adv',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'digest'))->>'state';
RESET ROLE;
SELECT 1/((sum(base_credit-base_debit)=1000.01)::integer) FROM accounting.journal_lines WHERE account_id=:'cash' AND journal_id=(SELECT journal_id FROM business.payroll_advances WHERE id=:'adv');
SAVEPOINT plan_changes;
SET LOCAL ROLE erp_app_runtime;

SET LOCAL app.current_actor_id=:'u0';
SET CONSTRAINTS ALL DEFERRED;
SELECT business.payroll_access(:'s0','aal2','pay-check','advance',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'kind','repay','employeeId',:'emp','advanceId',:'adv','accountId',:'bank','amount','100.01',
 'date',:'today','reference','SYN-BANK-1'))->>'id' as early \gset
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','read',null,'{"tab":"advances"}')#>>'{advanceRows,0,digest}' as earlydigest \gset
SELECT business.payroll_access(:'s1','aal2','pay-check','advance-review',:'early',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'earlydigest','decision','approve'))->>'state';
SET LOCAL app.current_actor_id=:'u2';
SELECT business.payroll_access(:'s2','aal2','pay-check','advance-release',:'early',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'earlydigest'))->>'state';
SET LOCAL app.current_actor_id=:'u0';
SELECT 1/((business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"overview"}')#>>'{summary,advances}')::numeric=900)::int;
SELECT business.payroll_access(:'s0','aal2','pay-check','advance',null,jsonb_build_object('operationId',gen_random_uuid(),
 'kind','reschedule','employeeId',:'emp','advanceId',:'adv','firstMonth',to_char(:'today'::date+interval '1 month','YYYY-MM'),'instalments',3,'note','Synthetic defer')) ->>'id' as plan \gset
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','read',null,'{"tab":"advances"}')#>>'{advanceRows,0,digest}' as plandigest \gset
SELECT business.payroll_access(:'s1','aal2','pay-check','advance-review',:'plan',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'plandigest','decision','approve'))->>'state';
RESET ROLE;
SELECT 1/(pl.next_amount=300 AND pl.balance=900 AND pl.next_month=date_trunc('month',:'today'::date+interval '1 month')::date)::int FROM business.payroll_advances a CROSS JOIN LATERAL business.payroll_plan(a) pl WHERE a.id=:'adv';
SELECT 1/((sum(base_debit-base_credit)=900)::int) FROM accounting.journal_lines WHERE account_id=:'asset' AND journal_id IN (SELECT journal_id FROM business.payroll_advances);

ROLLBACK TO SAVEPOINT plan_changes;
-- Advance the fixture by two payroll months without backdating the cash journal.
UPDATE business.payroll_advances SET first_month=(:'prev'||'-01')::date WHERE id=:'adv';
SET LOCAL ROLE erp_app_runtime;

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'period',:'prev','accountingDate',:'today','adjustments','[]'::jsonb) AS runreq \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','read',null,jsonb_build_object('tab','batch','period',:'prev'))#>>'{employees,0,scheduled}';
SELECT business.payroll_access(:'s0','aal2','pay-check','preview',null,:'runreq') AS snap \gset
SELECT 1/(((:'snap'::jsonb#>>'{totals,advances}')::numeric=500.01 AND (:'snap'::jsonb#>>'{totals,net}')::numeric=3000-500.01)::int);
SELECT business.payroll_access(:'s0','aal2','pay-check','submit',null,:'runreq'::jsonb||jsonb_build_object('previewDigest',:'snap'::jsonb->>'digest'))->>'id' as run \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','review',:'run',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'snap'::jsonb->>'digest','decision','approve'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u2';
SELECT business.payroll_access(:'s2','aal2','pay-check','release',:'run',jsonb_build_object('operationId',gen_random_uuid(),'date',:'today','amount',:'snap'::jsonb#>>'{totals,net}','code','SALARY','reference','SYN-SAL-'||:'prev'))->>'state';

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'period',:'lastmon','accountingDate',:'today','adjustments','[]'::jsonb) AS runreq \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','read',null,jsonb_build_object('tab','batch','period',:'lastmon'))#>>'{employees,0,scheduled}';
SELECT business.payroll_access(:'s0','aal2','pay-check','preview',null,:'runreq') AS snap \gset
SELECT 1/(((:'snap'::jsonb#>>'{totals,advances}')::numeric=500 AND (:'snap'::jsonb#>>'{totals,net}')::numeric=3000-500)::int);
SELECT business.payroll_access(:'s0','aal2','pay-check','submit',null,:'runreq'::jsonb||jsonb_build_object('previewDigest',:'snap'::jsonb->>'digest'))->>'id' as run \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','pay-check','review',:'run',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'snap'::jsonb->>'digest','decision','approve'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u2';
SELECT business.payroll_access(:'s2','aal2','pay-check','release',:'run',jsonb_build_object('operationId',gen_random_uuid(),'date',:'today','amount',:'snap'::jsonb#>>'{totals,net}','code','SALARY','reference','SYN-SAL-'||:'lastmon'))->>'state';

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT 1/((business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"advances"}')#>>'{advanceRows,0,balance}')::numeric=0)::int;
RESET ROLE;
SELECT 1/((count(*)=5 AND sum(base_debit)=sum(base_credit))::int)
 FROM (SELECT journal_id,sum(base_debit) AS base_debit,sum(base_credit) AS base_credit FROM accounting.journal_lines WHERE journal_id IN
 (SELECT journal_id FROM business.payroll_advances UNION SELECT journal_id FROM business.payroll_runs UNION SELECT journal_id FROM business.payroll_settlements)
 GROUP BY journal_id HAVING sum(base_debit)=sum(base_credit)) g;


RESET ROLE;
SELECT 1/((sum(CASE WHEN account_id=:'asset' THEN base_debit-base_credit ELSE 0 END)=0
AND sum(CASE WHEN account_id=:'expense' THEN base_debit-base_credit ELSE 0 END)=6000
AND sum(CASE WHEN account_id=:'liability' THEN base_credit-base_debit ELSE 0 END)=0
AND sum(CASE WHEN account_id IN (:'cash',:'bank') THEN base_credit-base_debit ELSE 0 END)=6000)::int)
 FROM accounting.journal_lines WHERE journal_id IN
 (SELECT journal_id FROM business.payroll_advances UNION SELECT journal_id FROM business.payroll_runs UNION SELECT journal_id FROM business.payroll_settlements);
SELECT 1/(count(*)=2)::int FROM business.payroll_recoveries;
INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at) VALUES(gen_random_uuid(),:'t',:'co','PAYCHECK','Synthetic other branch',now()) RETURNING id as other \gset
SET LOCAL ROLE erp_app_runtime;
SELECT 1/((business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"overview"}')#>>'{summary,salary}')::numeric=0)::int;
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','pay-check','read',null,jsonb_build_object('tab','reports','period',:'lastmon'))#>'{runs,0,people}')=1)::int;
SET LOCAL app.operating_branch=:'other';
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"advances"}')->'advanceRows')=0)::int;
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"employees"}')->'employees')=0)::int;
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"reports"}')->'runs')=0)::int;
SELECT business.payroll_access(:'s0','aal2','pay-check','employee',null,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',0,'code','','name','Test branch 2',
 'branchId',:'other','startDate',:'prev'||'-01','effectiveFrom',:'prev'||'-01','basic','3000','allowance','0','commissionRate','0','profile','Test')) ->>'id' as emp2 \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','preview',null,:'runreq') AS snap2 \gset
SELECT business.payroll_access(:'s0','aal2','pay-check','submit',null,:'runreq'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'previewDigest',:'snap2'::jsonb->>'digest'))->>'state';
SET LOCAL app.operating_branch='';
SELECT 1/(jsonb_array_length(business.payroll_access(:'s0','aal2','pay-check','read',null,'{"tab":"overview"}')->'runs')=3)::int;
SELECT set_config('rehearsal.subject',:'s0',true) is not null, set_config('rehearsal.period',:'lastmon',true) is not null;
DO $check$ BEGIN
 PERFORM business.payroll_access(current_setting('rehearsal.subject'),'aal2','pay-check','preview',null,jsonb_build_object('operationId',gen_random_uuid(),'period',current_setting('rehearsal.period'),'accountingDate',current_date,'adjustments','[]'::jsonb));
 RAISE EXCEPTION 'Duplicate employee month accepted';
 EXCEPTION WHEN unique_violation THEN IF SQLERRM<>'PAYROLL_MONTH_TAKEN' THEN RAISE; END IF;
END $check$;

ROLLBACK;
