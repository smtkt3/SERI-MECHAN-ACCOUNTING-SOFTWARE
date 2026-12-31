\ir refund-workbench-setup.psql
CREATE FUNCTION pg_temp.refund_ticket(maker text,receipt uuid,line int,gross text,credit text,penalty text,fee text,
  bearer text,payout text,treasury uuid,control uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;
BEGIN
 created:=(travel.ticket_refund(maker,'aal2','rehearsal','save',NULL,
  jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
  'saleId',receipt,'entryDate',current_date,'tickets',jsonb_build_array(line),'action','applied','raNumber','SYNTHETIC-'||line,
  'supplier',jsonb_build_object('date',current_date,'amount',credit,'accountId',control),
  'customer',jsonb_build_object('date',current_date,'amount',payout,'accountId',treasury),
  'pricing',jsonb_build_object('ancillaryIndex',1,'lines',jsonb_build_array(jsonb_build_object('line',line,'gross',gross,'supplierCredit',credit)),
    'airlinePenalty',penalty,'penaltyBearer',bearer,'agencyFee',fee,'payoutReference','QA-REFUND-'||line))))->>'id')::uuid;
 PERFORM travel.ticket_refund(maker,'aal2','rehearsal','submit',created,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
 RETURN created;
END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.refund_ticket(:'sub',:'sale',1,'70','50','0','0','customer','0',:'cash',:'card') as part \gset
\set case_name part
\set request_id :part
\set previous 2
\ir receipt-settlement-approval.psql
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.check_it((SELECT sum(base_credit-base_debit)=0 FROM accounting.journal_lines WHERE account_id=:'card')
 AND (SELECT sum(amount)=1950 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (SELECT sum(remaining)=180 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='receivable'),
 'credit card recovery, buyer offset and supplier AP');
\echo Approved credit card refund and original supplier balances passed
ROLLBACK;
