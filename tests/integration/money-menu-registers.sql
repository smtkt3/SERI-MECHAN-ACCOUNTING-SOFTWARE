-- Use -v local_review=on with a socket-only disposable restore. receipt-setup starts the transaction.
\ir receipt-setup.psql
RESET ROLE;
-- Some local charts have no eligible equity account. Supply one only in this transaction.
SELECT pg_advisory_xact_lock(hashtextextended('accounting_coa:'||:'t'||':'||:'c',0));
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
 SELECT gen_random_uuid(),:'t',:'c','399802','QA contributed capital','equity','share_capital_reserves','credit',true,now()
 WHERE NOT EXISTS(SELECT 1 FROM accounting.accounts WHERE company_id=:'c' AND classification='equity' AND is_posting_account AND NOT is_control_account);
SELECT id AS fy FROM accounting.financial_years WHERE company_id=:'c' AND current_date BETWEEN start_date AND end_date \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'entryDate',current_date,'financialYearId',:'fy','note','Synthetic register',
 'kind','receive','chequeNumber','QA-MENU-R','bankName','Synthetic bank','chequeDate',current_date,'cashCheque',false,'amount','9.60','creditAccountId',:'cash') AS receive,
 jsonb_build_object('operationId',gen_random_uuid(),'entryDate',current_date,'financialYearId',:'fy','note','Synthetic register',
 'kind','payment','chequeNumber','QA-MENU-P','voucherReference','QA-MENU','chequeDate',current_date,'cashCheque',false,'amount','9.60','debitAccountId',:'cash','creditAccountId',:'bank') AS payment \gset
SET LOCAL ROLE erp_app_runtime;
SELECT finance.cheque_register(:'sub','qa','record',:'receive')->>'id' AS received \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'entryDate',current_date,'financialYearId',:'fy','note','Synthetic deposit',
 'kind','deposit','receivedChequeId',:'received','debitAccountId',:'bank') AS deposit \gset
SELECT finance.cheque_register(:'sub','qa','record',:'deposit')->>'id' AS deposited \gset
SELECT finance.cheque_register(:'sub','qa','record',:'payment')->>'id' AS paid \gset
SELECT finance.cheque_register(:'sub','qa','record',:'payment')->>'id'=:'paid'
 AND finance.cheque_register(:'sub','qa','record',:'deposit'::jsonb||jsonb_build_object('operationId',gen_random_uuid()))->>'error'='CHEQUE_ALREADY_DEPOSITED'
 AND finance.cheque_register(:'sub','qa','record',:'payment'::jsonb||jsonb_build_object('operationId',gen_random_uuid()))->>'error'='CHEQUE_DUPLICATE'
 AS replay_ok \gset
RESET ROLE;
SELECT :'replay_ok'::boolean AND count(*)=:initial AS no_journals FROM accounting.journal_entries \gset
\if :no_journals
\echo Cheque receipt, deposit, payment, replay, duplicate guards and zero implicit journals passed
\else
DO $$BEGIN RAISE EXCEPTION 'Cheque register mismatch';END$$;
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT set_config('test.actor',:'sub',true) AS subject, set_config('test.cash',:'cash',true) AS cash,set_config('test.currency',:'ccy',true) AS ccy \gset
DO $$
DECLARE purpose text; cls text; acct uuid; j uuid; payload jsonb;
BEGIN
 FOREACH purpose IN ARRAY ARRAY['General receipt','Commission income','Other income','Capital contribution','Loan received'] LOOP
   cls:=CASE purpose WHEN 'Capital contribution' THEN 'equity' WHEN 'Loan received' THEN 'liability' ELSE 'income' END;
   SELECT id INTO STRICT acct FROM accounting.accounts a WHERE company_id=platform.current_company_id() AND a.classification::text=cls AND a.is_posting_account AND NOT a.is_control_account ORDER BY code LIMIT 1;
   payload:=jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
    'accountingDate',current_date,'businessDate',current_date,'description',purpose,'voucherKind','receive','lines',jsonb_build_array(
    jsonb_build_object('accountId',acct,'currency',current_setting('test.currency'),'classification',cls,'amount','20.0000','direction','credit','payer','Synthetic payer'),
    jsonb_build_object('accountId',current_setting('test.cash'),'currency',current_setting('test.currency'),'classification','asset','amount','20.0000','direction','debit','description','QA evidence'))));
   j:=(accounting.submit_confirmed_voucher(current_setting('test.actor'),'aal2','money-menu',payload)#>>'{result,journalId}')::uuid;
   IF j IS NULL OR NOT EXISTS(SELECT FROM accounting.journal_lines WHERE journal_id=j HAVING count(*)=2 AND sum(base_debit)=20 AND sum(base_credit)=20 AND sum(base_credit) FILTER(WHERE account_id=acct)=20)
     THEN RAISE EXCEPTION 'Mismatch %',purpose; END IF;
   RAISE NOTICE 'Balanced %',purpose;
 END LOOP;
END $$;
ROLLBACK;
