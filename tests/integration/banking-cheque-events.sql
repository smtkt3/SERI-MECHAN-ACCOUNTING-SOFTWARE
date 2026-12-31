-- Run only on a network-disabled local restore. The shared prelude starts the transaction.
\set local_review on
\ir receipt-setup.psql
RESET ROLE;
SELECT id AS fy FROM accounting.financial_years WHERE company_id=:'c' AND current_date BETWEEN start_date AND end_date \gset
SELECT id AS income FROM accounting.accounts WHERE company_id=:'c' AND classification='income' AND is_posting_account AND NOT is_control_account AND status='active' ORDER BY code LIMIT 1 \gset
CREATE FUNCTION pg_temp.assert_cheque(ok boolean,checkpoint text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Cheque mismatch at %',checkpoint; END IF; END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('operationId',gen_random_uuid(),'entryDate',current_date,'financialYearId',:'fy','note','Synthetic register',
 'kind','receive','chequeNumber','QA-CHQ-R','bankName','Synthetic bank','chequeDate',current_date,'cashCheque',false,'amount','9.60','creditAccountId',:'income') AS receive \gset
SELECT finance.cheque_register(:'sub','qa','record',:'receive')->>'id' AS received \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'entryDate',current_date,'financialYearId',:'fy','note','Synthetic deposit',
 'kind','deposit','receivedChequeId',:'received','debitAccountId',:'bank') AS deposit \gset
SELECT finance.cheque_register(:'sub','qa','record',:'deposit')->>'id' AS deposited \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CHQ-R"}')#>>'{summary,outstanding}'='0','received counted once');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"deposit","search":"QA-CHQ-R"}')#>>'{summary,outstanding}'='1','awaiting clearance');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'id',:'deposited','action','clear','date',current_date,'kind','deposit',
 'reference','QA-EVIDENCE','reason','Testing bank clearance') AS evt \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'evt')->>'error'='CHEQUE_JOURNAL','journal required');
SELECT accounting.submit_confirmed_voucher(:'sub','aal2','cheque-test',jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
 'accountingDate',current_date,'businessDate',current_date,'description','Synthetic bank receipt','voucherKind','receive','lines',jsonb_build_array(
 jsonb_build_object('accountId',:'income','currency',:'ccy','classification','income','amount','9.6000','direction','credit','payer','Synthetic payer'),
 jsonb_build_object('accountId',:'bank','currency',:'ccy','classification','asset','amount','9.6000','direction','debit','description','QA evidence')))))#>>'{result,journalId}' AS posted \gset
RESET ROLE;
SELECT journal_number AS number FROM accounting.journal_entries WHERE id=:'posted' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT :'evt'::jsonb||jsonb_build_object('journalNumber',:'number') AS clearance \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'clearance')->>'status'='cleared','clear');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'clearance')->>'journalId'=:'posted','replay');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'clearance'::jsonb||'{"reason":"different evidence"}')->>'error'='CHEQUE_OPERATION_CONFLICT','changed replay');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'clearance'::jsonb||jsonb_build_object('action','bounce','operationId',gen_random_uuid()))->>'error'='CHEQUE_JOURNAL','bounce requires linked reversal');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CHQ-R"}')#>>'{items,0,events,0,journalId}'=:'posted','receipt traces deposit');
SELECT finance.cheque_register(:'sub','qa','record',:'receive'::jsonb||jsonb_build_object('chequeNumber','QA-CHQ-S','operationId',gen_random_uuid()))->>'id' AS second \gset
SELECT finance.cheque_register(:'sub','qa','record',:'deposit'::jsonb||jsonb_build_object('receivedChequeId',:'second','operationId',gen_random_uuid()))->>'id' AS next_deposit \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'clearance'::jsonb||jsonb_build_object('id',:'next_deposit','operationId',gen_random_uuid()))->>'error'='CHEQUE_JOURNAL','no double assignment');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'evt'::jsonb||jsonb_build_object('id',:'next_deposit','action','bounce','operationId',gen_random_uuid()))->>'status'='bounced','bounce');
SELECT finance.cheque_register(:'sub','qa','record',:'receive'::jsonb||jsonb_build_object('chequeNumber','QA-CHQ-C','operationId',gen_random_uuid()))->>'id' AS third \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'evt'::jsonb||jsonb_build_object('kind','receive','id',:'third','action','cancel','operationId',gen_random_uuid()))->>'status'='cancelled','cancel');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'deposit'::jsonb||jsonb_build_object('receivedChequeId',:'third','operationId',gen_random_uuid()))->>'error'='CHEQUE_STATE','cancelled deposit');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CHQ-C","eligible":true}')->'items'='[]'::jsonb,'cancelled hidden');
-- Exercise the same gateway with an independent staff member in two operating branches.
RESET ROLE;
INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at)
 VALUES(gen_random_uuid(),:'t',:'c','QA-CHEQUE','Temporary cheque branch',now()) RETURNING id AS other_branch \gset
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
 VALUES(:'qa_role',:'t','qa_cheque_staff','Cheque register test','company',false,'active',now());
INSERT INTO platform.role_permissions(role_id,permission_id)
 SELECT :'qa_role',id FROM platform.permissions WHERE code IN ('accounting.journal.create','accounting.ledger.read','finance.cheque.deposit_company');
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,assigned_by_user_id,updated_at)
 VALUES(gen_random_uuid(),:'t',:'reviewer',:'qa_role','company',:'c','active',:'actor',now());
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,branch_id,company_membership_id,user_id,updated_at)
 SELECT gen_random_uuid(),m.tenant_id,m.company_id,b.id,m.id,m.user_id,now()
 FROM platform.company_memberships m JOIN platform.branches b ON b.company_id=m.company_id AND b.id IN (:'branch',:'other_branch')
 WHERE (m.tenant_id,m.company_id,m.user_id)=(:'t',:'c',:'reviewer') ON CONFLICT DO NOTHING;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_actor_id=:'reviewer';
SET LOCAL app.operating_branch=:'branch';
SELECT finance.cheque_register(:'checker','qa','record',:'receive'::jsonb||
 jsonb_build_object('chequeNumber','QA-CX-HQ','operationId',gen_random_uuid()))->>'id' AS chq_hq \gset
SELECT pg_temp.assert_cheque(finance.cheque_register(:'checker','qa','search','{"kind":"receive","search":"QA-CHQ-R"}')->'items'='[]'::jsonb,'staff cannot read other register history');
SET LOCAL app.operating_branch=:'other_branch';
SELECT pg_temp.assert_cheque(finance.cheque_register(:'checker','qa','search','{"kind":"receive","search":"QA-CX-HQ","eligible":true}')->'items'='[]'::jsonb,'picker respects operating branch');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'checker','qa','record',:'deposit'::jsonb||
 jsonb_build_object('receivedChequeId',:'chq_hq','operationId',gen_random_uuid()))->>'error'='CHEQUE_SOURCE','wrong branch cannot deposit');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'checker','qa','record',:'evt'::jsonb||
 jsonb_build_object('kind','receive','action','cancel','id',:'chq_hq','operationId',gen_random_uuid()))->>'error'='CHEQUE_SOURCE','wrong branch cannot cancel');
SELECT finance.cheque_register(:'checker','qa','record',:'receive'::jsonb||
 jsonb_build_object('chequeNumber','QA-CX-OTHER','operationId',gen_random_uuid()))->>'id' AS chq_other \gset
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.operating_branch=:'branch';
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CX-"}')#>>'{items,0,id}'=:'chq_hq','owner sees staff cheque');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CX-"}')#>>'{summary,outstanding}'='1','owner summary respects selected branch');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','search','{"kind":"receive","search":"QA-CX-OTHER"}')->'items'='[]'::jsonb,'selected branch hides other staff branch');
SELECT pg_temp.assert_cheque(finance.cheque_register(:'sub','qa','record',:'deposit'::jsonb||
 jsonb_build_object('receivedChequeId',:'chq_hq','operationId',gen_random_uuid()))->>'status'='deposited','company staff handoff');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.assert_cheque(count(*)=:initial+1,'no implicit posting') FROM accounting.journal_entries;
ROLLBACK;
\echo Cheque case checks passed and rolled back
