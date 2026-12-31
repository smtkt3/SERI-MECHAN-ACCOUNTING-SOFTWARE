-- psql, disposable copies of the two enrolled local workspaces only.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF current_setting('listen_addresses')<>'' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RAISE EXCEPTION 'Use a disposable socket-only local copy'; END IF;
END $$;
SELECT current_database()='seri_bd_development' AS bd \gset
\if :bd
SET LOCAL TIME ZONE 'Asia/Dhaka';
\set ccy BDT
\else
SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur';
\set ccy MYR
\endif
SELECT current_date AS today, count(*) AS initial FROM accounting.journal_entries \gset
SELECT m.tenant_id as t,m.company_id as c,m.user_id as actor,i.subject as sub,
  v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch,s.id AS source FROM platform.company_memberships m
  join platform.external_identities i on m.user_id=i.user_id
  join config.voucher_posting_rules vr on vr.company_id=m.company_id and vr.authority_ref='owner-managed-v1:'||m.user_id::text
  join config.accounting_policy_versions v on v.company_id=m.company_id and v.status='approved'
  join travel.ticket_master_entries s on s.company_id=m.company_id and s.kind='source' and v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
  WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections k WHERE k.tenant_id=m.tenant_id AND k.company_id=m.company_id) AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.post') AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.post') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SELECT coalesce((SELECT s.id FROM travel.ticket_master_entries s join config.accounting_policy_versions v on v.company_id=s.company_id and v.status='approved'
  WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text AND s.id<>:'source' LIMIT 1),:'source') AS other \gset
SELECT CASE WHEN :'bd'::boolean THEN 'bd_voucher_reviewer' ELSE 'finance_controller' END AS reviewer_role \gset
SELECT a.user_id AS reviewer,i.subject AS checker FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
 JOIN platform.external_identities i ON i.user_id=a.user_id WHERE a.company_id=:'c' AND a.status='active' AND r.code=:'reviewer_role' AND a.user_id<>:'actor' ORDER BY a.user_id LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
-- The fixture supplies manual amounts, independent of the restored owner's preference.
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','SVCFIXTURE','name','Service Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','GRP123',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Group tester',
    'bookingType','GROUP','groupName','Winter tour','customerPhone','+60123456789','secondaryPhone','+8801712345678',
    'lines',(SELECT jsonb_agg(jsonb_build_object('passenger','Passenger '||n,'bookingIndex',0,'ticketNumber',(9991000000000+n)::text,
      'carrier','MH','issuer','999','category','adult','sell',(ARRAY['1000','900','600'])[n],'cost',(ARRAY['800','700','500'])[n],'supplierTax','0') ORDER BY n) FROM generate_series(1,3)n)),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','1850.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today')))) AS booking \gset
SELECT travel.ticketing_write(:'sub','aal2','qa-multi','create',null,:'booking')->>'id' AS sale \gset
SELECT set_config('qa.sale',:'sale',true) <> '',set_config('qa.maker',:'sub',true)<>'';
CREATE FUNCTION pg_temp.correct(change jsonb, mode text DEFAULT 'submit') RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE maker text:=current_setting('qa.maker'); sale uuid:=current_setting('qa.sale')::uuid;
 d jsonb; payload jsonb; preview jsonb; outcome jsonb; repeat_result jsonb;
BEGIN
 d:=travel.ticketing_read(maker,'aal2','document',sale,'{}');
 IF (d#>>'{receiptEdit,financialCorrections}')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'Not enabled'; END IF;
 payload:=jsonb_build_object('operationId',gen_random_uuid(),'saleId',sale,'expectedVersion',d#>'{document,version}',
   'change',change,'reason','Rehearsal operator correction');
 preview:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload||'{"action":"preview"}');
 IF mode='preview' THEN RETURN preview; END IF;
 payload:=payload||jsonb_build_object('action','submit','duplicateConfirmed',true,'digest',preview#>>'{effect,digest}');
 outcome:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload);
 repeat_result:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload);
 IF repeat_result IS DISTINCT FROM (outcome-'receipt'-'command') THEN RAISE EXCEPTION 'Incorrect replay'; END IF;
 IF travel.ticketing_read(maker,'aal2','operation',(payload->>'operationId')::uuid,'{}')->>'outcome' IS DISTINCT FROM 'committed'
 THEN RAISE EXCEPTION 'Operation recovery failed'; END IF;
 RETURN outcome;
END $$;

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS num FROM travel.ticket_documents WHERE id=:'sale' \gset
SELECT travel.receipt_reviewer(:'t',:'c',:'reviewer',:'checker',:'actor','{}',0) AS eligible;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;

CREATE FUNCTION pg_temp.reject_source(idx int,target uuid,expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.correct(jsonb_build_object('kind','source','line',idx,'sourceId',target),'preview');
 RAISE EXCEPTION 'Unsafe source edit accepted';
EXCEPTION WHEN check_violation THEN IF SQLERRM<>expected THEN RAISE; END IF;
END $$;
SELECT pg_temp.reject_source(0,:'source','RECEIPT_EDIT_EMPTY');
SELECT pg_temp.reject_source(0,gen_random_uuid(),'TICKET_DIRECT_SOURCE_NOT_CONFIGURED');
SELECT pg_temp.reject_source(3,:'other','CORRECTION_INELIGIBLE');
SELECT pg_temp.correct(jsonb_build_object('kind','source','line',0,'sourceId',:'other'))->>'status';
RESET ROLE;
SELECT id AS req FROM travel.receipt_control_events WHERE document_id=:'sale' AND action='pending' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT set_config('qa.request',:'req',true) <> '';
DO $$BEGIN
 PERFORM travel.ticketing_write(current_setting('qa.maker'),'aal2','qa','receipt-control',null,jsonb_build_object(
  'action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',current_setting('qa.request')));
 RAISE EXCEPTION 'Maker approved own transfer';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END$$;
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'req'))->>'status';
SET LOCAL app.current_actor_id=:'actor';
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','post','requestId',:'req'))->>'status';
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT bool_and(travel.ticket_remaining(:'t',:'c',i.id,i.amount,current_date)=
 (SELECT sum(CASE WHEN i.kind='receivable' THEN base_debit-base_credit ELSE base_credit-base_debit END)
  FROM accounting.journal_lines WHERE subledger_id=i.id::text)) AS agrees
FROM finance.current_ticket_open_items i WHERE document_id=:'sale' \gset
\if :agrees
\echo Per-item GL reconciliation passed
\else
DO $$BEGIN RAISE EXCEPTION 'Per-item ledger mismatch'; END$$;
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.correct(jsonb_build_object('kind','batch','changes',jsonb_build_array(
  jsonb_build_object('kind','source','line',0,'sourceId',:'source'),
  jsonb_build_object('kind','fare','line',0,'sell','1025.00','cost','811.00'),
  jsonb_build_object('kind','payment','voucherId',(SELECT (travel.ticketing_read(:'sub','aal2','document',:'sale','{}')#>>'{receiptEdit,payments,0,voucherId}')),
  'payments',jsonb_build_array(jsonb_build_object('accountId',:'bank','method','bank','amount','1875.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
  jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today'))))))->>'status';
RESET ROLE;
SELECT id AS req FROM travel.receipt_control_events WHERE document_id=:'sale' AND action='pending' ORDER BY created_at DESC LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'req'))->>'status';
SET LOCAL app.current_actor_id=:'actor';
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','post','requestId',:'req'))->>'status';
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT bool_and(travel.ticket_remaining(:'t',:'c',i.id,i.amount,current_date)=
 (SELECT sum(CASE WHEN i.kind='receivable' THEN base_debit-base_credit ELSE base_credit-base_debit END)
  FROM accounting.journal_lines WHERE subledger_id=i.id::text)) AS agrees
FROM finance.current_ticket_open_items i WHERE document_id=:'sale' \gset
\if :agrees
\echo Per-item GL reconciliation passed
\else
DO $$BEGIN RAISE EXCEPTION 'Per-item ledger mismatch'; END$$;
\endif

SELECT (SELECT count(*)=1 AND min(document_number)=:'num' FROM travel.ticket_documents WHERE id=:'sale')
AND (SELECT count(*)=2 FROM travel.receipt_edits WHERE document_id=:'sale')
AND (SELECT sum(amount)=2011 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
AND NOT EXISTS(SELECT FROM finance.current_ticket_open_items i WHERE document_id=:'sale'
 AND travel.ticket_remaining(:'t',:'c',i.id,i.amount,current_date) IS DISTINCT FROM (SELECT sum(CASE WHEN i.kind='receivable' THEN base_debit-base_credit ELSE base_credit-base_debit END) FROM accounting.journal_lines WHERE subledger_id=i.id::text))
AND (SELECT amount=811 FROM finance.current_ticket_open_items WHERE id=travel.booking_payable(:'t',:'c',:'sale',0))
AS verified \gset
\if :verified
\echo Subsequent source change with simultaneous fare and payment correction passed
\else
DO $$BEGIN RAISE EXCEPTION 'Source correction ledger mismatch';END$$;
\endif

SELECT i.party_id AS supplier_b,i.id AS payable_b FROM finance.ticket_open_items i WHERE id=travel.booking_payable(:'t',:'c',:'sale',0) \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','settle','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',:'supplier_b','accountingDate',current_date,'businessDate',current_date,'currency',:'ccy',
  'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',:'bank','reference','QA supplier payment','currency',:'ccy','valueDate',current_date,'amount','10')),
  'allocations',jsonb_build_array(jsonb_build_object('itemId',:'payable_b','amount','10'))))) ->>'id' AS payment_b \gset

SELECT pg_temp.reject_source(0,:'other','CORRECTION_INELIGIBLE');
\echo Pending supplier payment blocked a move
ROLLBACK;
