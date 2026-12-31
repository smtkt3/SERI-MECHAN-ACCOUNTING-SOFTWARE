-- Verify a real supplier payment before the refund, then the resulting credit.
\ir refund-workbench-setup.psql
CREATE FUNCTION pg_temp.pay_supplier(maker text,party uuid,item uuid,amount text,ccy text,bank uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;
BEGIN
 created:=(travel.ticketing_write(maker,'aal2','rehearsal','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',party,'accountingDate',current_date,'businessDate',current_date,'currency',ccy,
 'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',bank,'reference','QA supplier payment','currency',ccy,'valueDate',current_date,'amount',amount)),
 'allocations',jsonb_build_array(jsonb_build_object('itemId',item,'amount',amount))))) ->>'id')::uuid;
 PERFORM travel.ticketing_write(maker,'aal2','rehearsal','submit',created,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
 RETURN created;
END $$;
SELECT i.id AS item, i.party_id AS supplier,i.amount::text AS amount
FROM finance.current_ticket_open_items i WHERE i.id=travel.booking_payable(:'t',:'c',:'sale',2) \gset
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.pay_supplier(:'sub',:'supplier',:'item',:'amount',:'ccy',:'bank') AS request_id \gset
\set previous 2
\set case_name settlement
\ir receipt-settlement-approval.psql
SELECT travel.ticket_refund(:'sub','aal2','qa','source',:'sale','{}') AS src \gset
SELECT pg_temp.check_it((:'src'::jsonb#>>'{tickets,2,payable}')::numeric=0,'original paid balance');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
  'saleId',:'sale','entryDate',current_date,'tickets',jsonb_build_array(3),'action','applied','raNumber','TEST-CREDIT',
  'supplier',jsonb_build_object('date',current_date,'amount','410'),
  'customer',jsonb_build_object('date',current_date,'amount','250'),
  'pricing',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('line',3,'gross','500','supplierCredit','410','expected','410','mode','credit','reference','CREDIT-NOTE')),
    'airlinePenalty','0','agencyFee','0','plan',jsonb_build_object('kind','partial','stamp',:'src'::jsonb->>'stamp',
     'reason','Supplier credit after payment','hold','credit','payouts','[]'::jsonb)))) AS payload \gset
SELECT travel.ticket_refund(:'sub','aal2','qa','save',NULL,:'payload')->>'id' AS request_id \gset
SELECT travel.ticket_refund(:'sub','aal2','qa','submit',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1))->>'id' AS submitted \gset
\set previous 3
\set case_name supplier_credit
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT document_number=:'original_number' AND journal_id=:'original_journal' FROM travel.ticket_documents WHERE id=:'sale')
 AND (SELECT sum(remaining)=-250 FROM travel.ticket_open_balances(:'t',:'c',current_date) WHERE document_id=:'sale' AND kind='receivable')
 AND travel.ticket_remaining(:'t',:'c',:'item',:'amount',current_date)=-410
 AND NOT EXISTS(SELECT FROM accounting.journal_lines WHERE journal_id=:'request_id_journal' AND account_id IN (:'cash',:'bank'))
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,arDifference}')::numeric=0
 AND (travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)#>>'{reconciliation,apDifference}')::numeric=0,'both credits and no invented cash');
\echo Paid supplier credit and retained customer credit passed
ROLLBACK;
