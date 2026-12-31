\ir receipt-setup.psql
CREATE FUNCTION pg_temp.pay_supplier(maker text,party uuid,item uuid,amount text,ccy text,bank uuid,cash uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;
BEGIN
 created:=(travel.ticketing_write(maker,'aal2','rehearsal','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',party,'accountingDate',current_date,'businessDate',current_date,'currency',ccy,
 'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',bank,'reference','QA supplier payment','currency',ccy,'valueDate',current_date,'amount',(amount::numeric-150.25)::text),
 jsonb_build_object('method','cash','accountId',cash,'reference','QA cash','currency',ccy,'valueDate',current_date,'amount','150.25')),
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
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SELECT id AS ap2,party_id AS sup2 FROM finance.ticket_open_items WHERE document_id=:'sale' AND booking_index=1 AND kind='payable' \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.pay_supplier(:'sub',:'sup2',:'ap2',:'paid',:'ccy',:'bank',:'cash') AS request_id \gset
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

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT set_config('qa.pay_document',:'request_id',true) as pay_doc,set_config('qa.pay_amount',:'paid',true) as pay_amount \gset qa_
DO $test$
DECLARE payment travel.ticket_documents; expected numeric:=current_setting('qa.pay_amount')::numeric;
BEGIN
 SELECT * INTO STRICT payment FROM travel.ticket_documents WHERE id=current_setting('qa.pay_document')::uuid;
 IF payment.status<>'posted' OR payment.amount<>expected OR NOT EXISTS(
 SELECT FROM accounting.journal_lines l WHERE l.journal_id=payment.journal_id
 HAVING count(*)=3 AND sum(base_credit)=expected AND sum(base_debit)=expected AND count(*) FILTER(WHERE base_credit=150.25)=1)
 OR NOT EXISTS (SELECT FROM travel.ticket_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') p
 JOIN accounting.journal_lines l ON l.journal_id=payment.journal_id AND l.account_id=(p->>'accountId')::uuid AND l.base_credit=(p->>'amount')::numeric
 WHERE r.document_id=payment.id AND r.revision=payment.revision AND nullif(p->>'reference','') IS NOT NULL
 HAVING count(DISTINCT l.account_id)=2 AND sum(l.base_credit)=expected)
 OR NOT EXISTS(SELECT FROM finance.ticket_supplier_allocations a JOIN finance.ticket_open_items i ON i.id=a.item_id
 WHERE a.document_id=payment.id AND a.amount=expected AND travel.ticket_remaining(i.tenant_id,i.company_id,i.id,i.amount,current_date)=1200-expected)
 THEN RAISE EXCEPTION 'supplier split mismatch'; END IF;
 RAISE NOTICE 'Verified posted % supplier split % against both accounts and remaining payable %',payment.currency,expected,1200-expected;
END $test$;
\if :{?local_review}
\else
SET CONSTRAINTS ALL DEFERRED;
SELECT id AS original_allocation FROM finance.ticket_supplier_allocations WHERE document_id=:'request_id' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_correction','originalPaymentId',:'request_id','accountingDate',current_date,
 'mode','full_remaining','reason','Synthetic full split correction','evidenceReference','QA correction',
 'allocations',jsonb_build_array(jsonb_build_object('allocationId',:'original_allocation','amount',:'paid')))))->>'id' AS request_id \gset
\if :{?check_all14}
\set target_kind supplier_correction
\set direct_refund 0
\if :{?check_off}
\ir owner-off.psql
\endif
\ir direct-matrix.psql
\endif
SELECT travel.ticketing_write(:'sub','aal2','qa','submit',:'request_id',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1)) as submitted \gset
\set previous 3
\set case_name correction
\ir receipt-settlement-approval.psql
RESET ROLE;
SELECT count(*)=2 AND sum(l.base_debit)=:'paid'::numeric AND
 travel.ticket_remaining(:'t',:'c',:'ap2',1200,current_date)=1200 AS restored
FROM accounting.journal_lines l JOIN accounting.journal_lines source ON source.journal_id=(
 SELECT journal_id FROM travel.ticket_documents WHERE id=current_setting('qa.pay_document')::uuid)
 AND l.account_id=source.account_id AND l.base_debit=source.base_credit AND l.base_debit>0
WHERE l.journal_id=:'request_id_journal' \gset
\if :restored
\echo Split supplier correction restored both accounts and payable
\else
DO $BEGIN RAISE EXCEPTION 'correction failed'; END$;
\endif
\endif
ROLLBACK;
