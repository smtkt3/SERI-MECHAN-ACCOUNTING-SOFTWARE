-- With a new ticket number the receipt and sale journal must remain linked.
\ir refund-workbench-setup.psql
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','reissue','linkedTicket','1234567891001','pnr','SVC01','travelDate',:'today'::date+2,
     'changeDate',:'today','originalTicket','9991000000003','fareDifference','100','taxDifference','20','airlinePenalty','15',
     'penaltyBearer','customer','agencyFee','5')) AS exchange \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'exchange') AS posted \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticket_refund(:'sub','aal2','qa','source',:'sale','{}') AS src \gset
SELECT pg_temp.check_it(:'src'::jsonb#>>'{tickets,2,number}'='1234567891001' AND
  :'src'::jsonb#>>'{tickets,2,history,0,old}'='9991000000003' AND (:'src'::jsonb#>>'{tickets,2,grossRemaining}')::numeric=740
  AND (:'src'::jsonb->>'due')::numeric=390,'reissued receipt');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
  'saleId',:'sale','entryDate',current_date,'tickets',jsonb_build_array(3),'action','applied','raNumber','TEST-EXCHANGE',
  'supplier',jsonb_build_object('date',current_date,'amount','410'),
  'customer',jsonb_build_object('date',current_date,'amount','110'),
  'pricing',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('line',3,'gross','500','supplierCredit','410','expected','410','mode','offset')),
    'airlinePenalty','0','agencyFee','0','plan',jsonb_build_object('kind','unused','stamp',:'src'::jsonb->>'stamp',
     'reason','Unused sector after exchange','hold','pending','payee','Test only','payouts',
     jsonb_build_array(jsonb_build_object('amount','110','accountId',:'bank','reference','BANK-TEST-EXCHANGE')))))) AS payload \gset
SELECT travel.ticket_refund(:'sub','aal2','qa','save',NULL,:'payload')->>'id' AS request_id \gset
SELECT travel.ticket_refund(:'sub','aal2','qa','submit',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1))->>'id' AS submitted \gset
\set previous 3
\set case_name reissued
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it(
 (SELECT document_number=:'original_number' AND journal_id=:'original_journal' FROM travel.ticket_documents WHERE id=:'sale')
 AND (SELECT sum(remaining)=0 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='receivable')
 AND (SELECT sum(base_credit) FILTER(WHERE account_id=:'bank')=110 AND sum(base_debit)=sum(base_credit)
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'reissued settlement');
\echo Reissued ticket current, same receipt preserved and settlement balanced
ROLLBACK;
