-- Disposable socket-only PostgreSQL, empty FY2026 local MY or BD fixture.
-- The caller must set test.expense_rehearsal=isolated and pass -v currency=MYR or BDT.
-- No live profile, worker or email service. Only the application's gateways write ERP data.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'postgres' OR current_setting('listen_addresses') <> ''
    OR inet_server_addr() IS NOT NULL
    OR current_setting('test.expense_rehearsal',true) IS DISTINCT FROM 'isolated'
    OR EXISTS (SELECT FROM accounting.journal_entries)
    OR EXISTS (SELECT FROM business.expense_plans)
    OR EXISTS (SELECT FROM business.calendar_entries)
    OR EXISTS (SELECT FROM platform.users WHERE primary_email NOT LIKE 'qa-%@example.invalid')
  THEN RAISE EXCEPTION 'Requires a clean network-isolated synthetic fixture'; END IF;
END $guard$;
SELECT m.tenant_id AS t,m.company_id AS c,m.user_id AS actor,i.subject AS sub, co.timezone AS zone
 FROM platform.company_memberships m JOIN platform.external_identities i ON m.user_id=i.user_id
 JOIN config.voucher_posting_rules vr ON vr.company_id=m.company_id AND vr.authority_ref='owner-managed-v1:'||m.user_id::text
 JOIN platform.companies co ON co.id=m.company_id AND co.base_currency=:'currency'
 WHERE accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.create') ORDER BY vr.installed_at DESC LIMIT 1 \gset

SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
CREATE FUNCTION pg_temp.verify(ok boolean, reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Control rehearsal failed: %',reason; END IF;
END $$;


SELECT current_date AS today,:'currency' AS ccy \gset
SELECT policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch, s.key AS source,s.value->>'supplierId' AS supplier
 FROM config.accounting_policy_versions, lateral jsonb_each(policy_payload#>'{ticketDirectSaleV1,sources}') s
 WHERE company_id=:'c' AND status='approved' AND effective_to IS NULL LIMIT 1 \gset
SELECT id AS cash FROM accounting.accounts WHERE company_id=:'c' AND account_subtype='cash_in_hand' AND is_posting_account LIMIT 1 \gset
SELECT id AS bank FROM accounting.accounts WHERE company_id=:'c' AND account_subtype='bank_account' AND is_posting_account LIMIT 1 \gset
SELECT id AS expense FROM accounting.accounts WHERE company_id=:'c' AND classification='expense' AND is_posting_account AND NOT is_control_account LIMIT 1 \gset
SELECT m.user_id AS reviewer,i.subject AS checker FROM platform.company_memberships m JOIN platform.external_identities i ON i.user_id=m.user_id WHERE m.company_id=:'c' AND m.user_id<>:'actor' AND accounting.workflow_actor_has(:'t',:'c',m.user_id,i.subject,'accounting.journal.approve') AND accounting.workflow_actor_has(:'t',:'c',m.user_id,i.subject,'accounting.ledger.read') AND accounting.workflow_actor_has(:'t',:'c',m.user_id,i.subject,'accounting.account.read') LIMIT 1 \gset
INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days) VALUES(:'supplier',:'t',:'c','supplier','TESTSUP','Test supplier',0);
INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,created_by,correlation,operation_id,fingerprint)
VALUES(:'source',:'t',:'c','source','TEST','Test source',:'actor','test',gen_random_uuid(),repeat('0',64));
INSERT INTO config.ticketing_cash_accounts(id,tenant_id,company_id,account_id,method,effective_from,default_cash) VALUES(gen_random_uuid(),:'t',:'c',:'cash','cash',current_date,true),(gen_random_uuid(),:'t',:'c',:'bank','bank',current_date,false);
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
SET LOCAL ROLE erp_app_runtime;
select name,jsonb_array_length(business.control_access(:'sub',name,'{"action":"list"}')->'rows') from unnest(array['collections','daily-cash','fixed-assets','profit-leakage']) name;
select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','SVCFIXTURE','name','Service Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset
select travel.ticketing_write(:'sub','aal2','create-check','create',null,jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','340.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today'))),
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','BDTEST',
    'sector','DAC-KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Service Example',
    'lines','[{"passenger":"Service Example","ticketNumber":"1234567891000","carrier":"BG","issuer":"997","category":"adult","sell":"1000","cost":"800","supplierTax":"0"}]'::jsonb))) ->>'id' as sale \gset

CREATE FUNCTION pg_temp.rows_for(section text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT business.control_access(current_setting('test.expense_subject'),section,'{"action":"list"}')->'rows'
$$;
CREATE FUNCTION pg_temp.submit_control(section text,cmd jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE s text:=current_setting('test.expense_subject');j jsonb:=cmd||jsonb_build_object('operationId',gen_random_uuid());
BEGIN
 PERFORM business.control_access(s,section,j);
 PERFORM business.control_access(s,section,j);
 RETURN true;
END $$;
SELECT pg_temp.verify((pg_temp.rows_for('profit-leakage')#>>'{0,margin}')::numeric=200,'posted ticket margin');
SELECT pg_temp.verify((pg_temp.rows_for('collections')#>>'{0,balance}')::numeric=260,'split payment due');
SELECT pg_temp.submit_control('collections',jsonb_build_object('action','follow','party',:'customer','source',:'sale','staff',:'actor','balance','260','version',0,'due',current_date,'promise','260','escalate',true,'note','Synthetic promise'));
SELECT pg_temp.rows_for('collections')#>>'{0,task}' as call_task \gset
SELECT pg_temp.verify(EXISTS(SELECT FROM jsonb_array_elements(business.calendar_access(:'sub','list',jsonb_build_object('from',current_date,'to',current_date))->'items') x WHERE x->>'id'=:'call_task' AND x->>'controlArea'='collections' AND x->>'state'='open'),'calendar route for collections');
SELECT pg_temp.verify(pg_temp.rows_for('collections')#>>'{0,state}'='Escalated','escalation');
SELECT pg_temp.verify((x->>'expected')::numeric=400,'cash excludes bank') FROM jsonb_array_elements(pg_temp.rows_for('daily-cash')) x WHERE x->>'id'=:'cash';
SELECT pg_temp.submit_control('daily-cash',jsonb_build_object('action','count','source',:'cash','version',0,'day',current_date,'staff',:'reviewer','counted','395','stamp',x->>'stamp','note','Short by five')) FROM jsonb_array_elements(pg_temp.rows_for('daily-cash')) x WHERE x->>'id'=:'cash';
SELECT jsonb_build_object('action','approve','source',:'cash','operationId',gen_random_uuid(),'version',1,'day',current_date,'note','Confirmed shortage') AS approval \gset
SET LOCAL test.qa_approval=:'approval';
DO $$BEGIN
 BEGIN
 PERFORM business.control_access(current_setting('test.expense_subject'),'daily-cash',current_setting('test.qa_approval')::jsonb);
 RAISE EXCEPTION 'Self approval allowed';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'CONTROL_DENIED' THEN RAISE; END IF; END;
END $$;
SET LOCAL app.current_actor_id=:'reviewer';
SELECT business.control_access(:'checker','daily-cash',:'approval');
SET LOCAL test.qa_checker=:'checker';
DO $$BEGIN
 BEGIN
 PERFORM business.control_access(current_setting('test.qa_checker'),'daily-cash',
   current_setting('test.qa_approval')::jsonb||jsonb_build_object('operationId',gen_random_uuid()));
 RAISE EXCEPTION 'Stale approval accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'CONTROL_CHANGED' THEN RAISE; END IF; END;
END $$;
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.verify((x->>'variance')::numeric=-5 AND x->>'state'='Approved','dual cash review') FROM jsonb_array_elements(pg_temp.rows_for('daily-cash')) x WHERE x->>'id'=:'cash';
SELECT travel.ticketing_write(:'sub','aal2','svc','create',null,jsonb_build_object(
  'operationId',gen_random_uuid(),'postVoucher',true,'draft',jsonb_build_object(
    'kind','receipt','customerId',:'customer','accountingDate',current_date,'businessDate',current_date,'currency',:'ccy',
    'payments',jsonb_build_array(
      jsonb_build_object('method','cash','accountId',:'cash','amount','60.0000','currency',:'ccy','valueDate',current_date),
      jsonb_build_object('method','bank','accountId',:'bank','amount','200.0000','currency',:'ccy','valueDate',current_date,'reference','QA second collection')),
    'allocations',jsonb_build_array(jsonb_build_object('itemId',:'sale','amount','260.0000'))))) AS collection \gset
SELECT pg_temp.verify(pg_temp.rows_for('collections')='[]','settled due');
SELECT pg_temp.verify((x->>'expected')::numeric=460 AND x->>'state'='Changed','stale count') FROM jsonb_array_elements(pg_temp.rows_for('daily-cash')) x WHERE x->>'id'=:'cash';
RESET ROLE;
SELECT pg_temp.verify((SELECT state='done' FROM business.calendar_entries WHERE id=:'call_task'),'closed follow-up');
SET LOCAL ROLE erp_app_runtime;

RESET ROLE;
SELECT id AS equipment FROM accounting.accounts WHERE company_id=:'c' AND code='1190' \gset
SELECT id AS reserve FROM accounting.accounts WHERE company_id=:'c' AND code='1261' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT assets.asset_draft_register(:'sub','aal2','synthetic','save',jsonb_build_object('operationId',gen_random_uuid(),'status','draft','name','Test printer','cost','1200.00','purchaseDate',current_date,'depreciationPercent','10','debitAccountId',:'equipment','creditAccountId',:'bank'))->>'id' AS printer \gset
SELECT pg_temp.submit_control('fixed-assets',jsonb_build_object('action','assign','source',:'printer','staff',:'actor','due',current_date,'assetVersion',1,'version',0,'note','Synthetic printer'));
SELECT pg_temp.rows_for('fixed-assets')#>>'{0,task}' AS service_task \gset
SELECT pg_temp.submit_control('fixed-assets',jsonb_build_object('action','service','source',:'printer','staff',:'actor','due',current_date+30,'assetVersion',1,'version',1,'note','Replaced ink'));
CREATE FUNCTION pg_temp.movement(kind text,asset uuid,debit uuid,credit uuid,amount numeric,extra uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE cur text:=current_setting('test.expense_currency'); cmd jsonb; result jsonb;
BEGIN
 cmd:=jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object('description','Test '||kind,'accountingDate',current_date,'businessDate',current_date,'lines',
 jsonb_build_array(jsonb_build_object('accountId',debit,'direction','debit','currency',cur,'amount',amount::text,'classification',CASE WHEN kind='purchase' THEN 'asset' ELSE 'expense' END,
 'description',CASE WHEN asset IS NOT NULL THEN 'FA/'||asset||'/1/'||kind ELSE 'Bank fee' END),
 jsonb_build_object('accountId',credit,'direction','credit','amount',(amount+CASE WHEN extra IS NULL THEN 0 ELSE 10 END)::text,'currency',cur,'classification','asset'))
 || CASE WHEN extra IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('accountId',extra,'direction','debit','currency',cur,'amount','10','classification','asset')) END));
 result:=accounting.submit_confirmed_voucher(current_setting('test.expense_subject'),'aal2',gen_random_uuid()::text,cmd);
 IF result#>>'{result,journalNumber}' IS NULL THEN RAISE EXCEPTION 'Failed to post %: %',kind,result->>'error';END IF;
 RETURN result->'result';
END $$;
SELECT pg_temp.movement('purchase',:'printer',:'equipment',:'bank',1200) AS acquisition \gset
SELECT pg_temp.verify((pg_temp.rows_for('fixed-assets')#>>'{0,book}')::numeric=1200,'asset purchase');
SELECT pg_temp.movement('depreciate',:'printer',:'expense',:'reserve',10) AS depreciation \gset
SELECT pg_temp.verify((pg_temp.rows_for('fixed-assets')#>>'{0,book}')::numeric=1190,'depreciated book');

CREATE FUNCTION pg_temp.duplicate_month(printer uuid,expense uuid,reserve uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN
 PERFORM pg_temp.movement('depreciate',printer,expense,reserve,10);
 EXCEPTION WHEN unique_violation THEN RETURN; END;
 RAISE EXCEPTION 'Double depreciation was accepted';
END $$;
SELECT pg_temp.duplicate_month(:'printer',:'expense',:'reserve');
-- Test disposal with gain in a savepoint, then retire with no proceeds.
SAVEPOINT test_sale;
SELECT id AS gain FROM accounting.accounts WHERE company_id=:'c' AND code='4111' \gset
SELECT accounting.submit_confirmed_voucher(:'sub','aal2','synthetic',jsonb_build_object('operationId',gen_random_uuid(),'draft',
 jsonb_build_object('description','Printer sale','accountingDate',current_date,'businessDate',current_date,'lines',jsonb_build_array(
 jsonb_build_object('accountId',:'bank','direction','debit','amount','1250','currency',:'ccy','classification','asset','description','FA/'||:'printer'||'/1/dispose'),
 jsonb_build_object('accountId',:'reserve','direction','debit','amount','10','currency',:'ccy','classification','asset'),
 jsonb_build_object('accountId',:'equipment','direction','credit','amount','1200','currency',:'ccy','classification','asset'),
 jsonb_build_object('accountId',:'gain','direction','credit','amount','60','currency',:'ccy','classification','income'))))) AS sold \gset
SELECT pg_temp.verify((SELECT sum(base_credit-base_debit)=60 FROM accounting.journal_lines WHERE journal_id=(:'sold'::jsonb#>>'{result,journalId}')::uuid AND account_id=:'gain') AND pg_temp.rows_for('fixed-assets')#>>'{0,state}'='Disposed','gain and sale');
ROLLBACK TO test_sale;
SELECT pg_temp.movement('dispose',:'printer',:'expense',:'equipment',1190,:'reserve') AS retirement \gset
SELECT pg_temp.verify((pg_temp.rows_for('fixed-assets')#>>'{0,book}')::numeric=0 AND pg_temp.rows_for('fixed-assets')#>>'{0,state}'='Disposed','disposal');
SELECT pg_temp.movement('fee',NULL,:'expense',:'bank',230) AS charge \gset
SELECT pg_temp.submit_control('profit-leakage',jsonb_build_object('action','link','source',:'sale','version',0,'journal',:'charge'::jsonb->>'journalNumber','line',1,'kind','Bank charge','note','Fee from statement'));
SELECT pg_temp.verify((pg_temp.rows_for('profit-leakage')#>>'{0,margin}')::numeric=-30,'loss alert');
RESET ROLE;
SELECT pg_temp.verify((SELECT state='done' FROM business.calendar_entries WHERE id=:'service_task') AND (SELECT count(*) FROM business.calendar_entries WHERE state='cancelled')=1,'maintenance and disposal calendar');
SELECT pg_temp.verify((SELECT sum(base_debit-base_credit)=0 FROM accounting.journal_lines WHERE account_id IN (:'equipment',:'reserve')),'asset ledger');
SELECT pg_temp.verify(NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit-base_credit)<>0),'all journals balance');
SELECT :'ccy',count(DISTINCT journal_id) AS journals,sum(base_debit) AS debits,sum(base_credit) AS credits,(SELECT count(*) FROM business.calendar_entries) AS calendar FROM accounting.journal_lines;

SELECT pg_temp.verify((SELECT sum(base_debit-base_credit)=460 FROM accounting.journal_lines WHERE account_id=:'cash'),'count matches ledger');
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.submit_control('profit-leakage',jsonb_build_object('action','unlink','source',:'sale','version',1,'event',(SELECT e->>'event' FROM jsonb_array_elements(pg_temp.rows_for('profit-leakage')#>'{0,evidence}') e WHERE e->>'event' IS NOT NULL),'note','Verify correcting a link'));
SELECT pg_temp.verify((pg_temp.rows_for('profit-leakage')#>>'{0,margin}')::numeric=200,'unlink restores original margin');
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL app.current_company_id='00000000-0000-4000-8000-000000000001';
DO $$BEGIN
 BEGIN
 PERFORM pg_temp.rows_for('daily-cash');
 RAISE EXCEPTION 'Out-of-scope cash access';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'CONTROL_DENIED' THEN RAISE; END IF; END;
END $$;

ROLLBACK;
