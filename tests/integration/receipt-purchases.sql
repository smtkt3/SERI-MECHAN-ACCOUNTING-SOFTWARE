-- Socket-only rollback rehearsal. Uses the same maker, policy and approver as the paid-source test.
\set ON_ERROR_STOP on
\ir receipt-setup.psql
RESET ROLE;
SELECT gen_random_uuid() AS card \gset
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,updated_at,
 account_subtype,status,effective_from,is_posting_account)
VALUES(:'card',:'t',:'c','2210088','QA purchase card','liability','current_liability','credit',now(),'credit_card','active',NULL,true);
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','agent','code','AGENTQA','name','Example Agency','termsDays',7))->>'id' as agent \gset
SELECT jsonb_set(:'booking','{draft,lines,0,ancillaries}',jsonb_build_array(
 jsonb_build_object('service','Meal','cost','50','sell','70','agencyFee','0','purchaseSourceId',:'card','merchant','Test website'),
 jsonb_build_object('service','Seat','cost','30','sell','35','agencyFee','0','purchaseSourceId',:'other'))) AS booking \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SET CONSTRAINTS ALL DEFERRED;
CREATE FUNCTION pg_temp.check_it(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Rehearsal failed at %',label; END IF; END $$;
SELECT pg_temp.check_it((SELECT sum(base_credit-base_debit)=50 FROM accounting.journal_lines WHERE account_id=:'card')
 AND (SELECT sum(amount)=1950 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (SELECT amount=30 FROM finance.ticket_open_items WHERE document_id=:'sale' AND purchase_source_id=:'other'),'purchase split');
\echo Independent purchases at issue passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','post-change',:'sale',jsonb_build_object('operationId',gen_random_uuid(),
 'expectedVersion',travel.ticketing_read(:'sub','aal2','document',:'sale','{}')#>'{document,version}','postChange',true,
 'change',jsonb_build_object('kind','ancillary','originalTicket','9991000000001','changeDate',:'today','service','Lounge',
 'reference','QA-Lounge','cost','60','sell','100','agencyFee','0','purchaseSourceId',:'card','merchant','Test lounge'))) AS addition \gset
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_credit-base_debit)=110 FROM accounting.journal_lines WHERE account_id=:'card')
 AND (SELECT sum(amount)=1950 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable'),'after issue');
\echo Independent card purchase after issue passed
SELECT jsonb_build_object('kind','buyer','customerId',:'agent','retained','250','evidence','Bank evidence QA 209') AS change \gset
\ir paid-approval.psql
SELECT pg_temp.check_it((SELECT customer_id=:'agent' FROM travel.current_tickets() WHERE id=:'sale')
 AND (SELECT sum(amount)=2000 FROM finance.current_ticket_allocations WHERE item_id=:'sale')
 AND (SELECT sum(remaining)=600 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE party_id=:'agent')
 AND (SELECT sum(remaining)=-250 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE party_id=:'customer'),
 'corrected buyer and original credit');
\echo Reviewed split of original payment passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif
SELECT jsonb_build_object('kind','buyer','customerId',:'customer','retained','0','evidence','Transfer QA 501') AS change \gset
\ir paid-approval.psql
SELECT pg_temp.check_it((SELECT customer_id=:'customer' FROM travel.current_tickets() WHERE id=:'sale')
 AND NOT EXISTS(SELECT FROM accounting.journal_lines l JOIN travel.receipt_edits e ON e.journal_id=l.journal_id
  WHERE e.document_id=:'sale' AND l.account_id IN (:'cash',:'bank'))
 AND NOT EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),
 'agent back to walk-in, no cash changes, GL balance');
\echo Original receipt, linked corrections, cash, bank, GL balance and replay passed
SELECT jsonb_build_object('kind','included','line',0,'index',0,'charge',
  jsonb_build_object('service','Meal','cost','50','sell','70','agencyFee','0','purchaseSourceId',:'other','merchant','Test supplier')) AS change \gset
\ir paid-approval.psql
SELECT pg_temp.check_it((SELECT sum(base_credit-base_debit)=60 FROM accounting.journal_lines WHERE account_id=:'card')
 AND (SELECT sum(amount)=2000 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (travel.card_statement(:'t',:'c',:'card',current_date,current_date,current_date,NULL)#>>'{party,balance}')::numeric=60,'card to supplier');
SELECT pg_temp.check_it((travel.ticket_statement(:'t',:'c',:'customer',current_date,current_date,current_date,NULL)#>>'{party,balance}')::numeric=350,'customer balance');
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_it((travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":"true"}')->'cardSources') @>
 jsonb_build_array(jsonb_build_object('id',:'card','active',true)),'card selector');
\echo Card correction to supplier, statements and lookups passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif

-- A second fully paid receipt stays on the same number after reassignment.
RESET ROLE;

SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('recordReceipt',true,'operationId',gen_random_uuid(),
 'draft',((:'booking'::jsonb->'draft')-'extraBookings')||jsonb_build_object('lines',jsonb_build_array(
   (:'booking'::jsonb#>'{draft,lines,0}')-ARRAY['ancillaries','bookingIndex']||jsonb_build_object('ticketNumber','9991000000077'))),
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'cash','method','cash','amount','1000.0000','currency',:'ccy','valueDate',:'today')))) AS full_booking \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'full_booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SET CONSTRAINTS ALL DEFERRED;
SELECT jsonb_build_object('kind','buyer','customerId',:'agent','retained','0','evidence','Cash receipt confirmed QA') AS change \gset
\ir paid-approval.psql
SELECT pg_temp.check_it((SELECT sum(remaining)=0 FROM travel.ticket_open_balances(:'t',:'c',current_date)
 WHERE document_id=:'sale' AND kind='receivable') AND (SELECT sum(amount)=1000 FROM finance.current_ticket_allocations WHERE item_id=:'sale'),
 'fully paid transferred to agent');
SELECT jsonb_build_object('kind','buyer','customerId',:'customer','retained','1000','evidence','Credit to original agent') AS change \gset
\ir paid-approval.psql
SELECT pg_temp.check_it((SELECT sum(remaining)=-1000 FROM travel.ticket_open_balances(:'t',:'c',current_date)
 WHERE document_id=:'sale' AND party_id=:'agent') AND
 (SELECT sum(remaining)=1000 FROM travel.ticket_open_balances(:'t',:'c',current_date)
 WHERE document_id=:'sale' AND party_id=:'customer') AND
 (SELECT sum(amount)=0 FROM finance.current_ticket_allocations WHERE item_id=:'sale')
 AND NOT EXISTS(SELECT FROM accounting.journal_lines l JOIN travel.receipt_edits e ON e.journal_id=l.journal_id
  WHERE e.document_id=:'sale' AND l.account_id IN (:'cash',:'bank')), 'fully paid retained');
\echo Fully paid, full transfer and full retention passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif
ROLLBACK;
