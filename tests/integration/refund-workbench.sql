-- Rollback-only. Reuse the isolated card sale and two authorised reviewers.
\ir refund-workbench-setup.psql
\if :{?dedicated_controls}
\ir party-controls-transfer.psql
\endif
CREATE FUNCTION pg_temp.workbench(maker text,s uuid,kind text,items jsonb,payments jsonb,
 payout numeric,fee numeric DEFAULT 0,penalty numeric DEFAULT 0,bearer text DEFAULT 'customer',parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;src jsonb;input jsonb;summary jsonb;
BEGIN
 src:=travel.ticket_refund(maker,'aal2','qa','source',s,'{}');
 input:=jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object('saleId',s,
  'entryDate',current_date,'tickets',(SELECT jsonb_agg(DISTINCT (x->>'line')::int) FROM jsonb_array_elements(items) x),
  'action','applied','raNumber','TEST-'||gen_random_uuid(),
  'supplier',jsonb_build_object('date',current_date,'amount',(SELECT sum((x->>'supplierCredit')::numeric)::text FROM jsonb_array_elements(items) x)),
  'customer',jsonb_build_object('date',current_date,'amount',payout::text),
  'pricing',jsonb_build_object('lines',items,'airlinePenalty',penalty::text,'agencyFee',fee::text,'penaltyBearer',bearer,
  'plan',jsonb_strip_nulls(jsonb_build_object('stamp',src->>'stamp','kind',kind,'reason','Carrier confirmation TEST',
    'parentId',parent,'payee','Test customer','hold','pending','dueDate',current_date+5,'payouts',payments)))));
 created:=(travel.ticket_refund(maker,'aal2','qa','save',NULL,input)->>'id')::uuid;
 IF (travel.ticket_refund(maker,'aal2','qa','save',NULL,input)->>'id')::uuid<>created THEN RAISE EXCEPTION 'Retry';END IF;
 PERFORM travel.ticket_refund(maker,'aal2','qa','submit',created,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
 RETURN created;
END $$;
CREATE FUNCTION pg_temp.pay(a uuid,v numeric) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('accountId',a,'amount',v::text,'reference','PAYOUT-'||gen_random_uuid())
$$;
CREATE FUNCTION pg_temp.part(l int,k int,g numeric,v numeric,w numeric,m text,bank uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_strip_nulls(jsonb_build_object('line',l,'serviceIndex',k,'gross',g::text,'supplierCredit',v::text,'expected',w::text,'mode',m,'accountId',bank)) $$;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','partial',jsonb_build_array(
 pg_temp.part(1,1,35,25,50,'card'),pg_temp.part(1,2,35,30,30,'offset'),
 pg_temp.part(1,null,330,100,200,'offset'),pg_temp.part(2,null,300,0,200,'pending')),
 jsonb_build_array(pg_temp.pay(:'cash',100),pg_temp.pay(:'bank',170)),380,20,50) AS first \gset
\set case_name mixed
\set request_id :first
\set previous 2
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT travel.refund_progress(a) AS progress FROM travel.ticket_refund_revisions a WHERE refund_id=:'first' AND status='posted' \gset
SELECT pg_temp.check_it((:'progress'::jsonb->>'supplier')::numeric=325 AND (:'progress'::jsonb->>'customer')::numeric=110 AND
 (SELECT sum(remaining)=-110 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='receivable') AND
 (SELECT sum(remaining)=1820 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='payable')
 AND (SELECT sum(base_credit-base_debit)=25 FROM accounting.journal_lines WHERE account_id=:'card'),'mixed supplier split');
SELECT pg_temp.check_it((SELECT sum(base_credit) FILTER(WHERE account_id=:'cash')=100 AND sum(base_credit) FILTER(WHERE account_id=:'bank')=170
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal'),'separate tenders');
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_it(jsonb_array_length(travel.ticket_refund(:'sub','aal2','qa','list',NULL,jsonb_build_object('queue','supplier','saleId',:'sale')) -> 'items')=1,'supplier filter');
SELECT pg_temp.workbench(:'sub',:'sale','settlement',jsonb_build_array(
 pg_temp.part(1,1,0,25,25,'card'),pg_temp.part(1,null,0,100,100,'offset'),pg_temp.part(2,null,0,200,200,'deposit',:'bank')),
 jsonb_build_array(pg_temp.pay(:'bank',110)),110,0,0,'agency',:'first') AS second \gset
\set case_name followup
\set request_id :second
\set previous 3
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT (travel.refund_progress(a)->>'supplier')::numeric=0 AND (travel.refund_progress(a)->>'customer')::numeric=0
 FROM travel.ticket_refund_revisions a WHERE refund_id=:'first' AND status='posted') AND
 (SELECT sum(base_credit-base_debit)=0 FROM accounting.journal_lines WHERE account_id=:'card') AND
 (SELECT sum(remaining)=0 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='receivable')
 AND (SELECT sum(remaining)=1720 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='payable'),'follow-up cleared');
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','service',jsonb_build_array(pg_temp.part(1,1,35,0,0,'pending')),
 jsonb_build_array(pg_temp.pay(:'cash',35)),35) AS service \gset
\set request_id :service
\set case_name ancillary
\set previous 4
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_credit)=sum(base_debit) FROM accounting.journal_lines)
 AND (SELECT document_number=:'original_number' AND journal_id=:'original_journal' FROM travel.ticket_documents WHERE id=:'sale')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'original sale and dashboard reconciliation');
SAVEPOINT trial;
-- As in a fresh posting transaction, defer the journal test until its lines exist.
-- The approval gateway forces it to IMMEDIATE before acknowledging a post.
SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','full',jsonb_build_array(pg_temp.part(1,null,565,520,520,'offset'),pg_temp.part(2,null,600,500,500,'offset'),pg_temp.part(3,null,600,500,500,'offset')),
 jsonb_build_array(pg_temp.pay(:'bank',1745)),1745,20,50,'agency') AS trialcase \gset
\set request_id :trialcase
\set case_name fullcase
\set previous 5
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_debit)=sum(base_credit) AND sum(base_credit) FILTER(WHERE account_id=:'bank')=1745
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'full journal and dashboard');
ROLLBACK TO SAVEPOINT trial;
\echo full verified
SAVEPOINT trial;
-- As in a fresh posting transaction, defer the journal test until its lines exist.
-- The approval gateway forces it to IMMEDIATE before acknowledging a post.
SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','void',jsonb_build_array(pg_temp.part(3,null,600,500,500,'offset')),
 jsonb_build_array(pg_temp.pay(:'bank',600)),600) AS trialcase \gset
\set request_id :trialcase
\set case_name voidcase
\set previous 5
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_debit)=sum(base_credit) AND sum(base_credit) FILTER(WHERE account_id=:'bank')=600
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'void journal and dashboard');
ROLLBACK TO SAVEPOINT trial;
\echo void verified
SAVEPOINT trial;
-- As in a fresh posting transaction, defer the journal test until its lines exist.
-- The approval gateway forces it to IMMEDIATE before acknowledging a post.
SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','unused',jsonb_build_array(pg_temp.part(3,null,100,0,80,'disputed')),
 jsonb_build_array(pg_temp.pay(:'bank',100)),100) AS trialcase \gset
\set request_id :trialcase
\set case_name unusedcase
\set previous 5
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_debit)=sum(base_credit) AND sum(base_credit) FILTER(WHERE account_id=:'bank')=100
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'unused journal and dashboard');
ROLLBACK TO SAVEPOINT trial;
\echo unused verified
SAVEPOINT trial;
-- As in a fresh posting transaction, defer the journal test until its lines exist.
-- The approval gateway forces it to IMMEDIATE before acknowledging a post.
SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','tax',jsonb_build_array(pg_temp.part(3,null,40,0,0,'rejected')),
 jsonb_build_array(pg_temp.pay(:'bank',40)),40) AS trialcase \gset
\set request_id :trialcase
\set case_name taxcase
\set previous 5
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_debit)=sum(base_credit) AND sum(base_credit) FILTER(WHERE account_id=:'bank')=40
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'tax journal and dashboard');
ROLLBACK TO SAVEPOINT trial;
\echo tax verified
SAVEPOINT trial;
-- As in a fresh posting transaction, defer the journal test until its lines exist.
-- The approval gateway forces it to IMMEDIATE before acknowledging a post.
SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.workbench(:'sub',:'sale','involuntary',jsonb_build_array(pg_temp.part(3,null,600,500,500,'deposit',:'bank')),
 jsonb_build_array(pg_temp.pay(:'bank',600)),600) AS trialcase \gset
\set request_id :trialcase
\set case_name involuntarycase
\set previous 5
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(base_debit)=sum(base_credit) AND sum(base_credit) FILTER(WHERE account_id=:'bank')=600
 FROM accounting.journal_lines WHERE journal_id=:'request_id_journal')
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'involuntary journal and dashboard');
ROLLBACK TO SAVEPOINT trial;
\echo involuntary verified
\echo Split, follow-up, card and partial service ledgers matched
ROLLBACK;
