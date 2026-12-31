-- psql, disposable local MY/BD FY2026 rehearsal only. Requires an empty expense
-- register, seeded voucher authority and a private socket in a network-isolated clone.
\set ON_ERROR_STOP on
BEGIN;
DO $safe$ BEGIN
 IF current_database()<>'postgres' OR inet_server_addr() IS NOT NULL OR
    current_setting('test.expense_rehearsal',true) IS DISTINCT FROM 'isolated' OR
    EXISTS(SELECT FROM business.expense_plans) THEN
    RAISE EXCEPTION 'Use a disposable local rehearsal database';
 END IF;
END $safe$;
CREATE FUNCTION pg_temp.check_expense(ok boolean, label text) RETURNS void AS $f$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Expense test failed for %',label; END IF; END $f$ LANGUAGE plpgsql;
 
SELECT m.tenant_id as t,m.company_id as c,m.user_id as actor,i.subject as sub
 FROM platform.company_memberships m JOIN platform.external_identities i on m.user_id=i.user_id
 JOIN config.voucher_posting_rules vr on vr.company_id=m.company_id and vr.authority_ref='owner-managed-v1:'||m.user_id::text
 WHERE accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.create') limit 1 \gset
SELECT set_config('app.current_tenant_id',:'t',true) IS NOT NULL,set_config('app.current_company_id',:'c',true) IS NOT NULL,set_config('app.current_actor_id',:'actor',true) IS NOT NULL;
SET LOCAL app.current_scope_level='company';
SET LOCAL ROLE erp_app_runtime;
SELECT business.expense_access(:'sub','{"action":"list"}') AS initial \gset
SELECT x->>'id' AS debit FROM jsonb_array_elements(:'initial'::jsonb->'accounts') x where x->>'classification'='expense' LIMIT 1 \gset
SELECT x->>'id' AS cash FROM jsonb_array_elements(:'initial'::jsonb->'accounts') x where x->>'cash'='true' LIMIT 1 \gset
SELECT jsonb_build_object('action','create','operationId',gen_random_uuid(),'rule',jsonb_build_object('name','QA rent','category','Office','vendor','Test','kind','fixed','amount','100.25','frequency','month','interval',1,'start','2026-01-31','end',null,'count',null,'accountId',:'debit','fundingId',:'cash','method',CASE WHEN (SELECT account_subtype FROM accounting.accounts WHERE id=:'cash')='bank_account' THEN 'Bank' ELSE 'Cash' END,'assigneeId',:'actor','reminders','[1,3]'::jsonb,'allocation','[]'::jsonb,'notes','','reference','','budget','0','deposit','0','noticeDays',7,'expiry',null,'renew',false,'downPayment','0','financeCharge','0','paidBefore',0,'template',false)) AS command \gset
SELECT business.expense_access(:'sub',:'command')->>'id' AS plan \gset
SELECT pg_temp.check_expense(business.expense_access(:'sub',:'command')->>'id'=:'plan','idempotency');
SELECT business.expense_access(:'sub','{"action":"list"}') AS data \gset
SELECT pg_temp.check_expense(:'data'::jsonb#>>'{items,1,due}'='2026-02-28' AND :'data'::jsonb#>>'{items,2,due}'='2026-03-31','month end');
SELECT :'data'::jsonb#>>'{items,0,id}' AS item \gset
SELECT count(*) FROM jsonb_array_elements(business.calendar_access(:'sub','list','{"from":"2026-01-01","to":"2026-02-28"}')->'items') x WHERE x->>'id'=:'item';

SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object('description','QA Expense','voucherKind','payment','accountingDate',current_date,'businessDate',current_date,'lines',jsonb_build_array(jsonb_build_object('accountId',:'debit','description','EXP/'||:'item'||'/1','payee','Test','currency',(select base_currency from platform.companies where id=:'c'),'amount','50','direction','debit','classification','expense'),jsonb_build_object('accountId',:'cash','amount','50','currency',(select base_currency from platform.companies where id=:'c'),'direction','credit','classification','asset')))) AS voucher \gset

SELECT accounting.submit_confirmed_voucher(:'sub','aal2',gen_random_uuid()::text,:'voucher')#>>'{result,journalNumber}' IS NOT NULL;
SELECT business.expense_access(:'sub','{"action":"list"}')#>>'{items,0,paid}';

SELECT set_config('qa.s',:'sub',true) IS NOT NULL, set_config('qa.v',:'voucher',true) IS NOT NULL;
DO $qa$
BEGIN
 BEGIN
 PERFORM accounting.submit_confirmed_voucher(current_setting('qa.s'),'aal2',gen_random_uuid()::text,jsonb_set(current_setting('qa.v')::jsonb,'{operationId}',to_jsonb(gen_random_uuid())));
 RAISE EXCEPTION 'duplicate voucher succeeded';
 EXCEPTION WHEN OTHERS THEN IF sqlerrm NOT LIKE '%INVALID_PAYMENT_VOUCHER%' THEN RAISE; END IF;
 END;
END $qa$;
SELECT replace(replace(:'voucher','/1"','/3"'),'"50"','"50.25"')::jsonb || jsonb_build_object('operationId',gen_random_uuid()) AS rest \gset
SELECT accounting.submit_confirmed_voucher(:'sub','aal2',gen_random_uuid()::text,:'rest')#>>'{result,journalNumber}' IS NOT NULL;
SELECT business.expense_access(:'sub','{"action":"list"}')#>>'{items,0,paid}';
SELECT pg_temp.check_expense((SELECT count(*)=1 FROM jsonb_array_elements(business.calendar_access(:'sub','list','{"from":"2026-01-01","to":"2026-02-28"}')->'items') x WHERE x->>'id'=:'item' AND x->>'state'='done' AND jsonb_array_length(x->'reminders')=0),'calendar completion');

SELECT jsonb_set(:'command','{operationId}',to_jsonb(gen_random_uuid())) || jsonb_build_object('rule',(:'command'::jsonb->'rule')||jsonb_build_object('name','Water filter','kind','instalment','count',12,'paidBefore',2,'start',current_date,'expiry',current_date+90)) as fixed \gset
SELECT business.expense_access(:'sub',:'fixed')->>'id' as fixedid \gset
SELECT x->>'id' as firstid FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'planId'=:'fixedid' ORDER BY x->>'due' limit 1 \gset
SELECT business.expense_access(:'sub',jsonb_build_object('action','settle','operationId',gen_random_uuid(),'id',:'firstid','version',1,'due',current_date)) IS NOT NULL;
SELECT pg_temp.check_expense((SELECT (x->>'amount')::numeric=1002.50 FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'id'=:'firstid'),'early settlement');
SELECT jsonb_set(:'command','{operationId}',to_jsonb(gen_random_uuid())) || jsonb_build_object('rule',(:'command'::jsonb->'rule')||jsonb_build_object('name','QA utility','kind','variable','start',current_date+1)) AS var \gset
SELECT business.expense_access(:'sub',:'var')->>'id' AS vid \gset
SELECT x->>'id' as billid FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'planId'=:'vid' ORDER BY x->>'due' limit 1 \gset
SELECT business.expense_access(:'sub',jsonb_build_object('action','bill','operationId',gen_random_uuid(),'id',:'billid','version',1,'amount','135.99','reference','ELEC123','due',current_date+3)) IS NOT NULL;
SELECT business.expense_access(:'sub',jsonb_build_object('action','pause','operationId',gen_random_uuid(),'id',:'vid','version',1)) IS NOT NULL;
SELECT business.expense_access(:'sub',jsonb_build_object('action','resume','operationId',gen_random_uuid(),'id',:'vid','version',2)) IS NOT NULL;
SELECT business.expense_access(:'sub',jsonb_build_object('action','replace','operationId',gen_random_uuid(),'id',:'vid','version',3,'effective',current_date+10,'rule',(:'var'::jsonb->'rule')||jsonb_build_object('start',current_date+32,'amount','200'))) IS NOT NULL;
SELECT pg_temp.check_expense((SELECT (x->>'amount')::numeric=135.99 AND (x->>'confirmed')::boolean AND x->>'status'='open' FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'id'=:'billid'),'retained bill');
SELECT business.expense_access(:'sub',jsonb_build_object('action','cancel','operationId',gen_random_uuid(),'id',:'vid','version',4)) IS NOT NULL;

SELECT x->>'id' AS payable FROM jsonb_array_elements(:'initial'::jsonb->'accounts') x where x->>'classification'='liability' LIMIT 1 \gset
SELECT business.expense_access(:'sub',(:'command'::jsonb||jsonb_build_object('action','preset','operationId',gen_random_uuid())))->>'id' AS pid \gset
SELECT pg_temp.check_expense(jsonb_array_length(business.expense_access(:'sub','{"action":"list"}')->'presets')=1,'template');
SELECT business.expense_access(:'sub',jsonb_build_object('action','archive-preset','operationId',gen_random_uuid(),'id',:'pid')) IS NOT NULL;
SELECT x->>'id' AS second FROM jsonb_array_elements(:'data'::jsonb->'items') x WHERE x->>'sequence'='2' LIMIT 1 \gset
SELECT business.expense_access(:'sub',jsonb_build_object('action','batch','operationId',gen_random_uuid(),'rows',jsonb_build_array(jsonb_build_object('operationId',gen_random_uuid(),'id',:'second','version',1,'amount','83.75','due',current_date,'reference','QA-INV')))) IS NOT NULL;
SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object('description','QA recognition','accountingDate',current_date,'businessDate',current_date,'lines',jsonb_build_array(jsonb_build_object('accountId',:'debit','description','ACCR/'||:'second'||'/2','currency',(select base_currency from platform.companies where id=:'c'),'amount','83.75','direction','debit','classification','expense'),jsonb_build_object('accountId',:'payable','amount','83.75','currency',(select base_currency from platform.companies where id=:'c'),'direction','credit','classification','liability')))) AS accrual \gset
SELECT accounting.submit_confirmed_voucher(:'sub','aal2',gen_random_uuid()::text,:'accrual')#>>'{result,journalNumber}' IS NOT NULL;
SELECT pg_temp.check_expense((SELECT x#>>'{accrual,state}'='posted' AND (x->>'paid')::numeric=0 FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'id'=:'second'),'accrual not cash');
SELECT replace(replace(replace(replace(:'voucher',:'item'||'/1',:'second'||'/4'),'"50"','"83.75"'),:'debit',:'payable'),'"expense"','"liability"')::jsonb || jsonb_build_object('operationId',gen_random_uuid()) AS clear \gset
SELECT accounting.submit_confirmed_voucher(:'sub','aal2',gen_random_uuid()::text,:'clear')#>>'{result,journalNumber}' IS NOT NULL;
SELECT pg_temp.check_expense((SELECT (x->>'paid')::numeric=83.75 FROM jsonb_array_elements(business.expense_access(:'sub','{"action":"list"}')->'items') x where x->>'id'=:'second'),'cleared payable');

SELECT set_config('qa.cmd',:'command',true) IS NOT NULL,set_config('qa.payable',:'payable',true) IS NOT NULL;
DO $reject$
DECLARE cmd jsonb := current_setting('qa.cmd')::jsonb; wrong jsonb;
BEGIN
 FOREACH wrong IN ARRAY ARRAY[
  jsonb_set(cmd,'{rule,method}',to_jsonb((CASE WHEN cmd#>>'{rule,method}'='Bank' THEN 'Cash' ELSE 'Bank' END)::text)),
  jsonb_set(cmd,'{rule,accountId}',to_jsonb(current_setting('qa.payable'))),
  jsonb_set(cmd,'{rule,vendor}','""'::jsonb)
 ] LOOP
  BEGIN
   PERFORM business.expense_access(current_setting('qa.s'),wrong||jsonb_build_object('operationId',gen_random_uuid()));
   RAISE EXCEPTION 'unsafe account, payment method or payee accepted';
  EXCEPTION WHEN OTHERS THEN IF sqlerrm NOT LIKE '%EXPENSE_INVALID%' THEN RAISE; END IF;
  END;
 END LOOP;
END $reject$;

DO $guard$
BEGIN
 PERFORM set_config('app.current_scope_level','branch',true);
 BEGIN
 PERFORM business.expense_access(current_setting('qa.s'),'{"action":"list"}');
 RAISE EXCEPTION 'branch read allowed';
 EXCEPTION WHEN OTHERS THEN IF sqlerrm NOT LIKE '%EXPENSE_DENIED%' THEN RAISE; END IF;
 END;
 PERFORM set_config('app.current_scope_level','company',true);
 PERFORM set_config('app.current_company_id',gen_random_uuid()::text,true);
 BEGIN
 PERFORM business.expense_access(current_setting('qa.s'),'{"action":"list"}');
 RAISE EXCEPTION 'unrelated company read allowed';
 EXCEPTION WHEN OTHERS THEN IF sqlerrm NOT LIKE '%EXPENSE_DENIED%' THEN RAISE; END IF;
 END;
END $guard$;
RESET ROLE;

SELECT pg_temp.check_expense(sum(base_debit)=184 AND sum(base_credit)=184 AND count(distinct journal_id)=3,'balanced vouchers') FROM accounting.journal_lines WHERE journal_id IN (SELECT posted_journal_id FROM accounting.journal_workflows w JOIN business.expense_payments p ON p.workflow_id=w.id);



ROLLBACK;
