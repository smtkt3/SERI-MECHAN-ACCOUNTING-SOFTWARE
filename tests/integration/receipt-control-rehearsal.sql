-- Included in the rollback-only receipt-services fixture with psql -v controls=1.
\if :{?controls}

DO $s$ BEGIN
 IF current_setting('listen_addresses')<>'' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RAISE EXCEPTION 'Use a disposable socket-only local copy'; END IF;
END $s$;
SET CONSTRAINTS ALL DEFERRED;
SELECT :'collection'::jsonb->>'id' AS later_id,:'settled'::jsonb#>>'{paymentHistory,0,id}' AS first_id \gset
\ir receipt-control-submit.psql
CREATE FUNCTION pg_temp.verify(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Failed %',msg; END IF; RAISE NOTICE 'Verified %',msg; END $$;
SET LOCAL ROLE erp_app_runtime;
-- Correct both existing vouchers plus the fare as a single, replayable event.
SAVEPOINT combined;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS before_batch \gset
SELECT jsonb_build_object('kind','batch','changes',jsonb_build_array(
  '{"kind":"fare","line":0,"sell":"1100.00","cost":"810.00"}'::jsonb,
  jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
    jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','350.00'),
    jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','700.00','reference','Revised split'))),
  jsonb_build_object('kind','payment','voucherId',:'later_id','payments',jsonb_build_array(
    jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','300.00','reference','Revised balance'))))) AS batch \gset
SELECT set_config('qa.batch',:'batch',true) IS NOT NULL;
DO $$
DECLARE proposed jsonb:=current_setting('qa.batch')::jsonb;
BEGIN
 BEGIN
   PERFORM pg_temp.correct(jsonb_set(proposed,'{changes,2,payments,0,amount}','"900.00"'));
   RAISE EXCEPTION 'Invalid final split accepted';
 EXCEPTION WHEN check_violation THEN IF sqlerrm<>'TICKET_OVERALLOCATION' THEN RAISE; END IF; END;
 BEGIN
   PERFORM pg_temp.correct(jsonb_set(proposed,'{changes,2}',proposed#>'{changes,1}'));
   RAISE EXCEPTION 'Duplicate voucher accepted';
 EXCEPTION WHEN check_violation THEN IF sqlerrm<>'CORRECTION_INELIGIBLE' THEN RAISE; END IF; END;
END $$;
SELECT pg_temp.verify(pg_temp.correct(:'batch'::jsonb)->>'status'='posted','price, cost and two split payments posted once');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS after_batch \gset
SELECT pg_temp.verify((:'after_batch'::jsonb#>>'{document,documentNumber}')=:'num'
  AND (:'after_batch'::jsonb#>>'{document,version}')::int=(:'before_batch'::jsonb#>>'{document,version}')::int+1
  AND (:'after_batch'::jsonb#>>'{saleItem,remaining}')::numeric=10
  AND (:'after_batch'::jsonb#>>'{document,supplierAmount}')::numeric=1030
  AND (:'after_batch'::jsonb#>>'{receiptEdit,collected}')::numeric=1350,'same number, one version, 10 due');
RESET ROLE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=350
 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=1000 AND sum(l.base_debit-l.base_credit)=0
 FROM accounting.journal_lines l WHERE l.journal_id IN
 (SELECT journal_id FROM travel.receipt_edits WHERE document_id=:'sale' UNION ALL SELECT journal_id FROM travel.ticket_documents WHERE id IN (:'first_id',:'later_id'))),'combined cash 350 bank 1000, AR and AP match');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK TO combined;
SELECT pg_temp.verify(pg_temp.correct('{"kind":"fare","line":0,"sell":"1100.00","cost":"810.00"}')->>'status'='posted','correct fare after reissues');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=100 AND (:'d'::jsonb#>>'{document,supplierAmount}')::numeric=1030,'added 100 due and 10 supplier cost');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'later_id','payments',jsonb_build_array(
  jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','10.00'),
  jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','250.00','reference','Corrected bank'))))->>'status'='posted','later payment moved 50 from drawer to bank');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
  jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','1000.00','reference','Corrected first'))))->>'status'='posted','original split corrected to bank');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
  jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','250.00','reference','corrected bank'))),'preview')#>>'{effect,duplicate}'='true','duplicate warning on same account, reference and amount');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','service','version',(:'d'::jsonb#>>'{receiptEdit,changes,3,version}')::int,'charge',(:'extra'::jsonb->'change')||'{"sell":"100.25"}'))->>'status'='posted','baggage sell corrected');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','service','version',(:'d'::jsonb#>>'{receiptEdit,changes,2,version}')::int,'charge',(:'exchange'::jsonb->'change')||'{"airlinePenalty":"25"}'))->>'status'='posted','reissue penalty corrected');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=130 AND (:'d'::jsonb#>>'{document,supplierAmount}')::numeric=1040
 AND (:'d'::jsonb#>>'{document,documentNumber}')=:'num' AND jsonb_array_length(:'d'::jsonb->'paymentHistory')=2,'same receipt, original voucher history, updated due');
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'later_id','payments','[]'::jsonb))->>'status'='pending','undo awaits independent approval');
SELECT travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale')) AS report \gset
SELECT jsonb_array_length(:'report'::jsonb->'items'),jsonb_array_length(:'report'::jsonb->'requests'),:'report'::jsonb#>>'{requests,0,state}';
SELECT pg_temp.verify(jsonb_array_length(:'report'::jsonb->'items')=8 AND jsonb_array_length(:'report'::jsonb->'requests')=1,'staff history and pending review');
SELECT set_config('qa.request',:'report'::jsonb#>>'{requests,0,id}',true)<>'';
DO $$ BEGIN
 BEGIN
 PERFORM travel.ticketing_write(current_setting('qa.maker'),'aal2','qa','receipt-control',null,
   jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',current_setting('qa.request')));
 RAISE EXCEPTION 'Maker allowed';
 EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'Verified maker cannot approve'; END;
END $$;
RESET ROLE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=10 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=1250 AND sum(l.base_debit-l.base_credit)=0 FROM accounting.journal_lines l WHERE l.journal_id IN
 (SELECT journal_id FROM travel.receipt_edits WHERE document_id=:'sale' UNION ALL SELECT journal_id FROM travel.ticket_documents WHERE id IN (:'first_id',:'later_id'))),'cash 10 bank 1250, AR and AP match');
SET CONSTRAINTS ALL IMMEDIATE;
\if :bd
-- Disposable fixture only. Role and assignment live inside this rollback.
SELECT v.id AS oldid,gen_random_uuid() AS roleid,m.user_id AS checker,i.subject AS reviewer
 FROM config.accounting_policy_versions v JOIN platform.company_memberships m ON m.company_id=v.company_id
 JOIN platform.external_identities i ON i.user_id=m.user_id AND i.provider='supabase'
 JOIN platform.role_assignments ra ON ra.company_id=v.company_id AND ra.user_id=m.user_id AND ra.status='active'
 JOIN platform.roles r ON r.id=ra.role_id AND r.code='approving_officer'
 WHERE v.company_id=:'c' AND v.status='approved' AND m.user_id<>:'actor' LIMIT 1 \gset
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
 VALUES(:'roleid',:'t','test_receipt_review','Disposable receipt reviewer','company',false,'active',now());
INSERT INTO platform.role_permissions(role_id,permission_id)
 SELECT :'roleid',id FROM platform.permissions WHERE code IN
 ('travel.ticketing.read','travel.ticketing.cost','travel.ticketing.approve','accounting.ledger.read');
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,assigned_by_user_id,updated_at)
 VALUES(gen_random_uuid(),:'t',:'checker',:'roleid','company',:'c','active',:'actor',now());

\endif

SELECT m.user_id as reviewer,i.subject as checker FROM platform.company_memberships m JOIN platform.external_identities i on i.user_id=m.user_id
 WHERE (m.tenant_id,m.company_id)=(:'t',:'c') AND m.user_id<>:'actor'
  AND travel.receipt_reviewer(:'t',:'c',m.user_id,i.subject,:'actor','{}',0) LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',current_setting('qa.request')))->>'status'='approved','independent approval');
SET LOCAL app.current_actor_id=:'actor';
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',current_setting('qa.request')))->>'status'='posted','approved undo applied');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=390 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=1000,'undo reopened due');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0,'ledger after reversal');

SET LOCAL ROLE erp_app_runtime;
SET CONSTRAINTS ALL DEFERRED;
-- Exercise the original loss amount against an unconfigured company and
-- a tightly scoped synthetic owner permission. All settings roll back.
-- Fare 680 plus 290 in services gives 970 against total cost 1040.
DO $loss$
BEGIN
  BEGIN
    PERFORM pg_temp.correct('{"kind":"fare","line":0,"sell":"680.00","cost":"810.00"}','preview');
    RAISE EXCEPTION 'Unapproved loss preview accepted';
  EXCEPTION WHEN check_violation THEN
    IF sqlerrm<>'RECEIPT_BELOW_COST' THEN RAISE; END IF;
  END;
END $loss$;
SELECT travel.receipt_permissions(:'sub','aal2','qa','read',jsonb_build_object('userId',:'actor')) AS prior_limits \gset
SELECT pg_temp.verify(:'prior_limits'::jsonb->>'owner'='true' AND :'prior_limits'::jsonb->'losses'='[]','synthetic owner with no initial loss grant');
SELECT jsonb_build_object('userId',:'actor','mode','full','from',null,'to',null,'pastDays',0,'futureDays',0,
 'losses',jsonb_build_array(jsonb_build_object('sourceId',:'source','from',current_date,'to',current_date,
 'maxAmount','70.00','maxPercent','6.74'))) AS allowance \gset
SELECT travel.receipt_permissions(:'sub','aal2','qa','save',:'allowance'::jsonb||jsonb_build_object(
 'version',:'prior_limits'::jsonb->'version','operationId',gen_random_uuid())) AS allowed_loss \gset
DO $loss$
BEGIN
  BEGIN
    PERFORM pg_temp.correct('{"kind":"fare","line":0,"sell":"679.99","cost":"810.00"}','preview');
    RAISE EXCEPTION 'Excess loss preview accepted';
  EXCEPTION WHEN check_violation THEN
    IF sqlerrm<>'RECEIPT_BELOW_COST' THEN RAISE; END IF;
  END;
END $loss$;
SELECT pg_temp.verify(pg_temp.correct('{"kind":"fare","line":0,"sell":"680.00","cost":"810.00"}')->>'status'='pending','excess after price reduction needs review');
SELECT set_config('qa.request',travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}',true)<>'';
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',current_setting('qa.request')))->>'status'='approved','independent approval');
SET LOCAL app.current_actor_id=:'actor';
SET CONSTRAINTS ALL DEFERRED;
-- Revoke permission between approval and execution. The stale decision
-- must not confer posting authority, even after the independent sign-off.
SAVEPOINT revoked_limit;
SELECT travel.receipt_permissions(:'sub','aal2','qa','save',:'allowance'::jsonb||jsonb_build_object(
 'losses','[]'::jsonb,'version',:'allowed_loss'::jsonb->'version','operationId',gen_random_uuid())) AS revoked \gset
DO $loss$
BEGIN
 BEGIN
  PERFORM travel.ticketing_write(current_setting('qa.maker'),'aal2','qa','receipt-control',null,
    jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',current_setting('qa.request')));
  RAISE EXCEPTION 'Loss posted after revocation';
 EXCEPTION WHEN check_violation THEN
  IF sqlerrm<>'RECEIPT_BELOW_COST' THEN RAISE; END IF;
 END;
END $loss$;
ROLLBACK TO revoked_limit;
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',current_setting('qa.request')))->>'status'='posted','approved price reduction applied');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=-30 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=1000,'credit preserved');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0,'ledger after reversal');


SET LOCAL ROLE erp_app_runtime;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
  jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','900.00'))))->>'status'='pending','decrease amount requires review');
SELECT set_config('qa.request',travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}',true)<>'';
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',current_setting('qa.request')))->>'status'='approved','independent approval');
SET LOCAL app.current_actor_id=:'actor';
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',current_setting('qa.request')))->>'status'='posted','approved decrease applied');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=70 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=900,'decreased payment clears credit and reopens due');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0,'ledger after reversal');

SET LOCAL ROLE erp_app_runtime;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
  jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','970.00','reference','Adjusted'))))->>'status'='posted','correct short payment and move to bank');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=0 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=970,'paid in full after increase');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=0 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=970 AND sum(l.base_debit-l.base_credit)=0 FROM accounting.journal_lines l WHERE l.journal_id IN
 (SELECT journal_id FROM travel.receipt_edits WHERE document_id=:'sale' UNION ALL SELECT journal_id FROM travel.ticket_documents WHERE id IN (:'first_id',:'later_id'))),'final drawer zero, bank 970, AR/AP checked');


-- Disposable second bank for per-account transfer checks. Same local
-- account subtype, never an account in the installed business.
SET CONSTRAINTS ALL DEFERRED;
SELECT accounting.lock_journal_company(:'t',:'c',true);
SELECT gen_random_uuid() AS second_bank \gset
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,account_subtype,updated_at)
 SELECT :'second_bank',tenant_id,company_id,'109875','Rehearsal bank two',classification,reporting_subcategory,normal_balance,true,false,account_subtype,now()
 FROM accounting.accounts WHERE (tenant_id,company_id,id)=(:'t',:'c',:'bank');
INSERT INTO config.ticketing_cash_accounts(id,tenant_id,company_id,account_id,method,effective_from)
 VALUES(gen_random_uuid(),:'t',:'c',:'second_bank','bank',current_date);
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
 jsonb_build_object('method','bank','accountId',:'second_bank','currency',:'ccy','valueDate',current_date,'amount','650.00','reference','New account'),
 jsonb_build_object('method','bank','accountId',:'bank','currency',:'ccy','valueDate',current_date,'amount','220.00','reference','First bank'),
 jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','100.00'))))->>'status'='posted','move between two banks and the drawer');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.verify((SELECT sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=100 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=220
 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'second_bank')=650 AND sum(l.base_debit-l.base_credit)=0 FROM accounting.journal_lines l WHERE l.journal_id IN
 (SELECT journal_id FROM travel.receipt_edits WHERE document_id=:'sale' UNION ALL SELECT journal_id FROM travel.ticket_documents WHERE id IN (:'first_id',:'later_id'))),'drawer 100, bank 1 220, bank 2 650');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','settings','reviewPrices',true,'reviewAccounts',true,'expectedRevision',0))->>'status'='saved','company rules saved');
-- A change to account or price requiring approval must hold every leg together.
SAVEPOINT held;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS prior_edit \gset
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','batch','changes',jsonb_build_array(
  '{"kind":"fare","line":0,"sell":"720.00","cost":"810.00"}'::jsonb,
  jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
    jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','960.00'))))))->>'status'='pending','entire edit held for review');
SELECT set_config('qa.request',travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}',true)<>'';
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS held_edit \gset
SELECT pg_temp.verify(:'prior_edit'::jsonb#>'{document}'=:'held_edit'::jsonb#>'{document}'
 AND :'prior_edit'::jsonb#>'{receiptEdit,payments}'=:'held_edit'::jsonb#>'{receiptEdit,payments}','no partial update while waiting');
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','approve','requestId',current_setting('qa.request')))->>'status'='approved','combined review');
SET LOCAL app.current_actor_id=:'actor';
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','post','requestId',current_setting('qa.request')))->>'status'='posted','approved combined correction');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=50
 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=960 AND :'d'::jsonb#>>'{document,documentNumber}'=:'num','combined approved due');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS current_check \gset
SELECT pg_temp.verify((:'current_check'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'current_check'::jsonb#>>'{reconciliation,apDifference}')::numeric=0,'approved combined ledger');
ROLLBACK TO held;

SELECT pg_temp.verify(pg_temp.correct('{"kind":"fare","line":0,"sell":"720.00","cost":"810.00"}')->>'status'='pending','mandatory price review');
SELECT set_config('qa.request',travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}',true)<>'';
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.verify(travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','reject','requestId',current_setting('qa.request')))->>'status'='rejected','reject by reviewer');
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.verify(pg_temp.correct(jsonb_build_object('kind','payment','voucherId',:'first_id','payments',jsonb_build_array(
  jsonb_build_object('method','cash','accountId',:'cash','currency',:'ccy','valueDate',current_date,'amount','970.00'))))->>'status'='pending','full amount account switch still requires review');
SELECT set_config('qa.request',travel.ticketing_read(:'sub','aal2','receipt-controls',null,jsonb_build_object('saleId',:'sale'))#>>'{requests,0,id}',true)<>'';
SELECT pg_temp.verify(travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,
 jsonb_build_object('operationId',gen_random_uuid(),'action','decide','decision','withdraw','requestId',current_setting('qa.request')))->>'status'='withdrawn','maker withdrawal');
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT pg_temp.verify((:'d'::jsonb#>>'{saleItem,remaining}')::numeric=0 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=970,'review decisions without posting unchanged');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

\endif
