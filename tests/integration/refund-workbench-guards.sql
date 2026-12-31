-- Run only on network-disabled local restores, under the same setup as refund-workbench.sql.
\ir refund-workbench-setup.psql
CREATE FUNCTION pg_temp.refund_guards(maker text,s uuid,bank uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE src jsonb;d jsonb;invalid jsonb; ok int:=0; rid uuid;
BEGIN
 src:=travel.ticket_refund(maker,'aal2','qa','source',s,'{}');
 d:=jsonb_build_object('saleId',s,'entryDate',current_date,'action','applied','raNumber','GUARD-TEST',
   'tickets',jsonb_build_array(1),
   'supplier',jsonb_build_object('amount','50','date',current_date),
   'customer',jsonb_build_object('amount','0','date',current_date),
   'pricing',jsonb_build_object('airlinePenalty','0','agencyFee','0','lines',jsonb_build_array(
    jsonb_build_object('line',1,'gross','70','expected','50','supplierCredit','50','mode','card','serviceIndex',1)),
    'plan',jsonb_build_object('kind','service','reason','Isolated guard check','hold','pending','stamp',src->>'stamp','payouts','[]'::jsonb)));
 FOR invalid IN SELECT unnest(ARRAY[
   jsonb_set(d,'{pricing,plan,stamp}',to_jsonb(repeat('0',64))),
   jsonb_set(d,'{pricing,lines,0,mode}','"offset"'),
   jsonb_set(d,'{pricing,lines,0,gross}','"70.01"'),
   jsonb_set(d,'{pricing,lines,0,expected}','"50.01"'),
   jsonb_set(d,'{pricing,lines,0,supplierCredit}','"50.01"'),
   jsonb_set(d,'{pricing,lines}',(d#>'{pricing,lines}')||(d#>'{pricing,lines}')),
   jsonb_set(d,'{pricing,plan,kind}','"full"'),
   jsonb_set(d,'{pricing,plan,kind}','"void"'),
   jsonb_set(d,'{pricing,plan}',(d#>'{pricing,plan}')||jsonb_build_object('payee','Test','payouts',
    jsonb_build_array(jsonb_build_object('accountId',bank,'amount','1','reference','Excess'))))
 ]) LOOP
   BEGIN
     PERFORM travel.ticket_refund(maker,'aal2','qa','save',NULL,jsonb_build_object('operationId',gen_random_uuid(),'draft',invalid));
     RAISE EXCEPTION 'Unexpected acceptance at %',ok;
   EXCEPTION WHEN check_violation THEN
     IF SQLERRM NOT IN ('REFUND_PRICING_INVALID','REFUND_AMOUNT_CHANGED','TICKET_REFUND_ACCOUNT') THEN RAISE; END IF;
     ok:=ok+1;
   END;
 END LOOP;
 rid:=(travel.ticket_refund(maker,'aal2','qa','save',NULL,jsonb_build_object('operationId',gen_random_uuid(),'draft',d))->>'id')::uuid;
 BEGIN
   PERFORM travel.ticket_refund(maker,'aal2','qa','save',NULL,jsonb_build_object('operationId',gen_random_uuid(),'draft',d));
   RAISE EXCEPTION 'Unexpected parallel claim';
 EXCEPTION WHEN unique_violation THEN
   IF SQLERRM<>'TICKET_REFUND_DUPLICATE' THEN RAISE;END IF;
 END;
 PERFORM travel.ticket_refund(maker,'aal2','qa','submit',rid,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.refund_guards(:'sub',:'sale',:'bank');
SELECT (travel.ticket_refund(:'sub','aal2','qa','list',NULL,jsonb_build_object('saleId',:'sale','queue','review'))#>>'{items,0,id}') AS request_id \gset
\set previous 2
\set case_name due_only
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT pg_temp.check_it((SELECT sum(remaining)=180 FROM travel.ticket_open_balances(:'t',:'c',current_date)
 WHERE document_id=:'sale' AND kind='receivable')
 AND NOT EXISTS(SELECT FROM accounting.journal_lines WHERE journal_id=:'request_id_journal' AND account_id IN (:'cash',:'bank'))
 AND (SELECT sum(base_credit-base_debit)=0 FROM accounting.journal_lines WHERE account_id=:'card'),'due-only and original card');
\echo 10 invalid requests denied and a due-only credit posted once
ROLLBACK;
