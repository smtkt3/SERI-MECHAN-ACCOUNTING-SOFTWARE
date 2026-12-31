-- Reclassify the original collection, then adjust the price and reduce the
-- split through independent review. Compare amounts with the pre-sale balances.
\ir receipt-edit-setup.psql
RESET ROLE;
SELECT travel.ticket_statement(:'t',:'c',(select party_id from finance.current_ticket_open_items where document_id=:'sale' and kind='payable'),
 current_date,current_date,current_date,null) AS ap_before \gset
\ir receipt-control-submit.psql

SET LOCAL ROLE erp_app_runtime;
-- An old client must not change the original payment by sending raw edit data.
select jsonb_build_object('operationId',gen_random_uuid(),'correctReceipt',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(jsonb_build_object('accountId',:'bank','method','bank','amount','2300.0000','currency',:'d'::jsonb#>>'{document,currency}','valueDate',:'d'::jsonb#>>'{document,accountingDate}','reference','Test only'))), 'customerName','New buyer','reason','Correct revised pricing',
 'draft',:'d'::jsonb->'draft') as input \gset

SELECT set_config('qa.raw',:'input',true) IS NOT NULL;
DO $$ BEGIN
 BEGIN
   PERFORM travel.ticketing_write(current_setting('qa.maker'),'aal2','adr053','correct-receipt',
     current_setting('qa.sale')::uuid,current_setting('qa.raw')::jsonb);
   RAISE EXCEPTION 'Legacy payment edit accepted';
 EXCEPTION WHEN check_violation THEN
   IF sqlerrm<>'CORRECTION_REVIEW_REQUIRED' THEN RAISE; END IF;
 END;
END $$;
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'voucher',
 'payments',:'input'::jsonb#>'{collectionPlan,payments}'))->>'status'='posted','cash reclassified to bank');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS before_review \gset
SELECT jsonb_build_object('kind','batch','changes',jsonb_build_array(
 '{"kind":"fare","line":0,"sell":"2700.00","cost":"2200.00"}'::jsonb,
 jsonb_build_object('kind','payment','voucherId',:'voucher','payments',jsonb_build_array(
 jsonb_build_object('accountId',:'bank','method','bank','amount','1300.00','currency',:'ccy','valueDate',current_date,'reference','Test only'),
 jsonb_build_object('accountId',:'cash','method','cash','amount','800.00','currency',:'ccy','valueDate',current_date))))) AS input \gset
SELECT pg_temp.verify(pg_temp.correct(:'input')->>'status'='pending','reduction held');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS pending \gset
SELECT pg_temp.verify(:'before_review'::jsonb->'document'=:'pending'::jsonb->'document'
 AND (:'pending'::jsonb#>>'{receiptEdit,collected}')::numeric=2300,'no partial posting');
SELECT travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}' AS request_id \gset
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',:'request_id'))->>'status'='approved','independent approval');
SET LOCAL app.current_actor_id=:'actor';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',:'request_id') AS decision \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'decision') AS posted \gset
SELECT pg_temp.verify(:'posted'::jsonb->>'status'='posted' AND travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'decision')
 =(:'posted'::jsonb-'command'-'receipt'),'approved change replay');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS changed \gset
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

select travel.ticket_dashboard(:'t',:'c',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,true) as dash,
 travel.ticket_statement(:'t',:'c',:'customer',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null) as ar,
 travel.ticket_statement(:'t',:'c',(select party_id from finance.current_ticket_open_items where document_id=:'sale' and kind='payable'),(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null) as ap,
 travel.sale_receipt_register(:'sub','{"pnr":"EDTFIX"}')#>'{items,0}' as reg,
 (SELECT r->>'cost' FROM jsonb_array_elements(travel.ticket_compare(:'sub','rows',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null)->'rows') r WHERE r->>'documentId'=:'sale' AND r->>'ticketNumber'='9876500012004') as cmp \gset
select (:'ar'::jsonb->>'activityDebit'),(:'ar'::jsonb->>'activityCredit'),(:'ap'::jsonb->>'activityCredit'),(:'reg'::jsonb->>'cost'),(:'reg'::jsonb->>'collected'),(:'reg'::jsonb->>'outstanding'),(:'reg'::jsonb->>'customer'),:'cmp',:'dash'::jsonb->'reconciliation';
-- Statements retain original movements. The 100 price increase plus the
-- 200 collection reduction create a 300 debit. Supplier cost falls by 250.
SELECT (:'ar'::jsonb->>'activityDebit')::numeric=2900 AND (:'ar'::jsonb->>'activityCredit')::numeric=2300
 AND (:'ar'::jsonb->>'activityDebit')::numeric-(:'ar'::jsonb->>'activityCredit')::numeric=600
 AND (:'ap'::jsonb->>'activityCredit')::numeric=(:'ap_before'::jsonb->>'activityCredit')::numeric
 AND (:'ap'::jsonb->>'activityDebit')::numeric-(:'ap_before'::jsonb->>'activityDebit')::numeric=250
 AND (:'changed'::jsonb#>>'{document,amount}')::numeric=2700
 AND (:'changed'::jsonb#>>'{document,supplierAmount}')::numeric=2200
 AND (:'reg'::jsonb->>'cost')::numeric=2200 AND (:'reg'::jsonb->>'collected')::numeric=2100
 AND (:'reg'::jsonb->>'outstanding')::numeric=600 AND :'reg'::jsonb->>'customer'='Corrected buyer'
 AND :'cmp'::numeric=2200 AND (:'dash'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (:'dash'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'dash'::jsonb->>'cashBankBalance')::numeric-(:'baseline'::jsonb->>'cashBankBalance')::numeric=2100 AND (:'dash'::jsonb->>'customerReceivables')::numeric-(:'baseline'::jsonb->>'customerReceivables')::numeric=600
 AND (:'dash'::jsonb->>'outstandingPayables')::numeric-(:'baseline'::jsonb->>'outstandingPayables')::numeric=2200
 AND jsonb_array_length(:'changed'::jsonb#>'{receiptEdit,changes}')=2
 AND (SELECT count(*) FROM travel.receipt_edits WHERE document_id=:'sale')=2
 AND (SELECT count(*) FROM audit.ticketing_events WHERE document_id=:'sale' AND action='correct-receipt')=2
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+4
 AND (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.id=:'cash')-:'cash0'::numeric=800
 AND (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.id=:'bank')-:'bank0'::numeric=1300
 AND (:'changed'::jsonb#>>'{document,documentNumber}')=:'num'
 AND (:'changed'::jsonb#>>'{paymentHistory,0,id}')=:'voucher'
 AS reconciled \gset
\if :reconciled
  \echo 'Receipt, automatic voucher, movements, statements and dashboard reconcile.'
\else
  DO $$ BEGIN RAISE EXCEPTION 'Receipt adjustment failed reconciliation'; END $$;
\endif
ROLLBACK;
