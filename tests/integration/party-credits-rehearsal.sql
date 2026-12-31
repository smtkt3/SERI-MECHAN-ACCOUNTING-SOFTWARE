-- Run against a disposable qa27 fixture after credit migration, before browser actions.
-- psql -v currency=MYR or BDT. Working databases must never receive these writes.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_setting('test.expense_rehearsal',true) IS DISTINCT FROM 'isolated'
 OR NOT EXISTS (SELECT FROM travel.ticket_parties WHERE code='QCAGENT')
 THEN RAISE EXCEPTION 'Disposable credit fixture required';END IF;END $$;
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
SELECT id AS customer FROM travel.ticket_parties WHERE code='SVCFIXTURE' \gset
SELECT id AS agent FROM travel.ticket_parties WHERE code='QCAGENT' \gset
SELECT id AS sale FROM travel.ticket_documents WHERE document_number='TR-2026-000001' \gset
SELECT id AS target FROM travel.ticket_documents WHERE document_number='TR-2026-000002' \gset
SELECT id AS wrong FROM travel.ticket_documents WHERE document_number='TR-2026-000003' \gset
SELECT account_id AS cash FROM config.ticketing_cash_accounts WHERE method='cash' AND company_id=:'c' LIMIT 1 \gset
SELECT account_id AS bank FROM config.ticketing_cash_accounts WHERE method='bank' AND company_id=:'c' LIMIT 1 \gset
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
CREATE FUNCTION pg_temp.must_block(s text,cmd jsonb,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN
  PERFORM travel.ticketing_write(s,'aal2','test','party-credit',null,cmd);
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM=code THEN RETURN; END IF;RAISE;
 END;
 RAISE EXCEPTION 'Unsafe credit accepted: %',code;
END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT gen_random_uuid() AS op \gset
SELECT jsonb_build_object('operationId',:'op','action','receive','expectedDue','260','receipt',jsonb_build_object(
'kind','receipt','customerId',:'customer','currency',:'ccy','accountingDate',:'today','businessDate',:'today',
'payments',jsonb_build_array(jsonb_build_object('accountId',:'cash','method','cash','amount','200','currency',:'ccy','valueDate',:'today'),jsonb_build_object('accountId',:'bank','method','bank','amount','160','reference','QA excess','currency',:'ccy','valueDate',:'today')),
'allocations',jsonb_build_array(jsonb_build_object('itemId',:'sale','amount','360')))) AS cmd \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',NULL,:'cmd')->>'id';
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',NULL,:'cmd')->>'replayed';
SELECT travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')->'balances';
SELECT travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')#>'{events,0}' AS first_credit \gset
SELECT pg_temp.verify(:'first_credit'::jsonb->>'source'=:'sale' AND
    :'first_credit'::jsonb#>>'{rows,0,accountId}'=:'bank' AND
    :'first_credit'::jsonb#>>'{rows,0,valueDate}'=:'today' AND
    (:'first_credit'::jsonb#>>'{rows,0,amount}')::numeric=100,'advance link or payment details');
SELECT travel.ticketing_read(:'sub','aal2','operation',:'op','{}');
RESET ROLE;
SELECT pg_temp.verify((SELECT receipt_id::text=(:'first_credit'::jsonb->>'voucherId')
    FROM finance.party_credits WHERE kind='advance'),'wrong receipt voucher');
SELECT a.code,l.base_debit,l.base_credit FROM accounting.journal_lines l join accounting.accounts a on a.id=l.account_id ORDER BY l.id DESC LIMIT 5;
SELECT pg_temp.verify((SELECT count(*)=1 AND sum(amount)=100 FROM finance.party_credits WHERE kind='advance'),'duplicate credit');
SELECT pg_temp.verify((SELECT sum(base_debit)=sum(base_credit) FROM accounting.journal_lines),'unbalanced');
SET LOCAL ROLE erp_app_runtime;
-- Credit history must survive settlement, including reservations and a recovery.
SAVEPOINT trace_returns;
SELECT :'first_credit'::jsonb->>'id' AS original, :'first_credit'::jsonb->>'voucherNumber' AS rv \gset
SELECT pg_temp.verify(length(:'rv')>1 AND (:'first_credit'::jsonb->>'remaining')::numeric=100,'voucher number or opening lot');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','request','partyId',:'customer','branchId',:'branch',
 'reason','QA split repayment','rows',jsonb_build_array(
 jsonb_build_object('accountId',:'cash','method','cash','amount','20','reference','QA cash'),
 jsonb_build_object('accountId',:'bank','method','bank','amount','40','reference','QA bank'))) AS give_back \gset
SELECT pg_temp.must_block(:'sub',:'give_back'::jsonb||jsonb_build_object('funding',jsonb_build_array(
 jsonb_build_object('advanceId',gen_random_uuid(),'amount','60'))),'CREDIT_CHANGED');
SELECT pg_temp.must_block(:'sub',:'give_back'::jsonb||jsonb_build_object('funding',jsonb_build_array(
 jsonb_build_object('advanceId',:'original','amount','59'))),'CREDIT_CHANGED');
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'give_back')->>'id' AS requested \gset
SELECT pg_temp.verify((travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')#>>'{events,0,funding,0,advanceId}')=:'original','legacy unique origin');
RESET ROLE;
SET LOCAL app.current_actor_id=:'reviewer';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.verify((travel.ticketing_read(:'checker','aal2','credits',NULL,'{}')#>'{events,0,funding}')='[]','no reviewer sources');
SELECT travel.ticketing_write(:'checker','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','approve','requestId',:'requested','version',1));
RESET ROLE;
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','pay','requestId',:'requested','version',2) AS pay_cmd \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'pay_cmd')->>'id' AS cpv \gset
SELECT pg_temp.verify((travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'pay_cmd')->>'replayed')::boolean,'payback replay');
SELECT travel.ticketing_read(:'sub','aal2','credits',NULL,'{}') AS after_pay \gset
SELECT pg_temp.verify((:'after_pay'::jsonb#>>'{events,0,funding,0,advanceId}')=:'original'
 AND (:'after_pay'::jsonb#>>'{events,0,journalId}') IS NOT NULL
 AND (:'after_pay'::jsonb#>>'{balances,0,available}')::numeric=40
 AND (:'after_pay'::jsonb#>>'{events,3,remaining}')::numeric=40,'reservation counted once');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','advance','partyId',:'customer','branchId',:'branch','restorePayoutId',:'cpv','reason','Confirmed repayment reversed by bank and cashier',
 'payments',jsonb_build_array(
 jsonb_build_object('accountId',:'cash','method','cash','amount','20','reference','QA refund cash','currency',:'ccy','valueDate',:'today'),
 jsonb_build_object('accountId',:'bank','method','bank','amount','40','reference','QA funds recovered','currency',:'ccy','valueDate',:'today'))) AS recover \gset
SELECT pg_temp.must_block(:'sub',jsonb_set(:'recover'::jsonb,'{payments,0,amount}','"19"'),'CREDIT_CHANGED');
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'recover');
SELECT pg_temp.must_block(:'sub',jsonb_set(:'recover'::jsonb||jsonb_build_object('operationId',gen_random_uuid()),'{payments,1,reference}','"QA repeat"'),'CREDIT_CHANGED');
SELECT pg_temp.verify((travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')#>>'{events,4,remaining}')::numeric=100,'source restored');
RESET ROLE;
SELECT pg_temp.verify((SELECT count(*)=4 FROM finance.party_credits WHERE request_id=:'requested' OR routing->>'restorePayoutId'=:'cpv'),'recovery evidence');
SELECT pg_temp.verify(NOT EXISTS(SELECT account_id FROM accounting.journal_lines WHERE journal_id IN
 (SELECT journal_id FROM finance.party_credits WHERE id=:'cpv' OR routing->>'restorePayoutId'=:'cpv')
 GROUP BY account_id HAVING sum(base_debit)<>sum(base_credit)),'recovery nets each original account');
ROLLBACK TO SAVEPOINT trace_returns;
RESET ROLE;
SET LOCAL ROLE erp_app_runtime;
select travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','advance','partyId',:'customer','branchId',:'branch','reason','Test only','payments',jsonb_build_array(jsonb_build_object('accountId',:'cash','method','cash','amount','400.00','currency',:'ccy','valueDate',:'today'))))->>'journalId';
select travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','apply','partyId',:'customer','branchId',:'branch','itemId',:'target','amount','40.00'))->>'journalId';
SELECT pg_temp.verify((travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')#>>'{events,0,unlinked}')::boolean,'legacy ambiguous allocation not guessed');
select travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','request','partyId',:'customer','branchId',:'branch','reason','QA payout','rows',jsonb_build_array(jsonb_build_object('accountId',:'bank','method','bank','amount','100.00','reference','QA payout'))))->>'id' AS req \gset

SELECT pg_temp.must_block(:'sub',jsonb_build_object('operationId',gen_random_uuid(),'action','apply','partyId',:'customer','branchId',:'branch','itemId',:'target','amount','361'),'CREDIT_CHANGED');
SELECT pg_temp.must_block(:'sub',jsonb_build_object('operationId',gen_random_uuid(),'action','apply','partyId',:'customer','branchId',:'branch','itemId',:'wrong','amount','1'),'CREDIT_INELIGIBLE');
SELECT pg_temp.must_block(:'sub',jsonb_build_object('operationId',gen_random_uuid(),'action','approve','requestId',:'req','version',1),'CREDIT_REVIEW');
SELECT pg_temp.must_block(:'sub',jsonb_build_object('operationId',gen_random_uuid(),'action','pay','requestId',:'req','version',1),'CREDIT_REVIEW');
SELECT pg_temp.must_block(:'sub',(:'cmd')::jsonb||'{"expectedDue":"259"}','TICKET_OPERATION_MISMATCH');
RESET ROLE;
SET LOCAL app.current_actor_id=:'reviewer';
SET LOCAL ROLE erp_app_runtime;
select travel.ticketing_write(:'checker','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','approve','requestId',:'req','version',1));
RESET ROLE;
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
select travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object('operationId',gen_random_uuid(),'action','pay','requestId',:'req','version',2))->>'journalId';
select travel.ticketing_read(:'sub','aal2','credits',NULL,'{}')->'balances';
select travel.ticketing_write(:'sub','aal2','create-check','create',null,jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,'applyCredit','50',
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','CREDIT',
    'sector','DAC-KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Service Example',
    'lines','[{"passenger":"Service Example","ticketNumber":"1234567891010","carrier":"BG","issuer":"997","category":"adult","sell":"1000","cost":"800","supplierTax":"0"}]'::jsonb))) ->>'id' as second \gset
SELECT pg_temp.verify((travel.ticketing_read(:'sub','aal2','credits',null,'{}')#>>'{balances,0,available}')::numeric=310,'future sale credit');
RESET ROLE;
SELECT pg_temp.verify((SELECT count(*)=1 FROM business.calendar_entries WHERE id=:'req' AND state='done'),'calendar close');
SELECT pg_temp.verify((SELECT sum(base_credit-base_debit)=310 FROM accounting.journal_lines WHERE subledger_type='party_credit'),'advance liability');
SELECT pg_temp.verify(NOT EXISTS(SELECT 1 FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),'ledger');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
