-- psql regression check for a disposable, restored local test database with a posted manual sale.
-- Never run against shared records. All writes use the same ticketing gateway and roll back.
\set ON_ERROR_STOP on
BEGIN;
SELECT id as sale,tenant_id as t,company_id as c,prepared_by as actor,prepared_subject as sub,customer_id as customer FROM travel.ticket_documents WHERE kind='sale' AND status='posted' AND direct_posting ORDER BY id DESC limit 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as d \gset
select :'d'::jsonb#>>'{receiptEdit,canEdit}',jsonb_array_length(:'d'::jsonb#>'{receiptEdit,payments}'),:'d'::jsonb#>>'{receiptEdit,collected}';
select jsonb_build_object('operationId',gen_random_uuid(),'correctReceipt',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
'customerName','Test passenger','reason','Correct passenger details','draft',jsonb_set(:'d'::jsonb->'draft'||'{"pnr":"CHECKR","notes":"Test note","customerPhone":"601234567899","travelDate":"2026-12-30"}'::jsonb,'{lines,0,passenger}','"Test passenger"')) as changes \gset
select travel.ticketing_write(:'sub','aal2','local-check','correct-receipt',:'sale',:'changes') as result \gset
select travel.ticketing_write(:'sub','aal2','local-check','correct-receipt',:'sale',:'changes')=:'result'::jsonb AS replay;
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as edited \gset
select :'edited'::jsonb#>>'{document,version}',:'edited'::jsonb#>>'{document,customer}',:'edited'::jsonb#>>'{draft,pnr}',jsonb_array_length(:'edited'::jsonb#>'{receiptEdit,changes}'),:'edited'::jsonb#>>'{document,outstanding}',:'edited'::jsonb#>>'{receiptEdit,collected}';
select travel.sale_receipt_register(:'sub','{"pnr":"CHECKR"}')::text like '%Test passenger%';
select travel.cash_customer_profile(:'sub',:'customer',NULL)::text like '%2026-12-30%';
select travel.ticket_issuance_summary(:'sub',current_date) is not null;
select set_config('test.receipt_id',:'sale',true) as test_id, set_config('test.receipt_subject',:'sub',true) as test_sub,
  set_config('test.receipt_data',:'changes',true) as input_data, set_config('test.receipt_before',:'d',true) as old_data \gset
DO $test$
DECLARE
  s text := current_setting('test.receipt_subject');
  sale uuid := current_setting('test.receipt_id')::uuid;
  input jsonb := current_setting('test.receipt_data')::jsonb;
  before_edit jsonb := current_setting('test.receipt_before')::jsonb;
  doc jsonb := travel.ticketing_read(s,'aal2','document',sale,'{}');
  problem text;
  invalid jsonb;
  expected text;
BEGIN
  IF doc#>>'{draft,pnr}' IS DISTINCT FROM 'CHECKR' OR doc#>>'{document,customer}' IS DISTINCT FROM 'Test passenger'
    OR coalesce(doc#>>'{receiptEdit,changes,0,editor}','')=''
    OR doc#>'{receiptEdit,collected}' IS DISTINCT FROM before_edit#>'{receiptEdit,collected}'
    OR doc#>'{document,outstanding}' IS DISTINCT FROM before_edit#>'{document,outstanding}'
    OR doc#>'{document,journalId}' IS DISTINCT FROM before_edit#>'{document,journalId}'
    OR (doc#>>'{document,version}')::integer IS DISTINCT FROM (input->>'expectedVersion')::integer+1
    OR travel.sale_receipt_register(s,'{"pnr":"CHECKR"}')::text NOT LIKE '%Test passenger%'
    OR travel.cash_customer_profile(s,(doc#>>'{document,customerId}')::uuid,NULL)::text NOT LIKE '%2026-12-30%'
    THEN RAISE EXCEPTION 'Edited receipt did not reconcile'; END IF;
  input := input || jsonb_build_object('operationId',gen_random_uuid());
  FOR invalid,expected IN
    WITH fresh AS (SELECT input||jsonb_build_object('expectedVersion',doc#>'{document,version}') AS payload)
    SELECT input,'RECEIPT_EDIT_CONFLICT' UNION ALL
    SELECT payload,'RECEIPT_EDIT_EMPTY' FROM fresh UNION ALL
    SELECT jsonb_set(payload,'{draft,lines,0,sell}','"0.0001"'),
      CASE WHEN doc#>>'{receiptEdit,canAdjustAmounts}'='true' THEN 'TICKET_OVERALLOCATION' ELSE 'RECEIPT_EDIT_FINANCIAL' END
      FROM fresh WHERE (doc#>>'{receiptEdit,collected}')::numeric>0.0001 OR doc#>>'{receiptEdit,canAdjustAmounts}'='false' UNION ALL
    SELECT jsonb_set(payload,'{draft,lines,0,unknownAmount}','"1.0000"'),'RECEIPT_EDIT_FINANCIAL' FROM fresh UNION ALL
    SELECT jsonb_set(payload,'{draft,customerId}',to_jsonb(gen_random_uuid())),'RECEIPT_EDIT_LOCKED' FROM fresh UNION ALL
    SELECT payload||'{"collectionPlan":{}}'::jsonb,'RECEIPT_EDIT_PAYMENT' FROM fresh
  LOOP
    BEGIN
      PERFORM travel.ticketing_write(s,'aal2','test-rejection','correct-receipt',sale,invalid);
      RAISE EXCEPTION 'Missing rejection for %',expected;
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS problem=MESSAGE_TEXT;
      IF problem<>expected THEN RAISE; END IF;
    END;
  END LOOP;
  IF has_table_privilege(current_user,'travel.receipt_edits','SELECT,INSERT,UPDATE,DELETE')
    THEN RAISE EXCEPTION 'Unexpected direct access to receipt edits'; END IF;
END $test$;
ROLLBACK;