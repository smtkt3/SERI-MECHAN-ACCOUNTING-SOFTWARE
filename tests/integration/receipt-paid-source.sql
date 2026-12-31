\ir receipt-setup.psql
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

-- Use the same scoped approval inbox and decision command as the API.
CREATE FUNCTION pg_temp.review_task(subject text,source uuid,initial_state text,expected_state text)
 RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE task uuid; view_data jsonb; payload jsonb; result jsonb; replay jsonb;
BEGIN
 SELECT (x->>'id')::uuid INTO STRICT task FROM jsonb_array_elements(
  finance.payment_approval_inbox(subject,NULL)->'items') x WHERE x->>'sourceId'=source::text;
 view_data:=finance.payment_approval_inbox(subject,task);
 IF view_data->>'state' IS DISTINCT FROM initial_state OR view_data->>'journalId' IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected initial approval state %',view_data->>'state'; END IF;
 payload:=jsonb_build_object('operationId',gen_random_uuid(),'decision','approve','expectedVersion',view_data->'version','digest',view_data->>'digest');
 IF expected_state='denied' THEN
   BEGIN
    PERFORM finance.decide_payment_approval(subject,'aal2','self-review',task,payload);
    RAISE EXCEPTION 'Self approval accepted';
   EXCEPTION WHEN insufficient_privilege THEN RETURN NULL; END;
 END IF;
 IF view_data->>'needsDecision' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Wrong reviewer'; END IF;
 BEGIN
   PERFORM finance.decide_payment_approval(subject,'missing','unverified',task,payload);
   RAISE EXCEPTION 'Unverified approval accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 result:=finance.decide_payment_approval(subject,'aal2','qa-approval',task,payload);
 IF result->>'state' IS DISTINCT FROM expected_state OR (result->>'journalId' IS NOT NULL)<>(expected_state='posted') THEN
    RAISE EXCEPTION 'Approval % failed at %: %',view_data->>'kind', result->>'state',result->>'reason'; END IF;
 replay:=finance.decide_payment_approval(subject,'aal2','qa-replay',task,payload);
 IF (replay->>'state',replay->>'journalId') IS DISTINCT FROM (result->>'state',result->>'journalId')
 THEN RAISE EXCEPTION 'Duplicate approval changed the posting';END IF;
 RETURN (result->>'journalId')::uuid;
END $$;
-- Rehearse the manual-price fixture independently of the local company's calculator setting.
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SELECT id AS ap2,party_id AS sup2 FROM finance.ticket_open_items WHERE document_id=:'sale' AND booking_index=1 AND kind='payable' \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.pay_supplier(:'sub',:'sup2',:'ap2',:'paid',:'ccy',:'bank') AS request_id \gset
\if :{?local_review}
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.ticketing_write(:'checker','aal2','local-test','check',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',2)) AS reviewed \gset
SELECT travel.ticketing_read(:'checker','aal2','document',:'request_id','{}')#>>'{document,reviewDigest}' AS digest \gset
SELECT travel.ticketing_write(:'checker','aal2','local-test','approve',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',2,'digest',:'digest','executor','preparer')) AS accepted \gset
SET LOCAL app.current_actor_id=:'actor';
SELECT travel.ticketing_write(:'sub','aal2','local-test','post',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3))->>'journalId' AS request_id_journal \gset
\echo Supplier payment authorised and posted using current local roles
\else
\set case_name pay
\set previous 2
\ir receipt-settlement-approval.psql
\endif
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}')#>'{receiptEdit,supplierSettlements}' AS states \gset
SELECT jsonb_build_object('recipient',:'recipient','evidence','Bank QA reference 588',
 'redirects',CASE WHEN :'recipient'='split' THEN '[{"line":1,"amount":"350"}]' ELSE '[]' END::jsonb) AS settlement \gset
SELECT jsonb_build_object('kind','batch','changes',jsonb_build_array(
 jsonb_build_object('kind','source','sourceId',:'source','line',1,'settlement',:'settlement'::jsonb),
 jsonb_build_object('kind','source','sourceId',:'source','line',2))) AS change \gset
CREATE FUNCTION pg_temp.deny(text,uuid,jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticketing_write($1,'aal2','qa','receipt-control',null,jsonb_build_object(
  'operationId',gen_random_uuid(),'action','preview','saleId',$2,'change',$3,'reason','Invalid allocation rehearsal',
  'expectedVersion',travel.ticketing_read($1,'aal2','document',$2,'{}')#>'{document,version}'));
 RAISE EXCEPTION 'Invalid correction reached review';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
SELECT pg_temp.deny(:'sub',:'sale',:'change'::jsonb#-'{changes,0,settlement}');
SELECT pg_temp.deny(:'sub',:'sale',jsonb_set(:'change','{changes,0,settlement}','{"recipient":"split","redirects":[{"line":1,"amount":"1201"}],"evidence":"invalid"}'));
\ir paid-approval.psql
SELECT count(*)=1 AS history_ok FROM travel.receipt_edits e CROSS JOIN jsonb_array_elements(e.fields) f
 WHERE e.document_id=:'sale' AND f->>'label'='Approved by' AND length(f->>'after')>0 \gset
\if :history_ok
\else
DO $$BEGIN RAISE EXCEPTION 'Reviewer names missing'; END$$;
\endif
SELECT (CASE :'recipient' WHEN 'original' THEN 0 WHEN 'split' THEN 350 ELSE :paid END) AS sent \gset
SELECT id AS new_item FROM finance.ticket_open_items WHERE document_id=:'sale' AND booking_index=2 AND kind='payable' \gset
CREATE FUNCTION pg_temp.assert_paid(doc uuid,orig uuid,corrected uuid,retained numeric,due numeric,customer numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE i record; expected numeric; actual numeric; bal numeric; gl numeric; st jsonb;
BEGIN
 FOR i IN SELECT * FROM finance.current_ticket_open_items WHERE document_id=doc LOOP
  expected:=CASE WHEN i.id=orig THEN -retained WHEN i.id=corrected THEN due WHEN i.kind='payable' THEN 800 ELSE customer END;
  actual:=travel.ticket_remaining(i.tenant_id,i.company_id,i.id,i.amount,current_date);
  SELECT remaining INTO bal FROM travel.ticket_open_balances(i.tenant_id,i.company_id,current_date) WHERE id=i.id;
  SELECT sum(CASE WHEN i.kind='payable' THEN base_credit-base_debit ELSE base_debit-base_credit END) INTO gl
   FROM accounting.journal_lines WHERE subledger_id=i.id::text AND account_id=i.control_account_id;
  IF expected IS DISTINCT FROM actual OR actual IS DISTINCT FROM bal OR actual IS DISTINCT FROM gl THEN
    RAISE EXCEPTION 'Expected %, remaining %, due %, GL %',expected,actual,bal,gl; END IF;
  IF i.kind='payable' THEN
    st:=travel.ticket_statement(i.tenant_id,i.company_id,i.party_id,current_date,current_date,current_date,NULL);
    IF (st#>>'{party,balance}')::numeric IS DISTINCT FROM ((st->>'opening')::numeric+(st->>'activityCredit')::numeric-(st->>'activityDebit')::numeric)
    THEN RAISE EXCEPTION 'Statement mismatch'; END IF;
  END IF;
 END LOOP;
END $$;
SELECT pg_temp.assert_paid(:'sale',:'ap2',:'new_item',:paid-:sent,1200-:sent,250);
SELECT (:'states'::jsonb#>>'{0,paid}')::numeric=:paid AND
 (SELECT count(*)=1 AND sum(base_credit)=:paid FROM accounting.journal_lines WHERE journal_id=:'request_id_journal' AND account_id=:'bank')
 AND NOT EXISTS(SELECT FROM accounting.journal_lines WHERE journal_id=(:'result'::jsonb->>'journalId')::uuid AND account_classification<>'liability') AS ok \gset
\if :ok
\echo :paid :recipient reallocation, statements, unchanged original receipt, bank and customer, GL balance and replay passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif
\else
DO $$BEGIN RAISE EXCEPTION 'Payment effects changed'; END$$;
\endif
SELECT :paid-:sent>0 AS has_credit \gset
\if :has_credit
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('kind','supplierCredit','itemId',:'ap2','amount','100','evidence','Confirmed return 575',
 'destination',jsonb_build_object('mode','refund','method','bank','accountId',:'bank')) AS change \gset
\ir paid-approval.psql
SELECT pg_temp.assert_paid(:'sale',:'ap2',:'new_item',:paid-:sent-100,1200-:sent,250);
SELECT count(*)=1 AND sum(base_debit)=100 AS returned FROM accounting.journal_lines WHERE journal_id=(:'result'::jsonb->>'journalId')::uuid AND account_id=:'bank' \gset
\if :returned
\echo Actual bank refund approved, posted and reconciled
\else
DO $$BEGIN RAISE EXCEPTION 'Return account missing'; END$$;
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.deny(:'sub',:'sale',:'change');
SELECT pg_temp.deny(:'sub',:'sale',jsonb_build_object('kind','supplierCredit','itemId',:'ap2','amount','30','evidence','wrong supplier',
 'destination',jsonb_build_object('mode','apply','targetId',:'new_item')));
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,replace(replace(:'booking',:'booking'::jsonb->>'operationId',gen_random_uuid()::text),'9991000','9992000')::jsonb)->>'id' AS another \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT id AS target FROM finance.ticket_open_items WHERE document_id=:'another' AND booking_index=1 AND kind='payable' \gset
SET CONSTRAINTS ALL DEFERRED;
SELECT jsonb_build_object('kind','supplierCredit','itemId',:'ap2','amount',(:paid-:sent-100)::text,'evidence','Apply remaining credit',
  'destination',jsonb_build_object('mode','apply','targetId',:'target')) AS change \gset
\ir paid-approval.psql
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.deny(:'sub',:'sale',:'change');
RESET ROLE;
SELECT pg_temp.assert_paid(:'sale',:'ap2',:'new_item',0,1200-:sent,250);
SELECT travel.ticket_remaining(tenant_id,company_id,id,amount,current_date)=1200-(:paid-:sent-100) AND
 (SELECT sum(base_credit-base_debit) FROM accounting.journal_lines WHERE subledger_id=:'target')=1200-(:paid-:sent-100)
 AS applied FROM finance.current_ticket_open_items WHERE id=:'target' \gset
\if :applied
\echo Remaining credit applied against a second receipt, target and original GL matched
\else
DO $$BEGIN RAISE EXCEPTION 'Credit application mismatch'; END$$;
\endif
\endif
ROLLBACK;
